/**
 * Soglie del rilevamento e del riallineamento (§3.3, §5.3, §5.4 del piano).
 *
 * I valori di default sono «indicativo, da verificare (§7)»: non derivano da
 * una norma ma da una stima prudente, e vanno confermati prima di accendere
 * qualcosa verso il RENTRI reale (L1, L4). Tutte le soglie si leggono
 * dall'ambiente a ogni valutazione; un valore non numerico, vuoto, non
 * finito, decimale, esadecimale o fuori intervallo ripiega sul default (con un
 * avviso), mai NaN.
 *
 * IMPORTANTE: il dominio non puo' loggare. Chi chiama DEVE passare la callback
 * `avviso`, altrimenti il ripiego sul default e' silenzioso (K4/K5 passeranno
 * il Logger).
 */
export interface Soglie {
  /** Finestra scorrevole del segnale passivo, secondi (default 300). */
  finestraS: number
  /** Senza INDISPONIBILE per questo tempo, IN_RIPRESA -> OPERATIVO, secondi (600). */
  rientroS: number
  /** Oltre questa durata un esito OK vale «lento», ms (indicativo: 5000). */
  latenzaLentaMs: number
  /** Esiti minimi nella finestra per decidere (6). */
  minEsiti: number
  /** Quota di INDISPONIBILE che porta a NON_DISPONIBILE, 0-1 (0,5). */
  quotaIndisponibile: number
  /** Quota di lenti+congestione che porta a LENTO, 0-1 (0,3). */
  quotaLento: number
  /** Sotto questa quota si esce da LENTO, 0-1 (0,1). */
  quotaRientroLento: number
  /** Aziende distinte con INDISPONIBILE per accendere il passivo (2). */
  aziendeMin: number
  /** Sonde consecutive fallite per NON_DISPONIBILE (2). */
  sondeFallite: number
  /** Sonde OK consecutive per IN_RIPRESA (2). */
  sondeOk: number
  /** Esiti OK reali consecutivi per IN_RIPRESA (3). */
  esitiOkRipresa: number
  /**
   * Senza sonda attiva, NON_DISPONIBILE senza nuovi fallimenti per questo tempo scade a SCONOSCIUTO,
   * secondi (indicativo: 900). Con i job in pausa non arriva traffico che possa farlo uscire da solo.
   */
  scadenzaPassivoS: number
  /** Giorni per caricare la copia cartacea, indicativo (30) — L4. */
  copiaGiorni: number
  /** Aziende per giro del riallineamento (5). */
  aziendePerGiro: number
  /** Minuti di ripartenza graduale dei job (15). */
  ripartenzaMinuti: number
}

export const SOGLIE_DEFAULT: Readonly<Soglie> = Object.freeze({
  finestraS: 300,
  rientroS: 600,
  latenzaLentaMs: 5000,
  minEsiti: 6,
  quotaIndisponibile: 0.5,
  quotaLento: 0.3,
  quotaRientroLento: 0.1,
  aziendeMin: 2,
  sondeFallite: 2,
  sondeOk: 2,
  esitiOkRipresa: 3,
  scadenzaPassivoS: 900,
  copiaGiorni: 30,
  aziendePerGiro: 5,
  ripartenzaMinuti: 15,
})

type Ambiente = Readonly<Record<string, string | undefined>>
type Avviso = (messaggio: string) => void

function numero(
  env: Ambiente,
  nome: string,
  predefinito: number,
  avviso: Avviso | undefined,
  { massimo = Number.MAX_SAFE_INTEGER }: { massimo?: number } = {}
): number {
  const grezzo = env[nome]
  if (grezzo === undefined || grezzo.trim() === '') return predefinito
  const testo = grezzo.trim()
  // Solo interi decimali: niente "2.5", "0x10", "1e3".
  const n = /^[0-9]+$/.test(testo) ? Number(testo) : Number.NaN
  if (!Number.isSafeInteger(n) || n <= 0 || n > massimo) {
    avviso?.(`${nome}="${grezzo}" non valido: uso il default ${predefinito}`)
    return predefinito
  }
  return n
}

function percentuale(
  env: Ambiente,
  nome: string,
  predefinito: number,
  avviso: Avviso | undefined
): number {
  const pct = numero(env, nome, predefinito * 100, avviso, { massimo: 100 })
  return pct === predefinito * 100 ? predefinito : pct / 100
}

export function leggiSoglie(env: Ambiente = process.env, avviso?: Avviso): Soglie {
  const d = SOGLIE_DEFAULT
  return {
    finestraS: numero(env, 'RENTRI_CONTINUITA_FINESTRA_S', d.finestraS, avviso),
    rientroS: numero(env, 'RENTRI_CONTINUITA_RIENTRO_S', d.rientroS, avviso),
    latenzaLentaMs: numero(env, 'RENTRI_CONTINUITA_LATENZA_LENTA_MS', d.latenzaLentaMs, avviso),
    minEsiti: numero(env, 'RENTRI_CONTINUITA_MIN_ESITI', d.minEsiti, avviso),
    quotaIndisponibile: percentuale(
      env,
      'RENTRI_CONTINUITA_QUOTA_INDISPONIBILE_PCT',
      d.quotaIndisponibile,
      avviso
    ),
    quotaLento: percentuale(env, 'RENTRI_CONTINUITA_QUOTA_LENTO_PCT', d.quotaLento, avviso),
    quotaRientroLento: percentuale(
      env,
      'RENTRI_CONTINUITA_QUOTA_RIENTRO_LENTO_PCT',
      d.quotaRientroLento,
      avviso
    ),
    aziendeMin: numero(env, 'RENTRI_CONTINUITA_AZIENDE_MIN', d.aziendeMin, avviso),
    sondeFallite: numero(env, 'RENTRI_CONTINUITA_SONDE_FALLITE', d.sondeFallite, avviso),
    sondeOk: numero(env, 'RENTRI_CONTINUITA_SONDE_OK', d.sondeOk, avviso),
    esitiOkRipresa: numero(env, 'RENTRI_CONTINUITA_ESITI_OK_RIPRESA', d.esitiOkRipresa, avviso),
    scadenzaPassivoS: numero(
      env,
      'RENTRI_CONTINUITA_SCADENZA_PASSIVO_S',
      d.scadenzaPassivoS,
      avviso
    ),
    copiaGiorni: numero(env, 'RENTRI_CONTINUITA_COPIA_GIORNI', d.copiaGiorni, avviso),
    aziendePerGiro: numero(env, 'RENTRI_RIALLINEAMENTO_AZIENDE_PER_GIRO', d.aziendePerGiro, avviso),
    ripartenzaMinuti: numero(env, 'RENTRI_RIPARTENZA_MINUTI', d.ripartenzaMinuti, avviso),
  }
}
