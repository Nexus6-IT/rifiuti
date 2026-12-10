/**
 * FIR cartaceo vidimato (K2) su Postgres reale, collegato COME `wasteflow_app` (RLS attiva) e dentro
 * il `TenantContext`: in MANUALE l'emissione consuma un numero della scorta SE C'E' (scorta vuota =
 * nessun errore e nessun consumo), due emissioni simultanee prendono numeri diversi, un FIR annullato
 * lascia il numero USATO, e il PDF porta numero e QR letti dalla scorta. Il proprietario prepara
 * l'azienda; la pulizia toglie solo gli id creati qui.
 *
 * Eseguire con `npm run test:postgres` (o jest con `jest.postgres.config.js`).
 */
import { PrismaClient } from '@prisma/client'
import { PNG } from 'pngjs'
import jsQR from 'jsqr'
import { urlComeRuolo } from '../../../infrastructure/database/client-come-ruolo'
import { eDatabaseDiTestLocale } from '../../../test-support/database-di-test'

const urlProprietario =
  process.env.DATABASE_URL ??
  'postgresql://wasteflow:wasteflow_ci@127.0.0.1:55801/wasteflow_ci?schema=public'
// I servizi dell'applicazione leggono queste due variabili, come in produzione.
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
import { RentriScortaRepository } from '../../../infrastructure/persistence/rentri-scorta.repository'
import type { OpzioniEmissioneConNumerazione } from '../../../domain/fir/repositories/fir-repository.interface'
import { FIR, FirmaDigitale } from '../../../domain/fir/aggregates/fir.aggregate'
import { PDFService } from '../../../infrastructure/pdf/pdf.service'
import { contenutoQrVidimazione } from '../../../infrastructure/rentri/qr/qr-vidimazione'
import { PdfController } from '../../../api/pdf/pdf.controller'
import { partitaIvaUnica } from '../../../test-support/anagrafiche-di-test'
import { cancellaAziendeDiProva } from '../../../test-support/cancella-azienda-di-prova'
import { eScortaRentriVuota } from '../../../domain/rentri/scorta-rentri-vuota'

describe('FIR cartaceo vidimato in MANUALE (Postgres reale, ruolo wasteflow_app)', () => {
  const owner = new PrismaClient({ datasourceUrl: urlProprietario })
  let app: PrismaService
  let sistema: PrismaSistemaService
  let repo: FIRPrismaRepository
  let scorta: RentriScortaRepository
  let tenantId: string
  let userId: string
  let anno = 2100
  const SEDE = 'SITO-CARTACEO-1'
  const REG_P = '11111111-1111-4111-8111-111111111111'
  const REG_T = '22222222-2222-4222-8222-222222222222'
  const REG_D = '33333333-3333-4333-8333-333333333333'
  const QR = Buffer.from('byte-firmati-dall-ente-k2').toString('base64')
  // MANUALE: consumo non obbligatorio.
  const manuale: OpzioniEmissioneConNumerazione = {
    numeroVidimato: { numIscrSito: SEDE, obbligatorio: false },
  }

  const nel = <R>(fn: () => Promise<R>) => TenantContext.run({ tenantId }, async () => await fn())

  beforeAll(async () => {
    expect(eDatabaseDiTestLocale(urlProprietario)).toBe(true)
    app = creaPrismaServiceApplicativo()
    await app.onModuleInit()
    sistema = new PrismaSistemaService()
    repo = new FIRPrismaRepository(app, sistema)
    scorta = new RentriScortaRepository(app as never)
    const [r] = await app.$queryRaw<{ u: string }[]>`SELECT current_user AS u`
    expect(r.u).toBe('wasteflow_app')

    const tenant = await owner.tenant.create({
      data: { partitaIva: partitaIvaUnica(), ragioneSociale: 'Cartaceo SRL', country: 'IT' },
    })
    tenantId = tenant.id
    const k = Date.now()
    const user = await owner.user.create({
      data: {
        tenantId,
        keycloakId: `keycloak-k2-${k}`,
        fiscalCode: 'RSSMRA80A01H501U',
        firstName: 'Mario',
        lastName: 'Rossi',
        email: `k2-${k}@example.com`,
        role: 'OPERATOR',
      },
    })
    userId = user.id
  })

  afterAll(async () => {
    if (tenantId) {
      await owner.rentriNumeroVidimato.deleteMany({ where: { tenantId } })
      await owner.fIR.deleteMany({ where: { tenantId } })
      await owner.user.deleteMany({ where: { tenantId } })
      await cancellaAziendeDiProva(owner, tenantId)
    }
    await owner.$disconnect()
    await app?.$disconnect()
    await sistema?.$disconnect()
  })

  beforeEach(async () => {
    await owner.rentriNumeroVidimato.deleteMany({ where: { tenantId } })
  })

  const firma = (): FirmaDigitale => ({
    firmatario: 'Mario Rossi',
    timestamp: new Date(),
    certificato: 'x',
    userId,
  })

  const bozza = (): Promise<FIR> =>
    nel(async () => {
      const fir = FIR.create({
        produttoreId: REG_P,
        rifiuto: { cerCode: '150101', quantita: 100 },
        trasportatoreId: REG_T,
        destinatarioId: REG_D,
        tenantId,
        creatoDaUserId: userId,
      })
      await repo.save(fir)
      return fir
    })

  const emetti = (fir: FIR, opzioni?: OpzioniEmissioneConNumerazione) =>
    nel(() => repo.emettiConNumerazione(fir, anno++, n => fir.emetti(n, firma()), opzioni))

  async function seed(n: number): Promise<void> {
    for (let progressivo = 1; progressivo <= n; progressivo++) {
      await owner.rentriNumeroVidimato.create({
        data: {
          tenantId,
          numIscrSito: SEDE,
          codiceBlocco: 'BLOCCO-K2',
          progressivo,
          numeroFir: `BCDFG ${String(progressivo).padStart(6, '0')} K`,
          qrCodeBytes: QR,
          stato: 'DISPONIBILE',
          dataVidimazione: new Date(),
        },
      })
    }
  }

  const consumato = (firId: string) => nel(() => scorta.trovaConsumatoDaFir(tenantId, firId))

  it('MANUALE con scorta: il numero piu basso diventa USATO col fir_id', async () => {
    await seed(2)
    const f = await bozza()
    await emetti(f, manuale)

    const usato = await consumato(f.id)
    expect(usato?.progressivo).toBe(1)
    expect(usato?.firId).toBe(f.id)
    expect(
      await owner.rentriNumeroVidimato.count({ where: { tenantId, stato: 'DISPONIBILE' } })
    ).toBe(1)
  })

  it('MANUALE senza scorta: emissione riuscita, nessun consumo, nessun errore', async () => {
    const f = await bozza()
    await emetti(f, manuale)

    const riga = await owner.fIR.findUnique({ where: { id: f.id } })
    expect(riga?.status).not.toBe('DRAFT')
    expect(await consumato(f.id)).toBeNull()
  })

  it('stesso caso con consumo OBBLIGATORIO (AUTOMATICA/IBRIDA): scorta vuota = SCORTA_RENTRI_VUOTA, FIR in bozza', async () => {
    const f = await bozza()
    const errore = await emetti(f, { numeroVidimato: { numIscrSito: SEDE } }).catch(e => e)
    expect(eScortaRentriVuota(errore)).toBe(true)
    expect((await owner.fIR.findUnique({ where: { id: f.id } }))?.status).toBe('DRAFT')
  })

  it('due emissioni MANUALE simultanee: numeri diversi, nessuno perso', async () => {
    await seed(2)
    const [x, y] = [await bozza(), await bozza()]
    const esiti = await Promise.allSettled([emetti(x, manuale), emetti(y, manuale)])
    expect(esiti.filter(e => e.status === 'rejected')).toHaveLength(0)

    const [nx, ny] = [await consumato(x.id), await consumato(y.id)]
    expect(nx).not.toBeNull()
    expect(ny).not.toBeNull()
    expect(nx?.numeroFir).not.toBe(ny?.numeroFir)
    expect(await owner.rentriNumeroVidimato.count({ where: { tenantId, stato: 'USATO' } })).toBe(2)
  })

  it('due emissioni simultanee con UN solo numero: una lo prende, l altra esce senza numero e senza errore', async () => {
    await seed(1)
    const [x, y] = [await bozza(), await bozza()]
    const esiti = await Promise.allSettled([emetti(x, manuale), emetti(y, manuale)])
    expect(esiti.filter(e => e.status === 'rejected')).toHaveLength(0)
    expect(await owner.rentriNumeroVidimato.count({ where: { tenantId, stato: 'USATO' } })).toBe(1)
  })

  it('FIR annullato dopo l emissione: il numero resta USATO e non si riusa', async () => {
    await seed(1)
    const f = await bozza()
    await emetti(f, manuale)
    await nel(async () => {
      const corrente = (await repo.findById(f.id))!
      corrente.annulla('Errore di compilazione')
      await repo.save(corrente)
    })
    expect((await owner.fIR.findUnique({ where: { id: f.id } }))?.status).toBe('CANCELLED')
    expect((await consumato(f.id))?.stato).toBe('USATO')
    expect(
      await owner.rentriNumeroVidimato.count({ where: { tenantId, stato: 'DISPONIBILE' } })
    ).toBe(0)
  })

  describe('PDF', () => {
    function controllerPdf() {
      const logger: any = {
        setContext: jest.fn(),
        info: jest.fn(),
        warn: jest.fn(),
        error: jest.fn(),
      }
      const pdf = new PDFService(logger)
      const serie = jest.spyOn(pdf, 'generateFIRSeriePDF')
      const singolo = jest.spyOn(pdf, 'generateFIRPDF')
      const modelli: any = { listPredefiniti: async () => [], getById: jest.fn() }
      const controller = new PdfController(pdf, app as never, {} as never, {} as never, modelli)
      return { controller, serie, singolo }
    }
    const risposta = () => {
      const r: any = { body: undefined as unknown }
      r.set = jest.fn()
      r.send = (b: unknown) => (r.body = b)
      return r
    }
    const req = () => ({ tenantId, user: { tenantId } }) as never

    it('singolo: con numero consumato il PDF porta numero e QR dell ente (oracolo: contenutoQrVidimazione)', async () => {
      await seed(1)
      const f = await bozza()
      await emetti(f, manuale)
      const { controller, singolo } = controllerPdf()
      const res = risposta()

      await nel(() => controller.downloadFIR(f.id, req(), res))

      expect((res.body as Buffer).subarray(0, 4).toString()).toBe('%PDF')
      const [firArg, qrArg] = singolo.mock.calls[0]
      expect((firArg as { rentriNumeroFir: string }).rentriNumeroFir).toBe('BCDFG 000001 K')
      const png = PNG.sync.read(
        Buffer.from((qrArg as string).replace(/^data:image\/png;base64,/, ''), 'base64')
      )
      const decoded = jsQR(new Uint8ClampedArray(png.data), png.width, png.height)
      expect(decoded?.data).toBe(contenutoQrVidimazione(QR))
    })

    it('serie mista: QR e numero solo sul FIR che ha consumato un numero; l altro esce come oggi', async () => {
      await seed(1)
      const [conNumero, senzaNumero] = [await bozza(), await bozza()]
      await emetti(conNumero, manuale)
      await emetti(senzaNumero, manuale) // scorta finita: nessun consumo
      const { controller, serie } = controllerPdf()
      const res = risposta()

      await nel(() =>
        controller.downloadFIRSerie({ firIds: [conNumero.id, senzaNumero.id] } as never, req(), res)
      )

      expect((res.body as Buffer).subarray(0, 4).toString()).toBe('%PDF')
      const [a, b] = serie.mock.calls[0][0] as Array<{
        fir: { rentriNumeroFir: string | null }
        qrCodeDataUrl?: string
      }>
      expect(a.fir.rentriNumeroFir).toBe('BCDFG 000001 K')
      expect(a.qrCodeDataUrl).toMatch(/^data:image\/png;base64,/)
      expect(b.fir.rentriNumeroFir).toBeNull()
      expect(b.qrCodeDataUrl).toBeUndefined()
    })
  })
})
