/**
 * Elenco FIR contro un Postgres reale COME `wasteflow_app` (RLS): le relazioni si caricano solo per
 * la pagina richiesta, e il risultato resta identico a quello del filtro e della pagina calcolati in
 * memoria su tutti i FIR dell'azienda.
 */
import { PrismaClient } from '@prisma/client'
import { urlComeRuolo } from '../../../infrastructure/database/client-come-ruolo'

const urlProprietario =
  process.env.DATABASE_URL ??
  'postgresql://wasteflow:wasteflow_ci@127.0.0.1:55432/wasteflow_ci?schema=public'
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
import { FIR, FIRStato, TipoTratta } from '../../../domain/fir/aggregates/fir.aggregate'
import { FIRResponseDto } from '../../../api/fir/dtos/fir-response.dto'
import { cancellaAziendeDiProva } from '../../../test-support/cancella-azienda-di-prova'
import { ListFIRsQueryHandler } from './list-firs.handler'
import { ListFIRsQuery } from './list-firs.query'

describe('Elenco FIR (Postgres reale, ruolo wasteflow_app)', () => {
  const owner = new PrismaClient({ datasourceUrl: urlProprietario })
  let app: PrismaService
  let sistema: PrismaSistemaService
  let repo: FIRPrismaRepository
  let handler: ListFIRsQueryHandler
  let tenantId = ''
  let userId = ''
  let rottoId = ''
  let continuitaId = ''
  let periodoId = ''
  const sfx = Date.now().toString().slice(-8)

  const nelTenant = <T>(fn: () => Promise<T>): Promise<T> =>
    TenantContext.run({ tenantId }, async () => await fn())

  const elenco = async (
    filtri: ListFIRsQuery['filters'],
    pagination?: { page: number; limit: number }
  ) =>
    (
      await nelTenant(() =>
        handler.execute(new ListFIRsQuery(tenantId, userId, filtri, pagination))
      )
    ).value

  const vista = (firs: FIR[]) => firs.map(f => FIRResponseDto.fromDomain(f))

  beforeAll(async () => {
    app = creaPrismaServiceApplicativo()
    await app.onModuleInit()
    sistema = new PrismaSistemaService()
    repo = new FIRPrismaRepository(app, sistema)
    handler = new ListFIRsQueryHandler(repo)

    tenantId = (
      await owner.tenant.create({
        data: { partitaIva: `EL${sfx}`.slice(0, 11), ragioneSociale: `Elenco FIR ${sfx}` },
      })
    ).id
    userId = (
      await owner.user.create({
        data: {
          tenantId,
          keycloakId: `kc-fir-elenco-${sfx}`,
          fiscalCode: 'RSSMRA80A01H501U',
          firstName: 'Mario',
          lastName: 'Rossi',
          email: `fir-elenco-${sfx}@example.it`,
          role: 'ADMIN',
        },
      })
    ).id

    for (let i = 0; i < 9; i++) {
      const fir = FIR.create({
        produttoreId: '11111111-1111-4111-8111-111111111111',
        rifiuto: { cerCode: i % 3 === 0 ? '160601' : '150101', quantita: 100 + i },
        trasportatoreId: '22222222-2222-4222-8222-222222222222',
        destinatarioId: '33333333-3333-4333-8333-333333333333',
        produttore: {
          ragioneSociale: i % 2 === 0 ? 'Alfa Metalli' : 'Beta Carta',
          partitaIva: '01234567890',
        },
        trasportatoriAggiuntivi: [
          { ordine: 1, tipoTratta: TipoTratta.TERRESTRE, denominazione: 'Gamma' },
        ],
        tenantId,
        creatoDaUserId: userId,
      })
      Object.assign(fir, {
        _firme: {
          produttore: {
            firmatario: 'Mario Rossi',
            timestamp: new Date(),
            certificato: 'x',
            userId,
          },
        },
      })
      await nelTenant(() => repo.save(fir))
      await owner.fIR.update({
        where: { id: fir.id },
        data: {
          createdAt: new Date(Date.UTC(2026, 0, i + 1)),
          ...(i === 4 ? { status: 'CANCELLED' } : {}),
          // Riga non ricostruibile (quantita' nulla): esce da elenco e totale, ed e' contata.
          ...(i === 6 ? { quantity: 0 } : {}),
        },
      })
      if (i === 6) rottoId = fir.id
      if (i === 8) continuitaId = fir.id
    }

    // Il piu' recente e' nato in continuita' RENTRI e ha consumato un numero vidimato.
    periodoId = (
      await owner.rentriContinuitaPeriodo.create({
        data: {
          tenantId,
          apertoIl: new Date('2026-01-09T08:00:00Z'),
          motivoApertura: 'prova',
          statoEnteAllApertura: {},
        },
      })
    ).id
    // Il periodo si scrive solo con la transizione da bozza a emesso (trigger K3).
    await owner.fIR.update({
      where: { id: continuitaId },
      data: { continuitaPeriodoId: periodoId, status: 'AWAITING_CARRIER' },
    })
    await owner.rentriNumeroVidimato.create({
      data: {
        tenantId,
        numIscrSito: 'SITO-EL',
        codiceBlocco: `BLK-${sfx}`,
        progressivo: 1,
        numeroFir: `NUM-${sfx}`,
        qrCodeBytes: 'cXI=',
        stato: 'USATO',
        firId: continuitaId,
        dataVidimazione: new Date(),
        dataConsumo: new Date(),
      },
    })
  })

  afterAll(async () => {
    if (tenantId) {
      await owner.rentriNumeroVidimato.deleteMany({ where: { tenantId } })
      await owner.fIR.deleteMany({ where: { tenantId } })
      await owner.rentriContinuitaPeriodo.deleteMany({ where: { tenantId } })
      await owner.user.deleteMany({ where: { tenantId } })
      await cancellaAziendeDiProva(owner, tenantId)
    }
    await Promise.all([owner.$disconnect(), app.onModuleDestroy(), sistema.onModuleDestroy()])
  })

  it.each<[string, ListFIRsQuery['filters'], number, number]>([
    ['senza filtri, prima pagina', undefined, 1, 3],
    ['senza filtri, ultima pagina', undefined, 3, 3],
    ['pagina oltre la fine', undefined, 9, 3],
    ['per stato', { stato: FIRStato.BOZZA }, 2, 3],
    ['cerca sul produttore', { cerca: 'alfa' }, 1, 2],
    ['cerca sul CER con spazi', { cerca: '16 06' }, 1, 10],
    ['cerca senza risultati', { cerca: 'zzz' }, 1, 10],
    ['cerca e stato', { cerca: 'beta', stato: FIRStato.BOZZA }, 2, 2],
  ])('%s: stessi risultati del calcolo in memoria', async (_nome, filtri, page, limit) => {
    const tutti = await nelTenant(() =>
      repo.findByTenant(tenantId, filtri, { onNonLeggibile: () => undefined })
    )
    const testo = filtri?.cerca?.replace(/\s/g, '').toLowerCase()
    const attesi = tutti.filter(
      f =>
        !testo ||
        f.rifiuto.cerCode.includes(testo) ||
        !!f.produttore?.ragioneSociale.toLowerCase().includes(testo)
    )

    const esito = await elenco(filtri, { page, limit })

    expect(vista(esito.items)).toEqual(vista(attesi.slice((page - 1) * limit, page * limit)))
    expect(esito.total).toBe(attesi.length)
    expect(esito.totalPages).toBe(Math.ceil(attesi.length / limit))
    expect(esito.nonLeggibili).toBe(1)
  })

  const gennaio = (giorno: number) => new Date(Date.UTC(2026, 0, giorno))

  it.each<[string, ListFIRsQuery['filters'], number, number]>([
    ['per codice CER', { cerCode: '160601' }, 2, 1],
    ['per periodo', { dataFrom: gennaio(2), dataTo: gennaio(5) }, 4, 0],
    ['per CER e data', { cerCode: '150101', dataFrom: gennaio(8) }, 2, 0],
    ['per periodo e ricerca', { dataTo: gennaio(5), cerca: 'beta' }, 2, 0],
  ])('%s: stessi FIR del calcolo in memoria', async (_nome, filtri, totale, nonLeggibili) => {
    const tutti = await nelTenant(() =>
      repo.findByTenant(tenantId, filtri, { onNonLeggibile: () => undefined })
    )
    const attesi = tutti.filter(
      f => !filtri?.cerca || f.produttore?.ragioneSociale.toLowerCase().includes(filtri.cerca)
    )

    const esito = await elenco(filtri, { page: 1, limit: 3 })

    expect(vista(esito.items)).toEqual(vista(attesi.slice(0, 3)))
    expect(esito.total).toBe(totale)
    expect(esito.nonLeggibili).toBe(nonLeggibili)
  })

  it('la pagina porta periodo di continuita e numero vidimato', async () => {
    const [primo] = (await elenco(undefined, { page: 1, limit: 2 })).items

    expect(primo.id).toBe(continuitaId)
    expect(primo.continuita?.periodoId).toBe(periodoId)
    expect(primo.numeroVidimatoConsumato).toBe(`NUM-${sfx}`)
  })

  it('carica le relazioni solo per i FIR della pagina', async () => {
    const perId = jest.spyOn(repo, 'findByIds')
    const tutti = jest.spyOn(repo, 'findByTenant')

    const esito = await elenco(undefined, { page: 1, limit: 2 })

    expect(esito.items).toHaveLength(2)
    expect(esito.items[0].firme.produttore).toBeDefined()
    expect(esito.items[0].trasportatoriAggiuntivi).toHaveLength(1)
    expect(esito.items.map(f => f.id)).not.toContain(rottoId)
    expect(perId).toHaveBeenCalledTimes(1)
    expect(perId.mock.calls[0][0]).toEqual(esito.items.map(f => f.id))
    expect((await tutti.mock.results[0].value)[0].trasportatoriAggiuntivi).toEqual([])
    jest.restoreAllMocks()
  })

  it.each<[number, number, number, number]>([
    [1, 1_000_000, 1, 100_000],
    [1, 100_000, 1, 100_000],
    [-3, -5, 1, 1],
  ])('page %i e limit %i diventano %i e %i', async (page, limit, pagina, tetto) => {
    const esito = await elenco(undefined, { page, limit })

    expect(esito.page).toBe(pagina)
    expect(esito.limit).toBe(tetto)
    expect(esito.total).toBe(8)
    expect(esito.items).toHaveLength(Math.min(tetto, 8))
  })
})
