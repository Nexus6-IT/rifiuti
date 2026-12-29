/**
 * BillingService — logica di business per il billing SaaS.
 *
 * Gestisce:
 *  - Creazione sessioni checkout/portal Stripe
 *  - Aggiornamento dello stato di abbonamento del tenant
 *  - Processing degli eventi webhook (idempotente via Redis)
 *
 * ATTIVARE: impostare STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET e i
 * STRIPE_PRICE_ID_* in .env di produzione.
 */

import {
  Injectable,
  Logger,
  ForbiddenException,
  NotFoundException,
  BadRequestException,
  ConflictException,
} from '@nestjs/common'
import { ConfigService } from '@nestjs/config'
import { SubscriptionStatus, SubscriptionTier, Prisma } from '@prisma/client'
import * as Sentry from '@sentry/node'
import Stripe from 'stripe'
import { PrismaService } from '../../infrastructure/persistence/prisma.service'
import { StripeService } from './stripe.service'
import { ContrattoGruppoService } from './contratto-gruppo.service'

/** Mapping Stripe Price ID → SubscriptionTier. Letto dai parametri env. */
export interface PlanPriceMapping {
  priceId: string
  tier: SubscriptionTier
}

/** DTO risposta stato abbonamento per GET /billing/status */
export interface BillingStatusDto {
  tier: SubscriptionTier
  status: SubscriptionStatus
  subscriptionEnd: Date | null
  firLimitPerMonth: number
  userLimitTotal: number
  stripeCustomerId: string | null
  stripeSubscriptionId: string | null
  /** URL del Billing Portal Stripe per gestione self-service. Null se Stripe non abilitato. */
  portalUrl?: string | null
  /** true se STRIPE_SECRET_KEY è configurata lato backend (pagamenti attivi). */
  stripeConfigured: boolean
  /** true se Stripe NON è configurato: la UI mostra il banner "modalità test" e disabilita gli upgrade. */
  testMode: boolean
}

/** Piani che si comprano con un checkout: gli unici validi nei metadati della sessione. */
const PIANI_ACQUISTABILI: readonly SubscriptionTier[] = [
  SubscriptionTier.PROFESSIONAL,
  SubscriptionTier.ENTERPRISE,
]

const pianoAcquistato = (metadati?: Stripe.Metadata | null): SubscriptionTier | null =>
  PIANI_ACQUISTABILI.find(piano => piano === metadati?.piano) ?? null

/** Attese fra due eventi della stessa azienda: 10 secondi in tutto, poi Stripe ritenta. */
const TENTATIVI_IN_FILA = 40
const PAUSA_IN_FILA_MS = 250

/** Stati definitivi: l'abbonamento non puo' tornare attivo. */
const STATI_CHIUSI: readonly Stripe.Subscription.Status[] = ['canceled', 'incomplete_expired']

/** Stati di un abbonamento trovato su Stripe che valgono come contratto (non `incomplete`/`paused`). */
const STATI_DA_RIALLINEARE: readonly Stripe.Subscription.Status[] = [
  'active',
  'trialing',
  'past_due',
  'unpaid',
]

@Injectable()
export class BillingService {
  private readonly logger = new Logger(BillingService.name)

  /** ID prezzi Stripe per piano, configurati via env. */
  private readonly priceIds: Record<string, SubscriptionTier>

  /** IDs eventi webhook già processati: Map<eventId, timestamp>.
   *  In-memory: sufficiente per test mode single-instance.
   *  ATTIVARE: sostituire con Redis SET per ambienti multi-istanza.
   */
  private readonly processedEvents = new Map<string, Date>()

  constructor(
    private readonly prisma: PrismaService,
    private readonly stripeService: StripeService,
    private readonly config: ConfigService,
    private readonly contratto: ContrattoGruppoService
  ) {
    // Costruisce il mapping priceId→tier dai parametri env.
    this.priceIds = {}
    const professionalPriceId = this.config.get<string>('STRIPE_PRICE_ID_PROFESSIONAL')
    const enterprisePriceId = this.config.get<string>('STRIPE_PRICE_ID_ENTERPRISE')
    if (professionalPriceId) {
      this.priceIds[professionalPriceId] = SubscriptionTier.PROFESSIONAL
    }
    if (enterprisePriceId) {
      this.priceIds[enterprisePriceId] = SubscriptionTier.ENTERPRISE
    }
  }

  /**
   * Recupera lo stato di abbonamento corrente del tenant.
   *
   * Il contratto (piano, stato, limiti, identificativi Stripe) vive SOLO sulla
   * radice del gruppo: una figlia deve vedere l'abbonamento del gruppo, non i
   * propri valori — che nessuno mantiene aggiornati.
   */
  async getStatus(tenantId: string): Promise<BillingStatusDto> {
    const radiceId = await this.contratto.risolviRadice(tenantId)

    const tenant = await this.prisma.tenant.findUnique({
      where: { id: radiceId },
      select: {
        subscriptionTier: true,
        subscriptionStatus: true,
        subscriptionEnd: true,
        firLimitPerMonth: true,
        userLimitTotal: true,
        stripeCustomerId: true,
        stripeSubscriptionId: true,
        pec: true,
        ragioneSociale: true,
      },
    })

    if (!tenant) {
      throw new NotFoundException('Tenant non trovato')
    }

    return {
      tier: tenant.subscriptionTier,
      status: tenant.subscriptionStatus,
      subscriptionEnd: tenant.subscriptionEnd,
      firLimitPerMonth: tenant.firLimitPerMonth,
      userLimitTotal: tenant.userLimitTotal,
      stripeCustomerId: tenant.stripeCustomerId,
      stripeSubscriptionId: tenant.stripeSubscriptionId,
      stripeConfigured: this.stripeService.isEnabled,
      testMode: !this.stripeService.isEnabled,
    }
  }

  /**
   * Crea una Stripe Checkout Session per l'upgrade al piano indicato.
   * Salva il customerId se è la prima volta.
   *
   * @param tenantId  - ID del tenant che vuole effettuare l'upgrade.
   * @param planTier  - Piano desiderato (PROFESSIONAL | ENTERPRISE).
   * @param baseUrl   - URL base dell'app frontend (per success/cancel URL).
   * @returns URL della pagina di checkout Stripe, o null se Stripe non abilitato.
   */
  async createCheckoutSession(
    tenantId: string,
    planTier: 'PROFESSIONAL' | 'ENTERPRISE',
    baseUrl: string
  ): Promise<string | null> {
    await this.assertRadiceDelGruppo(tenantId)

    if (!this.stripeService.isEnabled) {
      this.logger.warn(
        'createCheckoutSession: Stripe non abilitato (no-op). ATTIVARE: STRIPE_SECRET_KEY'
      )
      return null
    }

    const priceEnvKey =
      planTier === 'PROFESSIONAL' ? 'STRIPE_PRICE_ID_PROFESSIONAL' : 'STRIPE_PRICE_ID_ENTERPRISE'
    const priceId = this.config.get<string>(priceEnvKey)

    if (!priceId) {
      throw new BadRequestException(
        `${priceEnvKey} non configurato. ATTIVARE: impostare l'ID prezzo in .env`
      )
    }

    const tenant = await this.prisma.tenant.findUnique({
      where: { id: tenantId },
      select: {
        stripeCustomerId: true,
        pec: true,
        ragioneSociale: true,
        subscriptionStatus: true,
        subscriptionTier: true,
        stripeSubscriptionId: true,
      },
    })

    if (!tenant) {
      throw new NotFoundException('Tenant non trovato')
    }

    if (tenant.subscriptionStatus === SubscriptionStatus.SUSPENDED) {
      throw new ForbiddenException(
        "Account sospeso. Contatta il supporto per riattivare l'abbonamento."
      )
    }

    // Crea o recupera il Customer Stripe.
    let customerId = await this.stripeService.getOrCreateCustomer(tenantId, {
      stripeCustomerId: tenant.stripeCustomerId,
      email: tenant.pec ?? undefined,
      name: tenant.ragioneSociale,
    })

    // Salva il customerId se è la prima volta.
    if (!tenant.stripeCustomerId) {
      const { count } = await this.prisma.tenant.updateMany({
        where: { id: tenantId, stripeCustomerId: null },
        data: { stripeCustomerId: customerId },
      })
      if (count === 0) {
        // Un'altra richiesta ha salvato il suo Customer nel frattempo: vale quello. Con due Customer
        // il controllo sugli abbonamenti vivi non vedrebbe quello dell'altro.
        const salvato = await this.prisma.tenant.findUnique({
          where: { id: tenantId },
          select: { stripeCustomerId: true },
        })
        customerId = salvato?.stripeCustomerId ?? customerId
      }
    }

    const checkoutUrl = await this.conLockCheckout(tenantId, async () => {
      // Prima si chiudono i checkout aperti, poi si cercano abbonamenti vivi: cosi' un pagamento
      // concluso in mezzo si vede. Il cambio di piano di chi gia' paga passa dal Billing Portal.
      await this.stripeService.scadiCheckoutAperti(customerId)
      const vivo = await this.stripeService.abbonamentoVivo(customerId, tenant.stripeSubscriptionId)
      if (vivo) {
        // Webhook perso o in ritardo: il nostro stato non e' quello che il cliente paga. Si riallinea
        // solo se differisce, perche' l'aggiornamento azzera i moduli personalizzati.
        const diverso =
          tenant.stripeSubscriptionId !== vivo.id ||
          tenant.subscriptionTier !== (this.tierDi(vivo) ?? tenant.subscriptionTier) ||
          tenant.subscriptionStatus !== this.mapStripeStatus(vivo.status)
        if (diverso && STATI_DA_RIALLINEARE.includes(vivo.status)) {
          await this.applySubscriptionUpdate(tenantId, vivo)
        }
        throw new ConflictException({
          error: 'ABBONAMENTO_GIA_ATTIVO',
          message:
            'L’azienda ha già un abbonamento: per cambiare piano o pagamento usa «Gestisci abbonamento».',
        })
      }
      return this.stripeService.createCheckoutSession({
        customerId,
        priceId,
        tenantId,
        piano: planTier,
        successUrl: `${baseUrl}/abbonamento?success=1`,
        cancelUrl: `${baseUrl}/abbonamento?cancelled=1`,
      })
    })

    this.logger.log(`Checkout session creata per tenant ${tenantId} → piano ${planTier}`)
    return checkoutUrl
  }

  /**
   * Un checkout per volta per azienda: due richieste insieme non troverebbero nulla da chiudere e
   * aprirebbero due pagine di pagamento. Chi arriva secondo non aspetta: 409 `CHECKOUT_IN_CORSO`.
   */
  private async conLockCheckout<T>(tenantId: string, azione: () => Promise<T>): Promise<T> {
    const esito = await this.provaLock(tenantId, azione)
    if (!esito.preso) {
      throw new ConflictException({
        error: 'CHECKOUT_IN_CORSO',
        message: 'Un’altra richiesta di pagamento è in corso: riprova fra poco.',
      })
    }
    return esito.valore
  }

  /**
   * Gli eventi di un'azienda uno per volta: in due insieme, chi ha letto Stripe prima potrebbe scrivere
   * per ultimo. L'attesa non tiene connessioni al database; se dura troppo, l'errore fa ritentare Stripe.
   */
  private async inFila(tenantId: string, azione: () => Promise<void>): Promise<void> {
    for (let i = 0; i < TENTATIVI_IN_FILA; i++) {
      if ((await this.provaLock(tenantId, azione)).preso) return
      await new Promise(r => setTimeout(r, PAUSA_IN_FILA_MS))
    }
    throw new Error(`Abbonamento di ${tenantId} occupato da un'altra operazione`)
  }

  /** Esegue `azione` solo se nessun altro lavora sull'abbonamento dell'azienda. */
  private provaLock<T>(
    tenantId: string,
    azione: () => Promise<T>
  ): Promise<{ preso: false } | { preso: true; valore: T }> {
    return this.prisma.$transaction(
      async tx => {
        const [r] = await tx.$queryRaw<{ preso: boolean }[]>`
          SELECT pg_try_advisory_xact_lock(hashtextextended(${`billing_checkout:${tenantId}`}, 0)) AS preso`
        if (!r.preso) return { preso: false as const }
        return { preso: true as const, valore: await azione() }
      },
      { timeout: 90_000, maxWait: 5_000 }
    )
  }

  /**
   * Crea una Billing Portal Session per la gestione self-service.
   * @returns URL del Billing Portal Stripe, o null se Stripe non abilitato.
   */
  async createBillingPortalSession(tenantId: string, baseUrl: string): Promise<string | null> {
    await this.assertRadiceDelGruppo(tenantId)

    if (!this.stripeService.isEnabled) {
      this.logger.warn('createBillingPortalSession: Stripe non abilitato (no-op)')
      return null
    }

    const tenant = await this.prisma.tenant.findUnique({
      where: { id: tenantId },
      select: { stripeCustomerId: true },
    })

    if (!tenant?.stripeCustomerId) {
      throw new BadRequestException(
        'Nessun abbonamento Stripe attivo. Effettua prima un upgrade del piano.'
      )
    }

    return this.stripeService.createBillingPortalSession({
      customerId: tenant.stripeCustomerId,
      returnUrl: `${baseUrl}/abbonamento`,
    })
  }

  /**
   * Rifiuta le operazioni di pagamento avviate da un'azienda figlia.
   *
   * Senza questo blocco una figlia potrebbe aprire un checkout e scrivere
   * `stripeCustomerId`/`stripeSubscriptionId` su un tenant non radice: un
   * secondo contratto dentro lo stesso gruppo, che il risolutore del contratto
   * ignora. Il cliente pagherebbe senza che cambi nulla.
   *
   * @throws ForbiddenException se il tenant non è la radice del gruppo.
   */
  private async assertRadiceDelGruppo(tenantId: string): Promise<void> {
    const radiceId = await this.contratto.risolviRadice(tenantId)
    if (radiceId !== tenantId) {
      throw new ForbiddenException("L'abbonamento si gestisce dall'azienda madre del gruppo.")
    }
  }

  /**
   * Processa un evento webhook Stripe.
   * Idempotente: gli eventi già processati vengono ignorati.
   *
   * Eventi gestiti:
   *  - checkout.session.completed
   *  - customer.subscription.updated
   *  - customer.subscription.deleted
   *  - invoice.payment_failed
   *  - invoice.payment_succeeded
   */
  async processWebhookEvent(event: Stripe.Event): Promise<void> {
    // Idempotenza: ignora eventi già processati.
    if (this.processedEvents.has(event.id)) {
      this.logger.log(`Evento webhook ${event.id} già processato — ignorato`)
      return
    }
    // Marca come processato (con timestamp per pulizia periodica).
    this.processedEvents.set(event.id, new Date())
    // Pulizia eventi più vecchi di 25 ore (oltre la finestra di retry Stripe).
    this.evictOldEvents()

    this.logger.log(`Processing webhook Stripe: ${event.type} (id=${event.id})`)

    try {
      switch (event.type) {
        case 'checkout.session.completed':
          await this.handleCheckoutCompleted(event.data.object as Stripe.Checkout.Session)
          break
        case 'customer.subscription.updated':
          await this.handleSubscriptionUpdated(event.data.object as Stripe.Subscription)
          break
        case 'customer.subscription.deleted':
          await this.handleSubscriptionDeleted(event.data.object as Stripe.Subscription)
          break
        case 'invoice.payment_failed':
          await this.handlePaymentFailed(event.data.object as Stripe.Invoice)
          break
        case 'invoice.payment_succeeded':
          await this.handlePaymentSucceeded(event.data.object as Stripe.Invoice)
          break
        default:
          this.logger.log(`Evento Stripe non gestito: ${event.type}`)
      }
    } catch (error) {
      // Rimuovi dall'idempotency cache così che venga ritentato.
      this.processedEvents.delete(event.id)
      this.logger.error(`Errore processing webhook ${event.id}:`, error)
      throw error
    }
  }

  // ─── Handler eventi webhook ──────────────────────────────────────────────

  private async handleCheckoutCompleted(session: Stripe.Checkout.Session): Promise<void> {
    const tenantId = session.metadata?.tenantId
    if (!tenantId) {
      this.logger.warn('checkout.session.completed: tenantId assente nel metadata')
      return
    }

    const subscriptionId =
      typeof session.subscription === 'string' ? session.subscription : session.subscription?.id

    if (!subscriptionId) {
      this.logger.warn('checkout.session.completed: subscriptionId assente')
      return
    }

    await this.inFila(tenantId, () =>
      this.attivaDaCheckout(tenantId, subscriptionId, pianoAcquistato(session.metadata))
    )
  }

  private async attivaDaCheckout(
    tenantId: string,
    subscriptionId: string,
    piano: SubscriptionTier | null
  ): Promise<void> {
    // La sessione del webhook non porta i line_items: piano, stato e scadenza si leggono
    // dall'abbonamento. Se Stripe non risponde l'errore esce e il webhook viene ritentato.
    const subscription = await this.stripeService.abbonamento(subscriptionId)
    if (STATI_CHIUSI.includes(subscription.status)) {
      this.logger.warn(
        `checkout.session.completed: ${subscriptionId} gia' chiuso, tenant ${tenantId} invariato`
      )
      return
    }

    // Prezzo non riconosciuto all'attivazione: vale il piano acquistato, cosi' chi ha pagato ha il servizio.
    await this.applySubscriptionUpdate(tenantId, subscription, piano)
  }

  /**
   * L'evento dice solo quale abbonamento e' cambiato: puo' arrivare in ritardo o fuori ordine, quindi lo
   * stato si rilegge da Stripe. Se Stripe non risponde l'errore esce e il webhook viene ritentato.
   */
  private async handleSubscriptionUpdated(evento: Stripe.Subscription): Promise<void> {
    const tenantId =
      evento.metadata?.tenantId ||
      (
        await this.findTenantByCustomerId(
          typeof evento.customer === 'string' ? evento.customer : evento.customer.id
        )
      )?.id
    if (!tenantId) {
      this.logger.warn('subscription.updated: tenant non trovato')
      return
    }

    await this.inFila(tenantId, async () => {
      const tenant = await this.prisma.tenant.findUnique({
        where: { id: tenantId },
        select: { stripeSubscriptionId: true },
      })
      if (!tenant) {
        this.logger.warn('subscription.updated: tenant non trovato')
        return
      }

      const attuale = await this.stripeService.abbonamento(evento.id)
      if (STATI_CHIUSI.includes(attuale.status)) {
        this.logger.warn(`subscription.updated: ${evento.id} gia' chiuso, ${tenantId} invariato`)
        return
      }
      const registrato = tenant.stripeSubscriptionId
      const subentra = registrato !== evento.id
      if (registrato && subentra && (await this.eInCorso(registrato))) {
        this.logger.warn(
          `subscription.updated: ${evento.id} non e' l'abbonamento in uso di ${tenantId}, ignorato`
        )
        return
      }
      // Il piano scritto al checkout vale solo all'attivazione: dopo, il cliente puo' averlo cambiato.
      await this.applySubscriptionUpdate(
        tenantId,
        attuale,
        subentra ? pianoAcquistato(attuale.metadata) : null
      )
    })
  }

  /** L'abbonamento registrato vale ancora come contratto? Uno che Stripe non conosce piu' no. */
  private async eInCorso(subscriptionId: string): Promise<boolean> {
    try {
      const { status } = await this.stripeService.abbonamento(subscriptionId)
      return STATI_DA_RIALLINEARE.includes(status)
    } catch (errore) {
      if ((errore as { code?: unknown } | null)?.code === 'resource_missing') return false
      throw errore
    }
  }

  private async handleSubscriptionDeleted(subscription: Stripe.Subscription): Promise<void> {
    const customerId =
      typeof subscription.customer === 'string' ? subscription.customer : subscription.customer.id

    const trovato = await this.findTenantByCustomerId(customerId)
    if (!trovato) {
      this.logger.warn('subscription.deleted: tenant non trovato per customerId', customerId)
      return
    }
    await this.inFila(trovato.id, () => this.chiudiAbbonamento(subscription, customerId))
  }

  private async chiudiAbbonamento(
    subscription: Stripe.Subscription,
    customerId: string
  ): Promise<void> {
    // Riletto in fila: un altro evento puo' aver cambiato l'abbonamento registrato nell'attesa.
    const tenant = await this.findTenantByCustomerId(customerId)
    if (!tenant) return
    if (tenant.stripeSubscriptionId && tenant.stripeSubscriptionId !== subscription.id) {
      // Cancellato un doppione, non l'abbonamento in uso: il piano pagato resta.
      this.logger.warn(
        `subscription.deleted: ${subscription.id} non e' l'abbonamento in uso di ${tenant.id}, ignorato`
      )
      return
    }
    // Il cancellato era quello registrato, ma il cliente puo' averne un altro che paga ancora.
    const altro = await this.stripeService.abbonamentoVivo(customerId)
    if (altro && altro.id !== subscription.id && STATI_DA_RIALLINEARE.includes(altro.status)) {
      await this.applySubscriptionUpdate(tenant.id, altro)
      this.logger.warn(`subscription.deleted: ${tenant.id} passa all'altro abbonamento ${altro.id}`)
      return
    }

    await this.prisma.tenant.update({
      where: { id: tenant.id },
      data: {
        subscriptionStatus: SubscriptionStatus.EXPIRED,
        subscriptionTier: SubscriptionTier.TRIAL,
        stripeSubscriptionId: null,
        subscriptionEnd: new Date(),
        // Ripristina le feature al piano TRIAL (null = derivate dal piano, non override fisso)
        featureFlags: Prisma.DbNull,
        featureTolte: Prisma.DbNull,
        firLimitPerMonth: 10,
        userLimitTotal: 2,
      },
    })

    this.logger.log(`Abbonamento cancellato: tenant=${tenant.id} → declassato a TRIAL/EXPIRED`)
  }

  private async handlePaymentFailed(invoice: Stripe.Invoice): Promise<void> {
    const customerId =
      typeof invoice.customer === 'string' ? invoice.customer : invoice.customer?.id
    if (!customerId) return

    const tenant = await this.findTenantByCustomerId(customerId)
    if (!tenant) return
    if (this.fatturaDiUnDoppione(invoice, tenant)) {
      this.logger.warn(`payment_failed di un abbonamento non in uso di ${tenant.id}, ignorato`)
      return
    }

    await this.prisma.tenant.update({
      where: { id: tenant.id },
      data: { subscriptionStatus: SubscriptionStatus.SUSPENDED },
    })

    this.logger.warn(`Pagamento fallito: tenant=${tenant.id} → SUSPENDED`)
  }

  private async handlePaymentSucceeded(invoice: Stripe.Invoice): Promise<void> {
    const customerId =
      typeof invoice.customer === 'string' ? invoice.customer : invoice.customer?.id
    if (!customerId) return

    const tenant = await this.findTenantByCustomerId(customerId)
    if (!tenant) return

    if (this.fatturaDiUnDoppione(invoice, tenant)) return

    // Ripristina ACTIVE se era SUSPENDED (pagamento risolto).
    if (tenant.subscriptionStatus === SubscriptionStatus.SUSPENDED) {
      await this.prisma.tenant.update({
        where: { id: tenant.id },
        data: { subscriptionStatus: SubscriptionStatus.ACTIVE },
      })
      this.logger.log(`Pagamento riuscito: tenant=${tenant.id} → ACTIVE`)
    }
  }

  // ─── Utilities ────────────────────────────────────────────────────────────

  /** Il piano del prezzo pagato, o null se il prezzo non e' fra quelli configurati. */
  private tierDi(subscription: Stripe.Subscription): SubscriptionTier | null {
    const priceId = subscription.items?.data[0]?.price?.id
    return (priceId && this.priceIds[priceId]) || null
  }

  /** Errore di configurazione, da correggere a mano. Solo identificativi, nessun dato personale. */
  private segnalaPrezzoNonConfigurato(tenantId: string, subscription: Stripe.Subscription): void {
    const prezzo = subscription.items?.data[0]?.price?.id ?? 'assente'
    this.logger.error(
      `Prezzo Stripe non configurato: prezzo=${prezzo} sub=${subscription.id} tenant=${tenantId}`
    )
    this.segnala('Prezzo Stripe non configurato', {
      tenantId,
      prezzo,
      abbonamento: subscription.id,
    })
  }

  private nonApplicabile(tenantId: string, subscription: Stripe.Subscription): void {
    const { id, status } = subscription
    if (status === 'incomplete') {
      // Primo pagamento ancora in corso: quando riesce, Stripe manda un altro evento.
      this.logger.log(`Primo pagamento in corso: sub=${id} tenant=${tenantId}, invariato`)
      return
    }
    this.logger.error(`Stato Stripe non applicabile: ${status} sub=${id} tenant=${tenantId}`)
    this.segnala('Stato Stripe non applicabile', { tenantId, stato: status, abbonamento: id })
  }

  private segnala(messaggio: string, tags: Record<string, string>): void {
    try {
      Sentry.captureMessage(messaggio, { level: 'error', tags })
    } catch {
      // Bugsink irraggiungibile: l'esito del webhook non cambia
    }
  }

  /** La fattura riguarda un abbonamento diverso da quello registrato (un doppione). */
  private fatturaDiUnDoppione(
    invoice: Stripe.Invoice,
    tenant: { stripeSubscriptionId: string | null }
  ): boolean {
    const id =
      typeof invoice.subscription === 'string' ? invoice.subscription : invoice.subscription?.id
    return !!id && !!tenant.stripeSubscriptionId && id !== tenant.stripeSubscriptionId
  }

  /**
   * Con un prezzo non configurato si aggiornano solo stato e scadenza, e il piano resta (o vale
   * `acquistato`). Non si lancia: ritentare il webhook non correggerebbe la configurazione.
   */
  private async applySubscriptionUpdate(
    tenantId: string,
    subscription: Stripe.Subscription,
    acquistato: SubscriptionTier | null = null
  ): Promise<void> {
    const status = this.mapStripeStatus(subscription.status)
    if (!status) {
      this.nonApplicabile(tenantId, subscription)
      return
    }
    const tierPagato = this.tierDi(subscription)
    if (!tierPagato) this.segnalaPrezzoNonConfigurato(tenantId, subscription)
    const tier = tierPagato ?? acquistato
    const subscriptionEnd = subscription.current_period_end
      ? new Date(subscription.current_period_end * 1000)
      : null

    await this.updateTenantSubscription(tenantId, {
      stripeSubscriptionId: subscription.id,
      tier,
      status,
      subscriptionEnd,
    })
    this.logger.log(`Abbonamento allineato: tenant=${tenantId} sub=${subscription.id} → ${status}`)
  }

  private async updateTenantSubscription(
    tenantId: string,
    params: {
      stripeSubscriptionId?: string
      /** Null = piano, limiti e moduli restano quelli di prima. */
      tier: SubscriptionTier | null
      status: SubscriptionStatus
      subscriptionEnd?: Date | null
    }
  ): Promise<void> {
    await this.prisma.tenant.update({
      where: { id: tenantId },
      data: {
        subscriptionStatus: params.status,
        ...(params.stripeSubscriptionId
          ? { stripeSubscriptionId: params.stripeSubscriptionId }
          : {}),
        ...(params.subscriptionEnd !== undefined
          ? { subscriptionEnd: params.subscriptionEnd }
          : {}),
        // Reset featureFlags a null → si derivano dal piano (fix feature-flag propagation).
        // Non usare override fisso: così i nuovi piani vengono automaticamente applicati.
        ...(params.tier
          ? {
              subscriptionTier: params.tier,
              featureFlags: Prisma.DbNull,
              featureTolte: Prisma.DbNull,
              ...this.getLimitsForTier(params.tier),
            }
          : {}),
      },
    })
  }

  private getLimitsForTier(tier: SubscriptionTier): {
    firLimitPerMonth: number
    userLimitTotal: number
  } {
    switch (tier) {
      case SubscriptionTier.TRIAL:
        return { firLimitPerMonth: 10, userLimitTotal: 2 }
      case SubscriptionTier.PROFESSIONAL:
        return { firLimitPerMonth: 200, userLimitTotal: 5 }
      case SubscriptionTier.ENTERPRISE:
        return { firLimitPerMonth: 0, userLimitTotal: 0 } // 0 = illimitato
      default:
        return { firLimitPerMonth: 10, userLimitTotal: 2 }
    }
  }

  /** Null = lo stato non dice se il servizio e' pagato: l'azienda resta com'e'. */
  private mapStripeStatus(stripeStatus: Stripe.Subscription.Status): SubscriptionStatus | null {
    switch (stripeStatus) {
      case 'active':
        return SubscriptionStatus.ACTIVE
      case 'trialing':
        return SubscriptionStatus.TRIAL
      case 'past_due':
      case 'unpaid':
        return SubscriptionStatus.SUSPENDED
      case 'canceled':
      case 'incomplete_expired':
        return SubscriptionStatus.EXPIRED
      default:
        return null
    }
  }

  private async findTenantByCustomerId(customerId: string) {
    return this.prisma.tenant.findFirst({
      where: { stripeCustomerId: customerId },
      select: { id: true, subscriptionStatus: true, stripeSubscriptionId: true },
    })
  }

  /** Rimuove eventi più vecchi di 25 ore dalla cache idempotenza. */
  private evictOldEvents(): void {
    const cutoff = new Date(Date.now() - 25 * 60 * 60 * 1000)
    for (const [id, ts] of this.processedEvents.entries()) {
      if (ts < cutoff) {
        this.processedEvents.delete(id)
      }
    }
  }
}
