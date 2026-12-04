import { randomUUID } from 'crypto'
import { CopiaRentri, ICopieRentriRepository, NuovaCopia } from './copie-rentri.port'

/** Implementazione in memoria della porta, per i test unitari e l'oracolo (nessun database). */
export class CopieRentriInMemoria extends ICopieRentriRepository {
  readonly righe: CopiaRentri[] = []
  /** Per far fallire la scrittura nei test. */
  errore: Error | null = null

  async registra(tenantId: string, dati: NuovaCopia): Promise<CopiaRentri> {
    if (this.errore) throw this.errore
    const adesso = new Date()
    const gia = this.righe.find(
      r => r.tenantId === tenantId && r.firId === dati.firId && r.ruolo === dati.ruolo
    )
    if (gia) {
      gia.numeroFir = dati.numeroFir
      gia.identificativoEnte = dati.identificativoEnte
      const mantieni = gia.stato === 'CONFERMATA' && dati.stato === 'DA_CONFERMARE'
      if (!mantieni) gia.stato = dati.stato
      if (dati.numIscrSito !== undefined) gia.numIscrSito = dati.numIscrSito
      if (dati.xfirSha256 !== undefined) gia.xfirSha256 = dati.xfirSha256
      if (dati.caricataIl !== undefined) gia.caricataIl = dati.caricataIl
      if (dati.confermataIl !== undefined && !(mantieni && dati.confermataIl === null)) {
        gia.confermataIl = dati.confermataIl
      }
      gia.aggiornataIl = adesso
      return { ...gia }
    }
    const nuova: CopiaRentri = {
      id: randomUUID(),
      tenantId,
      firId: dati.firId,
      numeroFir: dati.numeroFir,
      ruolo: dati.ruolo,
      stato: dati.stato,
      identificativoEnte: dati.identificativoEnte,
      numIscrSito: dati.numIscrSito ?? null,
      xfirSha256: dati.xfirSha256 ?? null,
      caricataIl: dati.caricataIl ?? null,
      confermataIl: dati.confermataIl ?? null,
      rilevataIl: adesso,
      aggiornataIl: adesso,
    }
    this.righe.push(nuova)
    return { ...nuova }
  }

  async elenca(tenantId: string, firId: string): Promise<CopiaRentri[]> {
    if (this.errore) throw this.errore
    return this.righe.filter(r => r.tenantId === tenantId && r.firId === firId).map(r => ({ ...r }))
  }

  async elencaDaConfermare(tenantId: string): Promise<CopiaRentri[]> {
    if (this.errore) throw this.errore
    return this.righe
      .filter(r => r.tenantId === tenantId && r.stato === 'DA_CONFERMARE')
      .sort((a, b) => a.rilevataIl.getTime() - b.rilevataIl.getTime())
      .map(r => ({ ...r }))
  }
}
