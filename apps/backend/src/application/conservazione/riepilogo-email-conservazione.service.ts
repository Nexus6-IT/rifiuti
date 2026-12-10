// Riepilogo giornaliero per email della conservazione a norma (G1, piano conservazione §6 punto 6).
//
// Gli avvisi di C9 sono solo in-app (`NotificationEscalationService` non inoltra i tipi `CONSERVAZIONE_*`: con k ADMIN
// darebbero k^2 email). Un obbligo con termine, pero', non puo' dipendere da chi apre l'app: ogni mattina, per ogni
// azienda con la conservazione attiva, una email agli ADMIN con i SOLI CONTEGGI di cio' che richiede una persona e il
// link all'elenco dei pacchetti. Niente numeri di FIR, partite IVA, nomi di file ne' altro dato dei documenti.
//
// Cosa si conta (stesso predicato di `AvvisiConservazioneService`, ma SENZA la deduplica degli eventi `NOTIFICATO`:
// qui contano gli avvisi nuovi E quelli ancora aperti, perche' l'email si ripete ogni giorno finche' il problema c'e'):
//   - pacchetti `ERRORE_VERSAMENTO` e `RIFIUTATO` dell'ambiente corrente, senza una versione piu' nuova («Riprova»);
//   - registri in scadenza: gruppi registro+anno con un pacchetto aperto (ne' `CONSERVATO` ne' `ANNULLATO`, senza
//     successore) la cui `scadenza_versamento` cade entro il preavviso di C9.
// Restano fuori `INCERTO` (lo risolve la riconciliazione), le esclusioni della preparazione, `ANNULLATO` e i pacchetti
// dell'altro ambiente. Tutti i conteggi a zero = nessuna email.
//
// Una sola email al giorno (giorno di Roma) per azienda anche con piu' istanze: `SET NX EX` su Redis. Se Redis non
// risponde non si invia (un giorno saltato e' meglio di due email) e si riprova al giro dopo. Un errore SMTP rilascia
// la chiave. Destinatari (H5, G1 M2): gli ADMIN attivi dell'azienda, il proprietario attivo e gli ADMIN da associazione
// consulente valida (`DestinatariAdminAziendaService`), una email a testa; i disabilitati mai (SUPER_ADMIN e' un ruolo
// di piattaforma, non l'amministratore dell'azienda; gli avvisi in-app di C9 non cambiano).
import { Inject, Injectable, Logger, OnModuleDestroy } from '@nestjs/common'
import type { Cluster, Redis } from 'ioredis'
import { TenantContext } from '../../core/context/tenant-context'
import { giornoItaliano } from '../../core/time/anno-italiano'
import { RedisConfig } from '../../infrastructure/cache/redis.config'
import { EmailService } from '../../infrastructure/email/email.service'
import { TemplateService } from '../../infrastructure/email/template.service'
import { segnalaErroreJob } from '../../core/monitoring/segnala-errore-job'
import { PrismaService } from '../../infrastructure/persistence/prisma.service'
import { DestinatariAdminAziendaService } from '../notifications/destinatari-admin-azienda'
import { PREAVVISO_SCADENZA_GIORNI } from './avvisi-conservazione.service'

const GIORNO_MS = 86_400_000
const URL_LISTA = '/conservazione/pacchetti'
/** La chiave dura piu' di un giorno: copre il cambio di giorno e un orologio sfasato fra istanze. */
export const SCADENZA_CHIAVE_RIEPILOGO_SECONDI = 36 * 3600

export interface ConteggiRiepilogo {
  pacchettiInErrore: number
  pacchettiRifiutati: number
  registriInScadenza: number
}

export interface StatoRiepilogo {
  conteggi: ConteggiRiepilogo
  /** Indirizzi degli amministratori dell'azienda (ADMIN attivi, proprietario, ADMIN consulenti). */
  destinatari: string[]
}

export type EsitoRiepilogoAzienda =
  | { esito: 'INVIATA'; destinatari: number; falliti: number; conteggi: ConteggiRiepilogo }
  | { esito: 'NESSUN_AVVISO' }
  | { esito: 'NON_APPLICABILE' }
  | { esito: 'SENZA_DESTINATARI' }
  | { esito: 'GIA_INVIATA' }
  | { esito: 'REDIS_NON_DISPONIBILE' }

/** Registro «una email per azienda e giorno». */
export interface RiepilogoGiornalieroStore {
  /** true se la chiave del giorno e' stata presa adesso, false se c'era gia'. Lancia se Redis non risponde. */
  acquisisci(tenantId: string, giorno: string): Promise<boolean>
  /** Toglie la chiave (invio fallito). Non lancia mai. */
  rilascia(tenantId: string, giorno: string): Promise<void>
}

export const RIEPILOGO_CONSERVAZIONE_STORE = Symbol('RIEPILOGO_CONSERVAZIONE_STORE')

export function chiaveRiepilogoConservazione(tenantId: string, giorno: string): string {
  return `conservazione:riepilogo:${tenantId}:${giorno}`
}

type ClienteRedisMinimo = Pick<Redis, 'set' | 'del'>

/** `SET conservazione:riepilogo:{tenant}:{giorno} 1 EX 36h NX`: atomico fra istanze, scade da solo. */
export class RiepilogoGiornalieroStoreRedis implements RiepilogoGiornalieroStore {
  constructor(
    private readonly cliente: () => Promise<ClienteRedisMinimo> | ClienteRedisMinimo,
    private readonly logger: Pick<Logger, 'warn'> = new Logger(RiepilogoGiornalieroStoreRedis.name)
  ) {}

  async acquisisci(tenantId: string, giorno: string): Promise<boolean> {
    const redis = await this.cliente()
    const esito = await redis.set(
      chiaveRiepilogoConservazione(tenantId, giorno),
      '1',
      'EX',
      SCADENZA_CHIAVE_RIEPILOGO_SECONDI,
      'NX'
    )
    return esito === 'OK'
  }

  async rilascia(tenantId: string, giorno: string): Promise<void> {
    try {
      const redis = await this.cliente()
      await redis.del(chiaveRiepilogoConservazione(tenantId, giorno))
    } catch (errore: unknown) {
      this.logger.warn(
        `Chiave del riepilogo non rilasciata per l'azienda ${tenantId}: ${errore instanceof Error ? errore.message : 'errore'}`
      )
    }
  }
}

/** Provider Nest: client creato in modo pigro dalla stessa `RedisConfig` degli altri store. */
@Injectable()
export class RiepilogoGiornalieroStoreProvider
  implements RiepilogoGiornalieroStore, OnModuleDestroy
{
  private client: Redis | Cluster | null = null
  private readonly delega: RiepilogoGiornalieroStoreRedis

  constructor(private readonly redisConfig: RedisConfig) {
    this.delega = new RiepilogoGiornalieroStoreRedis(() => this.cliente())
  }

  acquisisci(tenantId: string, giorno: string): Promise<boolean> {
    return this.delega.acquisisci(tenantId, giorno)
  }

  rilascia(tenantId: string, giorno: string): Promise<void> {
    return this.delega.rilascia(tenantId, giorno)
  }

  private cliente(): ClienteRedisMinimo {
    if (!this.client) {
      const nuovo = this.redisConfig.createClient()
      // Un errore di connessione non deve diventare un'eccezione non gestita: i comandi falliscono e non si invia.
      nuovo.on('error', () => undefined)
      this.client = nuovo
    }
    return this.client as ClienteRedisMinimo
  }

  async onModuleDestroy(): Promise<void> {
    await this.client?.quit().catch(() => undefined)
  }
}

function pacchetti(n: number, singolare: string, plurale: string): string {
  return n === 1 ? `1 pacchetto ${singolare}` : `${n} pacchetti ${plurale}`
}

/** Righe del riepilogo: solo i conteggi diversi da zero. */
export function righeRiepilogo(c: ConteggiRiepilogo): string[] {
  const righe: string[] = []
  if (c.pacchettiInErrore > 0)
    righe.push(
      pacchetti(c.pacchettiInErrore, 'con versamento non riuscito', 'con versamento non riuscito')
    )
  if (c.pacchettiRifiutati > 0)
    righe.push(
      pacchetti(c.pacchettiRifiutati, 'rifiutato dal conservatore', 'rifiutati dal conservatore')
    )
  if (c.registriInScadenza > 0)
    righe.push(
      c.registriInScadenza === 1
        ? '1 registro in scadenza'
        : `${c.registriInScadenza} registri in scadenza`
    )
  return righe
}

@Injectable()
export class RiepilogoEmailConservazioneService {
  private readonly logger = new Logger(RiepilogoEmailConservazioneService.name)

  constructor(
    private readonly prisma: PrismaService,
    private readonly email: EmailService,
    private readonly templates: TemplateService,
    @Inject(RIEPILOGO_CONSERVAZIONE_STORE) private readonly store: RiepilogoGiornalieroStore,
    private readonly destinatariAdmin: DestinatariAdminAziendaService
  ) {}

  /** Un giro per UNA azienda. Lancia solo se l'invio fallisce per tutti i destinatari (la chiave e' rilasciata). */
  async giroAzienda(tenantId: string, ora: Date): Promise<EsitoRiepilogoAzienda> {
    const stato = await this.leggiStato(tenantId, ora)
    if (stato === null) return { esito: 'NON_APPLICABILE' }
    const { conteggi, destinatari } = stato
    const righe = righeRiepilogo(conteggi)
    if (righe.length === 0) return { esito: 'NESSUN_AVVISO' }
    if (destinatari.length === 0) {
      // Ci sono cose da fare (righe > 0) e nessuno a cui dirlo: un obbligo con termine non puo' restare
      // solo nel log. Solo l'id dell'azienda, nessun indirizzo.
      this.logger.warn(
        `Riepilogo conservazione azienda ${tenantId}: nessun amministratore a cui scrivere`
      )
      segnalaErroreJob(
        'riepilogoEmailConservazione',
        new Error('Riepilogo conservazione senza destinatari con avvisi aperti'),
        { tenantId }
      )
      return { esito: 'SENZA_DESTINATARI' }
    }

    const giorno = giornoItaliano(ora)
    try {
      if (!(await this.store.acquisisci(tenantId, giorno))) return { esito: 'GIA_INVIATA' }
    } catch (errore: unknown) {
      this.logger.warn(
        `Riepilogo conservazione azienda ${tenantId}: Redis non disponibile, nessuna email oggi (${errore instanceof Error ? errore.message : 'errore'})`
      )
      return { esito: 'REDIS_NON_DISPONIBILE' }
    }

    let inviate = 0
    let falliti = 0
    let ultimoErrore: unknown
    try {
      const pannelloUrl = `${process.env.PUBLIC_URL || 'https://wasteflow.app'}${URL_LISTA}`
      const subject = '[WasteFlow] Conservazione a norma: pacchetti da controllare'
      const html = await this.templates.render('riepilogo-conservazione', {
        subject,
        righe,
        pannelloUrl,
      })
      const text = [
        'Gentile amministratore,',
        '',
        'nella conservazione a norma della tua azienda risultano ancora aperti:',
        ...righe.map(r => `- ${r}`),
        '',
        `Apri la conservazione: ${pannelloUrl}`,
      ].join('\n')
      // Una email a testa: nessun indirizzo e' visibile agli altri.
      for (const to of destinatari) {
        try {
          await this.email.sendEmail({ to, subject, html, text, senzaDatiNeiLog: true })
          inviate++
        } catch (errore: unknown) {
          falliti++
          ultimoErrore = errore
        }
      }
    } catch (errore: unknown) {
      await this.store.rilascia(tenantId, giorno)
      throw errore
    }
    if (inviate === 0) {
      await this.store.rilascia(tenantId, giorno)
      throw ultimoErrore instanceof Error ? ultimoErrore : new Error('invio del riepilogo fallito')
    }
    if (falliti > 0)
      this.logger.warn(
        `Riepilogo conservazione azienda ${tenantId}: ${falliti} destinatari su ${destinatari.length} non raggiunti`
      )
    return { esito: 'INVIATA', destinatari: inviate, falliti, conteggi }
  }

  /**
   * Conteggi e destinatari dell'azienda, nel suo contesto RLS e nell'ambiente CORRENTE della configurazione.
   * `null` se l'azienda non ha la configurazione.
   */
  async leggiStato(tenantId: string, ora: Date): Promise<StatoRiepilogo | null> {
    const conteggi = await TenantContext.run({ tenantId }, async () => {
      return await this.prisma.$transaction(
        async tx => {
          const [config] = await tx.$queryRaw<{ ambiente: string }[]>`
            SELECT ambiente FROM configurazioni_conservazione WHERE tenant_id = ${tenantId}::uuid`
          if (!config) return null
          const limite = giornoItaliano(
            new Date(ora.getTime() + PREAVVISO_SCADENZA_GIORNI * GIORNO_MS)
          )
          const [errori] = await tx.$queryRaw<{ errore: number; rifiutato: number }[]>`
            SELECT (count(*) FILTER (WHERE p.stato = 'ERRORE_VERSAMENTO'))::int AS errore,
                   (count(*) FILTER (WHERE p.stato = 'RIFIUTATO'))::int AS rifiutato
            FROM pacchetti_conservazione p
            WHERE p.tenant_id = ${tenantId}::uuid
              AND p.ambiente = ${config.ambiente}
              AND p.stato IN ('ERRORE_VERSAMENTO', 'RIFIUTATO')
              -- Una versione piu' nuova della stessa catena chiude il capitolo.
              AND NOT EXISTS (SELECT 1 FROM pacchetti_conservazione s
                              WHERE s.tenant_id = p.tenant_id AND s.sostituisce_id = p.id)`
          const [scadenze] = await tx.$queryRaw<{ n: number }[]>`
            SELECT count(*)::int AS n FROM (
              SELECT e.registro_id, e.anno
              FROM pacchetti_conservazione p
              JOIN documenti_pacchetto_conservazione d
                ON d.tenant_id = p.tenant_id AND d.pacchetto_id = p.id
               AND d.sorgente_tabella = 'esportazioni_registro_rentri'
              JOIN esportazioni_registro_rentri e ON e.tenant_id = d.tenant_id AND e.id = d.sorgente_id
              WHERE p.tenant_id = ${tenantId}::uuid
                AND p.ambiente = ${config.ambiente}
                AND p.tipo_documento = 'REGISTRO'
                AND p.stato NOT IN ('CONSERVATO', 'ANNULLATO')
                AND NOT EXISTS (SELECT 1 FROM pacchetti_conservazione s
                                WHERE s.tenant_id = p.tenant_id AND s.sostituisce_id = p.id)
                AND p.scadenza_versamento <= ${limite}::date
              GROUP BY e.registro_id, e.anno
            ) g`
          return {
            pacchettiInErrore: errori?.errore ?? 0,
            pacchettiRifiutati: errori?.rifiutato ?? 0,
            registriInScadenza: scadenze?.n ?? 0,
          }
        },
        { timeout: 30_000, maxWait: 30_000 }
      )
    })
    if (conteggi === null) return null
    // Fuori dalla transazione dell'azienda: proprietario e consulenti stanno in altre aziende (client di sistema).
    // Si leggono solo se c'e' qualcosa da dire: senza righe non si scrive a nessuno.
    const daDire = righeRiepilogo(conteggi).length > 0
    return { conteggi, destinatari: daDire ? await this.destinatariAdmin.emailAdmin(tenantId) : [] }
  }
}
