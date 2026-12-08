import { Injectable, Logger } from '@nestjs/common'
import { Cron } from '@nestjs/schedule'
import { ModuliAttiviService } from '../../application/admin/moduli-attivi.service'
import { ABBONAMENTO_OPERATIVO_DEL_GRUPPO } from '../../application/billing/contratto-gruppo.service'
import {
  RiconciliaVersamentiService,
  type EsitoRiconciliazione,
} from '../../application/conservazione/riconcilia-versamenti.service'
import { escludiPiattaforma } from '../../core/context/azienda-piattaforma'
import { segnalaErroreJob } from '../../core/monitoring/segnala-errore-job'
import { PrismaSistemaService } from '../persistence/prisma-sistema.service'

export interface EsitoGiroGlobaleRiconciliazione {
  aziende: number
  aziendeInErrore: number
  conservati: number
  nonCorrispondenti: number
  rifiutati: number
  trovati: number
  nonTrovati: number
  superati: number
}

/**
 * Riconciliazione dei versamenti (C8, piano §4.7), ogni 15 minuti, sul modello di `SdiRiconciliazioneJob` e di
 * `ConservazioneVersamentoJob`. Il client di sistema serve SOLO a elencare le aziende candidate (con configurazione e
 * modulo `conservazione`); tutto il resto passa da `RiconciliaVersamentiService` nel contesto dell'azienda. Un flag in
 * memoria evita due giri sovrapposti nello stesso processo; fra processi bastano gli UPDATE condizionati allo stato.
 *
 * Gira SEMPRE, anche con `CONSERVAZIONE_VERSAMENTI_ATTIVI` spento (default): non versa nulla, chiude solo cio' che e'
 * gia' partito (rapporti, rifiuti, pacchetti incerti) e annulla i FIR superati. Per questo non legge l'interruttore.
 * Un errore su un'azienda non ferma le altre. Nei log solo id e conteggi.
 */
@Injectable()
export class ConservazioneRiconciliazioneJob {
  private readonly logger = new Logger(ConservazioneRiconciliazioneJob.name)
  private inEsecuzione = false
  /** Sostituibile nei test. */
  orologio: () => Date = () => new Date()

  constructor(
    private readonly sistema: PrismaSistemaService,
    private readonly moduli: ModuliAttiviService,
    private readonly riconcilia: RiconciliaVersamentiService
  ) {}

  @Cron('0 */15 * * * *')
  async eseguiRiconciliazione(): Promise<EsitoGiroGlobaleRiconciliazione | null> {
    if (this.inEsecuzione) {
      this.logger.warn('Giro di riconciliazione conservazione ancora in corso: salto questo')
      return null
    }
    this.inEsecuzione = true
    try {
      return await this.giro()
    } catch (errore: unknown) {
      this.logger.error(
        'Giro di riconciliazione conservazione fallito',
        errore instanceof Error ? errore.stack : undefined
      )
      segnalaErroreJob('eseguiRiconciliazione', errore)
      return null
    } finally {
      this.inEsecuzione = false
    }
  }

  private async giro(): Promise<EsitoGiroGlobaleRiconciliazione> {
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
    const totale: EsitoGiroGlobaleRiconciliazione = {
      aziende: tenants.length,
      aziendeInErrore: 0,
      conservati: 0,
      nonCorrispondenti: 0,
      rifiutati: 0,
      trovati: 0,
      nonTrovati: 0,
      superati: 0,
    }
    for (const tenant of tenants) {
      let esito: EsitoRiconciliazione
      try {
        esito = await this.riconcilia.giroAzienda(tenant.id, () => this.orologio())
      } catch (errore: unknown) {
        totale.aziendeInErrore++
        this.logger.error(
          `Riconciliazione conservazione fallita per l'azienda ${tenant.id}`,
          errore instanceof Error ? errore.stack : undefined
        )
        segnalaErroreJob('eseguiRiconciliazione', errore, { tenantId: tenant.id })
        continue
      }
      totale.conservati += esito.conservati
      totale.nonCorrispondenti += esito.nonCorrispondenti
      totale.rifiutati += esito.rifiutati
      totale.trovati += esito.trovati
      totale.nonTrovati += esito.nonTrovati
      totale.superati += esito.superati
      if (esito.errori > 0) totale.aziendeInErrore++
      const mosso =
        esito.conservati +
        esito.rifiutati +
        esito.trovati +
        esito.nonTrovati +
        esito.superati +
        esito.errori
      if (mosso > 0) {
        this.logger.log(
          `Riconciliazione conservazione azienda ${tenant.id}: conservati ${esito.conservati}, non corrispondenti ${esito.nonCorrispondenti}, rifiutati ${esito.rifiutati}, trovati ${esito.trovati}, non trovati ${esito.nonTrovati}, superati ${esito.superati}, errori ${esito.errori}`
        )
      }
    }
    return totale
  }
}
