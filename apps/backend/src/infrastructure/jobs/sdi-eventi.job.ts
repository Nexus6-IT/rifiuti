import { Injectable, Logger } from '@nestjs/common'
import { Cron, CronExpression } from '@nestjs/schedule'
import { ModuliAttiviService } from '../../application/admin/moduli-attivi.service'
import {
  ElaboraEventiSdiService,
  type EsitoGiroEventiSdi,
} from '../../application/sdi/elabora-eventi-sdi.service'
import { segnalaErroreJob } from '../../core/monitoring/segnala-errore-job'
import { PrismaSistemaService } from '../persistence/prisma-sistema.service'

export interface EsitoGiroGlobaleEventiSdi {
  aziende: number
  aziendeInErrore: number
  elaborati: number
}

/** Aziende elaborate al massimo per giro (le altre al giro dopo). */
const LIMITE_AZIENDE_PER_GIRO = 200
/** Tetto complessivo di un giro delle fatture passive: il resto va al giro dopo. */
const DURATA_MASSIMA_GIRO_PASSIVE_MS = 4 * 60_000

/**
 * Elaborazione degli eventi del webhook SDI (4.5c, piano §4.5), ogni 30 secondi. Il client di sistema
 * serve SOLO a elencare le aziende che hanno eventi da elaborare (una query leggera); tutto il resto
 * passa da `ElaboraEventiSdiService` nel contesto dell'azienda. Due giri indipendenti, ciascuno col
 * suo flag contro le sovrapposizioni nello stesso processo:
 * - `eseguiEventi`: notifiche delle fatture emesse, senza chiamate al provider;
 * - `eseguiFatturePassive` (4.5p): scarica i file dal provider. Aziende in ordine casuale, perche' col
 *   tetto di tempo le ultime arrivino comunque; quelle senza modulo `sdi` aspettano, eventi aperti.
 * Senza webhook ricevuti non fanno nulla.
 */
@Injectable()
export class SdiEventiJob {
  private readonly logger = new Logger(SdiEventiJob.name)
  private inEsecuzione = false
  private passiveInEsecuzione = false
  /** Sostituibile nei test. */
  orologio: () => Date = () => new Date()
  /** Millisecondi per il tetto di tempo delle passive; sostituibile nei test. */
  cronometro: () => number = () => Date.now()

  constructor(
    private readonly sistema: PrismaSistemaService,
    private readonly elabora: ElaboraEventiSdiService,
    private readonly moduli: ModuliAttiviService
  ) {}

  @Cron(CronExpression.EVERY_30_SECONDS)
  async eseguiEventi(): Promise<EsitoGiroGlobaleEventiSdi | null> {
    if (this.inEsecuzione) {
      this.logger.warn('Giro degli eventi SDI ancora in corso: salto questo')
      return null
    }
    this.inEsecuzione = true
    try {
      return await this.giro()
    } catch (errore: unknown) {
      this.logger.error(
        'Giro degli eventi SDI fallito',
        errore instanceof Error ? errore.stack : undefined
      )
      segnalaErroreJob('eseguiEventi', errore)
      return null
    } finally {
      this.inEsecuzione = false
    }
  }

  @Cron(CronExpression.EVERY_30_SECONDS)
  async eseguiFatturePassive(): Promise<EsitoGiroGlobaleEventiSdi | null> {
    if (this.passiveInEsecuzione) return null
    this.passiveInEsecuzione = true
    try {
      return await this.giroPassive()
    } catch (errore: unknown) {
      this.logger.error(
        'Giro delle fatture passive SDI fallito',
        errore instanceof Error ? errore.stack : undefined
      )
      segnalaErroreJob('eseguiFatturePassive', errore)
      return null
    } finally {
      this.passiveInEsecuzione = false
    }
  }

  private async giro(): Promise<EsitoGiroGlobaleEventiSdi> {
    const candidati = await this.sistema.$queryRaw<{ tenantId: string }[]>`
      SELECT tenant_id::text AS "tenantId" FROM "eventi_sdi_ricevuti"
      WHERE elaborato_il IS NULL AND corpo->>'tipoEvento' IS DISTINCT FROM 'FATTURA_RICEVUTA'
      GROUP BY tenant_id ORDER BY tenant_id LIMIT ${LIMITE_AZIENDE_PER_GIRO}::int`
    return this.perAzienda('eseguiEventi', candidati, tenantId =>
      this.elabora.giroAzienda(tenantId, this.orologio())
    )
  }

  private async giroPassive(): Promise<EsitoGiroGlobaleEventiSdi> {
    const inizio = this.cronometro()
    const continua = () => this.cronometro() - inizio < DURATA_MASSIMA_GIRO_PASSIVE_MS
    const candidati = await this.sistema.$queryRaw<{ tenantId: string }[]>`
      SELECT tenant_id::text AS "tenantId" FROM "eventi_sdi_ricevuti"
      WHERE elaborato_il IS NULL AND corpo->>'tipoEvento' = 'FATTURA_RICEVUTA'
      GROUP BY tenant_id ORDER BY random() LIMIT ${LIMITE_AZIENDE_PER_GIRO}::int`
    const conModulo = await this.moduli.tenantConModulo(
      candidati.map(c => c.tenantId),
      'sdi'
    )
    return this.perAzienda(
      'eseguiFatturePassive',
      candidati.filter(c => conModulo.has(c.tenantId)),
      tenantId => this.elabora.giroFatturePassive(tenantId, this.orologio(), continua),
      continua
    )
  }

  private async perAzienda(
    job: string,
    candidati: { tenantId: string }[],
    elabora: (tenantId: string) => Promise<EsitoGiroEventiSdi>,
    continua: () => boolean = () => true
  ): Promise<EsitoGiroGlobaleEventiSdi> {
    const totale: EsitoGiroGlobaleEventiSdi = {
      aziende: candidati.length,
      aziendeInErrore: 0,
      elaborati: 0,
    }
    for (const { tenantId } of candidati) {
      if (!continua()) break
      try {
        const esito = await elabora(tenantId)
        totale.elaborati += esito.elaborati
        if (esito.errori > 0) totale.aziendeInErrore++
        if (esito.elaborati + esito.scartati > 0) {
          this.logger.log(
            `Eventi SDI azienda ${tenantId}: elaborati ${esito.elaborati}, in attesa ${esito.inAttesa}, scartati ${esito.scartati}`
          )
        }
      } catch (errore: unknown) {
        totale.aziendeInErrore++
        this.logger.error(
          `Giro ${job} fallito per l'azienda ${tenantId}`,
          errore instanceof Error ? errore.stack : undefined
        )
        segnalaErroreJob(job, errore, { tenantId })
      }
    }
    return totale
  }
}
