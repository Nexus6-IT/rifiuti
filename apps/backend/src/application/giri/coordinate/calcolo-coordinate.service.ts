/**
 * Job che calcola le coordinate delle sedi nuove o con l'indirizzo cambiato.
 *
 * Privacy: verso l'esterno esce solo cio' che passa da `indirizzoGeocodificabile` (mai una persona fisica),
 * solo col kill switch acceso, e sullo stato della ditta riletto subito prima della richiesta. Nei log non
 * entrano indirizzi ne' id.
 */
import { Inject, Injectable, Logger } from '@nestjs/common'
import { Cron, CronExpression } from '@nestjs/schedule'
import type { OrigineCoordinate } from '@prisma/client'
import { TenantContext } from '../../../core/context/tenant-context'
import { segnalaErroreJob } from '../../../core/monitoring/segnala-errore-job'
import { PrismaService } from '../../../infrastructure/persistence/prisma.service'
import { PrismaSistemaService } from '../../../infrastructure/persistence/prisma-sistema.service'
import { CoordinateSediRepository } from './coordinate-sedi.repository'
import {
  indirizzoGeocodificabile,
  type EsitoCalcoloCoordinate,
  type Punto,
} from './coordinate.tipi'
import { GEOCODIFICA, geocodificaEsternaAttiva, type GeocodificaPorta } from './geocodifica.porta'

const LIMITE_PER_GIRO = 30

type EsitoSede = Exclude<keyof EsitoCalcoloCoordinate, 'elaborate'>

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
    @Inject(GEOCODIFICA) private readonly geocodifica: GeocodificaPorta
  ) {}

  @Cron(CronExpression.EVERY_MINUTE)
  async giroProgrammato(): Promise<void> {
    try {
      await this.calcolaPendenti()
    } catch (err) {
      this.logger.error(`Calcolo delle coordinate non riuscito (${nomeErrore(err)})`)
      segnalaErroreJob('calcolaCoordinateSedi', err)
    }
  }

  /** Un giro: al massimo `limite` sedi. Se un altro giro e' in corso non fa nulla. */
  async calcolaPendenti(limite = LIMITE_PER_GIRO): Promise<EsitoCalcoloCoordinate> {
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
      const sedi = await this.repo.elencaPendenti(this.sistema, limite)
      for (const { id, tenantId } of sedi) {
        // Una sede che fallisce non ferma le altre: resta in coda per il giro dopo.
        try {
          const fatta = await TenantContext.run({ tenantId }, () => this.calcolaSede(tenantId, id))
          if (!fatta) continue
          esito.elaborate++
          esito[fatta]++
        } catch (err) {
          this.logger.warn(`Coordinate di una sede non calcolate (${nomeErrore(err)})`)
          segnalaErroreJob('calcolaCoordinateSedi', err)
        }
      }
      return esito
    } finally {
      this.inCorso = false
    }
  }

  /** `null` = la sede e' cambiata nel frattempo, nulla di scritto. */
  private async calcolaSede(tenantId: string, sedeId: string): Promise<EsitoSede | null> {
    const lettura = await this.prisma.$transaction(async tx => {
      const sede = await this.repo.leggiPendente(tx, tenantId, sedeId)
      if (!sede) return null
      const indirizzo = geocodificaEsternaAttiva(process.env)
        ? indirizzoGeocodificabile(sede)
        : null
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
    let daMettereInCache = false
    if (indirizzo && trovato === undefined) {
      try {
        trovato = await this.geocodifica.geocodifica(indirizzo)
        daMettereInCache = true
      } catch (err) {
        this.logger.warn(`Geocodifica non riuscita, uso il centro del comune (${nomeErrore(err)})`)
      }
    }

    return this.prisma.$transaction(async tx => {
      if (daMettereInCache) await this.repo.scriviCache(tx, sede.hash, trovato ?? null)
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
