import { Injectable } from '@nestjs/common'
import {
  RIALLINEAMENTO_STATI,
  type RiallineamentoStato,
  type RiallineamentoTipo,
} from '../../../../domain/rentri/continuita/codici'
import { ordinaVoci } from '../../../../domain/rentri/continuita/ordine-riallineamento'
import type { PeriodoContinuita } from '../periodi-continuita.repository'
import type {
  AvvisoScansione,
  CopiaDifferitaMeta,
  StatoCopiaDifferita,
} from '../copie-differite/copia-differita'
import { copiaDifferitaAutomaticaAttiva } from '../copie-differite/copie-differite-automatica-attiva'
import { CopieDifferiteRepository } from '../copie-differite/copie-differite.repository'
import { PeriodoContinuitaNonTrovatoError } from './riallineamento-errori'
import {
  RiallineamentiRepository,
  VoceConRiferimento,
  VoceRiallineamentoRiga,
} from './riallineamenti.repository'

/** La scansione del FIR cartaceo salvata in continuita' (pila 14, P3a), senza file ne' dati dei soggetti. */
export interface ScansioneSalvata {
  id: string
  numeroFir: string
  nomeFile: string
  salvataIl: Date
  stato: StatoCopiaDifferita
  /** Codice dell'ultimo tentativo fallito, se `IN_ERRORE`. */
  erroreCodice: string | null
  /** Perche' non serve piu', se e' cosi': resta finche' l'utente non la elimina. */
  avviso: AvvisoScansione | null
}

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
  /**
   * Come si lavora la voce: in automatico (K8b) o con un gesto dell'utente. `COPIA_CARTACEA` e' automatica solo con
   * `RENTRI_COPIA_DIFFERITA_AUTOMATICA` acceso E una scansione ancora da caricare.
   */
  esecuzione: 'AUTOMATICA' | 'GESTO'
  /** Solo per `COPIA_CARTACEA`: la scansione salvata in continuita' per quel FIR, se c'e' (`null` altrimenti). */
  scansioneSalvata: ScansioneSalvata | null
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

function comeScansione(c: CopiaDifferitaMeta): ScansioneSalvata {
  return {
    id: c.id,
    numeroFir: c.numeroFir,
    nomeFile: c.nomeFile,
    salvataIl: c.salvataIl,
    stato: c.stato,
    erroreCodice: c.erroreCodice,
    avviso: c.avviso,
  }
}

/**
 * La voce come la vede l'API; `periodoId` e' il periodo che si sta guardando. `scansione` e' la scansione salvata del
 * FIR della voce: le rotte che non la leggono passano `undefined` e la voce la mostra assente.
 */
export function comeVoceElenco(
  v: VoceRiallineamentoRiga,
  periodoId: string,
  scansione?: CopiaDifferitaMeta | null
): VoceElenco {
  const copiaAutomatica =
    v.tipo === 'COPIA_CARTACEA' &&
    copiaDifferitaAutomaticaAttiva() &&
    !!scansione &&
    scansione.avviso === null &&
    (scansione.stato === 'DA_CARICARE' || scansione.stato === 'IN_ERRORE')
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
    esecuzione: A_GESTO.has(v.tipo) && !copiaAutomatica ? 'GESTO' : 'AUTOMATICA',
    scansioneSalvata: v.tipo === 'COPIA_CARTACEA' && scansione ? comeScansione(scansione) : null,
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
  constructor(
    private readonly repository: RiallineamentiRepository,
    private readonly copieDifferite: CopieDifferiteRepository
  ) {}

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

    // Le scansioni salvate dei FIR con una voce di copia cartacea: una lettura sola per l'elenco.
    const scansioni = await this.copieDifferite.perFir(
      tenantId,
      righe.filter(r => r.tipo === 'COPIA_CARTACEA').map(r => r.oggettoId)
    )
    return {
      periodo,
      terminiIndicativi: true,
      tipiNonGenerati: [...TIPI_NON_GENERATI],
      conteggi,
      voci: [...aperte, ...chiuse].map(r =>
        comeVoceElenco(r, periodo.id, scansioni.get(r.oggettoId) ?? null)
      ),
    }
  }
}

function conteggiVuoti(): Record<RiallineamentoStato, number> {
  return Object.fromEntries(RIALLINEAMENTO_STATI.map(s => [s, 0])) as Record<
    RiallineamentoStato,
    number
  >
}
