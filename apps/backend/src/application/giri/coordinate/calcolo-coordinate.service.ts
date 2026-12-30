/**
 * Job che calcola le coordinate delle sedi nuove o con l'indirizzo cambiato, e ritenta al massimo una volta
 * l'ora quelle rimaste senza punto o ferme al centro del comune.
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
import { CoordinateSediRepository } from './coordinate-sedi.repository'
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
      const uso: UsoServizio = { rimaste: richieste, erroriDiFila: 0 }
      for (const { id, tenantId } of sedi) {
        // Una sede che fallisce non ferma le altre: resta da calcolare, in fondo alla coda.
        try {
          const fatta = await TenantContext.run({ tenantId }, () =>
            this.calcolaSede(tenantId, id, uso)
          )
          if (!fatta) continue
          esito.elaborate++
          esito[fatta]++
        } catch (err) {
          this.logger.warn(`Coordinate di una sede non calcolate (${nomeErrore(err)})`)
          segnalaErroreJob('calcolaCoordinateSedi', err)
          await this.mettiInFondo(tenantId, id)
        }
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

  /** `null` = nulla di scritto: sede cambiata nel frattempo, o richieste esterne del giro finite. */
  private async calcolaSede(
    tenantId: string,
    sedeId: string,
    uso: UsoServizio
  ): Promise<EsitoSede | null> {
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
    if (!lettura) return null
    const { sede, indirizzo, inCache } = lettura

    if (sede.origine === 'MANUALE') {
      const scritta = await this.prisma.$transaction(tx =>
        this.repo.segnaDaConfermare(tx, tenantId, sede)
      )
      return scritta ? 'daConfermare' : null
    }

    // La richiesta sta FUORI dalle transazioni: puo' durare fino a 10 secondi.
    let trovato = inCache
    // Col servizio in errore si ripiega sul centro del comune, e si ritenta dopo un'ora.
    if (indirizzo && trovato === undefined && uso.erroriDiFila < ERRORI_DI_FILA) {
      if (uso.rimaste <= 0) return null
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

    return this.prisma.$transaction(async tx => {
      let punto: Punto | null = trovato ?? null
      let origine: Exclude<OrigineCoordinate, 'MANUALE'> | null = punto ? 'GEOCODIFICA' : null
      if (!punto) {
        punto = await this.repo.centroDelComune(tx, sede.comune, sede.provincia)
        if (punto) origine = 'CENTRO_COMUNE'
      }
      if (!(await this.repo.scriviCalcolo(tx, tenantId, sede, punto, origine))) return null
      return origine ? ESITO_PER_ORIGINE[origine] : 'mancanti'
    })
  }
}

/** Solo il nome dell'errore: il messaggio potrebbe contenere dati della sede. */
function nomeErrore(err: unknown): string {
  return err instanceof Error ? err.name : 'errore'
}
