import { Injectable, Logger } from '@nestjs/common'
import { Cron, CronExpression } from '@nestjs/schedule'
import { ModuliAttiviService } from '../../application/admin/moduli-attivi.service'
import { ABBONAMENTO_OPERATIVO_DEL_GRUPPO } from '../../application/billing/contratto-gruppo.service'
import { AvvisiConservazioneService } from '../../application/conservazione/avvisi-conservazione.service'
import { RiepilogoEmailConservazioneService } from '../../application/conservazione/riepilogo-email-conservazione.service'
import { versamentiConservazioneAttivi } from '../../application/conservazione/versamenti-conservazione-attivi'
import { escludiPiattaforma } from '../../core/context/azienda-piattaforma'
import { segnalaErroreJob } from '../../core/monitoring/segnala-errore-job'
import { PrismaSistemaService } from '../persistence/prisma-sistema.service'
import { espressioneCronValida } from './conservazione-riconciliazione.job'

/** Ogni mattina alle 07:00 di Roma (sei campi, secondi compresi). */
export const CRON_RIEPILOGO_PREDEFINITO = '0 0 7 * * *'

/**
 * Espressione cron del riepilogo email giornaliero: `CONSERVAZIONE_RIEPILOGO_CRON`, validata come quella della
 * riconciliazione (valore non valido = default con un avviso, mai un job spento da un errore di battitura).
 */
export function espressioneCronRiepilogo(
  valore: string | undefined,
  avvisa: (messaggio: string) => void = m => new Logger(ConservazioneAvvisiJob.name).warn(m)
): string {
  return espressioneCronValida(
    valore,
    CRON_RIEPILOGO_PREDEFINITO,
    'CONSERVAZIONE_RIEPILOGO_CRON',
    avvisa
  )
}

export interface EsitoGiroRiepilogoEmail {
  aziende: number
  aziendeInErrore: number
  /** Aziende per cui e' partita la email del giorno. */
  email: number
}

export interface EsitoGiroGlobaleAvvisi {
  aziende: number
  aziendeInErrore: number
  avvisiPacchetto: number
  avvisiScadenza: number
  avvisiEsclusioni: number
}

/**
 * Avvisi della conservazione (C9, piano §4.9), ogni ora, sul modello di `ConservazionePreparazioneJob`. Il client di
 * sistema serve SOLO a elencare le aziende candidate (con configurazione, abbonamento operativo e modulo
 * `conservazione`); gli avvisi in-app agli ADMIN li crea `AvvisiConservazioneService` nel contesto dell'azienda.
 *
 * Non dipende da `CONSERVAZIONE_VERSAMENTI_ATTIVI`: a interruttore spento i pacchetti non avanzano ma i problemi gia'
 * presenti (errori, rifiutati, scadenze del registro) vanno segnalati lo stesso. Le aziende si guardano una alla volta;
 * un errore su un'azienda non ferma le altre e va a Bugsink. Nei log solo id e conteggi.
 *
 * Il riepilogo email giornaliero (G1) e' un secondo metodo dello stesso job, cosi' non serve una nuova voce in
 * `punti-di-sistema`. A differenza degli avvisi in-app rispetta l'interruttore `CONSERVAZIONE_VERSAMENTI_ATTIVI`:
 * spento (default), non parte nessuna email.
 */
@Injectable()
export class ConservazioneAvvisiJob {
  private readonly logger = new Logger(ConservazioneAvvisiJob.name)
  private inEsecuzione = false
  private riepilogoInEsecuzione = false
  /** Sostituibile nei test. */
  orologio: () => Date = () => new Date()

  constructor(
    private readonly sistema: PrismaSistemaService,
    private readonly moduli: ModuliAttiviService,
    private readonly avvisi: AvvisiConservazioneService,
    private readonly riepilogo: RiepilogoEmailConservazioneService
  ) {}

  @Cron(CronExpression.EVERY_HOUR)
  async eseguiAvvisi(): Promise<EsitoGiroGlobaleAvvisi | null> {
    if (this.inEsecuzione) {
      this.logger.warn('Giro degli avvisi di conservazione ancora in corso: salto questo')
      return null
    }
    this.inEsecuzione = true
    try {
      return await this.giro()
    } catch (errore: unknown) {
      this.logger.error(
        'Giro degli avvisi di conservazione fallito',
        errore instanceof Error ? errore.stack : undefined
      )
      segnalaErroreJob('eseguiAvvisi', errore)
      return null
    } finally {
      this.inEsecuzione = false
    }
  }

  /** Aziende con configurazione, abbonamento operativo e modulo `conservazione` (UNA query sui moduli). */
  private async aziendeConModulo(): Promise<{ id: string }[]> {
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
    return candidati.filter(t => conModulo.has(t.id))
  }

  private async giro(): Promise<EsitoGiroGlobaleAvvisi> {
    const tenants = await this.aziendeConModulo()
    const totale: EsitoGiroGlobaleAvvisi = {
      aziende: tenants.length,
      aziendeInErrore: 0,
      avvisiPacchetto: 0,
      avvisiScadenza: 0,
      avvisiEsclusioni: 0,
    }
    for (const tenant of tenants) {
      try {
        const esito = await this.avvisi.giroAzienda(tenant.id, this.orologio())
        totale.avvisiPacchetto += esito.avvisiPacchetto
        totale.avvisiScadenza += esito.avvisiScadenza
        totale.avvisiEsclusioni += esito.avvisiEsclusioni
        if (esito.avvisiPacchetto + esito.avvisiScadenza + esito.avvisiEsclusioni > 0) {
          this.logger.log(
            `Avvisi conservazione azienda ${tenant.id}: pacchetti ${esito.avvisiPacchetto}, scadenze ${esito.avvisiScadenza}, esclusioni ${esito.avvisiEsclusioni}`
          )
        }
      } catch (errore: unknown) {
        totale.aziendeInErrore++
        this.logger.error(
          `Avvisi conservazione falliti per l'azienda ${tenant.id}`,
          errore instanceof Error ? errore.stack : undefined
        )
        segnalaErroreJob('eseguiAvvisi', errore, { tenantId: tenant.id })
      }
    }
    return totale
  }

  @Cron(espressioneCronRiepilogo(process.env.CONSERVAZIONE_RIEPILOGO_CRON), {
    timeZone: 'Europe/Rome',
  })
  async eseguiRiepilogoEmail(): Promise<EsitoGiroRiepilogoEmail | null> {
    // Si legge a ogni giro: spento = nessuna email e nessuna lettura delle aziende.
    if (!versamentiConservazioneAttivi()) return null
    if (this.riepilogoInEsecuzione) {
      this.logger.warn('Giro del riepilogo email di conservazione ancora in corso: salto questo')
      return null
    }
    this.riepilogoInEsecuzione = true
    try {
      return await this.giroRiepilogo()
    } catch (errore: unknown) {
      this.logger.error(
        'Giro del riepilogo email di conservazione fallito',
        errore instanceof Error ? errore.stack : undefined
      )
      segnalaErroreJob('eseguiRiepilogoEmail', errore)
      return null
    } finally {
      this.riepilogoInEsecuzione = false
    }
  }

  private async giroRiepilogo(): Promise<EsitoGiroRiepilogoEmail> {
    const tenants = await this.aziendeConModulo()
    const totale: EsitoGiroRiepilogoEmail = {
      aziende: tenants.length,
      aziendeInErrore: 0,
      email: 0,
    }
    for (const tenant of tenants) {
      try {
        const esito = await this.riepilogo.giroAzienda(tenant.id, this.orologio())
        if (esito.esito === 'INVIATA') {
          totale.email++
          this.logger.log(
            `Riepilogo conservazione azienda ${tenant.id}: email a ${esito.destinatari} amministratori`
          )
        }
      } catch (errore: unknown) {
        totale.aziendeInErrore++
        this.logger.error(
          `Riepilogo email di conservazione fallito per l'azienda ${tenant.id}`,
          errore instanceof Error ? errore.stack : undefined
        )
        segnalaErroreJob('eseguiRiepilogoEmail', errore, { tenantId: tenant.id })
      }
    }
    return totale
  }
}
