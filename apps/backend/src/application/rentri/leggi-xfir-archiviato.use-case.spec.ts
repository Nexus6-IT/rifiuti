import { LeggiXfirArchiviatoUseCase } from './leggi-xfir-archiviato.use-case'
import { XfirRentriInMemoria } from './xfir-rentri.in-memoria'

describe('LeggiXfirArchiviatoUseCase (FIR in viaggio P9, sola lettura locale)', () => {
  const fir = { id: 'f1', tenantId: 'A' }
  const firRepo: any = { findById: jest.fn() }
  let archivio: XfirRentriInMemoria
  let uc: LeggiXfirArchiviatoUseCase

  beforeEach(async () => {
    firRepo.findById.mockResolvedValue(fir)
    archivio = new XfirRentriInMemoria()
    uc = new LeggiXfirArchiviatoUseCase(firRepo, archivio)
  })

  const salva = (hash: string, tenant = 'A', firId = 'f1') =>
    archivio.salva(tenant, firId, {
      numeroFir: 'N1',
      contenuto: Buffer.from('PK' + hash),
      sha256: hash,
      nomeFile: 'a.zip',
      statoFormulario: 'Accettato',
      origine: 'MANUALE',
    })

  it('per id restituisce quella versione con il contenuto', async () => {
    const a = await salva('h1')
    await salva('h2')
    const x = await uc.execute('f1', 'A', a.xfir.id)
    expect(x.sha256).toBe('h1')
    expect(x.contenuto.toString()).toBe('PKh1')
  })

  it('senza id restituisce l ultima', async () => {
    await salva('h1')
    await salva('h2')
    expect((await uc.execute('f1', 'A')).sha256).toBe('h2')
  })

  it('FIR di un altro tenant: NOT_FOUND', async () => {
    await expect(uc.execute('f1', 'B')).rejects.toMatchObject({ code: 'NOT_FOUND' })
  })

  it('versione di un altro tenant o di un altro FIR: NOT_FOUND', async () => {
    const altra = await salva('h9', 'B', 'f1')
    await expect(uc.execute('f1', 'A', altra.xfir.id)).rejects.toMatchObject({ code: 'NOT_FOUND' })
  })

  it('nessuna versione archiviata: NOT_FOUND', async () => {
    await expect(uc.execute('f1', 'A')).rejects.toMatchObject({ code: 'NOT_FOUND' })
  })
})
