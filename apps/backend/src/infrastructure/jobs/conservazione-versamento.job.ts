import { Injectable, Logger } from '@nestjs/common'
import { Cron, CronExpression } from '@nestjs/schedule'
import { ModuliAttiviService } from '../../application/admin/moduli-attivi.service'
import { ABBONAMENTO_OPERATIVO_DEL_GRUPPO } from '../../application/billing/contratto-gruppo.service'
import {
  ElaboraVersamentoService,
  type EsitoGiroVersamento,
} from '../../application/conservazione/elabora-versamento.service'
import { versamentiConservazioneAttivi } from '../../application/conservazione/versamenti-conservazione-attivi'
import { escludiPiattaforma } from '../../core/context/azienda-piattaforma'
import { segnalaErroreJob } from '../../core/monitoring/segnala-errore-job'
import { PrismaSistemaService } from '../persistence/prisma-sistema.service'

export interface EsitoGiroGlobaleVersamento {
  aziende: number
  aziendeInErrore: number
  versati: number
  rifiutati: number
}

/**
 * Versamento dei pacchetti al conservatore (C6, piano §4.7), ogni minuto, sul modello di `SdiInvioJob`. Il client di
 * sistema serve SOLO a elencare le aziende candidate (con configurazione e modulo `conservazione`); tutto il resto passa
 * da `ElaboraVersamentoService` nel contesto dell'azienda. Un flag in memoria evita due giri sovrapposti nello stesso
 * processo; fra processi bastano la prenotazione `FOR UPDATE SKIP LOCKED` e gli UPDATE condizionati.
 *
 * Interruttore d'emergenza: `CONSERVAZIONE_VERSAMENTI_ATTIVI` diverso da `true` (default) = nessuna prenotazione e
 * nessun `versa()`; gli stalli proseguono, e preparazione, riconciliazione e avvisi sono altri job. Un errore su
 * un'azienda non ferma le altre. Nei log solo id e conteggi.
 */
@Injectable()
export class ConservazioneVersamentoJob {
  private readonly logger = new Logger(ConservazioneVersamentoJob.name)
  private inEsecuzione = false
  /** Sostituibile nei test. */
  orologio: () => Date = () => new Date()

  constructor(
    private readonly sistema: PrismaSistemaService,
    private readonly moduli: ModuliAttiviService,
    private readonly elabora: ElaboraVersamentoService
  ) {}

  @Cron(CronExpression.EVERY_MINUTE)
  async eseguiVersamento(): Promise<EsitoGiroGlobaleVersamento | null> {
    if (this.inEsecuzione) {
      this.logger.warn('Giro di versamento conservazione ancora in corso: salto questo')
      return null
    }
    this.inEsecuzione = true
    try {
      return await this.giro()
    } catch (errore: unknown) {
      this.logger.error(
        'Giro di versamento conservazione fallito',
        errore instanceof Error ? errore.stack : undefined
      )
      segnalaErroreJob('eseguiVersamento', errore)
      return null
    } finally {
      this.inEsecuzione = false
    }
  }

  private async giro(): Promise<EsitoGiroGlobaleVersamento> {
    const versamenti = versamentiConservazioneAttivi()
    // Tutte le aziende con una configurazione: servono agli stalli (B6), che non dipendono da modulo e abbonamento.
    const conConfigurazione = await this.sistema.tenant.findMany({
      where: escludiPiattaforma({ configurazioneConservazione: { isNot: null } }),
      select: { id: true },
    })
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
    const totale: EsitoGiroGlobaleVersamento = {
      aziende: tenants.length,
      aziendeInErrore: 0,
      versati: 0,
      rifiutati: 0,
    }
    // B6: se il modulo o l'abbonamento sono stati tolti con pacchetti rimasti IN_VERSAMENTO, gli stalli si segnano lo stesso.
    const attive = new Set(tenants.map(t => t.id))
    for (const tenant of conConfigurazione) {
      if (attive.has(tenant.id)) continue
      try {
        await this.elabora.segnaStalli(tenant.id, this.orologio())
      } catch (errore: unknown) {
        totale.aziendeInErrore++
        this.logger.error(
          `Stalli conservazione non segnati per l'azienda ${tenant.id}`,
          errore instanceof Error ? errore.stack : undefined
        )
        segnalaErroreJob('eseguiVersamento', errore, { tenantId: tenant.id })
      }
    }
    for (const tenant of tenants) {
      let esito: EsitoGiroVersamento
      try {
        esito = await this.elabora.giroAzienda(tenant.id, () => this.orologio(), { versamenti })
      } catch (errore: unknown) {
        totale.aziendeInErrore++
        this.logger.error(
          `Giro di versamento conservazione fallito per l'azienda ${tenant.id}`,
          errore instanceof Error ? errore.stack : undefined
        )
        segnalaErroreJob('eseguiVersamento', errore, { tenantId: tenant.id })
        continue
      }
      totale.versati += esito.versati
      totale.rifiutati += esito.rifiutati
      if (esito.errori > 0 || esito.falliti > 0) totale.aziendeInErrore++
      const mosso =
        esito.versati +
        esito.rifiutati +
        esito.ritentati +
        esito.incerti +
        esito.falliti +
        esito.annullati +
        esito.rilasciati +
        esito.stalli
      if (mosso > 0) {
        this.logger.log(
          `Conservazione azienda ${tenant.id}: versati ${esito.versati}, rifiutati ${esito.rifiutati}, ritentati ${esito.ritentati}, incerti ${esito.incerti}, falliti ${esito.falliti}, annullati ${esito.annullati}, rilasciati ${esito.rilasciati}, stalli ${esito.stalli}`
        )
      }
    }
    if (!versamenti) {
      this.logger.debug(
        'Versamenti conservazione sospesi (CONSERVAZIONE_VERSAMENTI_ATTIVI diverso da true): solo stalli'
      )
    }
    return totale
  }
}
