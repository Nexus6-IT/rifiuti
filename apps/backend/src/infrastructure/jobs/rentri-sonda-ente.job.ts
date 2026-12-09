import { Injectable, Logger } from '@nestjs/common'
import { Cron } from '@nestjs/schedule'
import {
  StatoEnteRentriService,
  type EsitoSondaGiro,
  type EsitoValutazione,
} from '../../application/rentri/stato-ente/stato-ente-rentri.service'
import { segnalaErroreJob } from '../../core/monitoring/segnala-errore-job'

/**
 * Giri dello stato dell'ente (K5).
 * - `eseguiSonda`, ogni 2 minuti: `GET /status` per servizio. SPENTA di default: senza
 *   `RENTRI_SONDA_ENTE_ATTIVA=true` il servizio non esce verso l'ente (il job gira a vuoto).
 * - `eseguiValutazione`, ogni minuto: valuta finestra passiva (K4) e sonda, scrive stato ed eventi.
 *   Legge solo Redis: gira anche a sonda spenta, altrimenti lo stato passivo non verrebbe mai scritto.
 * Ogni giro salta se il precedente e' ancora in corso; fra istanze decide il lock Redis del servizio.
 */
@Injectable()
export class RentriSondaEnteJob {
  private readonly logger = new Logger(RentriSondaEnteJob.name)
  private sondaInCorso = false
  private valutazioneInCorso = false

  constructor(private readonly stato: StatoEnteRentriService) {}

  @Cron('0 */2 * * * *')
  async eseguiSonda(): Promise<EsitoSondaGiro | null> {
    if (this.sondaInCorso) {
      this.logger.warn('Sonda ente ancora in corso: salto questo giro')
      return null
    }
    this.sondaInCorso = true
    try {
      return await this.stato.eseguiSonda()
    } catch (errore: unknown) {
      this.logger.error('Sonda ente fallita', errore instanceof Error ? errore.stack : undefined)
      segnalaErroreJob('eseguiSondaEnte', errore)
      return null
    } finally {
      this.sondaInCorso = false
    }
  }

  @Cron('30 * * * * *')
  async eseguiValutazione(): Promise<EsitoValutazione | null> {
    if (this.valutazioneInCorso) {
      this.logger.warn('Valutazione stato ente ancora in corso: salto questo giro')
      return null
    }
    this.valutazioneInCorso = true
    try {
      return await this.stato.valuta()
    } catch (errore: unknown) {
      this.logger.error(
        'Valutazione stato ente fallita',
        errore instanceof Error ? errore.stack : undefined
      )
      segnalaErroreJob('eseguiValutazioneEnte', errore)
      return null
    } finally {
      this.valutazioneInCorso = false
    }
  }
}
