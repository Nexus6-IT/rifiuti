/**
 * Corpo dell'evento salvato in `eventi_sdi_ricevuti.corpo` (4.5c). E' l'interpretazione GIA'
 * AUTENTICATA del webhook (`ProviderSdi.interpretaWebhook`), non il corpo grezzo: il job di
 * elaborazione non deve conoscere il formato di nessun provider. Scritto dalla rotta, letto dal job.
 */
import {
  ESITI_COMMITTENTE,
  TIPI_NOTIFICA_SDI,
  eAmbienteSdi,
  type AmbienteSdi,
  type EsitoCommittente,
  type TipoNotificaSdi,
} from '../../domain/fatturazione/sdi/codici'
import { nomePulito } from '../../infrastructure/fatturapa/ricevute/apri-file-fattura'
import type {
  FatturaRicevutaGrezza,
  NotificaSdiGrezza,
} from '../fatturazione/sdi/provider-sdi.port'

export interface CorpoEventoSdi {
  idProvider: string
  /** Ambiente configurato all'arrivo; assente negli eventi salvati prima di averlo. */
  ambiente?: AmbienteSdi
  notifica: {
    tipo: TipoNotificaSdi
    esitoCommittente: EsitoCommittente | null
    codiciErrore: string[]
    dataRicezioneSdi: string | null
    idNotifica: string | null
    /** XML della ricevuta in base64, se il provider lo ha dato. */
    fileBase64: string | null
  }
}

export function corpoDaNotifica(
  idProvider: string,
  n: NotificaSdiGrezza,
  ambiente: AmbienteSdi
): CorpoEventoSdi {
  return {
    idProvider,
    ambiente,
    notifica: {
      tipo: n.tipo,
      esitoCommittente: n.esitoCommittente,
      codiciErrore: n.codiciErrore,
      dataRicezioneSdi:
        n.dataRicezioneSdi && !Number.isNaN(n.dataRicezioneSdi.getTime())
          ? n.dataRicezioneSdi.toISOString()
          : null,
      idNotifica: n.idNotifica,
      fileBase64: n.file ? n.file.toString('base64') : null,
    },
  }
}

/** Legge un corpo salvato; `null` se la forma non e' quella attesa (mai un'eccezione). */
export function notificaDaCorpo(corpo: unknown): {
  idProvider: string
  ambiente: AmbienteSdi | null
  notifica: NotificaSdiGrezza
} | null {
  if (typeof corpo !== 'object' || corpo === null) return null
  const c = corpo as { idProvider?: unknown; ambiente?: unknown; notifica?: unknown }
  if (typeof c.idProvider !== 'string' || c.idProvider.length === 0) return null
  if (typeof c.notifica !== 'object' || c.notifica === null) return null
  const n = c.notifica as Record<string, unknown>
  if (!(TIPI_NOTIFICA_SDI as readonly unknown[]).includes(n.tipo)) return null
  const esito = (ESITI_COMMITTENTE as readonly unknown[]).includes(n.esitoCommittente)
    ? (n.esitoCommittente as EsitoCommittente)
    : null
  let data: Date | null = null
  if (typeof n.dataRicezioneSdi === 'string') {
    const d = new Date(n.dataRicezioneSdi)
    if (Number.isNaN(d.getTime())) return null
    data = d
  }
  return {
    idProvider: c.idProvider,
    ambiente: eAmbienteSdi(c.ambiente) ? c.ambiente : null,
    notifica: {
      tipo: n.tipo as TipoNotificaSdi,
      esitoCommittente: esito,
      codiciErrore: Array.isArray(n.codiciErrore)
        ? n.codiciErrore.filter((x): x is string => typeof x === 'string')
        : [],
      dataRicezioneSdi: data,
      idNotifica: typeof n.idNotifica === 'string' ? n.idNotifica : null,
      file: typeof n.fileBase64 === 'string' ? Buffer.from(n.fileBase64, 'base64') : null,
    },
  }
}

/** Corpo dell'evento di una fattura passiva arrivata (4.5p): solo l'id, il file lo scarica il job. */
export interface CorpoEventoFatturaRicevuta {
  tipoEvento: 'FATTURA_RICEVUTA'
  idFatturaProvider: string
  nomeFile: string
  /** Ambiente del provider all'arrivo: gli id di prova e di produzione possono coincidere. */
  ambiente: AmbienteSdi
  /** Solo sugli eventi del webhook: la riconciliazione riapre i propri, non questi. */
  canale?: 'WEBHOOK'
}

/** Fattura letta da un evento salvato; `ambiente` null sugli eventi salvati prima di averlo. */
export interface FatturaRicevutaSalvata extends FatturaRicevutaGrezza {
  ambiente: AmbienteSdi | null
}

/**
 * Falso se l'id di un provider non si puo' salvare: PostgreSQL rifiuta il carattere NUL e i surrogati
 * isolati, sia in `jsonb` sia nelle colonne di testo.
 */
export const eMemorizzabile = (testo: string): boolean => !/[\0\p{Surrogate}]/u.test(testo)

/** L'id va controllato prima con `eMemorizzabile`; il nome del file si ripulisce qui. */
export function corpoDaFatturaRicevuta(
  f: FatturaRicevutaGrezza,
  ambiente: AmbienteSdi
): CorpoEventoFatturaRicevuta {
  return {
    tipoEvento: 'FATTURA_RICEVUTA',
    idFatturaProvider: f.idProvider,
    nomeFile: nomePulito(f.nomeFile),
    ambiente,
  }
}

/** `null` se il corpo non e' un evento FATTURA_RICEVUTA ben formato (mai un'eccezione). */
export function fatturaRicevutaDaCorpo(corpo: unknown): FatturaRicevutaSalvata | null {
  if (typeof corpo !== 'object' || corpo === null) return null
  const c = corpo as Partial<Record<keyof CorpoEventoFatturaRicevuta, unknown>>
  if (c.tipoEvento !== 'FATTURA_RICEVUTA') return null
  if (typeof c.idFatturaProvider !== 'string' || typeof c.nomeFile !== 'string') return null
  if (!c.idFatturaProvider || !c.nomeFile) return null
  return {
    idProvider: c.idFatturaProvider,
    nomeFile: c.nomeFile,
    ambiente: eAmbienteSdi(c.ambiente) ? c.ambiente : null,
  }
}
