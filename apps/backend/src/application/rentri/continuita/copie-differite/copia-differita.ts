import type { SoggettoCopiaCartaceaInput } from '../../copia-cartacea-condizioni'
import type { MimeCopiaCartacea } from '../../copie-cartacee-rentri.port'

/** Il FIR ha gia' una copia registrata presso l'ente con un altro file: la scansione salvata non si invia. */
export const CODICE_COPIA_GIA_REGISTRATA = 'COPIA_DIFFERITA_COPIA_GIA_REGISTRATA'
export const MESSAGGIO_COPIA_GIA_REGISTRATA =
  'Per questo FIR una copia cartacea è già stata caricata presso l’ente con un altro file: la scansione salvata non viene inviata. Se la copia caricata è quella giusta, elimina la scansione salvata; altrimenti conferma di voler inviare anche questa, e presso l’ente le copie saranno due.'

/** La copia registrata ha l'impronta della scansione ma viene dall'elenco dell'ente: il file salvato non si cancella. */
export const CODICE_COPIA_DA_CONFERMARE = 'COPIA_DIFFERITA_DA_CONFERMARE'
export const MESSAGGIO_COPIA_DA_CONFERMARE =
  'Presso l’ente c’è già una copia per questo FIR, ma non è certo che sia questa scansione: non viene inviata e il file resta salvato. Scarica la copia dalla pagina «Copie cartacee dei FIR». Se è quella giusta, elimina la scansione salvata; altrimenti conferma di voler inviare anche questa, e presso l’ente le copie saranno due.'

/** Esito della chiusura di una scansione: `DA_CONFERMARE` = file conservato, `NON_APERTA` = gia' chiusa da altri. */
export type EsitoChiusuraScansione = 'CARICATA' | 'DA_CONFERMARE' | 'NON_APERTA'

/**
 * Scansione del FIR cartaceo salvata in continuita' RENTRI e caricata all'ente al ritorno del servizio (pila 14, P3a).
 * `DA_CARICARE` e `IN_ERRORE` tengono il file; `CARICATA` e `ANNULLATA` lo hanno cancellato (CHECK nella migration).
 */
export const STATI_COPIA_DIFFERITA = [
  'DA_CARICARE',
  'IN_CORSO',
  'CARICATA',
  'IN_ERRORE',
  'ANNULLATA',
] as const
export type StatoCopiaDifferita = (typeof STATI_COPIA_DIFFERITA)[number]

/**
 * Motivi per cui una scansione in attesa non serve piu' (decisione 3 del 28/12): non si scarta da sola, si avvisa e la
 * elimina l'utente. In ordine di precedenza.
 */
export type AvvisoScansione = 'FIR_ANNULLATO' | 'COPIA_GIA_CARICATA' | 'NON_DOVUTA'

/** Stati in cui la scansione e' ancora in attesa di essere caricata (il file c'e'): si puo' prendere in carico o eliminare. */
export const STATI_IN_ATTESA: readonly StatoCopiaDifferita[] = ['DA_CARICARE', 'IN_ERRORE']

/** In attesa o con un caricamento in atto (`IN_CORSO`): il file c'e' ancora e l'esito del tentativo si puo' scrivere. */
export const STATI_APERTI: readonly StatoCopiaDifferita[] = ['DA_CARICARE', 'IN_CORSO', 'IN_ERRORE']

/** Dopo quanto un `IN_CORSO` si considera abbandonato (processo caduto) e si puo' riprendere. */
export const DURATA_CLAIM_MS = 15 * 60 * 1000

/** I dati validati con cui la scansione si carichera': quelli di `CaricaCopiaCartaceaDto`, senza il file. */
export interface DatiCopiaDifferita {
  /** Gia' nella forma compatta dell'ente (`normalizzaNumeroFir`). */
  numeroFir: string
  /** ISO 8601. */
  dataEmissione: string
  produttore: SoggettoCopiaCartaceaInput
  trasportatori?: SoggettoCopiaCartaceaInput[]
  intermediari?: SoggettoCopiaCartaceaInput[]
  note?: string | null
}

/** Cio' che l'interfaccia vede della scansione salvata: mai il file, mai i dati dei soggetti. */
export interface CopiaDifferitaMeta {
  id: string
  firId: string
  periodoId: string
  numeroFir: string
  nomeFile: string
  mime: MimeCopiaCartacea
  dimensioneByte: number
  stato: StatoCopiaDifferita
  copiaId: string | null
  erroreCodice: string | null
  salvataIl: Date
  caricataIl: Date | null
  /** Perche' la scansione, ancora salvata, non serve piu'; `null` se serve o se non e' in attesa. */
  avviso: AvvisoScansione | null
}

/** La riga con il file e i dati, solo per caricarla all'ente: non esce mai dall'applicazione. */
export interface CopiaDifferitaConFile extends Omit<CopiaDifferitaMeta, 'avviso'> {
  tenantId: string
  file: Buffer
  dati: DatiCopiaDifferita
}

export interface NuovaCopiaDifferita {
  firId: string
  periodoId: string
  numeroFir: string
  dati: DatiCopiaDifferita
  file: Buffer
  nomeFile: string
  mime: MimeCopiaCartacea
  sha256: string
  salvataDa: string | null
}

/** Il FIR come serve a «salva»: nulla di piu'. */
export interface FirPerSalvataggio {
  annullato: boolean
  continuitaPeriodoId: string | null
  /** L'azienda compare fra i trasportatori del FIR (stessa regola della voce `COPIA_CARTACEA`). */
  aziendaTrasportatrice: boolean
  /** Il numero vidimato consumato dal FIR (`rentri_numeri_vidimati` USATO), se c'e'. */
  numeroVidimato: string | null
}

/** Rifiuti di dominio (409) con i loro codici: il controller li traduce in `ConflictException`. */
export const REGOLE_COPIA_DIFFERITA = [
  'CONTINUITA_NON_ATTIVA',
  'COPIA_DIFFERITA_FIR_NON_IDONEO',
  'COPIA_DIFFERITA_GIA_SALVATA',
  'COPIA_DIFFERITA_NON_CARICABILE',
  'COPIA_DIFFERITA_IN_CORSO',
  'COPIA_DIFFERITA_FIR_ANNULLATO',
] as const
