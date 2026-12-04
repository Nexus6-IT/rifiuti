/**
 * Registro locale delle copie del FIR CARTACEO presso l'ente (FIR in viaggio, P11). Il trasportatore carica la
 * scansione; l'ente la rende disponibile a produttore, trasportatori e intermediari, che ne confermano o ne
 * respingono la presa in carico. Il documento non si conserva qui (solo nome, tipo, dimensione e impronta): si
 * scarica dall'ente quando serve. `firId` e' nullo se il formulario non e' in WasteFlow.
 */

/** `CARICATA`: l'abbiamo caricata noi (trasportatore). `RICEVUTA`: l'ente l'ha resa disponibile a noi. */
export type VersoCopiaCartacea = 'CARICATA' | 'RICEVUTA'

export type RuoloCopiaCartacea = 'PRODUTTORE' | 'TRASPORTATORE' | 'INTERMEDIARIO'

/**
 * `CARICATA`: caricata da noi. `DA_CONFERMARE`: ricevuta e non ancora decisa. `CONFERMATA`: presa visione data (da noi
 * o letta dall'ente). `RESPINTA`: respinta da noi (l'ente non la considera confermata).
 */
export type StatoCopiaCartacea = 'CARICATA' | 'DA_CONFERMARE' | 'CONFERMATA' | 'RESPINTA'

export type MimeCopiaCartacea = 'application/pdf' | 'image/jpeg' | 'image/png'

/** Nome del ruolo nel contratto (`RuoloConfermaCopiaCartacea`). */
export type RuoloContrattoCartacea = 'Produttore' | 'Trasportatore' | 'Intermediario'

export function ruoloCartaceaPerContratto(ruolo: RuoloCopiaCartacea): RuoloContrattoCartacea {
  switch (ruolo) {
    case 'PRODUTTORE':
      return 'Produttore'
    case 'TRASPORTATORE':
      return 'Trasportatore'
    default:
      return 'Intermediario'
  }
}

export interface CopiaCartaceaRentri {
  id: string
  tenantId: string
  firId: string | null
  numeroFir: string
  verso: VersoCopiaCartacea
  ruolo: RuoloCopiaCartacea
  stato: StatoCopiaCartacea
  /** Identificativo della copia presso l'ente. */
  identificativoEnte: string
  numIscrSito: string | null
  nomeFile: string | null
  mime: MimeCopiaCartacea | null
  dimensioneByte: number | null
  sha256: string | null
  dataEmissione: Date | null
  produttoreDenominazione: string | null
  caricataIl: Date | null
  confermataIl: Date | null
  rilevataIl: Date
  aggiornataIl: Date
}

/** Prefisso dell'identificativo provvisorio di un caricamento dall'esito incerto (l'ente potrebbe averlo acquisito). */
export const PREFISSO_ESITO_INCERTO = 'incerta:'

export function eEsitoIncerto(c: { identificativoEnte: string }): boolean {
  return c.identificativoEnte.startsWith(PREFISSO_ESITO_INCERTO)
}

export interface NuovaCopiaCartacea {
  /** Identificativo provvisorio da sostituire con quello vero dell'ente (stessa riga, nessun duplicato). */
  sostituisceIdentificativo?: string
  firId?: string | null
  numeroFir: string
  verso: VersoCopiaCartacea
  ruolo: RuoloCopiaCartacea
  stato: StatoCopiaCartacea
  identificativoEnte: string
  numIscrSito?: string | null
  nomeFile?: string | null
  mime?: MimeCopiaCartacea | null
  dimensioneByte?: number | null
  sha256?: string | null
  dataEmissione?: Date | null
  produttoreDenominazione?: string | null
  caricataIl?: Date | null
  confermataIl?: Date | null
}

export interface FiltriCopieCartacee {
  verso?: VersoCopiaCartacea
  stato?: StatoCopiaCartacea
  numeroFir?: string
}

/**
 * Stato e data di conferma dopo una scrittura: una decisione dell'utente (`CONFERMATA`/`RESPINTA`) non la cancella
 * una lettura dell'ente che mostra la copia ancora «da confermare» (l'ente non distingue una copia respinta da una mai
 * vista); una lettura che mostra la presa visione (`CONFERMATA`) invece prevale. La data di conferma c'e' se e solo se
 * lo stato e' `CONFERMATA` (CHECK `conferma_coerente`).
 */
export function risolviStatoCopiaCartacea(
  esistente: { stato: StatoCopiaCartacea; confermataIl: Date | null } | null | undefined,
  dati: { stato: StatoCopiaCartacea; confermataIl?: Date | null }
): { stato: StatoCopiaCartacea; confermataIl: Date | null } {
  const mantieni =
    !!esistente &&
    dati.stato === 'DA_CONFERMARE' &&
    (esistente.stato === 'CONFERMATA' || esistente.stato === 'RESPINTA')
  const stato = mantieni ? (esistente as { stato: StatoCopiaCartacea }).stato : dati.stato
  if (stato !== 'CONFERMATA') return { stato, confermataIl: null }
  return {
    stato,
    confermataIl: (mantieni ? null : dati.confermataIl) ?? esistente?.confermataIl ?? new Date(),
  }
}

export abstract class ICopieCartaceeRentriRepository {
  /**
   * Scrive la copia (una per identificativo dell'ente, verso e ruolo): la crea o ne aggiorna stato e dati. Vedi
   * {@link risolviStatoCopiaCartacea} per cio' che una lettura dell'ente non puo' sovrascrivere.
   */
  abstract registra(tenantId: string, dati: NuovaCopiaCartacea): Promise<CopiaCartaceaRentri>
  abstract trova(tenantId: string, id: string): Promise<CopiaCartaceaRentri | null>
  /** Le copie dell'azienda, dalla piu' recente. */
  abstract elenca(tenantId: string, filtri?: FiltriCopieCartacee): Promise<CopiaCartaceaRentri[]>
}
