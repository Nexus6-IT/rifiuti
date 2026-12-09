import { ABBONAMENTO_OPERATIVO_DEL_GRUPPO } from '../../application/billing/contratto-gruppo.service'
import { Injectable, Optional } from '@nestjs/common'
import { Cron, CronExpression } from '@nestjs/schedule'
import { ModuliAttiviService } from '../../application/admin/moduli-attivi.service'
import { LoggerService } from '../../core/logger/logger.service'
import { segnalaErroreJob } from '../../core/monitoring/segnala-errore-job'
import { PrismaSistemaService } from '../persistence/prisma-sistema.service'
import { TenantContext } from '../../core/context/tenant-context'
import { RiconciliaStatoRentriUseCase } from '../../application/rentri/riconcilia-stato-rentri.use-case'
import { AggiornaCopieRentriUseCase } from '../../application/rentri/aggiorna-copie-rentri.use-case'
import { SOGLIA_GIRI_DIGITALI_INCOMPLETI } from '../../application/rentri/aggiorna-copie-rentri.avviso'
import { AggiornaCopieCartaceeRentriUseCase } from '../../application/rentri/aggiorna-copie-cartacee-rentri.use-case'
import { RentriCredentialResolver } from '../rentri/rentri-credential.resolver'
import { EsitoGiroRentri } from './esito-giro-rentri'
import { DisponibilitaRentriService } from '../rentri/disponibilita/disponibilita-rentri.service'
import { pausaPerServizio, ruotaPerQuota } from '../rentri/disponibilita/pausa-per-servizio'
import { escludiPiattaforma } from '../../core/context/azienda-piattaforma'

/** K7: giro non eseguito perche' l'ente e' in pausa (NON_DISPONIBILE o IN_RIPRESA). */
export class RiconciliazioneInPausaError extends Error {
  constructor(stato: string) {
    super(`Riconciliazione RENTRI non eseguita: ente in pausa (${stato})`)
    this.name = 'RiconciliazioneInPausaError'
  }
}

/**
 * Job di riconciliazione periodica dello stato RENTRI (R5, Task 4).
 *
 * Frequenza: ogni 6 ore (4 esecuzioni al giorno), per tenant. Le divergenze
 * rilevanti (operazione fatta sul portale, trasmissione persa) nascono da
 * eventi umani o di manutenzione, non da un processo che cambia stato ogni
 * minuto — un ritardo di poche ore prima di rilevarle è accettabile per un
 * dato che oggi non viene riconciliato affatto. Un intervallo più corto (es.
 * ogni 15 minuti, 96 volte/giorno) non cambierebbe l'esperienza utente in
 * modo percepibile ma moltiplicherebbe per 24 il traffico verso l'ente per
 * un beneficio che non esiste finché l'utente non è in una pagina che
 * dipende da quel dato aggiornato — e quella pagina (R5 Task 3, diagnostica)
 * non aspetta comunque la riconciliazione: legge l'ultimo risultato noto.
 *
 * Isolamento per tenant: un tenant con errori (es. credenziale scaduta, già
 * rilevato) non deve bloccare la riconciliazione degli altri — try/catch PER
 * TENANT, non attorno all'intero giro. Pattern di iterazione sui tenant
 * attivi identico a `DeadlineCheckerService`
 * (`application/notifications/deadline-checker.service.ts`).
 */
@Injectable()
export class RentriRiconciliazioneJob {
  /** K7: avanza a ogni giro ridotto della ripartenza, cosi' le aziende ruotano. */
  private offsetRipartenza = 0

  constructor(
    private readonly sistema: PrismaSistemaService,
    private readonly riconciliaStatoRentri: RiconciliaStatoRentriUseCase,
    private readonly logger: LoggerService,
    private readonly credenziali: RentriCredentialResolver,
    private readonly moduli: ModuliAttiviService,
    // FIR in viaggio P10: aggiorna le copie digitali da confermare. Opzionale: i test e gli script che costruiscono il
    // job a mano non lo passano.
    @Optional() private readonly aggiornaCopie?: AggiornaCopieRentriUseCase,
    // FIR in viaggio P11: stesso giro per le copie cartacee (e stesso avviso agli ADMIN, con i conteggi di entrambe).
    @Optional() private readonly aggiornaCopieCartacee?: AggiornaCopieCartaceeRentriUseCase,
    // K7: stato dell'ente (servizio FORMULARI). Opzionale: senza, nessuna pausa.
    @Optional() private readonly disponibilita?: DisponibilitaRentriService
  ) {
    this.logger.setContext(RentriRiconciliazioneJob.name)
  }

  /** Handler dello scheduler: non rilancia mai e segnala a Bugsink l'errore generale. */
  @Cron(CronExpression.EVERY_6_HOURS)
  async eseguiRiconciliazione(): Promise<void> {
    try {
      await this.riconcilia()
    } catch (error: unknown) {
      // Pausa dell'ente: stato atteso, non un errore da segnalare a Bugsink.
      if (error instanceof RiconciliazioneInPausaError) return
      segnalaErroreJob('eseguiRiconciliazione', error)
    }
  }

  /**
   * Il giro vero e proprio, chiamabile anche dal rilancio manuale. Un errore
   * generale (es. lettura dei tenant) si logga e si rilancia: lo registra
   * l'audit come fallito; la segnalazione a Bugsink spetta all'handler @Cron.
   */
  async riconcilia(): Promise<EsitoGiroRentri> {
    this.logger.info('Avvio riconciliazione periodica stato RENTRI')

    // K7: ente fermo o in ripresa -> il giro si salta (la diagnostica legge l'ultimo risultato noto).
    const pausa = await pausaPerServizio(this.disponibilita, 'FORMULARI')
    if (pausa.inPausa) {
      this.logger.info('Riconciliazione RENTRI saltata: ente in pausa', { stato: pausa.stato })
      // Non un successo con 0 aziende: il rilancio manuale lo registra come non eseguito.
      throw new RiconciliazioneInPausaError(pausa.stato)
    }

    try {
      // Sistema: elenco di tutte le aziende attive, senza un'azienda nota in partenza
      const candidati = await this.sistema.tenant.findMany({
        where: escludiPiattaforma({ OR: ABBONAMENTO_OPERATIVO_DEL_GRUPPO }),
        select: { id: true },
      })

      // Solo le aziende col modulo rentri (D4b): UNA query per tutte, senza N+1.
      const conModulo = await this.moduli.tenantConModulo(
        candidati.map(t => t.id),
        'rentri'
      )
      const conModuloTutti = candidati.filter(t => conModulo.has(t.id))
      // Ripartenza graduale: un quarto delle aziende per giro (a rotazione: l'offset avanza a ogni giro ridotto).
      const tenants = ruotaPerQuota(conModuloTutti, pausa.quota, this.offsetRipartenza)
      if (tenants.length < conModuloTutti.length) {
        this.offsetRipartenza += tenants.length
        this.logger.info('Riconciliazione RENTRI in ripartenza: giro ridotto', {
          aziende: tenants.length,
          aziendeTotali: conModuloTutti.length,
        })
      }

      let tenantConSuccesso = 0
      let tenantConErrore = 0

      for (const tenant of tenants) {
        // Azienda senza certificato RENTRI (e non legata all'env): non e' un guasto,
        // si salta con un info e senza segnalazione a Bugsink.
        try {
          const haCredenziale = await TenantContext.run(
            { tenantId: tenant.id },
            async () => await this.credenziali.haCredenziale(tenant.id)
          )
          if (!haCredenziale) {
            this.logger.info(`azienda ${tenant.id} senza certificato RENTRI: saltata`, {
              tenantId: tenant.id,
            })
            continue
          }
          // Il use case apre da se il contesto dell'azienda (TenantContext.run al suo interno)
          const risultato = await this.riconciliaStatoRentri.execute(tenant.id)
          tenantConSuccesso++
          await this.aggiornaCopieEAvvisa(tenant.id)

          this.logger.info('Riconciliazione RENTRI completata per il tenant', {
            tenantId: tenant.id,
            controllati: risultato.controllati,
            corretti: risultato.corretti,
            segnalati: risultato.segnalati,
            nessunaDivergenza: risultato.nessunaDivergenza,
          })
        } catch (error: unknown) {
          // Isolamento per tenant: un errore (es. credenziale scaduta,
          // certificato revocato) NON deve interrompere il giro per gli altri
          // tenant. Loggato e basta — il giro successivo (fra 6 ore) riprova
          // da solo, e il tenant vede comunque il proprio stato di errore
          // nella diagnostica (R5 Task 3), che legge dati locali già esistenti
          // e non dipende da questo job per essere popolata.
          tenantConErrore++
          this.logger.error(
            'Riconciliazione RENTRI fallita per il tenant, si prosegue con gli altri',
            error instanceof Error ? error : new Error(String(error)),
            { tenantId: tenant.id }
          )
          segnalaErroreJob('eseguiRiconciliazione', error, { tenantId: tenant.id })
        }
      }

      this.logger.info('Riconciliazione periodica stato RENTRI completata', {
        tenantTotali: tenants.length,
        tenantConSuccesso,
        tenantConErrore,
      })

      return { tenantTotali: tenants.length, tenantConErrore }
    } catch (error: unknown) {
      this.logger.error(
        'Riconciliazione periodica stato RENTRI fallita',
        error instanceof Error ? error : new Error(String(error))
      )
      throw error
    }
  }

  /**
   * Copie digitali (P10) e cartacee (P11): i due giri registrano senza avvisare, poi UNA valutazione per azienda con i
   * conteggi di entrambe (una notifica per azienda e giro). Se un giro e' fallito o parziale non si valuta: i conteggi
   * non sarebbero affidabili e la firma dell'ultimo avviso resta com'era. Nessuna conferma automatica.
   */
  private async aggiornaCopieEAvvisa(tenantId: string): Promise<void> {
    let digitaliComplete = true
    let incompletiDiFila = 0
    if (this.aggiornaCopie) {
      digitaliComplete = await this.segnalaCopieDaConfermare(tenantId)
      incompletiDiFila = await this.aggiornaCopie.segnaGiro(tenantId, digitaliComplete)
    }
    let cartaceeComplete = true
    if (this.aggiornaCopieCartacee) {
      cartaceeComplete = await this.segnalaCopieCartaceeDaConfermare(tenantId)
    }
    if (!this.aggiornaCopie && !this.aggiornaCopieCartacee) return
    if (!cartaceeComplete) return
    const avvisante = (this.aggiornaCopie ?? this.aggiornaCopieCartacee)!
    if (digitaliComplete) {
      await avvisante.avvisa(tenantId)
    } else if (incompletiDiFila >= SOGLIA_GIRI_DIGITALI_INCOMPLETI) {
      // L'ente non completa il giro digitale da molte ore: non si lasciano senza avviso anche le cartacee.
      await avvisante.avvisa(tenantId, { digitaliNonDisponibili: true })
    }
  }

  /**
   * Copie digitali del FIR rese disponibili all'azienda (P10): le segnala (log e registro locale) e NON le conferma
   * mai. Best effort e isolato: un errore qui non rende fallito il giro dello stato.
   */
  private async segnalaCopieDaConfermare(tenantId: string): Promise<boolean> {
    if (!this.aggiornaCopie) return true
    try {
      const r = await this.aggiornaCopie.execute(tenantId, { avvisa: false })
      if (r.daConfermare.length > 0 || r.confermateDallEnte > 0) {
        this.logger.info('Copie digitali del FIR da confermare', {
          tenantId,
          daConfermare: r.daConfermare.length,
          confermateDallEnte: r.confermateDallEnte,
          senzaFirLocale: r.senzaFirLocale.length,
        })
      }
      return r.completo !== false
    } catch (error: unknown) {
      this.logger.warn(
        'Aggiornamento delle copie digitali RENTRI non riuscito: si riprova al giro dopo',
        {
          tenantId,
          errore: error instanceof Error ? error.message : String(error),
        }
      )
      return false
    }
  }

  /**
   * Copie cartacee del FIR rese disponibili all'azienda (P11): le registra e, con le digitali, alimenta l'avviso agli
   * ADMIN. Non conferma ne' respinge mai. Best effort e isolato come le digitali.
   */
  private async segnalaCopieCartaceeDaConfermare(tenantId: string): Promise<boolean> {
    if (!this.aggiornaCopieCartacee) return true
    try {
      const r = await this.aggiornaCopieCartacee.execute(tenantId, { avvisa: false })
      if (r.daConfermare.length > 0 || r.confermateDallEnte > 0) {
        this.logger.info('Copie cartacee del FIR da confermare', {
          tenantId,
          daConfermare: r.daConfermare.length,
          confermateDallEnte: r.confermateDallEnte,
        })
      }
      return r.completo !== false
    } catch (error: unknown) {
      this.logger.warn(
        'Aggiornamento delle copie cartacee RENTRI non riuscito: si riprova al giro dopo',
        { tenantId, errore: error instanceof Error ? error.message : String(error) }
      )
      return false
    }
  }
}
