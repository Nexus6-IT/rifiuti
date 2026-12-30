// Contratto della pianificazione dei giri (`/giri/proposta`, `/giri/valuta`, `/giri/conferma`).
import type {
  Assegnazione,
  AvvisoGiro,
  AvvisoTappa,
  ErroreAssegnazione,
  Fascia,
  MotivoNonAssegnato,
} from '../../../domain/giri'

/**
 * `versione` di un ritiro con FIR attivo, che la pianificazione non scrive mai. Le versioni vere partono
 * da 1, quindi la conferma distingue il FIR già noto a chi conferma (0: il ritiro resta com'è) da quello
 * generato dopo la proposta (1 o più: 409).
 */
export const VERSIONE_CON_FIR = 0

/** Mezzi o autisti senza trasportatore restano fuori: l'azienda non ha un trasportatore principale. */
export type AvvisoGenerale = 'TRASPORTATORE_PRINCIPALE_ASSENTE'

export interface RichiestaProposta {
  /** 'AAAA-MM-GG' */
  data: string
  /** Ritiri MANUALE che l'ufficio lascia ripianificare. */
  sbloccati?: string[]
  autistiEsclusi?: string[]
}

export interface RichiestaValutazione extends RichiestaProposta {
  giri: Assegnazione['giri']
}

export interface RitiroVersionato {
  ritiroId: string
  versione: number
}

export interface RichiestaConferma {
  data: string
  sbloccati?: string[]
  giri: Array<{ automezzoId: string; autistaId: string | null; tappe: RitiroVersionato[] }>
  nonAssegnati: RitiroVersionato[]
}

/** I dati del ritiro mostrati nell'anteprima, uguali in un giro e fra i non assegnati. */
export interface RitiroInAnteprima extends RitiroVersionato {
  trasportatoreId: string
  motivoBlocco: 'MANUALE' | 'FIR' | null
  /** Ritiro fermo con un autista già salvato: quello del giro non è solo una proposta. */
  autistaSalvato: boolean
  produttore: string
  /** Unità locale del ritiro: apre la sua riga nella pagina delle coordinate. */
  sedeId: string
  /** Denominazione della sede, o via e civico. */
  sede: string
  comune: string
  cerCode: string
  descrizione: string
  quantita: number
  unita: string
  kg: number | null
  adr: boolean
  fascia: Fascia
  latitudine: number | null
  longitudine: number | null
}

export interface TappaVista extends RitiroInAnteprima {
  ordine: number
  bloccata: boolean
  avvisi: AvvisoTappa[]
  latitudine: number
  longitudine: number
}

export interface NonAssegnatoVista extends RitiroInAnteprima {
  bloccata: boolean
  avvisi: AvvisoTappa[]
  motivo: MotivoNonAssegnato
}

export interface MezzoVista {
  id: string
  targa: string
  portataKg: number | null
  adr: boolean
}

export interface GiroVista {
  automezzo: MezzoVista
  autista: { id: string; etichetta: string } | null
  trasportatoreId: string
  tappe: TappaVista[]
  caricoKg: number
  km: number
  avvisi: AvvisoGiro[]
}

export interface RitiroTerzoVista {
  ritiroId: string
  trasportatore: string
  produttore: string
  comune: string
}

export interface DepositoGiroVista {
  trasportatoreId: string
  etichetta: string
  latitudine: number | null
  longitudine: number | null
}

export interface PropostaGiriVista {
  data: string
  giri: GiroVista[]
  nonAssegnati: NonAssegnatoVista[]
  ritiriTerzi: RitiroTerzoVista[]
  depositi: DepositoGiroVista[]
  mezziDisponibili: Array<MezzoVista & { trasportatoreId: string }>
  autistiDisponibili: Array<{
    id: string
    etichetta: string
    trasportatoreId: string
    adrValido: boolean
  }>
  kmTotali: number
  /** Impediscono la conferma. */
  errori: ErroreAssegnazione[]
  avvisiGenerali: AvvisoGenerale[]
}
