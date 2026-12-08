/**
 * Archivio locale degli xFIR (FIR in viaggio, P9). L'xFIR e' il contenitore ASiC-E che l'ente restituisce per un
 * formulario e cambia a ogni firma: un FIR ne ha piu' versioni. Si archivia lo ZIP cosi' com'e', senza leggerne il
 * contenuto (nessuna esecuzione di contenuti di terzi). La conservazione a norma e' un altro modulo.
 */

export type OrigineXfir = 'AUTOMATICO' | 'MANUALE'

/** Messaggio di validazione dell'ente, nella forma del contratto (`EsitoMessaggioModel`). */
export interface MessaggioValidazioneXfirArchiviato {
  campo?: string
  tipo?: string
  codice_messaggio?: string
}

/** Esito della validazione dell'ente (`POST /xfir/valida`), salvato sulla versione validata. */
export interface EsitoValidazioneXfirArchiviato {
  /** `true` se l'ente ha trovato errori: l'xFIR non e' valido. */
  errore: boolean
  validazione: MessaggioValidazioneXfirArchiviato[]
  transazioneId: string
}

/** Una versione archiviata, senza il contenuto (per gli elenchi). */
export interface XfirArchiviatoSintesi {
  id: string
  tenantId: string
  firId: string
  numeroFir: string
  sha256: string
  dimensione: number
  nomeFile: string | null
  /** Stato del formulario presso l'ente all'ultimo download di questa versione. */
  statoFormulario: string | null
  scaricatoIl: Date
  origine: OrigineXfir
  /** 0 = prima copia di quell'hash; n = n-esimo riscarico dall'ente dopo un'alterazione della riga precedente. */
  riscarico: number
  esitoValidazione: EsitoValidazioneXfirArchiviato | null
  validatoIl: Date | null
}

export interface XfirArchiviato extends XfirArchiviatoSintesi {
  /** Lo ZIP ASiC-E tale e quale. */
  contenuto: Buffer
}

export interface NuovoXfir {
  numeroFir: string
  contenuto: Buffer
  sha256: string
  nomeFile: string | null
  statoFormulario: string | null
  origine: OrigineXfir
  /**
   * Riscarico dopo una sorgente alterata: se esiste gia' una riga con lo stesso hash i cui byte NON corrispondono piu'
   * al suo hash, si archivia una riga NUOVA (`riscarico` = massimo + 1) e la vecchia non si tocca (le sorgenti sono
   * immutabili); se i byte sono integri non si crea nulla e l'esito dice `integro`. Senza una riga con quell'hash
   * si salva come sempre.
   */
  riscaricoDopoAlterazione?: boolean
}

export interface EsitoSalvataggioXfir {
  /** `false` se la stessa versione (stesso hash) era gia' in archivio: nessuna riga nuova. */
  creato: boolean
  xfir: XfirArchiviatoSintesi
  /** Solo con `riscaricoDopoAlterazione`: la riga con quell'hash e' integra, non c'era nulla da rimpiazzare. */
  integro?: boolean
}

export abstract class IXfirRentriRepository {
  /**
   * Salva una versione. **Idempotente sull'hash**: lo stesso contenuto per lo stesso FIR non crea una seconda riga,
   * ma ne rinfresca `scaricatoIl` e `statoFormulario` (e' l'ultima versione scaricata; con piu' righe dello stesso
   * hash, quella col `riscarico` piu' alto). Serializzata per FIR. Vedi `riscaricoDopoAlterazione`.
   */
  abstract salva(tenantId: string, firId: string, dati: NuovoXfir): Promise<EsitoSalvataggioXfir>
  /** L'ultima versione scaricata (con il contenuto), o `null`. */
  abstract ultimo(tenantId: string, firId: string): Promise<XfirArchiviato | null>
  /** Una versione per id (con il contenuto), o `null` se non c'e' o e' di un altro FIR/tenant. */
  abstract leggi(tenantId: string, firId: string, xfirId: string): Promise<XfirArchiviato | null>
  /**
   * `true` se il FIR ha almeno una versione scaricata con uno degli stati indicati (una `count` locale, senza
   * leggere i contenuti). Una versione intermedia scaricata a mano non conta come xFIR finale.
   */
  abstract haVersioneConStato(
    tenantId: string,
    firId: string,
    stati: readonly string[]
  ): Promise<boolean>
  /** Le versioni del FIR, dalla piu' recente, senza contenuto. */
  abstract elenca(tenantId: string, firId: string): Promise<XfirArchiviatoSintesi[]>
  /** Scrive l'esito della validazione dell'ente sulla versione. `false` se la versione non c'e'. */
  abstract registraEsito(
    tenantId: string,
    firId: string,
    xfirId: string,
    esito: EsitoValidazioneXfirArchiviato
  ): Promise<boolean>
}
