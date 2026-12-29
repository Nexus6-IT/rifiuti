/**
 * StripeService — wrapper Stripe SDK con modalità no-op.
 *
 * Se STRIPE_SECRET_KEY non è impostata l'app NON crasha: tutti i metodi
 * restituiscono un oggetto/stringa vuoto di test e loggano un avviso.
 *
 * ATTIVARE: impostare STRIPE_SECRET_KEY (live) in .env di produzione.
 */

import { Injectable, Logger } from '@nestjs/common'
import { ConfigService } from '@nestjs/config'
import Stripe from 'stripe'

/**
 * Tetto delle chiamate fatte tenendo il lock del checkout: col predefinito dell'SDK (80 s e 2 ritentativi)
 * la transazione scadrebbe prima della risposta e il lock si libererebbe a meta' lavoro.
 */
const OPZIONI_SOTTO_LOCK: Stripe.RequestOptions = { timeout: 10_000, maxNetworkRetries: 0 }

/** Dal piu' al meno affidabile come contratto in corso; gli stati assenti non sono vivi. */
const ORDINE_STATI_VIVI: readonly Stripe.Subscription.Status[] = [
  'active',
  'trialing',
  'past_due',
  'unpaid',
  'paused',
  'incomplete',
]

@Injectable()
export class StripeService {
  private readonly logger = new Logger(StripeService.name)
  private readonly stripe: Stripe | null
  private readonly webhookSecret: string | null

  constructor(private readonly config: ConfigService) {
    const secretKey = this.config.get<string>('STRIPE_SECRET_KEY')
    this.webhookSecret = this.config.get<string>('STRIPE_WEBHOOK_SECRET') ?? null

    if (secretKey) {
      this.stripe = new Stripe(secretKey, {
        apiVersion: '2025-02-24.acacia',
        typescript: true,
      })
      this.logger.log('Stripe SDK inizializzato (test/live mode)')
    } else {
      this.stripe = null
      this.logger.warn(
        'STRIPE_SECRET_KEY non impostata — billing in modalità no-op. ' +
          'ATTIVARE: impostare STRIPE_SECRET_KEY in .env'
      )
    }
  }

  get isEnabled(): boolean {
    return this.stripe !== null
  }

  /**
   * Restituisce il client Stripe o lancia eccezione se non abilitato.
   * Usato internamente dai metodi che richiedono Stripe.
   */
  private getClient(): Stripe {
    if (!this.stripe) {
      throw new Error('Stripe non abilitato: impostare STRIPE_SECRET_KEY in .env')
    }
    return this.stripe
  }

  /**
   * Crea o recupera il Customer Stripe per il tenant.
   * Idempotente: se il tenant ha già un customerId lo restituisce direttamente.
   */
  async getOrCreateCustomer(
    tenantId: string,
    existing: { stripeCustomerId: string | null; email?: string | null; name?: string | null }
  ): Promise<string> {
    if (existing.stripeCustomerId) {
      return existing.stripeCustomerId
    }
    const stripe = this.getClient()
    const customer = await stripe.customers.create({
      name: existing.name ?? undefined,
      email: existing.email ?? undefined,
      metadata: { tenantId },
    })
    return customer.id
  }

  /**
   * L'abbonamento del cliente che fattura o puo' tornare a fatturare, o null. Fra piu' d'uno vince lo
   * stato migliore (`ORDINE_STATI_VIVI`), a parita' quello gia' registrato da noi. Si chiede a Stripe e
   * non al nostro database, che dipende dai webhook e puo' essere indietro.
   */
  async abbonamentoVivo(
    customerId: string,
    registrato: string | null = null
  ): Promise<Stripe.Subscription | null> {
    const { data } = await this.getClient().subscriptions.list(
      { customer: customerId, limit: 100 },
      OPZIONI_SOTTO_LOCK
    )
    const posto = (s: Stripe.Subscription) =>
      ORDINE_STATI_VIVI.indexOf(s.status) * 2 + (s.id === registrato ? 0 : 1)
    const vivi = data.filter(s => ORDINE_STATI_VIVI.includes(s.status))
    return vivi.sort((a, b) => posto(a) - posto(b))[0] ?? null
  }

  /** L'abbonamento con quell'identificativo, letto da Stripe. */
  async abbonamento(subscriptionId: string): Promise<Stripe.Subscription> {
    return this.getClient().subscriptions.retrieve(subscriptionId, undefined, OPZIONI_SOTTO_LOCK)
  }

  /**
   * Fa scadere le Checkout Session ancora aperte del cliente: due pagine di pagamento aperte insieme
   * sarebbero due abbonamenti. Se una non si chiude (pagata un attimo prima) l'errore esce.
   */
  async scadiCheckoutAperti(customerId: string): Promise<void> {
    const sessioni = this.getClient().checkout.sessions
    const { data } = await sessioni.list(
      { customer: customerId, status: 'open', limit: 100 },
      OPZIONI_SOTTO_LOCK
    )
    for (const s of data) await sessioni.expire(s.id, {}, OPZIONI_SOTTO_LOCK)
  }

  /**
   * Crea una Checkout Session per l'upgrade al piano indicato.
   * Returns: URL della pagina di pagamento Stripe Checkout.
   */
  async createCheckoutSession(params: {
    customerId: string
    priceId: string
    tenantId: string
    /** Piano acquistato: serve all'attivazione se il prezzo non e' piu' fra quelli configurati. */
    piano: 'PROFESSIONAL' | 'ENTERPRISE'
    successUrl: string
    cancelUrl: string
  }): Promise<string> {
    const stripe = this.getClient()
    const session = await stripe.checkout.sessions.create(
      {
        customer: params.customerId,
        mode: 'subscription',
        line_items: [{ price: params.priceId, quantity: 1 }],
        success_url: params.successUrl,
        cancel_url: params.cancelUrl,
        metadata: { tenantId: params.tenantId, piano: params.piano },
        subscription_data: {
          metadata: { tenantId: params.tenantId, piano: params.piano },
        },
        // Modalità trial: i nuovi checkout partono con 30 giorni di prova
        // SOLO se il tenant è ancora in TRIAL (verificato dal BillingService).
        allow_promotion_codes: true,
      },
      OPZIONI_SOTTO_LOCK
    )
    return session.url!
  }

  /**
   * Crea una Billing Portal Session per la gestione self-service
   * dell'abbonamento (upgrade/downgrade/cancellazione/metodo di pagamento).
   * Returns: URL del Billing Portal Stripe.
   */
  async createBillingPortalSession(params: {
    customerId: string
    returnUrl: string
  }): Promise<string> {
    const stripe = this.getClient()
    const session = await stripe.billingPortal.sessions.create({
      customer: params.customerId,
      return_url: params.returnUrl,
    })
    return session.url
  }

  /**
   * Verifica la firma del webhook Stripe e costruisce l'Event tipizzato.
   * Richiede il raw body (Buffer/string) — NON il JSON parsato.
   *
   * @throws Error se la firma non è valida o il webhook secret non è configurato.
   */
  constructWebhookEvent(rawBody: Buffer | string, signature: string): Stripe.Event {
    if (!this.webhookSecret) {
      throw new Error('STRIPE_WEBHOOK_SECRET non impostata — verifica firma webhook impossibile')
    }
    // Lancia StripeSignatureVerificationError se la firma non è valida.
    return this.getClient().webhooks.constructEvent(rawBody, signature, this.webhookSecret)
  }
}
