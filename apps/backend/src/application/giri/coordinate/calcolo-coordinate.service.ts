/**
 * Job che calcola le coordinate delle sedi nuove o con l'indirizzo cambiato, e ritenta al massimo una volta
 * l'ora quelle rimaste senza punto o ferme al centro del comune. Ogni giro ha due passaggi: prima tutto cio'
 * che non esce dall'azienda (cache, centro del comune, anche provvisorio), poi le richieste al servizio
 * esterno, poche per giro. Cosi' con molte sedi un punto c'e' subito e si affina nei giri seguenti.
 *
 * Privacy: verso l'esterno esce solo cio' che passa da `indirizzoGeocodificabile` (mai una persona fisica),
 * solo col kill switch acceso, e sullo stato della ditta riletto subito prima della richiesta. Nei log non
 * entrano indirizzi ne' id.
 */
import { Inject, Injectable, Logger } from '@nestjs/common'
import { Cron } from '@nestjs/schedule'
import type { OrigineCoordinate } from '@prisma/client'
import { TenantContext } from '../../../core/context/tenant-context'
import { segnalaErroreJob } from '../../../core/monitoring/segnala-errore-job'
import { PrismaService } from '../../../infrastructure/persistence/prisma.service'
import { PrismaSistemaService } from '../../../infrastructure/persistence/prisma-sistema.service'
import { ReferenceDataSeederService } from '../../reference-data/reference-data-seeder.service'
import {
  CoordinateSediRepository,
  type SedeInCoda,
  type SedePendente,
} from './coordinate-sedi.repository'
import {
  indirizzoGeocodificabile,
  type EsitoCalcoloCoordinate,
  type Punto,
} from './coordinate.tipi'
import {
  GEOCODIFICA,
  GeocodificaNonRiuscitaError,
  geocodificaEsternaAttiva,
  type GeocodificaPorta,
} from './geocodifica.porta'

/** Ogni minuto. I 15 secondi la distinguono dagli altri job di ogni minuto (v. `JOB_SCHEDULATI`). */
export const CRON_COORDINATE_SEDI = '15 * * * * *'

/** Sedi lette per giro: quelle che non hanno bisogno del servizio esterno costano poco. */
const SEDI_PER_GIRO = 500
/** Richieste esterne per giro: una al secondo, un giro sta nel suo minuto. */
const RICHIESTE_PER_GIRO = 30
/** Errori di fila del servizio (non di un singolo indirizzo) dopo i quali il servizio non si chiama piu' fino a fine giro. */
const ERRORI_DI_FILA = 3

type EsitoSede = Exclude<keyof EsitoCalcoloCoordinate, 'elaborate'>
/** `null` = nulla di scritto. `daGeocodificare` = manca solo la richiesta al servizio esterno. */
interface Passaggio {
  esito: EsitoSede | null
  daGeocodificare: boolean
}

/** Uso del servizio esterno nel giro in corso. */
interface UsoServizio {
  rimaste: number
  erroriDiFila: number
}

const ESITO_PER_ORIGINE = {
  GEOCODIFICA: 'geocodificate',
  CENTRO_COMUNE: 'centroComune',
} as const

@Injectable()
export class CalcoloCoordinateService {
  private readonly logger = new Logger(CalcoloCoordinateService.name)
  private inCorso = false

  constructor(
    private readonly sistema: PrismaSistemaService,
    private readonly prisma: PrismaService,
    private readonly repo: CoordinateSediRepository,
    @Inject(GEOCODIFICA) private readonly geocodifica: GeocodificaPorta,
    private readonly seed: ReferenceDataSeederService
  ) {}

  @Cron(CRON_COORDINATE_SEDI)
  async giroProgrammato(): Promise<void> {
    // Al primo avvio i comuni arrivano dopo: senza il loro centro le sedi aspetterebbero un'altra ora.
    if (this.seed.inCorso) return
    try {
      await this.calcolaPendenti()
    } catch (err) {
      this.logger.error(`Calcolo delle coordinate non riuscito (${nomeErrore(err)})`)
      segnalaErroreJob('calcolaCoordinateSedi', err)
    }
  }

  /** Un giro: al massimo `richieste` chiamate esterne. Se un altro giro e' in corso non fa nulla. */
  async calcolaPendenti(richieste = RICHIESTE_PER_GIRO): Promise<EsitoCalcoloCoordinate> {
    const esito: EsitoCalcoloCoordinate = {
      elaborate: 0,
      geocodificate: 0,
      centroComune: 0,
      mancanti: 0,
      daConfermare: 0,
    }
    if (this.inCorso) return esito
    this.inCorso = true
    try {
      // Sistema: la coda e' di tutte le aziende; ogni sede si elabora poi nel contesto della sua.
      const sedi = await this.repo.elencaPendenti(
        this.sistema,
        SEDI_PER_GIRO,
        geocodificaEsternaAttiva(process.env)
      )
      // Una sede conta una volta: vale l'ultimo esito scritto nel giro.
      const esiti = new Map<string, EsitoSede>()
      const passa = async (
        { id, tenantId }: SedeInCoda,
        uso: UsoServizio | null
      ): Promise<boolean> => {
        // Una sede che fallisce non ferma le altre: resta da calcolare, in fondo alla coda.
        try {
          const p = await TenantContext.run({ tenantId }, () => this.calcolaSede(tenantId, id, uso))
          if (p.esito) esiti.set(id, p.esito)
          return p.daGeocodificare
        } catch (err) {
          this.logger.warn(`Coordinate di una sede non calcolate (${nomeErrore(err)})`)
          segnalaErroreJob('calcolaCoordinateSedi', err)
          await this.mettiInFondo(tenantId, id)
          return false
        }
      }

      const daGeocodificare: typeof sedi = []
      for (const sede of sedi) {
        // Chi ha gia' il centro aspetta solo il servizio: si rilegge al suo turno, non a ogni giro.
        if (sede.alCentro || (await passa(sede, null))) daGeocodificare.push(sede)
      }

      const uso: UsoServizio = { rimaste: richieste, erroriDiFila: 0 }
      for (const sede of daGeocodificare) {
        // Finite le richieste le altre aspettano il prossimo giro; col servizio in errore no: v. `calcolaSede`.
        if (uso.rimaste <= 0 && uso.erroriDiFila < ERRORI_DI_FILA) break
        await passa(sede, uso)
      }

      for (const e of esiti.values()) {
        esito.elaborate++
        esito[e]++
      }
      return esito
    } finally {
      this.inCorso = false
    }
  }

  private async mettiInFondo(tenantId: string, sedeId: string): Promise<void> {
    try {
      await TenantContext.run({ tenantId }, () =>
        this.prisma.$transaction(tx => this.repo.segnaTentativo(tx, tenantId, sedeId))
      )
    } catch (err) {
      this.logger.warn(`Tentativo sulle coordinate non registrato (${nomeErrore(err)})`)
    }
  }

  /**
   * Senza `uso` (primo passaggio) non chiama mai il servizio: se servirebbe, scrive il centro del comune
   * come provvisorio e lo dice. Nulla di scritto se la sede e' cambiata nel frattempo.
   */
  private async calcolaSede(
    tenantId: string,
    sedeId: string,
    uso: UsoServizio | null
  ): Promise<Passaggio> {
    const lettura = await this.prisma.$transaction(async tx => {
      const attiva = geocodificaEsternaAttiva(process.env)
      const sede = await this.repo.leggiPendente(tx, tenantId, sedeId, attiva)
      if (!sede) return null
      const indirizzo = attiva ? indirizzoGeocodificabile(sede) : null
      const inCache =
        indirizzo && sede.origine !== 'MANUALE'
          ? await this.repo.leggiCache(tx, sede.hash)
          : undefined
      return { sede, indirizzo, inCache }
    })
    if (!lettura) return scritto(null)
    const { sede, indirizzo, inCache } = lettura

    if (sede.origine === 'MANUALE') {
      const scritta = await this.prisma.$transaction(tx =>
        this.repo.segnaDaConfermare(tx, tenantId, sede)
      )
      return scritto(scritta ? 'daConfermare' : null)
    }

    if (!uso && indirizzo && inCache === undefined) {
      return { esito: await this.scriviProvvisorio(tenantId, sede), daGeocodificare: true }
    }

    // La richiesta sta FUORI dalle transazioni: puo' durare fino a 10 secondi.
    let trovato = inCache
    // Col servizio in errore si ripiega sul centro del comune, e si ritenta dopo un'ora.
    if (uso && indirizzo && trovato === undefined && uso.erroriDiFila < ERRORI_DI_FILA) {
      uso.rimaste--
      try {
        trovato = await this.geocodifica.geocodifica(indirizzo)
        uso.erroriDiFila = 0
      } catch (err) {
        const soloIndirizzo = err instanceof GeocodificaNonRiuscitaError && err.soloIndirizzo
        if (!soloIndirizzo) uso.erroriDiFila++
        this.logger.warn(`Geocodifica non riuscita, uso il centro del comune (${nomeErrore(err)})`)
      }
      // Transazione propria: se il resto fallisce, la richiesta esterna non si ripete.
      const risposta = trovato
      if (risposta !== undefined) {
        await this.prisma.$transaction(tx => this.repo.scriviCache(tx, sede.hash, risposta))
      }
    }

    const esito = await this.prisma.$transaction(async tx => {
      let punto: Punto | null = trovato ?? null
      let origine: Exclude<OrigineCoordinate, 'MANUALE'> | null = punto ? 'GEOCODIFICA' : null
      if (!punto) {
        punto = await this.repo.centroDelComune(tx, sede.comune, sede.provincia)
        if (punto) origine = 'CENTRO_COMUNE'
      }
      if (!(await this.repo.scriviCalcolo(tx, tenantId, sede, punto, origine))) return null
      return origine ? ESITO_PER_ORIGINE[origine] : 'mancanti'
    })
    return scritto(esito)
  }

  /** Il centro del comune, se la sede non ha gia' un punto per l'indirizzo di adesso. */
  private scriviProvvisorio(tenantId: string, sede: SedePendente): Promise<EsitoSede | null> {
    if (sede.calcolata && sede.origine !== null) return Promise.resolve(null)
    return this.prisma.$transaction(async tx => {
      const centro = await this.repo.centroDelComune(tx, sede.comune, sede.provincia)
      if (sede.calcolata && !centro) return null
      if (!(await this.repo.scriviProvvisorio(tx, tenantId, sede, centro))) return null
      return centro ? 'centroComune' : 'mancanti'
    })
  }
}

const scritto = (esito: EsitoSede | null): Passaggio => ({ esito, daGeocodificare: false })

/** Solo il nome dell'errore: il messaggio potrebbe contenere dati della sede. */
function nomeErrore(err: unknown): string {
  return err instanceof Error ? err.name : 'errore'
}
