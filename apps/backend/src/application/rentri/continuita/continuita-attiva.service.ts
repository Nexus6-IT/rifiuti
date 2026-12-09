import { Injectable } from '@nestjs/common'
import { PeriodiContinuitaRepository, PeriodoContinuita } from './periodi-continuita.repository'

/** Quanto vale una lettura. Piu' istanze dell'applicazione possono vedere un cambio con questo ritardo al massimo. */
export const TTL_CONTINUITA_MS = 5_000
const DIMENSIONE_MASSIMA = 5_000

interface Voce {
  periodo: PeriodoContinuita | null
  scade: number
}

/**
 * «L'azienda e' in continuita'?» con una cache breve (5 s) per azienda: il blocco delle rotte e l'emissione lo
 * chiedono a ogni richiesta, e il cambio e' raro. Attiva e disattiva invalidano subito la voce dell'azienda
 * (su questa istanza; sulle altre vale il TTL). Un errore del repository non si mette in cache.
 */
@Injectable()
export class ContinuitaAttivaService {
  private readonly voci = new Map<string, Voce>()
  private readonly inCorso = new Map<string, Promise<PeriodoContinuita | null>>()
  /** Generazione per azienda: una lettura partita prima di `invalida()` non scrive il suo dato vecchio. */
  private readonly generazioni = new Map<string, number>()

  constructor(private readonly repository: PeriodiContinuitaRepository) {}

  /** Il periodo aperto dell'azienda, o null. */
  async perTenant(tenantId: string): Promise<PeriodoContinuita | null> {
    const ora = Date.now()
    const voce = this.voci.get(tenantId)
    if (voce && voce.scade > ora) return voce.periodo

    const gia = this.inCorso.get(tenantId)
    if (gia) return gia

    const generazione = this.generazioni.get(tenantId) ?? 0
    const lettura = this.repository
      .trovaAperto(tenantId)
      .then(periodo => {
        if ((this.generazioni.get(tenantId) ?? 0) === generazione) {
          this.potaSeServe(Date.now())
          this.voci.set(tenantId, { periodo, scade: Date.now() + TTL_CONTINUITA_MS })
        }
        return periodo
      })
      .finally(() => {
        if (this.inCorso.get(tenantId) === lettura) this.inCorso.delete(tenantId)
      })
    this.inCorso.set(tenantId, lettura)
    return lettura
  }

  /** Da chiamare dopo ogni attiva/disattiva: la prossima lettura va al database. */
  invalida(tenantId: string): void {
    this.voci.delete(tenantId)
    this.inCorso.delete(tenantId)
    this.generazioni.set(tenantId, (this.generazioni.get(tenantId) ?? 0) + 1)
  }

  private potaSeServe(ora: number): void {
    if (this.voci.size < DIMENSIONE_MASSIMA) return
    for (const [tenantId, voce] of this.voci) {
      if (voce.scade <= ora) this.voci.delete(tenantId)
    }
  }
}
