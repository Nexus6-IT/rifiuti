import {
  FiglioTrasbordoParziale,
  ITrasbordoParzialeRepository,
  OrigineTrasbordoParziale,
} from './trasbordo-parziale.port'

/** Doppio in memoria per i test degli use case (stessa semantica del repository Prisma). */
export class TrasbordoParzialeInMemoria extends ITrasbordoParzialeRepository {
  readonly legami = new Map<string, OrigineTrasbordoParziale & { tenantId: string }>()
  readonly figli = new Map<string, FiglioTrasbordoParziale>()
  /** Figli annullati: come il repository Prisma, `elencaFigli` non li mostra. */
  readonly annullati = new Set<string>()
  /** Per far fallire la scrittura del legame. */
  falliscoCollega: Error | null = null

  async collega(
    tenantId: string,
    figlioFirId: string,
    origine: OrigineTrasbordoParziale
  ): Promise<void> {
    if (this.falliscoCollega) throw this.falliscoCollega
    const esistente = this.legami.get(figlioFirId)
    if (esistente && esistente.origineFirId !== origine.origineFirId) {
      throw new Error('FIR gia legato a un altro FIR d origine')
    }
    this.legami.set(figlioFirId, { tenantId, ...origine })
  }

  async leggiOrigine(tenantId: string, firId: string): Promise<OrigineTrasbordoParziale | null> {
    const l = this.legami.get(firId)
    if (!l || l.tenantId !== tenantId) return null
    const { tenantId: _t, ...origine } = l
    return origine
  }

  async elencaFigli(tenantId: string, origineFirId: string): Promise<FiglioTrasbordoParziale[]> {
    return [...this.legami.entries()]
      .filter(
        ([firId, l]) =>
          l.tenantId === tenantId && l.origineFirId === origineFirId && !this.annullati.has(firId)
      )
      .map(
        ([firId, l]) =>
          this.figli.get(firId) ?? {
            firId,
            numeroProgressivo: null,
            numeroFirRentri: null,
            statoFormularioRentri: null,
            quantita: 0,
            unitaMisura: 'kg',
            causale: l.causale,
          }
      )
  }
}
