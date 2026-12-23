import { createHash } from 'crypto'
import { Injectable } from '@nestjs/common'
import { LoggerService } from '../../core/logger/logger.service'
import { FIR } from '../../domain/fir/aggregates/fir.aggregate'
import { verificaFirNonBloccato } from '../../domain/fir/guardia-invio-rentri'
import { IFIRRepository } from '../../domain/fir/repositories/fir-repository.interface'
import { stessoNumeroFir } from '../../domain/rentri/numero-fir'
import { DomainException } from '../../domain/shared/domain-exception'
import { normalizzaCodiceFiscaleSoggetto } from '../../domain/shared/codice-fiscale-soggetto'
import { PrismaService } from '../../infrastructure/persistence/prisma.service'
import {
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
  PREFISSO_ESITO_INCERTO,
  eEsitoIncerto,
} from './copie-cartacee-rentri.port'
import { trovaFirIdPerNumeroVidimato } from './scorta/numero-vidimato-per-emissione'
import { ICopieRentriRepository } from './copie-rentri.port'
import { identificativiTenant, soggettoCoincide } from './soggetto-tenant-rentri'
import { OpzioniPollingCopia } from './carica-quarta-copia.use-case'
import { dettaglioErroreEnte, sanificaErroreEnte } from './errore-ente-sanificato'
import { PollingNonConclusoError } from '../../infrastructure/rentri/polling-non-concluso.error'

/** Dopo un esito incerto non si ripete il POST finche' l'ente potrebbe ancora elaborarlo. */
export const MARGINE_ESITO_INCERTO_MS = 10 * 60 * 1000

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
}

export interface EsitoCaricaCopiaCartacea {
  copia: CopiaCartaceaRentri
  /** `true` se la stessa scansione per lo stesso FIR era gia' registrata: nessuna chiamata all'ente. */
  giaPresente: boolean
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
      : await this.cercaFir(tenantId, numeroFir)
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
    // Un tentativo precedente dall'esito incerto (riga provvisoria): si risolve cercando la copia presso l'ente.
    const incerta = giaLocali.find(c => c.sha256 === sha256 && eEsitoIncerto(c))
    // Gli identificativi che abbiamo gia' registrati non sono «copie trovate»: sono le nostre.
    const giaRegistrati = new Set(
      giaLocali.filter(c => !eEsitoIncerto(c)).map(c => c.identificativoEnte)
    )

    const nomeFile = nomeFileSicuro(comando.file.nomeFile, mime)

    // --- Esito incerto di un tentativo precedente (polling scaduto, copia non ritrovata, 5xx): si guarda se l'ente ce
    // l'ha gia' (stesso FIR, stessa data di emissione, stesso produttore, caricata da questa unita' locale e non fra
    // quelle che abbiamo gia' registrate) e la si registra senza ricaricarla: un secondo POST duplicherebbe la copia
    // per il produttore. Vale se non c'e' nessuna copia registrata OPPURE se c'e' un tentativo incerto di QUESTA
    // scansione, anche quando altre copie sono gia' registrate. Con altre copie e nessun tentativo incerto una nuova
    // scansione e' un caricamento voluto: non si adotta una copia che l'ente ha per altre vie.
    if (giaRegistrati.size === 0 || incerta) {
      const trovata = await this.cercaGiaCaricata(
        sede.numIscrSito,
        numeroFir,
        comando.dataEmissione,
        comando.produttore.codiceFiscale,
        giaRegistrati,
        incerta?.caricataIl ?? null,
        tenantId
      )
      if (trovata) {
        const copia = await this.copieCartacee.registra(tenantId, {
          firId: fir?.id ?? null,
          numeroFir,
          verso: 'CARICATA',
          ruolo: 'TRASPORTATORE',
          stato: 'CARICATA',
          identificativoEnte: trovata,
          sostituisceIdentificativo: incerta?.identificativoEnte,
          numIscrSito: sede.numIscrSito,
          nomeFile,
          mime,
          dimensioneByte: comando.file.contenuto.length,
          sha256,
          dataEmissione: comando.dataEmissione,
          produttoreDenominazione: comando.produttore.denominazione.trim().slice(0, 255),
          caricataIl: new Date(),
        })
        return { copia, giaPresente: true }
      }
      // L'ente non la mostra ancora e il tentativo precedente e' recente: potrebbe essere in elaborazione. Non si
      // ripete il POST (duplicherebbe la copia): si aspetta; passato il margine, se non c'e', si puo' riprovare.
      if (
        incerta?.caricataIl &&
        Date.now() - incerta.caricataIl.getTime() < MARGINE_ESITO_INCERTO_MS
      ) {
        throw DomainException.businessRuleViolation(
          'COPIA_CARTACEA_ELABORAZIONE_NON_CONCLUSA',
          "L'ente non ha ancora concluso il caricamento di questa copia: riprova fra qualche minuto, non verrà caricata due volte."
        )
      }
    }
    const segnaIncerto = async (): Promise<void> => {
      if (incerta) return
      await this.copieCartacee.registra(tenantId, {
        firId: fir?.id ?? null,
        numeroFir,
        verso: 'CARICATA',
        ruolo: 'TRASPORTATORE',
        stato: 'CARICATA',
        identificativoEnte: `${PREFISSO_ESITO_INCERTO}${sha256.slice(0, 32)}`,
        numIscrSito: sede.numIscrSito,
        nomeFile,
        mime,
        dimensioneByte: comando.file.contenuto.length,
        sha256,
        dataEmissione: comando.dataEmissione,
        produttoreDenominazione: comando.produttore.denominazione.trim().slice(0, 255),
        caricataIl: new Date(),
      })
    }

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
    try {
      const avvio = await this.copieClient.caricaCopiaCartacea(
        sede.numIscrSito,
        corpo,
        undefined,
        tenantId
      )
      const esito = (await this.copieClient.attendiEsitoCaricamento(
        avvio.transazioneId,
        this.polling,
        tenantId
      )) as {
        errore?: boolean
        validazione?: unknown[]
        esito?: { identificativo?: string | null }
      } | null
      if (esito?.errore) {
        throw DomainException.businessRuleViolation(
          'COPIA_CARTACEA_RIFIUTATA_DALL_ENTE',
          `L'ente ha rifiutato la copia: ${this.messaggi(esito.validazione)}`
        )
      }
      identificativo = esito?.esito?.identificativo ?? null
    } catch (errore) {
      if (errore instanceof DomainException) throw errore
      const status = (errore as { status?: unknown } | null)?.status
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
      if (errore instanceof PollingNonConclusoError) {
        await segnaIncerto()
        throw DomainException.businessRuleViolation(
          'COPIA_CARTACEA_ELABORAZIONE_NON_CONCLUSA',
          "L'ente non ha ancora concluso il caricamento della copia: controlla fra qualche istante prima di ricaricarla."
        )
      }
      // 5xx, timeout o rete dopo l'invio: l'ente puo' avere acquisito la richiesta (il POST non si ritenta). Si lascia
      // una riga provvisoria; 429/423 invece non sono stati elaborati.
      if (status !== 429 && status !== 423) await segnaIncerto()
      // Un errore di rete porta con se' la richiesta (con il file): non deve risalire cosi' com'e'.
      throw sanificaErroreEnte(errore)
    }

    // L'esito non porta l'identificativo: lo si cerca fra le copie caricate dall'unita' locale.
    if (!identificativo) {
      identificativo = await this.cercaPresso(sede.numIscrSito, numeroFir, tenantId)
    }
    if (!identificativo) {
      await segnaIncerto()
      throw DomainException.businessRuleViolation(
        'COPIA_CARTACEA_ESITO_ILLEGGIBILE',
        "L'ente ha accettato il caricamento ma non si trova la copia fra quelle caricate: controlla fra qualche istante prima di ricaricarla."
      )
    }

    const adesso = new Date()
    const copia = await this.copieCartacee.registra(tenantId, {
      firId: fir?.id ?? null,
      numeroFir,
      verso: 'CARICATA',
      ruolo: 'TRASPORTATORE',
      stato: 'CARICATA',
      identificativoEnte: identificativo,
      sostituisceIdentificativo: incerta?.identificativoEnte,
      numIscrSito: sede.numIscrSito,
      nomeFile,
      mime,
      dimensioneByte: comando.file.contenuto.length,
      sha256,
      dataEmissione: comando.dataEmissione,
      produttoreDenominazione: comando.produttore.denominazione.trim().slice(0, 255),
      caricataIl: adesso,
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

  /** Il FIR col numero dell'ente o, se cartaceo, quello che ha consumato quel numero dalla scorta dei vidimati. */
  private async cercaFir(tenantId: string, numeroFir: string): Promise<FIR | null> {
    const fir = await this.firRepository.findByRentriNumeroFir(tenantId, numeroFir)
    if (fir) return fir
    const firId = await trovaFirIdPerNumeroVidimato(this.prisma, tenantId, numeroFir)
    if (!firId) return null
    const consumatore = await this.leggiFirIndicato(tenantId, firId)
    // Numero consumato ma non usato: il FIR si e' poi agganciato a un altro formulario, la copia non e' la sua.
    const { rentriNumeroFir } = consumatore
    return rentriNumeroFir && !stessoNumeroFir(rentriNumeroFir, numeroFir) ? null : consumatore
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

  /** L'identificativo di una copia gia' presso l'ente per lo stesso FIR e la stessa data di emissione, o null. */
  private async cercaGiaCaricata(
    numIscrSito: string,
    numeroFir: string,
    dataEmissione: Date,
    produttoreCf: string,
    giaRegistrati: ReadonlySet<string>,
    tentativoIncertoIl: Date | null,
    tenantId: string
  ): Promise<string | null> {
    try {
      const elenco = await this.copieClient.elencaCopieCartaceeCaricate(
        numIscrSito,
        { numeroFir },
        tenantId
      )
      const giorno = dataEmissione.toISOString().slice(0, 10)
      const cf = produttoreCf.trim().toUpperCase()
      // Il contratto non espone il nome del file nell'elenco (CopiaCartaceaResult): fra i dati che l'ente restituisce
      // l'unico discriminante in piu' e' il produttore, se indicato.
      const voci = elenco.risultati
        .filter(
          r =>
            normalizzaNumeroFir(r.numero_fir) === numeroFir &&
            !!r.identificativo &&
            !giaRegistrati.has(r.identificativo) &&
            // Con un tentativo incerto: solo copie caricate dopo di lui (non una caricata prima dal portale).
            (!tentativoIncertoIl ||
              !r.data_caricamento ||
              new Date(r.data_caricamento).getTime() >= tentativoIncertoIl.getTime() - 60_000) &&
            (r.data_emissione ?? '').slice(0, 10) === giorno &&
            (!r.produttore?.codice_fiscale ||
              r.produttore.codice_fiscale.trim().toUpperCase() === cf)
        )
        .sort((a, b) => (b.data_caricamento ?? '').localeCompare(a.data_caricamento ?? ''))
      return voci[0]?.identificativo ?? null
    } catch (errore) {
      // Il controllo e' un di piu': se l'ente non risponde si procede, come prima.
      this.logger.warn('Controllo delle copie cartacee gia caricate non riuscito', {
        tenantId,
        errore: errore instanceof Error ? errore.message : String(errore),
      })
      return null
    }
  }

  private async cercaPresso(
    numIscrSito: string,
    numeroFir: string,
    tenantId: string
  ): Promise<string | null> {
    try {
      const elenco = await this.copieClient.elencaCopieCartaceeCaricate(
        numIscrSito,
        { numeroFir },
        tenantId
      )
      // Piu' caricamenti dello stesso FIR: vale l'ultimo.
      const voci = elenco.risultati
        .filter(r => normalizzaNumeroFir(r.numero_fir) === numeroFir && !!r.identificativo)
        .sort((a, b) => (b.data_caricamento ?? '').localeCompare(a.data_caricamento ?? ''))
      return voci[0]?.identificativo ?? null
    } catch (errore) {
      this.logger.warn('Ricerca della copia cartacea caricata non riuscita', {
        tenantId,
        errore: errore instanceof Error ? errore.message : String(errore),
      })
      return null
    }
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
