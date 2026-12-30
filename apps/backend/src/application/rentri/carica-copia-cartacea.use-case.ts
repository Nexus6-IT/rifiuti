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
import {
  dettaglioErroreEnte,
  sanificaErroreEnte,
  eElencoNonLeggibile,
} from './errore-ente-sanificato'
import { dataEnteInMs, eRichiestaNonPartita } from '../../infrastructure/rentri/esito-incerto.error'
import {
  CODICE_POSSIBILE_DOPPIONE,
  DURATA_MASSIMA_INVIO_MS,
  MARGINE_ESITO_INCERTO_MS,
  type CopiaDaRiconoscere,
  erroreCopiaDaVerificare,
  erroreCopiaInPiu,
  erroreInvioInSospeso,
  errorePossibileDoppione,
} from './invio-copia-in-sospeso'
import { richiestaDiConferma } from './richiesta-di-conferma'
import { PollingNonConclusoError } from '../../infrastructure/rentri/polling-non-concluso.error'

/** Risposte al POST con cui l'ente dice di non averlo acquisito (423/429: non elaborato). */
export const STATUS_RIFIUTO_CERTO: ReadonlySet<number> = new Set([
  400, 401, 403, 404, 413, 415, 422, 423, 429,
])

/** Cio' che la domanda sul possibile doppione mostra e che la conferma rimanda. */
export interface ConfermaDoppione {
  /** Le unita' locali il cui elenco non si e' potuto controllare. */
  nonVerificate: string[]
  /** L'unita' locale principale di allora. */
  principale: string
  /** L'invio senza esito di allora (identificativo e partenza); '' se non ce n'era. */
  invioInSospeso?: string
}

/** Cio' che una persona ha confermato, dopo un 409 che glielo chiedeva. Il job non la passa mai. */
export interface ConfermaCopiaCartacea {
  userId: string | null
  /**
   * Invia lo stesso anche se un tentativo precedente e' senza esito o un'unita' non si puo' controllare: la copia
   * puo' risultare doppia. E' cio' che il 409 `COPIA_CARTACEA_POSSIBILE_DOPPIONE` ha mostrato: vale solo per quello.
   */
  doppioneConfermato?: ConfermaDoppione
  /** Invia anche se per il FIR c'e' gia' una copia registrata che nessun nostro esito lega a questo file. */
  ancheSeRegistrata?: boolean
  /** «E' questa»: l'identificativo, presso l'ente, della copia riconosciuta. Si registra e non si invia. */
  copiaRiconosciuta?: string
  /** «Non e' nessuna di queste»: una copia comparsa dopo fa rifare la domanda. */
  copieEscluse?: string[]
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
  /** `true`: il file e' una scansione salvata. Cambiano i testi, e lo stesso file gia' registrato lo tratta chi chiama. */
  scansioneSalvata?: boolean
  conferma?: ConfermaCopiaCartacea
}

export interface EsitoCaricaCopiaCartacea {
  copia: CopiaCartaceaRentri
  /** `true` se la stessa scansione per lo stesso FIR era gia' registrata: nessuna chiamata all'ente. */
  giaPresente: boolean
}

/** Interno: l'ente rifiuta in modo definitivo di mostrare l'elenco; diventa una domanda. */
const ELENCO_RIFIUTATO = 'COPIA_CARTACEA_ELENCO_RIFIUTATO'

/** Una copia dell'elenco dell'ente con il suo identificativo. */
type CopiaPressoEnte = CopiaCartaceaResultModel & { identificativo: string }

/** Cio' che l'ente dice di una copia, perche' l'utente la riconosca: niente codici fiscali. */
function daRiconoscere(voce: CopiaPressoEnte): CopiaDaRiconoscere {
  const istante = (data: string | null | undefined): string | null => {
    const ms = dataEnteInMs(data)
    return Number.isNaN(ms) ? null : new Date(ms).toISOString()
  }
  return {
    identificativo: voce.identificativo,
    dataEmissione: istante(voce.data_emissione),
    caricataIl: istante(voce.data_caricamento),
    caricataDa: voce.denominazione_caricamento ?? null,
    unitaLocale: voce.num_iscr_sito_caricamento ?? null,
    produttore: voce.produttore?.denominazione ?? null,
    note: voce.note ?? null,
  }
}

/** Guasto dell'ente o della rete dopo una richiesta partita (non un nostro errore ne' un rifiuto). */
function enteNonRisponde(errore: unknown): boolean {
  if (eRichiestaNonPartita(errore)) return false
  if (errore instanceof PollingNonConclusoError) return true
  const e = errore as { status?: unknown; code?: unknown } | null
  if (typeof e?.status === 'number') return e.status >= 500 || e.status === 423 || e.status === 429
  return typeof e?.code === 'string' && !(errore instanceof DomainException)
}

function erroreSedeNonVerificabile(
  sedi: string[],
  nonLeggibili: string[],
  principale: string,
  inSospeso: boolean
): DomainException {
  if (!inSospeso) {
    return DomainException.businessRuleViolation(
      CODICE_POSSIBILE_DOPPIONE,
      `L’ente non permette di leggere le copie già caricate dall’unità locale ${sedi.join(', ')}: non si può sapere se per questo FIR ce n’è già una. Se invii la scansione, la copia può risultare due volte presso l’ente. Controlla sul portale RENTRI, poi conferma se vuoi inviare lo stesso.`
    )
  }
  const motivo =
    nonLeggibili.length > 0
      ? `l’ente non permette di leggere le copie dell’unità locale ${nonLeggibili.join(', ')}, quindi non si può sapere se la copia è arrivata`
      : `l’unità locale ${sedi.join(', ')} non è più attiva: presso l’ente oggi non risulta alcuna copia di questo FIR, ma può comparire in ritardo`
  return DomainException.businessRuleViolation(
    CODICE_POSSIBILE_DOPPIONE,
    `Un invio precedente di questo FIR è rimasto senza esito e ${motivo}. Se invii ora dall’unità locale principale ${principale}, la copia può risultare due volte presso l’ente. Controlla sul portale RENTRI, poi conferma se vuoi inviare lo stesso.`
  )
}

/** Un invio senza esito. Lo stesso file riusa la riga e quindi l'identificativo: lo distingue la partenza. */
export function identificativoInvio(invio: CopiaCartaceaRentri | undefined): string {
  return invio ? `${invio.identificativoEnte}@${invio.caricataIl?.getTime() ?? 0}` : ''
}

/** La stessa domanda, con cio' che il client deve rimandare per confermare. */
function conConferma(domanda: DomainException, conferma: ConfermaDoppione): DomainException {
  return richiestaDiConferma(
    domanda.metadata?.rule as string,
    domanda.metadata?.details as string,
    conferma
  )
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
    const { conferma } = comando
    const sha256 = createHash('sha256').update(comando.file.contenuto).digest('hex')
    const giaLocali = await this.copieCartacee.elenca(tenantId, { verso: 'CARICATA', numeroFir })
    const stesse = giaLocali.filter(c => c.sha256 === sha256 && !eEsitoIncerto(c))
    const esistente = stesse.find(c => c.provenienza === 'ESITO_INVIO') ?? stesse[0]
    // Confermata dal nostro invio: non si reinvia mai. Altrimenti il file presso l'ente puo' essere un altro, e una
    // persona puo' chiedere di inviare questo lo stesso.
    if (esistente && (esistente.provenienza === 'ESITO_INVIO' || !conferma?.ancheSeRegistrata)) {
      // Registrata quando il FIR non era stato riconosciuto: si ricollega, l'ente non si chiama.
      const copia =
        fir && !esistente.firId ? await this.ricollega(tenantId, esistente, fir.id) : esistente
      this.verificaStessaCopia(copia, comando)
      return { copia, giaPresente: true }
    }
    // Gli identificativi che abbiamo gia' registrati non sono «copie trovate»: sono le nostre.
    const giaRegistrati = new Set(
      giaLocali.filter(c => !eEsitoIncerto(c)).map(c => c.identificativoEnte)
    )
    // Invii partiti e senza esito noto, di questo file o di un altro per lo stesso FIR.
    const sospesi = giaLocali
      .filter(eInvioInSospeso)
      .sort((a, b) => (b.caricataIl?.getTime() ?? 0) - (a.caricataIl?.getTime() ?? 0))
    // Un nostro invio partito da poco puo' ancora dare il suo esito: si aspetta, senza chiedere niente all'utente.
    const [ultimo] = sospesi
    if (ultimo?.caricataIl && Date.now() - ultimo.caricataIl.getTime() < MARGINE_ESITO_INCERTO_MS) {
      throw erroreInvioInSospeso({
        partitoIl: ultimo.caricataIl,
        altroFile: ultimo.sha256 === sha256 ? null : { nomeFile: ultimo.nomeFile },
      })
    }

    // Un tentativo senza esito si riprende dalla sede da cui e' partito, non da quella principale di oggi.
    let sito = ultimo?.numIscrSito ?? sede.numIscrSito
    const siti = [
      ...new Set([sito, sede.numIscrSito, ...sospesi.flatMap(s => s.numIscrSito ?? [])]),
    ]

    const nomeFile = nomeFileSicuro(comando.file.nomeFile, mime)
    let dati = {
      firId: fir?.id ?? null,
      numeroFir,
      numIscrSito: sito,
      nomeFile,
      mime,
      dimensioneByte: comando.file.contenuto.length,
      sha256,
      dataEmissione: comando.dataEmissione,
      produttoreDenominazione: comando.produttore.denominazione.trim().slice(0, 255),
    }

    // --- L'elenco dell'ente si legge SEMPRE prima di inviare: dopo il POST le copie che c'erano gia' non sono la nostra.
    const { trovate, nonVerificate, nonLeggibili } = await this.cercaSulleSedi(
      siti,
      sede.numIscrSito,
      numeroFir,
      giaRegistrati,
      tenantId
    )
    // La conferma vale solo se la domanda mostrava la principale di oggi, tutte le unita' non controllate di oggi e
    // l'ultimo invio senza esito.
    const mostrata = conferma?.doppioneConfermato
    const doppioneConfermato =
      mostrata?.principale === sede.numIscrSito &&
      mostrata.invioInSospeso === identificativoInvio(ultimo) &&
      nonVerificate.every(s => mostrata.nonVerificate.includes(s))
    const daConfermare: ConfermaDoppione = {
      nonVerificate,
      principale: sede.numIscrSito,
      invioInSospeso: identificativoInvio(ultimo),
    }
    // Una copia che l'ente ha e che nessun nostro esito conferma non si adotta e non si ignora: il contratto non espone
    // il file, quindi se e' quella giusta lo dice una persona. Finche' non risponde non parte alcun invio.
    if (conferma?.copiaRiconosciuta) {
      const voce = trovate.find(v => v.identificativo === conferma.copiaRiconosciuta)
      if (!voce) {
        throw DomainException.businessRuleViolation(
          'COPIA_CARTACEA_SCELTA_NON_VALIDA',
          "La copia che hai indicato non è più fra quelle da riconoscere presso l'ente: può averla già registrata un'altra persona. Controlla l'elenco delle copie, poi riprova."
        )
      }
      const caricata = dataEnteInMs(voce.data_caricamento)
      const copia = await this.copieCartacee.registra(
        tenantId,
        {
          ...dati,
          numIscrSito: voce.sito,
          verso: 'CARICATA',
          ruolo: 'TRASPORTATORE',
          stato: 'CARICATA',
          identificativoEnte: voce.identificativo,
          // Il tentativo di questa scansione dalla sede su cui la copia e' stata trovata, altrimenti l'ultimo.
          sostituisceIdentificativo: (
            sospesi.find(s => s.sha256 === sha256 && s.numIscrSito === voce.sito) ??
            sospesi.find(s => s.sha256 === sha256)
          )?.identificativoEnte,
          provenienza: 'ELENCO_ENTE',
          caricataIl: Number.isNaN(caricata) ? new Date() : new Date(caricata),
        },
        {
          userId: conferma.userId,
          action: 'RENTRI_COPIA_CARTACEA_RICONOSCIUTA',
          description: 'Copia cartacea presso l’ente riconosciuta come quella giusta: nessun invio',
          metadata: { numeroFir, sha256, copiaRiconosciuta: voce.identificativo },
        }
      )
      // Registrata intanto da un'altra richiesta con un altro file: non e' questa scansione. Si riparte da capo.
      if (copia.sha256 !== sha256) return await this.execute(comando)
      return { copia, giaPresente: true }
    }
    const escluse = new Set(conferma?.copieEscluse ?? [])
    const daChiedere = trovate.filter(v => !escluse.has(v.identificativo))
    if (daChiedere.length > 0) {
      throw erroreCopiaDaVerificare({
        copie: daChiedere.map(daRiconoscere),
        inSospeso: ultimo ? { nomeFile: ultimo.nomeFile } : null,
      })
    }
    if (conferma && trovate.length > 0 && !doppioneConfermato) {
      await this.audit(
        conferma,
        dati,
        tenantId,
        'RENTRI_COPIA_CARTACEA_NON_RICONOSCIUTA',
        'Copie cartacee presso l’ente indicate come diverse da quella da caricare',
        { copieEscluse: trovate.map(v => v.identificativo) }
      )
      throw conConferma(
        erroreCopiaInPiu(
          ultimo?.caricataIl ? { partitoIl: ultimo.caricataIl, nomeFile: ultimo.nomeFile } : null,
          nonVerificate
        ),
        daConfermare
      )
    }

    // Una sede di prima che l'ente rifiuta (o non piu' attiva) non blocca per sempre: senza poterla controllare, se
    // inviare lo decide una persona, e l'invio confermato parte dalla principale.
    if (nonVerificate.length > 0) {
      if (!doppioneConfermato)
        throw conConferma(
          erroreSedeNonVerificabile(
            nonVerificate,
            nonLeggibili,
            sede.numIscrSito,
            sospesi.length > 0
          ),
          daConfermare
        )
      if (nonVerificate.includes(sito)) {
        sito = sede.numIscrSito
        dati = { ...dati, numIscrSito: sito }
      }
    }
    // --- Prenotazione, PRIMA del POST: di piu' richieste insieme una sola invia, e se il processo cade dopo l'invio la
    // riga provvisoria resta a dire che l'ente potrebbe avere la copia. ---
    const presa = await this.copieCartacee.prenotaInvio(tenantId, {
      ...dati,
      margineMs: MARGINE_ESITO_INCERTO_MS,
      nuovoInvioConfermato: doppioneConfermato,
      ancheSeRegistrata: conferma?.ancheSeRegistrata === true,
    })
    switch (presa.esito) {
      case 'GIA_REGISTRATA':
        this.verificaStessaCopia(presa.copia, comando)
        return { copia: presa.copia, giaPresente: true }
      case 'ALTRA_COPIA_REGISTRATA':
        throw DomainException.businessRuleViolation(
          CODICE_COPIA_GIA_REGISTRATA,
          comando.scansioneSalvata
            ? MESSAGGIO_COPIA_GIA_REGISTRATA
            : "Per questo FIR è già registrata una copia cartacea con un altro file. Se è quella giusta, non serve altro; altrimenti conferma di voler inviare anche questa, e presso l'ente le copie saranno due."
        )
      case 'INVIO_IN_SOSPESO':
        throw erroreInvioInSospeso({
          partitoIl: presa.invio.caricataIl ?? new Date(),
          altroFile: presa.invio.sha256 === sha256 ? null : { nomeFile: presa.invio.nomeFile },
        })
      case 'DOPPIONE_DA_CONFERMARE':
        throw conConferma(
          errorePossibileDoppione({
            partitoIl: presa.invio.caricataIl ?? new Date(),
            nomeFile: presa.invio.nomeFile,
          }),
          { ...daConfermare, invioInSospeso: identificativoInvio(presa.invio) }
        )
    }
    const { prenotazione } = presa
    if (conferma && (doppioneConfermato || conferma.ancheSeRegistrata)) {
      // PRIMA del POST: senza traccia di chi ha confermato non si invia.
      try {
        await this.audit(
          conferma,
          dati,
          tenantId,
          'RENTRI_COPIA_CARTACEA_NUOVO_INVIO_CONFERMATO',
          'Confermato un nuovo invio della copia cartacea: potrebbe risultare doppia presso l’ente',
          {
            ...(trovate.length > 0 ? { copieEscluse: trovate.map(v => v.identificativo) } : {}),
            ...(nonVerificate.length > 0 ? { unitaLocaliNonVerificate: nonVerificate } : {}),
          }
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
      const avvio = await this.copieClient.caricaCopiaCartacea(sito, corpo, { entro }, tenantId)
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
    if (!identificativo) {
      const nuove = await this.compareDopoInvio(
        sito,
        numeroFir,
        new Set([...giaRegistrati, ...trovate.map(v => v.identificativo)]),
        tenantId
      )
      // Piu' d'una: un'altra copia e' arrivata nello stesso momento e quale sia la nostra non e' certo. La prenotazione
      // resta: passato il margine lo si chiede a una persona.
      identificativo = nuove.length === 1 ? nuove[0].identificativo : null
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
      provenienza: 'ESITO_INVIO',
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

  /**
   * Lo stesso file risulta gia' registrato, ma nessun nostro esito dice che la copia dell'ente sia questa: a chi lo
   * ricarica a mano lo si dice, e puo' confermare l'invio. Non lo si lascia con un «gia' presente» non certo.
   */
  private verificaStessaCopia(
    copia: CopiaCartaceaRentri,
    { scansioneSalvata, conferma }: ComandoCaricaCopiaCartacea
  ): void {
    if (copia.provenienza === 'ESITO_INVIO' || scansioneSalvata) return
    if (conferma?.copiaRiconosciuta === copia.identificativoEnte) return
    throw DomainException.businessRuleViolation(
      CODICE_COPIA_GIA_REGISTRATA,
      copia.provenienza === 'ELENCO_ENTE'
        ? "Per questa scansione hai già riconosciuto come tua una copia presso l'ente. Se era un'altra, puoi inviare questa: presso l'ente le copie saranno due."
        : "Per questo FIR questa scansione risulta già registrata, ma non è certo che la copia presso l'ente sia proprio questa. Controlla sul portale RENTRI: se è un'altra, puoi inviare questa, e presso l'ente le copie saranno due."
    )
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
   * Le copie da riconoscere su tutte le sedi indicate, ognuna con la sede su cui compare. `nonVerificate`: le sedi
   * diverse dalla principale non piu' attive o rifiutate (403/404), e qualunque sede, principale compresa, di cui
   * l'ente rifiuta in altro modo l'elenco (`nonLeggibili` = le sole rifiutate). Ogni altro errore risale.
   */
  private async cercaSulleSedi(
    siti: string[],
    principale: string,
    numeroFir: string,
    giaRegistrati: ReadonlySet<string>,
    tenantId: string
  ): Promise<{
    trovate: Array<CopiaPressoEnte & { sito: string }>
    nonVerificate: string[]
    nonLeggibili: string[]
  }> {
    const viste = new Map<string, CopiaPressoEnte & { sito: string }>()
    const nonVerificate = new Set<string>()
    const nonLeggibili = new Set<string>()
    if (siti.some(s => s !== principale)) {
      const attive = new Set(
        (await this.unitaLocale.listForTenant(tenantId))
          .filter(u => u.attiva)
          .map(u => u.numIscrSito)
      )
      for (const s of siti) if (s !== principale && !attive.has(s)) nonVerificate.add(s)
    }
    for (const sito of siti) {
      try {
        for (const v of await this.cercaGiaCaricate(sito, numeroFir, giaRegistrati, tenantId)) {
          if (!viste.has(v.identificativo)) viste.set(v.identificativo, { ...v, sito })
        }
      } catch (errore) {
        const regola = errore instanceof DomainException ? errore.metadata?.rule : undefined
        // Il 403/404 della principale blocca (l'invio sarebbe rifiutato); un altro rifiuto lo decide una persona.
        const nonLeggibile =
          regola === ELENCO_RIFIUTATO ||
          (regola === 'COPIA_CARTACEA_NON_CONSENTITA' && sito !== principale)
        if (!nonLeggibile) throw errore
        nonVerificate.add(sito)
        nonLeggibili.add(sito)
      }
    }
    return {
      trovate: [...viste.values()],
      nonVerificate: [...nonVerificate],
      nonLeggibili: [...nonLeggibili],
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
      const status = (errore as { status?: unknown } | null)?.status
      if (status === 403 || status === 404) {
        throw DomainException.businessRuleViolation(
          'COPIA_CARTACEA_NON_CONSENTITA',
          `L'ente non consente all'unità locale ${numIscrSito} di consultare le copie di questo FIR, e senza saperlo la copia non si invia. Verifica che l'unità locale sia iscritta per il trasporto e che il certificato sia valido; se la copia è già stata mandata, la trovi nel portale RENTRI.`
        )
      }
      if (eElencoNonLeggibile(errore)) {
        throw DomainException.businessRuleViolation(
          ELENCO_RIFIUTATO,
          `L'ente non accetta la richiesta delle copie già caricate dall'unità locale ${numIscrSito}.`
        )
      }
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
