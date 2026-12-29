/**
 * Lock degli eventi Stripe contro un Postgres reale: due istanze del backend (due client), Stripe finto.
 * Il proprietario prepara e pulisce solo le aziende create qui, per id.
 *
 * Eseguire con `npm run test:postgres`.
 */
import { randomUUID } from 'node:crypto'
import { ConfigService } from '@nestjs/config'
import { PrismaClient, SubscriptionStatus, SubscriptionTier } from '@prisma/client'
import { BillingService } from './billing.service'
import { ContrattoGruppoService } from './contratto-gruppo.service'
import { eDatabaseDiTestLocale } from '../../test-support/database-di-test'
import { cancellaAziendeDiProva } from '../../test-support/cancella-azienda-di-prova'

const url =
  process.env.DATABASE_URL ??
  'postgresql://wasteflow:wasteflow_ci@127.0.0.1:55432/wasteflow_ci?schema=public'

describe('Eventi Stripe in parallelo (Postgres reale)', () => {
  const clienti = [
    new PrismaClient({ datasourceUrl: url }),
    new PrismaClient({ datasourceUrl: url }),
  ]
  const [owner] = clienti
  const creati: string[] = []
  const suStripe: Record<string, string> = {}
  const abbonamento = jest.fn()
  const abbonamentoVivo = jest.fn()
  const stripe = {
    isEnabled: true,
    abbonamento,
    abbonamentoVivo,
    scadiCheckoutAperti: async () => undefined,
    getOrCreateCustomer: async (_id: string, dati: { stripeCustomerId: string }) =>
      dati.stripeCustomerId,
  }
  const config = {
    get: (nome: string) => (nome === 'STRIPE_PRICE_ID_ENTERPRISE' ? 'price_e' : undefined),
  } as unknown as ConfigService
  const [istanzaA, istanzaB] = clienti.map(
    c =>
      new BillingService(
        c as never,
        stripe as never,
        config,
        new ContrattoGruppoService(c as never)
      )
  )

  const daStripe = (id: string) => ({
    id,
    status: suStripe[id],
    metadata: {},
    current_period_end: 1_800_000_000,
    items: { data: [{ price: { id: 'price_e' } }] },
  })
  const fallito = (sub: string) =>
    ({
      id: `evt_${randomUUID()}`,
      type: 'invoice.payment_failed',
      data: { object: { customer: `cus_${sub}`, subscription: sub } },
    }) as never
  const stato = async (id: string) =>
    (await owner.tenant.findUniqueOrThrow({ where: { id } })).subscriptionStatus

  async function crea(registrato = true) {
    const sub = `sub_${randomUUID()}`
    const { id } = await owner.tenant.create({
      data: {
        partitaIva: randomUUID().replace(/-/g, '').slice(0, 11),
        ragioneSociale: 'Azienda di prova lock',
        country: 'IT',
        subscriptionTier: registrato ? SubscriptionTier.ENTERPRISE : SubscriptionTier.TRIAL,
        subscriptionStatus: registrato ? SubscriptionStatus.ACTIVE : SubscriptionStatus.TRIAL,
        stripeCustomerId: `cus_${sub}`,
        stripeSubscriptionId: registrato ? sub : null,
      },
    })
    creati.push(id)
    suStripe[sub] = 'active'
    return { id, sub }
  }

  /** La prima lettura di `sub` fotografa lo stato e resta ferma finche' non si chiama `sblocca`. */
  function fermaLaPrimaLettura(sub: string) {
    let sblocca!: () => void
    const attesa = new Promise<void>(r => (sblocca = r))
    let segnala!: () => void
    const letto = new Promise<void>(r => (segnala = r))
    let prima = true
    abbonamento.mockImplementation(async (id: string) => {
      const fotografia = daStripe(id)
      if (id === sub && prima) {
        prima = false
        segnala()
        await attesa
      }
      return fotografia
    })
    return { sblocca, letto }
  }

  beforeAll(() => expect(eDatabaseDiTestLocale(url)).toBe(true))
  beforeEach(() => jest.clearAllMocks())
  afterAll(async () => {
    await cancellaAziendeDiProva(owner, creati)
    await Promise.all(clienti.map(c => c.$disconnect()))
  })

  it('stessa azienda: il secondo evento legge Stripe solo dopo che il primo ha scritto', async () => {
    const { id, sub } = await crea()
    const { sblocca, letto } = fermaLaPrimaLettura(sub)
    const primo = istanzaA.processWebhookEvent(fallito(sub))
    await letto
    suStripe[sub] = 'past_due'
    const secondo = istanzaB.processWebhookEvent(fallito(sub))
    // Piu' di due tentativi del secondo: senza lock avrebbe gia' letto e scritto.
    await new Promise(r => setTimeout(r, 800))
    const lettureInAttesa = abbonamento.mock.calls.length
    sblocca()
    await Promise.all([primo, secondo])
    expect(lettureInAttesa).toBe(1)
    expect(abbonamento).toHaveBeenCalledTimes(2)
    expect(await stato(id)).toBe(SubscriptionStatus.SUSPENDED)
  }, 30_000)

  it('due aziende diverse: la seconda finisce mentre la prima e’ ferma', async () => {
    const a = await crea()
    const b = await crea()
    const { sblocca, letto } = fermaLaPrimaLettura(a.sub)
    const primo = istanzaA.processWebhookEvent(fallito(a.sub))
    await letto
    suStripe[b.sub] = 'past_due'
    try {
      await istanzaB.processWebhookEvent(fallito(b.sub))
      expect(await stato(b.id)).toBe(SubscriptionStatus.SUSPENDED)
    } finally {
      sblocca()
      await primo
    }
  }, 30_000)

  it('checkout con un abbonamento gia’ vivo: il 409 non annulla il riallineamento', async () => {
    const { id, sub } = await crea(false)
    abbonamentoVivo.mockResolvedValue(daStripe(sub))
    await expect(
      istanzaA.createCheckoutSession(id, 'ENTERPRISE', 'https://app.test')
    ).rejects.toMatchObject({ response: { error: 'ABBONAMENTO_GIA_ATTIVO' } })
    expect(await owner.tenant.findUniqueOrThrow({ where: { id } })).toMatchObject({
      stripeSubscriptionId: sub,
      subscriptionTier: SubscriptionTier.ENTERPRISE,
      subscriptionStatus: SubscriptionStatus.ACTIVE,
    })
  }, 30_000)
})
