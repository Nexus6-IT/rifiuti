import { RentriEmissionePossibile } from '../rentri/rentri-blocchi.service'

/** Avviso da mostrare all'apertura del form "Nuovo FIR" sulla scorta di numeri vidimati. */
export interface AvvisoScorta {
  /**
   * `error`: l'emissione sarebbe rifiutata (scorta vuota). `warn`: sta per finire, si emette ancora.
   * `info`: solo in continuità RENTRI, i numeri rimasti (la scorta è l'unica fonte di numeri).
   */
  gravita: 'error' | 'warn' | 'info'
  testo: string
}

/**
 * `GET /rentri/emissione-possibile` con il blocco che il backend aggiunge SOLO in continuità RENTRI:
 * `vidimazioneNonRifornibile` = l'ente non vidima, quindi i numeri rimasti non si possono rifornire.
 */
export interface EsitoEmissioneConContinuita extends RentriEmissionePossibile {
  continuita?: { vidimazioneNonRifornibile: boolean }
}

const NON_RIFORNIBILE =
  "L'ente non vidima: scorta non rifornibile finché l'ente non torna, i numeri rimasti sono tutti quelli disponibili."

function numeriRimasti(n: number): string {
  return n === 1 ? 'Resta 1 numero vidimato' : `Restano ${n} numeri vidimati`
}

/**
 * Trasforma l'esito di `GET /rentri/emissione-possibile` in un avviso, o in nessun avviso.
 *
 * Il banner promette un blocco solo quando l'emissione lo applica davvero: se il backend dice che
 * l'emissione non consuma scorta (`scortaRichiesta` false: MANUALE, senza certificato, modulo
 * spento) non si avvisa, come non si avvisa per una scorta abbondante. «In esaurimento» esiste solo
 * con una soglia configurata dall'utente (nessuna soglia inventata, come nel job di rifornimento).
 */
export function avvisoScortaDa(esito: EsitoEmissioneConContinuita | null): AvvisoScorta | null {
  if (!esito || !esito.scortaRichiesta) return null
  const continuita = esito.continuita

  if (!esito.possibile) {
    const motivo =
      esito.motivo ??
      'Nessun numero FIR vidimato disponibile: vidima un lotto dalla sezione Blocchi RENTRI prima di emettere.'
    return {
      gravita: 'error',
      testo: continuita?.vidimazioneNonRifornibile
        ? `${motivo} Scorta non rifornibile finché l'ente non torna.`
        : motivo,
    }
  }

  // In continuità i numeri della scorta sono l'unica fonte: si dicono sempre, anche se abbondanti.
  if (continuita) {
    if (continuita.vidimazioneNonRifornibile) {
      return {
        gravita: 'warn',
        testo: `${numeriRimasti(esito.numeriDisponibili)}. ${NON_RIFORNIBILE}`,
      }
    }
    if (!esito.inEsaurimento) {
      return {
        gravita: 'info',
        testo: `Continuità RENTRI attiva. ${numeriRimasti(esito.numeriDisponibili)}.`,
      }
    }
  }

  if (esito.inEsaurimento) {
    const rimasti = numeriRimasti(esito.numeriDisponibili)
    return {
      gravita: 'warn',
      testo: `${rimasti} su una soglia di ${esito.soglia}: la scorta sta per finire. Vidima un nuovo lotto dalla sezione Blocchi RENTRI, o attendi il rifornimento automatico.`,
    }
  }

  return null
}
