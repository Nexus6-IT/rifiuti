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
import { Logger } from '@nestjs/common'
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
import { SdiFattureRicevuteJob } from '../../../infrastructure/jobs/sdi-fatture-ricevute.job'
import type { ModuliAttiviService } from '../../admin/moduli-attivi.service'
import { nelContestoTenant } from '../../pese/nel-contesto-tenant'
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
const ORE = 3_600_000
const captureMessage = Sentry.captureMessage as unknown as jest.Mock
const captureException = Sentry.captureException as unknown as jest.Mock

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
    captureException.mockClear()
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

  /** Con credenziali proprie; `piattaforma` = account di piattaforma, col suo id di configurazione. */
  async function azienda({
    registrato = true,
    passoIl = T0,
    piattaforma,
  }: { registrato?: boolean; passoIl?: Date; piattaforma?: string | null } = {}) {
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
      ...(piattaforma === undefined
        ? { credenziali: { apiKey: 'prova' } }
        : { credenziali: null, idConfigurazioneProvider: piattaforma }),
      versione: 0,
    })
    if (registrato) {
      await owner.configurazioneSdi.update({
        where: { tenantId: t.id },
        data: { onboarding: { CODICE_DESTINATARIO_REGISTRATO: { il: passoIl.toISOString() } } },
      })
    }
    return { id: t.id, utenteId: utente.id, partitaIva, token: c.webhookToken! }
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
  const elabora = (tenantId: string, ora: Date) => eventi.giroFatturePassive(tenantId, ora)
  /** Errori fino allo scarto: almeno 5 tentativi, l'ultimo oltre 24 ore dal primo. */
  const elaboraFinoAlloScarto = async (tenantId: string) => {
    for (let i = 1; i <= 4; i++) await elabora(tenantId, dopo(i * 1000))
    await elabora(tenantId, dopo(25 * ORE))
  }
  const finoAl = async (tenantId: string) =>
    (await owner.configurazioneSdi.findUniqueOrThrow({ where: { tenantId } }))
      .ricevuteRiconciliateFinoAl
  const impostaFinoAl = (tenantId: string, quando: Date) =>
    owner.configurazioneSdi.update({
      where: { tenantId },
      data: { ricevuteRiconciliateFinoAl: quando },
    })
  const consegna = async (token: string, idProvider: string) => {
    const corpo = Buffer.from(
      JSON.stringify({
        id: randomUUID(),
        fatturaRicevuta: { idProvider, nomeFile: 'IT01234567890_00001.xml' },
      })
    )
    const t = Math.floor(T0.getTime() / 1000)
    await webhook.ricevi(
      'fake',
      token,
      { [INTESTAZIONE_FIRMA_FAKE]: firmaWebhookFake(corpo, SEGRETO, t) },
      corpo
    )
  }
  const esiti = async (tenantId: string) =>
    (await righeEventi(tenantId)).map(r => r.esitoElaborazione).sort()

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
        idEventoProvider: `ric:SANDBOX:${ieri}`,
        corpo: {
          tipoEvento: 'FATTURA_RICEVUTA',
          idFatturaProvider: ieri,
          nomeFile: 'IT01234567890_00001.xml',
          ambiente: 'SANDBOX',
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
    const avviso = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)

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
    expect(avviso.mock.calls).toEqual([[expect.stringContaining('5 oltre il limite')]])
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
    const evento = (await righeEventi(a.id)).find(r => r.elaboratoIl === null)
    expect(evento?.idEventoProvider).toBe(
      `sha:${createHash('sha256').update(`ric:SANDBOX:${lungo}`, 'utf8').digest('hex')}`
    )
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
    await elabora(a.id, dopo(1000))

    expect(await owner.fatturaRicevuta.findMany({ where: { tenantId: a.id } })).toEqual([
      expect.objectContaining({ daProvider: true }),
    ])
  })

  it('webhook e riconciliazione della stessa fattura: una riga', async () => {
    const a = await azienda()
    const id = idFattura(a.partitaIva)
    registra(id)
    await consegna(a.token, id)

    expect(await riconcilia.giroAzienda(a.id, T0)).toMatchObject({ accodate: 1 })
    await elabora(a.id, dopo(1000))

    expect(await esiti(a.id)).toEqual(['ARCHIVIATA', 'GIA_PRESENTE'])
    expect(await owner.fatturaRicevuta.count({ where: { tenantId: a.id } })).toBe(1)
  })

  it('webhook che arriva dopo la riconciliazione: una riga', async () => {
    const a = await azienda()
    const id = idFattura(a.partitaIva)
    registra(id)
    await riconcilia.giroAzienda(a.id, T0)
    await elabora(a.id, dopo(1000))
    await consegna(a.token, id)

    await elabora(a.id, dopo(2000))

    expect(await esiti(a.id)).toEqual(['ARCHIVIATA', 'GIA_PRESENTE'])
    expect(await owner.fatturaRicevuta.count({ where: { tenantId: a.id } })).toBe(1)
  })

  it('una fattura già chiusa bene dal webhook non si accoda', async () => {
    const a = await azienda()
    const id = idFattura(a.partitaIva)
    registra(id)
    await consegna(a.token, id)
    await elabora(a.id, dopo(1000))

    expect(await riconcilia.giroAzienda(a.id, dopo(2000))).toEqual({
      elencate: 1,
      accodate: 0,
      errori: 0,
    })
    expect(await righeEventi(a.id)).toHaveLength(1)
  })

  it.each(['SCARTATA:FILE_NON_VALIDO', 'SCARTATA:CESSIONARIO_DIVERSO'])(
    'una fattura scartata dal webhook con %s non si riaccoda',
    async chiusura => {
      const a = await azienda()
      const id = idFattura(a.partitaIva)
      registra(id)
      await consegna(a.token, id)
      await owner.eventoSdiRicevuto.updateMany({
        where: { tenantId: a.id },
        data: { elaboratoIl: T0, esitoElaborazione: chiusura },
      })

      expect(await riconcilia.giroAzienda(a.id, dopo(1000))).toEqual({
        elencate: 1,
        accodate: 0,
        errori: 0,
      })
      expect(await righeEventi(a.id)).toHaveLength(1)
    }
  )

  it.each(['SCARTATA:FILE_NON_VALIDO', 'SCARTATA:CESSIONARIO_DIVERSO'])(
    'non riapre il proprio evento se il webhook ha chiuso la fattura con %s',
    async chiusura => {
      const a = await chiusaDopoUnFermo()
      await consegna(a.token, a.idFatturaProvider)
      await owner.eventoSdiRicevuto.updateMany({
        where: { tenantId: a.id, elaboratoIl: null },
        data: { elaboratoIl: T0, esitoElaborazione: chiusura },
      })

      expect(await riconcilia.giroAzienda(a.id, dopo(4 * GIORNI))).toMatchObject({ accodate: 0 })
    }
  )

  it.each([
    ['le credenziali', { credenziali: { apiKey: 'altro-account' } }],
    ['l’id di configurazione del provider', { idConfigurazioneProvider: 'altro-account' }],
  ])('cambiando %s la data si azzera, anche con un giro in corso', async (_caso, cambio) => {
    const a = await azienda()
    const salva = (versione: number) =>
      nelContestoTenant(a.id, () =>
        configurazione.imposta(a.id, a.utenteId, {
          provider: 'fake',
          ambiente: 'SANDBOX',
          versione,
          ...cambio,
        })
      )
    await impostaFinoAl(a.id, prima(GIORNI))
    jest.spyOn(provider, 'fattureRicevute').mockImplementationOnce(async () => {
      await salva(1)
      return []
    })

    await riconcilia.giroAzienda(a.id, T0)

    expect(await finoAl(a.id)).toBeNull()
    // Il giro dopo, con la configurazione nuova, avanza di nuovo.
    await riconcilia.giroAzienda(a.id, dopo(1000))
    expect(await finoAl(a.id)).toEqual(dopo(1000))
  })

  it('id del provider vuoto o non salvabile: uno scarto chiuso, segnalato una volta sola', async () => {
    const a = await azienda()
    registra('  ')
    registra('rotto\u0000id')

    expect(await riconcilia.giroAzienda(a.id, T0)).toEqual({
      elencate: 2,
      accodate: 0,
      errori: 2,
    })
    expect(await riconcilia.giroAzienda(a.id, dopo(1000))).toEqual({
      elencate: 2,
      accodate: 0,
      errori: 0,
    })
    await elabora(a.id, dopo(2000))

    expect(captureMessage.mock.calls).toEqual([
      [
        'Fattura ricevuta dal provider scartata',
        { level: 'warning', tags: { tenantId: a.id, motivo: 'ID_PROVIDER_NON_VALIDO' } },
      ],
    ])
    expect(await esiti(a.id)).toEqual([
      'SCARTATA:ID_PROVIDER_NON_VALIDO',
      'SCARTATA:ID_PROVIDER_NON_VALIDO',
    ])
    expect((await righeEventi(a.id))[0].elaboratoIl).not.toBeNull()
    expect(await finoAl(a.id)).toEqual(dopo(1000))
  })

  it('un elenco che non risponde non ferma le altre aziende', async () => {
    const a = await azienda()
    const b = await azienda()
    registra(idFattura(b.partitaIva))
    jest.spyOn(provider, 'fattureRicevute').mockReturnValueOnce(new Promise(() => undefined))
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined)
    riconcilia.timeoutElencoMs = 50
    const job = new SdiFattureRicevuteJob(
      { tenant: { findMany: async () => [{ id: a.id }, { id: b.id }] } } as never,
      { tenantConModulo: async () => new Set([a.id, b.id]) } as never,
      riconcilia
    )
    job.orologio = () => T0

    expect(await job.eseguiRicezione()).toEqual({
      aziende: 2,
      aziendeInErrore: 1,
      elencate: 1,
      accodate: 1,
    })
    expect(captureException.mock.calls[0][0].message).toBe(
      'fatture ricevute: elenco non riuscito (TempoScaduto)'
    )
    expect(await finoAl(a.id)).toBeNull()
  })

  it('dopo un fermo di 10 giorni recupera tutte le 500 fatture in più giri', async () => {
    const a = await azienda()
    await impostaFinoAl(a.id, prima(10 * GIORNI))
    for (let i = 0; i < 500; i++) {
      registra(idFattura(a.partitaIva, { numero: String(i) }), prima(GIORNI + i * 20 * 60_000))
    }
    registra(idFattura(a.partitaIva, { numero: 'bordo' }), prima(10 * GIORNI + 12 * ORE))
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)

    for (const [giro, accodate] of [200, 200, 101].entries()) {
      expect(await finoAl(a.id)).toEqual(prima(10 * GIORNI))
      expect(await riconcilia.giroAzienda(a.id, dopo(giro * 6 * ORE))).toEqual({
        elencate: 501,
        accodate,
        errori: 0,
      })
    }

    expect(await finoAl(a.id)).toEqual(dopo(12 * ORE))
    expect(await righeEventi(a.id)).toHaveLength(501)
  }, 120_000)

  it('un elenco non riuscito non fa avanzare la data', async () => {
    const a = await azienda()
    await impostaFinoAl(a.id, prima(5 * GIORNI))
    jest.spyOn(provider, 'fattureRicevute').mockRejectedValue(new Error('giù'))

    await expect(riconcilia.giroAzienda(a.id, T0)).rejects.toThrow('elenco non riuscito')

    expect(await finoAl(a.id)).toEqual(prima(5 * GIORNI))
  })

  it('il primo giro parte dalla data del passo di onboarding', async () => {
    const a = await azienda({ passoIl: prima(20 * GIORNI) })
    registra(idFattura(a.partitaIva), prima(15 * GIORNI))
    const spia = jest.spyOn(provider, 'fattureRicevute')

    expect(await riconcilia.giroAzienda(a.id, T0)).toMatchObject({ accodate: 1 })

    expect(spia.mock.calls[0][1]).toEqual({ dal: prima(20 * GIORNI), al: T0 })
    expect(await finoAl(a.id)).toEqual(T0)
  })

  it.each([
    ['ultimo giro di 100 giorni fa: al massimo 60', 100 * GIORNI, 60 * GIORNI, 1],
    ['ultimo giro di 10 giorni fa: un giorno prima', 10 * GIORNI, 11 * GIORNI, 0],
    ['ultimo giro di un’ora fa: tre giorni', ORE, FINESTRA_RICONCILIAZIONE_RICEVUTE_MS, 0],
  ])('%s', async (_nome, ultimo, indietro, avvisi) => {
    const avviso = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)
    const a = await azienda()
    await impostaFinoAl(a.id, prima(ultimo))
    const spia = jest.spyOn(provider, 'fattureRicevute')

    await riconcilia.giroAzienda(a.id, T0)

    expect(spia.mock.calls[0][1]).toEqual({ dal: prima(indietro), al: T0 })
    expect(avviso).toHaveBeenCalledTimes(avvisi)
  })

  it('accodamenti falliti: una segnalazione per giro e la data non avanza', async () => {
    const a = await azienda()
    jest.spyOn(provider, 'fattureRicevute').mockResolvedValue([
      { idProvider: 'x1', nomeFile: undefined as unknown as string },
      { idProvider: 'x2', nomeFile: undefined as unknown as string },
    ])
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)

    expect(await riconcilia.giroAzienda(a.id, T0)).toEqual({
      elencate: 2,
      accodate: 0,
      errori: 2,
    })

    expect(captureException).toHaveBeenCalledTimes(1)
    expect(captureException.mock.calls[0][0].message).toBe(
      'fatture ricevute: accodamento non riuscito (TypeError)'
    )
    expect(await finoAl(a.id)).toBeNull()
  })

  it('scarico fallito e evento chiuso: a provider ripristinato la fattura si archivia', async () => {
    const a = await azienda()
    registra(idFattura(a.partitaIva))
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined)
    const scarico = jest
      .spyOn(provider, 'scaricaFatturaRicevuta')
      .mockRejectedValue(new Error('giù'))
    await riconcilia.giroAzienda(a.id, T0)
    await elaboraFinoAlloScarto(a.id)
    expect(await esiti(a.id)).toEqual(['SCARTATA:PROVIDER_NON_DISPONIBILE'])
    scarico.mockRestore()

    expect(await riconcilia.giroAzienda(a.id, dopo(26 * ORE))).toMatchObject({ accodate: 1 })
    await elabora(a.id, dopo(27 * ORE))

    expect(await esiti(a.id)).toEqual(['ARCHIVIATA'])
    expect(await owner.fatturaRicevuta.count({ where: { tenantId: a.id } })).toBe(1)
  })

  it.each([
    ['SCARTATA:ERRORE_ARCHIVIAZIONE', 1],
    ['ERRORE', 1],
    ['SCARTATA:CESSIONARIO_DIVERSO', 0],
    ['SCARTATA:FILE_NON_VALIDO', 0],
  ])('evento chiuso con %s: riaperture %d', async (chiusura, riaperture) => {
    const a = await azienda()
    registra(idFattura(a.partitaIva))
    await riconcilia.giroAzienda(a.id, T0)
    await owner.eventoSdiRicevuto.updateMany({
      where: { tenantId: a.id },
      data: { elaboratoIl: T0, esitoElaborazione: chiusura },
    })

    expect(await riconcilia.giroAzienda(a.id, dopo(1000))).toMatchObject({ accodate: riaperture })

    const [evento] = await righeEventi(a.id)
    expect(evento.esitoElaborazione).toBe(riaperture ? null : chiusura)
    expect(evento.elaboratoIl).toEqual(riaperture ? null : T0)
  })

  it('una fattura che il provider non aveva si riapre solo se la elenca ancora', async () => {
    const a = await azienda()
    registra(idFattura(a.partitaIva))
    await riconcilia.giroAzienda(a.id, T0)
    await owner.eventoSdiRicevuto.updateMany({
      where: { tenantId: a.id },
      data: { elaboratoIl: T0, esitoElaborazione: 'SCARTATA:FATTURA_NON_DISPONIBILE' },
    })
    const elenco = jest.spyOn(provider, 'fattureRicevute').mockResolvedValue([])

    expect(await riconcilia.giroAzienda(a.id, dopo(1000))).toMatchObject({ accodate: 0 })
    elenco.mockRestore()
    expect(await riconcilia.giroAzienda(a.id, dopo(2000))).toMatchObject({ accodate: 1 })
    expect(await esiti(a.id)).toEqual([null])
  })

  it('un evento riaperto ricomincia a contare i tentativi', async () => {
    const a = await chiusaDopoUnFermo()
    jest.spyOn(provider, 'scaricaFatturaRicevuta').mockRejectedValue(new Error('giù'))
    await riconcilia.giroAzienda(a.id, dopo(26 * ORE))

    await elabora(a.id, dopo(27 * ORE))
    await elabora(a.id, dopo(52 * ORE))

    expect((await righeEventi(a.id))[0].elaboratoIl).toBeNull()
  })

  it('le riaperture contano nel limite del giro', async () => {
    const a = await azienda()
    for (let i = 0; i < LIMITE_RICEVUTE_PER_GIRO + 1; i++) {
      registra(idFattura(a.partitaIva, { numero: String(i) }))
    }
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)
    await riconcilia.giroAzienda(a.id, T0)
    await riconcilia.giroAzienda(a.id, T0)
    await owner.eventoSdiRicevuto.updateMany({
      where: { tenantId: a.id },
      data: { elaboratoIl: T0, esitoElaborazione: 'ERRORE' },
    })

    expect(await riconcilia.giroAzienda(a.id, dopo(1000))).toMatchObject({
      accodate: LIMITE_RICEVUTE_PER_GIRO,
    })
    expect(await riconcilia.giroAzienda(a.id, dopo(2000))).toMatchObject({ accodate: 1 })
  }, 120_000)

  it('un cambio di ambiente durante il giro non fa riscrivere la data azzerata', async () => {
    const a = await azienda()
    await impostaFinoAl(a.id, prima(GIORNI))
    jest.spyOn(provider, 'fattureRicevute').mockImplementation(async () => {
      await nelContestoTenant(a.id, () =>
        configurazione.imposta(a.id, a.utenteId, {
          provider: 'fake',
          ambiente: 'PRODUZIONE',
          versione: 1,
        })
      )
      return []
    })

    await riconcilia.giroAzienda(a.id, T0)

    expect(await finoAl(a.id)).toBeNull()
  })

  /** Fattura accodata dopo un fermo lungo, mai scaricata, con l'evento chiuso dopo 24 ore. */
  async function chiusaDopoUnFermo() {
    const a = await azienda()
    await impostaFinoAl(a.id, prima(10 * GIORNI))
    const id = idFattura(a.partitaIva)
    registra(id, prima(9 * GIORNI))
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined)
    const scarico = jest
      .spyOn(provider, 'scaricaFatturaRicevuta')
      .mockRejectedValue(new Error('giù'))
    await riconcilia.giroAzienda(a.id, T0)
    await elaboraFinoAlloScarto(a.id)
    expect(await esiti(a.id)).toEqual(['SCARTATA:PROVIDER_NON_DISPONIBILE'])
    scarico.mockRestore()
    return { ...a, idFatturaProvider: id }
  }

  it('si riapre anche una fattura che il provider non elenca più', async () => {
    const a = await chiusaDopoUnFermo()

    expect(await riconcilia.giroAzienda(a.id, dopo(4 * GIORNI))).toEqual({
      elencate: 0,
      accodate: 1,
      errori: 0,
    })
    await elabora(a.id, dopo(4 * GIORNI + 1000))

    expect(await esiti(a.id)).toEqual(['ARCHIVIATA'])
    expect(await owner.fatturaRicevuta.count({ where: { tenantId: a.id } })).toBe(1)
  })

  it('con l’elenco in errore non riapre nulla', async () => {
    const a = await chiusaDopoUnFermo()
    jest.spyOn(provider, 'fattureRicevute').mockRejectedValue(new Error('giù'))

    await expect(riconcilia.giroAzienda(a.id, dopo(4 * GIORNI))).rejects.toThrow()

    expect(await esiti(a.id)).toEqual(['SCARTATA:PROVIDER_NON_DISPONIBILE'])
  })

  it('non riapre un arrivo segnato come risolto', async () => {
    const a = await chiusaDopoUnFermo()
    await owner.eventoSdiRicevuto.updateMany({
      where: { tenantId: a.id },
      data: { risoltoIl: T0, risoltoDa: a.utenteId, risoltoMotivo: 'Caricata a mano' },
    })

    expect(await riconcilia.giroAzienda(a.id, dopo(4 * GIORNI))).toMatchObject({ accodate: 0 })
    expect(await esiti(a.id)).toEqual(['SCARTATA:PROVIDER_NON_DISPONIBILE'])
  })

  it('oltre 60 giorni non riapre', async () => {
    const a = await chiusaDopoUnFermo()
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)

    expect(await riconcilia.giroAzienda(a.id, dopo(61 * GIORNI))).toMatchObject({ accodate: 0 })
  })

  it('non riapre una fattura poi archiviata da un evento del webhook', async () => {
    const a = await chiusaDopoUnFermo()
    await consegna(a.token, a.idFatturaProvider)
    await elabora(a.id, dopo(26 * ORE))

    expect(await riconcilia.giroAzienda(a.id, dopo(4 * GIORNI))).toMatchObject({ accodate: 0 })
  })

  it('non riapre gli eventi arrivati prima del cambio di ambiente', async () => {
    const a = await chiusaDopoUnFermo()
    await nelContestoTenant(a.id, () =>
      configurazione.imposta(a.id, a.utenteId, {
        provider: 'fake',
        ambiente: 'PRODUZIONE',
        versione: 1,
      })
    )
    jest.spyOn(provider, 'fattureRicevute').mockResolvedValue([])

    expect(await riconcilia.giroAzienda(a.id, dopo(4 * GIORNI))).toMatchObject({ accodate: 0 })
  })

  it('dopo un cambio di account si riapre solo ciò che il nuovo account elenca', async () => {
    const a = await chiusaDopoUnFermo()
    await nelContestoTenant(a.id, () =>
      configurazione.imposta(a.id, a.utenteId, {
        provider: 'fake',
        ambiente: 'SANDBOX',
        credenziali: { apiKey: 'altro-account' },
        versione: 1,
      })
    )
    const elenco = jest.spyOn(provider, 'fattureRicevute').mockResolvedValue([])

    expect(await riconcilia.giroAzienda(a.id, dopo(26 * ORE))).toMatchObject({ accodate: 0 })
    expect(await esiti(a.id)).toEqual(['SCARTATA:PROVIDER_NON_DISPONIBILE'])

    elenco.mockResolvedValue([{ idProvider: a.idFatturaProvider, nomeFile: 'a.xml' }])
    expect(await riconcilia.giroAzienda(a.id, dopo(27 * ORE))).toMatchObject({ accodate: 1 })
    expect(await righeEventi(a.id)).toHaveLength(1)
  })

  /** Arrivi chiusi per un guasto, poi il cambio di account; il nuovo account li elenca tutti. */
  async function chiuseConUnAltroAccount(quante: number) {
    const a = await azienda()
    for (let i = 0; i < quante; i++) registra(idFattura(a.partitaIva, { numero: String(i) }))
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)
    for (let i = 0; i < quante; i += LIMITE_RICEVUTE_PER_GIRO) {
      await riconcilia.giroAzienda(a.id, T0)
    }
    await owner.eventoSdiRicevuto.updateMany({
      where: { tenantId: a.id },
      data: { elaboratoIl: T0, esitoElaborazione: 'ERRORE' },
    })
    await nelContestoTenant(a.id, () =>
      configurazione.imposta(a.id, a.utenteId, {
        provider: 'fake',
        ambiente: 'SANDBOX',
        credenziali: { apiKey: 'altro-account' },
        versione: 1,
      })
    )
    return a
  }

  it('dopo un cambio di account la data aspetta che siano riaperti tutti gli arrivi elencati', async () => {
    const a = await chiuseConUnAltroAccount(LIMITE_RICEVUTE_PER_GIRO + 5)

    expect(await riconcilia.giroAzienda(a.id, dopo(1000))).toMatchObject({
      accodate: LIMITE_RICEVUTE_PER_GIRO,
    })
    // Fuori dalla finestra non sarebbero piu' elencati, e nessuno li riaprirebbe.
    expect(await finoAl(a.id)).toBeNull()

    expect(await riconcilia.giroAzienda(a.id, dopo(2000))).toMatchObject({ accodate: 5 })
    expect(await finoAl(a.id)).toEqual(dopo(2000))
  }, 120_000)

  it('dopo un cambio di account una riapertura non riuscita ferma la data', async () => {
    const a = await chiuseConUnAltroAccount(1)
    const riapri = jest
      .spyOn(riconcilia as unknown as { riapri: () => Promise<number> }, 'riapri')
      .mockRejectedValue(new Error('db giù'))

    expect(await riconcilia.giroAzienda(a.id, dopo(1000))).toMatchObject({ errori: 1 })
    expect(await finoAl(a.id)).toBeNull()

    riapri.mockRestore()
    expect(await riconcilia.giroAzienda(a.id, dopo(2000))).toMatchObject({ accodate: 1 })
    expect(await finoAl(a.id)).toEqual(dopo(2000))
  })

  it('un evento arrivato dopo il cambio di account si riapre come sempre', async () => {
    const a = await azienda()
    await nelContestoTenant(a.id, () =>
      configurazione.imposta(a.id, a.utenteId, {
        provider: 'fake',
        ambiente: 'SANDBOX',
        credenziali: { apiKey: 'altro-account' },
        versione: 1,
      })
    )
    registra(idFattura(a.partitaIva))
    await riconcilia.giroAzienda(a.id, T0)
    await owner.eventoSdiRicevuto.updateMany({
      where: { tenantId: a.id },
      data: { elaboratoIl: T0, esitoElaborazione: 'ERRORE' },
    })
    jest.spyOn(provider, 'fattureRicevute').mockResolvedValue([])

    expect(await riconcilia.giroAzienda(a.id, dopo(1000))).toMatchObject({ accodate: 1 })
  })

  it('lo stesso id già archiviato in prova non nasconde la fattura di produzione', async () => {
    const a = await azienda()
    const id = idFattura(a.partitaIva)
    registra(id)
    await consegna(a.token, id)
    await riconcilia.giroAzienda(a.id, T0)
    await elabora(a.id, dopo(1000))
    await owner.configurazioneSdi.update({
      where: { tenantId: a.id },
      data: { ambiente: 'PRODUZIONE' },
    })

    expect(await riconcilia.giroAzienda(a.id, dopo(2000))).toMatchObject({ accodate: 1 })

    expect((await righeEventi(a.id)).map(r => r.idEventoProvider)).toContain(`ric:PRODUZIONE:${id}`)
  })

  it('un evento accodato prima, con la chiave senza ambiente, non si duplica', async () => {
    const a = await azienda()
    const id = idFattura(a.partitaIva)
    registra(id)
    await owner.eventoSdiRicevuto.create({
      data: {
        tenantId: a.id,
        provider: 'fake',
        idEventoProvider: `ric:${id}`,
        corpo: {
          tipoEvento: 'FATTURA_RICEVUTA',
          idFatturaProvider: id,
          nomeFile: 'a.xml',
          ambiente: 'SANDBOX',
        },
        elaboratoIl: T0,
        esitoElaborazione: 'ERRORE',
      },
    })

    // Si riapre quello, non se ne accoda un altro.
    expect(await riconcilia.giroAzienda(a.id, T0)).toMatchObject({ accodate: 1 })
    expect(await righeEventi(a.id)).toHaveLength(1)
    expect(await esiti(a.id)).toEqual([null])
  })

  it('un evento del webhook senza ambiente costa al più uno scarico in più, mai una perdita', async () => {
    const a = await azienda()
    const id = idFattura(a.partitaIva)
    registra(id)
    await owner.eventoSdiRicevuto.create({
      data: {
        tenantId: a.id,
        provider: 'fake',
        idEventoProvider: 'vecchio',
        corpo: { tipoEvento: 'FATTURA_RICEVUTA', idFatturaProvider: id, nomeFile: 'a.xml' },
      },
    })
    await elabora(a.id, T0)

    expect(await riconcilia.giroAzienda(a.id, dopo(1000))).toMatchObject({ accodate: 1 })
    await elabora(a.id, dopo(2000))

    expect(await esiti(a.id)).toEqual(['ARCHIVIATA', 'GIA_PRESENTE'])
    expect(await owner.fatturaRicevuta.count({ where: { tenantId: a.id } })).toBe(1)
  })

  it('account di piattaforma: solo le fatture della partita IVA dell’azienda', async () => {
    const a = await azienda({ piattaforma: 'conf-1' })
    const b = await azienda({ piattaforma: 'conf-2' })
    const propria = idFattura(a.partitaIva)
    registra(propria)
    registra(idFattura(b.partitaIva))
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)

    expect(await riconcilia.giroAzienda(a.id, T0)).toEqual({ elencate: 1, accodate: 1, errori: 0 })

    expect((await righeEventi(a.id)).map(r => r.corpo)).toEqual([
      expect.objectContaining({ idFatturaProvider: propria }),
    ])
    expect(await finoAl(a.id)).toEqual(T0)
  })

  it.each([
    [
      'partita IVA di un Gruppo IVA e codice fiscale dell’azienda',
      { idPaese: 'IT', idCodice: '99999999990', codiceFiscale: ' rssmra80a01h501u ' },
    ],
    [
      'ditta individuale intestata al solo codice fiscale',
      { idPaese: null, idCodice: null, codiceFiscale: 'RSSMRA80A01H501U' },
    ],
  ])('account di piattaforma: %s, la fattura si accoda', async (_caso, cessionario) => {
    const a = await azienda({ piattaforma: 'conf-1' })
    await owner.tenant.update({
      where: { id: a.id },
      data: { codiceFiscale: 'RSSMRA80A01H501U' },
    })
    provider.registraRicevuta({
      idProvider: 'x1',
      nomeFile: 'a.xml',
      ricevutaIl: prima(GIORNI),
      cessionario,
    })

    expect(await riconcilia.giroAzienda(a.id, T0)).toEqual({ elencate: 1, accodate: 1, errori: 0 })
    expect(captureException).not.toHaveBeenCalled()
  })

  it('account di piattaforma: le fatture di altre aziende si segnalano, solo quante sono', async () => {
    const a = await azienda({ piattaforma: 'conf-1' })
    registra(idFattura('99999999990'))
    registra(idFattura('99999999990', { numero: '43' }))
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)

    expect(await riconcilia.giroAzienda(a.id, T0)).toEqual({ elencate: 0, accodate: 0, errori: 0 })

    expect(captureException.mock.calls).toEqual([
      [
        new Error("fatture ricevute: fatture di altre aziende nell'elenco del provider"),
        { tags: { job: 'eseguiRicezione', tenantId: a.id, numero: '2' } },
      ],
    ])
    expect(await righeEventi(a.id)).toHaveLength(0)
    expect(await finoAl(a.id)).toEqual(T0)
  })

  it('account di piattaforma: una fattura senza cessionario si segnala e la data non avanza', async () => {
    const a = await azienda({ piattaforma: 'conf-1' })
    registra(idFattura(a.partitaIva))
    registra('senza-cessionario')
    provider.registraRicevuta({
      idProvider: 'cessionario-vuoto',
      nomeFile: 'a.xml',
      ricevutaIl: prima(GIORNI),
      cessionario: { idPaese: 'IT', idCodice: ' ', codiceFiscale: null },
    })
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)

    expect(await riconcilia.giroAzienda(a.id, T0)).toEqual({ elencate: 3, accodate: 1, errori: 2 })

    expect(captureException.mock.calls[0][0].message).toContain('CessionarioAssente')
    expect(await righeEventi(a.id)).toHaveLength(1)
    expect(await finoAl(a.id)).toBeNull()
  })

  it.each([[null], ['  ']])(
    'account di piattaforma con id di configurazione %j: elenco rifiutato, provider non interrogato',
    async piattaforma => {
      const a = await azienda({ piattaforma })
      const spia = jest.spyOn(provider, 'fattureRicevute')

      await expect(riconcilia.giroAzienda(a.id, T0)).rejects.toThrow(
        'account di piattaforma senza id di configurazione'
      )

      expect(spia).not.toHaveBeenCalled()
      expect(await finoAl(a.id)).toBeNull()
    }
  )

  it('non riapre gli eventi del webhook, ma riapre quelli con id lungo', async () => {
    const a = await azienda()
    const lungo = `p-${'0'.repeat(150)}`
    registra(lungo)
    await riconcilia.giroAzienda(a.id, T0)
    await consegna(a.token, idFattura(a.partitaIva))
    await owner.eventoSdiRicevuto.updateMany({
      where: { tenantId: a.id },
      data: { elaboratoIl: T0, esitoElaborazione: 'ERRORE' },
    })
    jest.spyOn(provider, 'fattureRicevute').mockResolvedValue([])

    expect(await riconcilia.giroAzienda(a.id, dopo(1000))).toMatchObject({ accodate: 1 })

    expect(await esiti(a.id)).toEqual(['ERRORE', null])
  })

  it('le nuove hanno la precedenza e le riaperture in attesa non fermano la data', async () => {
    const a = await azienda()
    for (let i = 0; i < LIMITE_RICEVUTE_PER_GIRO; i++) {
      registra(idFattura(a.partitaIva, { numero: String(i) }))
    }
    // Gli esiti per intero: un accodamento fallito si vede qui, non negli effetti.
    expect(await riconcilia.giroAzienda(a.id, T0)).toEqual({
      elencate: LIMITE_RICEVUTE_PER_GIRO,
      accodate: LIMITE_RICEVUTE_PER_GIRO,
      errori: 0,
    })
    await owner.eventoSdiRicevuto.updateMany({
      where: { tenantId: a.id },
      data: { elaboratoIl: T0, esitoElaborazione: 'ERRORE' },
    })
    const nuova = idFattura(a.partitaIva, { numero: 'nuova' })
    registra(nuova)

    expect(await riconcilia.giroAzienda(a.id, dopo(1000))).toEqual({
      elencate: LIMITE_RICEVUTE_PER_GIRO + 1,
      accodate: LIMITE_RICEVUTE_PER_GIRO,
      errori: 0,
    })

    const righe = await righeEventi(a.id)
    expect(righe.some(r => r.idEventoProvider === `ric:SANDBOX:${nuova}`)).toBe(true)
    expect(righe.filter(r => r.elaboratoIl !== null)).toHaveLength(1)
    expect(await finoAl(a.id)).toEqual(dopo(1000))
  }, 120_000)

  it('la data di riconciliazione non esce dalle API e riparte se cambiano provider o ambiente', async () => {
    const a = await azienda()
    await impostaFinoAl(a.id, T0)
    const nel = <R>(fn: () => Promise<R>) => nelContestoTenant(a.id, fn)

    const vista = await nel(() =>
      configurazione.imposta(a.id, a.utenteId, {
        provider: 'fake',
        ambiente: 'PRODUZIONE',
        versione: 1,
      })
    )
    expect(JSON.stringify(vista)).not.toMatch(/riconciliate/i)
    expect(await finoAl(a.id)).toBeNull()
    await impostaFinoAl(a.id, T0)
    await nel(() =>
      configurazione.imposta(a.id, a.utenteId, {
        provider: 'fake',
        ambiente: 'PRODUZIONE',
        firmaDalProvider: true,
        versione: vista.versione,
      })
    )
    expect(await finoAl(a.id)).toEqual(T0)

    // Un solo provider disponibile qui: il «cambio» e' da openapi, scritto a mano, a fake.
    await owner.configurazioneSdi.update({
      where: { tenantId: a.id },
      data: { provider: 'openapi' },
    })
    await nel(() =>
      configurazione.imposta(a.id, a.utenteId, {
        provider: 'fake',
        ambiente: 'PRODUZIONE',
        versione: vista.versione + 1,
      })
    )
    expect(await finoAl(a.id)).toBeNull()
  })
})
