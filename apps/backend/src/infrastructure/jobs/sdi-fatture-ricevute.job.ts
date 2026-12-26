import { Injectable, Logger } from '@nestjs/common'
import { Cron } from '@nestjs/schedule'
import { ModuliAttiviService } from '../../application/admin/moduli-attivi.service'
import { ABBONAMENTO_OPERATIVO_DEL_GRUPPO } from '../../application/billing/contratto-gruppo.service'
import { RiconciliaFattureRicevuteService } from '../../application/sdi/ricevute/riconcilia-fatture-ricevute.service'
import { escludiPiattaforma } from '../../core/context/azienda-piattaforma'
import { segnalaErroreJob } from '../../core/monitoring/segnala-errore-job'
import { PrismaSistemaService } from '../persistence/prisma-sistema.service'

export interface EsitoGiroGlobaleRicezioneSdi {
  aziende: number
  aziendeInErrore: number
  elencate: number
  accodate: number
}

/**
 * Polling di ripiego delle fatture passive (4.5p), ogni 6 ore, sul modello di `SdiRiconciliazioneJob`.
 * Il client di sistema serve SOLO a elencare le aziende candidate (con modulo `sdi` e una
 * configurazione); il lavoro passa da `RiconciliaFattureRicevuteService` nel contesto dell'azienda, che
 * salta chi non ha registrato il codice destinatario. Nessun interruttore proprio: `SDI_INVII_ATTIVI`
 * non governa la ricezione. Un errore su un'azienda non ferma le altre. Nei log solo id e conteggi.
 */
@Injectable()
export class SdiFattureRicevuteJob {
  private readonly logger = new Logger(SdiFattureRicevuteJob.name)
  private inEsecuzione = false
  /** Sostituibile nei test. */
  orologio: () => Date = () => new Date()

  constructor(
    private readonly sistema: PrismaSistemaService,
    private readonly moduli: ModuliAttiviService,
    private readonly riconcilia: RiconciliaFattureRicevuteService
  ) {}

  @Cron('0 0 */6 * * *')
  async eseguiRicezione(): Promise<EsitoGiroGlobaleRicezioneSdi | null> {
    if (this.inEsecuzione) {
      this.logger.warn('Riconciliazione delle fatture ricevute ancora in corso: salto questo giro')
      return null
    }
    this.inEsecuzione = true
    try {
      return await this.giro()
    } catch (errore: unknown) {
      this.logger.error(
        'Riconciliazione delle fatture ricevute fallita',
        errore instanceof Error ? errore.stack : undefined
      )
      segnalaErroreJob('eseguiRicezione', errore)
      return null
    } finally {
      this.inEsecuzione = false
    }
  }

  private async giro(): Promise<EsitoGiroGlobaleRicezioneSdi> {
    const candidati = await this.sistema.tenant.findMany({
      where: escludiPiattaforma({
        OR: ABBONAMENTO_OPERATIVO_DEL_GRUPPO,
        configurazioniSdi: { some: {} },
      }),
      select: { id: true },
    })
    const conModulo = await this.moduli.tenantConModulo(
      candidati.map(t => t.id),
      'sdi'
    )
    const tenants = candidati.filter(t => conModulo.has(t.id))
    const totale: EsitoGiroGlobaleRicezioneSdi = {
      aziende: tenants.length,
      aziendeInErrore: 0,
      elencate: 0,
      accodate: 0,
    }
    for (const tenant of tenants) {
      try {
        const esito = await this.riconcilia.giroAzienda(tenant.id, this.orologio())
        totale.elencate += esito.elencate
        totale.accodate += esito.accodate
        if (esito.errori > 0) totale.aziendeInErrore++
        if (esito.accodate > 0) {
          this.logger.log(
            `Fatture ricevute azienda ${tenant.id}: elencate ${esito.elencate}, accodate ${esito.accodate}`
          )
        }
      } catch (errore: unknown) {
        totale.aziendeInErrore++
        this.logger.error(
          `Riconciliazione delle fatture ricevute fallita per l'azienda ${tenant.id}`,
          errore instanceof Error ? errore.stack : undefined
        )
        segnalaErroreJob('eseguiRicezione', errore, { tenantId: tenant.id })
      }
    }
    return totale
  }
}
