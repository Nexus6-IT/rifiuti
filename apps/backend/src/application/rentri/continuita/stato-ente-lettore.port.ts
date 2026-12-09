import { Injectable } from '@nestjs/common'
import {
  SERVIZI_RENTRI,
  type ServizioRentri,
  type StatoEnte,
} from '../../../domain/rentri/continuita/codici'

/** Stato di un servizio e da quando (null se mai scritto o illeggibile). */
export interface StatoServizioEnte {
  stato: StatoEnte
  dal: Date | null
}

/** Stato corrente dell'ente per servizio. Un servizio assente vale `SCONOSCIUTO`. */
export type StatoEntePerServizio = Readonly<Partial<Record<ServizioRentri, StatoServizioEnte>>>

/**
 * Porta di lettura dello stato dell'ente (K4/K5). K6 la usa solo per decidere se per accendere la continuita'
 * serve un motivo (con l'ente non dichiarato non disponibile, si') e per salvarne la copia nel periodo.
 * L'implementazione reale (`DisponibilitaRentriService.leggiStato`, K4) la collega il coordinatore.
 */
export abstract class StatoEnteLettore {
  abstract leggiTutti(): Promise<StatoEntePerServizio>
}

/** Implementazione di partenza: nessuna informazione, tutto `SCONOSCIUTO` (nessun avviso, nessuna pausa). */
@Injectable()
export class StatoEnteSconosciuto extends StatoEnteLettore {
  async leggiTutti(): Promise<StatoEntePerServizio> {
    return Object.fromEntries(
      SERVIZI_RENTRI.map(s => [s, { stato: 'SCONOSCIUTO', dal: null }])
    ) as StatoEntePerServizio
  }
}
