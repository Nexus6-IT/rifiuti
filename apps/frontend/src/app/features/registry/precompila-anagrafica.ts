/**
 * «Censisci» dal dettaglio del FIR (H7, pila 9): i dati della parte viaggiano nello STATO del router
 * (`history.state`), non in query param, cosi' partita IVA e codice fiscale non finiscono nell'URL,
 * nella cronologia del browser ne' nei log del proxy. Chi legge lo stato ne diffida: e' modificabile
 * da console, quindi forma e lunghezze si controllano e il ritorno si limita a un percorso `/fir/<id>`.
 */
import { percorsoInterno } from '../../core/percorso-interno'

export interface PrecompilaAnagrafica {
  ragioneSociale: string
  partitaIva: string
  codiceFiscale: string
  /**
   * Indirizzo del FIR cosi' com'e' (testo libero): si mostra come riferimento sopra i campi della sede,
   * MAI per compilarli (spezzarlo in via, civico, CAP, comune e provincia darebbe dati sbagliati).
   * Assente (nello stato) o stringa vuota se il FIR non ha l'indirizzo.
   */
  indirizzo?: string
  /** Percorso interno `/fir/<id>` a cui tornare dopo il salvataggio; null se assente o non valido. */
  ritorno: string | null
}

const MAX_RAGIONE_SOCIALE = 200
const MAX_IDENTIFICATIVO = 20
const MAX_INDIRIZZO = 300
const PERCORSO_FIR = /^\/fir\/[A-Za-z0-9_-]{1,64}$/

interface ParteSnapshot {
  ragioneSociale?: unknown
  partitaIva?: unknown
  codiceFiscale?: unknown
  indirizzo?: unknown
}

/** L'indirizzo e' solo di riferimento: se non e' una stringa o e' troppo lungo si scarta, senza perdere il resto. */
const indirizzoValido = (v: unknown): string =>
  typeof v === 'string' && v.length <= MAX_INDIRIZZO ? v : ''

const testo = (v: unknown): string => (typeof v === 'string' ? v : '')

/** Stato del router per navigare dal FIR alla lista anagrafica con il dialog da precompilare. */
export function statoPrecompila(
  parte: ParteSnapshot | null | undefined,
  firId: string
): { precompila: PrecompilaAnagrafica & { ritorno: string } } {
  return {
    precompila: {
      ragioneSociale: testo(parte?.ragioneSociale),
      partitaIva: testo(parte?.partitaIva),
      codiceFiscale: testo(parte?.codiceFiscale),
      ...(indirizzoValido(parte?.indirizzo)
        ? { indirizzo: indirizzoValido(parte?.indirizzo) }
        : {}),
      ritorno: `/fir/${firId}`,
    },
  }
}

/** Legge `history.state`: la precompilazione se ben formata, altrimenti null (si ignora). */
export function leggiPrecompila(stato: unknown): PrecompilaAnagrafica | null {
  if (!stato || typeof stato !== 'object' || Array.isArray(stato)) return null
  const p = (stato as Record<string, unknown>)['precompila']
  if (!p || typeof p !== 'object' || Array.isArray(p)) return null
  const { ragioneSociale, partitaIva, codiceFiscale, indirizzo, ritorno } = p as Record<
    string,
    unknown
  >
  if (
    typeof ragioneSociale !== 'string' ||
    typeof partitaIva !== 'string' ||
    typeof codiceFiscale !== 'string'
  ) {
    return null
  }
  if (
    ragioneSociale.length > MAX_RAGIONE_SOCIALE ||
    partitaIva.length > MAX_IDENTIFICATIVO ||
    codiceFiscale.length > MAX_IDENTIFICATIVO
  ) {
    return null
  }
  let percorso: string | null = null
  if (ritorno !== undefined) {
    percorso = typeof ritorno === 'string' ? percorsoInterno(ritorno) : null
    if (percorso === null || !PERCORSO_FIR.test(percorso)) return null
  }
  return {
    ragioneSociale,
    partitaIva,
    codiceFiscale,
    indirizzo: indirizzoValido(indirizzo),
    ritorno: percorso,
  }
}
