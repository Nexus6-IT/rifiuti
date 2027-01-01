/**
 * Dashboard (Task 2b) contro un Postgres reale, collegato COME `wasteflow_app` dentro il
 * `TenantContext`: nome della ditta nei piu' frequenti, stati nel periodo, previsione sui mesi.
 * Il proprietario prepara i dati. Pulizia solo per id esatti (`pulisciTenantDiTest`).
 */
import { PrismaClient } from '@prisma/client'
import { urlComeRuolo } from '../../infrastructure/database/client-come-ruolo'
import { eDatabaseDiTestLocale } from '../../test-support/database-di-test'

const urlProprietario =
  process.env.DATABASE_URL ??
  'postgresql://wasteflow:wasteflow_ci@127.0.0.1:55438/wasteflow_ci?schema=public'
process.env.DATABASE_URL = urlComeRuolo(
  'wasteflow_app',
  process.env.DB_APP_PASSWORD ?? 'wasteflow_app_dev',
  urlProprietario
)

import { TenantContext } from '../../core/context/tenant-context'
import {
  PrismaService,
  creaPrismaServiceApplicativo,
} from '../../infrastructure/persistence/prisma.service'
import { partitaIvaUnica } from '../../test-support/anagrafiche-di-test'
import { pulisciTenantDiTest } from '../../test-support/legami-di-test'
import { AnalyticsService } from './analytics.service'
import { EsgService } from '../esg/esg.service'
import { RaccogliAndamentoMensileUseCase } from '../dashboard/raccogli-andamento-mensile.use-case'
import { LoggerService } from '../../core/logger/logger.service'

describe('Analytics dashboard: Postgres reale, ruolo wasteflow_app', () => {
  const owner = new PrismaClient({ datasourceUrl: urlProprietario })
  let app: PrismaService
  let service: AnalyticsService
  const tenantCreati: string[] = []
  let n = 0

  const nel = <R>(tenantId: string, fn: () => Promise<R>) =>
    TenantContext.run({ tenantId }, async () => await fn())

  beforeAll(async () => {
    expect(eDatabaseDiTestLocale(urlProprietario)).toBe(true)
    // Sessione non UTC: `presa_in_carico_il` è timestamptz, `transport_date` è timestamp in UTC,
    // e le date lette devono restare in UTC qualunque sia il fuso della sessione.
    await owner.$executeRawUnsafe(`ALTER ROLE wasteflow_app SET timezone = 'Europe/Rome'`)
    app = creaPrismaServiceApplicativo()
    const logger = {
      setContext: jest.fn(),
      info: jest.fn(),
      error: jest.fn(),
    } as unknown as LoggerService
    service = new AnalyticsService(app, logger)
  })

  afterAll(async () => {
    await owner.$executeRawUnsafe(`ALTER ROLE wasteflow_app RESET timezone`)
    await pulisciTenantDiTest(owner, tenantCreati)
    await owner.$disconnect()
    await app?.$disconnect()
  })

  async function azienda() {
    const suffisso = `${Date.now()}${++n}`.slice(-9)
    const t = await owner.tenant.create({
      data: { partitaIva: partitaIvaUnica(), ragioneSociale: 'Dashboard SRL', country: 'IT' },
    })
    tenantCreati.push(t.id)
    const u = await owner.user.create({
      data: {
        tenantId: t.id,
        keycloakId: `keycloak-dash-${suffisso}`,
        fiscalCode: 'RSSMRA80A01H501U',
        firstName: 'Mario',
        lastName: 'Rossi',
        email: `dash-${suffisso}@example.com`,
        role: 'ADMIN',
      },
    })
    return { tenantId: t.id, utenteId: u.id }
  }

  async function fir(
    a: { tenantId: string; utenteId: string },
    o: {
      createdAt: Date
      status?: 'DRAFT' | 'COMPLETED' | 'CANCELLED' | 'AWAITING_PRODUCER'
      producerPartitaIva?: string
      producerName?: string
      carrierPartitaIva?: string
      carrierName?: string
      /** Senza, coincide con la creazione. */
      transportDate?: Date
      presaInCaricoIl?: Date
      rentriStatoFormulario?: 'Annullato' | 'FirmaProduttore'
      /** La provenienza di import si scrive solo alla nascita. */
      provenienza?: {
        importSource: string
        legacyKey: string
        lottoImportId: string
        bloccatoInvio: true
        motivoBloccoInvio: string
      }
    }
  ) {
    return owner.fIR.create({
      data: {
        tenantId: a.tenantId,
        producerUserId: a.utenteId,
        producerPartitaIva: o.producerPartitaIva ?? partitaIvaUnica(),
        producerName: o.producerName ?? 'Produttore',
        producerAddress: 'Via Prova 1, 20100 Milano MI',
        carrierPartitaIva: o.carrierPartitaIva ?? partitaIvaUnica(),
        carrierName: o.carrierName ?? 'Trasportatore',
        carrierVehiclePlate: 'AB123CD',
        receiverPartitaIva: partitaIvaUnica(),
        receiverName: 'Destinatario',
        receiverAddress: 'Via Destinazione 1, 20100 Milano MI',
        cerCode: '20 03 01',
        wasteDescription: 'Rifiuto di prova',
        wasteCategory: 'Non pericoloso',
        quantity: 100,
        unit: 'KG',
        status: o.status ?? 'DRAFT',
        transportDate: o.transportDate ?? o.createdAt,
        presaInCaricoIl: o.presaInCaricoIl ?? null,
        rentriStatoFormulario: o.rentriStatoFormulario ?? null,
        createdAt: o.createdAt,
        ...o.provenienza,
      },
      select: { id: true },
    })
  }

  it('il nome e quello dello snapshot piu recente; un altro tenant con la stessa P. IVA non si vede', async () => {
    const a = await azienda()
    const b = await azienda()
    const piva = partitaIvaUnica()
    await fir(a, {
      status: 'COMPLETED',
      createdAt: new Date('2026-01-10T10:00:00Z'),
      producerPartitaIva: piva,
      producerName: 'Vecchio Nome SRL',
    })
    await fir(a, {
      status: 'COMPLETED',
      createdAt: new Date('2026-03-10T10:00:00Z'),
      producerPartitaIva: piva,
      producerName: 'Nuovo Nome SRL',
    })
    await fir(b, {
      status: 'COMPLETED',
      createdAt: new Date('2026-06-10T10:00:00Z'),
      producerPartitaIva: piva,
      producerName: 'Altro Tenant SRL',
    })

    const top = await nel(a.tenantId, () => service.getTopProducers(a.tenantId, 5))
    expect(top).toEqual([{ partitaIva: piva, nome: 'Nuovo Nome SRL', count: 2 }])
  })

  it('trasportatori: nome vuoto -> null; nome dello snapshot piu recente', async () => {
    const a = await azienda()
    const vuota = partitaIvaUnica()
    const piena = partitaIvaUnica()
    await fir(a, {
      status: 'COMPLETED',
      createdAt: new Date('2026-02-01T10:00:00Z'),
      carrierPartitaIva: vuota,
      carrierName: '   ',
    })
    await fir(a, {
      status: 'COMPLETED',
      createdAt: new Date('2026-02-01T10:00:00Z'),
      carrierPartitaIva: piena,
      carrierName: 'Trasporti Uno',
    })
    await fir(a, {
      status: 'COMPLETED',
      createdAt: new Date('2026-02-02T10:00:00Z'),
      carrierPartitaIva: piena,
      carrierName: 'Trasporti Due',
    })

    const top = await nel(a.tenantId, () => service.getTopCarriers(a.tenantId, 5))
    expect(top).toEqual([
      { partitaIva: piena, nome: 'Trasporti Due', count: 2 },
      { partitaIva: vuota, nome: null, count: 1 },
    ])
  })

  it("getFIRsByStatus con l'intervallo di novembre conta solo quelli di novembre", async () => {
    const a = await azienda()
    await fir(a, { createdAt: new Date('2026-10-20T10:00:00Z') })
    await fir(a, { createdAt: new Date('2026-11-03T10:00:00Z') })
    await fir(a, { createdAt: new Date('2026-11-20T10:00:00Z') })

    const intervallo = {
      startDate: new Date('2026-11-01T00:00:00Z'),
      endDate: new Date('2026-11-30T23:59:59.999Z'),
    }
    expect(await nel(a.tenantId, () => service.getFIRsByStatus(a.tenantId, intervallo))).toEqual({
      DRAFT: 2,
    })
    expect(await nel(a.tenantId, () => service.getFIRsByStatus(a.tenantId))).toEqual({ DRAFT: 3 })
  })

  it("previsione: retta sui sei mesi completi, calcolata a mano; l'altro tenant e il mese in corso non contano", async () => {
    const a = await azienda()
    const b = await azienda()
    const oggi = new Date(Date.UTC(2026, 10, 15, 12))
    // maggio..ottobre 2026: 10, 12, 14, 16, 18, 20 FIR -> retta y = 10 + 2x, x = 6 -> 22
    const conteggi = [10, 12, 14, 16, 18, 20]
    for (let i = 0; i < conteggi.length; i++) {
      for (let k = 0; k < conteggi[i]; k++) {
        await fir(a, {
          createdAt: new Date(Date.UTC(2026, 4 + i, 1 + (k % 27), 9)),
          status: 'COMPLETED',
        })
      }
    }
    // mese in corso (parziale) e altro tenant: non cambiano nulla
    for (let k = 0; k < 3; k++) await fir(a, { createdAt: new Date(Date.UTC(2026, 10, 2, 9)) })
    for (let k = 0; k < 50; k++) {
      await fir(b, { createdAt: new Date(Date.UTC(2026, 9, 2, 9)), status: 'COMPLETED' })
    }
    // bozze, in attesa e annullati in ottobre: la previsione parla solo dei FIR compiuti
    for (const status of ['DRAFT', 'AWAITING_PRODUCER', 'CANCELLED'] as const) {
      for (let k = 0; k < 7; k++) {
        await fir(a, { createdAt: new Date(Date.UTC(2026, 9, 3, 9)), status })
      }
    }

    expect(await nel(a.tenantId, () => service.predictNextMonthVolume(a.tenantId, oggi))).toBe(22)
    expect(await nel(b.tenantId, () => service.predictNextMonthVolume(b.tenantId, oggi))).toBe(50)
  }, 60_000)

  it('previsione: nessun mese completo -> null', async () => {
    const a = await azienda()
    await fir(a, { createdAt: new Date(Date.UTC(2026, 10, 2, 9)) })
    const oggi = new Date(Date.UTC(2026, 10, 15, 12))
    expect(await nel(a.tenantId, () => service.predictNextMonthVolume(a.tenantId, oggi))).toBeNull()
  })

  /** Un FIR per caso, stessa ditta: contano solo il compiuto e quello con uno stato RENTRI vivo. */
  async function popolazione(piva: string, quando: Date) {
    const a = await azienda()
    const comune = { createdAt: quando, producerPartitaIva: piva, carrierPartitaIva: piva }
    await fir(a, { ...comune, status: 'COMPLETED' })
    await fir(a, { ...comune, status: 'COMPLETED', rentriStatoFormulario: 'FirmaProduttore' })
    await fir(a, { ...comune, status: 'COMPLETED', rentriStatoFormulario: 'Annullato' })
    for (const status of ['DRAFT', 'AWAITING_PRODUCER', 'CANCELLED'] as const) {
      await fir(a, { ...comune, status })
    }
    return a
  }

  it('totale FIR: senza bozze, in attesa del produttore e annullati (anche presso RENTRI)', async () => {
    const a = await popolazione(partitaIvaUnica(), new Date('2026-03-10T10:00:00Z'))
    expect(await nel(a.tenantId, () => service.getTotalFIRs(a.tenantId))).toBe(2)
  })

  it('produttori più frequenti: stesso filtro', async () => {
    const piva = partitaIvaUnica()
    const a = await popolazione(piva, new Date('2026-03-10T10:00:00Z'))
    const top = await nel(a.tenantId, () => service.getTopProducers(a.tenantId, 5))
    expect(top.map(t => t.count)).toEqual([2])
  })

  it('trasportatori più frequenti: stesso filtro', async () => {
    const piva = partitaIvaUnica()
    const a = await popolazione(piva, new Date('2026-03-10T10:00:00Z'))
    const top = await nel(a.tenantId, () => service.getTopCarriers(a.tenantId, 5))
    expect(top.map(t => t.count)).toEqual([2])
  })

  it('crescita: per data di trasporto, non di creazione, e con lo stesso filtro', async () => {
    const oggi = new Date(Date.UTC(2026, 10, 15, 12))
    // 23:30 a Roma del 31 ottobre (ora solare, UTC+1): ancora ottobre.
    const a = await popolazione(partitaIvaUnica(), new Date('2026-10-31T22:30:00Z'))
    // Mezz'ora dopo la mezzanotte di Roma del 1° novembre: è novembre, anche se in UTC è ottobre.
    await fir(a, { createdAt: new Date('2026-10-31T23:30:00Z'), status: 'COMPLETED' })
    // Creati oggi ma trasportati mesi fa: non sono del mese.
    await fir(a, {
      createdAt: oggi,
      transportDate: new Date('2026-05-10T10:00:00Z'),
      status: 'COMPLETED',
    })
    // La presa in carico vale più della data di trasporto.
    await fir(a, {
      createdAt: oggi,
      transportDate: new Date('2026-05-10T10:00:00Z'),
      presaInCaricoIl: new Date('2026-11-02T10:00:00Z'),
      status: 'COMPLETED',
    })

    const crescita = await nel(a.tenantId, () => service.getMonthOverMonthGrowth(a.tenantId, oggi))
    expect(crescita).toMatchObject({ current: 2, previous: 2 })
  })

  it('andamento e previsione: un FIR creato oggi e trasportato mesi fa sta nel suo mese', async () => {
    const a = await azienda()
    const oggi = new Date(Date.UTC(2026, 10, 15, 12))
    const base = { createdAt: oggi, status: 'COMPLETED' as const }
    await fir(a, { ...base, transportDate: new Date('2026-05-10T10:00:00Z') })
    // Mesi di Roma con l'ora legale (UTC+2): le 21:30 UTC del 30 giugno sono ancora giugno.
    await fir(a, { ...base, transportDate: new Date('2026-06-30T21:30:00Z') })
    await fir(a, {
      ...base,
      transportDate: new Date('2026-05-10T10:00:00Z'),
      // 00:30 del 1° agosto a Roma.
      presaInCaricoIl: new Date('2026-07-31T22:30:00Z'),
    })
    await fir(a, {
      ...base,
      transportDate: new Date('2026-05-10T10:00:00Z'),
      rentriStatoFormulario: 'Annullato',
    })

    const andamento = new RaccogliAndamentoMensileUseCase(app)
    const { mesi } = await nel(a.tenantId, () => andamento.raccogli(a.tenantId, oggi))
    expect(mesi.filter(m => m.conteggio > 0)).toEqual([
      { mese: '2026-05', conteggio: 1 },
      { mese: '2026-06', conteggio: 1 },
      { mese: '2026-08', conteggio: 1 },
    ])
    // Serie mag..ott = 1, 1, 0, 1, 0, 0.
    expect(await nel(a.tenantId, () => service.predictNextMonthVolume(a.tenantId, oggi))).toBe(0)
  })

  it('mesi di Roma attraverso il cambio dell’ora (marzo e ottobre)', async () => {
    const a = await azienda()
    const oggi = new Date(Date.UTC(2026, 10, 15, 12))
    for (const istante of [
      '2026-03-31T22:30:00Z', // 00:30 del 1° aprile (ora legale, UTC+2)
      '2026-02-28T22:30:00Z', // 23:30 del 28 febbraio (ora solare)
      '2026-09-30T22:30:00Z', // 00:30 del 1° ottobre (ora legale)
      '2026-10-31T23:30:00Z', // 00:30 del 1° novembre (ora solare)
    ]) {
      await fir(a, { createdAt: new Date(istante), status: 'COMPLETED' })
    }

    const andamento = new RaccogliAndamentoMensileUseCase(app)
    const { mesi } = await nel(a.tenantId, () => andamento.raccogli(a.tenantId, oggi))
    expect(mesi.filter(m => m.conteggio > 0).map(m => m.mese)).toEqual([
      '2026-02',
      '2026-04',
      '2026-10',
      '2026-11',
    ])
    // Il 31 ottobre alle 23:30 UTC a Roma è già novembre: il mese in corso è novembre.
    const aCavallo = new Date('2026-10-31T23:30:00Z')
    const serie = await nel(a.tenantId, () => andamento.raccogli(a.tenantId, aCavallo))
    expect(serie.mesi[11]).toEqual({ mese: '2026-11', conteggio: 1 })
  })

  it('stati nel periodo: per data di trasporto, con tutti gli stati', async () => {
    const a = await azienda()
    const oggi = new Date('2026-11-15T10:00:00Z')
    await fir(a, { createdAt: oggi, transportDate: new Date('2026-05-10T10:00:00Z') })
    await fir(a, {
      createdAt: new Date('2026-05-10T10:00:00Z'),
      transportDate: oggi,
      status: 'CANCELLED',
    })
    await fir(a, {
      createdAt: oggi,
      transportDate: new Date('2026-05-10T10:00:00Z'),
      presaInCaricoIl: oggi,
      status: 'COMPLETED',
    })

    const novembre = {
      startDate: new Date('2026-11-01T00:00:00Z'),
      endDate: new Date('2026-11-30T23:59:59.999Z'),
    }
    expect(await nel(a.tenantId, () => service.getFIRsByStatus(a.tenantId, novembre))).toEqual({
      CANCELLED: 1,
      COMPLETED: 1,
    })
  })

  it('ESG e cruscotto coincidono a parità di periodo: kg, data di trasporto, stati, codici', async () => {
    const a = await azienda()
    const logger = { setContext: jest.fn(), info: jest.fn() } as unknown as LoggerService
    const esg = new EsgService(app, logger)
    const g = (giorno: string) => new Date(`${giorno}T10:00:00Z`)
    const caso = async (o: {
      quantity: number
      unit?: string
      codice?: string
      status?: 'COMPLETED' | 'DRAFT' | 'CANCELLED' | 'AWAITING_PRODUCER'
      trasporto: string
      presa?: string
      creato?: string
      rentri?: 'Annullato'
    }) => {
      const { id } = await fir(a, {
        createdAt: g(o.creato ?? o.trasporto),
        status: o.status ?? 'COMPLETED',
      })
      await owner.fIR.update({
        where: { id },
        data: {
          quantity: o.quantity,
          unit: o.unit ?? 'kg',
          wasteOperationCode: o.codice ?? null,
          transportDate: g(o.trasporto),
          presaInCaricoIl: o.presa ? g(o.presa) : null,
          rentriStatoFormulario: o.rentri ?? null,
        },
      })
    }
    // Marzo: vale la presa in carico, poi la data di trasporto; la creazione non conta.
    await caso({
      quantity: 2,
      unit: 't',
      codice: 'R3',
      trasporto: '2026-02-01',
      presa: '2026-03-10',
    })
    await caso({ quantity: 500, codice: 'R13', trasporto: '2026-03-15', creato: '2026-05-01' })
    await caso({ quantity: 300, codice: 'D15', trasporto: '2026-03-16' })
    await caso({ quantity: 100, unit: 'KG', trasporto: '2026-03-17' })
    await caso({ quantity: 50, unit: 'litri', codice: 'R3', trasporto: '2026-03-18' })
    for (const status of ['DRAFT', 'AWAITING_PRODUCER', 'CANCELLED'] as const) {
      await caso({ quantity: 999, codice: 'R3', status, trasporto: '2026-03-19' })
    }
    // Creato a marzo ma trasportato ad aprile.
    await caso({ quantity: 1000, codice: 'R3', trasporto: '2026-04-10', creato: '2026-03-01' })
    // Compiuto in locale ma annullato presso RENTRI: fuori da entrambe le pagine.
    await caso({
      quantity: 999,
      codice: 'R3',
      trasporto: '2026-03-20',
      rentri: 'Annullato',
    })

    const marzo = {
      startDate: new Date('2026-02-28T23:00:00Z'),
      endDate: new Date('2026-03-31T21:59:59.999Z'),
    }
    for (const periodo of [marzo, {}]) {
      const report = await nel(a.tenantId, () => esg.getEnvironmentalReport(a.tenantId, periodo))
      const dest = await nel(a.tenantId, () => service.getWasteByDestination(a.tenantId, periodo))
      const perCer = await nel(a.tenantId, () => service.getWasteByCERCode(a.tenantId, periodo))
      const totale = await nel(a.tenantId, () => service.getTotalWasteQuantity(a.tenantId, periodo))
      const aprile = periodo === marzo ? 0 : 1000

      expect(report.totals).toMatchObject({
        recoveryKg: 2000 + aprile,
        awaitingKg: 500,
        disposalKg: 300,
        unclassifiedKg: 100,
        producedKg: 2900 + aprile,
      })
      expect(dest.recovery.quantity).toBe(report.totals.recoveryKg)
      expect(dest.awaiting.quantity).toBe(report.totals.awaitingKg)
      expect(dest.disposal.quantity).toBe(report.totals.disposalKg)
      expect(dest.unclassified.quantity).toBe(report.totals.unclassifiedKg)
      expect(dest.recyclingRate).toBeCloseTo(report.totals.recyclingRate, 10)
      expect(dest.senzaPeso).toEqual(report.senzaPeso)
      expect(report.senzaPeso).toEqual({ formulari: 1, unita: ['litri'] })
      expect(totale).toBe(report.totals.producedKg)
      expect(perCer.reduce((n, c) => n + c.totalQuantity, 0)).toBe(totale)
    }
  })

  describe('tempo medio fra prima e ultima firma', () => {
    type Azienda = Awaited<ReturnType<typeof azienda>>
    const RUOLI = ['PRODUTTORE', 'TRASPORTATORE', 'DESTINATARIO']

    /** Un FIR con le firme alle ore indicate (UTC) dello stesso giorno. */
    async function firFirmato(
      a: Azienda,
      ore: number[],
      o: {
        status?: 'COMPLETED' | 'SYNCED_TO_RENTRI' | 'AWAITING_PRODUCER'
        importato?: boolean
        ruoli?: string[]
      } = {}
    ) {
      const { id } = await fir(a, {
        createdAt: new Date('2026-01-01T00:00:00Z'),
        provenienza: o.importato ? await provenienzaImport(a) : undefined,
      })
      await owner.fIR.update({ where: { id }, data: { status: o.status ?? 'COMPLETED' } })
      for (const [i, ora] of ore.entries()) {
        await owner.fIRSignature.create({
          data: {
            firId: id,
            tenantId: a.tenantId,
            userId: a.utenteId,
            role: o.ruoli?.[i] ?? RUOLI[i],
            signedAt: new Date(Date.UTC(2026, 2, 1, ora)),
            signatureValue: 'x',
            certificateHash: 'x',
            documentHash: 'x',
          },
        })
      }
    }

    async function provenienzaImport(a: Azienda) {
      const lotto = await owner.lottoImport.create({
        data: {
          tenantId: a.tenantId,
          importSource: 'LEGACY',
          archivio: 'WW00012026',
          ambito: 'ANAGRAFICHE',
          formatoStaging: 'legacy-staging/1',
          hashStaging: 'd'.repeat(64),
        },
      })
      return {
        importSource: 'LEGACY',
        legacyKey: `2026|FIR|${a.tenantId}`,
        lottoImportId: lotto.id,
        bloccatoInvio: true as const,
        motivoBloccoInvio: 'importato',
      }
    }

    const medio = (a: Azienda) => nel(a.tenantId, () => service.getAverageSignatureTime(a.tenantId))

    it('media sui consegnati non importati con almeno due firme, della sola azienda', async () => {
      const a = await azienda()
      const altra = await azienda()
      await firFirmato(a, [18, 8, 10]) // 10 ore, non in ordine di inserimento
      await firFirmato(a, [8, 12], { status: 'SYNCED_TO_RENTRI' }) // 4 ore
      await firFirmato(a, [8]) // una firma sola
      await firFirmato(a, [0, 23], { status: 'AWAITING_PRODUCER' }) // non consegnato
      await firFirmato(a, [0, 23], { importato: true })
      await firFirmato(altra, [0, 23])

      expect(await medio(a)).toBe(7)
    })

    it('PRODUTTORE (ciclo di vita) e PRODUCER (QES) sono lo stesso soggetto, non due', async () => {
      const a = await azienda()
      await firFirmato(a, [8, 20], { ruoli: ['PRODUTTORE', 'PRODUCER'] }) // un solo soggetto: escluso
      // produttore alle 8 e di nuovo (QES) alle 20, trasportatore alle 10: dalla prima all'ultima, 12 ore
      await firFirmato(a, [8, 10, 20], { ruoli: ['PRODUTTORE', 'CARRIER', 'PRODUCER'] })

      expect(await medio(a)).toBe(12)
    })

    it('nessun FIR con due firme: null, non zero', async () => {
      const a = await azienda()
      await firFirmato(a, [8])

      expect(await medio(a)).toBeNull()
    })
  })
})
