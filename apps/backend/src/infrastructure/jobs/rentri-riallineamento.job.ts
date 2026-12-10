import { Injectable, Logger, Optional } from '@nestjs/common'
import { Cron } from '@nestjs/schedule'
import { ModuliAttiviService } from '../../application/admin/moduli-attivi.service'
import { ContinuitaAttivaService } from '../../application/rentri/continuita/continuita-attiva.service'
import { CostruisciElencoUseCase } from '../../application/rentri/continuita/riallineamento/costruisci-elenco.use-case'
import { EsecuzioneRiallineamentoRepository } from '../../application/rentri/continuita/riallineamento/esecuzione-riallineamento.repository'
import { EseguiVoceUseCase } from '../../application/rentri/continuita/riallineamento/esegui-voce.use-case'
import { segnalaErroreJob } from '../../core/monitoring/segnala-errore-job'
import type { ServizioRentri } from '../../domain/rentri/continuita/codici'
import { leggiSoglie } from '../../domain/rentri/continuita/soglie'
import { DisponibilitaRentriService } from '../rentri/disponibilita/disponibilita-rentri.service'
import { limitaPerQuota, pausaPerServizio } from '../rentri/disponibilita/pausa-per-servizio'
import type { EsitoGiroRentri } from './esito-giro-rentri'
import { cronRiallineamentoRentri } from './rentri-cron-collaudo'

/** Servizi dell'ente che le voci automatiche usano. */
const SERVIZI_RIALLINEAMENTO: readonly ServizioRentri[] = ['FORMULARI', 'DATI_REGISTRI']

/** Voci automatiche per azienda e per giro (prima della riduzione della ripartenza graduale). */
export const VOCI_PER_AZIENDA_PER_GIRO = 20

/**
 * Esecuzione del riallineamento RENTRI (K8b, piano §5.3), ogni 5 minuti.
 *
 * Per ogni giro: le aziende con voci aperte o con elenchi da ricostruire, in giro (al massimo
 * `RENTRI_RIALLINEAMENTO_AZIENDE_PER_GIRO`, a rotazione), ciascuna nel suo contesto:
 * 1. ricostruisce gli elenchi (periodi chiusi senza elenco completo e FIR annullati dopo la chiusura senza voce);
 * 2. esegue le voci automatiche nell'ordine di §5.3, solo per i servizi dell'ente `OPERATIVO` o `SCONOSCIUTO` (nessuna
 *    evidenza di guasto, come K7; con `LENTO`, `IN_RIPRESA` o `NON_DISPONIBILE` non si chiama l'ente; dopo il rientro vale la quota di ripartenza) e solo se l'azienda NON e' in
 *    continuita'; i controlli locali (FIR annullato, copia gia' registrata) girano sempre.
 * Nessuna chiamata all'ente parte da qui direttamente: ogni voce passa dai casi d'uso esistenti. Un errore su una
 * voce, un periodo o un'azienda non ferma gli altri. Fra processi regge il lock della voce; nel processo un flag
 * evita due giri sovrapposti.
 */
@Injectable()
export class RentriRiallineamentoJob {
  private readonly logger = new Logger(RentriRiallineamentoJob.name)
  private inEsecuzione = false
  /** Avanza a ogni giro, cosi' le aziende ruotano anche quando sono piu' del limite. */
  private offset = 0

  constructor(
    private readonly repository: EsecuzioneRiallineamentoRepository,
    private readonly esegui: EseguiVoceUseCase,
    private readonly costruisci: CostruisciElencoUseCase,
    private readonly continuita: ContinuitaAttivaService,
    private readonly moduli: ModuliAttiviService,
    @Optional() private readonly disponibilita?: DisponibilitaRentriService
  ) {}

  @Cron(cronRiallineamentoRentri(process.env.RENTRI_RIALLINEAMENTO_CRON))
  async eseguiRiallineamento(): Promise<void> {
    try {
      await this.giro()
    } catch (error: unknown) {
      segnalaErroreJob('eseguiRiallineamento', error)
    }
  }

  /** Un giro; separato dal `@Cron` per i test e per un rilancio. */
  async giro(adesso: Date = new Date()): Promise<EsitoGiroRentri | null> {
    if (this.inEsecuzione) {
      this.logger.warn('Giro di riallineamento RENTRI ancora in corso: salto questo')
      return null
    }
    this.inEsecuzione = true
    try {
      const [conVoci, daRigenerare] = await Promise.all([
        this.repository.tenantConVociAperte(adesso),
        this.repository.tenantConElenchiDaRigenerare(),
      ])
      const candidati = [...new Set([...conVoci, ...daRigenerare])].sort()
      if (candidati.length === 0) return { tenantTotali: 0, tenantConErrore: 0 }
      const abilitate = await this.moduli.tenantConModulo(candidati, 'rentri')
      const aziende = candidati.filter(id => abilitate.has(id))

      // Stato dell'ente per servizio: un servizio e' eseguibile se non e' in pausa e non e' lento o in ripresa.
      const eseguibili = new Set<ServizioRentri>()
      let quota = 1
      for (const servizio of SERVIZI_RIALLINEAMENTO) {
        const pausa = await pausaPerServizio(this.disponibilita, servizio, adesso)
        // `SCONOSCIUTO` = nessuna informazione (o scadenza del passivo): senza evidenza di guasto non si ferma
        // l'allineamento; la quota di ripartenza vale comunque (K7). `LENTO` e `IN_RIPRESA` aspettano.
        if (!pausa.inPausa && (pausa.stato === 'OPERATIVO' || pausa.stato === 'SCONOSCIUTO')) {
          eseguibili.add(servizio)
          quota = Math.min(quota, pausa.quota)
        }
      }

      const limite = limitaPerQuota(leggiSoglie().aziendePerGiro, quota)
      const inGiro = this.scegli(aziende, limite)
      let tenantConErrore = 0
      for (const tenantId of inGiro) {
        try {
          await this.giroAzienda(tenantId, eseguibili, quota)
        } catch (errore) {
          tenantConErrore++
          this.logger.error(
            `Riallineamento RENTRI: azienda ${tenantId} fallita, si prosegue`,
            errore instanceof Error ? errore.stack : String(errore)
          )
          segnalaErroreJob('eseguiRiallineamento', errore, { tenantId })
        }
      }
      return { tenantTotali: inGiro.length, tenantConErrore }
    } catch (errore) {
      this.logger.error(
        'Giro di riallineamento RENTRI fallito',
        errore instanceof Error ? errore.stack : String(errore)
      )
      segnalaErroreJob('eseguiRiallineamento', errore)
      return null
    } finally {
      this.inEsecuzione = false
    }
  }

  private scegli(aziende: readonly string[], limite: number): string[] {
    if (aziende.length <= limite) return [...aziende]
    const inizio = this.offset % aziende.length
    this.offset += limite
    return Array.from({ length: limite }, (_, i) => aziende[(inizio + i) % aziende.length])
  }

  private async giroAzienda(
    tenantId: string,
    eseguibili: ReadonlySet<ServizioRentri>,
    quota: number
  ): Promise<void> {
    // 1. Elenchi: prima i periodi senza elenco completo, poi gli annulli successivi alla chiusura.
    let daCostruire: string[] = []
    try {
      daCostruire = await this.repository.periodiChiusiSenzaElenco(tenantId)
    } catch (errore) {
      // Un guasto nella ricostruzione non deve saltare le voci dell'azienda (M4).
      this.logger.error(
        `Elenchi di riallineamento non letti (azienda ${tenantId})`,
        errore instanceof Error ? errore.stack : String(errore)
      )
      segnalaErroreJob('eseguiRiallineamento', errore, { tenantId })
    }
    for (const periodoId of daCostruire) {
      try {
        await this.costruisci.execute({ tenantId, periodoId })
      } catch (errore) {
        this.logger.error(
          `Elenco di riallineamento non costruito (azienda ${tenantId}, periodo ${periodoId})`,
          errore instanceof Error ? errore.stack : String(errore)
        )
        segnalaErroreJob('eseguiRiallineamento', errore, { tenantId, periodoId })
      }
    }
    try {
      await this.costruisci.ricostruisciPerAnnulliMancanti(tenantId)
    } catch (errore) {
      segnalaErroreJob('eseguiRiallineamento', errore, { tenantId })
    }

    // 2. Voci. Con la continuita' riaccesa le automatiche si sospendono (l'elenco resta e si completa dopo).
    const inContinuita = (await this.continuita.perTenant(tenantId)) !== null
    await this.esegui.eseguiAzienda(tenantId, {
      serviziEseguibili: inContinuita ? new Set() : eseguibili,
      maxVoci: limitaPerQuota(VOCI_PER_AZIENDA_PER_GIRO, quota),
      continuitaRiaccesa: async () => (await this.continuita.perTenant(tenantId)) !== null,
    })
  }
}
