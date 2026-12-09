import { HttpService } from '@nestjs/axios'
import { Inject, Injectable, Logger } from '@nestjs/common'
import { lastValueFrom } from 'rxjs'
import type { ServizioRentri } from '../../domain/rentri/continuita/codici'
import { classificaEsito } from '../../domain/rentri/continuita/classifica-esito'
import { RENTRI_CONFIG, RentriConfig } from './rentri-config'
import { RentriAuthService } from './rentri-auth.service'

/** Path del servizio sull'ente: `GET {baseUrl}/<segmento>/v1.0/status`. */
const SEGMENTO: Readonly<Record<ServizioRentri, string>> = {
  FORMULARI: 'formulari',
  CA_RENTRI: 'ca-rentri',
  VIDIMAZIONE_FORMULARI: 'vidimazione-formulari',
  DATI_REGISTRI: 'dati-registri',
  ANAGRAFICHE: 'anagrafiche',
  CODIFICHE: 'codifiche',
}

/** Tempo massimo di una sonda: oltre, per l'ente il servizio non risponde. */
export const TIMEOUT_SONDA_MS = 10_000
export const MAX_MESSAGGIO_ENTE = 500
const MAX_MESSAGGI = 5

/**
 * La sonda e' SPENTA di default: parte solo con `RENTRI_SONDA_ENTE_ATTIVA=true` (spazi e maiuscole
 * ignorati). Qualunque altro valore, anche `1` o `yes`, la lascia spenta: e' una chiamata verso l'ente.
 */
export function sondaEnteAttiva(valore: string | undefined): boolean {
  return valore?.trim().toLowerCase() === 'true'
}

/** Testo dell'ente reso innocuo: niente caratteri di controllo, spazi compattati, al massimo 500 caratteri. */
export function sanificaMessaggioEnte(testo: unknown): string {
  if (typeof testo !== 'string') return ''
  return (
    testo
      // eslint-disable-next-line no-control-regex
      .replace(/[\u0000-\u001F\u007F-\u009F]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, MAX_MESSAGGIO_ENTE)
  )
}

function elencoMessaggi(valore: unknown): string[] {
  if (!Array.isArray(valore)) return []
  return valore
    .map(sanificaMessaggioEnte)
    .filter(t => t.length > 0)
    .slice(0, MAX_MESSAGGI)
}

/** Esito grezzo di UNA richiesta a `/status`. */
export type EsitoStatus =
  | {
      tipo: 'RISPOSTA'
      status: number
      durataMs: number
      /** `status` del corpo (`Ok`, `Warning`, `Planned`); `null` se assente o di altro tipo. */
      stato: string | null
      warnings: string[]
      planned: string[]
    }
  | { tipo: 'ERRORE_RETE'; durataMs: number; codice: string }
  | { tipo: 'NON_ESEGUITA'; motivo: 'CREDENZIALE_ASSENTE' }

/** Esito della sonda per un servizio, per la logica di stato. */
export type EsitoSondaServizio = 'OK' | 'FALLITA' | 'LENTA' | 'NON_VALUTABILE'

export interface EsitoSonda {
  esito: EsitoSondaServizio
  warnings: string[]
  planned: string[]
}

/**
 * Traduce l'esito grezzo nell'esito della sonda (§3.2, §3.3):
 * - nessuna richiesta fatta, 401/403/423 e ogni 4xx diverso da 429/408: `NON_VALUTABILE` (problema
 *   dell'azienda o del contratto, non dice nulla sull'ente: mai un guasto, mai un cambio di stato);
 * - rete, timeout, 408, 5xx: `FALLITA`;
 * - 429, risposta oltre la soglia di latenza, corpo `Warning`: `LENTA`;
 * - 2xx `Ok` o `Planned`: `OK` (con la manutenzione annunciata in `planned`).
 */
export function esitoSonda(esito: EsitoStatus, latenzaLentaMs: number): EsitoSonda {
  const vuoto = { warnings: [], planned: [] }
  if (esito.tipo === 'NON_ESEGUITA') return { esito: 'NON_VALUTABILE', ...vuoto }
  if (esito.tipo === 'ERRORE_RETE') return { esito: 'FALLITA', ...vuoto }

  const classe = classificaEsito(esito.status, esito.durataMs, latenzaLentaMs)
  if (classe === 'PROBLEMA_AZIENDA') return { esito: 'NON_VALUTABILE', ...vuoto }
  if (classe === 'INDISPONIBILE') return { esito: 'FALLITA', ...vuoto }
  if (classe === 'CONGESTIONE') return { esito: 'LENTA', ...vuoto }

  // Classe OK o LENTO: conta solo una risposta 2xx.
  if (esito.status < 200 || esito.status >= 300) return { esito: 'NON_VALUTABILE', ...vuoto }
  const testi = { warnings: esito.warnings, planned: esito.planned }
  if (classe === 'LENTO' || esito.stato === 'Warning') return { esito: 'LENTA', ...testi }
  return { esito: 'OK', ...testi }
}

/**
 * Client della sonda: UN `GET /<servizio>/v1.0/status` per servizio, senza ritentativi e senza
 * passare dal rilevatore passivo (l'esito della sonda non e' traffico delle aziende: non va contato
 * due volte). Tutti i servizi richiedono il Bearer: si usa la credenziale d'ambiente dell'azienda
 * pilota (`RENTRI_ENV_TENANT_ID`), mai quella di un'azienda qualunque. Senza, la sonda non esce.
 */
@Injectable()
export class RentriStatusClient {
  private readonly logger = new Logger(RentriStatusClient.name)

  constructor(
    private readonly http: HttpService,
    @Inject(RENTRI_CONFIG) private readonly config: RentriConfig,
    private readonly auth: RentriAuthService
  ) {}

  async leggi(servizio: ServizioRentri): Promise<EsitoStatus> {
    const tenantId = this.config.envTenantId
    if (!tenantId) return { tipo: 'NON_ESEGUITA', motivo: 'CREDENZIALE_ASSENTE' }

    let authorization: string
    try {
      authorization = await this.auth.creaAuthorizationHeader(tenantId)
    } catch {
      // Certificato o chiave d'ambiente mancanti: configurazione, non guasto dell'ente.
      this.logger.warn(`Sonda ${servizio}: credenziale d'ambiente non utilizzabile, sonda saltata`)
      return { tipo: 'NON_ESEGUITA', motivo: 'CREDENZIALE_ASSENTE' }
    }

    const url = `${this.config.baseUrl}/${SEGMENTO[servizio]}/v1.0/status`
    const inizio = Date.now()
    try {
      const risposta = await lastValueFrom(
        this.http.get(url, {
          headers: { Authorization: authorization },
          timeout: TIMEOUT_SONDA_MS,
          // Ogni status e' una risposta dell'ente: la classifica e' di `esitoSonda`.
          validateStatus: () => true,
        })
      )
      const corpo: unknown = risposta.data
      const dati = corpo && typeof corpo === 'object' ? (corpo as Record<string, unknown>) : {}
      return {
        tipo: 'RISPOSTA',
        status: risposta.status,
        durataMs: Date.now() - inizio,
        stato: typeof dati.status === 'string' ? dati.status : null,
        warnings: elencoMessaggi(dati.warnings),
        planned: elencoMessaggi(dati.planned_notices),
      }
    } catch (errore: unknown) {
      const e = errore as { code?: string; response?: { status?: number } }
      // Un rifiuto con `response` e' comunque una risposta (client senza `validateStatus`).
      if (typeof e?.response?.status === 'number') {
        return {
          tipo: 'RISPOSTA',
          status: e.response.status,
          durataMs: Date.now() - inizio,
          stato: null,
          warnings: [],
          planned: [],
        }
      }
      const codice = e?.code === 'ECONNABORTED' || e?.code === 'ETIMEDOUT' ? 'TIMEOUT' : e?.code
      return { tipo: 'ERRORE_RETE', durataMs: Date.now() - inizio, codice: codice ?? 'ERRORE_RETE' }
    }
  }
}
