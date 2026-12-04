import { FIR } from '../../domain/fir/aggregates/fir.aggregate'
import { ElencaXfirUseCase } from './elenca-xfir.use-case'
import { XfirRentriInMemoria } from './xfir-rentri.in-memoria'

describe('ElencaXfirUseCase', () => {
  const fir = FIR.create({
    produttoreId: 'p',
    trasportatoreId: 't',
    destinatarioId: 'd',
    tenantId: 'tenant-1',
    rifiuto: { cerCode: '150101', quantita: 100 },
  })

  it('elenca le versioni del FIR senza contenuto, e rifiuta un altro tenant con NOT_FOUND', async () => {
    const archivio = new XfirRentriInMemoria()
    await archivio.salva('tenant-1', fir.id, {
      numeroFir: 'X',
      contenuto: Buffer.from('PK'),
      sha256: 'a'.repeat(64),
      nomeFile: null,
      statoFormulario: null,
      origine: 'MANUALE',
    })
    const uc = new ElencaXfirUseCase(
      { findById: jest.fn().mockResolvedValue(fir) } as any,
      archivio
    )
    const elenco = await uc.execute(fir.id, 'tenant-1')
    expect(elenco).toHaveLength(1)
    expect(elenco[0]).not.toHaveProperty('contenuto')
    await expect(uc.execute(fir.id, 'altro')).rejects.toMatchObject({ code: 'NOT_FOUND' })
  })
})
