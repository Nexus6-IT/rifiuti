import type { SoggettoCopiaCartaceaInput } from '../../copia-cartacea-condizioni'
import type { MimeCopiaCartacea } from '../../copie-cartacee-rentri.port'

/**
 * Scansione del FIR cartaceo salvata in continuita' RENTRI e caricata all'ente al ritorno del servizio (pila 14, P3a).
 * `DA_CARICARE` e `IN_ERRORE` tengono il file; `CARICATA` e `ANNULLATA` lo hanno cancellato (CHECK nella migration).
 */
export const STATI_COPIA_DIFFERITA = ['DA_CARICARE', 'CARICATA', 'IN_ERRORE', 'ANNULLATA'] as const
export type StatoCopiaDifferita = (typeof STATI_COPIA_DIFFERITA)[number]

/** Stati in cui la scansione e' ancora in attesa di essere caricata (il file c'e'). */
export const STATI_IN_ATTESA: readonly StatoCopiaDifferita[] = ['DA_CARICARE', 'IN_ERRORE']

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
}

/** La riga con il file e i dati, solo per caricarla all'ente: non esce mai dall'applicazione. */
export interface CopiaDifferitaConFile extends CopiaDifferitaMeta {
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
  'COPIA_DIFFERITA_FIR_ANNULLATO',
] as const
