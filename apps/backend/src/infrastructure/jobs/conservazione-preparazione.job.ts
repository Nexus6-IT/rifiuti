import { Injectable, Logger } from '@nestjs/common'
import { Cron, CronExpression } from '@nestjs/schedule'
import { ModuliAttiviService } from '../../application/admin/moduli-attivi.service'
import { ABBONAMENTO_OPERATIVO_DEL_GRUPPO } from '../../application/billing/contratto-gruppo.service'
import { EsclusioniConservazioneStore } from '../../application/conservazione/esclusioni-conservazione.store'
import { PreparaPacchettiService } from '../../application/conservazione/prepara-pacchetti.service'
import { escludiPiattaforma } from '../../core/context/azienda-piattaforma'
import { segnalaErroreJob } from '../../core/monitoring/segnala-errore-job'
import { PrismaSistemaService } from '../persistence/prisma-sistema.service'

/**
 * Pacchetti nuovi per tipo e per azienda in un giro del job (il tetto di «Prepara ora» resta quello del servizio).
 * La preparazione tiene la configurazione `FOR SHARE` per tutta la transazione e la PUT di C4 ha un `lock_timeout` di
 * 10 s: meno pacchetti per giro = lock piu' breve. Il resto viene al giro dopo (il job gira ogni ora).
 */
export const LIMITE_PREPARAZIONE_JOB_PER_TIPO = 25

export interface EsitoGiroGlobalePreparazione {
  aziende: number
  aziendeInErrore: number
  creati: number
}

/**
 * Preparazione dei pacchetti di versamento (C6, piano §4.7), ogni ora, sul modello di `SdiInvioJob`. Il client di
 * sistema serve SOLO a elencare le aziende candidate (con configurazione e modulo `conservazione`); la preparazione
 * passa da `PreparaPacchettiService` nel contesto dell'azienda.
 *
 * Comportamento da conoscere (B7 della review di C5):
 *   - le aziende si preparano UNA ALLA VOLTA, mai in parallelo;
 *   - la preparazione di un'azienda e' UNA transazione con la configurazione `FOR SHARE` (fino a 120 s): in quel tempo
 *     la PUT della configurazione (C4, `lock_timeout` 10 s) puo' scadere e rispondere 409 `OPERAZIONE_CONCORRENTE`
 *     («riprova fra qualche istante»); la preparazione manuale ha lo stesso effetto;
 *   - un errore SQL inatteso annulla il giro di QUELL'azienda e si ripete all'ora dopo (non ferma le altre, e va a Bugsink);
 *   - NON dipende da `CONSERVAZIONE_VERSAMENTI_ATTIVI`: preparare non versa nulla, quindi prosegue anche a interruttore spento.
 */
@Injectable()
export class ConservazionePreparazioneJob {
  private readonly logger = new Logger(ConservazionePreparazioneJob.name)
  private inEsecuzione = false

  constructor(
    private readonly sistema: PrismaSistemaService,
    private readonly moduli: ModuliAttiviService,
    private readonly prepara: PreparaPacchettiService,
    private readonly esclusioni: EsclusioniConservazioneStore
  ) {}

  @Cron(CronExpression.EVERY_HOUR)
  async eseguiPreparazione(): Promise<EsitoGiroGlobalePreparazione | null> {
    if (this.inEsecuzione) {
      this.logger.warn('Giro di preparazione conservazione ancora in corso: salto questo')
      return null
    }
    this.inEsecuzione = true
    try {
      return await this.giro()
    } catch (errore: unknown) {
      this.logger.error(
        'Giro di preparazione conservazione fallito',
        errore instanceof Error ? errore.stack : undefined
      )
      segnalaErroreJob('eseguiPreparazione', errore)
      return null
    } finally {
      this.inEsecuzione = false
    }
  }

  private async giro(): Promise<EsitoGiroGlobalePreparazione> {
    const candidati = await this.sistema.tenant.findMany({
      where: escludiPiattaforma({
        OR: ABBONAMENTO_OPERATIVO_DEL_GRUPPO,
        configurazioneConservazione: { isNot: null },
      }),
      select: { id: true },
    })
    // Solo le aziende col modulo `conservazione`: UNA query per tutte, senza N+1.
    const conModulo = await this.moduli.tenantConModulo(
      candidati.map(t => t.id),
      'conservazione'
    )
    const tenants = candidati.filter(t => conModulo.has(t.id))
    const totale: EsitoGiroGlobalePreparazione = {
      aziende: tenants.length,
      aziendeInErrore: 0,
      creati: 0,
    }
    for (const tenant of tenants) {
      try {
        const esito = await this.prepara.preparaAzienda(tenant.id, {
          creatoDa: null,
          limitePerTipo: LIMITE_PREPARAZIONE_JOB_PER_TIPO,
        })
        totale.creati += esito.creati
        // C9: i conteggi dei documenti saltati (metadati mancanti, FIR senza xFIR, sorgente alterata...) vanno agli
        // avvisi via Redis. Un guasto di Redis non deve fermare la preparazione.
        try {
          await this.esclusioni.salva(tenant.id, esito.saltati)
        } catch (errore: unknown) {
          this.logger.warn(
            `Conteggi delle esclusioni non salvati per l'azienda ${tenant.id}: ${errore instanceof Error ? errore.message : 'errore'}`
          )
        }
        if (esito.creati > 0) {
          this.logger.log(
            `Preparazione conservazione azienda ${tenant.id}: creati ${esito.creati} (registro ${esito.creatiPerTipo.REGISTRO}, FIR ${esito.creatiPerTipo.FIR}, fatture ${esito.creatiPerTipo.FATTURA})`
          )
        }
      } catch (errore: unknown) {
        totale.aziendeInErrore++
        this.logger.error(
          `Preparazione conservazione fallita per l'azienda ${tenant.id}`,
          errore instanceof Error ? errore.stack : undefined
        )
        segnalaErroreJob('eseguiPreparazione', errore, { tenantId: tenant.id })
      }
    }
    return totale
  }
}
