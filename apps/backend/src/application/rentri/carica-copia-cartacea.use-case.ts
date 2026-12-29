import { createHash } from 'crypto'
import { Injectable } from '@nestjs/common'
import { LoggerService } from '../../core/logger/logger.service'
import { FIR } from '../../domain/fir/aggregates/fir.aggregate'
import { verificaFirNonBloccato } from '../../domain/fir/guardia-invio-rentri'
import { IFIRRepository } from '../../domain/fir/repositories/fir-repository.interface'
import { DomainException } from '../../domain/shared/domain-exception'
import { normalizzaCodiceFiscaleSoggetto } from '../../domain/shared/codice-fiscale-soggetto'
import { PrismaService } from '../../infrastructure/persistence/prisma.service'
import {
  CopiaCartaceaResultModel,
  CopiaCartaceaSoggettoInfoCorpo,
  RentriCopieClient,
} from '../../infrastructure/rentri/rentri-copie.client'
import { RentriUnitaLocaleService } from '../../infrastructure/rentri/rentri-unita-locale.service'
import { ModuliAttiviService } from '../admin/moduli-attivi.service'
import {
  normalizzaNumeroFir,
  SoggettoCopiaCartaceaInput,
  nomeFileSicuro,
  verificaCondizioniCopiaCartacea,
} from './copia-cartacea-condizioni'
import {
  ProvenienzaCopiaCartacea,
  CopiaCartaceaRentri,
  ICopieCartaceeRentriRepository,
  PrenotazioneInvio,
  eEsitoIncerto,
  eInvioInSospeso,
} from './copie-cartacee-rentri.port'
import {
  CODICE_COPIA_GIA_REGISTRATA,
  MESSAGGIO_COPIA_GIA_REGISTRATA,
} from './continuita/copie-differite/copia-differita'
import { trovaFirPerNumeroEnte } from './trova-fir-per-numero-ente'
import { ICopieRentriRepository } from './copie-rentri.port'
import { identificativiTenant, soggettoCoincide } from './soggetto-tenant-rentri'
import { OpzioniPollingCopia } from './carica-quarta-copia.use-case'
import { dettaglioErroreEnte, sanificaErroreEnte } from './errore-ente-sanificato'
import {
  TOLLERANZA_OROLOGI_MS,
  dataEnteInMs,
  eRichiestaNonPartita,
} from '../../infrastructure/rentri/esito-incerto.error'
import {
  DURATA_MASSIMA_INVIO_MS,
  MARGINE_ESITO_INCERTO_MS,
  erroreInvioInSospeso,
  errorePossibileDoppione,
} from './invio-copia-in-sospeso'
import { PollingNonConclusoError } from '../../infrastructure/rentri/polling-non-concluso.error'

/** Risposte al POST con cui l'ente dice di non averlo acquisito (423/429: non elaborato). */
const STATUS_RIFIUTO_CERTO: ReadonlySet<number> = new Set([
  400, 401, 403, 404, 413, 415, 422, 423, 429,
])

/** Cio' che una persona ha confermato, dopo un 409 che glielo chiedeva. Il job non la passa mai. */
export interface ConfermaCopiaCartacea {
  userId: string | null
  /** Invia lo stesso anche se un tentativo precedente e' senza esito: la copia puo' risultare doppia. */
  nuovoInvio?: boolean
}

export interface ComandoCaricaCopiaCartacea {
  tenantId: string
  /**
   * Il FIR locale, quando il chiamante lo conosce gia'. Serve per i FIR cartacei di continuita': il loro numero sta
   * nella scorta dei numeri vidimati e non in `rentriNumeroFir`. Senza, si cerca il numero in entrambi.
   */
  firId?: string
  /** Il file NON si registra nei log: qui entra solo per essere controllato e inviato all'ente. */
  file: { nomeFile: string; contenuto: Buffer; mimeDichiarato?: string | null }
  numeroFir: string
  dataEmissione: Date
  produttore: SoggettoCopiaCartaceaInput
  trasportatori?: SoggettoCopiaCartaceaInput[]
  intermediari?: SoggettoCopiaCartaceaInput[]
  note?: string | null
  /** `true` (scansione salvata): non si invia se per il FIR c'e' gia' una copia registrata, anche con un altro file. */
  soloSeUnica?: boolean
  conferma?: ConfermaCopiaCartacea
}

export interface EsitoCaricaCopiaCartacea {
  copia: CopiaCartaceaRentri
  /** `true` se la stessa scansione per lo stesso FIR era gia' registrata: nessuna chiamata all'ente. */
  giaPresente: boolean
}

/** Una copia dell'elenco dell'ente con il suo identificativo. */
type CopiaPressoEnte = CopiaCartaceaResultModel & { identificativo: string }

/** Una data assente o illeggibile non dice che la copia e' piu' vecchia dell'invio. */
function nonPrecede(voce: CopiaPressoEnte, istante: Date): boolean {
  const caricata = dataEnteInMs(voce.data_caricamento)
  return Number.isNaN(caricata) || caricata >= istante.getTime() - TOLLERANZA_OROLOGI_MS
}

/**
 * Di chi sono le copie trovate presso l'ente. Il contratto non espone il nome ne' l'impronta del file: si attribuisce
 * ogni copia all'invio in sospeso piu' recente fra quelli partiti prima che l'ente la ricevesse (stessa data di
 * emissione; per questo file anche lo stesso produttore, se indicato). Senza invii in sospeso vale la copia di questo
 * FIR, come caricata per altre vie. Con invii in sospeso una copia compatibile ma piu' vecchia di tutti e' `dubbia`:
 * puo' venire dal portale o dal nostro invio con l'orologio dell'ente indietro. Non si adotta e non si invia.
 */
function attribuisci(
  trovate: readonly CopiaPressoEnte[],
  sospesi: readonly CopiaCartaceaRentri[],
  comando: Pick<ComandoCaricaCopiaCartacea, 'dataEmissione' | 'produttore'>,
  sha256: string
): {
  nostra: { identificativo: string; tentativo?: CopiaCartaceaRentri } | null
  altrui: { identificativo: string; tentativo: CopiaCartaceaRentri }[]
  dubbia: boolean
} {
  const giorno = (d: Date): string => d.toISOString().slice(0, 10)
  const cf = comando.produttore.codiceFiscale.trim().toUpperCase()
  const compatibile = (v: CopiaPressoEnte): boolean =>
    (v.data_emissione ?? '').slice(0, 10) === giorno(comando.dataEmissione) &&
    (!v.produttore?.codice_fiscale || v.produttore.codice_fiscale.trim().toUpperCase() === cf)

  let nostra: { identificativo: string; tentativo?: CopiaCartaceaRentri } | null = null
  const altrui: { identificativo: string; tentativo: CopiaCartaceaRentri }[] = []
  let dubbia = false
  const liberi = new Set(sospesi)
  for (const voce of trovate) {
    if (sospesi.length === 0) {
      if (compatibile(voce)) {
        return { nostra: { identificativo: voce.identificativo }, altrui, dubbia }
      }
      continue
    }
    // Di ogni invio si conoscono il primo e l'ultimo tentativo: la copia puo' venire dall'uno o dall'altro.
    const candidati = [...liberi]
      .filter(t =>
        t.sha256 === sha256
          ? compatibile(voce)
          : !t.dataEmissione || (voce.data_emissione ?? '').slice(0, 10) === giorno(t.dataEmissione)
      )
      .flatMap(t => [t.rilevataIl, t.caricataIl].map(il => ({ t, il: il as Date })))
      .filter(({ il }) => nonPrecede(voce, il))
      .sort((a, b) => b.il.getTime() - a.il.getTime())
    const tentativo = candidati[0]?.t
    if (!tentativo) {
      dubbia ||= compatibile(voce)
      continue
    }
    liberi.delete(tentativo)
    const { identificativo } = voce
    if (tentativo.sha256 === sha256) nostra = { identificativo, tentativo }
    else altrui.push({ identificativo, tentativo })
  }
  return { nostra, altrui, dubbia }
}

/** Guasto dell'ente o della rete dopo una richiesta partita (non un nostro errore ne' un rifiuto). */
function enteNonRisponde(errore: unknown): boolean {
  if (eRichiestaNonPartita(errore)) return false
  if (errore instanceof PollingNonConclusoError) return true
  const e = errore as { status?: unknown; code?: unknown } | null
  if (typeof e?.status === 'number') return e.status >= 500 || e.status === 423 || e.status === 429
  return typeof e?.code === 'string' && !(errore instanceof DomainException)
}

function informazioni(s: SoggettoCopiaCartaceaInput): CopiaCartaceaSoggettoInfoCorpo {
  const nazione = s.nazioneId?.trim().toUpperCase()
  return {
    codice_fiscale: normalizzaCodiceFiscaleSoggetto(s.codiceFiscale),
    denominazione: s.denominazione.trim(),
    ...(nazione && nazione !== 'IT' ? { nazione_id: nazione } : {}),
    ...(s.numIscrSito ? { num_iscr_sito: s.numIscrSito } : {}),
  }
}

/**
 * Copia cartacea del FIR (FIR in viaggio, P11): il trasportatore carica la scansione del formulario cartaceo
 * (`POST /copia-cartacea/caricamento/{num_iscr_sito}`, asincrono, con polling sull'esito); l'ente la rende
 * disponibile a produttore, trasportatori e intermediari indicati.
 *
 * Le condizioni del contratto (r. 3001) si controllano PRIMA di chiamare l'ente: PDF/JPG/PNG riconosciuto dai primi
 * byte, al massimo 5 MB, dati minimi, e — se il FIR e' in WasteFlow — niente copia cartacea quando c'e' gia' una copia
 * digitale con il FIR accettato per intero. Il FIR puo' anche NON essere in WasteFlow (formulario cartaceo senza
 * dettaglio digitale): allora non c'e' nulla da guardare in locale e decide l'ente. Che la vidimazione non sia
 * annullata lo sa solo l'ente.
 *
 * Il file non finisce mai nei log ne' negli errori: si conservano solo nome, tipo, dimensione e impronta.
 */
@Injectable()
export class CaricaCopiaCartaceaUseCase {
  constructor(
    private readonly firRepository: IFIRRepository,
    private readonly copieClient: RentriCopieClient,
    private readonly copieCartacee: ICopieCartaceeRentriRepository,
    private readonly copieDigitali: ICopieRentriRepository,
    private readonly unitaLocale: RentriUnitaLocaleService,
    private readonly moduli: ModuliAttiviService,
    private readonly prisma: PrismaService,
    private readonly logger: LoggerService,
    private readonly polling?: OpzioniPollingCopia
  ) {
    this.logger.setContext('CaricaCopiaCartaceaUseCase')
  }

  async execute(comando: ComandoCaricaCopiaCartacea): Promise<EsitoCaricaCopiaCartacea> {
    const { tenantId } = comando

    // --- Precondizioni locali, PRIMA di qualunque rete ---
    if (!(await this.moduli.moduliAttivi(tenantId)).includes('rentri')) {
      throw DomainException.businessRuleViolation(
        'MODULO_NON_ATTIVO',
        "Il modulo RENTRI non è attivo per l'azienda: la copia non può essere caricata."
      )
    }
    const mime = verificaCondizioniCopiaCartacea({
      nomeFile: comando.file.nomeFile,
      contenuto: comando.file.contenuto,
      mimeDichiarato: comando.file.mimeDichiarato,
      numeroFir: normalizzaNumeroFir(comando.numeroFir),
      dataEmissione: comando.dataEmissione,
      produttore: comando.produttore,
      trasportatori: comando.trasportatori,
      intermediari: comando.intermediari,
      note: comando.note,
    })
    const sede = await this.unitaLocale.getPrincipale(tenantId)
    if (!sede) {
      throw DomainException.businessRuleViolation(
        'UNITA_LOCALE_MANCANTE',
        'Configura prima la tua unità locale RENTRI: la copia si carica a nome di un’unità locale del trasportatore.'
      )
    }
    const numeroFir = normalizzaNumeroFir(comando.numeroFir)
    const fir = comando.firId
      ? await this.leggiFirIndicato(tenantId, comando.firId)
      : await trovaFirPerNumeroEnte(this.firRepository, this.prisma, tenantId, numeroFir)
    if (fir) {
      verificaFirNonBloccato(fir)
      await this.verificaFirLocale(fir, tenantId)
    }

    // --- Stessa scansione gia' registrata: nessuna chiamata all'ente ---
    const sha256 = createHash('sha256').update(comando.file.contenuto).digest('hex')
    const giaLocali = await this.copieCartacee.elenca(tenantId, { verso: 'CARICATA', numeroFir })
    const esistente = giaLocali.find(c => c.sha256 === sha256 && !eEsitoIncerto(c))
    if (esistente) {
      // Registrata quando il FIR non era stato riconosciuto: si ricollega, l'ente non si chiama.
      const copia =
        fir && !esistente.firId ? await this.ricollega(tenantId, esistente, fir.id) : esistente
      return { copia, giaPresente: true }
    }
    // Gli identificativi che abbiamo gia' registrati non sono «copie trovate»: sono le nostre.
    const giaRegistrati = new Set(
      giaLocali.filter(c => !eEsitoIncerto(c)).map(c => c.identificativoEnte)
    )
    // Invii partiti e senza esito noto, di questo file o di un altro per lo stesso FIR.
    const sospesi = giaLocali.filter(eInvioInSospeso)

    const nomeFile = nomeFileSicuro(comando.file.nomeFile, mime)
    const dati = {
      firId: fir?.id ?? null,
      numeroFir,
      numIscrSito: sede.numIscrSito,
      nomeFile,
      mime,
      dimensioneByte: comando.file.contenuto.length,
      sha256,
      dataEmissione: comando.dataEmissione,
      produttoreDenominazione: comando.produttore.denominazione.trim().slice(0, 255),
    }

    // --- L'elenco dell'ente si legge SEMPRE prima di inviare: dopo il POST le copie che c'erano gia' non sono la nostra.
    const trovate = await this.cercaGiaCaricate(
      sede.numIscrSito,
      numeroFir,
      giaRegistrati,
      tenantId
    )
    // Si guarda se l'ente ha gia' la copia: quando non ne abbiamo nessuna registrata, o quando un
    // invio e' rimasto senza esito (polling scaduto, 5xx, processo caduto). Un secondo POST la duplicherebbe per il
    // produttore. Con altre copie registrate e nessun invio in sospeso una nuova scansione e' un caricamento voluto:
    // non si adotta una copia che l'ente ha per altre vie.
    if (giaRegistrati.size === 0 || sospesi.length > 0) {
      const { nostra, altrui, dubbia } = attribuisci(trovate, sospesi, comando, sha256)
      // La copia di un ALTRO file si registra sulla riga di quel file: non e' questa scansione.
      for (const { identificativo, tentativo } of altrui) {
        await this.copieCartacee.registra(tenantId, {
          firId: tentativo.firId ?? dati.firId,
          numeroFir,
          verso: 'CARICATA',
          ruolo: 'TRASPORTATORE',
          stato: 'CARICATA',
          identificativoEnte: identificativo,
          sostituisceIdentificativo: tentativo.identificativoEnte,
          provenienza: 'ELENCO_ENTE',
        })
      }
      if (nostra) {
        const copia = await this.copieCartacee.registra(tenantId, {
          ...dati,
          verso: 'CARICATA',
          ruolo: 'TRASPORTATORE',
          stato: 'CARICATA',
          identificativoEnte: nostra.identificativo,
          sostituisceIdentificativo: nostra.tentativo?.identificativoEnte,
          provenienza: 'ELENCO_ENTE',
          caricataIl: new Date(),
        })
        // Registrata intanto dal suo vero invio, con un altro file: non e' questa scansione. Si riparte da capo.
        if (copia.sha256 !== sha256) return await this.execute(comando)
        return { copia, giaPresente: true }
      }
      if (dubbia) {
        throw DomainException.businessRuleViolation(
          'COPIA_CARTACEA_DA_VERIFICARE',
          "Presso l'ente c'è già una copia per questo FIR, con una data precedente all'invio rimasto senza esito: non sappiamo se è la tua. Per non caricarla due volte non è stata inviata. Controllala sul portale RENTRI."
        )
      }
    }

    // --- Prenotazione, PRIMA del POST: di piu' richieste insieme una sola invia, e se il processo cade dopo l'invio la
    // riga provvisoria resta a dire che l'ente potrebbe avere la copia. ---
    const presa = await this.copieCartacee.prenotaInvio(tenantId, {
      ...dati,
      margineMs: MARGINE_ESITO_INCERTO_MS,
      soloSeUnica: comando.soloSeUnica,
      nuovoInvioConfermato: comando.conferma?.nuovoInvio === true,
    })
    switch (presa.esito) {
      case 'GIA_REGISTRATA':
        return { copia: presa.copia, giaPresente: true }
      case 'ALTRA_COPIA_REGISTRATA':
        throw DomainException.businessRuleViolation(
          CODICE_COPIA_GIA_REGISTRATA,
          MESSAGGIO_COPIA_GIA_REGISTRATA
        )
      case 'INVIO_IN_SOSPESO':
        throw erroreInvioInSospeso({
          partitoIl: presa.invio.caricataIl ?? new Date(),
          altroFile: presa.invio.sha256 === sha256 ? null : { nomeFile: presa.invio.nomeFile },
        })
      case 'DOPPIONE_DA_CONFERMARE':
        throw errorePossibileDoppione({
          partitoIl: presa.invio.caricataIl ?? new Date(),
          nomeFile: presa.invio.nomeFile,
        })
    }
    const { prenotazione } = presa
    if (comando.conferma?.nuovoInvio) {
      // PRIMA del POST: senza traccia di chi ha confermato non si invia.
      try {
        await this.audit(
          comando.conferma,
          dati,
          tenantId,
          'RENTRI_COPIA_CARTACEA_NUOVO_INVIO_CONFERMATO',
          'Confermato un nuovo invio della copia cartacea: potrebbe risultare doppia presso l’ente'
        )
      } catch (errore) {
        await this.libera(tenantId, prenotazione)
        throw errore
      }
    }
    const entro = prenotazione.presaIl.getTime() + DURATA_MASSIMA_INVIO_MS
    const nonConcluso = () =>
      erroreInvioInSospeso({ partitoIl: prenotazione.presaIl, altroFile: null })

    // --- Caricamento (asincrono) ---
    const corpo = {
      file_content: comando.file.contenuto.toString('base64'),
      nome_file: nomeFile,
      mime,
      numero_fir: numeroFir,
      data_emissione: comando.dataEmissione.toISOString(),
      produttore: informazioni(comando.produttore),
      ...(comando.trasportatori?.length
        ? { trasportatori: comando.trasportatori.map(informazioni) }
        : {}),
      ...(comando.intermediari?.length
        ? { intermediari: comando.intermediari.map(informazioni) }
        : {}),
      ...(comando.note?.trim() ? { note: comando.note.trim() } : {}),
    }
    let identificativo: string | null = null
    // Da quando l'ente accetta il POST l'esito non e' piu' «rifiutato» finche' non lo dice l'esito stesso.
    let accettato = false
    try {
      const avvio = await this.copieClient.caricaCopiaCartacea(
        sede.numIscrSito,
        corpo,
        { entro },
        tenantId
      )
      accettato = true
      const esito = (await this.copieClient.attendiEsitoCaricamento(
        avvio.transazioneId,
        { ...this.polling, entro },
        tenantId
      )) as {
        errore?: boolean
        validazione?: unknown[]
        esito?: { identificativo?: string | null }
      } | null
      if (esito?.errore) {
        accettato = false
        throw DomainException.businessRuleViolation(
          'COPIA_CARTACEA_RIFIUTATA_DALL_ENTE',
          `L'ente ha rifiutato la copia: ${this.messaggi(esito.validazione)}`
        )
      }
      identificativo = esito?.esito?.identificativo ?? null
    } catch (errore) {
      const status = (errore as { status?: unknown } | null)?.status
      const rifiutato =
        !accettato &&
        (eRichiestaNonPartita(errore) ||
          errore instanceof DomainException ||
          (typeof status === 'number' && STATUS_RIFIUTO_CERTO.has(status)))
      // Solo un rifiuto certo, o un POST mai partito, libera la prenotazione. In ogni altro caso (5xx, timeout, rete,
      // polling non concluso o negato dopo un POST accettato) l'ente puo' avere la copia: la riga provvisoria resta.
      if (rifiutato) await this.libera(tenantId, prenotazione)
      if (errore instanceof DomainException) throw errore
      // Errore nostro prima di partire (certificato, firma, limitatore): risale com'e'.
      if (!accettato && eRichiestaNonPartita(errore)) {
        if (!(errore instanceof PollingNonConclusoError)) throw errore
        throw DomainException.businessRuleViolation(
          'COPIA_CARTACEA_ELABORAZIONE_NON_CONCLUSA',
          "La copia non è partita: ci sono troppe richieste in coda verso l'ente. Riprova fra qualche minuto."
        )
      }
      if (accettato && typeof status === 'number' && STATUS_RIFIUTO_CERTO.has(status)) {
        throw nonConcluso()
      }
      if (status === 400) {
        throw DomainException.businessRuleViolation(
          'COPIA_CARTACEA_RIFIUTATA_DALL_ENTE',
          `L'ente non accetta la copia: ${dettaglioErroreEnte(errore) || 'richiesta non valida'}.`
        )
      }
      if (status === 403 || status === 404) {
        throw DomainException.businessRuleViolation(
          'COPIA_CARTACEA_NON_CONSENTITA',
          "L'ente non consente a questa unità locale di caricare la copia (serve l'unità locale di un trasportatore iscritto, e la vidimazione del FIR non deve essere annullata)."
        )
      }
      if (errore instanceof PollingNonConclusoError) throw nonConcluso()
      // Un errore di rete porta con se' la richiesta (con il file): non deve risalire cosi' com'e'.
      throw sanificaErroreEnte(errore)
    }

    // L'esito non porta l'identificativo: lo si cerca fra le copie caricate dall'unita' locale.
    let provenienza: ProvenienzaCopiaCartacea = 'ESITO_INVIO'
    if (!identificativo) {
      const nuove = await this.compareDopoInvio(
        sede.numIscrSito,
        numeroFir,
        new Set([...giaRegistrati, ...trovate.map(v => v.identificativo)]),
        tenantId
      )
      identificativo = nuove[0]?.identificativo ?? null
      // Piu' d'una: un'altra copia e' arrivata nello stesso momento, quale sia la nostra non e' certo.
      if (nuove.length > 1) provenienza = 'ELENCO_ENTE'
    }
    if (!identificativo) {
      throw DomainException.businessRuleViolation(
        'COPIA_CARTACEA_ESITO_ILLEGGIBILE',
        "L'ente ha accettato il caricamento ma non si trova la copia fra quelle caricate: controlla fra qualche istante prima di ricaricarla."
      )
    }

    const copia = await this.copieCartacee.registra(tenantId, {
      ...dati,
      verso: 'CARICATA',
      ruolo: 'TRASPORTATORE',
      stato: 'CARICATA',
      identificativoEnte: identificativo,
      sostituisceIdentificativo: prenotazione.identificativo,
      provenienza,
      caricataIl: new Date(),
    })
    // Nel log: solo il registro, mai il file, i codici fiscali o i nomi.
    this.logger.info('Copia cartacea del formulario caricata', {
      tenantId,
      firId: fir?.id ?? null,
      dimensioneByte: comando.file.contenuto.length,
      mime,
    })
    return { copia, giaPresente: false }
  }

  /** Traccia di una conferma dell'utente: numero del FIR e riferimenti, mai il file, il suo nome o i soggetti. */
  private async audit(
    conferma: ConfermaCopiaCartacea,
    dati: { firId: string | null; numeroFir: string; sha256: string },
    tenantId: string,
    action: string,
    description: string,
    altro: Record<string, string | string[]> = {}
  ): Promise<void> {
    await this.prisma.activityLog.create({
      data: {
        tenantId,
        userId: conferma.userId,
        firId: dati.firId,
        action,
        description,
        metadata: { numeroFir: dati.numeroFir, sha256: dati.sha256, ...altro },
      },
    })
  }

  private async ricollega(
    tenantId: string,
    copia: CopiaCartaceaRentri,
    firId: string
  ): Promise<CopiaCartaceaRentri> {
    return await this.copieCartacee.registra(tenantId, {
      firId,
      numeroFir: copia.numeroFir,
      verso: copia.verso,
      ruolo: copia.ruolo,
      stato: copia.stato,
      identificativoEnte: copia.identificativoEnte,
      confermataIl: copia.confermataIl,
    })
  }

  /** Il FIR indicato dal chiamante: deve esistere nell'azienda, altrimenti la copia resterebbe scollegata in silenzio. */
  private async leggiFirIndicato(tenantId: string, firId: string): Promise<FIR> {
    const fir = await this.firRepository.findById(firId)
    if (!fir || fir.tenantId !== tenantId) throw DomainException.notFound('FIR', firId)
    return fir
  }

  /** Condizioni sul FIR locale: azienda fra i trasportatori, nessuna copia digitale con FIR accettato per intero. */
  private async verificaFirLocale(fir: FIR, tenantId: string): Promise<void> {
    const identificativi = await identificativiTenant(this.prisma, tenantId)
    const trasportatori = [fir.trasportatore, ...fir.trasportatoriAggiuntivi].filter(
      (t): t is NonNullable<typeof t> => !!t
    )
    const conIdentita = trasportatori.filter(t => t.partitaIva || t.codiceFiscale)
    if (
      conIdentita.length > 0 &&
      !conIdentita.some(t => soggettoCoincide(identificativi, t.partitaIva, t.codiceFiscale))
    ) {
      throw DomainException.businessRuleViolation(
        'COPIA_CARTACEA_SOLO_TRASPORTATORE',
        'La copia cartacea la carica il trasportatore del formulario: la tua azienda non risulta fra i trasportatori di questo FIR.'
      )
    }
    if (fir.rentriStatoFormulario === 'Accettato') {
      const digitali = await this.copieDigitali.elenca(tenantId, fir.id)
      if (digitali.some(c => c.ruolo === 'DESTINATARIO' && c.stato === 'CARICATA')) {
        throw DomainException.businessRuleViolation(
          'COPIA_CARTACEA_DIGITALE_GIA_CARICATA',
          "Per questo FIR è già stata caricata la copia digitale e il formulario risulta accettato per intero: l'ente non ammette anche la copia cartacea."
        )
      }
    }
  }

  /** Libera la prenotazione senza coprire l'errore dell'ente se la scrittura non riesce (resta in sospeso, si aspetta). */
  private async libera(tenantId: string, prenotazione: PrenotazioneInvio): Promise<void> {
    try {
      await this.copieCartacee.liberaInvio(tenantId, prenotazione)
    } catch (errore) {
      this.logger.warn('Prenotazione dell invio della copia cartacea non liberata', {
        tenantId,
        errore: errore instanceof Error ? errore.message : String(errore),
      })
    }
  }

  /**
   * Le copie presso l'ente per il numero FIR che non abbiamo registrate. Elenco non leggibile: risale la causa vera
   * (certificato mancante, non consentito) o, se l'ente non risponde, il 409 che lo dice. Senza elenco non si invia.
   */
  private async cercaGiaCaricate(
    numIscrSito: string,
    numeroFir: string,
    giaRegistrati: ReadonlySet<string>,
    tenantId: string
  ): Promise<CopiaPressoEnte[]> {
    try {
      const elenco = await this.copieClient.elencaCopieCartaceeCaricate(
        numIscrSito,
        { numeroFir },
        tenantId
      )
      return (
        elenco.risultati
          .filter(
            (r): r is CopiaPressoEnte =>
              normalizzaNumeroFir(r.numero_fir) === numeroFir &&
              !!r.identificativo &&
              !giaRegistrati.has(r.identificativo)
          )
          // Dalla piu' recente; quelle senza una data leggibile in fondo.
          .sort(
            (a, b) =>
              (dataEnteInMs(b.data_caricamento) || 0) - (dataEnteInMs(a.data_caricamento) || 0)
          )
      )
    } catch (errore) {
      this.logger.warn('Lettura delle copie cartacee caricate presso l ente non riuscita', {
        tenantId,
        errore: errore instanceof Error ? errore.message : String(errore),
      })
      if (!enteNonRisponde(errore)) throw sanificaErroreEnte(errore)
      throw DomainException.businessRuleViolation(
        'COPIA_CARTACEA_ELENCO_NON_LEGGIBILE',
        "L'ente non mostra in questo momento le copie già caricate per questo FIR: senza saperlo la copia non si invia, per non caricarla due volte. Riprova fra qualche minuto."
      )
    }
  }

  /**
   * La copia appena inviata, dalla piu' recente: quelle che prima del POST non c'erano (`note` = registrate da noi o gia'
   * nell'elenco). Le date non si confrontano: l'orologio dell'ente puo' essere indietro rispetto al nostro.
   */
  private async compareDopoInvio(
    numIscrSito: string,
    numeroFir: string,
    note: ReadonlySet<string>,
    tenantId: string
  ): Promise<CopiaPressoEnte[]> {
    // Il POST e' gia' andato a buon fine: un guasto della lettura non lo cambia, manca solo l'identificativo.
    const voci = await this.cercaGiaCaricate(numIscrSito, numeroFir, note, tenantId).catch(
      (): CopiaPressoEnte[] => []
    )
    // Registrate da un'altra richiesta mentre questa era in volo.
    const adesso = await this.copieCartacee.elenca(tenantId, { verso: 'CARICATA', numeroFir })
    const registrate = new Set(adesso.map(c => c.identificativoEnte))
    return voci.filter(v => !registrate.has(v.identificativo))
  }

  private messaggi(validazione: unknown[] | undefined): string {
    const testi = (validazione ?? [])
      .map(m => {
        const v = m as { campo?: string; codice_messaggio?: string }
        return [v.campo, v.codice_messaggio].filter(Boolean).join(' ')
      })
      .filter(t => t !== '')
    return testi.length > 0 ? testi.join('; ') : 'nessun dettaglio'
  }
}
