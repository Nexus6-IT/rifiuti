import 'reflect-metadata'
import { FIRModule } from './fir.module'
import { FIRControllerV2 } from '../api/fir/fir.controller.v2'
import { CollegaParteRegistroUseCase } from '../application/fir/use-cases/collega-parte-registro.use-case'
import { FIRPrismaRepository } from '../infrastructure/persistence/fir-prisma.repository'

describe('FIRModule - collegamento delle parti all anagrafica', () => {
  const providers: Array<{
    provide?: unknown
    useFactory?: (...a: never[]) => unknown
    inject?: unknown[]
  }> = Reflect.getMetadata('providers', FIRModule)

  it('registra il caso d uso come provider, costruito dal repository FIR', () => {
    const p = providers.find(x => x.provide === CollegaParteRegistroUseCase)
    expect(p).toBeDefined()
    expect(p?.inject).toEqual([FIRPrismaRepository])
    const repo = { leggiCandidati: jest.fn(), collegaParte: jest.fn() }
    expect(p?.useFactory?.(repo as never)).toBeInstanceOf(CollegaParteRegistroUseCase)
  })

  it('il controller lo riceve per iniezione, non lo costruisce', () => {
    const tipi: unknown[] = Reflect.getMetadata('design:paramtypes', FIRControllerV2)
    expect(tipi).toContain(CollegaParteRegistroUseCase)
    expect(tipi).not.toContain(FIRPrismaRepository)
  })
})
