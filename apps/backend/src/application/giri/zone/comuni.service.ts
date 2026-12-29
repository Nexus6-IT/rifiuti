// Ricerca dei comuni per comporre le zone: quella di reference-data è riservata al SUPER_ADMIN.
import { Injectable } from '@nestjs/common'
import { ReferenceDataService } from '../../reference-data/reference-data.service'

export interface ComuneTrovato {
  code: string
  name: string
  provinciaSigla: string
}

const MASSIMO = 20
/** Più dei comuni italiani: l'ordine per prefisso si fa su TUTTI quelli che contengono `q`. */
const TUTTI = 10_000

@Injectable()
export class ComuniService {
  constructor(private readonly referenceData: ReferenceDataService) {}

  /** Prima chi inizia per `q`, poi chi lo contiene; a parità nome e codice ISTAT. */
  async cerca(q: string): Promise<ComuneTrovato[]> {
    const inizio = q.toLowerCase()
    const dopo = (c: ComuneTrovato) => (c.name.toLowerCase().startsWith(inizio) ? 0 : 1)
    const trovati = await this.referenceData.searchComuni(q, TUTTI)
    return trovati
      .map(({ code, name, provinciaSigla }) => ({ code, name, provinciaSigla }))
      .sort(
        (a, b) =>
          dopo(a) - dopo(b) || a.name.localeCompare(b.name, 'it') || a.code.localeCompare(b.code)
      )
      .slice(0, MASSIMO)
  }
}
