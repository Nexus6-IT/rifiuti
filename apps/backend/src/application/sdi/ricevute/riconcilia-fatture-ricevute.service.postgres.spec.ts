/**
 * Riconciliazione delle fatture passive (4.5p) contro un Postgres reale, COME `wasteflow_app`:
 * elenco del fake -> inbox `eventi_sdi_ricevuti` -> elaborazione -> archivio.
 */
import { PrismaClient } from '@prisma/client'
import { urlComeRuolo } from '../../../infrastructure/database/client-come-ruolo'
import { eDatabaseDiTestLocale } from '../../../test-support/database-di-test'

const urlProprietario =
  process.env.DATABASE_URL ??
  'postgresql://wasteflow:wasteflow_ci@127.0.0.1:55438/wasteflow_ci?schema=public'
process.env.DATABASE_URL =
  urlComeRuolo(
    'wasteflow_app',
    process.env.DB_APP_PASSWORD ?? 'wasteflow_app_dev',
    urlProprietario
  ) + '&connection_limit=10'
process.env.DATABASE_URL_SISTEMA = urlComeRuolo(
  'wasteflow_sistema',
  process.env.DB_SISTEMA_PASSWORD ?? 'wasteflow_sistema_dev',
  urlProprietario
)

jest.mock('@sentry/node', () => ({ captureMessage: jest.fn(), captureException: jest.fn() }))

import { createHash, randomUUID } from 'node:crypto'
import { ConfigService } from '@nestjs/config'
import * as Sentry from '@sentry/node'
import {
  PrismaService,
  creaPrismaServiceApplicativo,
} from '../../../infrastructure/persistence/prisma.service'
import { PrismaSistemaService } from '../../../infrastructure/persistence/prisma-sistema.service'
import {
  idFatturaRicevutaFake,
  type DatiFatturaRicevutaFake,
} from '../../../infrastructure/sdi/fake/fattura-ricevuta-fake'
import {
  INTESTAZIONE_FIRMA_FAKE,
  ProviderSdiFake,
  firmaWebhookFake,
} from '../../../infrastructure/sdi/fake/provider-sdi-fake'
import { partitaIvaUnica } from '../../../test-support/anagrafiche-di-test'
import { cancellaAziendeDiProva } from '../../../test-support/cancella-azienda-di-prova'
import type { ModuliAttiviService } from '../../admin/moduli-attivi.service'
import { RegistroProviderSdi } from '../../fatturazione/sdi/registro-provider-sdi'
import { ConfigurazioneSdiService } from '../configurazione-sdi.service'
import { ElaboraEventiSdiService } from '../elabora-eventi-sdi.service'
import { RegistraNotificheSdiService } from '../registra-notifiche-sdi.service'
import { RisoluzioneTenantSdiService } from '../risoluzione-tenant-sdi.service'
import { WebhookSdiService } from '../webhook-sdi.service'
import { ArchiviaFattureRicevuteService } from './archivia-fatture-ricevute.service'
import { RiceviFatturaSdiService } from './ricevi-fattura-sdi.service'
import {
  FINESTRA_RICONCILIAZIONE_RICEVUTE_MS,
  LIMITE_RICEVUTE_PER_GIRO,
  RiconciliaFattureRicevuteService,
} from './riconcilia-fatture-ricevute.service'

const SEGRETO = 'segreto-webhook-di-prova'
const CEDENTE = '01234567890'
const GIORNI = 86_400_000
const captureMessage = Sentry.captureMessage as unknown as jest.Mock

describe('Riconciliazione delle fatture ricevute (Postgres reale, ruolo wasteflow_app)', () => {
  const owner = new PrismaClient({ datasourceUrl: urlProprietario })
  const tenantCreati: string[] = []
  const T0 = new Date()
  const prima = (ms: number) => new Date(T0.getTime() - ms)
  const dopo = (ms: number) => new Date(T0.getTime() + ms)
  let app: PrismaService
  let sistema: PrismaSistemaService
  let provider: ProviderSdiFake
  let configurazione: ConfigurazioneSdiService
  let webhook: WebhookSdiService
  let eventi: ElaboraEventiSdiService
  let riconcilia: RiconciliaFattureRicevuteService

  beforeAll(() => {
    expect(eDatabaseDiTestLocale(urlProprietario)).toBe(true)
    app = creaPrismaServiceApplicativo()
    sistema = new PrismaSistemaService()
  })
  beforeEach(() => {
    captureMessage.mockClear()
    // Un fake per test: le ricevute registrate sono comuni a tutte le aziende.
    provider = new ProviderSdiFake()
    const registro = new RegistroProviderSdi([provider])
    configurazione = new ConfigurazioneSdiService(
      app,
      { get: () => 'chiave-di-cifratura-di-prova' } as unknown as ConfigService,
      registro
    )
    webhook = new WebhookSdiService(
      new RisoluzioneTenantSdiService(sistema),
      { moduliAttivi: async () => ['sdi'] } as unknown as ModuliAttiviService,
      configurazione,
      registro,
      app
    )
    webhook.orologio = () => T0
    eventi = new ElaboraEventiSdiService(
      app,
      new RegistraNotificheSdiService(app),
      new RiceviFatturaSdiService(configurazione, registro, new ArchiviaFattureRicevuteService(app))
    )
    riconcilia = new RiconciliaFattureRicevuteService(app, configurazione, registro)
  })
  afterEach(() => jest.restoreAllMocks())
  afterAll(async () => {
    await cancellaAziendeDiProva(owner, tenantCreati)
    await owner.$disconnect()
    await app?.$disconnect()
    await sistema?.$disconnect()
  }, 120_000)

  async function azienda({ registrato = true } = {}) {
    const partitaIva = partitaIvaUnica()
    const t = await owner.tenant.create({
      data: { partitaIva, ragioneSociale: 'Passive SRL', country: 'IT' },
    })
    tenantCreati.push(t.id)
    const sigla = randomUUID().slice(0, 8)
    const utente = await owner.user.create({
      data: {
        tenantId: t.id,
        keycloakId: `kc-rcr-${sigla}`,
        fiscalCode: `RCR${sigla}`,
        firstName: 'Prova',
        lastName: 'Riconciliazione',
        email: `rcr-${sigla}@example.test`,
        role: 'ADMIN',
      },
    })
    const c = await configurazione.imposta(t.id, utente.id, {
      provider: 'fake',
      ambiente: 'SANDBOX',
      segretoWebhook: SEGRETO,
      versione: 0,
    })
    if (registrato) {
      await owner.configurazioneSdi.update({
        where: { tenantId: t.id },
        data: { onboarding: { CODICE_DESTINATARIO_REGISTRATO: { il: T0.toISOString() } } },
      })
    }
    return { id: t.id, partitaIva, token: c.webhookToken! }
  }

  const idFattura = (cessionario: string, over: Partial<DatiFatturaRicevutaFake> = {}) =>
    idFatturaRicevutaFake({
      cessionario,
      cedente: CEDENTE,
      tipo: 'TD01',
      numero: '42',
      data: '2026-03-15',
      ...over,
    })

  const registra = (idProvider: string, ricevutaIl: Date = prima(GIORNI)) =>
    provider.registraRicevuta({ idProvider, nomeFile: 'IT01234567890_00001.xml', ricevutaIl })

  const righeEventi = (tenantId: string) =>
    owner.eventoSdiRicevuto.findMany({ where: { tenantId } })

  it('accoda le fatture della finestra e non quelle più vecchie', async () => {
    const a = await azienda()
    const ieri = idFattura(a.partitaIva)
    registra(ieri)
    registra(idFattura(a.partitaIva, { numero: '1' }), prima(10 * GIORNI))
    const spia = jest.spyOn(provider, 'fattureRicevute')

    const esito = await riconcilia.giroAzienda(a.id, T0)

    expect(esito).toEqual({ elencate: 1, accodate: 1, errori: 0 })
    expect(spia.mock.calls[0][1]).toEqual({
      dal: prima(FINESTRA_RICONCILIAZIONE_RICEVUTE_MS),
      al: T0,
    })
    expect(await righeEventi(a.id)).toEqual([
      expect.objectContaining({
        provider: 'fake',
        idEventoProvider: `ric:${ieri}`,
        corpo: {
          tipoEvento: 'FATTURA_RICEVUTA',
          idFatturaProvider: ieri,
          nomeFile: 'IT01234567890_00001.xml',
        },
      }),
    ])
  })

  it('due giri non duplicano gli eventi', async () => {
    const a = await azienda()
    registra(idFattura(a.partitaIva))
    await riconcilia.giroAzienda(a.id, T0)

    expect(await riconcilia.giroAzienda(a.id, dopo(1000))).toEqual({
      elencate: 1,
      accodate: 0,
      errori: 0,
    })
    expect(await righeEventi(a.id)).toHaveLength(1)
  })

  it('senza il passo di onboarding non interroga il provider', async () => {
    const a = await azienda({ registrato: false })
    registra(idFattura(a.partitaIva))
    const spia = jest.spyOn(provider, 'fattureRicevute')

    expect(await riconcilia.giroAzienda(a.id, T0)).toEqual({
      elencate: 0,
      accodate: 0,
      errori: 0,
    })
    expect(spia).not.toHaveBeenCalled()
    expect(await righeEventi(a.id)).toHaveLength(0)
  })

  it('senza configurazione o con il provider non disponibile salta l’azienda', async () => {
    const a = await azienda()
    const spia = jest.spyOn(provider, 'fattureRicevute')
    const vuoto = { elencate: 0, accodate: 0, errori: 0 }

    expect(await riconcilia.giroAzienda(randomUUID(), T0)).toEqual(vuoto)
    await owner.$executeRawUnsafe(
      `UPDATE configurazioni_sdi SET provider = 'openapi' WHERE tenant_id = $1::uuid`,
      a.id
    )
    expect(await riconcilia.giroAzienda(a.id, T0)).toEqual(vuoto)
    expect(spia).not.toHaveBeenCalled()
  })

  it('il limite vale per le nuove: i giri successivi avanzano', async () => {
    const a = await azienda()
    for (let i = 0; i < LIMITE_RICEVUTE_PER_GIRO + 5; i++) {
      registra(idFattura(a.partitaIva, { numero: String(i) }))
    }
    const elencate = LIMITE_RICEVUTE_PER_GIRO + 5

    expect(await riconcilia.giroAzienda(a.id, T0)).toEqual({
      elencate,
      accodate: LIMITE_RICEVUTE_PER_GIRO,
      errori: 0,
    })
    expect(await riconcilia.giroAzienda(a.id, dopo(1000))).toEqual({
      elencate,
      accodate: 5,
      errori: 0,
    })
    expect(await righeEventi(a.id)).toHaveLength(elencate)
  }, 120_000)

  it('id lungo con SHA-256; id non salvabile segnalato senza fermare gli altri', async () => {
    const a = await azienda()
    const lungo = `p-${'0'.repeat(150)}`
    registra('rotto\u0000id')
    registra(lungo)

    expect(await riconcilia.giroAzienda(a.id, T0)).toEqual({
      elencate: 2,
      accodate: 1,
      errori: 1,
    })
    const [evento] = await righeEventi(a.id)
    expect(evento.idEventoProvider).toBe(
      `sha:${createHash('sha256').update(`ric:${lungo}`, 'utf8').digest('hex')}`
    )
    expect(captureMessage.mock.calls[0][1]).toEqual({
      level: 'warning',
      tags: { tenantId: a.id, motivo: 'ID_PROVIDER_NON_VALIDO' },
    })
    expect(await riconcilia.giroAzienda(a.id, dopo(1000))).toMatchObject({ accodate: 0 })
  })

  it("l'errore dell'elenco non riporta il messaggio del provider", async () => {
    const a = await azienda()
    jest
      .spyOn(provider, 'fattureRicevute')
      .mockRejectedValue(new Error('fattura SEGRETO-99 di IT01234567890'))

    await expect(riconcilia.giroAzienda(a.id, T0)).rejects.toThrow(
      /^fatture ricevute: elenco non riuscito \(Error\)$/
    )
  })

  it('evento accodato e poi elaborato produce la fattura', async () => {
    const a = await azienda()
    registra(idFattura(a.partitaIva))

    await riconcilia.giroAzienda(a.id, T0)
    await eventi.giroAzienda(a.id, dopo(1000))

    expect(await owner.fatturaRicevuta.findMany({ where: { tenantId: a.id } })).toEqual([
      expect.objectContaining({ daProvider: true }),
    ])
  })

  it('webhook e riconciliazione della stessa fattura: una riga', async () => {
    const a = await azienda()
    const id = idFattura(a.partitaIva)
    registra(id)
    const corpo = Buffer.from(
      JSON.stringify({
        id: 'evt-1',
        fatturaRicevuta: { idProvider: id, nomeFile: 'IT01234567890_00001.xml' },
      })
    )
    const t = Math.floor(T0.getTime() / 1000)
    await webhook.ricevi(
      'fake',
      a.token,
      { [INTESTAZIONE_FIRMA_FAKE]: firmaWebhookFake(corpo, SEGRETO, t) },
      corpo
    )

    expect(await riconcilia.giroAzienda(a.id, T0)).toMatchObject({ accodate: 1 })
    await eventi.giroAzienda(a.id, dopo(1000))

    expect((await righeEventi(a.id)).map(r => r.esitoElaborazione).sort()).toEqual([
      'ARCHIVIATA',
      'GIA_PRESENTE',
    ])
    expect(await owner.fatturaRicevuta.count({ where: { tenantId: a.id } })).toBe(1)
  })
})
