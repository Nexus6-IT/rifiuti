/**
 * BillingService — test unitari
 *
 * Copertura:
 *  - getStatus: restituisce stato corrente del tenant
 *  - createCheckoutSession: no-op se Stripe non abilitato; crea sessione se abilitato
 *  - processWebhookEvent: gestione idempotente degli eventi Stripe
 *  - abbonamento chiuso: declassa a TRIAL/EXPIRED
 *  - ogni evento: vale lo stato attuale su Stripe, e un solo abbonamento per azienda
 */

import * as Sentry from '@sentry/node'
import { Test, TestingModule } from '@nestjs/testing'
import { ConfigService } from '@nestjs/config'
import { Prisma, SubscriptionStatus, SubscriptionTier } from '@prisma/client'
import { BillingService } from './billing.service'
import { StripeService } from './stripe.service'
import { PrismaService } from '../../infrastructure/persistence/prisma.service'
import { ContrattoGruppoService } from './contratto-gruppo.service'

jest.mock('@sentry/node', () => ({ captureMessage: jest.fn() }))

// ── Mocks ──────────────────────────────────────────────────────────────────

const mockPrisma = {
  $transaction: jest.fn(),
  $queryRaw: jest.fn(),
  tenant: {
    findUnique: jest.fn(),
    findFirst: jest.fn(),
    update: jest.fn(),
    updateMany: jest.fn(),
  },
} as unknown as PrismaService

const mockStripeService = {
  isEnabled: false,
  getOrCreateCustomer: jest.fn(),
  createCheckoutSession: jest.fn(),
  scadiCheckoutAperti: jest.fn(),
  abbonamentoVivo: jest.fn(),
  abbonamento: jest.fn(),
  createBillingPortalSession: jest.fn(),
  constructWebhookEvent: jest.fn(),
} as unknown as StripeService

const mockConfig = {
  get: jest.fn((key: string) => {
    const map: Record<string, string> = {
      STRIPE_PRICE_ID_PROFESSIONAL: 'price_professional_test',
      STRIPE_PRICE_ID_ENTERPRISE: 'price_enterprise_test',
      FRONTEND_URL: 'https://test.example.com',
    }
    return map[key] ?? undefined
  }),
} as unknown as ConfigService

// ── Helpers ────────────────────────────────────────────────────────────────

function makeTenant(
  overrides: Partial<{
    subscriptionTier: SubscriptionTier
    subscriptionStatus: SubscriptionStatus
    stripeCustomerId: string | null
    stripeSubscriptionId: string | null
    subscriptionEnd: Date | null
    firLimitPerMonth: number
    userLimitTotal: number
    pec: string | null
    ragioneSociale: string
    parentTenantId: string | null
  }> = {}
) {
  return {
    id: 'tenant-uuid-1',
    parentTenantId: null,
    subscriptionTier: SubscriptionTier.TRIAL,
    subscriptionStatus: SubscriptionStatus.TRIAL,
    subscriptionEnd: null,
    firLimitPerMonth: 10,
    userLimitTotal: 2,
    stripeCustomerId: null,
    stripeSubscriptionId: null,
    pec: 'pec@example.com',
    ragioneSociale: 'Test SRL',
    ...overrides,
  }
}

// ── Test suite ──────────────────────────────────────────────────────────────

describe('BillingService', () => {
  let service: BillingService

  beforeEach(async () => {
    jest.clearAllMocks()
    ;(mockPrisma.tenant.updateMany as jest.Mock).mockResolvedValue({ count: 1 })
    ;(mockStripeService.scadiCheckoutAperti as jest.Mock).mockResolvedValue(undefined)
    ;(mockStripeService.abbonamentoVivo as jest.Mock).mockResolvedValue(null)
    ;(mockPrisma.$transaction as unknown as jest.Mock).mockImplementation(fn => fn(mockPrisma))
    ;(mockPrisma.$queryRaw as unknown as jest.Mock).mockResolvedValue([{ preso: true }])

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        BillingService,
        { provide: PrismaService, useValue: mockPrisma },
        { provide: StripeService, useValue: mockStripeService },
        { provide: ConfigService, useValue: mockConfig },
        // Servizio reale sul Prisma finto: e' lui a stabilire chi e' la radice
        // del gruppo, regola che questi test verificano.
        ContrattoGruppoService,
      ],
    }).compile()

    service = module.get<BillingService>(BillingService)
  })

  // ── getStatus ──────────────────────────────────────────────────────────────

  describe('getStatus', () => {
    it('restituisce lo stato corrente del tenant', async () => {
      const tenant = makeTenant({ subscriptionTier: SubscriptionTier.PROFESSIONAL })
      ;(mockPrisma.tenant.findUnique as jest.Mock).mockResolvedValue(tenant)

      const result = await service.getStatus('tenant-uuid-1')

      expect(result.tier).toBe(SubscriptionTier.PROFESSIONAL)
      expect(result.status).toBe(SubscriptionStatus.TRIAL)
    })

    it('lancia NotFoundException se il tenant non esiste', async () => {
      ;(mockPrisma.tenant.findUnique as jest.Mock).mockResolvedValue(null)

      await expect(service.getStatus('non-esiste')).rejects.toThrow('Tenant non trovato')
    })

    it('una figlia vede il piano del gruppo, non il proprio', async () => {
      // Prima lettura: la figlia (per risolvere la radice). Seconda: la madre.
      ;(mockPrisma.tenant.findUnique as jest.Mock)
        .mockResolvedValueOnce(
          makeTenant({
            subscriptionTier: SubscriptionTier.TRIAL,
            parentTenantId: 'tenant-madre-uuid',
          })
        )
        .mockResolvedValueOnce(
          makeTenant({
            subscriptionTier: SubscriptionTier.ENTERPRISE,
            subscriptionStatus: SubscriptionStatus.ACTIVE,
          })
        )

      const result = await service.getStatus('tenant-figlia-uuid')

      expect(result.tier).toBe(SubscriptionTier.ENTERPRISE)
      expect(result.status).toBe(SubscriptionStatus.ACTIVE)
    })
  })

  // ── createBillingPortalSession ────────────────────────────────────────────

  describe('createBillingPortalSession', () => {
    it('una figlia non puo aprire il portale: si gestisce dalla madre', async () => {
      Object.defineProperty(mockStripeService, 'isEnabled', { value: true, writable: true })
      ;(mockPrisma.tenant.findUnique as jest.Mock).mockResolvedValue(
        makeTenant({ parentTenantId: 'tenant-madre-uuid' })
      )

      await expect(
        service.createBillingPortalSession('tenant-figlia-uuid', 'https://app.test')
      ).rejects.toThrow("L'abbonamento si gestisce dall'azienda madre del gruppo")

      expect(mockStripeService.createBillingPortalSession).not.toHaveBeenCalled()
    })

    it('una radice apre il portale come prima', async () => {
      Object.defineProperty(mockStripeService, 'isEnabled', { value: true, writable: true })
      ;(mockPrisma.tenant.findUnique as jest.Mock).mockResolvedValue(
        makeTenant({ stripeCustomerId: 'cus_test123' })
      )
      ;(mockStripeService.createBillingPortalSession as jest.Mock).mockResolvedValue(
        'https://billing.stripe.com/test'
      )

      const result = await service.createBillingPortalSession('tenant-uuid-1', 'https://app.test')

      expect(result).toBe('https://billing.stripe.com/test')
    })
  })

  // ── createCheckoutSession ──────────────────────────────────────────────────

  describe('createCheckoutSession', () => {
    it('restituisce null se Stripe non è abilitato (modalità no-op)', async () => {
      Object.defineProperty(mockStripeService, 'isEnabled', { value: false, writable: true })

      const result = await service.createCheckoutSession(
        'tenant-uuid-1',
        'PROFESSIONAL',
        'https://app.example.com'
      )

      expect(result).toBeNull()
    })

    it('crea checkout session e restituisce URL se Stripe è abilitato', async () => {
      Object.defineProperty(mockStripeService, 'isEnabled', { value: true, writable: true })
      const tenant = makeTenant({ subscriptionStatus: SubscriptionStatus.TRIAL })
      ;(mockPrisma.tenant.findUnique as jest.Mock).mockResolvedValue(tenant)
      ;(mockStripeService.getOrCreateCustomer as jest.Mock).mockResolvedValue('cus_test123')
      ;(mockPrisma.tenant.update as jest.Mock).mockResolvedValue({
        ...tenant,
        stripeCustomerId: 'cus_test123',
      })
      ;(mockStripeService.createCheckoutSession as jest.Mock).mockResolvedValue(
        'https://checkout.stripe.com/test'
      )

      const result = await service.createCheckoutSession(
        'tenant-uuid-1',
        'PROFESSIONAL',
        'https://app.example.com'
      )

      expect(result).toBe('https://checkout.stripe.com/test')
      expect(mockStripeService.createCheckoutSession).toHaveBeenCalledWith(
        expect.objectContaining({
          customerId: 'cus_test123',
          priceId: 'price_professional_test',
          piano: 'PROFESSIONAL',
        })
      )
    })

    it('una figlia non puo avviare un checkout: si paga dalla madre', async () => {
      Object.defineProperty(mockStripeService, 'isEnabled', { value: true, writable: true })
      // Tenant figlia: parentTenantId valorizzato → non e' la radice del gruppo.
      ;(mockPrisma.tenant.findUnique as jest.Mock).mockResolvedValue(
        makeTenant({ parentTenantId: 'tenant-madre-uuid' })
      )

      await expect(
        service.createCheckoutSession('tenant-figlia-uuid', 'PROFESSIONAL', 'https://app.test')
      ).rejects.toThrow("L'abbonamento si gestisce dall'azienda madre del gruppo")

      expect(mockStripeService.createCheckoutSession).not.toHaveBeenCalled()
      expect(mockPrisma.tenant.update).not.toHaveBeenCalled()
    })

    it('lancia ForbiddenException se il tenant è SUSPENDED', async () => {
      Object.defineProperty(mockStripeService, 'isEnabled', { value: true, writable: true })
      const tenant = makeTenant({ subscriptionStatus: SubscriptionStatus.SUSPENDED })
      ;(mockPrisma.tenant.findUnique as jest.Mock).mockResolvedValue(tenant)

      await expect(
        service.createCheckoutSession('tenant-uuid-1', 'PROFESSIONAL', 'https://app.example.com')
      ).rejects.toThrow('Account sospeso')
    })

    it('con un abbonamento vivo su Stripe: 409 ABBONAMENTO_GIA_ATTIVO, nessun secondo checkout', async () => {
      Object.defineProperty(mockStripeService, 'isEnabled', { value: true, writable: true })
      // Il database non lo sa (webhook perso): fa fede Stripe.
      ;(mockPrisma.tenant.findUnique as jest.Mock).mockResolvedValue(
        makeTenant({ stripeCustomerId: 'cus_test123', stripeSubscriptionId: null })
      )
      ;(mockStripeService.getOrCreateCustomer as jest.Mock).mockResolvedValue('cus_test123')
      ;(mockStripeService.abbonamentoVivo as jest.Mock).mockResolvedValue({
        id: 'sub_vivo',
        status: 'active',
        items: { data: [{ price: { id: 'price_enterprise_test' } }] },
      })

      await expect(
        service.createCheckoutSession('tenant-uuid-1', 'ENTERPRISE', 'https://app.example.com')
      ).rejects.toMatchObject({ status: 409, response: { error: 'ABBONAMENTO_GIA_ATTIVO' } })
      expect(mockStripeService.abbonamentoVivo).toHaveBeenCalledWith('cus_test123', null)
      expect(mockStripeService.createCheckoutSession).not.toHaveBeenCalled()
      // Il webhook perso si recupera: il piano pagato torna nel database.
      expect(mockPrisma.tenant.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            stripeSubscriptionId: 'sub_vivo',
            subscriptionTier: SubscriptionTier.ENTERPRISE,
            subscriptionStatus: SubscriptionStatus.ACTIVE,
          }),
        })
      )
    })

    it.each(['past_due', 'unpaid'])(
      'in prova, abbonamento %s mai registrato: 409 che lo spiega, nessuna sospensione',
      async status => {
        Object.defineProperty(mockStripeService, 'isEnabled', { value: true, writable: true })
        ;(mockPrisma.tenant.findUnique as jest.Mock).mockResolvedValue(
          makeTenant({ stripeCustomerId: 'cus_test123' })
        )
        ;(mockStripeService.getOrCreateCustomer as jest.Mock).mockResolvedValue('cus_test123')
        ;(mockStripeService.abbonamentoVivo as jest.Mock).mockResolvedValue({
          id: 'sub_moroso',
          status,
          items: { data: [{ price: { id: 'price_enterprise_test' } }] },
        })

        await expect(
          service.createCheckoutSession('tenant-uuid-1', 'ENTERPRISE', 'https://app.example.com')
        ).rejects.toMatchObject({
          status: 409,
          response: {
            error: 'ABBONAMENTO_GIA_ATTIVO',
            message: expect.stringMatching(/pagamento non riuscito(?!.*scadenza)/),
          },
        })
        expect(mockPrisma.tenant.update).not.toHaveBeenCalled()
        expect(mockStripeService.createCheckoutSession).not.toHaveBeenCalled()
      }
    )

    it('in prova con un ALTRO abbonamento registrato: il past_due si riallinea come prima', async () => {
      Object.defineProperty(mockStripeService, 'isEnabled', { value: true, writable: true })
      ;(mockPrisma.tenant.findUnique as jest.Mock).mockResolvedValue(
        makeTenant({ stripeCustomerId: 'cus_test123', stripeSubscriptionId: 'sub_vecchio' })
      )
      ;(mockStripeService.getOrCreateCustomer as jest.Mock).mockResolvedValue('cus_test123')
      ;(mockStripeService.abbonamentoVivo as jest.Mock).mockResolvedValue({
        id: 'sub_nuovo',
        status: 'past_due',
        items: { data: [{ price: { id: 'price_enterprise_test' } }] },
      })

      await expect(
        service.createCheckoutSession('tenant-uuid-1', 'ENTERPRISE', 'https://app.example.com')
      ).rejects.toMatchObject({ status: 409 })
      expect(mockPrisma.tenant.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            stripeSubscriptionId: 'sub_nuovo',
            subscriptionStatus: SubscriptionStatus.SUSPENDED,
          }),
        })
      )
    })

    it('in prova, abbonamento past_due gia’ registrato: la sospensione resta', async () => {
      Object.defineProperty(mockStripeService, 'isEnabled', { value: true, writable: true })
      ;(mockPrisma.tenant.findUnique as jest.Mock).mockResolvedValue(
        makeTenant({ stripeCustomerId: 'cus_test123', stripeSubscriptionId: 'sub_1' })
      )
      ;(mockStripeService.getOrCreateCustomer as jest.Mock).mockResolvedValue('cus_test123')
      ;(mockStripeService.abbonamentoVivo as jest.Mock).mockResolvedValue({
        id: 'sub_1',
        status: 'past_due',
        items: { data: [{ price: { id: 'price_enterprise_test' } }] },
      })

      await expect(
        service.createCheckoutSession('tenant-uuid-1', 'ENTERPRISE', 'https://app.example.com')
      ).rejects.toMatchObject({ status: 409 })
      expect(mockPrisma.tenant.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ subscriptionStatus: SubscriptionStatus.SUSPENDED }),
        })
      )
    })

    it.each([
      [
        'piano registrato inferiore a quello pagato: si riallinea',
        SubscriptionTier.PROFESSIONAL,
        1,
      ],
      ['stato gia allineato: i moduli personalizzati restano', SubscriptionTier.ENTERPRISE, 0],
    ])('409 con lo stesso abbonamento, %s', async (_nome, subscriptionTier, aggiornamenti) => {
      Object.defineProperty(mockStripeService, 'isEnabled', { value: true, writable: true })
      ;(mockPrisma.tenant.findUnique as jest.Mock).mockResolvedValue(
        makeTenant({
          stripeCustomerId: 'cus_test123',
          stripeSubscriptionId: 'sub_vivo',
          subscriptionStatus: SubscriptionStatus.ACTIVE,
          subscriptionTier,
        })
      )
      ;(mockStripeService.getOrCreateCustomer as jest.Mock).mockResolvedValue('cus_test123')
      ;(mockStripeService.abbonamentoVivo as jest.Mock).mockResolvedValue({
        id: 'sub_vivo',
        status: 'active',
        items: { data: [{ price: { id: 'price_enterprise_test' } }] },
      })
      await expect(
        service.createCheckoutSession('tenant-uuid-1', 'ENTERPRISE', 'https://app.test')
      ).rejects.toMatchObject({ status: 409 })
      expect(mockPrisma.tenant.update).toHaveBeenCalledTimes(aggiornamenti)
    })

    it('un altro checkout della stessa azienda in corso: 409 CHECKOUT_IN_CORSO, Stripe non toccato', async () => {
      Object.defineProperty(mockStripeService, 'isEnabled', { value: true, writable: true })
      ;(mockPrisma.tenant.findUnique as jest.Mock).mockResolvedValue(
        makeTenant({ stripeCustomerId: 'cus_test123' })
      )
      ;(mockStripeService.getOrCreateCustomer as jest.Mock).mockResolvedValue('cus_test123')
      ;(mockPrisma.$queryRaw as unknown as jest.Mock).mockResolvedValue([{ preso: false }])

      await expect(
        service.createCheckoutSession('tenant-uuid-1', 'PROFESSIONAL', 'https://app.test')
      ).rejects.toMatchObject({ status: 409, response: { error: 'CHECKOUT_IN_CORSO' } })
      expect(mockStripeService.scadiCheckoutAperti).not.toHaveBeenCalled()
      expect(mockStripeService.createCheckoutSession).not.toHaveBeenCalled()
    })

    it('chiude i checkout aperti PRIMA di cercare abbonamenti vivi e di aprirne uno nuovo', async () => {
      Object.defineProperty(mockStripeService, 'isEnabled', { value: true, writable: true })
      ;(mockPrisma.tenant.findUnique as jest.Mock).mockResolvedValue(
        makeTenant({ stripeCustomerId: 'cus_test123' })
      )
      ;(mockStripeService.getOrCreateCustomer as jest.Mock).mockResolvedValue('cus_test123')
      const ordine: string[] = []
      ;(mockStripeService.scadiCheckoutAperti as jest.Mock).mockImplementation(async () => {
        ordine.push('scadi')
      })
      ;(mockStripeService.abbonamentoVivo as jest.Mock).mockImplementation(async () => {
        ordine.push('controlla')
        return null
      })
      ;(mockStripeService.createCheckoutSession as jest.Mock).mockImplementation(async () => {
        ordine.push('crea')
        return 'https://checkout.stripe.com/test'
      })

      await service.createCheckoutSession('tenant-uuid-1', 'PROFESSIONAL', 'https://app.test')

      expect(ordine).toEqual(['scadi', 'controlla', 'crea'])
    })

    it('due primi checkout insieme: chi arriva secondo usa il Customer gia salvato', async () => {
      Object.defineProperty(mockStripeService, 'isEnabled', { value: true, writable: true })
      ;(mockPrisma.tenant.findUnique as jest.Mock)
        .mockResolvedValueOnce(makeTenant())
        .mockResolvedValueOnce(makeTenant())
        .mockResolvedValueOnce(makeTenant({ stripeCustomerId: 'cus_primo' }))
      ;(mockStripeService.getOrCreateCustomer as jest.Mock).mockResolvedValue('cus_secondo')
      ;(mockPrisma.tenant.updateMany as jest.Mock).mockResolvedValue({ count: 0 })
      ;(mockStripeService.createCheckoutSession as jest.Mock).mockResolvedValue('https://x.test')

      await service.createCheckoutSession('tenant-uuid-1', 'PROFESSIONAL', 'https://app.test')

      expect(mockStripeService.abbonamentoVivo).toHaveBeenCalledWith('cus_primo', null)
      expect(mockStripeService.createCheckoutSession).toHaveBeenCalledWith(
        expect.objectContaining({ customerId: 'cus_primo' })
      )
    })
  })

  // ── processWebhookEvent — idempotenza ────────────────────────────────────

  describe('processWebhookEvent — idempotenza', () => {
    it('ignora un evento già processato (stesso event.id)', async () => {
      const event = {
        id: 'evt_idempotency_test',
        type: 'invoice.payment_failed',
        data: {
          object: {
            customer: 'cus_test',
          },
        },
      } as any

      const tenant = makeTenant({ stripeSubscriptionId: 'sub_1' })
      ;(mockPrisma.tenant.findFirst as jest.Mock).mockResolvedValue(tenant)
      ;(mockPrisma.tenant.findUnique as jest.Mock).mockResolvedValue(tenant)
      ;(mockStripeService.abbonamento as jest.Mock).mockResolvedValue({
        id: 'sub_1',
        status: 'past_due',
      })
      ;(mockPrisma.tenant.update as jest.Mock).mockResolvedValue({})

      // Prima chiamata: deve essere processata.
      await service.processWebhookEvent(event)
      expect(mockPrisma.tenant.update).toHaveBeenCalledTimes(1)

      jest.clearAllMocks()

      // Seconda chiamata con stesso event.id: deve essere ignorata.
      await service.processWebhookEvent(event)
      expect(mockPrisma.tenant.update).not.toHaveBeenCalled()
    })
  })

  // ── customer.subscription.deleted → EXPIRED/TRIAL ───────────────────────

  describe('customer.subscription.deleted', () => {
    it('declassa il tenant a TRIAL/EXPIRED e azzera i limiti di piano', async () => {
      const tenant = makeTenant({
        subscriptionTier: SubscriptionTier.PROFESSIONAL,
        subscriptionStatus: SubscriptionStatus.ACTIVE,
        stripeCustomerId: 'cus_test123',
        stripeSubscriptionId: 'sub_test',
      })
      ;(mockPrisma.tenant.findFirst as jest.Mock).mockResolvedValue(tenant)
      ;(mockPrisma.tenant.findUnique as jest.Mock).mockResolvedValue(tenant)
      ;(mockStripeService.abbonamento as jest.Mock).mockImplementation(async (id: string) => ({
        id,
        status: 'canceled',
      }))
      ;(mockPrisma.tenant.update as jest.Mock).mockResolvedValue({})

      const event = {
        id: 'evt_sub_deleted_1',
        type: 'customer.subscription.deleted',
        data: {
          object: {
            id: 'sub_test',
            customer: 'cus_test123',
            status: 'canceled',
            current_period_end: 0,
            items: { data: [] },
          },
        },
      } as any

      await service.processWebhookEvent(event)

      expect(mockPrisma.tenant.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            subscriptionStatus: SubscriptionStatus.EXPIRED,
            subscriptionTier: SubscriptionTier.TRIAL,
            stripeSubscriptionId: null,
            firLimitPerMonth: 10,
            userLimitTotal: 2,
          }),
        })
      )
    })
  })

  describe('customer.subscription.deleted di un abbonamento diverso da quello in uso', () => {
    it('non declassa il tenant', async () => {
      const tenant = makeTenant({
        stripeCustomerId: 'cus_test123',
        stripeSubscriptionId: 'sub_in_uso',
      })
      ;(mockPrisma.tenant.findFirst as jest.Mock).mockResolvedValue(tenant)
      ;(mockPrisma.tenant.findUnique as jest.Mock).mockResolvedValue(tenant)
      ;(mockStripeService.abbonamento as jest.Mock).mockImplementation(async (id: string) => ({
        id,
        status: id === 'sub_in_uso' ? 'active' : 'canceled',
      }))
      await service.processWebhookEvent({
        id: 'evt_sub_deleted_doppione',
        type: 'customer.subscription.deleted',
        data: {
          object: {
            id: 'sub_doppione',
            customer: 'cus_test123',
            status: 'canceled',
            items: { data: [] },
          },
        },
      } as any)
      expect(mockPrisma.tenant.update).not.toHaveBeenCalled()
    })

    it('cancellato quello in uso ma un altro paga ancora: il piano passa all altro', async () => {
      const tenant = makeTenant({ stripeCustomerId: 'cus_test123', stripeSubscriptionId: 'sub_b' })
      ;(mockPrisma.tenant.findFirst as jest.Mock).mockResolvedValue(tenant)
      ;(mockPrisma.tenant.findUnique as jest.Mock).mockResolvedValue(tenant)
      ;(mockStripeService.abbonamento as jest.Mock).mockImplementation(async (id: string) => ({
        id,
        status: 'canceled',
      }))
      ;(mockStripeService.abbonamentoVivo as jest.Mock).mockResolvedValue({
        id: 'sub_a',
        status: 'active',
        items: { data: [{ price: { id: 'price_professional_test' } }] },
      })
      await service.processWebhookEvent({
        id: 'evt_sub_deleted_in_uso',
        type: 'customer.subscription.deleted',
        data: { object: { id: 'sub_b', customer: 'cus_test123', status: 'canceled' } },
      } as any)
      expect(mockPrisma.tenant.update).toHaveBeenCalledTimes(1)
      expect((mockPrisma.tenant.update as jest.Mock).mock.calls[0][0].data).toMatchObject({
        stripeSubscriptionId: 'sub_a',
        subscriptionTier: SubscriptionTier.PROFESSIONAL,
        subscriptionStatus: SubscriptionStatus.ACTIVE,
      })
    })
  })

  describe('cambio di piano: moduli aggiunti e tolti', () => {
    it('subscription.updated azzera featureFlags e featureTolte', async () => {
      const tenant = makeTenant({ stripeCustomerId: 'cus_test123' })
      ;(mockPrisma.tenant.findFirst as jest.Mock).mockResolvedValue(tenant)
      ;(mockPrisma.tenant.findUnique as jest.Mock).mockResolvedValue(tenant)
      ;(mockPrisma.tenant.update as jest.Mock).mockResolvedValue({})
      ;(mockStripeService.abbonamento as jest.Mock).mockResolvedValue({
        id: 'sub_test',
        status: 'active',
        current_period_end: 0,
        items: { data: [{ price: { id: 'price_professional_test' } }] },
      })

      await service.processWebhookEvent({
        id: 'evt_sub_updated_moduli',
        type: 'customer.subscription.updated',
        data: {
          object: {
            id: 'sub_test',
            customer: 'cus_test123',
            status: 'active',
            current_period_end: 0,
            items: { data: [{ price: { id: 'price_professional_test' } }] },
            metadata: {},
          },
        },
      } as any)

      const [{ data }] = (mockPrisma.tenant.update as jest.Mock).mock.calls[0]
      expect(data.featureFlags).toBe(Prisma.DbNull)
      expect(data.featureTolte).toBe(Prisma.DbNull)
    })

    it('subscription.deleted azzera featureFlags e featureTolte', async () => {
      const tenant = makeTenant({
        stripeCustomerId: 'cus_test123',
        stripeSubscriptionId: 'sub_test',
      })
      ;(mockPrisma.tenant.findFirst as jest.Mock).mockResolvedValue(tenant)
      ;(mockPrisma.tenant.findUnique as jest.Mock).mockResolvedValue(tenant)
      ;(mockStripeService.abbonamento as jest.Mock).mockImplementation(async (id: string) => ({
        id,
        status: 'canceled',
      }))
      ;(mockPrisma.tenant.update as jest.Mock).mockResolvedValue({})

      await service.processWebhookEvent({
        id: 'evt_sub_deleted_moduli',
        type: 'customer.subscription.deleted',
        data: {
          object: {
            id: 'sub_test',
            customer: 'cus_test123',
            status: 'canceled',
            items: { data: [] },
          },
        },
      } as any)

      const [{ data }] = (mockPrisma.tenant.update as jest.Mock).mock.calls[0]
      expect(data.featureFlags).toBe(Prisma.DbNull)
      expect(data.featureTolte).toBe(Prisma.DbNull)
    })
  })

  // ── checkout.session.completed ──────────────────────────────────────────

  describe('checkout.session.completed', () => {
    // Il webhook non porta i line_items: il piano si legge dall'abbonamento.
    const evento = (id: string) =>
      ({
        id,
        type: 'checkout.session.completed',
        data: { object: { metadata: { tenantId: 'tenant-uuid-1' }, subscription: 'sub_nuovo' } },
      }) as any

    const abbonamento = (status: string, priceId = 'price_enterprise_test') => ({
      id: 'sub_nuovo',
      status,
      current_period_end: 1_800_000_000,
      items: { data: [{ price: { id: priceId } }] },
    })

    beforeEach(() => {
      ;(mockPrisma.tenant.findUnique as jest.Mock).mockResolvedValue(makeTenant())
    })

    it('registra il piano pagato, non PROFESSIONAL in attesa di subscription.updated', async () => {
      ;(mockStripeService.abbonamento as jest.Mock).mockResolvedValue(abbonamento('active'))

      await service.processWebhookEvent(evento('evt_checkout_enterprise'))

      expect(mockStripeService.abbonamento).toHaveBeenCalledWith('sub_nuovo')
      expect(mockPrisma.tenant.update).toHaveBeenCalledWith({
        where: { id: 'tenant-uuid-1' },
        data: expect.objectContaining({
          subscriptionTier: SubscriptionTier.ENTERPRISE,
          subscriptionStatus: SubscriptionStatus.ACTIVE,
          stripeSubscriptionId: 'sub_nuovo',
          subscriptionEnd: new Date(1_800_000_000 * 1000),
          firLimitPerMonth: 0,
          userLimitTotal: 0,
        }),
      })
    })

    it('abbonamento gia’ chiuso (consegna in ritardo): il piano non cambia', async () => {
      ;(mockStripeService.abbonamento as jest.Mock).mockResolvedValue(abbonamento('canceled'))

      await service.processWebhookEvent(evento('evt_checkout_tardivo'))

      expect(mockPrisma.tenant.update).not.toHaveBeenCalled()
    })

    it('Stripe non risponde: l’errore esce, cosi’ il webhook viene ritentato', async () => {
      ;(mockStripeService.abbonamento as jest.Mock)
        .mockRejectedValueOnce(new Error('timeout'))
        .mockResolvedValue(abbonamento('active'))

      await expect(service.processWebhookEvent(evento('evt_checkout_retry'))).rejects.toThrow(
        'timeout'
      )
      expect(mockPrisma.tenant.update).not.toHaveBeenCalled()

      await service.processWebhookEvent(evento('evt_checkout_retry'))
      expect(mockPrisma.tenant.update).toHaveBeenCalledTimes(1)
    })
  })

  describe('prezzo Stripe non configurato', () => {
    const abbonamento = (status = 'active') => ({
      id: 'sub_1',
      status,
      customer: 'cus_1',
      metadata: { tenantId: 'tenant-uuid-1' },
      current_period_end: 1_800_000_000,
      items: { data: [{ price: { id: 'price_sconosciuto' } }] },
    })
    const aggiornato = (id: string, status?: string) =>
      ({
        id,
        type: 'customer.subscription.updated',
        data: { object: abbonamento(status) },
      }) as any
    const concluso = (id: string, metadata: Record<string, string>) =>
      ({
        id,
        type: 'checkout.session.completed',
        data: { object: { metadata, subscription: 'sub_1' } },
      }) as any
    const dati = () => (mockPrisma.tenant.update as jest.Mock).mock.calls[0][0].data

    beforeEach(() => {
      ;(mockPrisma.tenant.findUnique as jest.Mock).mockResolvedValue(
        makeTenant({ stripeSubscriptionId: 'sub_1' })
      )
      ;(mockStripeService.abbonamento as jest.Mock).mockResolvedValue(abbonamento())
    })

    it('piano, limiti e moduli restano; stato e scadenza si aggiornano; il webhook e’ accettato', async () => {
      ;(mockStripeService.abbonamento as jest.Mock).mockResolvedValue(abbonamento('past_due'))

      await service.processWebhookEvent(aggiornato('evt_prezzo_1', 'past_due'))

      expect(mockPrisma.tenant.update).toHaveBeenCalledTimes(1)
      expect(dati()).toEqual({
        stripeSubscriptionId: 'sub_1',
        subscriptionStatus: SubscriptionStatus.SUSPENDED,
        subscriptionEnd: new Date(1_800_000_000 * 1000),
      })
    })

    it('segnala l’errore con gli id di prezzo, abbonamento e azienda, e nient’altro', async () => {
      const log = jest.spyOn((service as any).logger, 'error').mockImplementation(() => undefined)

      await service.processWebhookEvent(aggiornato('evt_prezzo_2'))

      expect(log).toHaveBeenCalledTimes(1)
      expect(log.mock.calls[0]).toEqual([
        expect.stringMatching(/price_sconosciuto.*sub_1.*tenant-uuid-1/),
      ])
      expect(Sentry.captureMessage).toHaveBeenCalledWith('Prezzo Stripe non configurato', {
        level: 'error',
        tags: { tenantId: 'tenant-uuid-1', prezzo: 'price_sconosciuto', abbonamento: 'sub_1' },
      })
    })

    it('attivazione iniziale: vale il piano acquistato, e l’errore si segnala lo stesso', async () => {
      ;(mockPrisma.tenant.findUnique as jest.Mock).mockResolvedValue(makeTenant())
      ;(mockStripeService.abbonamento as jest.Mock).mockResolvedValue(abbonamento())

      await service.processWebhookEvent(
        concluso('evt_prezzo_3', { tenantId: 'tenant-uuid-1', piano: 'ENTERPRISE' })
      )

      expect(dati()).toEqual(
        expect.objectContaining({
          subscriptionTier: SubscriptionTier.ENTERPRISE,
          subscriptionStatus: SubscriptionStatus.ACTIVE,
          userLimitTotal: 0,
        })
      )
      expect(Sentry.captureMessage).toHaveBeenCalledTimes(1)
    })

    it('attivato da subscription.updated: vale il piano acquistato scritto nell’abbonamento', async () => {
      ;(mockPrisma.tenant.findUnique as jest.Mock).mockResolvedValue(makeTenant())
      ;(mockStripeService.abbonamento as jest.Mock).mockResolvedValue({
        ...abbonamento(),
        metadata: { tenantId: 'tenant-uuid-1', piano: 'ENTERPRISE' },
      })

      await service.processWebhookEvent(aggiornato('evt_prezzo_5'))

      expect(dati().subscriptionTier).toBe(SubscriptionTier.ENTERPRISE)
    })

    it('un piano non valido nei metadati non si applica', async () => {
      ;(mockPrisma.tenant.findUnique as jest.Mock).mockResolvedValue(makeTenant())
      ;(mockStripeService.abbonamento as jest.Mock).mockResolvedValue(abbonamento())

      await service.processWebhookEvent(
        concluso('evt_prezzo_4', { tenantId: 'tenant-uuid-1', piano: 'TRIAL' })
      )

      expect(dati()).not.toHaveProperty('subscriptionTier')
    })

    it('un nuovo checkout con quell’abbonamento gia’ registrato non riscrive l’azienda', async () => {
      Object.defineProperty(mockStripeService, 'isEnabled', { value: true, writable: true })
      ;(mockPrisma.tenant.findUnique as jest.Mock).mockResolvedValue(
        makeTenant({
          subscriptionTier: SubscriptionTier.ENTERPRISE,
          subscriptionStatus: SubscriptionStatus.ACTIVE,
          stripeCustomerId: 'cus_1',
          stripeSubscriptionId: 'sub_1',
        })
      )
      ;(mockStripeService.getOrCreateCustomer as jest.Mock).mockResolvedValue('cus_1')
      ;(mockStripeService.abbonamentoVivo as jest.Mock).mockResolvedValue(abbonamento())

      await expect(
        service.createCheckoutSession('tenant-uuid-1', 'ENTERPRISE', 'https://app.example.com')
      ).rejects.toMatchObject({ response: { error: 'ABBONAMENTO_GIA_ATTIVO' } })
      expect(mockPrisma.tenant.update).not.toHaveBeenCalled()
    })
  })

  describe('eventi dell’abbonamento: vale lo stato attuale su Stripe', () => {
    /** Azienda, abbonamenti e lock in memoria. */
    let azienda: ReturnType<typeof makeTenant>
    let suStripe: Record<string, string>
    let numero = 0

    const abbonamento = (id: string, status: string) => ({
      id,
      status,
      customer: 'cus_1',
      metadata: { tenantId: 'tenant-uuid-1', piano },
      current_period_end: 1_800_000_000,
      items: { data: [{ price: { id: prezzo } }] },
    })
    const evento = (tipo: string, id: string, status: string) =>
      ({ id: `evt_${++numero}`, type: tipo, data: { object: abbonamento(id, status) } }) as any
    const aggiornato = (id: string, status: string) =>
      service.processWebhookEvent(evento('customer.subscription.updated', id, status))
    const concluso = (id: string, piano?: string) =>
      service.processWebhookEvent({
        id: `evt_${++numero}`,
        type: 'checkout.session.completed',
        data: { object: { metadata: { tenantId: 'tenant-uuid-1', piano }, subscription: id } },
      } as any)
    const fattura = (esito: 'failed' | 'succeeded', subscription?: string) =>
      ({
        id: `evt_${++numero}`,
        type: `invoice.payment_${esito}`,
        data: { object: { customer: 'cus_1', subscription } },
      }) as any
    const pagamento = (esito: 'failed' | 'succeeded', subscription?: string) =>
      service.processWebhookEvent(fattura(esito, subscription))
    /** Prezzo fuori configurazione: il piano puo' venire solo dai metadati. */
    let prezzo: string
    let piano: string | undefined

    beforeEach(() => {
      azienda = makeTenant({
        stripeCustomerId: 'cus_1',
        stripeSubscriptionId: 'sub_1',
        subscriptionTier: SubscriptionTier.ENTERPRISE,
        subscriptionStatus: SubscriptionStatus.ACTIVE,
      })
      suStripe = { sub_1: 'active' }
      prezzo = 'price_enterprise_test'
      piano = undefined
      ;(mockPrisma.tenant.findUnique as jest.Mock).mockImplementation(async () => ({ ...azienda }))
      ;(mockPrisma.tenant.findFirst as jest.Mock).mockImplementation(async () => ({ ...azienda }))
      ;(mockPrisma.tenant.update as jest.Mock).mockImplementation(async ({ data }) => {
        Object.assign(azienda, data)
      })
      ;(mockStripeService.abbonamento as jest.Mock).mockImplementation(async (id: string) => {
        if (!suStripe[id]) throw Object.assign(new Error('assente'), { code: 'resource_missing' })
        return abbonamento(id, suStripe[id])
      })
      let occupato = false
      ;(mockPrisma.$transaction as unknown as jest.Mock).mockImplementation(async fn => {
        const preso = !occupato
        occupato = true
        try {
          return await fn({ tenant: mockPrisma.tenant, $queryRaw: async () => [{ preso }] })
        } finally {
          if (preso) occupato = false
        }
      })
    })

    afterEach(() => {
      ;(mockPrisma.tenant.findUnique as jest.Mock).mockReset()
      ;(mockPrisma.tenant.findFirst as jest.Mock).mockReset()
      ;(mockPrisma.tenant.update as jest.Mock).mockReset()
      ;(mockStripeService.abbonamento as jest.Mock).mockReset()
    })

    it('evento «active» vecchio con l’abbonamento ora past_due: l’azienda si sospende', async () => {
      suStripe.sub_1 = 'past_due'
      await aggiornato('sub_1', 'active')
      expect(azienda.subscriptionStatus).toBe(SubscriptionStatus.SUSPENDED)
    })

    it('evento arrivato dopo la cancellazione: l’azienda non si riattiva', async () => {
      suStripe.sub_1 = 'canceled'
      await service.processWebhookEvent(
        evento('customer.subscription.deleted', 'sub_1', 'canceled')
      )
      await aggiornato('sub_1', 'active')
      expect(azienda).toMatchObject({
        subscriptionStatus: SubscriptionStatus.EXPIRED,
        subscriptionTier: SubscriptionTier.TRIAL,
        stripeSubscriptionId: null,
      })
    })

    const consegne: [string, (id: string) => Promise<void>][] = [
      ['updated', id => aggiornato(id, 'active')],
      ['checkout', id => concluso(id)],
      ['payment_succeeded', id => pagamento('succeeded', id)],
    ]

    it.each(
      consegne.flatMap(([nome, invia]) =>
        [
          ['active', 'active'],
          ['active', 'trialing'],
          ['trialing', 'active'],
          ['past_due', 'past_due'],
          ['past_due', 'unpaid'],
          ['active', 'canceled'],
        ].map(([inUso, altro]) => ({ nome, invia, inUso, altro }))
      )
    )(
      '$nome di un abbonamento $altro, con quello registrato $inUso: ignorato',
      async ({ invia, inUso, altro }) => {
        suStripe = { sub_1: inUso, sub_2: altro }
        await invia('sub_2')
        expect(mockPrisma.tenant.update).not.toHaveBeenCalled()
      }
    )

    it.each(
      consegne.flatMap(([nome, invia]) =>
        ['past_due', 'unpaid'].map(inUso => ({ nome, invia, inUso }))
      )
    )(
      '$nome di uno nuovo active, con quello registrato $inUso: subentra e non si torna indietro',
      async ({ invia, inUso }) => {
        suStripe = { sub_1: inUso, sub_2: 'active' }
        await invia('sub_2')
        const atteso = {
          stripeSubscriptionId: 'sub_2',
          subscriptionStatus: SubscriptionStatus.ACTIVE,
        }
        expect(azienda).toMatchObject(atteso)

        await aggiornato('sub_1', inUso)
        await pagamento('failed', 'sub_1')
        // Anche se il vecchio viene pagato, resta quello subentrato.
        suStripe.sub_1 = 'active'
        await aggiornato('sub_1', 'active')
        await concluso('sub_1')
        expect(azienda).toMatchObject(atteso)
      }
    )

    describe('esito di un pagamento', () => {
      it('failed in ritardo, abbonamento ora active: l’azienda non si sospende', async () => {
        await pagamento('failed', 'sub_1')
        expect(azienda.subscriptionStatus).toBe(SubscriptionStatus.ACTIVE)
      })

      it('succeeded in ritardo, abbonamento ora past_due: l’azienda non si riattiva', async () => {
        azienda.subscriptionStatus = SubscriptionStatus.SUSPENDED
        suStripe.sub_1 = 'past_due'
        await pagamento('succeeded', 'sub_1')
        expect(azienda.subscriptionStatus).toBe(SubscriptionStatus.SUSPENDED)
      })

      // Senza id (le versioni nuove dell'API lo spostano) si rilegge quello registrato.
      it.each(['sub_1', undefined])(
        'failed e poi succeeded (fattura di %s): sospesa e riattivata, i moduli restano',
        async id => {
          suStripe.sub_1 = 'past_due'
          await pagamento('failed', id)
          expect(azienda.subscriptionStatus).toBe(SubscriptionStatus.SUSPENDED)
          suStripe.sub_1 = 'active'
          await pagamento('succeeded', id)
          expect(azienda.subscriptionStatus).toBe(SubscriptionStatus.ACTIVE)
          for (const [{ data }] of (mockPrisma.tenant.update as jest.Mock).mock.calls) {
            expect(data).not.toHaveProperty('featureFlags')
            expect(data).not.toHaveProperty('subscriptionTier')
          }
        }
      )

      it.each(['incomplete', 'past_due', 'unpaid'])(
        'primo pagamento fallito di un abbonamento mai registrato (%s): l’azienda in prova resta in prova',
        async stato => {
          Object.assign(azienda, makeTenant({ stripeCustomerId: 'cus_1' }))
          suStripe = { sub_2: stato }
          await pagamento('failed', 'sub_2')
          await aggiornato('sub_2', stato)
          expect(mockPrisma.tenant.update).not.toHaveBeenCalled()
        }
      )

      it('Stripe non risponde: errore, e la nuova consegna si elabora', async () => {
        suStripe.sub_1 = 'past_due'
        const consegna = fattura('failed', 'sub_1')
        ;(mockStripeService.abbonamento as jest.Mock).mockRejectedValueOnce(new Error('timeout'))
        await expect(service.processWebhookEvent(consegna)).rejects.toThrow('timeout')
        expect(mockPrisma.tenant.update).not.toHaveBeenCalled()
        await service.processWebhookEvent(consegna)
        expect(azienda.subscriptionStatus).toBe(SubscriptionStatus.SUSPENDED)
      })
    })

    describe('piano acquistato, con un prezzo non configurato', () => {
      beforeEach(() => {
        prezzo = 'price_sconosciuto'
        azienda.subscriptionTier = SubscriptionTier.PROFESSIONAL
      })

      it('checkout rinviato dell’abbonamento gia’ registrato: il piano non torna indietro', async () => {
        await concluso('sub_1', 'ENTERPRISE')
        expect(azienda.subscriptionTier).toBe(SubscriptionTier.PROFESSIONAL)
      })

      it('cancellato quello in uso, l’altro subentra col piano acquistato', async () => {
        piano = 'ENTERPRISE'
        suStripe = { sub_1: 'canceled', sub_2: 'active' }
        ;(mockStripeService.abbonamentoVivo as jest.Mock).mockResolvedValue(
          abbonamento('sub_2', 'active')
        )
        await service.processWebhookEvent(
          evento('customer.subscription.deleted', 'sub_1', 'canceled')
        )
        expect(azienda).toMatchObject({
          stripeSubscriptionId: 'sub_2',
          subscriptionTier: SubscriptionTier.ENTERPRISE,
        })
      })

      it.each([
        ['mai registrato: vale il piano acquistato', null, SubscriptionTier.ENTERPRISE],
        ['gia’ registrato: il piano resta', 'sub_1', SubscriptionTier.PROFESSIONAL],
      ])('nuovo checkout, abbonamento vivo %s', async (_nome, stripeSubscriptionId, atteso) => {
        Object.defineProperty(mockStripeService, 'isEnabled', { value: true, writable: true })
        ;(mockStripeService.getOrCreateCustomer as jest.Mock).mockResolvedValue('cus_1')
        piano = 'ENTERPRISE'
        Object.assign(azienda, {
          stripeSubscriptionId,
          subscriptionStatus: SubscriptionStatus.TRIAL,
        })
        ;(mockStripeService.abbonamentoVivo as jest.Mock).mockResolvedValue(
          abbonamento('sub_1', 'active')
        )
        await expect(
          service.createCheckoutSession('tenant-uuid-1', 'ENTERPRISE', 'https://app.test')
        ).rejects.toMatchObject({ response: { error: 'ABBONAMENTO_GIA_ATTIVO' } })
        expect(azienda).toMatchObject({
          stripeSubscriptionId: 'sub_1',
          subscriptionTier: atteso,
          subscriptionStatus: SubscriptionStatus.ACTIVE,
        })
      })
    })

    it('stessa consegna due volte insieme: la seconda e’ un errore ritentabile, non un «gia’ elaborato»', async () => {
      suStripe.sub_1 = 'past_due'
      let fallisci!: (e: Error) => void
      ;(mockStripeService.abbonamento as jest.Mock).mockImplementationOnce(
        () => new Promise((_, no) => (fallisci = no))
      )
      const consegna = fattura('failed', 'sub_1')
      const prima = service.processWebhookEvent(consegna)
      const esitoPrima = expect(prima).rejects.toThrow('timeout')
      await new Promise(r => setTimeout(r, 20))
      await expect(service.processWebhookEvent(consegna)).rejects.toThrow('in elaborazione')
      fallisci(new Error('timeout'))
      await esitoPrima

      await service.processWebhookEvent(consegna)
      expect(azienda.subscriptionStatus).toBe(SubscriptionStatus.SUSPENDED)
    })

    it.each(['canceled', 'incomplete_expired', undefined])(
      'id nuovo con quello registrato chiuso (%s): subentra',
      async stato => {
        suStripe = { sub_2: 'active', ...(stato ? { sub_1: stato } : {}) }
        await aggiornato('sub_2', 'active')
        expect(azienda).toMatchObject({
          stripeSubscriptionId: 'sub_2',
          subscriptionStatus: SubscriptionStatus.ACTIVE,
        })
      }
    )

    it.each(['sub_1', 'sub_2'])(
      'Stripe non risponde per %s: errore, e la nuova consegna si elabora',
      async guasto => {
        suStripe = { sub_1: 'canceled', sub_2: 'active' }
        const normale = (mockStripeService.abbonamento as jest.Mock).getMockImplementation()!
        ;(mockStripeService.abbonamento as jest.Mock).mockImplementation(async (id: string) => {
          if (id === guasto) throw new Error('timeout')
          return normale(id)
        })
        const consegna = evento('customer.subscription.updated', 'sub_2', 'active')
        await expect(service.processWebhookEvent(consegna)).rejects.toThrow('timeout')
        expect(mockPrisma.tenant.update).not.toHaveBeenCalled()
        ;(mockStripeService.abbonamento as jest.Mock).mockImplementation(normale)
        await service.processWebhookEvent(consegna)
        expect(azienda.stripeSubscriptionId).toBe('sub_2')
      }
    )

    it('due eventi insieme: chi ha letto prima non sovrascrive lo stato piu’ recente', async () => {
      let sblocca!: () => void
      const attesa = new Promise<void>(r => (sblocca = r))
      let letto!: () => void
      const primaLettura = new Promise<void>(r => (letto = r))
      ;(mockStripeService.abbonamento as jest.Mock).mockImplementationOnce(async (id: string) => {
        const fotografia = abbonamento(id, suStripe[id])
        letto()
        await attesa
        return fotografia
      })

      const primo = aggiornato('sub_1', 'active')
      await primaLettura
      suStripe.sub_1 = 'past_due'
      const secondo = aggiornato('sub_1', 'past_due')
      await new Promise(r => setTimeout(r, 50))
      sblocca()
      await Promise.all([primo, secondo])

      expect(azienda.subscriptionStatus).toBe(SubscriptionStatus.SUSPENDED)
    })

    it.each(['incomplete', 'paused', 'stato_nuovo'])(
      'stato %s: ne’ checkout ne’ aggiornamento cambiano l’azienda',
      async stato => {
        Object.assign(azienda, {
          stripeSubscriptionId: null,
          subscriptionStatus: SubscriptionStatus.EXPIRED,
        })
        suStripe = { sub_2: stato }
        await concluso('sub_2')
        await aggiornato('sub_2', stato)
        expect(mockPrisma.tenant.update).not.toHaveBeenCalled()
        // `incomplete` e' normale al primo pagamento: non si segnala.
        expect(Sentry.captureMessage).toHaveBeenCalledTimes(stato === 'incomplete' ? 0 : 2)
      }
    )

    it('primo pagamento: incomplete al checkout, poi active, e l’azienda si attiva', async () => {
      Object.assign(azienda, makeTenant({ stripeCustomerId: 'cus_1' }))
      suStripe = { sub_2: 'incomplete' }
      await concluso('sub_2')
      suStripe.sub_2 = 'active'
      await aggiornato('sub_2', 'active')
      expect(azienda).toMatchObject({
        stripeSubscriptionId: 'sub_2',
        subscriptionTier: SubscriptionTier.ENTERPRISE,
        subscriptionStatus: SubscriptionStatus.ACTIVE,
      })
    })
  })
})
