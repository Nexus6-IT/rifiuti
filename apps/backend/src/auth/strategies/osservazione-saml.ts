/**
 * Osservazione del login SAML: dice che cosa verrebbe rifiutato se i controlli oggi spenti fossero accesi.
 * Solo lettura: chi chiama registra il risultato e non cambia mai l'esito del login.
 */

/** Tolleranza fra l'orologio di Keycloak e il nostro. */
export const TOLLERANZA_OROLOGIO_MS = 5 * 60 * 1000

export type MotivoRifiuto =
  | 'scaduta'
  | 'non-ancora-valida'
  | 'scadenza-assente'
  | 'data-non-leggibile'
  | 'destinatario-assente'
  | 'destinatario-diverso'
  | 'destinatario-non-primo'

export interface RifiutoPrevisto {
  motivo: MotivoRifiuto
  /** Secondi oltre la data dell'asserzione, tolleranza compresa; null se il motivo non riguarda i tempi. */
  scartoSecondi: number | null
}

interface Intervallo {
  $?: { NotBefore?: string; NotOnOrAfter?: string }
}

/** Parte dell'asserzione che serve qui, nella forma prodotta da passport-saml (xml2js). */
interface AsserzioneSaml {
  Conditions?: Array<
    Intervallo & { AudienceRestriction?: Array<{ Audience?: Array<{ _?: string }> }> }
  >
  Subject?: Array<{
    SubjectConfirmation?: Array<{ SubjectConfirmationData?: Intervallo[] }>
  }>
}

/**
 * Stesse regole di passport-saml 3.2.4 con `acceptedClockSkewMs` e `audience` impostati, piu' `scadenza-assente`,
 * che la libreria da sola accetterebbe.
 * @throws se il documento non contiene un'asserzione: la verifica non e' riuscita, non e' un rifiuto previsto.
 */
export function rifiutiPrevisti(
  documento: unknown,
  destinatarioAtteso: string,
  adessoMs: number
): RifiutoPrevisto[] {
  const asserzione = (documento as { Assertion?: AsserzioneSaml } | null | undefined)?.Assertion
  if (!asserzione) throw new Error('Asserzione non disponibile')

  const condizioni = asserzione.Conditions?.[0]
  const conferma = asserzione.Subject?.[0]?.SubjectConfirmation?.[0]?.SubjectConfirmationData?.[0]
  return [
    ...rifiutiPerTempi([condizioni, conferma], adessoMs),
    ...rifiutiPerDestinatario(condizioni?.AudienceRestriction, destinatarioAtteso),
  ]
}

function rifiutiPerTempi(
  intervalli: Array<Intervallo | undefined>,
  adessoMs: number
): RifiutoPrevisto[] {
  // Condizioni e conferma del soggetto portano di solito la stessa data: una riga per motivo, con lo scarto maggiore.
  const scarti = new Map<MotivoRifiuto, number | null>()
  const segna = (motivo: MotivoRifiuto, scartoMs: number) => {
    const secondi = Math.round(scartoMs / 1000)
    scarti.set(motivo, Math.max(secondi, scarti.get(motivo) ?? 0))
  }
  let conScadenza = false

  for (const intervallo of intervalli) {
    const { NotBefore: inizio, NotOnOrAfter: fine } = intervallo?.$ ?? {}
    if (inizio) {
      const inizioMs = Date.parse(inizio)
      if (Number.isNaN(inizioMs)) scarti.set('data-non-leggibile', null)
      else if (adessoMs + TOLLERANZA_OROLOGIO_MS < inizioMs) {
        segna('non-ancora-valida', inizioMs - adessoMs)
      }
    }
    if (fine) {
      conScadenza = true
      const fineMs = Date.parse(fine)
      if (Number.isNaN(fineMs)) scarti.set('data-non-leggibile', null)
      else if (adessoMs - TOLLERANZA_OROLOGIO_MS >= fineMs) segna('scaduta', adessoMs - fineMs)
    }
  }
  if (!conScadenza) scarti.set('scadenza-assente', null)

  return [...scarti].map(([motivo, scartoSecondi]) => ({ motivo, scartoSecondi }))
}

function rifiutiPerDestinatario(
  restrizioni: Array<{ Audience?: Array<{ _?: string }> }> | undefined,
  atteso: string
): RifiutoPrevisto[] {
  const rifiuto = (motivo: MotivoRifiuto): RifiutoPrevisto[] => [{ motivo, scartoSecondi: null }]
  if (!restrizioni?.length) return rifiuto('destinatario-assente')

  for (const { Audience: destinatari } of restrizioni) {
    const primo = destinatari?.[0]?._
    if (!primo) return rifiuto('destinatario-assente')
    if (primo !== atteso) {
      // passport-saml confronta solo il primo: con piu' destinatari il controllo bloccherebbe un login legittimo.
      return rifiuto(
        destinatari?.some(d => d._ === atteso) ? 'destinatario-non-primo' : 'destinatario-diverso'
      )
    }
  }
  return []
}

export type EsitoIdentita = 'mancante' | 'diverso' | 'uguale'

/** Confronta l'id Keycloak portato dall'asserzione con quello salvato sull'utente trovato per codice fiscale. */
export function confrontaIdentita(ricevuto: unknown, salvato: string): EsitoIdentita {
  if (ricevuto === undefined || ricevuto === null || ricevuto === '') return 'mancante'
  return ricevuto === salvato ? 'uguale' : 'diverso'
}
