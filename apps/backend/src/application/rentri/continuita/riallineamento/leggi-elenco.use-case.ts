import { Injectable } from '@nestjs/common'
import {
  RIALLINEAMENTO_STATI,
  type RiallineamentoStato,
  type RiallineamentoTipo,
} from '../../../../domain/rentri/continuita/codici'
import { ordinaVoci } from '../../../../domain/rentri/continuita/ordine-riallineamento'
import type { PeriodoContinuita } from '../periodi-continuita.repository'
import { PeriodoContinuitaNonTrovatoError } from './riallineamento-errori'
import {
  RiallineamentiRepository,
  VoceConRiferimento,
  VoceRiallineamentoRiga,
} from './riallineamenti.repository'

/** Una voce come la vede l'API. */
export interface VoceElenco {
  id: string
  periodoId: string
  /** Vero se la voce e' di un periodo precedente e ancora aperta (si completa dopo, §5.3). */
  daPeriodoPrecedente: boolean
  tipo: RiallineamentoTipo
  oggettoTipo: string
  oggettoId: string
  stato: RiallineamentoStato
  /** Giorno 'AAAA-MM-GG' del termine, o null se per questa voce non ce n'e' uno. */
  scadenza: string | null
  /** I termini sono SEMPRE indicativi (§7 L4): non derivano da una norma confermata. */
  scadenzaIndicativa: true
  /** Come si lavora la voce: in automatico (K8b) o con un gesto dell'utente. */
  esecuzione: 'AUTOMATICA' | 'GESTO'
  /** Motivo di una chiusura decisa da una persona («non dovuta»). */
  motivoChiusura: string | null
  tentativi: number
  ultimoErroreCodice: string | null
  ultimoErrore: string | null
  creataIl: Date
  aggiornataIl: Date
}

export interface ElencoRiallineamento {
  periodo: PeriodoContinuita | null
  terminiIndicativi: true
  /** Tipi di voce che l'elenco NON genera: servono a dire all'utente cosa controllare a mano. */
  tipiNonGenerati: RiallineamentoTipo[]
  /** Conteggio per ogni stato (zero compreso), delle voci mostrate: comprese le aperte di periodi precedenti. */
  conteggi: Record<RiallineamentoStato, number>
  voci: VoceElenco[]
}

const TERMINALI: readonly RiallineamentoStato[] = ['FATTA', 'NON_DOVUTA', 'FATTA_ALTROVE']

/**
 * Voci a gesto. `TRASMISSIONE_PERICOLOSO` di un FIR cartaceo lo e' finche' L9 (piano §7) non e' chiuso: il caso d'uso
 * esistente richiede formulario e xFIR digitali che un cartaceo non ha.
 */
const A_GESTO: ReadonlySet<RiallineamentoTipo> = new Set<RiallineamentoTipo>([
  'COPIA_CARTACEA',
  'OPERAZIONE_SOSPESA',
  'NUMERO_DA_ANNULLARE',
  'TRASMISSIONE_PERICOLOSO',
])

/** Tipi che l'elenco non sa generare (nessun dato persistente: i 409 del periodo non si registrano). */
export const TIPI_NON_GENERATI: readonly RiallineamentoTipo[] = ['OPERAZIONE_SOSPESA']

/** La voce come la vede l'API; `periodoId` e' il periodo che si sta guardando. */
export function comeVoceElenco(v: VoceRiallineamentoRiga, periodoId: string): VoceElenco {
  return {
    id: v.id,
    periodoId: v.periodoId,
    daPeriodoPrecedente: v.periodoId !== periodoId,
    tipo: v.tipo,
    oggettoTipo: v.oggettoTipo,
    oggettoId: v.oggettoId,
    stato: v.stato,
    scadenza: v.scadenza ? v.scadenza.toISOString().slice(0, 10) : null,
    scadenzaIndicativa: true,
    esecuzione: A_GESTO.has(v.tipo) ? 'GESTO' : 'AUTOMATICA',
    motivoChiusura: v.motivoChiusura,
    tentativi: v.tentativi,
    ultimoErroreCodice: v.ultimoErroreCodice,
    ultimoErrore: v.ultimoErrore,
    creataIl: v.createdAt,
    aggiornataIl: v.updatedAt,
  }
}

/**
 * `GET /rentri/riallineamento?periodo=`: le voci del periodo (il piu' recente se non indicato) piu' quelle ancora
 * aperte dei periodi precedenti, nell'ordine di §5.3 (`ordinaVoci`): le voci da fare prima, poi le chiuse.
 */
@Injectable()
export class LeggiElencoRiallineamentoUseCase {
  constructor(private readonly repository: RiallineamentiRepository) {}

  async execute(tenantId: string, periodoId?: string): Promise<ElencoRiallineamento> {
    const periodo = periodoId
      ? await this.repository.trovaPeriodo(tenantId, periodoId)
      : await this.repository.ultimoPeriodo(tenantId)
    if (!periodo) {
      if (periodoId) throw new PeriodoContinuitaNonTrovatoError()
      return {
        periodo: null,
        terminiIndicativi: true,
        tipiNonGenerati: [...TIPI_NON_GENERATI],
        conteggi: conteggiVuoti(),
        voci: [],
      }
    }
    const righe = await this.repository.elencaPerPeriodo(tenantId, periodo)

    const conteggi = conteggiVuoti()
    for (const r of righe) conteggi[r.stato] += 1

    const perId = new Map(righe.map(r => [r.id, r]))
    const ordinate = (daOrdinare: VoceConRiferimento[]): VoceConRiferimento[] =>
      ordinaVoci(
        daOrdinare.map(r => ({
          id: r.id,
          tenantId: r.tenantId,
          tipo: r.tipo,
          scadenza: r.scadenza,
          riferimento: r.riferimento, // data di trasporto del FIR: per un cartaceo l'accettazione non e' nota
          progressivo: null, // piu' registri: ordine di creazione
        }))
      ).map(v => perId.get(v.id) as VoceConRiferimento)
    const aperte = ordinate(righe.filter(r => !TERMINALI.includes(r.stato)))
    const chiuse = ordinate(righe.filter(r => TERMINALI.includes(r.stato)))

    return {
      periodo,
      terminiIndicativi: true,
      tipiNonGenerati: [...TIPI_NON_GENERATI],
      conteggi,
      voci: [...aperte, ...chiuse].map(r => comeVoceElenco(r, periodo.id)),
    }
  }
}

function conteggiVuoti(): Record<RiallineamentoStato, number> {
  return Object.fromEntries(RIALLINEAMENTO_STATI.map(s => [s, 0])) as Record<
    RiallineamentoStato,
    number
  >
}
