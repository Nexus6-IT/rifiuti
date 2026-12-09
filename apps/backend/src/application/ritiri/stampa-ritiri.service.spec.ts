import { RitiroDatiNonValidiError } from './errori-ritiri'
import { StampaRitiriService } from './stampa-ritiri.service'

describe('StampaRitiriService — limite della distinta', () => {
  it('se i ritiri del giorno superano la pagina massima fallisce con un messaggio, non tronca in silenzio', async () => {
    const tx = { automezzo: { findFirst: jest.fn() } }
    const prisma = { $transaction: async (fn: (t: unknown) => unknown) => fn(tx) }
    const repo = { elenca: jest.fn().mockResolvedValue({ righe: [{}], totale: 2500 }) }
    const modelli = { listPredefiniti: jest.fn().mockResolvedValue([]), getById: jest.fn() }
    const pdf = { generateDistintaPDF: jest.fn() }
    const s = new StampaRitiriService(
      prisma as never,
      repo as never,
      pdf as never,
      modelli as never
    )

    await expect(
      s.distinta('5a5a5a5a-0000-4000-8000-00000000000a', '2026-12-01')
    ).rejects.toBeInstanceOf(RitiroDatiNonValidiError)
    expect(pdf.generateDistintaPDF).not.toHaveBeenCalled()
  })

  it('chiede al repository i soli ritiri PROGRAMMATI: il filtro sta in SQL, non in memoria', async () => {
    const tx = { automezzo: { findFirst: jest.fn() } }
    const prisma = { $transaction: async (fn: (t: unknown) => unknown) => fn(tx) }
    const repo = { elenca: jest.fn().mockResolvedValue({ righe: [], totale: 0 }) }
    const modelli = { listPredefiniti: jest.fn().mockResolvedValue([]), getById: jest.fn() }
    const pdf = { generateDistintaPDF: jest.fn().mockResolvedValue(Buffer.from('%PDF')) }
    const s = new StampaRitiriService(
      prisma as never,
      repo as never,
      pdf as never,
      modelli as never
    )

    await s.distinta('5a5a5a5a-0000-4000-8000-00000000000a', '2026-12-01')

    expect(repo.elenca).toHaveBeenCalledWith(
      tx,
      '5a5a5a5a-0000-4000-8000-00000000000a',
      expect.objectContaining({ stato: 'PROGRAMMATO' }),
      1,
      expect.any(Number)
    )
  })
})

describe('StampaRitiriService — FIR cartaceo vidimato (K2)', () => {
  const T = '5a5a5a5a-0000-4000-8000-00000000000a'
  const R1 = '5a5a5a5a-0000-4000-8000-0000000000a1'
  const R2 = '5a5a5a5a-0000-4000-8000-0000000000a2'
  const F1 = '5a5a5a5a-0000-4000-8000-0000000000f1'
  const F2 = '5a5a5a5a-0000-4000-8000-0000000000f2'

  it('serie mista: numero e QR dell ente solo sul FIR che ha consumato un numero, una sola lettura di scorta', async () => {
    const tx = {
      fIR: {
        findMany: jest.fn().mockResolvedValue([
          { id: F1, firNumber: 'FIR-2026-000001', rentriNumeroFir: null, rentriQrCodeBytes: null },
          { id: F2, firNumber: 'FIR-2026-000002', rentriNumeroFir: null, rentriQrCodeBytes: null },
        ]),
      },
      rentriNumeroVidimato: {
        findMany: jest.fn().mockResolvedValue([
          {
            firId: F2,
            numeroFir: 'XYZ 000300 R',
            qrCodeBytes: Buffer.from('q').toString('base64'),
          },
        ]),
      },
    }
    const prisma = { $transaction: async (fn: (t: unknown) => unknown) => fn(tx) }
    const repo = {
      leggiMolti: jest.fn().mockResolvedValue([{ fir: { id: F1 } }, { fir: { id: F2 } }]),
    }
    const modelli = { listPredefiniti: jest.fn().mockResolvedValue([]), getById: jest.fn() }
    const pdf = { generateFIRSeriePDF: jest.fn().mockResolvedValue(Buffer.from('%PDF')) }
    const s = new StampaRitiriService(
      prisma as never,
      repo as never,
      pdf as never,
      modelli as never
    )

    await s.stampaFir(T, [R1, R2])

    expect(tx.rentriNumeroVidimato.findMany).toHaveBeenCalledTimes(1)
    const [a, b] = pdf.generateFIRSeriePDF.mock.calls[0][0]
    expect(a.fir.rentriNumeroFir).toBeNull()
    expect(a.qrCodeDataUrl).toBeUndefined()
    expect(b.fir.rentriNumeroFir).toBe('XYZ 000300 R')
    expect(b.qrCodeDataUrl).toMatch(/^data:image\/png;base64,/)
  })
})
