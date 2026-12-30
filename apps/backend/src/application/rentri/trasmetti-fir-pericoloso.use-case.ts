import { Injectable } from '@nestjs/common'
import { LoggerService } from '../../core/logger/logger.service'
import { verificaFirNonBloccato } from '../../domain/fir/guardia-invio-rentri'
import { rifiutoPericoloso } from '../../domain/fir/rifiuto-pericoloso'
import { IFIRRepository } from '../../domain/fir/repositories/fir-repository.interface'
import { FIR } from '../../domain/fir/aggregates/fir.aggregate'
import { DomainException } from '../../domain/shared/domain-exception'
import { PrismaService } from '../../infrastructure/persistence/prisma.service'
import { NUM_ISCR_SITO_PATTERN } from '../../infrastructure/rentri/rentri-credential.service'
import { estraiProblemDetailsRentri } from '../../infrastructure/rentri/rentri-http-resilienza'
import {
  RentriTrasmissioniClient,
  RisultatoElencoTrasmissioni,
  TrasmissioneDatiItemModel,
} from '../../infrastructure/rentri/rentri-trasmissioni.client'
import { RentriUnitaLocaleService } from '../../infrastructure/rentri/rentri-unita-locale.service'
import { ModuliAttiviService } from '../admin/moduli-attivi.service'
import { haEsitoFinale } from './archivia-xfir-a-esito-finale'
import { RisolviDestinatarioCorrente } from './risolvi-destinatario-corrente'
import { richiestaDiConferma } from './richiesta-di-conferma'
import { ScaricaXfirUseCase } from './scarica-xfir.use-case'
import { eElencoNonLeggibile, sanificaErroreEnte } from './errore-ente-sanificato'
import { identificativiTenant, soggettoCoincide } from './soggetto-tenant-rentri'
import {
  FINESTRA_TRASMISSIONE_IN_CORSO_MS,
  ITrasmissioniRentriRepository,
  MOTIVO_ESITO_INCERTO,
  TrasmissioneRentri,
} from './trasmissioni-rentri.port'
import { IXfirRentriRepository } from './xfir-rentri.port'
import { PollingNonConclusoError } from '../../infrastructure/rentri/polling-non-concluso.error'
import {
  EsitoIncertoEnteError,
  TOLLERANZA_OROLOGI_MS,
  dataEnteInMs,
} from '../../infrastructure/rentri/esito-incerto.error'
import { normalizzaNumeroFir } from './copia-cartacea-condizioni'

export interface ComandoTrasmettiFirPericoloso {
  firId: string
  tenantId: string
  utenteId?: string
  /**
   * Trasmissione fatta dal primo trasportatore PER CONTO del produttore: numero di iscrizione dell'unita' locale del
   * produttore. Ammessa solo se il numero FIR e' stato vidimato al trasportatore (contratto, r. 5149).
   */
  numIscrSitoProduttore?: string
  /**
   * Conferma di ritrasmettere un FIR gia' trasmesso: la nuova trasmissione annulla e sostituisce la precedente.
   * Senza, un FIR gia' trasmesso risponde 409 (niente doppio invio per distrazione).
   */
  sostituisci?: boolean
  /**
   * Conferma di trasmettere anche se un tentativo rimasto senza esito puo' essere arrivato: i dati possono risultare
   * doppi. E' cio' che il 409 `TRASMISSIONE_SEDE_DA_CONFERMARE` ha mostrato a una persona: vale solo per quello.
   */
  confermaSede?: ConfermaSedeTrasmissione
}

/** Cio' che la domanda su un invio che puo' fare doppio mostra e che la conferma rimanda. */
export interface ConfermaSedeTrasmissione {
  /** L'unita' locale da cui l'invio partira'. */
  principale: string
  /** I tentativi senza esito di cui si e' chiesto. */
  tentativi: string[]
  /** Le unita' locali di cui non si puo' controllare l'arrivo. */
  nonVerificate: string[]
  /** Le trasmissioni presso l'ente non attribuibili che la domanda ha elencato. */
  presenti: string[]
}

export interface EsitoTrasmettiFirPericoloso {
  trasmissione: TrasmissioneRentri
  /** La trasmissione che questa ha annullato e sostituito, se c'era. */
  sostituita: TrasmissioneRentri | null
}

/** Opzioni del polling sull'esito dell'estrazione (i test le accorciano). */
export interface OpzioniPollingTrasmissione {
  intervalloMs?: number
  maxTentativi?: number
}

const MESSAGGIO_ESTRAZIONE_NON_CONSENTITA =
  "L'ente non consente a questa unità locale di trasmettere i dati di questo formulario (l'azienda deve essere uno dei suoi soggetti)."
const MESSAGGIO_INVIO_NON_CONSENTITO =
  "L'ente non consente a questa unità locale di trasmettere i dati di questo formulario."
/** `rule` (e codice sulla riga) che dice «da questa unita' locale l'ente ha rifiutato». */
const CODICE_SEDE_RIFIUTATA = 'TRASMISSIONE_NON_CONSENTITA'
/** Lo stesso, per le righe senza codice: si riconosce dal testo. */
const RIFIUTI_DELLA_SEDE: ReadonlySet<string> = new Set([
  MESSAGGIO_ESTRAZIONE_NON_CONSENTITA,
  MESSAGGIO_INVIO_NON_CONSENTITO,
])
const MOTIVO_SEDE_ABBANDONATA =
  "tentativo senza esito su un'unità locale non più utilizzabile: trasmissione confermata dalla sede principale"

const MOTIVO_SENZA_IDENTIFICATIVO = "L'ente non ha restituito l'identificativo della trasmissione."

function rifiutataDallaSede(t: TrasmissioneRentri): boolean {
  return t.codiceErrore
    ? t.codiceErrore === CODICE_SEDE_RIFIUTATA
    : RIFIUTI_DELLA_SEDE.has(t.errore ?? '')
}

/** Il `rule` di un errore di dominio, da conservare sulla riga. */
function codiceDi(errore: unknown): string | undefined {
  const rule = errore instanceof DomainException ? errore.metadata?.rule : undefined
  return typeof rule === 'string' ? rule : undefined
}

/** Invio che l'ente ha accettato ma che il registro non dà per trasmesso: va ritrovato presso l'ente. */
function accettataNonRegistrata(t: TrasmissioneRentri): boolean {
  return (
    t.stato === 'ERRORE' && (!!t.identificativoEnte || t.errore === MOTIVO_SENZA_IDENTIFICATIVO)
  )
}

/** Quello che si sa di un'unità locale con tentativi scaduti e ancora aperti. */
interface SedeAperta {
  sito: string
  /** Dal più recente. */
  aperte: TrasmissioneRentri[]
  /** `null`: l'ente rifiuta (403/404) la lettura delle trasmissioni. */
  elenco: RisultatoElencoTrasmissioni | null
  /** Attiva, mai rifiutata dall'ente e con l'elenco leggibile. */
  utilizzabile: boolean
}

/** Gli identificativi già attribuiti: non quelli di un invio accettato e non registrato, ancora da adottare. */
function identificativiNoti(righe: TrasmissioneRentri[]): Set<string> {
  return new Set(
    righe
      .filter(t => !accettataNonRegistrata(t))
      .map(t => t.identificativoEnte)
      .filter((i): i is string => !!i)
  )
}

function giornoItaliano(quando: number | Date): string {
  return new Date(quando).toLocaleDateString('it-IT', { timeZone: 'Europe/Rome' })
}

/** Le trasmissioni attive presso l'ente per questo FIR che il registro locale non conosce. */
function vociSconosciute(
  elenco: RisultatoElencoTrasmissioni,
  numeroFir: string,
  note: ReadonlySet<string>
): TrasmissioneDatiItemModel[] {
  const attesoNumero = normalizzaNumeroFir(numeroFir)
  return elenco.risultati.filter(
    voce =>
      voce.stato !== 'Annullato' &&
      normalizzaNumeroFir(voce.numero_fir) === attesoNumero &&
      !(voce.identificativo && note.has(voce.identificativo))
  )
}

function elencoCompleto(elenco: RisultatoElencoTrasmissioni): boolean {
  return elenco.paging.totalRecordCount <= elenco.risultati.length && elenco.paging.pageCount <= 1
}

/**
 * La voce presso l'ente che il tentativo `riga` potrebbe aver creato. SOLO se c'è esattamente UN candidato: attivo,
 * per questo FIR, sconosciuto in locale e più recente del tentativo (creazione della riga, meno
 * {@link TOLLERANZA_OROLOGI_MS}). Con zero o più candidati, o un elenco incompleto, `null`: meglio un'incertezza
 * dichiarata che una trasmissione di altri attribuita al tentativo.
 */
function unicoCandidato(
  elenco: RisultatoElencoTrasmissioni,
  riga: TrasmissioneRentri,
  note: ReadonlySet<string>
): TrasmissioneDatiItemModel | null {
  if (!elencoCompleto(elenco)) return null
  const dal = riga.creataIl.getTime() - TOLLERANZA_OROLOGI_MS
  const candidati = vociSconosciute(elenco, riga.numeroFir, note).filter(voce => {
    if (!voce.identificativo) return false
    // Sito oggetto: per conto del produttore è quello del produttore (e non se ne può fare a meno: una
    // trasmissione propria nella finestra non è la nostra); altrimenti, se l'ente lo riporta, è il nostro.
    const sitoOggetto = voce.sito_oggetto_trasmissione?.num_iscr_sito ?? null
    if (riga.numIscrSitoProduttore) {
      if (sitoOggetto !== riga.numIscrSitoProduttore) return false
    } else if (sitoOggetto !== null && sitoOggetto !== riga.numIscrSito) {
      return false
    }
    const quando = dataEnteInMs(voce.data_trasmissione)
    return Number.isFinite(quando) && quando >= dal
  })
  return candidati.length === 1 ? candidati[0] : null
}

/** Le unità di cui non si può dire che cosa sia arrivato. */
function nonVerificate(letture: SedeAperta[], note: ReadonlySet<string>): string[] {
  return letture
    .filter(
      l =>
        !l.elenco ||
        (!elencoCompleto(l.elenco) &&
          vociSconosciute(l.elenco, l.aperte[0].numeroFir, note).length === 0)
    )
    .map(l => l.sito)
}

function erroreInCorso(): DomainException {
  return DomainException.businessRuleViolation(
    'TRASMISSIONE_IN_CORSO',
    'Per questo formulario c’è già una trasmissione in corso: attendi qualche minuto e controlla l’elenco prima di riprovare.'
  )
}

/** Cio' che la domanda mostra di un invio da `destinazione`. */
function cosaMostra(
  letture: SedeAperta[],
  destinazione: string,
  note: ReadonlySet<string>
): ConfermaSedeTrasmissione {
  return {
    principale: destinazione,
    tentativi: letture.flatMap(l => l.aperte.map(t => t.id)),
    nonVerificate: nonVerificate(letture, note),
    presenti: letture.flatMap(l =>
      l.elenco
        ? vociSconosciute(l.elenco, l.aperte[0].numeroFir, note).map(
            v => v.identificativo ?? `${l.sito}:${v.data_trasmissione}`
          )
        : []
    ),
  }
}

/** Il si' vale solo se cio' che la persona ha visto copre tutto lo stato di adesso. */
function confermaVale(
  confermata: ConfermaSedeTrasmissione | undefined,
  adesso: ConfermaSedeTrasmissione
): boolean {
  if (!confermata || confermata.principale !== adesso.principale) return false
  return (['tentativi', 'nonVerificate', 'presenti'] as const).every(campo =>
    adesso[campo].every(v => confermata[campo].includes(v))
  )
}

/** La domanda prima di un invio che potrebbe fare doppio. `bloccate`: le unità da cui non si può più operare. */
function daConfermareInvio(
  letture: SedeAperta[],
  bloccate: string[],
  destinazione: string,
  note: ReadonlySet<string>
): DomainException {
  const ignote = nonVerificate(letture, note)
  const sedi = [
    ...new Set(bloccate.length > 0 ? [...bloccate, ...ignote] : letture.map(l => l.sito)),
  ]
  const da =
    sedi.length > 1 ? `dalle unità locali ${sedi.join(', ')}` : `dall'unità locale ${sedi[0]}`
  const risultano = letture
    .flatMap(l =>
      l.elenco
        ? vociSconosciute(l.elenco, l.aperte[0].numeroFir, note).map(voce => {
            const quando = dataEnteInMs(voce.data_trasmissione)
            const del = Number.isFinite(quando) ? ` del ${giornoItaliano(quando)}` : ''
            return ` Presso l'ente risulta già una trasmissione da ${l.sito}${del}.`
          })
        : []
    )
    .join('')
  const controllo =
    ignote.length > 0
      ? ` Per ${ignote.join(', ')} non si può controllare se i dati sono arrivati.`
      : ''
  const unita = bloccate.length > 0 ? 'unità locale principale' : 'unità locale'
  const seguito =
    controllo || risultano
      ? `${controllo}${risultano} Trasmettendo dall'${unita} ${destinazione} possono risultare trasmessi due volte. Controlla sul portale RENTRI, poi conferma se vuoi trasmettere lo stesso.`
      : ` Presso l'ente non risulta alcuna trasmissione di questo formulario: conferma se vuoi trasmettere dall'unità locale principale ${destinazione}.`
  return richiestaDiConferma(
    'TRASMISSIONE_SEDE_DA_CONFERMARE',
    `Un tentativo di trasmissione ${da} è rimasto senza esito${
      bloccate.length > 0 ? " e oggi l'ente rifiuta quell'unità, o non è più attiva" : ''
    }.${seguito}`,
    cosaMostra(letture, destinazione, note)
  )
}

/** Messaggio dell'ente su una risposta 400, per l'utente. */
function dettaglioEnte(errore: unknown): string {
  const dettaglio = (errore as { problemDetail?: unknown } | null)?.problemDetail
  const titolo = (errore as { problemTitle?: unknown } | null)?.problemTitle
  return [titolo, dettaglio]
    .filter((v): v is string => typeof v === 'string' && v !== '')
    .join(': ')
}

function messaggiValidazione(validazione: unknown): string {
  const testi = (Array.isArray(validazione) ? validazione : [])
    .map(m => {
      const v = m as { campo?: string; codice_messaggio?: string }
      return [v.campo, v.codice_messaggio].filter(Boolean).join(' ')
    })
    .filter(t => t !== '')
  return testi.length > 0 ? testi.join('; ') : 'nessun dettaglio'
}

/**
 * Trasmissione dei dati di un FIR con rifiuti pericolosi all'ente (FIR in viaggio, P12; D.M. 59/2023). SEMPRE un
 * gesto dell'utente: nessun job la lancia.
 *
 * Passi: ultimo xFIR archiviato (P9; riscaricato se lo stato e' cambiato) → `estrai` (asincrona, polling sull'esito) →
 * i dati estratti vanno al `POST trasmissioni/operatore/{sito}` COSI' COME l'ente li ha estratti (non si ricostruiscono
 * in locale). La risposta e' sincrona con l'identificativo. Ritrasmettere annulla e sostituisce la precedente.
 *
 * Precondizioni locali, PRIMA di qualunque rete: modulo attivo, FIR legato e non bloccato, con rifiuto pericoloso
 * (EER con asterisco o HP), formulario in stato finale, l'azienda compare fra i soggetti del FIR e ha un'unita'
 * locale RENTRI. «Per conto del produttore»: solo il primo trasportatore e solo se il numero FIR e' nella scorta
 * vidimata dell'azienda.
 */
@Injectable()
export class TrasmettiFirPericolosoUseCase {
  constructor(
    private readonly firRepository: IFIRRepository,
    private readonly client: RentriTrasmissioniClient,
    private readonly scarica: ScaricaXfirUseCase,
    private readonly xfirArchivio: IXfirRentriRepository,
    private readonly trasmissioni: ITrasmissioniRentriRepository,
    private readonly unitaLocale: RentriUnitaLocaleService,
    private readonly moduli: ModuliAttiviService,
    private readonly prisma: PrismaService,
    private readonly destinatarioCorrente: RisolviDestinatarioCorrente,
    private readonly logger: LoggerService,
    private readonly polling?: OpzioniPollingTrasmissione
  ) {
    this.logger.setContext('TrasmettiFirPericolosoUseCase')
  }

  async execute(comando: ComandoTrasmettiFirPericoloso): Promise<EsitoTrasmettiFirPericoloso> {
    const { firId, tenantId } = comando

    // --- Precondizioni locali, PRIMA di qualunque rete ---
    const fir = await this.leggiFir(firId, tenantId)
    await this.verificaModulo(tenantId)
    verificaFirNonBloccato(fir)
    const numeroFir = fir.rentriNumeroFir as string
    if (!rifiutoPericoloso(fir.rifiuto)) {
      throw DomainException.businessRuleViolation(
        'TRASMISSIONE_NON_PERICOLOSO',
        'La trasmissione dei dati riguarda i FIR con rifiuti pericolosi: questo rifiuto non ha né codice EER con asterisco né caratteristiche di pericolo.'
      )
    }
    if (!haEsitoFinale(fir.rentriStatoFormulario)) {
      throw DomainException.businessRuleViolation(
        'TRASMISSIONE_STATO_NON_AMMESSO',
        'I dati si trasmettono quando il formulario è Accettato o RespintoAccettatoParzialmente: ' +
          `presso l'ente è «${fir.rentriStatoFormulario ?? 'sconosciuto'}».`
      )
    }
    const identificativi = await identificativiTenant(this.prisma, tenantId)
    const primoTrasportatore = soggettoCoincide(
      identificativi,
      fir.trasportatore?.codiceFiscale,
      fir.trasportatore?.partitaIva
    )
    // L'azione puo' leggere dall'ente chi e' il destinatario corrente (destinatario successivo, P8); le altre
    // condizioni, locali, si valutano per prime.
    const compare =
      primoTrasportatore ||
      soggettoCoincide(identificativi, fir.produttore?.codiceFiscale, fir.produttore?.partitaIva) ||
      soggettoCoincide(
        identificativi,
        fir.destinatario?.codiceFiscale,
        fir.destinatario?.partitaIva
      ) ||
      fir.trasportatoriAggiuntivi.some(t =>
        soggettoCoincide(identificativi, t.codiceFiscale, t.partitaIva)
      ) ||
      (await this.destinatarioCorrente.aziendaEDestinatario(fir, tenantId))
    if (!compare) {
      throw DomainException.businessRuleViolation(
        'TRASMISSIONE_SOLO_SOGGETTI_DEL_FIR',
        'I dati li trasmette uno dei soggetti del formulario: la tua azienda non compare in questo FIR.'
      )
    }
    const sede = await this.unitaLocale.getPrincipale(tenantId)
    if (!sede) {
      throw DomainException.businessRuleViolation(
        'UNITA_LOCALE_MANCANTE',
        'Configura prima la tua unità locale RENTRI: i dati si trasmettono a nome di un’unità locale.'
      )
    }
    const numIscrSitoProduttore = comando.numIscrSitoProduttore?.trim() || undefined
    if (numIscrSitoProduttore) {
      await this.verificaPerContoDelProduttore(
        fir,
        numeroFir,
        tenantId,
        primoTrasportatore,
        numIscrSitoProduttore
      )
    }
    // La trasmissione in vigore si cerca su TUTTE le sedi: la principale puo' essere cambiata. Si opera dalla sede
    // della riga gia' presente (in vigore, altrimenti tentativo ancora aperto): l'ente sostituisce solo a parita' di
    // unita' locale, e un esito incerto si cerca dove e' partito.
    const inVigore = await this.trasmissioni.inVigore(tenantId, firId)
    const righe = await this.trasmissioni.elencaDelFir(tenantId, firId)
    const aperte = righe.filter(t => t.stato === 'ESTRATTA')
    const [aperta] = aperte
    // Subito: scaricare l'xFIR può durare quanto basta a far scadere la finestra, e si invierebbe senza rileggere.
    const inAttesa = aperte.some(
      t => Date.now() - t.aggiornataIl.getTime() < FINESTRA_TRASMISSIONE_IN_CORSO_MS
    )
    if (inAttesa && (!inVigore || comando.sostituisci)) throw erroreInCorso()
    let sito = inVigore?.numIscrSito ?? aperta?.numIscrSito ?? sede.numIscrSito
    if (inVigore && !comando.sostituisci) {
      throw this.erroreGiaPresente(inVigore, righe)
    }
    // Prima di inviare o di chiedere, ogni unità con un tentativo scaduto e ancora aperto si rilegge presso l'ente.
    // Sostituendo, contano solo i tentativi successivi alla trasmissione in vigore: i precedenti sono superati.
    const daRileggere = righe.filter(
      t =>
        (t.stato === 'ESTRATTA' || accettataNonRegistrata(t)) &&
        (!inVigore || t.creataIl > inVigore.creataIl)
    )
    const letture = await this.leggiSediAperte(daRileggere, righe, numeroFir, tenantId)
    await this.adottaSeGiaPresente(letture, righe, tenantId)
    const note = identificativiNoti(righe)
    // Decide una persona se un'unità di prima non si può più usare, o se presso l'ente c'è una trasmissione attiva
    // che non si sa attribuire: in entrambi i casi un invio potrebbe fare doppio.
    // La sostituzione resta sulla sua unità locale (l'ente sostituisce solo a parità di unità): nessun ripiego.
    const bloccate = inVigore
      ? []
      : letture.filter(l => l.sito !== sede.numIscrSito && !l.utilizzabile).map(l => l.sito)
    const dubbie = letture.some(
      l => l.elenco && vociSconosciute(l.elenco, numeroFir, note).length > 0
    )
    const daConfermare = bloccate.length > 0 || dubbie || nonVerificate(letture, note).length > 0
    let abbandonate: TrasmissioneRentri[] = []
    if (bloccate.length > 0) sito = sede.numIscrSito
    if (daConfermare && !confermaVale(comando.confermaSede, cosaMostra(letture, sito, note))) {
      throw daConfermareInvio(letture, bloccate, sito, note)
    }
    if (bloccate.length > 0) {
      abbandonate = aperte.filter(t => t.numIscrSito !== sede.numIscrSito)
    }
    /** Un rifiuto dell'ente da un'unità di prima non è un vicolo cieco: si dice come uscirne. */
    const rifiutoFinale = (errore: unknown): unknown => {
      if (
        !(errore instanceof DomainException) ||
        errore.metadata?.rule !== 'TRASMISSIONE_NON_CONSENTITA'
      ) {
        return errore
      }
      if (inVigore) {
        return DomainException.businessRuleViolation(
          'TRASMISSIONE_NON_CONSENTITA',
          `${String(errore.metadata.details)} La trasmissione in vigore è partita dall'unità locale ${sito}: per sostituirla o annullarla usa il portale RENTRI.`
        )
      }
      return sito !== sede.numIscrSito && letture.some(l => l.sito === sito)
        ? daConfermareInvio(letture, [sito], sede.numIscrSito, note)
        : errore
    }

    // --- xFIR da cui estrarre i dati: l'ultimo archiviato, rinfrescato se lo stato e' cambiato ---
    let xfir = await this.xfirArchivio.ultimo(tenantId, firId)
    if (!xfir || xfir.statoFormulario !== fir.rentriStatoFormulario) {
      await this.scarica.execute({ firId, tenantId, origine: 'MANUALE' })
      xfir = await this.xfirArchivio.ultimo(tenantId, firId)
    }
    if (!xfir) {
      throw DomainException.businessRuleViolation(
        'XFIR_NON_DISPONIBILE',
        "L'ente non ha ancora un xFIR per questo formulario: non ci sono dati da trasmettere."
      )
    }

    // --- Riserva dell'estrazione, PRIMA di chiamare l'ente ---
    // Atomica per FIR: un secondo invio parallelo (doppio clic, due schede) non estrae e non trasmette due volte.
    const codiceEer = fir.rifiuto.cerCode.replace(/\s+/g, '').slice(0, 10)
    const riserva = await this.trasmissioni.riservaEstratta(
      tenantId,
      {
        firId,
        numeroFir,
        numIscrSito: sito,
        numIscrSitoProduttore: numIscrSitoProduttore ?? null,
        xfirSha256: xfir.sha256,
        codiceEer,
        utenteId: comando.utenteId ?? null,
      },
      inVigore?.id ?? null
    )
    if (riserva.esito === 'IN_CORSO') throw erroreInCorso()
    if (riserva.esito === 'CAMBIATA') {
      // Un'altra richiesta ha trasmesso (o sostituito) mentre questa aspettava: la scelta si rifa' sullo stato nuovo.
      throw DomainException.businessRuleViolation(
        comando.sostituisci ? 'TRASMISSIONE_IN_CORSO' : 'TRASMISSIONE_GIA_PRESENTE',
        comando.sostituisci
          ? 'La trasmissione di questo formulario è cambiata mentre la richiedevi: ricarica l’elenco e conferma di nuovo la sostituzione.'
          : 'I dati di questo FIR sono stati trasmessi proprio ora: ricarica l’elenco. Una nuova trasmissione annulla e sostituisce la precedente e va confermata.'
      )
    }
    const riga = riserva.riga
    if (daConfermare) {
      await this.registraConferma(abbandonate, nonVerificate(letture, note), riga, comando)
    }

    // --- Estrazione dei dati (asincrona) ---
    let formulario: Record<string, unknown>
    try {
      const estratto = await this.estrai(
        sito,
        numeroFir,
        xfir.contenuto.toString('base64'),
        tenantId,
        transazioneId => this.trasmissioni.collegaTransazione(tenantId, riga.id, transazioneId)
      )
      formulario = estratto.formulario
    } catch (errore) {
      // L'estrazione non e' andata a buon fine: il tentativo resta tracciato e non blocca il prossimo.
      try {
        await this.trasmissioni.segnaErrore(
          tenantId,
          riga.id,
          errore instanceof DomainException
            ? String(errore.metadata?.details ?? errore.message)
            : 'Estrazione non riuscita',
          undefined,
          codiceDi(errore)
        )
      } catch {
        // Il motivo originale e' piu' utile di un secondo errore di scrittura.
      }
      throw rifiutoFinale(errore)
    }

    // Estrazione conclusa: l'operazione avanza, la finestra «in corso» riparte prima dell'invio (che puo' essere lungo).
    await this.trasmissioni.rinnovaFinestra(tenantId, riga.id)

    // --- Trasmissione (sincrona) ---
    let identificativo: string | null
    try {
      const risposta = await this.client.inviaTrasmissione(
        sito,
        formulario,
        numIscrSitoProduttore ? { numIscrSitoProduttore } : undefined,
        tenantId
      )
      identificativo = risposta?.identificativo ?? null
    } catch (errore) {
      if (errore instanceof EsitoIncertoEnteError) {
        // Il POST e' partito (uno solo, mai ripetuto) ma non si sa se l'ente l'ha acquisito: si cerca presso l'ente.
        const trovato = await this.cercaTrasmissionePresso(riga, tenantId)
        if (!trovato) {
          // Niente da adottare: la riga RESTA `ESTRATTA` con `aggiornata_il = now()`, cosi' la finestra di 10 minuti
          // blocca un secondo invio finche' l'ente potrebbe ancora elaborare il primo.
          try {
            await this.trasmissioni.segnaIncerta(tenantId, riga.id, MOTIVO_ESITO_INCERTO)
          } catch (erroreScrittura) {
            this.logger.warn('Esito incerto della trasmissione non registrato sulla riga', {
              firId,
              tenantId,
              errore:
                erroreScrittura instanceof Error
                  ? erroreScrittura.message
                  : String(erroreScrittura),
            })
          }
          this.logger.warn(
            'Trasmissione dei dati: esito incerto presso l’ente, nessun nuovo invio',
            {
              firId,
              tenantId,
              numeroFir,
            }
          )
          throw errore
        }
        this.logger.info('Trasmissione dei dati ritrovata presso l’ente dopo un esito incerto', {
          firId,
          tenantId,
          numeroFir,
        })
        identificativo = trovato
      } else {
        const traduzione = this.traduciErroreInvio(errore)
        await this.trasmissioni.segnaErrore(
          tenantId,
          riga.id,
          traduzione instanceof DomainException
            ? String(traduzione.metadata?.details ?? traduzione.message)
            : 'Trasmissione non riuscita',
          undefined,
          codiceDi(traduzione)
        )
        throw rifiutoFinale(traduzione)
      }
    }
    if (!identificativo) {
      await this.trasmissioni.segnaErrore(tenantId, riga.id, MOTIVO_SENZA_IDENTIFICATIVO)
      throw DomainException.businessRuleViolation(
        'TRASMISSIONE_ESITO_ILLEGGIBILE',
        "L'ente ha risposto senza l'identificativo della trasmissione: verifica sul portale e riprova."
      )
    }

    // L'ente ha accettato: da qui l'identificativo non si perde piu', nemmeno se il registro locale non si aggiorna.
    let trasmessa: TrasmissioneRentri | null = null
    let causa: Error | undefined
    try {
      trasmessa = await this.trasmissioni.segnaTrasmessa(tenantId, riga.id, identificativo)
      // Nulla da promuovere perche' un'altra richiesta l'ha gia' fatto con lo stesso identificativo: e' riuscita.
      if (!trasmessa) {
        const attuale = await this.trasmissioni.leggi(tenantId, riga.id)
        if (attuale?.stato === 'TRASMESSA' && attuale.identificativoEnte === identificativo) {
          trasmessa = attuale
        }
      }
    } catch (errore) {
      causa = errore as Error
    }
    if (!trasmessa) {
      this.logger.error('Trasmissione accettata dall’ente ma non registrata', causa, {
        firId,
        tenantId,
        numeroFir,
        identificativoEnte: identificativo,
      })
      try {
        await this.trasmissioni.segnaErrore(
          tenantId,
          riga.id,
          `Accettata dall'ente con identificativo ${identificativo}, ma non registrata: ritrasmetti per allinearti.`,
          identificativo
        )
      } catch {
        // Il log sopra ha gia' l'identificativo.
      }
      throw DomainException.businessRuleViolation(
        'TRASMISSIONE_ESITO_ILLEGGIBILE',
        'La trasmissione è stata accettata dall’ente ma non è stato possibile registrarla: ritrasmetti per allinearti (la nuova sostituisce quella già accettata).'
      )
    }
    // Solo ora che la nuova è registrata: prima, un invio fallito lascerebbe quei tentativi senza più controllo.
    await this.chiudiAbbandonati(tenantId, abbandonate)
    const sostituita = inVigore ? await this.trasmissioni.leggi(tenantId, inVigore.id) : null
    this.logger.info('Dati del FIR pericoloso trasmessi', {
      firId,
      tenantId,
      numeroFir,
      perConto: !!numIscrSitoProduttore,
      sostituisce: !!sostituita && sostituita.stato === 'ANNULLATA',
    })
    return {
      trasmissione: trasmessa,
      sostituita: sostituita && sostituita.stato === 'ANNULLATA' ? sostituita : null,
    }
  }

  private erroreGiaPresente(
    inVigore: TrasmissioneRentri,
    righe: TrasmissioneRentri[]
  ): DomainException {
    const sedi = [...new Set(righe.filter(t => t.stato === 'TRASMESSA').map(t => t.numIscrSito))]
    const quando = inVigore.trasmessaIl
      ? ` il ${inVigore.trasmessaIl.toLocaleDateString('it-IT', { timeZone: 'Europe/Rome' })}`
      : ''
    const altre =
      sedi.length > 1
        ? ` Risultano trasmissioni in vigore da più unità locali (${sedi.join(', ')}): la sostituzione vale solo per ${inVigore.numIscrSito}, le altre restano.`
        : ''
    return DomainException.businessRuleViolation(
      'TRASMISSIONE_GIA_PRESENTE',
      `I dati di questo FIR sono già stati trasmessi${quando} dall'unità locale ${inVigore.numIscrSito}: ` +
        `una nuova trasmissione annulla e sostituisce la precedente. Conferma la sostituzione per procedere.${altre}`
    )
  }

  /**
   * Le unità locali dei tentativi scaduti, ciascuna con l'elenco delle trasmissioni presso l'ente (anche se non è
   * più attiva o ha già rifiutato). Un 403/404 dice solo che non si può leggere; un altro errore (5xx, timeout)
   * risale: non si sa nulla, e non parte niente.
   */
  private async leggiSediAperte(
    aperte: TrasmissioneRentri[],
    righe: TrasmissioneRentri[],
    numeroFir: string,
    tenantId: string
  ): Promise<SedeAperta[]> {
    if (aperte.length === 0) return []
    const unita = await this.unitaLocale.listForTenant(tenantId)
    const letture: SedeAperta[] = []
    for (const sito of new Set(aperte.map(t => t.numIscrSito))) {
      const delSito = aperte.filter(t => t.numIscrSito === sito)
      const attiva = !!unita.find(u => u.numIscrSito === sito)?.attiva
      const giaRifiutata = righe.some(
        t =>
          t.numIscrSito === sito &&
          t.stato === 'ERRORE' &&
          rifiutataDallaSede(t) &&
          t.aggiornataIl >= delSito[0].aggiornataIl
      )
      let elenco: RisultatoElencoTrasmissioni | null = null
      try {
        elenco = await this.leggiPresso(
          sito,
          numeroFir,
          delSito.some(t => !!t.numIscrSitoProduttore),
          tenantId
        )
      } catch (errore) {
        if (!eElencoNonLeggibile(errore)) throw sanificaErroreEnte(errore)
      }
      letture.push({
        sito,
        aperte: delSito,
        elenco,
        utilizzabile: attiva && !giaRifiutata && elenco !== null,
      })
    }
    return letture
  }

  /**
   * Un tentativo aperto di cui l'ente ha già la trasmissione si registra come trasmesso, e non parte nient'altro:
   * nemmeno con una conferma.
   */
  private async adottaSeGiaPresente(
    letture: SedeAperta[],
    righe: TrasmissioneRentri[],
    tenantId: string
  ): Promise<void> {
    const note = identificativiNoti(righe)
    const adottate: string[] = []
    for (const { sito, aperte, elenco } of letture) {
      if (!elenco) continue
      // Prima chi ha già un identificativo: quello non può andare a un altro tentativo.
      const inOrdine = [...aperte].sort(
        (a, b) => Number(!!b.identificativoEnte) - Number(!!a.identificativoEnte)
      )
      for (const riga of inOrdine) {
        const voce = riga.identificativoEnte
          ? elenco.risultati.find(
              v => v.identificativo === riga.identificativoEnte && v.stato !== 'Annullato'
            )
          : unicoCandidato(elenco, riga, note)
        if (!voce) continue
        const identificativo = voce.identificativo as string
        const quando = dataEnteInMs(voce.data_trasmissione)
        const trasmessaIl = Number.isFinite(quando) ? new Date(quando) : undefined
        const promossa = await this.trasmissioni.segnaTrasmessa(tenantId, riga.id, identificativo, {
          trasmessaIl,
          daErrore: riga.stato === 'ERRORE',
        })
        if (!promossa) {
          throw DomainException.businessRuleViolation(
            'TRASMISSIONE_IN_CORSO',
            'La trasmissione di questo formulario è cambiata mentre la richiedevi: ricarica l’elenco e riprova.'
          )
        }
        note.add(identificativo)
        adottate.push(trasmessaIl ? `${sito} (del ${giornoItaliano(trasmessaIl)})` : sito)
        this.logger.info('Trasmissione dei dati ritrovata presso l’ente, nessun nuovo invio', {
          firId: riga.firId,
          tenantId,
          numeroFir: riga.numeroFir,
        })
        break
      }
    }
    if (adottate.length > 0) {
      throw DomainException.businessRuleViolation(
        'TRASMISSIONE_GIA_PRESENTE',
        `Il tentativo rimasto senza esito era arrivato all'ente, dall'unità locale ${adottate.join(', ')}: ora è registrato e non è stato inviato nulla. Una nuova trasmissione lo annulla e sostituisce e va confermata.`
      )
    }
  }

  private async chiudiAbbandonati(
    tenantId: string,
    abbandonate: TrasmissioneRentri[]
  ): Promise<void> {
    for (const t of abbandonate) {
      try {
        await this.trasmissioni.segnaErrore(tenantId, t.id, MOTIVO_SEDE_ABBANDONATA)
      } catch (errore) {
        this.logger.warn('Tentativo abbandonato non chiuso', {
          tenantId,
          firId: t.firId,
          errore: errore instanceof Error ? errore.message : String(errore),
        })
      }
    }
  }

  /** La conferma dell'utente: traccia chi l'ha data, prima dell'invio (senza, non si trasmette). */
  private async registraConferma(
    abbandonate: TrasmissioneRentri[],
    unitaNonVerificate: string[],
    nuova: TrasmissioneRentri,
    comando: ComandoTrasmettiFirPericoloso
  ): Promise<void> {
    const { tenantId, firId } = comando
    try {
      await this.prisma.activityLog.create({
        data: {
          tenantId,
          userId: comando.utenteId ?? null,
          firId,
          ...(abbandonate.length > 0
            ? {
                action: 'RENTRI_TRASMISSIONE_SEDE_PRINCIPALE_CONFERMATA',
                description:
                  'Confermata la trasmissione dalla sede principale: i dati potrebbero risultare trasmessi due volte',
              }
            : {
                action: 'RENTRI_TRASMISSIONE_DOPPIONE_CONFERMATO',
                description:
                  'Confermata la trasmissione con un tentativo senza esito: i dati potrebbero risultare trasmessi due volte',
              }),
          metadata: {
            numeroFir: nuova.numeroFir,
            unitaLocale: nuova.numIscrSito,
            unitaLocaliAbbandonate: [...new Set(abbandonate.map(t => t.numIscrSito))],
            unitaLocaliNonVerificate: unitaNonVerificate,
          },
        },
      })
    } catch (errore) {
      await this.trasmissioni.segnaErrore(tenantId, nuova.id, 'Trasmissione non avviata')
      throw errore
    }
  }

  private leggiPresso(
    numIscrSito: string,
    numeroFir: string,
    perContoDelProduttore: boolean,
    tenantId: string
  ): Promise<RisultatoElencoTrasmissioni> {
    return this.client.elencaTrasmissioni(
      numIscrSito,
      {
        numeroFir,
        stato: 'Attivo',
        ...(perContoDelProduttore ? { includiTrasportatorePerContoProduttore: true } : {}),
      },
      tenantId
    )
  }

  /**
   * Dopo un esito incerto dell'invio: cerca presso l'ente la trasmissione che il nostro POST potrebbe aver creato.
   * Senza un {@link unicoCandidato}, o se la lettura non riesce, `null`.
   */
  private async cercaTrasmissionePresso(
    riga: TrasmissioneRentri,
    tenantId: string
  ): Promise<string | null> {
    try {
      const elenco = await this.leggiPresso(
        riga.numIscrSito,
        riga.numeroFir,
        !!riga.numIscrSitoProduttore,
        tenantId
      )
      const note = identificativiNoti(await this.trasmissioni.elencaDelFir(tenantId, riga.firId))
      return unicoCandidato(elenco, riga, note)?.identificativo ?? null
    } catch (errore) {
      this.logger.warn('Ricerca della trasmissione presso l’ente non riuscita', {
        tenantId,
        errore: errore instanceof Error ? errore.message : String(errore),
      })
      return null
    }
  }

  private async estrai(
    numIscrSito: string,
    numeroFir: string,
    xfirBase64: string,
    tenantId: string,
    registraTransazione: (transazioneId: string) => Promise<void>
  ): Promise<{ transazioneId: string; formulario: Record<string, unknown> }> {
    let transazioneId: string
    let esito: unknown
    try {
      const avvio = await this.client.estraiDatiXfir(
        numIscrSito,
        numeroFir,
        xfirBase64,
        undefined,
        tenantId
      )
      transazioneId = avvio.transazioneId
      await registraTransazione(transazioneId)
      esito = await this.client.attendiEsitoEstrazione(transazioneId, this.polling, tenantId)
    } catch (errore) {
      throw this.traduciErroreEstrazione(errore)
    }
    const radice = (esito ?? {}) as {
      errore?: boolean
      validazione?: unknown
      esito?: { formulario?: Record<string, unknown> | null } | null
      formulario?: Record<string, unknown> | null
    }
    if (radice.errore) {
      throw DomainException.businessRuleViolation(
        'TRASMISSIONE_ESTRAZIONE_RIFIUTATA',
        `L'ente non riesce a estrarre i dati dall'xFIR: ${messaggiValidazione(radice.validazione)}`
      )
    }
    const formulario = radice.esito?.formulario ?? radice.formulario ?? null
    if (!formulario || typeof formulario !== 'object') {
      throw DomainException.businessRuleViolation(
        'TRASMISSIONE_ESITO_ILLEGGIBILE',
        "L'ente ha concluso l'estrazione ma non ha restituito i dati da trasmettere: riprova fra qualche istante."
      )
    }
    return { transazioneId, formulario }
  }

  private async verificaPerContoDelProduttore(
    fir: FIR,
    numeroFir: string,
    tenantId: string,
    primoTrasportatore: boolean,
    numIscrSitoProduttore: string
  ): Promise<void> {
    if (!NUM_ISCR_SITO_PATTERN.test(numIscrSitoProduttore)) {
      throw DomainException.businessRuleViolation(
        'TRASMISSIONE_PRODUTTORE_NON_VALIDO',
        'Il numero di iscrizione dell’unità locale del produttore non è nel formato dell’ente (es. OP1234ABC000001-AB0001).'
      )
    }
    if (!primoTrasportatore) {
      throw DomainException.businessRuleViolation(
        'TRASMISSIONE_PER_CONTO_NON_AMMESSA',
        'La trasmissione per conto del produttore la fa il primo trasportatore del formulario: la tua azienda non lo è.'
      )
    }
    // Il numero FIR deve essere stato vidimato AL trasportatore: cioe' uscire dalla scorta vidimata dell'azienda.
    const vidimato = await this.prisma.rentriNumeroVidimato.findFirst({
      where: { tenantId, firId: fir.id, numeroFir },
      select: { id: true },
    })
    if (!vidimato) {
      throw DomainException.businessRuleViolation(
        'TRASMISSIONE_PER_CONTO_NON_AMMESSA',
        'Per trasmettere per conto del produttore il numero del formulario deve essere stato vidimato al trasportatore: ' +
          'questo numero non risulta dalla scorta vidimata della tua azienda.'
      )
    }
  }

  private traduciErroreEstrazione(errore: unknown): unknown {
    if (errore instanceof DomainException) return errore
    const status =
      (errore as { status?: unknown } | null)?.status ??
      (errore as { response?: { status?: unknown } } | null)?.response?.status
    if (status === 400) {
      const grezzo = (errore as { response?: { data?: unknown } } | null)?.response?.data
      const { title, detail } = estraiProblemDetailsRentri(grezzo)
      return DomainException.businessRuleViolation(
        'TRASMISSIONE_ESTRAZIONE_RIFIUTATA',
        `L'ente non accetta l'xFIR per l'estrazione: ${dettaglioEnte(errore) || [title, detail].filter(Boolean).join(': ') || 'richiesta non valida'}.`
      )
    }
    if (status === 403 || status === 404) {
      return DomainException.businessRuleViolation(
        'TRASMISSIONE_NON_CONSENTITA',
        MESSAGGIO_ESTRAZIONE_NON_CONSENTITA
      )
    }
    if (errore instanceof PollingNonConclusoError) {
      return DomainException.businessRuleViolation(
        'TRASMISSIONE_ELABORAZIONE_NON_CONCLUSA',
        "L'ente non ha ancora concluso l'estrazione dei dati: riprova fra qualche istante."
      )
    }
    return errore
  }

  private traduciErroreInvio(errore: unknown): unknown {
    if (errore instanceof DomainException) return errore
    const status = (errore as { status?: unknown } | null)?.status
    if (status === 400) {
      return DomainException.businessRuleViolation(
        'TRASMISSIONE_RIFIUTATA_DALL_ENTE',
        `L'ente non accetta la trasmissione: ${dettaglioEnte(errore) || 'richiesta non valida'}.`
      )
    }
    if (status === 403 || status === 404) {
      return DomainException.businessRuleViolation(
        'TRASMISSIONE_NON_CONSENTITA',
        MESSAGGIO_INVIO_NON_CONSENTITO
      )
    }
    return errore
  }

  private async leggiFir(firId: string, tenantId: string): Promise<FIR> {
    const fir = await this.firRepository.findById(firId)
    if (!fir || fir.tenantId !== tenantId) {
      throw DomainException.notFound('FIR', firId)
    }
    if (!fir.rentriNumeroFir) {
      throw DomainException.businessRuleViolation(
        'FIR_NON_LEGATO_RENTRI',
        'Questo FIR non è legato a un formulario RENTRI: non ci sono dati da trasmettere.'
      )
    }
    return fir
  }

  private async verificaModulo(tenantId: string): Promise<void> {
    if (!(await this.moduli.moduliAttivi(tenantId)).includes('rentri')) {
      throw DomainException.businessRuleViolation(
        'MODULO_NON_ATTIVO',
        "Il modulo RENTRI non è attivo per l'azienda: i dati non possono essere trasmessi."
      )
    }
  }
}
