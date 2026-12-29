// Ricerca dei comuni per comporre le zone: quella di reference-data è riservata al SUPER_ADMIN.
import { Injectable } from '@nestjs/common'
import { ReferenceDataService } from '../../reference-data/reference-data.service'
import { normalizzaComune } from '../coordinate/comune-normalizzato'

export interface ComuneTrovato {
  code: string
  name: string
  provinciaSigla: string
}

const MASSIMO = 20
/** Più dei comuni italiani: il confronto senza accenti si fa qui, su tutto il catalogo. */
const TUTTI = 10_000

@Injectable()
export class ComuniService {
  constructor(private readonly referenceData: ReferenceDataService) {}

  /**
   * Senza badare ad accenti, apostrofi e trattini. Prima chi inizia per `q`, poi chi lo contiene; a parità
   * nome e codice ISTAT.
   */
  async cerca(q: string): Promise<ComuneTrovato[]> {
    const cercato = normalizzaComune(q)
    if (cercato === '') return []
    const catalogo = await this.referenceData.searchComuni('', TUTTI)
    return catalogo
      .map(({ code, name, provinciaSigla }) => ({
        comune: { code, name, provinciaSigla },
        posizione: normalizzaComune(name).indexOf(cercato),
      }))
      .filter(t => t.posizione >= 0)
      .sort(
        (a, b) =>
          Math.sign(a.posizione) - Math.sign(b.posizione) ||
          a.comune.name.localeCompare(b.comune.name, 'it') ||
          a.comune.code.localeCompare(b.comune.code)
      )
      .slice(0, MASSIMO)
      .map(t => t.comune)
  }
}
