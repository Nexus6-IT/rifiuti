/**
 * BillingService — logica di business per il billing SaaS.
 *
 * Gestisce:
 *  - Creazione sessioni checkout/portal Stripe
 *  - Aggiornamento dello stato di abbonamento del tenant
 *  - Processing degli eventi webhook (idempotente: elenco in memoria, una sola istanza)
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

/**
 * Quanto un abbonamento vale come contratto: 2 pagato, 1 da saldare, 0 non e' un contratto in corso
 * (`incomplete`, `paused`, chiuso, sconosciuto). Un altro subentra solo se vale di piu'.
 */
function valore(stato: Stripe.Subscription.Status | undefined): 0 | 1 | 2 {
  if (stato === 'active' || stato === 'trialing') return 2
  if (stato === 'past_due' || stato === 'unpaid') return 1
  return 0
}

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

  /** Eventi in elaborazione adesso: una seconda consegna deve ritentare, non risultare elaborata. */
  private readonly eventiInCorso = new Set<string>()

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

    let nonPagatoInProva = false
    const checkoutUrl = await this.conLockCheckout(tenantId, async tx => {
      // Prima si chiudono i checkout aperti, poi si cercano abbonamenti vivi: cosi' un pagamento
      // concluso in mezzo si vede. Il cambio di piano di chi gia' paga passa dal Billing Portal.
      await this.stripeService.scadiCheckoutAperti(customerId)
      // Riletta col lock: un evento puo' averla cambiata nel frattempo.
      const azienda = (await this.leggiAzienda(tx, tenantId)) ?? tenant
      const vivo = await this.stripeService.abbonamentoVivo(
        customerId,
        azienda.stripeSubscriptionId
      )
      if (vivo) {
        // Webhook perso o in ritardo: il nostro stato non e' quello che il cliente paga. Si riallinea
        // solo se differisce, perche' l'aggiornamento azzera i moduli personalizzati.
        const nuovo = azienda.stripeSubscriptionId !== vivo.id
        const diverso =
          nuovo ||
          azienda.subscriptionTier !== (this.tierDi(vivo) ?? azienda.subscriptionTier) ||
          azienda.subscriptionStatus !== this.mapStripeStatus(vivo.status)
        // In prova e senza alcun abbonamento registrato, uno non pagato non sospende l'azienda.
        // Con un abbonamento registrato, anche diverso da questo, si riallinea come sempre.
        nonPagatoInProva =
          !azienda.stripeSubscriptionId &&
          valore(vivo.status) === 1 &&
          azienda.subscriptionStatus === SubscriptionStatus.TRIAL
        if (diverso && valore(vivo.status) > 0 && !nonPagatoInProva) {
          await this.applySubscriptionUpdate(tx, tenantId, vivo, {
            acquistato: nuovo ? pianoAcquistato(vivo.metadata) : null,
          })
        }
        // Il 409 si lancia fuori: qui annullerebbe la transazione, e con lei il riallineamento.
        return null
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
    if (checkoutUrl === null) {
      throw new ConflictException({
        error: 'ABBONAMENTO_GIA_ATTIVO',
        message: nonPagatoInProva
          ? 'C’è già un abbonamento con un pagamento non riuscito: aggiorna il pagamento da «Gestisci abbonamento».'
          : 'L’azienda ha già un abbonamento: per cambiare piano o pagamento usa «Gestisci abbonamento».',
      })
    }

    this.logger.log(`Checkout session creata per tenant ${tenantId} → piano ${planTier}`)
    return checkoutUrl
  }

  /**
   * Un checkout per volta per azienda: due richieste insieme non troverebbero nulla da chiudere e
   * aprirebbero due pagine di pagamento. Chi arriva secondo non aspetta: 409 `CHECKOUT_IN_CORSO`.
   */
  private async conLockCheckout<T>(
    tenantId: string,
    azione: (tx: Prisma.TransactionClient) => Promise<T>
  ): Promise<T> {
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
  private async inFila(
    tenantId: string,
    azione: (tx: Prisma.TransactionClient) => Promise<void>
  ): Promise<void> {
    for (let i = 0; i < TENTATIVI_IN_FILA; i++) {
      if ((await this.provaLock(tenantId, azione)).preso) return
      await new Promise(r => setTimeout(r, PAUSA_IN_FILA_MS))
    }
    throw new Error(`Abbonamento di ${tenantId} occupato da un'altra operazione`)
  }

  /**
   * Esegue `azione` solo se nessun altro lavora sull'abbonamento dell'azienda. Letture e scritture
   * passano da `tx`: una sola connessione, e se la transazione scade non si scrive senza lock.
   */
  private provaLock<T>(
    tenantId: string,
    azione: (tx: Prisma.TransactionClient) => Promise<T>
  ): Promise<{ preso: false } | { preso: true; valore: T }> {
    return this.prisma.$transaction(
      async tx => {
        const [r] = await tx.$queryRaw<{ preso: boolean }[]>`
          SELECT pg_try_advisory_xact_lock(hashtextextended(${`billing_checkout:${tenantId}`}, 0)) AS preso`
        if (!r.preso) return { preso: false as const }
        return { preso: true as const, valore: await azione(tx) }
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
    if (this.eventiInCorso.has(event.id)) {
      // Se la prima consegna fallisse, un 200 qui farebbe perdere l'evento.
      throw new Error(`Evento webhook ${event.id} in elaborazione`)
    }
    this.eventiInCorso.add(event.id)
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
        case 'invoice.payment_succeeded':
          await this.handleEsitoPagamento(event.data.object as Stripe.Invoice)
          break
        default:
          this.logger.log(`Evento Stripe non gestito: ${event.type}`)
      }
      // Solo alla fine: un evento non riuscito deve poter essere ritentato.
      this.processedEvents.set(event.id, new Date())
    } catch (error) {
      this.logger.error(`Errore processing webhook ${event.id}:`, error)
      throw error
    } finally {
      this.eventiInCorso.delete(event.id)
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

    await this.inFila(tenantId, tx =>
      this.allineaAbbonamento(tx, tenantId, subscriptionId, {
        acquistato: pianoAcquistato(session.metadata),
      })
    )
  }

  private async handleSubscriptionUpdated(evento: Stripe.Subscription): Promise<void> {
    await this.allineaDaEvento(evento, 'subscription.updated')
  }

  private async handleSubscriptionDeleted(evento: Stripe.Subscription): Promise<void> {
    await this.allineaDaEvento(evento, 'subscription.deleted')
  }

  private async allineaDaEvento(evento: Stripe.Subscription, tipo: string): Promise<void> {
    const tenantId = evento.metadata?.tenantId || (await this.tenantDelCliente(evento.customer))
    if (!tenantId) {
      this.logger.warn(`${tipo}: tenant non trovato`)
      return
    }
    await this.inFila(tenantId, tx => this.allineaAbbonamento(tx, tenantId, evento.id))
  }

  /** Pagamento riuscito o fallito: arriva a ogni rinnovo, quindi piano e moduli non si toccano. */
  private async handleEsitoPagamento(invoice: Stripe.Invoice): Promise<void> {
    const tenantId = await this.tenantDelCliente(invoice.customer)
    if (!tenantId) return
    const id =
      typeof invoice.subscription === 'string' ? invoice.subscription : invoice.subscription?.id
    await this.inFila(tenantId, tx =>
      this.allineaAbbonamento(tx, tenantId, id ?? null, { soloStato: true })
    )
  }

  /**
   * L'unico punto che decide quale abbonamento vale per l'azienda, e con quale stato. Da chiamare in
   * fila. L'evento dice solo quale abbonamento guardare: puo' arrivare in ritardo o fuori ordine, quindi
   * gli stati si rileggono da Stripe. Se Stripe non risponde l'errore esce e il webhook viene ritentato.
   *
   * @param abbonamentoId - Null se l'evento non lo dice: si rilegge quello registrato.
   */
  private async allineaAbbonamento(
    tx: Prisma.TransactionClient,
    tenantId: string,
    abbonamentoId: string | null,
    opzioni: { acquistato?: SubscriptionTier | null; soloStato?: boolean } = {}
  ): Promise<void> {
    const azienda = await this.leggiAzienda(tx, tenantId)
    if (!azienda) {
      this.logger.warn(`Evento Stripe: tenant ${tenantId} non trovato`)
      return
    }
    const registratoId = azienda.stripeSubscriptionId
    const id = abbonamentoId ?? registratoId
    if (!id) return
    const attuale = await this.stripeService.abbonamento(id)

    if (id === registratoId) {
      if (STATI_CHIUSI.includes(attuale.status)) {
        await this.chiudiAbbonamento(tx, tenantId, id, azienda.stripeCustomerId)
      } else {
        await this.applySubscriptionUpdate(tx, tenantId, attuale, {
          soloStato: opzioni.soloStato,
        })
      }
      return
    }

    // Senza un abbonamento registrato subentra solo uno pagato: il primo pagamento non riuscito non
    // deve sospendere un'azienda in prova.
    const inUso = registratoId ? valore(await this.statoSeEsiste(registratoId)) : 1
    if (valore(attuale.status) > inUso) {
      await this.applySubscriptionUpdate(tx, tenantId, attuale, {
        acquistato: opzioni.acquistato ?? pianoAcquistato(attuale.metadata),
      })
      return
    }
    const inAttesa = !this.mapStripeStatus(attuale.status)
    if (inAttesa && (!registratoId || inUso === 0)) this.nonApplicabile(tenantId, attuale)
    else
      this.logger.warn(`Abbonamento ${id} (${attuale.status}) non in uso di ${tenantId}, ignorato`)
  }

  /** Stato attuale su Stripe; assente se Stripe non conosce piu' l'abbonamento. */
  private async statoSeEsiste(id: string): Promise<Stripe.Subscription.Status | undefined> {
    try {
      return (await this.stripeService.abbonamento(id)).status
    } catch (errore) {
      if ((errore as { code?: unknown } | null)?.code === 'resource_missing') return undefined
      throw errore
    }
  }

  /** L'abbonamento registrato e' chiuso: passa a un altro ancora in corso, o l'azienda scade. */
  private async chiudiAbbonamento(
    tx: Prisma.TransactionClient,
    tenantId: string,
    chiusoId: string,
    customerId: string | null
  ): Promise<void> {
    const altro = customerId ? await this.stripeService.abbonamentoVivo(customerId) : null
    if (altro && altro.id !== chiusoId && valore(altro.status) > 0) {
      await this.applySubscriptionUpdate(tx, tenantId, altro, {
        acquistato: pianoAcquistato(altro.metadata),
      })
      this.logger.warn(`Abbonamento ${chiusoId} chiuso: ${tenantId} passa all'altro ${altro.id}`)
      return
    }

    await tx.tenant.update({
      where: { id: tenantId },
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

    this.logger.log(`Abbonamento cancellato: tenant=${tenantId} → declassato a TRIAL/EXPIRED`)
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

  /**
   * Con un prezzo non configurato si aggiornano solo stato e scadenza, e il piano resta (o vale
   * `acquistato`). Non si lancia: ritentare il webhook non correggerebbe la configurazione.
   * Un piano riconosciuto azzera i moduli personalizzati: con `soloStato` il piano non si guarda.
   */
  private async applySubscriptionUpdate(
    tx: Prisma.TransactionClient,
    tenantId: string,
    subscription: Stripe.Subscription,
    {
      acquistato = null,
      soloStato = false,
    }: { acquistato?: SubscriptionTier | null; soloStato?: boolean } = {}
  ): Promise<void> {
    const status = this.mapStripeStatus(subscription.status)
    if (!status) {
      this.nonApplicabile(tenantId, subscription)
      return
    }
    const tierPagato = this.tierDi(subscription)
    if (!tierPagato && !soloStato) this.segnalaPrezzoNonConfigurato(tenantId, subscription)
    const tier = soloStato ? null : (tierPagato ?? acquistato)
    const subscriptionEnd = subscription.current_period_end
      ? new Date(subscription.current_period_end * 1000)
      : null

    await this.updateTenantSubscription(tx, tenantId, {
      stripeSubscriptionId: subscription.id,
      tier,
      status,
      subscriptionEnd,
    })
    this.logger.log(`Abbonamento allineato: tenant=${tenantId} sub=${subscription.id} → ${status}`)
  }

  private async updateTenantSubscription(
    tx: Prisma.TransactionClient,
    tenantId: string,
    params: {
      stripeSubscriptionId?: string
      /** Null = piano, limiti e moduli restano quelli di prima. */
      tier: SubscriptionTier | null
      status: SubscriptionStatus
      subscriptionEnd?: Date | null
    }
  ): Promise<void> {
    await tx.tenant.update({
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

  private leggiAzienda(tx: Prisma.TransactionClient, tenantId: string) {
    return tx.tenant.findUnique({
      where: { id: tenantId },
      select: {
        stripeCustomerId: true,
        stripeSubscriptionId: true,
        subscriptionStatus: true,
        subscriptionTier: true,
      },
    })
  }

  private async tenantDelCliente(
    cliente: string | { id: string } | null
  ): Promise<string | undefined> {
    const customerId = typeof cliente === 'string' ? cliente : cliente?.id
    if (!customerId) return undefined
    const tenant = await this.prisma.tenant.findFirst({
      where: { stripeCustomerId: customerId },
      select: { id: true },
    })
    return tenant?.id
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
