import { Injectable } from '@nestjs/common'

export const INTERVALLO_MINIMO_MS = 1000

/**
 * Al massimo una chiamata al secondo per processo: una catena di promise distanzia di almeno 1000 ms
 * l'INIZIO di due chiamate. Usa l'orologio monotono: un cambio dell'ora di sistema non blocca la coda.
 */
@Injectable()
export class LimitatoreUnSecondo {
  private coda: Promise<void> = Promise.resolve()
  private ultimoInizio = Number.NEGATIVE_INFINITY

  esegui<R>(fn: () => Promise<R>): Promise<R> {
    const turno = this.coda.then(() => this.attendiTurno())
    // La coda aspetta solo i turni: una chiamata lenta o fallita non ferma le successive.
    this.coda = turno
    return turno.then(fn)
  }

  private async attendiTurno(): Promise<void> {
    // Ciclo e non un solo timer: `setTimeout` puo' scattare una frazione di millisecondo prima.
    for (;;) {
      const manca = this.ultimoInizio + INTERVALLO_MINIMO_MS - performance.now()
      if (manca <= 0) break
      await new Promise<void>(risolvi => setTimeout(risolvi, Math.ceil(manca)))
    }
    this.ultimoInizio = performance.now()
  }
}
