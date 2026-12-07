import type {
  AmbienteConservazione,
  CodiceConservatore,
  TipoDocumentoConservazione,
} from '../../domain/conservazione/codici'

/** Credenziali in chiaro, decifrate solo al momento dell'uso, mai loggate. */
export interface CredenzialiConservatore {
  [chiave: string]: string | undefined
}

export interface ContestoConservatore {
  ambiente: AmbienteConservazione
  credenziali: CredenzialiConservatore
  /** Archivio del titolare presso il conservatore (per esempio uno per P.IVA). */
  idArchivio: string
}

export interface TitolareDaVerificare {
  partitaIva: string
  codiceFiscale: string
}
export type EsitoVerificaConservatore =
  | { ok: true; dettaglio: string }
  | { ok: false; dettaglio: string }

export interface DocumentoDaVersare {
  nomeFile: string
  tipoMime: string
  contenuto: Buffer
  sha256: string
  metadati: Record<string, string>
}

export interface PacchettoDaVersare {
  /** Id del pacchetto: rende il versamento idempotente. */
  chiaveIdempotenza: string
  tipoDocumento: TipoDocumentoConservazione
  /** Classe documentale presso il conservatore (mappata per tipo nella configurazione). */
  classeDocumentale: string
  indice: Buffer
  indiceSha256: string
  documenti: DocumentoDaVersare[]
}

export type EsitoVersamento =
  | { tipo: 'ACCETTATO'; idVersamento: string }
  /** Errore permanente: metadati non validi, classe inesistente, archivio non abilitato. */
  | { tipo: 'RIFIUTATO'; codice: string; messaggio: string }
  /** 5xx, 429, rete, quota: si ritenta. */
  | { tipo: 'TRANSITORIO'; codice: string; ritentaDopoMs?: number }
  /** Timeout dopo l'invio dei byte: non si sa se il conservatore l'ha ricevuto. */
  | { tipo: 'INCERTO' }

export interface RapportoVersamento {
  /** Byte del rapporto come li da il conservatore (XML o PDF firmato). */
  file: Buffer
  tipoMime: string
  firmato: boolean
  /** Impronte dei documenti presi in carico, lette dal rapporto (nomeFile -> sha256). */
  impronte: Record<string, string>
  presoInCaricoIl: Date
}

export type StatoVersamentoRemoto =
  | { tipo: 'IN_ELABORAZIONE' }
  | { tipo: 'PRESO_IN_CARICO'; rapporto: RapportoVersamento }
  | { tipo: 'RIFIUTATO'; codice: string; messaggio: string }

export interface Conservatore {
  readonly codice: CodiceConservatore
  /** Prova credenziali e archivio; nessun versamento. */
  verifica(
    ctx: ContestoConservatore,
    titolare: TitolareDaVerificare
  ): Promise<EsitoVerificaConservatore>
  /** Versamento idempotente: la stessa chiave non genera un secondo versamento. */
  versa(ctx: ContestoConservatore, p: PacchettoDaVersare): Promise<EsitoVersamento>
  /** Riconciliazione dopo un INCERTO: cerca per chiave o per impronta dell'indice. */
  cerca(
    ctx: ContestoConservatore,
    q: { chiaveIdempotenza: string; indiceSha256: string }
  ): Promise<{ idVersamento: string } | null>
  /** Polling dello stato del versamento e del rapporto. */
  stato(ctx: ContestoConservatore, idVersamento: string): Promise<StatoVersamentoRemoto>
}

export const CONSERVATORI = Symbol('CONSERVATORI')
