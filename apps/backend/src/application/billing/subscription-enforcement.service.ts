/**
 * SubscriptionEnforcementService
 *
 * Applica i limiti di piano per ogni tenant:
 *  - firLimitPerMonth: blocco creazione FIR oltre il limite mensile.
 *  - userLimitTotal: blocco creazione utenti oltre la quota (già in UserAdminService;
 *    qui esposto come metodo condiviso).
 *  - subscriptionStatus SUSPENDED: blocco operazioni di scrittura (FIR, anagrafiche).
 *  - subscriptionEnd scaduto: tratta il tenant come EXPIRED.
 */

import { ConflictException, Injectable, ForbiddenException } from '@nestjs/common'
import { SubscriptionStatus, type Prisma } from '@prisma/client'
import { PrismaService } from '../../infrastructure/persistence/prisma.service'
import { ContrattoGruppoService } from './contratto-gruppo.service'
import { StripeService } from './stripe.service'

/**
 * Tetto di attesa di ogni lock della transaction che crea il FIR (quello del limite, poi quello
 * sul ritiro): due attese stanno sotto i 5 s di Prisma, cosi' chi aspetta troppo riceve un 55P03,
 * con rollback certo, invece di P2028.
 */
const LOCK_TIMEOUT_CREAZIONE_FIR = '2s'

/** 409 di una creazione di FIR che non ha potuto attendere il proprio turno: si puo' ripetere. */
export const creazioneConcorrente = () =>
  new ConflictException({
    error: 'OPERAZIONE_CONCORRENTE',
    message:
      'Un’altra creazione di FIR è in corso per questa azienda: riprova tra qualche secondo.',
  })

/** 409 quando non si sa se il FIR sia stato scritto: ripetere alla cieca potrebbe duplicarlo. */
export const creazioneNonConfermata = () =>
  new ConflictException({
    error: 'OPERAZIONE_CONCORRENTE',
    message:
      'La creazione del formulario non ha avuto risposta in tempo: controlla l’elenco dei formulari prima di riprovare.',
  })

@Injectable()
export class SubscriptionEnforcementService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly contratto: ContrattoGruppoService,
    private readonly stripe: StripeService
  ) {}

  /**
   * Verifica che il tenant non sia SUSPENDED o EXPIRED.
   * Da chiamare prima di qualsiasi operazione di scrittura significativa
   * (creazione FIR, anagrafiche, movimenti registro).
   *
   * @throws ForbiddenException con messaggio localizzato in italiano.
   */
  async assertNotSuspended(tenantId: string): Promise<void> {
    // Il contratto vive sulla radice del gruppo: una figlia non ha un
    // abbonamento proprio, eredita quello della madre.
    const tenant = await this.contratto.caricaContratto(tenantId)

    if (!tenant) return // Tenant non trovato: lascia che altri meccanismi gestiscano (es. RLS)

    // Scadenza: se subscriptionEnd è nel passato, il tenant è scaduto.
    // La prova con data scade come l'abbonamento; senza data non scade.
    if (tenant.subscriptionEnd && tenant.subscriptionEnd < new Date()) {
      if (tenant.subscriptionStatus === SubscriptionStatus.ACTIVE) {
        throw new ForbiddenException(
          "L'abbonamento è scaduto. Rinnova il piano per continuare a operare."
        )
      }
      if (tenant.subscriptionStatus === SubscriptionStatus.TRIAL) {
        // Con la fatturazione spenta non si puo' comprare: non lo si promette.
        throw new ForbiddenException(
          this.stripe.isEnabled
            ? 'La prova è terminata. Accedi alla pagina Abbonamento per scegliere un piano.'
            : 'La prova è terminata. Contatta il tuo consulente per attivare un piano.'
        )
      }
    }

    if (tenant.subscriptionStatus === SubscriptionStatus.SUSPENDED) {
      throw new ForbiddenException(
        "L'account è sospeso (pagamento non ricevuto o non autorizzato). " +
          'Contatta il supporto o accedi alla pagina Abbonamento per ripristinare il servizio.'
      )
    }

    if (tenant.subscriptionStatus === SubscriptionStatus.EXPIRED) {
      throw new ForbiddenException(
        "L'abbonamento è scaduto. Accedi alla pagina Abbonamento per rinnovare il piano."
      )
    }
  }

  /**
   * Verifica il limite mensile FIR prima della creazione: controllo preventivo, che risponde
   * presto ma non basta contro richieste simultanee (vedi `controlloLimiteFir`).
   *
   * @param quanti - FIR che si stanno per creare insieme: devono starci tutti.
   * @throws ForbiddenException se il limite è raggiunto, con messaggio chiaro.
   */
  async assertFirLimitNotReached(tenantId: string, quanti = 1): Promise<void> {
    const limite = await this.limiteFirMensile(tenantId)
    if (limite === 0) return
    await this.verificaConteggioFir(this.prisma, tenantId, limite, quanti)
  }

  /**
   * Controllo da eseguire DENTRO la transaction che scrive il FIR: prende l'advisory lock
   * dell'azienda (rilasciato al commit) e riconta, cosi' due richieste simultanee non superano
   * il limite. Va preso come primo lock della transaction. `undefined` senza limite: nessun lock.
   *
   * Il contratto si legge qui, prima della transaction: sotto lock non si deve chiedere una
   * seconda connessione al pool.
   */
  async controlloLimiteFir(
    tenantId: string
  ): Promise<((transazione: unknown) => Promise<void>) | undefined> {
    const limite = await this.limiteFirMensile(tenantId)
    if (limite === 0) return undefined
    return async transazione => {
      const tx = transazione as Prisma.TransactionClient
      // Resta fino a fine transaction: vale anche per le attese della scrittura che segue.
      await tx.$executeRaw`SELECT set_config('lock_timeout', ${LOCK_TIMEOUT_CREAZIONE_FIR}, true)`
      try {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`fir_limite:${tenantId}`}, 0))`
      } catch (err) {
        if ((err as { meta?: { code?: unknown } }).meta?.code === '55P03') {
          throw creazioneConcorrente()
        }
        throw err
      }
      await this.verificaConteggioFir(tx, tenantId, limite, 1)
    }
  }

  /**
   * Limite 0 = illimitato (convenzione interna, ENTERPRISE); 0 anche per un tenant non trovato.
   * Il VALORE del tetto viene dal piano della madre; il CONTEGGIO resta della singola azienda
   * (tetto per azienda, non di gruppo).
   */
  private async limiteFirMensile(tenantId: string): Promise<number> {
    const tenant = await this.contratto.caricaContratto(tenantId)
    return tenant?.firLimitPerMonth ?? 0
  }

  /** Conta i FIR creati nel mese solare corrente (non annullati) e li confronta col limite. */
  private async verificaConteggioFir(
    client: Pick<Prisma.TransactionClient, 'fIR'>,
    tenantId: string,
    limite: number,
    quanti: number
  ): Promise<void> {
    // Inizio e fine del mese solare corrente.
    const now = new Date()
    const meseInizio = new Date(now.getFullYear(), now.getMonth(), 1)
    const meseFine = new Date(now.getFullYear(), now.getMonth() + 1, 1)

    const count = await client.fIR.count({
      where: {
        tenantId,
        createdAt: { gte: meseInizio, lt: meseFine },
        // Non contare i FIR annullati (status CANCELLED) nel limite mensile.
        status: { not: 'CANCELLED' },
      },
    })

    if (count >= limite) {
      throw new ForbiddenException(
        `Limite mensile FIR raggiunto (${count}/${limite}). ` +
          'Aggiorna il piano per creare più formulari o attendi il prossimo mese.'
      )
    }

    const restanti = limite - count
    if (quanti > restanti) {
      throw new ForbiddenException(
        `Limite mensile FIR: puoi crearne ancora al massimo ${restanti} su ${limite}. ` +
          'Selezionane meno o aggiorna il piano.'
      )
    }
  }

  /**
   * Verifica il limite totale utenti prima della creazione.
   * I SUPER_ADMIN e gli ADMIN non contano nel limite (solo OPERATOR/VIEWER).
   *
   * Nota: la stessa logica è applicata in UserAdminService; questo metodo
   * è pensato per riuso e test unitari.
   *
   * @throws ForbiddenException se il limite è raggiunto.
   */
  async assertUserLimitNotReached(tenantId: string, newRole: string): Promise<void> {
    // ADMIN non conta nel limite per design del sistema.
    if (newRole === 'ADMIN' || newRole === 'SUPER_ADMIN') return

    const tenant = await this.contratto.caricaContratto(tenantId)

    if (!tenant) return

    // Limite 0 = illimitato (convenzione interna, ENTERPRISE).
    if (tenant.userLimitTotal === 0) return

    const nonAdminCount = await this.prisma.user.count({
      where: {
        tenantId,
        role: { notIn: ['ADMIN', 'SUPER_ADMIN'] },
      },
    })

    if (nonAdminCount >= tenant.userLimitTotal) {
      throw new ForbiddenException(
        `Limite utenti del piano raggiunto (${nonAdminCount}/${tenant.userLimitTotal}). ` +
          'Aggiorna il piano per aggiungere più utenti.'
      )
    }
  }
}
