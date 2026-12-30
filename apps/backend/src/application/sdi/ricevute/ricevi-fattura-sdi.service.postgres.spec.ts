/**
 * Arrivo di una fattura passiva dal provider (4.5p) contro un Postgres reale, COME `wasteflow_app`:
 * webhook -> inbox `eventi_sdi_ricevuti` -> scarico dal fake -> archivio.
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

import { randomUUID } from 'node:crypto'
import { Logger } from '@nestjs/common'
import { ConfigService } from '@nestjs/config'
import * as Sentry from '@sentry/node'
import {
  PrismaService,
  creaPrismaServiceApplicativo,
} from '../../../infrastructure/persistence/prisma.service'
import { PrismaSistemaService } from '../../../infrastructure/persistence/prisma-sistema.service'
import {
  datiDaIdFake,
  idFatturaRicevutaFake,
  xmlFatturaRicevutaFake,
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

const SEGRETO = 'segreto-webhook-di-prova'
const CEDENTE = '01234567890'
const ORE = 3_600_000
const captureMessage = Sentry.captureMessage as unknown as jest.Mock

describe('Fattura ricevuta dal provider (Postgres reale, ruolo wasteflow_app)', () => {
  const owner = new PrismaClient({ datasourceUrl: urlProprietario })
  const tenantCreati: string[] = []
  const T0 = new Date()
  const dopo = (ms: number) => new Date(T0.getTime() + ms)
  let app: PrismaService
  let sistema: PrismaSistemaService
  let provider: ProviderSdiFake
  let configurazione: ConfigurazioneSdiService
  let webhook: WebhookSdiService
  let ricevi: RiceviFatturaSdiService
  let archivio: ArchiviaFattureRicevuteService
  let eventi: ElaboraEventiSdiService

  beforeAll(() => {
    expect(eDatabaseDiTestLocale(urlProprietario)).toBe(true)
    app = creaPrismaServiceApplicativo()
    sistema = new PrismaSistemaService()
  })
  beforeEach(() => {
    captureMessage.mockClear()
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
    archivio = new ArchiviaFattureRicevuteService(app)
    ricevi = new RiceviFatturaSdiService(configurazione, registro, archivio)
    eventi = new ElaboraEventiSdiService(app, new RegistraNotificheSdiService(app), ricevi)
  })
  afterEach(() => jest.restoreAllMocks())
  afterAll(async () => {
    await cancellaAziendeDiProva(owner, tenantCreati)
    await owner.$disconnect()
    await app?.$disconnect()
    await sistema?.$disconnect()
  }, 120_000)

  async function azienda(extra: { codiceFiscale?: string; parentTenantId?: string } = {}) {
    const partitaIva = partitaIvaUnica()
    const t = await owner.tenant.create({
      data: { partitaIva, ragioneSociale: 'Passive SRL', country: 'IT', ...extra },
    })
    tenantCreati.push(t.id)
    const sigla = randomUUID().slice(0, 8)
    const utente = await owner.user.create({
      data: {
        tenantId: t.id,
        keycloakId: `kc-ric-${sigla}`,
        fiscalCode: `RIC${sigla}`,
        firstName: 'Prova',
        lastName: 'Ricezione',
        email: `ric-${sigla}@example.test`,
        role: 'ADMIN',
      },
    })
    const c = await configurazione.imposta(t.id, utente.id, {
      provider: 'fake',
      ambiente: 'SANDBOX',
      segretoWebhook: SEGRETO,
      versione: 0,
    })
    return { id: t.id, partitaIva, token: c.webhookToken! }
  }

  /** Tentativi falliti a un secondo l'uno dall'altro: uno in meno di quelli che servono a scartare. */
  const quattroTentativi = async (tenantId: string) => {
    for (let i = 1; i <= 4; i++) await eventi.giroFatturePassive(tenantId, dopo(i * 1000))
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

  async function consegna(
    token: string,
    idProvider: string,
    idEvento: string = randomUUID(),
    nomeFile = 'IT01234567890_00001.xml'
  ) {
    const corpo = Buffer.from(
      JSON.stringify({ id: idEvento, fatturaRicevuta: { idProvider, nomeFile } })
    )
    const t = Math.floor(T0.getTime() / 1000)
    return webhook.ricevi(
      'fake',
      token,
      { [INTESTAZIONE_FIRMA_FAKE]: firmaWebhookFake(corpo, SEGRETO, t) },
      corpo
    )
  }

  const righeEventi = (tenantId: string) =>
    owner.eventoSdiRicevuto.findMany({ where: { tenantId } })
  const fatture = (tenantId: string) => owner.fatturaRicevuta.findMany({ where: { tenantId } })
  const files = (tenantId: string) => owner.fileFatturaRicevuta.findMany({ where: { tenantId } })

  it('webhook: la stessa consegna due volte lascia un solo evento da elaborare', async () => {
    const a = await azienda()
    const id = idFattura(a.partitaIva)
    expect(await consegna(a.token, id, 'evt-1')).toEqual({ tipo: 'RICEVUTO' })
    expect(await consegna(a.token, id, 'evt-1')).toEqual({ tipo: 'RICEVUTO' })
    const righe = await righeEventi(a.id)
    expect(righe).toHaveLength(1)
    expect(righe[0].corpo).toEqual({
      tipoEvento: 'FATTURA_RICEVUTA',
      idFatturaProvider: id,
      nomeFile: 'IT01234567890_00001.xml',
      ambiente: 'SANDBOX',
      canale: 'WEBHOOK',
    })
  })

  const cambiaAmbiente = (tenantId: string, ambiente: 'SANDBOX' | 'PRODUZIONE') =>
    owner.configurazioneSdi.update({ where: { tenantId }, data: { ambiente } })

  it('lo stesso id di evento in prova e in produzione: due eventi, nessuna fattura persa', async () => {
    const a = await azienda()
    await consegna(a.token, idFattura(a.partitaIva, { numero: 'prova' }), 'evt-1')
    await eventi.giroFatturePassive(a.id, dopo(1000))
    await cambiaAmbiente(a.id, 'PRODUZIONE')
    await consegna(a.token, idFattura(a.partitaIva, { numero: 'vera' }), 'evt-1')

    await eventi.giroFatturePassive(a.id, dopo(2000))

    expect(await righeEventi(a.id)).toHaveLength(2)
    expect((await fatture(a.id)).map(f => f.numero).sort()).toEqual(['prova', 'vera'])
  })

  it('evento di un altro ambiente: scartato e segnalato, senza interrogare il provider', async () => {
    const a = await azienda()
    const scarico = jest.spyOn(provider, 'scaricaFatturaRicevuta')
    await consegna(a.token, idFattura(a.partitaIva))
    await cambiaAmbiente(a.id, 'PRODUZIONE')

    await eventi.giroFatturePassive(a.id, dopo(1000))

    expect(scarico).not.toHaveBeenCalled()
    expect((await righeEventi(a.id))[0].esitoElaborazione).toBe('SCARTATA:AMBIENTE_DIVERSO')
    expect(captureMessage.mock.calls.map(c => c[1])).toEqual([
      { level: 'warning', tags: { tenantId: a.id, motivo: 'AMBIENTE_DIVERSO' } },
    ])
  })

  it('evento salvato prima, senza ambiente: si elabora con la configurazione di ora', async () => {
    const a = await azienda()
    await owner.eventoSdiRicevuto.create({
      data: {
        tenantId: a.id,
        provider: 'fake',
        idEventoProvider: 'evt-vecchio',
        corpo: {
          tipoEvento: 'FATTURA_RICEVUTA',
          idFatturaProvider: idFattura(a.partitaIva),
          nomeFile: 'a.xml',
        },
      },
    })
    await cambiaAmbiente(a.id, 'PRODUZIONE')

    await eventi.giroFatturePassive(a.id, dopo(1000))

    expect((await righeEventi(a.id))[0].esitoElaborazione).toBe('ARCHIVIATA')
    expect(await fatture(a.id)).toHaveLength(1)
  })

  it("l'evento si elabora in una fattura archiviata con da_provider", async () => {
    const a = await azienda()
    const id = idFattura(a.partitaIva)
    await consegna(a.token, id)

    const giro = await eventi.giroFatturePassive(a.id, dopo(1000))

    expect(giro).toEqual({ elaborati: 1, inAttesa: 0, scartati: 0, errori: 0 })
    const [evento] = await righeEventi(a.id)
    expect(evento.esitoElaborazione).toBe('ARCHIVIATA')
    expect(evento.elaboratoIl).not.toBeNull()
    expect(await fatture(a.id)).toEqual([
      expect.objectContaining({ daProvider: true, daCaricamento: false, origine: 'PROVIDER' }),
    ])
    expect(await files(a.id)).toEqual([
      expect.objectContaining({ origine: 'PROVIDER', provider: 'fake', idProvider: id }),
    ])
    expect(captureMessage).not.toHaveBeenCalled()
  })

  it('la stessa fattura con un secondo evento finisce GIA_PRESENTE', async () => {
    const a = await azienda()
    const id = idFattura(a.partitaIva)
    await consegna(a.token, id, 'primo')
    await eventi.giroFatturePassive(a.id, dopo(1000))
    await consegna(a.token, id, 'secondo')

    await eventi.giroFatturePassive(a.id, dopo(2000))

    const righe = await righeEventi(a.id)
    expect(righe.map(r => r.esitoElaborazione).sort()).toEqual(['ARCHIVIATA', 'GIA_PRESENTE'])
    expect(await fatture(a.id)).toHaveLength(1)
  })

  it('evento con id oltre 100 caratteri e nome oltre 255 con un NUL: si archivia', async () => {
    const a = await azienda()
    const nome = `${'a'.repeat(300)}\u0000.xml`
    expect(await consegna(a.token, idFattura(a.partitaIva), 'x'.repeat(200), nome)).toEqual({
      tipo: 'RICEVUTO',
    })

    const giro = await eventi.giroFatturePassive(a.id, dopo(1000))

    expect(giro).toMatchObject({ elaborati: 1, errori: 0 })
    expect(await fatture(a.id)).toHaveLength(1)
  })

  it('id del provider oltre 100 caratteri: il file entra con la sua impronta', async () => {
    const a = await azienda()
    const id = idFattura(a.partitaIva)
    const lungo = `p-${'0'.repeat(150)}`
    jest.spyOn(provider, 'scaricaFatturaRicevuta').mockResolvedValue({
      nomeFile: 'IT01234567890_00001.xml',
      contenuto: xmlFatturaRicevutaFake(datiDaIdFake(id)!),
    })
    await consegna(a.token, lungo)

    const giro = await eventi.giroFatturePassive(a.id, dopo(1000))

    expect(giro).toMatchObject({ elaborati: 1, errori: 0 })
    const [file] = await files(a.id)
    expect(file.idProvider).toMatch(/^sha:[0-9a-f]{64}$/)
  })

  it.each([
    ['con un NUL', 'rotto\u0000id'],
    ['vuoto', '  '],
  ])(
    'id del provider %s: un evento già chiuso, senza il valore, segnalato una volta',
    async (_caso, idProvider) => {
      const a = await azienda()
      jest.spyOn(provider, 'interpretaWebhook').mockReturnValue({
        tipo: 'FATTURA_RICEVUTA',
        idEvento: 'evt-rotto',
        fattura: { idProvider, nomeFile: 'a.xml' },
      })

      expect(await consegna(a.token, 'qualunque')).toEqual({ tipo: 'RICEVUTO' })
      expect(await consegna(a.token, 'qualunque')).toEqual({ tipo: 'RICEVUTO' })

      const righe = await righeEventi(a.id)
      expect(righe).toHaveLength(1)
      expect(righe[0]).toMatchObject({
        idEventoProvider: expect.stringMatching(/^sha:[0-9a-f]{64}$/),
        esitoElaborazione: 'SCARTATA:ID_PROVIDER_NON_VALIDO',
        corpo: {
          tipoEvento: 'FATTURA_RICEVUTA',
          nomeFile: 'a.xml',
          ambiente: 'SANDBOX',
          canale: 'WEBHOOK',
        },
      })
      expect(righe[0].elaboratoIl).not.toBeNull()
      expect(captureMessage.mock.calls.map(c => c[1])).toEqual([
        { level: 'warning', tags: { tenantId: a.id, motivo: 'ID_PROVIDER_NON_VALIDO' } },
      ])
    }
  )

  it('cessionario diverso: evento scartato e segnalato', async () => {
    const a = await azienda()
    const altra = await azienda()
    await consegna(a.token, idFattura(altra.partitaIva, { numero: 'SEGRETO-99' }))

    const giro = await eventi.giroFatturePassive(a.id, dopo(1000))

    expect(giro).toEqual({ elaborati: 0, inAttesa: 0, scartati: 1, errori: 0 })
    const [evento] = await righeEventi(a.id)
    expect(evento.esitoElaborazione).toBe('SCARTATA:CESSIONARIO_DIVERSO')
    expect(evento.elaboratoIl).not.toBeNull()
    expect(await fatture(a.id)).toHaveLength(0)
    expect(await fatture(altra.id)).toHaveLength(0)
    expect(captureMessage.mock.calls).toEqual([
      [
        'Fattura ricevuta dal provider scartata',
        { level: 'warning', tags: { tenantId: a.id, motivo: 'CESSIONARIO_DIVERSO' } },
      ],
    ])
    const inviato = JSON.stringify(captureMessage.mock.calls)
    for (const dato of ['SEGRETO-99', altra.partitaIva, CEDENTE]) {
      expect(inviato).not.toContain(dato)
    }
  })

  it('file non leggibile dal provider: scartato come FILE_NON_VALIDO', async () => {
    const a = await azienda()
    jest.spyOn(provider, 'scaricaFatturaRicevuta').mockResolvedValue({
      nomeFile: `${'n'.repeat(300)}\u0000.xml`,
      contenuto: Buffer.from('non sono xml'),
    })
    await consegna(a.token, idFattura(a.partitaIva))

    await eventi.giroFatturePassive(a.id, dopo(1000))

    const [evento] = await righeEventi(a.id)
    expect(evento.esitoElaborazione).toBe('SCARTATA:FILE_NON_VALIDO')
    expect(captureMessage).toHaveBeenCalledTimes(1)
  })

  it('configurazione passata a un altro provider: PROVIDER_NON_DISPONIBILE', async () => {
    const a = await azienda()
    await consegna(a.token, idFattura(a.partitaIva))
    await owner.$executeRawUnsafe(
      `UPDATE configurazioni_sdi SET provider = 'openapi' WHERE tenant_id = $1::uuid`,
      a.id
    )

    await eventi.giroFatturePassive(a.id, dopo(1000))

    const [evento] = await righeEventi(a.id)
    expect(evento.esitoElaborazione).toBe('SCARTATA:PROVIDER_NON_DISPONIBILE')
    expect(captureMessage).toHaveBeenCalledTimes(1)
  })

  it("provider non raggiungibile: l'evento resta da elaborare con l'ora del primo errore", async () => {
    const a = await azienda()
    await consegna(a.token, idFattura(a.partitaIva, { tipo: 'ERRORE' }))

    const giro = await eventi.giroFatturePassive(a.id, dopo(1000))
    await eventi.giroFatturePassive(a.id, dopo(2 * ORE))

    expect(giro).toMatchObject({ elaborati: 0, errori: 1 })
    const [evento] = await righeEventi(a.id)
    expect(evento).toMatchObject({
      elaboratoIl: null,
      esitoElaborazione: `ERRORE_DAL:${dopo(1000).toISOString()}`,
    })
    expect(captureMessage).not.toHaveBeenCalled()
  })

  it('il primo errore di un evento ricevuto da oltre 24 ore non lo chiude', async () => {
    const a = await azienda()
    await consegna(a.token, idFattura(a.partitaIva, { tipo: 'ERRORE' }))

    await eventi.giroFatturePassive(a.id, dopo(30 * ORE))

    const [evento] = await righeEventi(a.id)
    expect(evento).toMatchObject({
      elaboratoIl: null,
      esitoElaborazione: `ERRORE_DAL:${dopo(30 * ORE).toISOString()}`,
    })
  })

  it.each([
    ['lo scarico', 'PROVIDER_NON_DISPONIBILE'],
    ['l’archiviazione', 'ERRORE_ARCHIVIAZIONE'],
  ])('dopo 24 ore di errori su %s: SCARTATA e una sola segnalazione', async (fase, motivo) => {
    const a = await azienda()
    if (fase === 'lo scarico') {
      jest.spyOn(provider, 'scaricaFatturaRicevuta').mockRejectedValue(new Error('giù'))
    } else {
      jest.spyOn(archivio, 'archivia').mockRejectedValue(new Error('giù'))
    }
    await consegna(a.token, idFattura(a.partitaIva))
    await quattroTentativi(a.id)
    await eventi.giroFatturePassive(a.id, dopo(24 * ORE))
    expect((await righeEventi(a.id))[0].elaboratoIl).toBeNull()

    const giri = [dopo(24 * ORE + 2000), dopo(24 * ORE + 3000)]
    await Promise.all(giri.map(ora => eventi.giroFatturePassive(a.id, ora)))

    const [evento] = await righeEventi(a.id)
    expect(evento.esitoElaborazione).toBe(`SCARTATA:${motivo}`)
    expect(evento.elaboratoIl).not.toBeNull()
    expect(captureMessage.mock.calls.map(c => c[1])).toEqual([
      { level: 'warning', tags: { tenantId: a.id, motivo } },
    ])
  })

  it('dopo un fermo di 24 ore pochi tentativi non bastano a scartare', async () => {
    const a = await azienda()
    jest.spyOn(provider, 'scaricaFatturaRicevuta').mockRejectedValue(new Error('giù'))
    await consegna(a.token, idFattura(a.partitaIva))
    await eventi.giroFatturePassive(a.id, dopo(1000))
    for (let i = 0; i < 3; i++) await eventi.giroFatturePassive(a.id, dopo(25 * ORE + i))
    expect((await righeEventi(a.id))[0].elaboratoIl).toBeNull()

    await eventi.giroFatturePassive(a.id, dopo(25 * ORE + 1000))

    expect((await righeEventi(a.id))[0].esitoElaborazione).toBe('SCARTATA:PROVIDER_NON_DISPONIBILE')
    expect(captureMessage).toHaveBeenCalledTimes(1)
  })

  it('il provider non ha la fattura: scartata dopo un’ora e 5 tentativi, col suo motivo', async () => {
    const a = await azienda()
    await consegna(a.token, 'sconosciuta')
    await quattroTentativi(a.id)
    await eventi.giroFatturePassive(a.id, dopo(ORE / 2))
    expect((await righeEventi(a.id))[0].elaboratoIl).toBeNull()

    await eventi.giroFatturePassive(a.id, dopo(ORE + 2000))

    expect((await righeEventi(a.id))[0].esitoElaborazione).toBe('SCARTATA:FATTURA_NON_DISPONIBILE')
    expect(captureMessage.mock.calls.map(c => c[1])).toEqual([
      { level: 'warning', tags: { tenantId: a.id, motivo: 'FATTURA_NON_DISPONIBILE' } },
    ])
  })

  it('una fattura che manca al provider non ferma lo scarico delle altre', async () => {
    const a = await azienda()
    const scarico = jest.spyOn(provider, 'scaricaFatturaRicevuta')
    for (let i = 0; i < 5; i++) await consegna(a.token, `sconosciuta-${i}`)

    await eventi.giroFatturePassive(a.id, dopo(1000))

    expect(scarico).toHaveBeenCalledTimes(5)
  })

  it('uno scarico che non termina scade e lascia l’evento da elaborare', async () => {
    const a = await azienda()
    jest
      .spyOn(provider, 'scaricaFatturaRicevuta')
      .mockReturnValue(new Promise<never>(() => undefined))
    ricevi.timeoutScaricoMs = 50
    await consegna(a.token, idFattura(a.partitaIva))

    const giro = await eventi.giroFatturePassive(a.id, dopo(1000))

    expect(giro).toMatchObject({ errori: 1 })
    expect((await righeEventi(a.id))[0].elaboratoIl).toBeNull()
  })

  it('dopo 3 scarichi falliti di fila lascia il resto al giro dopo', async () => {
    const a = await azienda()
    const scarico = jest.spyOn(provider, 'scaricaFatturaRicevuta')
    for (let i = 0; i < 5; i++) {
      await consegna(a.token, idFattura(a.partitaIva, { tipo: 'ERRORE', numero: `${i}` }))
    }

    const giro = await eventi.giroFatturePassive(a.id, dopo(1000))

    expect(giro).toMatchObject({ errori: 3 })
    expect(scarico).toHaveBeenCalledTimes(3)
    // I due mai provati passano davanti a quelli in errore.
    await consegna(a.token, idFattura(a.partitaIva, { numero: 'buona' }))
    await eventi.giroFatturePassive(a.id, dopo(2000))
    expect(await fatture(a.id)).toHaveLength(1)
  })

  it('il tetto di tempo si controlla prima di ogni evento', async () => {
    const a = await azienda()
    await consegna(a.token, idFattura(a.partitaIva, { numero: '1' }))
    await consegna(a.token, idFattura(a.partitaIva, { numero: '2' }))
    const continua = jest.fn().mockReturnValueOnce(true).mockReturnValue(false)

    const giro = await eventi.giroFatturePassive(a.id, dopo(1000), continua)

    expect(giro).toMatchObject({ elaborati: 1 })
    expect(await fatture(a.id)).toHaveLength(1)
  })

  it('crash fra archiviazione e chiusura: al giro dopo GIA_PRESENTE, nessun doppione', async () => {
    const a = await azienda()
    await consegna(a.token, idFattura(a.partitaIva))
    jest
      .spyOn(eventi as unknown as { chiudiInArchivio: () => Promise<number> }, 'chiudiInArchivio')
      .mockRejectedValueOnce(new Error('processo interrotto'))
    await eventi.giroFatturePassive(a.id, dopo(1000))
    expect((await righeEventi(a.id))[0].elaboratoIl).toBeNull()
    expect(await fatture(a.id)).toHaveLength(1)

    await eventi.giroFatturePassive(a.id, dopo(2000))

    expect((await righeEventi(a.id))[0].esitoElaborazione).toBe('GIA_PRESENTE')
    expect(await fatture(a.id)).toHaveLength(1)
    expect(await files(a.id)).toHaveLength(1)
  })

  it('due giri paralleli sullo stesso evento: una sola fattura', async () => {
    const a = await azienda()
    await consegna(a.token, idFattura(a.partitaIva))

    await Promise.all([
      eventi.giroFatturePassive(a.id, dopo(1000)),
      eventi.giroFatturePassive(a.id, dopo(1000)),
    ])

    expect(await fatture(a.id)).toHaveLength(1)
    expect(await files(a.id)).toHaveLength(1)
    const [evento] = await righeEventi(a.id)
    expect(['ARCHIVIATA', 'GIA_PRESENTE']).toContain(evento.esitoElaborazione)
    expect(evento.elaboratoIl).not.toBeNull()
  })

  /** Un'altra istanza del backend, col provider che non le risponde. */
  function istanzaSenzaProvider() {
    const altro = new ProviderSdiFake()
    const scarico = jest.spyOn(altro, 'scaricaFatturaRicevuta').mockRejectedValue(new Error('giù'))
    const ricezione = new RiceviFatturaSdiService(
      configurazione,
      new RegistroProviderSdi([altro]),
      archivio
    )
    return {
      scarico,
      eventi: new ElaboraEventiSdiService(app, new RegistraNotificheSdiService(app), ricezione),
    }
  }

  /** Evento a un errore dallo scarto, con lo scarico della prima istanza in corso finche' non si sblocca. */
  async function scaricoInCorso() {
    const a = await azienda()
    const id = idFattura(a.partitaIva)
    await consegna(a.token, id)
    const scarico = jest
      .spyOn(provider, 'scaricaFatturaRicevuta')
      .mockRejectedValue(new Error('giù'))
    await quattroTentativi(a.id)
    let sblocca = () => {}
    const attesa = new Promise<void>(risolvi => (sblocca = risolvi))
    let partito = () => {}
    const inizio = new Promise<void>(risolvi => (partito = risolvi))
    scarico.mockImplementation(async () => {
      partito()
      await attesa
      return {
        nomeFile: 'IT01234567890_00001.xml',
        contenuto: xmlFatturaRicevutaFake(datiDaIdFake(id)!),
      }
    })
    const giro = eventi.giroFatturePassive(a.id, dopo(25 * ORE))
    await inizio
    return { a, giro, sblocca }
  }

  it('due istanze insieme: chi non riesce a scaricare non scarta la fattura che l’altra sta archiviando', async () => {
    const { a, giro, sblocca } = await scaricoInCorso()
    const altra = istanzaSenzaProvider()

    const esito = await altra.eventi.giroFatturePassive(a.id, dopo(25 * ORE))
    sblocca()
    await giro

    expect(esito).toEqual({ elaborati: 0, inAttesa: 0, scartati: 0, errori: 0 })
    expect(altra.scarico).not.toHaveBeenCalled()
    expect(captureMessage).not.toHaveBeenCalled()
    expect((await righeEventi(a.id))[0].esitoElaborazione).toBe('ARCHIVIATA')
    expect(await fatture(a.id)).toHaveLength(1)
  })

  it('presa scaduta: un altro la riprende, e l’archiviazione arrivata tardi vince sul suo scarto', async () => {
    const { a, giro, sblocca } = await scaricoInCorso()
    const altra = istanzaSenzaProvider()
    await owner.$executeRawUnsafe(
      `UPDATE eventi_sdi_ricevuti SET in_carico_fino_al = now() - interval '1 second'
        WHERE tenant_id = $1::uuid`,
      a.id
    )

    await altra.eventi.giroFatturePassive(a.id, dopo(25 * ORE))
    expect((await righeEventi(a.id))[0].esitoElaborazione).toBe('SCARTATA:PROVIDER_NON_DISPONIBILE')
    sblocca()
    await giro

    expect((await righeEventi(a.id))[0].esitoElaborazione).toBe('ARCHIVIATA')
    expect(await fatture(a.id)).toHaveLength(1)
  })

  it('chi ha perso la presa non scarta e non rilascia quella dell’altro', async () => {
    const a = await azienda()
    await consegna(a.token, idFattura(a.partitaIva))
    const presaAltrui = new Date(Date.now() + 60_000)
    jest.spyOn(provider, 'scaricaFatturaRicevuta').mockImplementation(async () => {
      await owner.$executeRawUnsafe(
        `UPDATE eventi_sdi_ricevuti SET in_carico_fino_al = $2::timestamptz WHERE tenant_id = $1::uuid`,
        a.id,
        presaAltrui
      )
      throw new Error('giù')
    })

    await eventi.giroFatturePassive(a.id, dopo(1000))

    const [r] = await owner.$queryRawUnsafe<{ presa: Date; esito: string | null }[]>(
      `SELECT in_carico_fino_al AS presa, esito_elaborazione AS esito
         FROM eventi_sdi_ricevuti WHERE tenant_id = $1::uuid`,
      a.id
    )
    expect(r).toEqual({ presa: presaAltrui, esito: null })
  })

  it("il log di un errore non riporta il messaggio dell'errore originale", async () => {
    const a = await azienda()
    jest
      .spyOn(provider, 'scaricaFatturaRicevuta')
      .mockRejectedValue(new Error('fattura SEGRETO-99 di IT01234567890'))
    const log = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined)
    await consegna(a.token, idFattura(a.partitaIva))

    await eventi.giroFatturePassive(a.id, dopo(1000))

    const scritto = JSON.stringify(log.mock.calls)
    expect(scritto).toContain('scarico')
    expect(scritto).not.toContain('SEGRETO-99')
    expect(scritto).not.toContain('IT01234567890')
  })

  it('una notifica senza trasmissione nota resta in attesa e non passa dall’archivio', async () => {
    const a = await azienda()
    const spia = jest.spyOn(ricevi, 'elabora')
    await owner.eventoSdiRicevuto.create({
      data: {
        tenantId: a.id,
        provider: 'fake',
        idEventoProvider: 'rc-1',
        corpo: { idProvider: 'ignoto', notifica: { tipo: 'RC' } },
      },
    })

    const giro = await eventi.giroAzienda(a.id, dopo(1000))

    expect(giro).toMatchObject({ inAttesa: 1, errori: 0 })
    expect(spia).not.toHaveBeenCalled()
  })

  it('madre e figlia con la stessa identità fiscale restano separate', async () => {
    const codiceFiscale = partitaIvaUnica()
    const madre = await azienda({ codiceFiscale })
    const figlia = await azienda({ codiceFiscale, parentTenantId: madre.id })
    await consegna(figlia.token, idFattura(codiceFiscale))

    await eventi.giroFatturePassive(madre.id, dopo(1000))
    await eventi.giroFatturePassive(figlia.id, dopo(1000))

    expect(await fatture(figlia.id)).toHaveLength(1)
    expect(await fatture(madre.id)).toHaveLength(0)
  })
})
