/**
 * K6b (Q2) su Postgres reale, come `wasteflow_app`: un FIR emesso in continuita' e' riletto con il suo periodo, a
 * periodo CHIUSO non e' trasmissibile in digitale e nessun job viene accodato; un FIR ordinario resta trasmissibile.
 */
import { PrismaClient } from '@prisma/client'
import { urlComeRuolo } from '../../../infrastructure/database/client-come-ruolo'
import { eDatabaseDiTestLocale } from '../../../test-support/database-di-test'

const urlProprietario =
  process.env.DATABASE_URL ??
  'postgresql://wasteflow:wasteflow_ci@127.0.0.1:55841/wasteflow_ci?schema=public'
process.env.DATABASE_URL = urlComeRuolo(
  'wasteflow_app',
  process.env.DB_APP_PASSWORD ?? 'wasteflow_app_dev',
  urlProprietario
)
process.env.DATABASE_URL_SISTEMA = urlComeRuolo(
  'wasteflow_sistema',
  process.env.DB_SISTEMA_PASSWORD ?? 'wasteflow_sistema_dev',
  urlProprietario
)

import { TenantContext } from '../../../core/context/tenant-context'
import {
  PrismaService,
  creaPrismaServiceApplicativo,
} from '../../../infrastructure/persistence/prisma.service'
import { PrismaSistemaService } from '../../../infrastructure/persistence/prisma-sistema.service'
import { FIRPrismaRepository } from '../../../infrastructure/persistence/fir-prisma.repository'
import type { OpzioniEmissioneConNumerazione } from '../../../domain/fir/repositories/fir-repository.interface'
import { FIR, FirmaDigitale } from '../../../domain/fir/aggregates/fir.aggregate'
import { partitaIvaUnica } from '../../../test-support/anagrafiche-di-test'
import { cancellaAziendeDiProva } from '../../../test-support/cancella-azienda-di-prova'
import { PeriodiContinuitaRepository } from './periodi-continuita.repository'
import { TrasmettiFIRSecondoModalitaUseCase } from '../trasmetti-fir-secondo-modalita.use-case'

describe('FIR cartaceo di continuita (Postgres reale, ruolo wasteflow_app)', () => {
  const owner = new PrismaClient({ datasourceUrl: urlProprietario })
  let app: PrismaService
  let sistema: PrismaSistemaService
  let periodi: PeriodiContinuitaRepository
  let firRepo: FIRPrismaRepository
  let tenantId: string
  let userId: string
  let anno = 2300
  const SEDE = 'SITO-K6B'
  const STATO = { FORMULARI: 'NON_DISPONIBILE' }
  const come = <R>(fn: () => Promise<R>) => TenantContext.run({ tenantId }, async () => await fn())

  beforeAll(async () => {
    expect(eDatabaseDiTestLocale(urlProprietario)).toBe(true)
    app = creaPrismaServiceApplicativo()
    await app.onModuleInit()
    sistema = new PrismaSistemaService()
    periodi = new PeriodiContinuitaRepository(app)
    firRepo = new FIRPrismaRepository(app, sistema)
    const t = await owner.tenant.create({
      data: { partitaIva: partitaIvaUnica(), ragioneSociale: 'Cartaceo K6b SRL', country: 'IT' },
    })
    tenantId = t.id
    const k = Date.now()
    const u = await owner.user.create({
      data: {
        tenantId,
        keycloakId: `keycloak-k6b-${k}`,
        fiscalCode: 'RSSMRA80A01H501U',
        firstName: 'Mario',
        lastName: 'Rossi',
        email: `k6b-${k}@example.com`,
        role: 'ADMIN',
      },
    })
    userId = u.id
  })

  afterAll(async () => {
    if (tenantId) {
      await owner.fIR.deleteMany({ where: { tenantId } })
      await owner.rentriNumeroVidimato.deleteMany({ where: { tenantId } })
      await owner.activityLog.deleteMany({ where: { tenantId } })
      await owner.rentriContinuitaPeriodo.deleteMany({ where: { tenantId } })
      await owner.user.deleteMany({ where: { tenantId } })
      await cancellaAziendeDiProva(owner, tenantId)
    }
    await owner.$disconnect()
    await app?.$disconnect()
    await sistema?.$disconnect()
  })

  const firma = (): FirmaDigitale => ({
    firmatario: 'Mario Rossi',
    timestamp: new Date(),
    certificato: 'x',
    userId,
  })

  async function emettiFir(
    numeroVidimato?: OpzioniEmissioneConNumerazione['numeroVidimato']
  ): Promise<FIR> {
    return come(async () => {
      const fir = FIR.create({
        produttoreId: '11111111-1111-4111-8111-111111111111',
        rifiuto: { cerCode: '150101', quantita: 100 },
        trasportatoreId: '22222222-2222-4222-8222-222222222222',
        destinatarioId: '33333333-3333-4333-8333-333333333333',
        tenantId,
        creatoDaUserId: userId,
      })
      await firRepo.save(fir)
      await firRepo.emettiConNumerazione(
        fir,
        anno++,
        n => fir.emetti(n, firma()),
        numeroVidimato ? { numeroVidimato } : undefined
      )
      return fir
    })
  }

  it('emesso in continuita: riletto col periodo; a periodo CHIUSO non e trasmissibile e non si accoda nulla', async () => {
    await owner.rentriNumeroVidimato.create({
      data: {
        tenantId,
        numIscrSito: SEDE,
        codiceBlocco: 'BLOCCO-K6B',
        progressivo: 1,
        numeroFir: 'BCDFG 000001 K',
        qrCodeBytes: Buffer.from('qr').toString('base64'),
        stato: 'DISPONIBILE',
        dataVidimazione: new Date(),
      },
    })
    const p = await periodi.apri(tenantId, { apertoDa: userId, motivo: 'x', statoEnte: STATO })
    const fir = await emettiFir({
      numIscrSito: SEDE,
      obbligatorio: true,
      continuitaPeriodoId: p.id,
    })
    await periodi.chiudi(tenantId, { chiusoDa: userId, motivo: null })

    const riletto = (await come(() => firRepo.findById(fir.id)))!
    expect(riletto.continuitaPeriodoId).toBe(p.id)
    expect(riletto.canSyncToRENTRI()).toBe(false)

    const coda = { addSyncJob: jest.fn() }
    const trasmetti = new TrasmettiFIRSecondoModalitaUseCase(
      {
        getForTenant: async () => ({ modalitaLegame: 'AUTOMATICA', certificatoConfigurato: true }),
      } as any,
      coda as any,
      firRepo,
      { setContext: jest.fn(), info: jest.fn(), warn: jest.fn(), debug: jest.fn() } as any,
      { moduliAttivi: async () => ['rentri'] } as any
    )
    const esito = await come(() => trasmetti.eseguiSeAutomatica({ firId: fir.id, tenantId }))
    expect(esito).toEqual({ avviata: false, motivo: 'FIR_CARTACEO_CONTINUITA' })
    expect(coda.addSyncJob).not.toHaveBeenCalled()
  })

  it('FIR ordinario (nessun periodo): riletto senza periodo e trasmissibile', async () => {
    const fir = await emettiFir()
    const riletto = (await come(() => firRepo.findById(fir.id)))!
    expect(riletto.continuitaPeriodoId).toBeNull()
    expect(riletto.canSyncToRENTRI()).toBe(true)
  })

  it('B1: il job delle trasmissioni sospese non elenca il cartaceo (ne lo lascia occupare il LIMIT); l ordinario si', async () => {
    await owner.tenant.update({
      where: { id: tenantId },
      data: { rentriModalitaLegame: 'AUTOMATICA', subscriptionStatus: 'ACTIVE' },
    })
    await owner.rentriNumeroVidimato.create({
      data: {
        tenantId,
        numIscrSito: SEDE,
        codiceBlocco: 'BLOCCO-K6B2',
        progressivo: 1,
        numeroFir: 'BCDFG 000002 K',
        qrCodeBytes: Buffer.from('qr').toString('base64'),
        stato: 'DISPONIBILE',
        dataVidimazione: new Date(),
      },
    })
    const p = await periodi.apri(tenantId, { apertoDa: userId, motivo: 'x', statoEnte: STATO })
    const cartaceo = await emettiFir({
      numIscrSito: SEDE,
      obbligatorio: true,
      continuitaPeriodoId: p.id,
    })
    await periodi.chiudi(tenantId, { chiusoDa: userId, motivo: null })
    const ordinario = await emettiFir()
    await owner.$executeRaw`UPDATE firs SET updated_at = now() - interval '2 hours' WHERE id IN (${cartaceo.id}::uuid, ${ordinario.id}::uuid)`

    const elenco = await firRepo.elencaTrasmissioniRentriSospese(
      new Date(Date.now() - 3_600_000),
      1000,
      new Date('2000-01-01T00:00:00Z'),
      [tenantId]
    )
    const ids = elenco.map(r => r.firId)
    expect(ids).toContain(ordinario.id)
    expect(ids).not.toContain(cartaceo.id)
  })
})
