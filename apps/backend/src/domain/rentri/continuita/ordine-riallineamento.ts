import type { RiallineamentoTipo } from './codici'

/** Voce minima per l'ordinamento (§5.3); il resto del modello vive in K3/K8a. */
export interface VoceRiallineamento {
  id: string
  tenantId: string
  tipo: RiallineamentoTipo
  /** Scadenza della voce; null = nessuna (in coda fra le voci a gesto). */
  scadenza: Date | null
  /** Data di riferimento: accettazione del FIR per i pericolosi. */
  riferimento: Date | null
  /** Progressivo del registro (TRASMISSIONE_REGISTRO). */
  progressivo: number | null
}

/** Ordine dei tipi per azienda (§5.3): le automatiche prima, i gesti dopo. */
const RANGO_TIPO: Readonly<Record<RiallineamentoTipo, number>> = {
  FIR_DIGITALE_DA_VERIFICARE: 0,
  TRASMISSIONE_PERICOLOSO: 1,
  TRASMISSIONE_REGISTRO: 2,
  // Voci a gesto: stesso rango, ordinate per scadenza crescente.
  COPIA_CARTACEA: 3,
  OPERAZIONE_SOSPESA: 3,
  NUMERO_DA_ANNULLARE: 3,
}

const tempo = (d: Date | null): number => (d === null ? Number.POSITIVE_INFINITY : d.getTime())
const num = (n: number | null): number => (n === null ? Number.POSITIVE_INFINITY : n)

function confronta(a: VoceRiallineamento, b: VoceRiallineamento): number {
  const r = RANGO_TIPO[a.tipo] - RANGO_TIPO[b.tipo]
  if (r !== 0) return r
  switch (a.tipo) {
    case 'TRASMISSIONE_PERICOLOSO':
      return diff(tempo(a.riferimento), tempo(b.riferimento))
    case 'TRASMISSIONE_REGISTRO':
      return diff(num(a.progressivo), num(b.progressivo))
    case 'FIR_DIGITALE_DA_VERIFICARE':
      return 0
    default:
      return diff(tempo(a.scadenza), tempo(b.scadenza))
  }
}

function diff(x: number, y: number): number {
  if (x === y) return 0
  return x < y ? -1 : 1
}

/** Ordina le voci di UNA azienda secondo §5.3. Stabile; non modifica l'input. */
export function ordinaVoci(voci: readonly VoceRiallineamento[]): VoceRiallineamento[] {
  return [...voci].sort(confronta)
}
