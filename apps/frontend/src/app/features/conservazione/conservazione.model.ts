/**
 * Modelli del versamento al conservatore (C10): rispecchiano le risposte di `/conservazione/*`
 * (DTO e servizi di lettura del backend, C4 e C7). Nessuna risposta porta byte di documenti.
 */

import { InjectionToken } from '@angular/core'
import { environment } from '../../../environments/environment'
import { codiceErrore, leggiErroriAzione } from '../listino/errori-azione'

export type CodiceConservatore = 'fake' | 'aruba'
export type AmbienteConservazione = 'TEST' | 'PRODUZIONE'
export type TipoDocumentoConservazione = 'REGISTRO' | 'FIR' | 'FATTURA'

export const STATI_PACCHETTO = [
  'DA_VERSARE',
  'IN_VERSAMENTO',
  'INCERTO',
  'VERSATO',
  'CONSERVATO',
  'RIFIUTATO',
  'ERRORE_VERSAMENTO',
  'ANNULLATO',
] as const
export type StatoPacchetto = (typeof STATI_PACCHETTO)[number]

export const CONSERVATORI_ETICHETTE: Record<CodiceConservatore, string> = {
  fake: 'Prova (fake, solo collaudo)',
  aruba: 'Aruba',
}

export const AMBIENTI_ETICHETTE: Record<AmbienteConservazione, string> = {
  TEST: 'Test',
  PRODUZIONE: 'Produzione',
}

export const TIPI_DOCUMENTO_ETICHETTE: Record<TipoDocumentoConservazione, string> = {
  REGISTRO: 'Registro',
  FIR: 'FIR (xFIR)',
  FATTURA: 'Fattura',
}

export const TIPI_DOCUMENTO: readonly TipoDocumentoConservazione[] = ['REGISTRO', 'FIR', 'FATTURA']

export const PASSI_ONBOARDING_ETICHETTE: Record<string, string> = {
  CONTRATTO_CONSERVATORE: 'Contratto con il conservatore firmato',
  ATTO_NOMINA_RESPONSABILE: 'Atto di nomina del responsabile della conservazione',
  CLASSI_DOCUMENTALI_CONFIGURATE: 'Classi documentali configurate presso il conservatore',
  DPA_ACCETTATO: 'Accordo sul trattamento dei dati (DPA) accettato',
}

export type SeveritaVersamento = 'successo' | 'info' | 'avviso' | 'errore'

/** Etichetta (italiano) e severità del badge di ogni stato di un pacchetto. */
export const STATI_PACCHETTO_VOCI: Readonly<
  Record<StatoPacchetto, { etichetta: string; severita: SeveritaVersamento }>
> = {
  DA_VERSARE: { etichetta: 'Da versare', severita: 'info' },
  IN_VERSAMENTO: { etichetta: 'In versamento', severita: 'info' },
  INCERTO: { etichetta: 'Da verificare', severita: 'avviso' },
  VERSATO: { etichetta: 'Versato', severita: 'info' },
  CONSERVATO: { etichetta: 'Conservato', severita: 'successo' },
  RIFIUTATO: { etichetta: 'Rifiutato', severita: 'errore' },
  ERRORE_VERSAMENTO: { etichetta: 'Errore di versamento', severita: 'errore' },
  ANNULLATO: { etichetta: 'Annullato', severita: 'avviso' },
}

/** Stati in cui il pacchetto e' ancora in lavorazione: la pagina si rilegge da sola. */
export const STATI_PACCHETTO_IN_CORSO: readonly StatoPacchetto[] = [
  'DA_VERSARE',
  'IN_VERSAMENTO',
  'INCERTO',
  'VERSATO',
]

export const MOTIVI_ANNULLAMENTO_ETICHETTE: Record<string, string> = {
  CAMBIO_AMBIENTE: 'Cambio di ambiente',
  CAMBIO_CONSERVATORE: 'Cambio di conservatore',
  CAMBIO_ARCHIVIO: 'Cambio di archivio',
  TIPO_DISATTIVATO: 'Tipo di documento disattivato',
  CAMBIO_CLASSE: 'Cambio di classe documentale',
  MANUALE: 'Annullato a mano',
  SORGENTE_ALTERATA: 'Sorgente alterata',
  SORGENTE_SUPERATA: 'Superato da un pacchetto piu recente',
}

export const EVENTI_ETICHETTE: Record<string, string> = {
  CREATO: 'Pacchetto creato',
  PRENOTATO: 'Preso in carico per il versamento',
  VERSATO: 'Versato',
  TRANSITORIO: 'Errore temporaneo, nuovo tentativo',
  INCERTO: 'Esito incerto',
  TROVATO: 'Versamento ritrovato presso il conservatore',
  NON_TROVATO: 'Versamento non presente presso il conservatore',
  RIFIUTATO: 'Rifiutato dal conservatore',
  ERRORE: 'Errore di versamento',
  RAPPORTO_RICEVUTO: 'Rapporto di versamento ricevuto',
  RAPPORTO_NON_CORRISPONDENTE: 'Rapporto non corrispondente all’indice',
  SORGENTE_ALTERATA: 'Sorgente alterata',
  RIPROVATO: 'Nuova versione creata',
  NOTIFICATO: 'Avviso inviato',
  ANNULLATO: 'Annullato',
  XFIR_RISCARICATO: 'xFIR riscaricato da RENTRI',
}

export const CODICE_SORGENTE_ALTERATA = 'SORGENTE_ALTERATA'

// --- Configurazione (C4) -----------------------------------------------------------------------

export interface ConfigurazioneConservazione {
  conservatore: CodiceConservatore
  ambiente: AmbienteConservazione
  /** Mai il contenuto delle credenziali. */
  credenzialiImpostate: boolean
  idArchivio: string
  classiDocumentali: Record<string, string>
  tipiAttivi: TipoDocumentoConservazione[]
  responsabileNome: string | null
  responsabileRuolo: string | null
  onboarding: Record<string, { il: string; da: string | null }>
  passiOnboarding: string[]
  versamentoAttivo: boolean
  /** `AAAA-MM-GG`. */
  dataInizio: string | null
  verificataIl: string | null
  ultimoEsitoVerifica: string | null
  versione: number
  modificatoIl: string
  conservatoriDisponibili: CodiceConservatore[]
  /** Solo nella risposta del PUT. */
  pacchettiAnnullati?: number
}

export interface DatiConfigurazioneConservazione {
  conservatore: string
  ambiente: string
  idArchivio: string
  /** Omesso = invariate. */
  credenziali?: Record<string, string>
  classiDocumentali?: Record<string, string>
  tipiAttivi?: string[]
  responsabileNome?: string | null
  responsabileRuolo?: string | null
  /** Passo -> spuntato o tolto. */
  onboarding?: Record<string, boolean>
  dataInizio?: string | null
  /** 0 se la configurazione non esiste ancora. */
  versione: number
}

export interface EsitoVerificaConservazione {
  esito: { ok: boolean; dettaglio: string }
  configurazione: ConfigurazioneConservazione
}

/** Solo ADMIN e SUPER_ADMIN configurano, riprovano e annullano. */
export function puoAmministrareConservazione(role: string | null | undefined): boolean {
  return role === 'ADMIN' || role === 'SUPER_ADMIN'
}

// --- Pacchetti (C7) ----------------------------------------------------------------------------

export interface PacchettoRiga {
  id: string
  ambiente: AmbienteConservazione
  tipo: TipoDocumentoConservazione
  chiaveNaturale: string
  versione: number
  sostituisceId: string | null
  /** Esiste una versione successiva: «Riprova» e «Annulla» non hanno piu senso. */
  sostituito: boolean
  periodoDa: string
  periodoA: string
  scadenzaVersamento: string | null
  stato: StatoPacchetto
  motivoAnnullamento: string | null
  numeroDocumenti: number
  dimensioneByte: number
  tentativi: number
  prossimoTentativoIl: string | null
  ultimoErroreCodice: string | null
  ultimoErroreMessaggio: string | null
  idVersamento: string | null
  rapportoPresente: boolean
  rapportoCorrisponde: boolean | null
  presoInCaricoIl: string | null
  rapportoRicevutoIl: string | null
  createdAt: string
  updatedAt: string
}

export interface ListaPacchetti {
  elementi: PacchettoRiga[]
  totale: number
  pagina: number
  dimensione: number
}

export interface FiltriPacchetti {
  tipo?: TipoDocumentoConservazione | ''
  stato?: StatoPacchetto | ''
  ambiente?: AmbienteConservazione | ''
  da?: string
  a?: string
  pagina?: number
}

export interface DocumentoPacchetto {
  ordine: number
  nomeFile: string
  tipoMime: string
  dimensione: number
  sha256: string
  metadati: Record<string, string>
}

export interface EventoPacchetto {
  id: string
  tipo: string
  statoDa: StatoPacchetto | null
  statoA: StatoPacchetto | null
  codice: string | null
  messaggio: string | null
  utenteId: string | null
  creatoIl: string
}

export interface PacchettoDettaglio extends PacchettoRiga {
  conservatore: string
  idArchivio: string
  indiceSha256: string
  rapportoSha256: string | null
  rapportoTipoMime: string | null
  rapportoFirmato: boolean | null
  creatoDa: string | null
  documenti: DocumentoPacchetto[]
  eventi: EventoPacchetto[]
}

export interface RiepilogoConservazione {
  ambiente: AmbienteConservazione | null
  totale: number
  perStato: Record<StatoPacchetto, number>
  perTipo: Record<TipoDocumentoConservazione, Record<StatoPacchetto, number>>
  prossimaScadenzaRegistro: { pacchettoId: string; chiaveNaturale: string; scadenza: string } | null
}

export interface EsitoPreparazione {
  creati: number
  saltati: Record<string, number>
}

export interface PacchettoRiprovato {
  id: string
  tipo: TipoDocumentoConservazione
  chiaveNaturale: string
  versione: number
  stato: 'DA_VERSARE'
  sostituisceId: string
}

/** Esito di «Riscarica xFIR»: la riga nuova dell'archivio xFIR (nessun byte di documento). */
export interface EsitoRiscaricoXfir {
  xfirId: string
  riscarico: number
}

export type MotivoAnnullamentoManuale = 'MANUALE' | typeof CODICE_SORGENTE_ALTERATA

export interface DatiAnnullamento {
  motivo: MotivoAnnullamentoManuale
  nota?: string
}

export const NOTA_ANNULLAMENTO_MAX = 400

/**
 * Pacchetto fermo per sorgente alterata: la sorgente e' cambiata dopo il versamento, quindi
 * «Riprova» non e' possibile (il backend risponde 409). Si riconosce dal codice dell'ultimo errore
 * o, nel dettaglio, da un evento `SORGENTE_ALTERATA`.
 */
export function eSorgenteAlterata(p: PacchettoRiga | PacchettoDettaglio): boolean {
  if (p.stato !== 'ERRORE_VERSAMENTO') return false
  if (p.ultimoErroreCodice === CODICE_SORGENTE_ALTERATA) return true
  const eventi = (p as PacchettoDettaglio).eventi
  return Array.isArray(eventi) && eventi.some(e => e.tipo === 'SORGENTE_ALTERATA')
}

export function puoRiprovare(p: PacchettoRiga, role: string | null | undefined): boolean {
  return (
    puoAmministrareConservazione(role) &&
    (p.stato === 'RIFIUTATO' || p.stato === 'ERRORE_VERSAMENTO') &&
    !p.sostituito &&
    !eSorgenteAlterata(p)
  )
}

/**
 * «Riscarica xFIR da RENTRI» (solo ADMIN): un pacchetto FIR annullato con motivo `SORGENTE_ALTERATA` o in errore di
 * versamento per `SORGENTE_ALTERATA`. Il backend ricontrolla le impronte (409 `SORGENTE_INTEGRA`) e che l'xFIR
 * archiviato non sia integro (409 `XFIR_INTEGRO`).
 */
export function puoRiscaricareXfir(p: PacchettoRiga, role: string | null | undefined): boolean {
  return (
    puoAmministrareConservazione(role) &&
    p.tipo === 'FIR' &&
    ((p.stato === 'ANNULLATO' && p.motivoAnnullamento === CODICE_SORGENTE_ALTERATA) ||
      (p.stato === 'ERRORE_VERSAMENTO' && p.ultimoErroreCodice === CODICE_SORGENTE_ALTERATA))
  )
}

/**
 * La cronologia ha gia' un riscarico andato a buon fine (evento `XFIR_RISCARICATO` con quel codice): il pulsante non
 * serve piu'. Un tentativo a vuoto (codice `XFIR_INTEGRO`) non conta.
 */
export function xfirGiaRiscaricato(p: PacchettoDettaglio): boolean {
  return (
    Array.isArray(p.eventi) &&
    p.eventi.some(e => e.tipo === 'XFIR_RISCARICATO' && e.codice === 'XFIR_RISCARICATO')
  )
}

/** Annullo a mano: da `DA_VERSARE` con motivo `MANUALE`; da `RIFIUTATO` e `ERRORE_VERSAMENTO` (qualunque errore) con motivo `SORGENTE_ALTERATA`. */
export function motivoAnnullabile(
  p: PacchettoRiga,
  role: string | null | undefined
): MotivoAnnullamentoManuale | null {
  if (!puoAmministrareConservazione(role)) return null
  if (p.stato === 'DA_VERSARE') return 'MANUALE'
  // Il backend controlla le impronte: se la sorgente e' integra risponde 409 SORGENTE_INTEGRA.
  if (p.sostituito) return null
  if (p.stato === 'RIFIUTATO' || p.stato === 'ERRORE_VERSAMENTO') return CODICE_SORGENTE_ALTERATA
  return null
}

/** Messaggi in italiano dei 409 e degli errori delle rotte `/conservazione`. */
export const MESSAGGI_CODICI_CONSERVAZIONE: Record<string, string> = {
  NON_VERIFICATA: 'Prima verifica la connessione con il conservatore.',
  ONBOARDING_INCOMPLETO: 'Completa tutti i passi della checklist prima di attivare il versamento.',
  CLASSI_MANCANTI: 'Indica la classe documentale di ogni tipo di documento attivo.',
  CONSERVATORE_NON_DISPONIBILE: 'Il conservatore scelto non è disponibile in questo ambiente.',
  CONSERVAZIONE_CHIAVE_CIFRATURA_ASSENTE:
    'La cifratura delle credenziali non è configurata sul server: contatta l’assistenza.',
  DATA_INIZIO_OBBLIGATORIA: 'Indica la data di inizio prima di attivare il versamento.',
  NON_RIPROVABILE: 'Questo pacchetto non si può riprovare.',
  SORGENTE_ALTERATA:
    'Bloccato: sorgente alterata. Il documento è cambiato dopo la preparazione del pacchetto.',
  SORGENTE_INTEGRA:
    'La sorgente risulta integra: il pacchetto non si può annullare per alterazione',
  NON_ANNULLABILE: 'Questo pacchetto non si può più annullare.',
  CONFIGURAZIONE_ASSENTE: 'Configura prima il conservatore.',
  TIPO_NON_ATTIVO: 'Il tipo di documento non è attivo nella configurazione.',
  CLASSE_NON_CONFIGURATA: 'Manca la classe documentale di questo tipo di documento.',
  NON_PIU_SELEZIONABILE: 'La sorgente non rispetta più le regole di selezione.',
  DATA_INIZIO_ASSENTE: 'Manca la data di inizio della conservazione.',
  NON_RISCARICABILE:
    'L’xFIR si riscarica solo per un pacchetto FIR annullato o in errore per una sorgente alterata.',
  XFIR_INTEGRO: 'L’xFIR archiviato è integro: non c’è nulla da riscaricare.',
  XFIR_NON_TROVATO: 'L’ente non trova il formulario: l’xFIR non è disponibile.',
  XFIR_NON_DISPONIBILE: 'L’ente non ha ancora un xFIR per questo formulario.',
  XFIR_NON_CONSENTITO: 'L’ente non consente a questa azienda di scaricare l’xFIR del formulario.',
  XFIR_NON_VALIDO: 'Il file ricevuto dall’ente non è un archivio xFIR valido.',
  XFIR_TROPPO_GRANDE: 'L’xFIR supera il limite di 3 MB: non viene archiviato.',
  FIR_NON_LEGATO_RENTRI: 'Questo FIR non è legato a un formulario RENTRI.',
  ENTE_NON_DISPONIBILE: 'RENTRI non risponde o ha rifiutato la richiesta: riprova più tardi.',
  MODULO_NON_ATTIVO: 'Il modulo RENTRI non è attivo per questa azienda.',
}

/** Testo italiano di un errore delle rotte `/conservazione`: prima il vocabolario dei codici, poi il messaggio del backend. */
export function testoErroreConservazione(err: unknown, ripiego: string): string {
  const codice = codiceErrore(err)
  if (codice && MESSAGGI_CODICI_CONSERVAZIONE[codice]) return MESSAGGI_CODICI_CONSERVAZIONE[codice]
  return leggiErroriAzione(err, ripiego).messaggi.join(' ')
}

/** Vero nella build di produzione: li' il conservatore di prova (`fake`) non si offre. */
export const IN_PRODUZIONE = new InjectionToken<boolean>('IN_PRODUZIONE', {
  providedIn: 'root',
  factory: () => environment.production,
})

/** Conservatori da offrire quando la configurazione non esiste ancora (con una configurazione li dice il server). */
export function conservatoriOfferti(produzione: boolean): CodiceConservatore[] {
  return produzione ? ['aruba'] : ['fake', 'aruba']
}
