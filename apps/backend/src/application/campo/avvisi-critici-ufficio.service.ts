// Avviso push mattutino all'amministratore (P8): se il cruscotto ha almeno una voce CRITICA, ogni
// azienda con un telefono d'ufficio sottoscritto riceve UN avviso generico (nessun dato nel push).
// Nessuno stato da tenere: la frequenza e' il cron (una volta al giorno), non una tabella di invii.
import { Injectable, Logger } from '@nestjs/common'
import { Cron } from '@nestjs/schedule'
import { PrismaSistemaService } from '../../infrastructure/persistence/prisma-sistema.service'
import { TenantContext } from '../../core/context/tenant-context'
import { segnalaErroreJob } from '../../core/monitoring/segnala-errore-job'
import { ModuliAttiviService } from '../admin/moduli-attivi.service'
import { RaccogliAttenzioneUseCase } from '../dashboard/raccogli-attenzione.use-case'
import { RaccogliIndicatoriAzioneUseCase } from '../dashboard/raccogli-indicatori-azione.use-case'
import { PushCampoService } from './push-campo.service'

/** Ogni giorno alle 07:30 (ora di Roma). Espressione usata anche dal registro dei job (`JOB_SCHEDULATI`). */
export const CRON_AVVISI_CRITICI_UFFICIO = '30 7 * * *'

/** Esito di un giro: aziende con un telefono d'ufficio e aziende avvisate. */
export interface EsitoAvvisiCritici {
  aziende: number
  avvisate: number
}

@Injectable()
export class AvvisiCriticiUfficioService {
  private readonly logger = new Logger(AvvisiCriticiUfficioService.name)

  constructor(
    private readonly sistema: PrismaSistemaService,
    private readonly moduli: ModuliAttiviService,
    private readonly attenzione: RaccogliAttenzioneUseCase,
    private readonly indicatori: RaccogliIndicatoriAzioneUseCase,
    private readonly push: PushCampoService
  ) {}

  @Cron(CRON_AVVISI_CRITICI_UFFICIO, { timeZone: 'Europe/Rome' })
  async avvisaVociCritiche(): Promise<EsitoAvvisiCritici> {
    const esito: EsitoAvvisiCritici = { aziende: 0, avvisate: 0 }
    if (!this.push.disponibile()) return esito
    try {
      // Sistema: scansione di tutte le aziende con un telefono d'ufficio, senza un'azienda nota.
      const righe = await this.sistema.sottoscrizionePush.findMany({
        where: { canale: 'ufficio' },
        distinct: ['tenantId'],
        select: { tenantId: true },
      })
      for (const { tenantId } of righe) {
        esito.aziende++
        // Un'azienda che fallisce non ferma le altre.
        try {
          if (await this.haVociCritiche(tenantId)) {
            await this.push.notificaUfficio(tenantId, 'VOCE_CRITICA')
            esito.avvisate++
          }
        } catch (err) {
          this.logger.warn(
            `Avviso voci critiche non riuscito (${err instanceof Error ? err.name : 'errore'})`
          )
        }
      }
    } catch (err) {
      this.logger.error('Avvisi voci critiche non riusciti', err instanceof Error ? err.stack : err)
      segnalaErroreJob('avvisiCriticiUfficio', err)
    }
    return esito
  }

  /** Stesse voci del cruscotto (`GET /dashboard/attenzione`), calcolate nel contesto dell'azienda. */
  async haVociCritiche(tenantId: string): Promise<boolean> {
    return TenantContext.run({ tenantId }, async () => {
      const moduli = new Set(await this.moduli.moduliAttivi(tenantId))
      // Gli avvisi d'ufficio sono del modulo campo: senza, le rotte /push rispondono 403 e
      // l'amministratore non potrebbe piu' spegnerli (decisione 29/11).
      if (!moduli.has('campo')) return false
      const [a, i] = await Promise.all([
        this.attenzione.raccogli(tenantId, moduli),
        this.indicatori.raccogli(tenantId, moduli),
      ])
      return [...a.voci, ...i.voci].some(v => v.gravita === 'critico')
    })
  }
}
