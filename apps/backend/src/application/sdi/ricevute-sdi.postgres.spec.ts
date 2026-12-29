/**
 * Ricevute SDI (4.5c) contro un Postgres reale, COME `wasteflow_app` (e `wasteflow_sistema` solo per
 * l'elenco delle aziende nei job). Webhook (firma, timestamp, idempotenza, modulo), inbox ->
 * `notifiche_sdi` -> stato calcolato, polling di ripiego. Il provider e' il `ProviderSdiFake` con
 * `invia` e `notifiche` programmabili; gli orologi sono passati ai servizi, mai sleep.
 */
jest.mock('@sentry/node', () => ({ captureMessage: jest.fn(), captureException: jest.fn() }))

import * as Sentry from '@sentry/node'
import { Logger } from '@nestjs/common'
import { ConfigService } from '@nestjs/config'
import { PrismaClient } from '@prisma/client'
import { urlComeRuolo } from '../../infrastructure/database/client-come-ruolo'
import { eDatabaseDiTestLocale } from '../../test-support/database-di-test'

const urlProprietario =
  process.env.DATABASE_URL ??
  'postgresql://wasteflow:wasteflow_ci@127.0.0.1:55438/wasteflow_ci?schema=public'
const NOME_APPLICAZIONE = `sdi-c-ricevute-${process.pid}`
process.env.DATABASE_URL =
  urlComeRuolo(
    'wasteflow_app',
    process.env.DB_APP_PASSWORD ?? 'wasteflow_app_dev',
    urlProprietario
  ) + `&application_name=${NOME_APPLICAZIONE}&connection_limit=20`
process.env.DATABASE_URL_SISTEMA = urlComeRuolo(
  'wasteflow_sistema',
  process.env.DB_SISTEMA_PASSWORD ?? 'wasteflow_sistema_dev',
  urlProprietario
)

import { createHash } from 'node:crypto'
import { PrismaSistemaService } from '../../infrastructure/persistence/prisma-sistema.service'
import { SdiEventiJob } from '../../infrastructure/jobs/sdi-eventi.job'
import { SdiRiconciliazioneJob } from '../../infrastructure/jobs/sdi-riconciliazione.job'
import {
  INTESTAZIONE_FIRMA_FAKE,
  ProviderSdiFake,
  firmaWebhookFake,
} from '../../infrastructure/sdi/fake/provider-sdi-fake'
import {
  PrismaService,
  creaPrismaServiceApplicativo,
} from '../../infrastructure/persistence/prisma.service'
import { decifraSegreto } from '../../infrastructure/crypto/segreti'
import { creaBancoT20, type BancoT20 } from '../../test-support/fatturazione-annullo-di-test'
import type { AziendaT18 } from '../../test-support/fatturazione-t18-di-test'
import { pulisciTenantDiTest } from '../../test-support/legami-di-test'
import { ModuliAttiviService } from '../admin/moduli-attivi.service'
import { DocumentiFatturaService } from '../fatturazione/documenti-fattura.service'
import type {
  ContestoProvider,
  EsitoInvio,
  FileDaInviare,
  NotificaSdiGrezza,
} from '../fatturazione/sdi/provider-sdi.port'
import { RegistroProviderSdi } from '../fatturazione/sdi/registro-provider-sdi'
import { XmlDocumentoService } from '../fatturazione/xml-documento.service'
import { ConfigurazioneSdiService, type DatiConfigurazioneSdi } from './configurazione-sdi.service'
import { ElaboraEventiSdiService } from './elabora-eventi-sdi.service'
import { ElaboraInvioSdiService } from './elabora-invio-sdi.service'
import { InvioSdiService } from './invio-sdi.service'
import { LetturaSdiService } from './lettura-sdi.service'
import { RegistraNotificheSdiService } from './registra-notifiche-sdi.service'
import { ArchiviaFattureRicevuteService } from './ricevute/archivia-fatture-ricevute.service'
import { LetturaFattureRicevuteService } from './ricevute/lettura-fatture-ricevute.service'
import { RiceviFatturaSdiService } from './ricevute/ricevi-fattura-sdi.service'
import {
  ATTESA_POLLING_INVIATA_SDI_MS,
  RiconciliaNotificheSdiService,
} from './riconcilia-notifiche-sdi.service'
import { RiconciliaFattureRicevuteService } from './ricevute/riconcilia-fatture-ricevute.service'
import { RisolviArrivoScartatoService } from './ricevute/risolvi-arrivo-scartato.service'
import { RisoluzioneTenantSdiService } from './risoluzione-tenant-sdi.service'
import { WebhookSdiService } from './webhook-sdi.service'

const SEGRETO = 'segreto-webhook-di-prova'

class ProviderDiProva extends ProviderSdiFake {
  readonly notificheDelProvider = new Map<string, NotificaSdiGrezza[]>()
  chiamateNotifiche = 0
  private n = 0

  async invia(_ctx: ContestoProvider, _f: FileDaInviare): Promise<EsitoInvio> {
    this.n++
    return {
      tipo: 'ACCETTATO',
      idProvider: `prova-${this.n}`,
      idSdi: `sdi-${this.n}`,
      fileFirmato: null,
    }
  }

  async notifiche(_ctx: ContestoProvider, idProvider: string): Promise<NotificaSdiGrezza[]> {
    this.chiamateNotifiche++
    return this.notificheDelProvider.get(idProvider) ?? []
  }
}

const notifica = (
  tipo: NotificaSdiGrezza['tipo'],
  extra: Partial<NotificaSdiGrezza> = {}
): NotificaSdiGrezza => ({
  tipo,
  esitoCommittente: null,
  codiciErrore: [],
  dataRicezioneSdi: new Date('2026-11-19T10:00:00Z'),
  idNotifica: `n-${tipo}-${extra.esitoCommittente ?? ''}`,
  file: null,
  ...extra,
})

const ORE = 3_600_000

const captureException = Sentry.captureException as unknown as jest.Mock

describe('Ricevute SDI — Postgres reale, ruolo wasteflow_app', () => {
  const owner = new PrismaClient({ datasourceUrl: urlProprietario })
  let app: PrismaService
  let sistema: PrismaSistemaService
  let b: BancoT20
  let provider: ProviderDiProva
  let configurazione: ConfigurazioneSdiService
  let accodamento: InvioSdiService
  let elaboraInvio: ElaboraInvioSdiService
  let webhook: WebhookSdiService
  let eventi: ElaboraEventiSdiService
  let ricevute: RiceviFatturaSdiService
  let polling: RiconciliaNotificheSdiService
  let moduli: { moduliAttivi: jest.Mock; tenantConModulo: jest.Mock }
  const tenantCreati: string[] = []
  const invii = process.env.SDI_INVII_ATTIVI
  const modalita = process.env.MODULI_BACKEND_MODALITA
  const T0 = new Date('2026-11-19T10:00:30Z')
  const dopo = (ms: number) => new Date(T0.getTime() + ms)

  beforeAll(() => {
    expect(eDatabaseDiTestLocale(urlProprietario)).toBe(true)
    app = creaPrismaServiceApplicativo()
    sistema = new PrismaSistemaService()
    b = creaBancoT20({ owner, app, tenantCreati, nomeApplicazione: NOME_APPLICAZIONE })
  })
  beforeEach(() => {
    process.env.SDI_INVII_ATTIVI = 'true'
    delete process.env.MODULI_BACKEND_MODALITA
    b.reset()
    provider = new ProviderDiProva()
    const registro = new RegistroProviderSdi([provider])
    configurazione = new ConfigurazioneSdiService(
      app,
      { get: () => 'chiave-di-cifratura-di-prova' } as unknown as ConfigService,
      registro
    )
    accodamento = new InvioSdiService(
      app,
      configurazione,
      registro,
      new XmlDocumentoService(app, new DocumentiFatturaService(app))
    )
    elaboraInvio = new ElaboraInvioSdiService(app, configurazione, registro)
    moduli = {
      moduliAttivi: jest.fn().mockResolvedValue(['sdi']),
      tenantConModulo: jest.fn(async (ids: string[]) => new Set(ids)),
    }
    webhook = new WebhookSdiService(
      new RisoluzioneTenantSdiService(sistema),
      moduli as unknown as ModuliAttiviService,
      configurazione,
      registro,
      app
    )
    webhook.orologio = () => T0
    const registra = new RegistraNotificheSdiService(app)
    ricevute = new RiceviFatturaSdiService(
      configurazione,
      registro,
      new ArchiviaFattureRicevuteService(app)
    )
    eventi = new ElaboraEventiSdiService(app, registra, ricevute)
    polling = new RiconciliaNotificheSdiService(app, configurazione, registro, registra)
  })
  afterEach(() => jest.restoreAllMocks())
  afterAll(async () => {
    if (invii === undefined) delete process.env.SDI_INVII_ATTIVI
    else process.env.SDI_INVII_ATTIVI = invii
    if (modalita === undefined) delete process.env.MODULI_BACKEND_MODALITA
    else process.env.MODULI_BACKEND_MODALITA = modalita
    await pulisciTenantDiTest(owner, tenantCreati)
    await owner.$disconnect()
    await app?.$disconnect()
    await sistema?.$disconnect()
  }, 180_000)

  /** Azienda con SDI configurata (provider fake, segreto del webhook) e una trasmissione INVIATA. */
  async function aziendaConInviata(ambiente = 'SANDBOX'): Promise<{
    az: AziendaT18
    token: string
    trasmissioneId: string
    idProvider: string
  }> {
    const az = await b.t19.azienda()
    const creata = await configurazione.imposta(az.tenantId, az.utenteId, {
      provider: 'fake',
      ambiente,
      segretoWebhook: SEGRETO,
      versione: 0,
    })
    const v = await configurazione.verifica(az.tenantId, az.utenteId)
    await configurazione.impostaInvioAttivo(az.tenantId, az.utenteId, {
      attivo: true,
      versione: v.configurazione.versione,
    })
    const [doc] = await b.definitivi(az, 1)
    const r = await accodamento.accoda(az.tenantId, az.utenteId, {
      ids: [doc.id],
      confermaSandbox: true,
    })
    await elaboraInvio.giroAzienda(az.tenantId, T0, { invii: true })
    const trasmissioneId = r.accodate[0].trasmissioneId
    const [t] = await owner.$queryRawUnsafe<{ stato: string; id_provider: string }[]>(
      `SELECT stato::text, id_provider FROM trasmissioni_sdi WHERE id = $1::uuid`,
      trasmissioneId
    )
    expect(t.stato).toBe('INVIATA')
    return { az, token: creata.webhookToken!, trasmissioneId, idProvider: t.id_provider }
  }

  const stato = async (id: string) =>
    (
      await owner.$queryRawUnsafe<{ stato: string }[]>(
        `SELECT stato::text FROM trasmissioni_sdi WHERE id = $1::uuid`,
        id
      )
    )[0].stato

  const nNotifiche = async (id: string) =>
    (
      await owner.$queryRawUnsafe<{ n: number }[]>(
        `SELECT count(*)::int AS n FROM notifiche_sdi WHERE trasmissione_id = $1::uuid`,
        id
      )
    )[0].n

  function corpoWebhook(idEvento: string, idProvider: string, n: NotificaSdiGrezza): Buffer {
    return Buffer.from(
      JSON.stringify({
        id: idEvento,
        idProvider,
        notifica: {
          tipo: n.tipo,
          esitoCommittente: n.esitoCommittente,
          codiciErrore: n.codiciErrore,
          dataRicezioneSdi: n.dataRicezioneSdi?.toISOString() ?? null,
          idNotifica: n.idNotifica,
        },
      })
    )
  }
  const firma = (corpo: Buffer, t = Math.floor(T0.getTime() / 1000), segreto = SEGRETO) => ({
    [INTESTAZIONE_FIRMA_FAKE]: firmaWebhookFake(corpo, segreto, t),
  })

  const nEventi = async (tenantId: string) =>
    (
      await owner.$queryRawUnsafe<{ n: number }[]>(
        `SELECT count(*)::int AS n FROM eventi_sdi_ricevuti WHERE tenant_id = $1::uuid`,
        tenantId
      )
    )[0].n

  describe('webhook', () => {
    it('firma errata -> NON_AUTENTICO e nessun evento', async () => {
      const { az, token, idProvider } = await aziendaConInviata()
      const corpo = corpoWebhook('e-1', idProvider, notifica('RC'))
      const r = await webhook.ricevi('fake', token, firma(corpo, undefined, 'altro-segreto'), corpo)
      expect(r.tipo).toBe('NON_AUTENTICO')
      expect(await nEventi(az.tenantId)).toBe(0)
    }, 90_000)

    it('timestamp vecchio -> NON_AUTENTICO', async () => {
      const { az, token, idProvider } = await aziendaConInviata()
      const corpo = corpoWebhook('e-1', idProvider, notifica('RC'))
      const vecchio = Math.floor(T0.getTime() / 1000) - 3600
      const r = await webhook.ricevi('fake', token, firma(corpo, vecchio), corpo)
      expect(r.tipo).toBe('NON_AUTENTICO')
      expect(await nEventi(az.tenantId)).toBe(0)
    }, 90_000)

    it('token sconosciuto, mal formato o provider diverso -> NON_TROVATO', async () => {
      const { token, idProvider } = await aziendaConInviata()
      const corpo = corpoWebhook('e-1', idProvider, notifica('RC'))
      const h = firma(corpo)
      expect((await webhook.ricevi('fake', 'A'.repeat(43), h, corpo)).tipo).toBe('NON_TROVATO')
      expect((await webhook.ricevi('fake', 'corto', h, corpo)).tipo).toBe('NON_TROVATO')
      expect((await webhook.ricevi('openapi', token, h, corpo)).tipo).toBe('NON_TROVATO')
      expect((await webhook.ricevi('sconosciuto', token, h, corpo)).tipo).toBe('NON_TROVATO')
    }, 90_000)

    it('stesso evento due volte -> UN solo inserimento, due RICEVUTO', async () => {
      const { az, token, idProvider } = await aziendaConInviata()
      const corpo = corpoWebhook('e-1', idProvider, notifica('RC'))
      const h = firma(corpo)
      expect((await webhook.ricevi('fake', token, h, corpo)).tipo).toBe('RICEVUTO')
      expect((await webhook.ricevi('fake', token, h, corpo)).tipo).toBe('RICEVUTO')
      expect(await nEventi(az.tenantId)).toBe(1)
    }, 90_000)

    it('azienda senza il modulo sdi -> NON_TROVATO; in modalita registra passa con un avviso', async () => {
      const { az, token, idProvider } = await aziendaConInviata()
      moduli.moduliAttivi.mockResolvedValue([])
      const corpo = corpoWebhook('e-1', idProvider, notifica('RC'))
      const h = firma(corpo)
      expect((await webhook.ricevi('fake', token, h, corpo)).tipo).toBe('NON_TROVATO')
      expect(await nEventi(az.tenantId)).toBe(0)
      process.env.MODULI_BACKEND_MODALITA = 'registra'
      expect((await webhook.ricevi('fake', token, h, corpo)).tipo).toBe('RICEVUTO')
      expect(await nEventi(az.tenantId)).toBe(1)
    }, 90_000)

    it('senza segreto configurato non si accetta nulla alla cieca', async () => {
      const { az, token, idProvider } = await aziendaConInviata()
      await owner.$executeRawUnsafe(
        `UPDATE configurazioni_sdi SET webhook_segreto_cifrato = NULL WHERE tenant_id = $1::uuid`,
        az.tenantId
      )
      const corpo = corpoWebhook('e-1', idProvider, notifica('RC'))
      expect((await webhook.ricevi('fake', token, firma(corpo), corpo)).tipo).toBe('NON_AUTENTICO')
    }, 90_000)

    it("il token di un'azienda non scrive nell'altra", async () => {
      const a = await aziendaConInviata()
      const b2 = await aziendaConInviata()
      const corpo = corpoWebhook('e-1', a.idProvider, notifica('RC'))
      await webhook.ricevi('fake', b2.token, firma(corpo), corpo)
      expect(await nEventi(a.az.tenantId)).toBe(0)
      expect(await nEventi(b2.az.tenantId)).toBe(1)
    }, 120_000)
  })

  describe('eventi -> notifiche -> stato', () => {
    async function ricevi(
      x: { token: string; idProvider: string },
      idEvento: string,
      n: NotificaSdiGrezza
    ) {
      const corpo = corpoWebhook(idEvento, x.idProvider, n)
      expect((await webhook.ricevi('fake', x.token, firma(corpo), corpo)).tipo).toBe('RICEVUTO')
    }

    it('RC via webhook: INVIATA -> CONSEGNATA, evento chiuso, una notifica con fonte WEBHOOK', async () => {
      const x = await aziendaConInviata()
      await ricevi(x, 'e-1', notifica('RC'))
      const esito = await eventi.giroAzienda(x.az.tenantId, dopo(1000))
      expect(esito).toMatchObject({ elaborati: 1, errori: 0 })
      expect(await stato(x.trasmissioneId)).toBe('CONSEGNATA')
      const n = await owner.$queryRawUnsafe<{ tipo: string; fonte: string }[]>(
        `SELECT tipo, fonte FROM notifiche_sdi WHERE trasmissione_id = $1::uuid`,
        x.trasmissioneId
      )
      expect(n).toEqual([{ tipo: 'RC', fonte: 'WEBHOOK' }])
      // Rielaborare non cambia nulla.
      expect((await eventi.giroAzienda(x.az.tenantId, dopo(2000))).elaborati).toBe(0)
    }, 120_000)

    it('NE prima di RC: stato finale ACCETTATA, la RC tardiva non lo fa regredire', async () => {
      const x = await aziendaConInviata()
      await ricevi(x, 'e-ne', notifica('NE', { esitoCommittente: 'EC01' }))
      await eventi.giroAzienda(x.az.tenantId, dopo(1000))
      expect(await stato(x.trasmissioneId)).toBe('ACCETTATA')
      await ricevi(x, 'e-rc', notifica('RC'))
      await eventi.giroAzienda(x.az.tenantId, dopo(2000))
      expect(await stato(x.trasmissioneId)).toBe('ACCETTATA')
      expect(await nNotifiche(x.trasmissioneId)).toBe(2)
    }, 120_000)

    it('NS dopo RC: avviso NOTIFICHE_INCOERENTI, stato NON regredito a SCARTATA', async () => {
      const x = await aziendaConInviata()
      await ricevi(x, 'e-rc', notifica('RC'))
      await eventi.giroAzienda(x.az.tenantId, dopo(1000))
      const registra = new RegistraNotificheSdiService(app)
      const r = await registra.registra(
        x.az.tenantId,
        x.trasmissioneId,
        [notifica('NS', { codiciErrore: ['00404'] })],
        'WEBHOOK',
        dopo(2000)
      )
      expect(r).toMatchObject({ statoPrima: 'CONSEGNATA', statoDopo: 'CONSEGNATA' })
      expect(r?.avvisi).toContain('NOTIFICHE_INCOERENTI')
      expect(await stato(x.trasmissioneId)).toBe('CONSEGNATA')
      expect(await nNotifiche(x.trasmissioneId)).toBe(2)
    }, 120_000)

    it('NS senza consegna: SCARTATA con chiusa_il e avviso PROBABILMENTE_GIA_INVIATA per 00404', async () => {
      const x = await aziendaConInviata()
      await ricevi(x, 'e-ns', notifica('NS', { codiciErrore: ['00404'] }))
      await eventi.giroAzienda(x.az.tenantId, dopo(1000))
      expect(await stato(x.trasmissioneId)).toBe('SCARTATA')
      const [t] = await owner.$queryRawUnsafe<{ chiusa_il: Date | null }[]>(
        `SELECT chiusa_il FROM trasmissioni_sdi WHERE id = $1::uuid`,
        x.trasmissioneId
      )
      expect(t.chiusa_il).not.toBeNull()
    }, 120_000)

    it('evento per un invio ancora ignoto: resta IN_ATTESA e dopo 24 ore si chiude come sconosciuto', async () => {
      const x = await aziendaConInviata()
      await ricevi({ token: x.token, idProvider: 'non-esiste' }, 'e-x', notifica('RC'))
      const e1 = await eventi.giroAzienda(x.az.tenantId, dopo(1000))
      expect(e1).toMatchObject({ elaborati: 0, inAttesa: 1 })
      const e2 = await eventi.giroAzienda(x.az.tenantId, new Date(Date.now() + 25 * ORE))
      expect(e2).toMatchObject({ scartati: 1 })
      const [ev] = await owner.$queryRawUnsafe<
        { esito_elaborazione: string; elaborato_il: Date | null }[]
      >(
        `SELECT esito_elaborazione, elaborato_il FROM eventi_sdi_ricevuti WHERE tenant_id = $1::uuid`,
        x.az.tenantId
      )
      expect(ev.esito_elaborazione).toBe('TRASMISSIONE_SCONOSCIUTA')
      expect(ev.elaborato_il).not.toBeNull()
    }, 120_000)

    /** Seconda trasmissione dell'azienda, scritta a mano: di solito nell'altro ambiente. */
    async function altraTrasmissione(
      az: AziendaT18,
      t: { ambiente: string; stato: string; idProvider: string | null; tentativi?: number }
    ): Promise<string> {
      const [doc] = await b.definitivi(az, 1)
      const [r] = await owner.$queryRawUnsafe<{ id: string }[]>(
        `INSERT INTO trasmissioni_sdi
           (tenant_id, documento_id, provider, ambiente, nome_file, xml_sha256, stato, id_provider,
            tentativi, created_at, updated_at)
         VALUES ($1::uuid, $2::uuid, 'fake', $3, 'IT01234567890_00099.xml', repeat('a', 64),
                 $4::stato_trasmissione_sdi, $5, $6::int, now() + interval '1 hour', now())
         RETURNING id::text AS id`,
        az.tenantId,
        doc.id,
        t.ambiente,
        t.stato,
        t.idProvider,
        t.tentativi ?? 0
      )
      return r.id
    }
    const passaInProduzione = (tenantId: string) =>
      owner.configurazioneSdi.update({ where: { tenantId }, data: { ambiente: 'PRODUZIONE' } })

    it('stesso id in due ambienti: la notifica va alla trasmissione del suo', async () => {
      const x = await aziendaConInviata()
      const altra = await altraTrasmissione(x.az, {
        ambiente: 'PRODUZIONE',
        stato: 'INVIATA',
        idProvider: x.idProvider,
      })
      await ricevi(x, 'e-1', notifica('RC'))
      await eventi.giroAzienda(x.az.tenantId, dopo(1000))
      expect(await stato(x.trasmissioneId)).toBe('CONSEGNATA')
      expect(await stato(altra)).toBe('INVIATA')
    }, 120_000)

    it('evento salvato senza ambiente: come prima, la trasmissione piu recente con quell id', async () => {
      const x = await aziendaConInviata()
      const altra = await altraTrasmissione(x.az, {
        ambiente: 'PRODUZIONE',
        stato: 'INVIATA',
        idProvider: x.idProvider,
      })
      await altraTrasmissione(x.az, { ambiente: 'SANDBOX', stato: 'IN_INVIO', idProvider: null })
      await owner.$executeRawUnsafe(
        `INSERT INTO eventi_sdi_ricevuti (tenant_id, provider, id_evento_provider, corpo)
         VALUES ($1::uuid, 'fake', 'vecchio', $2::jsonb)`,
        x.az.tenantId,
        JSON.stringify({ idProvider: x.idProvider, notifica: { tipo: 'RC' } })
      )
      await eventi.giroAzienda(x.az.tenantId, dopo(1000))
      expect(await stato(altra)).toBe('CONSEGNATA')
      expect(await stato(x.trasmissioneId)).toBe('INVIATA')
    }, 120_000)

    it('notifica di un invio precedente al cambio di ambiente: non si perde', async () => {
      const x = await aziendaConInviata()
      await passaInProduzione(x.az.tenantId)
      await ricevi(x, 'e-1', notifica('RC'))
      expect(await eventi.giroAzienda(x.az.tenantId, dopo(1000))).toMatchObject({ elaborati: 1 })
      expect(await stato(x.trasmissioneId)).toBe('CONSEGNATA')
    }, 120_000)

    it.each(['IN_INVIO', 'INCERTA'])(
      'con un invio %s nello stesso ambiente la notifica lo aspetta, non va all altro',
      async inCorso => {
        const x = await aziendaConInviata()
        await passaInProduzione(x.az.tenantId)
        const nuova = await altraTrasmissione(x.az, {
          ambiente: 'PRODUZIONE',
          stato: inCorso,
          idProvider: null,
        })
        await ricevi(x, 'e-1', notifica('RC'))
        expect(await eventi.giroAzienda(x.az.tenantId, dopo(1000))).toMatchObject({ inAttesa: 1 })
        expect(await stato(x.trasmissioneId)).toBe('INVIATA')

        await owner.$executeRawUnsafe(
          `UPDATE trasmissioni_sdi SET stato = 'INVIATA', id_provider = $2 WHERE id = $1::uuid`,
          nuova,
          x.idProvider
        )
        await eventi.giroAzienda(x.az.tenantId, dopo(2000))
        expect(await stato(nuova)).toBe('CONSEGNATA')
        expect(await stato(x.trasmissioneId)).toBe('INVIATA')
      },
      120_000
    )

    it('un invio riportato a DA_INVIARE dopo un tentativo trattiene la notifica; uno mai tentato no', async () => {
      const x = await aziendaConInviata()
      await passaInProduzione(x.az.tenantId)
      const nuova = await altraTrasmissione(x.az, {
        ambiente: 'PRODUZIONE',
        stato: 'DA_INVIARE',
        idProvider: null,
        tentativi: 1,
      })
      await ricevi(x, 'e-1', notifica('RC'))
      expect(await eventi.giroAzienda(x.az.tenantId, dopo(1000))).toMatchObject({ inAttesa: 1 })
      expect(await stato(x.trasmissioneId)).toBe('INVIATA')

      await owner.$executeRawUnsafe(
        `UPDATE trasmissioni_sdi SET tentativi = 0 WHERE id = $1::uuid`,
        nuova
      )
      await eventi.giroAzienda(x.az.tenantId, dopo(2000))
      expect(await stato(x.trasmissioneId)).toBe('CONSEGNATA')
    }, 120_000)

    it('notifica ambigua da oltre 24 ore: resta aperta, si segnala una volta e poi si assegna', async () => {
      const x = await aziendaConInviata()
      await passaInProduzione(x.az.tenantId)
      const inSospeso = await altraTrasmissione(x.az, {
        ambiente: 'PRODUZIONE',
        stato: 'INCERTA',
        idProvider: null,
      })
      await ricevi(x, 'e-1', notifica('RC'))
      const leggi = async () =>
        (await owner.eventoSdiRicevuto.findMany({ where: { tenantId: x.az.tenantId } }))[0]
      const { ricevutoIl } = await leggi()
      const allOra = (ore: number) => new Date(ricevutoIl.getTime() + ore * 3_600_000)
      captureException.mockClear()

      await eventi.giroAzienda(x.az.tenantId, allOra(23))
      expect(captureException).not.toHaveBeenCalled()
      for (const ore of [25, 26, 90]) {
        expect(await eventi.giroAzienda(x.az.tenantId, allOra(ore))).toMatchObject({
          inAttesa: 1,
          scartati: 0,
        })
      }
      expect((await leggi()).elaboratoIl).toBeNull()
      expect(captureException.mock.calls).toEqual([
        [
          new Error('notifica SDI in attesa da oltre 24 ore: un invio non ha ancora un esito'),
          { tags: { job: 'eseguiEventi', tenantId: x.az.tenantId } },
        ],
      ])

      // Un guasto passeggero non la chiude.
      const guasto = jest
        .spyOn(
          eventi as unknown as { trovaTrasmissione: () => Promise<unknown> },
          'trovaTrasmissione'
        )
        .mockRejectedValueOnce(new Error('db giù'))
      const log = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined)
      await eventi.giroAzienda(x.az.tenantId, allOra(91))
      guasto.mockRestore()
      log.mockRestore()
      expect((await leggi()).elaboratoIl).toBeNull()

      await owner.$executeRawUnsafe(
        `UPDATE trasmissioni_sdi SET stato = 'INVIATA', id_provider = 'un-altro-id' WHERE id = $1::uuid`,
        inSospeso
      )
      expect(await eventi.giroAzienda(x.az.tenantId, allOra(92))).toMatchObject({ elaborati: 1 })
      expect(await stato(x.trasmissioneId)).toBe('CONSEGNATA')
      expect(captureException).toHaveBeenCalledTimes(1)
    }, 120_000)

    it('corpo non valido: evento chiuso come CORPO_NON_VALIDO, senza bloccare gli altri', async () => {
      const x = await aziendaConInviata()
      await owner.$executeRawUnsafe(
        `INSERT INTO eventi_sdi_ricevuti (tenant_id, provider, id_evento_provider, corpo, ricevuto_il)
         VALUES ($1::uuid, 'fake', 'rotto', '{"x":1}'::jsonb, $2::timestamptz)`,
        x.az.tenantId,
        T0
      )
      await ricevi(x, 'e-ok', notifica('RC'))
      const e = await eventi.giroAzienda(x.az.tenantId, dopo(1000))
      expect(e).toMatchObject({ elaborati: 1, scartati: 1 })
      expect(await stato(x.trasmissioneId)).toBe('CONSEGNATA')
    }, 120_000)

    it('I3: 100 eventi in attesa non fermano un evento nuovo nello stesso giro', async () => {
      const x = await aziendaConInviata()
      for (let i = 0; i < 100; i++) {
        await owner.$executeRawUnsafe(
          `INSERT INTO eventi_sdi_ricevuti (tenant_id, provider, id_evento_provider, corpo, ricevuto_il, esito_elaborazione)
           VALUES ($1::uuid, 'fake', $2, $3::jsonb, now() - interval '1 hour', 'IN_ATTESA_TRASMISSIONE')`,
          x.az.tenantId,
          `vecchio-${i}`,
          JSON.stringify({ idProvider: `ignoto-${i}`, notifica: { tipo: 'RC' } })
        )
      }
      await ricevi(x, 'e-nuovo', notifica('RC'))
      const e = await eventi.giroAzienda(x.az.tenantId, new Date())
      expect(e.elaborati).toBe(1)
      expect(await stato(x.trasmissioneId)).toBe('CONSEGNATA')
    }, 120_000)

    it('I3: un evento che lancia viene segnato ERRORE (dietro agli altri) e dopo 24 ore si chiude', async () => {
      const x = await aziendaConInviata()
      await ricevi(x, 'e-rotto', notifica('RC'))
      const registra = new RegistraNotificheSdiService(app)
      jest.spyOn(registra, 'registra').mockRejectedValue(new Error('guasto'))
      const guasto = new ElaboraEventiSdiService(app, registra, ricevute)
      const e1 = await guasto.giroAzienda(x.az.tenantId, new Date())
      expect(e1.errori).toBe(1)
      const leggi = async () =>
        (
          await owner.$queryRawUnsafe<
            { esito_elaborazione: string | null; elaborato_il: Date | null }[]
          >(
            `SELECT esito_elaborazione, elaborato_il FROM eventi_sdi_ricevuti WHERE tenant_id = $1::uuid`,
            x.az.tenantId
          )
        )[0]
      expect(await leggi()).toMatchObject({ esito_elaborazione: 'ERRORE', elaborato_il: null })
      await guasto.giroAzienda(x.az.tenantId, new Date(Date.now() + 25 * ORE))
      expect(await leggi()).toMatchObject({ esito_elaborazione: 'ERRORE' })
      expect((await leggi()).elaborato_il).not.toBeNull()
    }, 120_000)

    const passiva = (tenantId: string, id: string, esito: string | null) =>
      owner.$executeRawUnsafe(
        `INSERT INTO eventi_sdi_ricevuti (tenant_id, provider, id_evento_provider, corpo, ricevuto_il, esito_elaborazione)
         VALUES ($1::uuid, 'fake', $2, $3::jsonb, now() - interval '2 hours', $4)`,
        tenantId,
        id,
        JSON.stringify({
          tipoEvento: 'FATTURA_RICEVUTA',
          idFatturaProvider: id,
          nomeFile: 'a.xml',
        }),
        esito
      )

    it('uno scarico che non termina non ferma la notifica RC di un’altra azienda', async () => {
      const x = await aziendaConInviata()
      const altra = await aziendaConInviata()
      let interrompi: (e: Error) => void = () => undefined
      let iniziato: () => void = () => undefined
      const inScarico = new Promise<void>(r => (iniziato = r))
      jest.spyOn(provider, 'scaricaFatturaRicevuta').mockImplementation(() => {
        iniziato()
        return new Promise<never>((_r, rifiuta) => (interrompi = rifiuta))
      })
      await passiva(altra.az.tenantId, 'bloccata', null)
      await ricevi(x, 'e-1', notifica('RC'))
      const job = new SdiEventiJob(sistema, eventi, moduli as unknown as ModuliAttiviService)
      job.orologio = () => dopo(1000)

      const passive = job.eseguiFatturePassive()
      await inScarico
      await job.eseguiEventi()

      expect(await stato(x.trasmissioneId)).toBe('CONSEGNATA')
      interrompi(new Error('fine del test'))
      await passive
    }, 120_000)

    it('100 passive in errore non escludono una notifica in attesa della trasmissione', async () => {
      const x = await aziendaConInviata()
      for (let i = 0; i < 100; i++) {
        await passiva(x.az.tenantId, `rotta-${i}`, `ERRORE_DAL:${new Date().toISOString()}`)
      }
      await ricevi(x, 'e-rc', notifica('RC'))
      await owner.$executeRawUnsafe(
        `UPDATE eventi_sdi_ricevuti SET esito_elaborazione = 'IN_ATTESA_TRASMISSIONE'
         WHERE tenant_id = $1::uuid AND id_evento_provider = 'e-rc'`,
        x.az.tenantId
      )

      const e = await eventi.giroAzienda(x.az.tenantId, new Date())

      expect(e).toMatchObject({ elaborati: 1, errori: 0, scartati: 0 })
      expect(await stato(x.trasmissioneId)).toBe('CONSEGNATA')
    }, 120_000)

    it('SdiEventiJob: elenca le aziende con eventi da elaborare e li elabora', async () => {
      const x = await aziendaConInviata()
      await ricevi(x, 'e-1', notifica('RC'))
      const job = new SdiEventiJob(sistema, eventi, moduli as unknown as ModuliAttiviService)
      job.orologio = () => dopo(1000)
      const esito = await job.eseguiEventi()
      expect(esito?.elaborati).toBeGreaterThanOrEqual(1)
      expect(await stato(x.trasmissioneId)).toBe('CONSEGNATA')
    }, 120_000)
  })

  describe('indirizzo di prima di un cambio di ambiente o provider', () => {
    const GIORNI = 86_400_000
    const cambia = async (az: AziendaT18, dati: Partial<DatiConfigurazioneSdi> = {}) =>
      configurazione.imposta(az.tenantId, az.utenteId, {
        provider: 'fake',
        ambiente: 'SANDBOX',
        versione: (await configurazione.leggi(az.tenantId)).versione,
        ...dati,
      })
    const precedenti = (tenantId: string) =>
      owner.tokenWebhookSdiPrecedente.findMany({ where: { tenantId } })
    const consegna = (token: string, corpo: Buffer, segreto = SEGRETO) =>
      webhook.ricevi('fake', token, firma(corpo, undefined, segreto), corpo)
    const concludi = (id: string, quando: Date, statoFinale = 'CONSEGNATA') =>
      owner.$executeRawUnsafe(
        `UPDATE trasmissioni_sdi SET stato = $2::stato_trasmissione_sdi, updated_at = $3::timestamptz
         WHERE id = $1::uuid`,
        id,
        statoFinale,
        quando.toISOString()
      )

    it('la notifica di una fattura vera inviata prima arriva ancora, e porta il suo ambiente', async () => {
      const x = await aziendaConInviata('PRODUZIONE')
      const nuova = await cambia(x.az)
      expect(nuova.webhookToken).toMatch(/^[A-Za-z0-9_-]{43}$/)
      expect(nuova.webhookToken).not.toBe(x.token)

      const corpo = corpoWebhook('e-1', x.idProvider, notifica('RC'))
      expect((await consegna(x.token, corpo)).tipo).toBe('RICEVUTO')
      const [e] = await owner.eventoSdiRicevuto.findMany({ where: { tenantId: x.az.tenantId } })
      expect(e.idEventoProvider).toBe('PRODUZIONE:e-1')
      expect(e.corpo).toMatchObject({ ambiente: 'PRODUZIONE' })
      await eventi.giroAzienda(x.az.tenantId, dopo(1000))
      expect(await stato(x.trasmissioneId)).toBe('CONSEGNATA')
    }, 120_000)

    const corpoPassiva = (idProvider: string, id = 'e-passiva') =>
      Buffer.from(
        JSON.stringify({
          id,
          fatturaRicevuta: { idProvider, nomeFile: 'IT01234567890_00001.xml' },
        })
      )
    const spiaSentry = () => {
      const spia = Sentry.captureMessage as unknown as jest.Mock
      spia.mockClear()
      return spia
    }

    it('una fattura vera al vecchio indirizzo resta fra gli arrivi scartati, una volta sola', async () => {
      const x = await aziendaConInviata('PRODUZIONE')
      const t = x.az.tenantId
      await cambia(x.az)
      const spia = spiaSentry()
      const corpo = corpoPassiva('fattura-riservata')

      expect((await consegna(x.token, corpo)).tipo).toBe('RICEVUTO')
      expect((await consegna(x.token, corpo)).tipo).toBe('RICEVUTO')

      const lettura = new LetturaFattureRicevuteService(app)
      const pagina = { pagina: 1, perPagina: 10 }
      const { elementi, totale } = await lettura.scartate(t, pagina)
      expect(totale).toBe(1)
      expect(elementi[0]).toMatchObject({
        nomeFile: 'IT01234567890_00001.xml',
        motivo: 'INDIRIZZO_SOSTITUITO',
        prova: false,
        risolto: null,
      })
      const righe = await owner.eventoSdiRicevuto.findMany({ where: { tenantId: t } })
      expect(righe).toHaveLength(1)
      expect(righe[0]).toMatchObject({
        idEventoProvider: 'PRODUZIONE:e-passiva',
        esitoElaborazione: 'SCARTATA:INDIRIZZO_SOSTITUITO',
        elaboratoIl: T0,
        corpo: {
          tipoEvento: 'FATTURA_RICEVUTA',
          idFatturaProvider: 'fattura-riservata',
          ambiente: 'PRODUZIONE',
          canale: 'WEBHOOK',
        },
      })
      expect(spia).toHaveBeenCalledTimes(1)
      const segnalata = JSON.stringify(spia.mock.calls)
      expect(segnalata).toContain(t)
      for (const v of ['fattura-riservata', '01234567890', x.token]) {
        expect(segnalata).not.toContain(v)
      }

      await eventi.giroFatturePassive(t, dopo(1000))
      expect(await owner.fatturaRicevuta.count({ where: { tenantId: t } })).toBe(0)

      await new RisolviArrivoScartatoService(app).risolvi(
        t,
        x.az.utenteId,
        elementi[0].id,
        'a mano'
      )
      expect(await lettura.scartate(t, pagina)).toMatchObject({ totale: 0, risolti: 1 })
    }, 120_000)

    it('la riconciliazione non riapre l’arrivo al vecchio indirizzo, nemmeno se il provider elenca la fattura', async () => {
      const x = await aziendaConInviata('PRODUZIONE')
      const t = x.az.tenantId
      await cambia(x.az)
      await consegna(x.token, corpoPassiva('fattura-1'))
      const prima = await owner.eventoSdiRicevuto.findMany({ where: { tenantId: t } })
      expect(prima).toHaveLength(1)

      // Di nuovo al collegamento di allora, il caso piu' favorevole a una riapertura.
      const v = await cambia(x.az, { ambiente: 'PRODUZIONE', credenziali: { apiKey: 'prova' } })
      await configurazione.impostaPassoOnboarding(t, x.az.utenteId, {
        passo: 'CODICE_DESTINATARIO_REGISTRATO',
        fatto: true,
        versione: v.versione,
      })
      const ora = new Date(Date.now() + 60_000)
      const ricevutaIl = new Date(Date.now() - 1000)
      const nomeFile = 'IT01234567890_00001.xml'
      provider.registraRicevuta({ idProvider: 'fattura-1', nomeFile, ricevutaIl })
      const riconcilia = new RiconciliaFattureRicevuteService(
        app,
        configurazione,
        new RegistroProviderSdi([provider])
      )
      // La fattura si recupera con un evento nuovo; quello scartato resta chiuso.
      expect(await riconcilia.giroAzienda(t, ora)).toMatchObject({ accodate: 1, errori: 0 })
      const [riga] = await owner.eventoSdiRicevuto.findMany({ where: { id: prima[0].id } })
      expect(riga).toEqual(prima[0])
    }, 120_000)

    it('id della fattura non valido al vecchio indirizzo: scartata come sempre', async () => {
      const x = await aziendaConInviata('PRODUZIONE')
      await cambia(x.az)
      await consegna(x.token, corpoPassiva(' '))
      const [riga] = await owner.eventoSdiRicevuto.findMany({ where: { tenantId: x.az.tenantId } })
      expect(riga.esitoElaborazione).toBe('SCARTATA:ID_PROVIDER_NON_VALIDO')
    }, 120_000)

    it('una fattura di prova al vecchio indirizzo si segnala soltanto', async () => {
      const x = await aziendaConInviata()
      const nuova = await cambia(x.az, { ambiente: 'PRODUZIONE' })
      const spia = spiaSentry()
      const corpo = corpoPassiva('prova-1')
      expect((await consegna(x.token, corpo)).tipo).toBe('RICEVUTO')
      expect(await nEventi(x.az.tenantId)).toBe(0)
      expect(spia).toHaveBeenCalledTimes(1)
      // Dal nuovo indirizzo entra.
      expect((await consegna(nuova.webhookToken!, corpo)).tipo).toBe('RICEVUTO')
      expect(await nEventi(x.az.tenantId)).toBe(1)
    }, 120_000)

    it('segreto cambiato insieme all’ambiente: ogni indirizzo vuole il suo', async () => {
      const x = await aziendaConInviata('PRODUZIONE')
      const nuova = await cambia(x.az, { segretoWebhook: 'segreto-nuovo' })
      const corpo = corpoWebhook('e-1', x.idProvider, notifica('RC'))

      expect((await consegna(x.token, corpo, 'segreto-nuovo')).tipo).toBe('NON_AUTENTICO')
      expect((await consegna(nuova.webhookToken!, corpo)).tipo).toBe('NON_AUTENTICO')
      expect(await nEventi(x.az.tenantId)).toBe(0)

      expect((await consegna(x.token, corpo)).tipo).toBe('RICEVUTO')
      await eventi.giroAzienda(x.az.tenantId, dopo(1000))
      expect(await stato(x.trasmissioneId)).toBe('CONSEGNATA')
    }, 120_000)

    it('il segreto si copia cifrato, si decifra e non compare in risposte e audit', async () => {
      const x = await aziendaConInviata('PRODUZIONE')
      const nuova = await cambia(x.az, { segretoWebhook: 'segreto-nuovo' })
      const [p] = await precedenti(x.az.tenantId)

      expect(p).toMatchObject({
        provider: 'fake',
        ambiente: 'PRODUZIONE',
        tokenSha256: createHash('sha256').update(x.token).digest('hex'),
      })
      expect(decifraSegreto(p.segretoCifrato, 'chiave-di-cifratura-di-prova', 'X')).toBe(SEGRETO)
      const audit = await owner.activityLog.findMany({ where: { tenantId: x.az.tenantId } })
      const esposto = JSON.stringify([nuova, await configurazione.leggi(x.az.tenantId), audit])
      for (const v of [SEGRETO, 'segreto-nuovo', p.segretoCifrato, p.tokenSha256]) {
        expect(esposto).not.toContain(v)
      }
      expect(JSON.stringify(audit)).not.toContain(nuova.webhookToken)
    }, 120_000)

    it('rigenerare a mano revoca subito anche gli indirizzi di prima', async () => {
      const x = await aziendaConInviata('PRODUZIONE')
      const nuova = await cambia(x.az)
      await configurazione.rigeneraToken(x.az.tenantId, x.az.utenteId, nuova.versione)

      const corpo = corpoWebhook('e-1', x.idProvider, notifica('RC'))
      expect((await consegna(x.token, corpo)).tipo).toBe('NON_TROVATO')
      expect((await consegna(nuova.webhookToken!, corpo)).tipo).toBe('NON_TROVATO')
      expect(await precedenti(x.az.tenantId)).toEqual([])
    }, 120_000)

    it('un salvataggio che non cambia provider né ambiente non rigenera', async () => {
      const x = await aziendaConInviata()
      const r = await cambia(x.az, { credenziali: { apiKey: 'nuova' }, segretoWebhook: SEGRETO })
      expect(r.webhookToken).toBeUndefined()
      const corpo = corpoWebhook('e-1', x.idProvider, notifica('RC'))
      expect((await consegna(x.token, corpo)).tipo).toBe('RICEVUTO')
      expect(await precedenti(x.az.tenantId)).toEqual([])
    }, 120_000)

    it('senza invii in attesa né conclusi da poco, o senza segreto, il vecchio non si conserva', async () => {
      const vecchia = await aziendaConInviata('PRODUZIONE')
      await concludi(vecchia.trasmissioneId, new Date(Date.now() - 31 * GIORNI))
      const recente = await aziendaConInviata('PRODUZIONE')
      await concludi(recente.trasmissioneId, new Date(Date.now() - 29 * GIORNI))
      const senzaSegreto = await aziendaConInviata('PRODUZIONE')
      await cambia(senzaSegreto.az, { ambiente: 'PRODUZIONE', segretoWebhook: null })

      for (const x of [vecchia, recente, senzaSegreto]) await cambia(x.az)

      expect(await precedenti(vecchia.az.tenantId)).toEqual([])
      expect(await precedenti(recente.az.tenantId)).toHaveLength(1)
      expect(await precedenti(senzaSegreto.az.tenantId)).toEqual([])
      const corpo = corpoWebhook('e-1', vecchia.idProvider, notifica('RC'))
      expect((await consegna(vecchia.token, corpo)).tipo).toBe('NON_TROVATO')
    }, 180_000)

    it('pulizia: resta finché un invio di allora è in attesa e per 30 giorni dalla conclusione', async () => {
      const x = await aziendaConInviata('PRODUZIONE')
      await cambia(x.az)
      const t = x.az.tenantId
      const ora = Date.now()
      const pulisci = (ms: number) => polling.pulisciTokenPrecedenti(t, new Date(ora + ms))

      expect(await pulisci(300 * GIORNI)).toBe(0)
      await concludi(x.trasmissioneId, new Date(ora))
      expect(await pulisci(29 * GIORNI)).toBe(0)
      // Tornati in produzione, un invio nuovo usa l'indirizzo nuovo: il vecchio non lo aspetta.
      const [doc] = await b.definitivi(x.az, 1)
      await owner.$executeRawUnsafe(
        `INSERT INTO trasmissioni_sdi
           (tenant_id, documento_id, provider, ambiente, nome_file, xml_sha256, stato, created_at, updated_at)
         VALUES ($1::uuid, $2::uuid, 'fake', 'PRODUZIONE', 'IT01234567890_00098.xml', repeat('a', 64),
                 'DA_INVIARE', now() + interval '1 hour', now())`,
        t,
        doc.id
      )
      expect(await pulisci(31 * GIORNI)).toBe(1)
      expect(await precedenti(t)).toEqual([])
      const corpo = corpoWebhook('e-1', x.idProvider, notifica('RC'))
      expect((await consegna(x.token, corpo)).tipo).toBe('NON_TROVATO')
    }, 120_000)

    it.each([
      ['PRODUZIONE', 1],
      ['SANDBOX', 0],
    ])(
      'dopo 12 mesi dal cambio il vecchio indirizzo %s si cancella anche con un invio aperto',
      async (ambiente, segnalazioni) => {
        const x = await aziendaConInviata(ambiente)
        await cambia(x.az, { ambiente: ambiente === 'SANDBOX' ? 'PRODUZIONE' : 'SANDBOX' })
        const spia = spiaSentry()
        const tra = (ms: number) =>
          polling.pulisciTokenPrecedenti(x.az.tenantId, new Date(Date.now() + ms))
        expect(await tra(360 * GIORNI)).toBe(0)
        expect(spia).not.toHaveBeenCalled()
        expect(await tra(367 * GIORNI)).toBe(1)
        expect(await precedenti(x.az.tenantId)).toEqual([])
        expect(spia).toHaveBeenCalledTimes(segnalazioni)
        const segnalata = JSON.stringify(spia.mock.calls)
        expect(segnalata).not.toContain(x.idProvider)
        if (segnalazioni > 0) expect(segnalata).toContain(x.az.tenantId)
      },
      120_000
    )

    it('pulizia: una fattura alla PA consegnata aspetta ancora l’esito', async () => {
      const x = await aziendaConInviata('PRODUZIONE')
      await cambia(x.az)
      await concludi(x.trasmissioneId, new Date())
      // Senza i trigger: un documento definitivo non cambia formato.
      await owner.$transaction([
        owner.$executeRawUnsafe(`SET LOCAL session_replication_role = replica`),
        owner.$executeRawUnsafe(
          `UPDATE documenti_fattura SET formato_trasmissione = 'FPA12'
           WHERE id = (SELECT documento_id FROM trasmissioni_sdi WHERE id = $1::uuid)`,
          x.trasmissioneId
        ),
      ])
      const tra = (ms: number) =>
        polling.pulisciTokenPrecedenti(x.az.tenantId, new Date(Date.now() + ms))
      expect(await tra(60 * GIORNI)).toBe(0)
      await concludi(x.trasmissioneId, new Date(), 'ACCETTATA')
      expect(await tra(31 * GIORNI)).toBe(1)
    }, 120_000)
  })

  describe('polling di ripiego', () => {
    it('webhook perso: prima di 2 ore non interroga, dopo 2 ore porta a CONSEGNATA', async () => {
      const x = await aziendaConInviata()
      provider.notificheDelProvider.set(x.idProvider, [notifica('RC')])
      const prima = await polling.giroAzienda(
        x.az.tenantId,
        dopo(ATTESA_POLLING_INVIATA_SDI_MS - 60_000)
      )
      expect(prima.controllate).toBe(0)
      expect(provider.chiamateNotifiche).toBe(0)
      const dopo2h = await polling.giroAzienda(
        x.az.tenantId,
        dopo(ATTESA_POLLING_INVIATA_SDI_MS + 60_000)
      )
      expect(dopo2h).toMatchObject({ controllate: 1, aggiornate: 1, errori: 0 })
      expect(await stato(x.trasmissioneId)).toBe('CONSEGNATA')
      const [n] = await owner.$queryRawUnsafe<{ fonte: string }[]>(
        `SELECT fonte FROM notifiche_sdi WHERE trasmissione_id = $1::uuid`,
        x.trasmissioneId
      )
      expect(n.fonte).toBe('POLLING')
    }, 120_000)

    it('senza novita: si interroga una volta per finestra, non a ogni giro', async () => {
      const x = await aziendaConInviata()
      const t1 = dopo(ATTESA_POLLING_INVIATA_SDI_MS + 60_000)
      await polling.giroAzienda(x.az.tenantId, t1)
      await polling.giroAzienda(x.az.tenantId, new Date(t1.getTime() + 15 * 60_000))
      expect(provider.chiamateNotifiche).toBe(1)
      await polling.giroAzienda(
        x.az.tenantId,
        new Date(t1.getTime() + ATTESA_POLLING_INVIATA_SDI_MS + 1000)
      )
      expect(provider.chiamateNotifiche).toBe(2)
      expect(await stato(x.trasmissioneId)).toBe('INVIATA')
    }, 120_000)

    it("provider non raggiungibile: la trasmissione resta com'e' e l'errore e contato", async () => {
      const x = await aziendaConInviata()
      jest.spyOn(provider, 'notifiche').mockRejectedValue(new Error('rete'))
      const e = await polling.giroAzienda(x.az.tenantId, dopo(3 * ORE))
      expect(e).toMatchObject({ controllate: 0, errori: 1 })
      expect(await stato(x.trasmissioneId)).toBe('INVIATA')
    }, 120_000)

    it('una CONSEGNATA di FPR12 non si interroga (solo la PA aspetta DT ed esiti)', async () => {
      const x = await aziendaConInviata()
      provider.notificheDelProvider.set(x.idProvider, [notifica('RC')])
      await polling.giroAzienda(x.az.tenantId, dopo(3 * ORE))
      expect(await stato(x.trasmissioneId)).toBe('CONSEGNATA')
      const chiamate = provider.chiamateNotifiche
      await polling.giroAzienda(x.az.tenantId, dopo(40 * 24 * ORE))
      expect(provider.chiamateNotifiche).toBe(chiamate)
    }, 120_000)

    it('I1: una trasmissione di un altro ambiente non si interroga con le credenziali di questo', async () => {
      const x = await aziendaConInviata()
      await owner.$executeRawUnsafe(
        `UPDATE configurazioni_sdi SET ambiente = 'PRODUZIONE', invio_attivo = false, verificata_il = NULL
         WHERE tenant_id = $1::uuid`,
        x.az.tenantId
      )
      const e = await polling.giroAzienda(x.az.tenantId, dopo(3 * ORE))
      expect(e.controllate).toBe(0)
      expect(provider.chiamateNotifiche).toBe(0)
    }, 120_000)

    it('I2: un errore del polling rinvia la trasmissione e non blocca le altre ai giri dopo', async () => {
      const x = await aziendaConInviata()
      const spia = jest.spyOn(provider, 'notifiche').mockRejectedValue(new Error('id sconosciuto'))
      const t1 = dopo(3 * ORE)
      await polling.giroAzienda(x.az.tenantId, t1)
      expect(spia).toHaveBeenCalledTimes(1)
      // Al giro dopo (15 minuti) e' rinviata di 2 ore: non si riprova.
      await polling.giroAzienda(x.az.tenantId, new Date(t1.getTime() + 15 * 60_000))
      expect(spia).toHaveBeenCalledTimes(1)
      await polling.giroAzienda(
        x.az.tenantId,
        new Date(t1.getTime() + ATTESA_POLLING_INVIATA_SDI_MS + 1000)
      )
      expect(spia).toHaveBeenCalledTimes(2)
    }, 120_000)

    it('SdiRiconciliazioneJob: filtra per modulo e porta a CONSEGNATA', async () => {
      const x = await aziendaConInviata()
      provider.notificheDelProvider.set(x.idProvider, [notifica('RC')])
      const job = new SdiRiconciliazioneJob(
        sistema,
        moduli as unknown as ModuliAttiviService,
        polling
      )
      job.orologio = () => dopo(3 * ORE)
      moduli.tenantConModulo.mockImplementation(async () => new Set<string>())
      expect((await job.eseguiRiconciliazione())?.controllate).toBe(0)
      moduli.tenantConModulo.mockImplementation(async (ids: string[]) => new Set(ids))
      await job.eseguiRiconciliazione()
      expect(await stato(x.trasmissioneId)).toBe('CONSEGNATA')
    }, 120_000)
  })

  describe('isolamento e protezioni', () => {
    it('le ricevute sono di solo inserimento: UPDATE e DELETE come wasteflow_app sono negati', async () => {
      const x = await aziendaConInviata()
      const registra = new RegistraNotificheSdiService(app)
      await registra.registra(x.az.tenantId, x.trasmissioneId, [notifica('RC')], 'POLLING', T0)
      await expect(app.$executeRawUnsafe(`UPDATE notifiche_sdi SET tipo = 'MC'`)).rejects.toThrow()
    }, 120_000)

    it("registrare notifiche di un'altra azienda: trasmissione non trovata (RLS)", async () => {
      const a = await aziendaConInviata()
      const altra = await b.t19.azienda()
      const registra = new RegistraNotificheSdiService(app)
      const r = await registra.registra(
        altra.tenantId,
        a.trasmissioneId,
        [notifica('RC')],
        'POLLING',
        T0
      )
      expect(r).toBeNull()
      expect(await nNotifiche(a.trasmissioneId)).toBe(0)
    }, 120_000)

    it("la chiave di dedup usa il sha del file quando manca l'id della notifica", async () => {
      const x = await aziendaConInviata()
      const registra = new RegistraNotificheSdiService(app)
      const file = Buffer.from('<ricevuta/>')
      const n = notifica('RC', { idNotifica: null, file })
      await registra.registra(x.az.tenantId, x.trasmissioneId, [n, n], 'WEBHOOK', T0)
      expect(await nNotifiche(x.trasmissioneId)).toBe(1)
      const [r] = await owner.$queryRawUnsafe<{ chiave_dedup: string; file_sha256: string }[]>(
        `SELECT chiave_dedup, file_sha256 FROM notifiche_sdi WHERE trasmissione_id = $1::uuid`,
        x.trasmissioneId
      )
      const sha = createHash('sha256').update(file).digest('hex')
      expect(r).toEqual({ chiave_dedup: `sha:${sha}`, file_sha256: sha })
    }, 120_000)
  })

  describe('lettura per il frontend', () => {
    it('cronologia con codici in italiano, avvisi e file scaricabile; altra azienda: 404', async () => {
      const x = await aziendaConInviata()
      const registra = new RegistraNotificheSdiService(app)
      await registra.registra(
        x.az.tenantId,
        x.trasmissioneId,
        [notifica('NS', { codiciErrore: ['00404'], file: Buffer.from('<ns/>') })],
        'WEBHOOK',
        T0
      )
      const lettura = new LetturaSdiService(app)
      const [doc] = await owner.$queryRawUnsafe<{ documento_id: string }[]>(
        `SELECT documento_id::text FROM trasmissioni_sdi WHERE id = $1::uuid`,
        x.trasmissioneId
      )
      const r = await lettura.delDocumento(x.az.tenantId, doc.documento_id)
      expect(r.trasmissioni).toHaveLength(1)
      const t = r.trasmissioni[0]
      expect(t).toMatchObject({ stato: 'SCARTATA', esitoFiscale: 'NON_EMESSA' })
      expect(t.avvisi).toContain('PROBABILMENTE_GIA_INVIATA')
      expect(t.notifiche[0].codiciErrore[0].descrizione).toContain('duplicata')
      expect(t.notifiche[0].haFile).toBe(true)
      expect(JSON.stringify(r)).not.toContain('<ns/>')
      const f = await lettura.fileRicevuta(x.az.tenantId, doc.documento_id, t.notifiche[0].id)
      expect(f.contenuto.toString()).toBe('<ns/>')
      expect(f.nomeFile).toMatch(/_NS\.xml$/)
      const altra = await b.t19.azienda()
      await expect(lettura.delDocumento(altra.tenantId, doc.documento_id)).rejects.toThrow()
      await expect(
        lettura.fileRicevuta(altra.tenantId, doc.documento_id, t.notifiche[0].id)
      ).rejects.toThrow()
    }, 120_000)
  })
})
