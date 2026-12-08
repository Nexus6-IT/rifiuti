import type { Prisma } from '@prisma/client'
import type { TipoDocumentoConservazione } from '../../../domain/conservazione/codici'

export type Tx = Prisma.TransactionClient

/** Le sole tabelle da cui un documento del pacchetto puo' essere riletto (CHECK `sorgente_tabella` della migration C1). */
export const TABELLE_SORGENTE = [
  'esportazioni_registro_rentri',
  'fir_xfir_rentri',
  'documenti_fattura',
  'notifiche_sdi',
] as const
export type TabellaSorgente = (typeof TABELLE_SORGENTE)[number]

export interface ContestoSorgente {
  tenantId: string
  /** Documenti prodotti da questo giorno in poi (D3), a mezzanotte UTC. */
  dataInizio: Date
  /** Dati dell'azienda titolare: servono per riconoscere il suo ruolo in un formulario. */
  titolare: { partitaIva: string; codiceFiscale: string | null }
}

/**
 * Candidato leggero: nessun byte. L'elenco di tutti i candidati e' economico; i byte si leggono solo per
 * quelli che si stanno per creare (`costruisci`), cosi' il numero di query non dipende dal numero di sorgenti.
 */
export interface RiferimentoSorgente {
  /** Chiave naturale del pacchetto (dominio C2). */
  chiave: string
  /** Id della riga principale della sorgente. */
  sorgenteId: string
  /**
   * Prefisso delle chiavi degli altri pacchetti dello stesso oggetto (per esempio le versioni precedenti dell'xFIR
   * dello stesso formulario): serve a citare il pacchetto precedente nell'evento `CREATO`.
   */
  prefissoCorrelati?: string
  /**
   * Solo FATTURA: il canale con cui la sorgente dichiara oggi la fattura (`SDI` con esito definitivo, `ESTERNO` se
   * emessa a mano). Serve a riconoscere un pacchetto conservato come ESTERNO che oggi sarebbe SDI.
   */
  canale?: 'SDI' | 'ESTERNO'
}

export interface DocumentoCandidato {
  nomeFile: string
  tipoMime: string
  contenuto: Buffer
  sorgenteTabella: TabellaSorgente
  sorgenteId: string
  /** Data del documento (`AAAA-MM-GG`). */
  dataDocumento: string
  /** Tipo documentale per i metadati (per esempio `REGISTRO_RENTRI`, `NOTIFICA_SDI`). */
  tipoDocumentale: string
  /** Metadati specifici del tipo (§4.5), prima del set comune. */
  metadatiTipo: Readonly<Record<string, string | number | undefined | null>>
}

export interface PacchettoCandidato {
  chiave: string
  periodoDa: Date
  periodoA: Date
  /** Scadenza di legge del versamento (D2 e §4.4), `null` se non ce n'e'. */
  scadenza: Date | null
  /** L'ordine dell'array e' l'ordine dei documenti nel pacchetto. */
  documenti: DocumentoCandidato[]
}

export type EsitoCostruzione =
  | { tipo: 'PRONTO'; pacchetto: PacchettoCandidato }
  | { tipo: 'SALTATO'; chiave: string; motivo: string }

export interface ElencoCandidati {
  /** Tutti i candidati del tipo che soddisfano le regole di selezione, in ordine stabile. */
  candidati: RiferimentoSorgente[]
  /** Quanti candidati la regola di selezione ha lasciato fuori, per motivo (da mostrare in `saltati`). */
  esclusi: Record<string, number>
}

export interface Sorgente {
  readonly tipo: TipoDocumentoConservazione
  elenca(tx: Tx, ctx: ContestoSorgente): Promise<ElencoCandidati>
  /** Legge i byte e i metadati dei candidati indicati: un numero fisso di query. */
  costruisci(
    tx: Tx,
    ctx: ContestoSorgente,
    riferimenti: readonly RiferimentoSorgente[]
  ): Promise<EsitoCostruzione[]>
}

/** Legge i byte di un insieme di righe della sorgente: id -> contenuto. Un id assente = riga sparita. */
export type LettoreContenuti = (
  tx: Tx,
  tenantId: string,
  ids: readonly string[]
) => Promise<Map<string, Buffer>>

export function giorno(d: Date): string {
  return d.toISOString().slice(0, 10)
}

/** Nome file sicuro e lungo al piu' 255 caratteri. */
export function nomeFileSicuro(nome: string): string {
  const pulito = nome.replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^_+|_+$/g, '')
  return (pulito === '' ? 'documento' : pulito).slice(0, 200)
}

/** Prime otto cifre dell'id: bastano a rendere unico il nome file dentro un pacchetto. */
export function breve(id: string): string {
  return id.replace(/-/g, '').slice(0, 8)
}
