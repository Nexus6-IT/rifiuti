import { Injectable } from '@nestjs/common'
import { SERVIZI_RENTRI } from '../../../domain/rentri/continuita/codici'
import { DisponibilitaRentriService } from '../../../infrastructure/rentri/disponibilita/disponibilita-rentri.service'
import { StatoEnteLettore, StatoEntePerServizio } from './stato-ente-lettore.port'

/** Stato dell'ente letto da `DisponibilitaRentriService` (K4): timeout 500 ms, `SCONOSCIUTO` con Redis giu'. */
@Injectable()
export class StatoEnteDaDisponibilita extends StatoEnteLettore {
  constructor(private readonly disponibilita: DisponibilitaRentriService) {
    super()
  }

  async leggiTutti(): Promise<StatoEntePerServizio> {
    const letti = await Promise.all(
      SERVIZI_RENTRI.map(async s => {
        const { stato, dal } = await this.disponibilita.leggiStato(s)
        return [s, { stato, dal }] as const
      })
    )
    return Object.fromEntries(letti)
  }
}
