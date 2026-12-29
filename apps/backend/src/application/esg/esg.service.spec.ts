import { Test, TestingModule } from '@nestjs/testing'
import { EsgService } from './esg.service'
import { PrismaService } from '../../infrastructure/database/prisma.service'
import { LoggerService } from '../../core/logger/logger.service'
import { co2FactorForCer } from './emission-factors'

/**
 * Verifica gli indicatori ESG derivati dai FIR (recupero/smaltimento):
 * tasso di recupero, kg deviati da discarica e CO₂ evitata stimata.
 */
describe('EsgService', () => {
  let service: EsgService
  let prisma: PrismaService

  beforeEach(async () => {
    const mockLogger = {
      setContext: jest.fn(),
      info: jest.fn(),
      warn: jest.fn(),
      error: jest.fn(),
      debug: jest.fn(),
    } as any

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        EsgService,
        { provide: PrismaService, useValue: { fIR: { groupBy: jest.fn() } } },
        { provide: LoggerService, useValue: mockLogger },
      ],
    }).compile()

    service = module.get(EsgService)
    prisma = module.get(PrismaService)
  })

  const gruppo = (
    wasteOperationCode: string | null,
    quantity: number,
    o: { cerCode?: string; unit?: string; formulari?: number } = {}
  ) => ({
    cerCode: o.cerCode ?? '150101',
    wasteOperationCode,
    unit: o.unit ?? 'kg',
    _count: o.formulari ?? 1,
    _sum: { quantity },
  })
  const conGruppi = (...gruppi: unknown[]) =>
    (prisma.fIR.groupBy as jest.Mock).mockResolvedValue(gruppi)

  it('aggrega recupero/smaltimento e calcola recyclingRate, kg deviati e CO₂ evitata', async () => {
    conGruppi(
      gruppo('R3', 100), // cap.15 → factor 1.2
      gruppo('D1', 20),
      gruppo('R5', 50, { cerCode: '170504' }) // cap.17 → factor 0.05
    )

    const report = await service.getEnvironmentalReport('tenant-1')

    expect(report.totals.recoveryKg).toBe(150)
    expect(report.totals.disposalKg).toBe(20)
    expect(report.totals.producedKg).toBe(170)
    expect(report.totals.recyclingRate).toBeCloseTo(150 / 170, 5)
    expect(report.landfillDivertedKg).toBe(150)
    expect(report.co2AvoidedKg).toBeCloseTo(
      100 * co2FactorForCer('150101') + 50 * co2FactorForCer('170504'),
      5
    )
    expect(report.byCer[0].cerCode).toBe('150101')
    expect(report.byCer).toHaveLength(2)
  })

  it('somma in kg: le tonnellate si convertono, i litri si contano a parte', async () => {
    conGruppi(
      gruppo('R3', 2, { unit: 't' }),
      gruppo('R3', 500, { unit: 'KG' }),
      gruppo('R3', 80, { unit: 'litri', formulari: 2 }),
      gruppo('D1', 3, { unit: 'mc', cerCode: '170504' })
    )

    const report = await service.getEnvironmentalReport('tenant-1')

    expect(report.totals.recoveryKg).toBe(2500)
    expect(report.totals.producedKg).toBe(2500)
    expect(report.senzaPeso).toEqual({ formulari: 3, unita: ['litri', 'mc'] })
    expect(report.byCer.map(c => c.cerCode)).toEqual(['150101'])
  })

  it('senza codice R/D il formulario è «non classificato», qualunque sia il tipo salvato', async () => {
    conGruppi(gruppo(null, 5), gruppo('', 7), gruppo('R3', 88))

    const report = await service.getEnvironmentalReport('tenant-1')

    expect(report.totals.unclassifiedKg).toBe(12)
    expect(report.totals.disposalKg).toBe(0)
    expect(report.totals.producedKg).toBe(100)
    expect(report.totals.recyclingRate).toBeCloseTo(0.88, 5)
  })

  it('filtra per tenant ed esclude bozze, in attesa del produttore e annullati', async () => {
    conGruppi()

    await service.getEnvironmentalReport('tenant-xyz')

    const args = (prisma.fIR.groupBy as jest.Mock).mock.calls[0][0]
    expect(args.where.tenantId).toBe('tenant-xyz')
    expect(args.where.status).toEqual({ notIn: ['DRAFT', 'AWAITING_PRODUCER', 'CANCELLED'] })
    expect(args.where.createdAt).toBeUndefined()
  })

  it('non divide per zero quando non ci sono FIR', async () => {
    ;(prisma.fIR.groupBy as jest.Mock).mockResolvedValue([])

    const report = await service.getEnvironmentalReport('tenant-1')

    expect(report.totals.producedKg).toBe(0)
    expect(report.totals.recyclingRate).toBe(0)
    expect(report.co2AvoidedKg).toBe(0)
    expect(report.landfillDivertedKg).toBe(0)
    expect(report.byCer).toEqual([])
  })
})
