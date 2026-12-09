import { FIR } from '../../shared/models/fir.model'
import { ModelloStampaElenco } from '../impostazioni/modelli-stampa/modello-stampa.model'

/** Quante copie ha il formulario cartaceo (le quattro del modello previsto dalla norma). */
export const COPIE_FIR_CARTACEO = 4

/** Badge «Cartaceo, continuità del GG/MM»: testo breve per la riga, descrizione per il tooltip. */
export interface BadgeContinuita {
  testo: string
  descrizione: string
}

const FORMATO_GIORNO_MESE = new Intl.DateTimeFormat('it-IT', {
  day: '2-digit',
  month: '2-digit',
  timeZone: 'Europe/Rome',
})
const FORMATO_DATA = new Intl.DateTimeFormat('it-IT', {
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
  timeZone: 'Europe/Rome',
})

/** `GG/MM` e `GG/MM/AAAA` in ora italiana, o null se la data non si legge. */
function dateDi(iso: string | null | undefined): { breve: string; intera: string } | null {
  if (!iso) return null
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return null
  return { breve: FORMATO_GIORNO_MESE.format(d), intera: FORMATO_DATA.format(d) }
}

/** Il badge c'e' solo se il FIR e' nato in un periodo di continuità. */
export function badgeContinuita(fir: Pick<FIR, 'continuita'>): BadgeContinuita | null {
  if (!fir.continuita) return null
  const data = dateDi(fir.continuita.dal)
  return data
    ? {
        testo: `Cartaceo, continuità del ${data.breve}`,
        descrizione: `Formulario cartaceo emesso durante l'indisponibilità del RENTRI del ${data.intera}.`,
      }
    : {
        testo: 'Cartaceo, continuità',
        descrizione: "Formulario cartaceo emesso durante l'indisponibilità del RENTRI.",
      }
}

/** «Cartaceo vidimato n. X» se il FIR ha consumato un numero della scorta (anche fuori continuità). */
export function etichettaNumeroVidimato(fir: Pick<FIR, 'numeroVidimatoConsumato'>): string | null {
  const numero = fir.numeroVidimatoConsumato?.trim()
  return numero ? `Cartaceo vidimato n. ${numero}` : null
}

/**
 * Perché un'azione digitale verso l'ente è sospesa, o null se è libera. Il pulsante resta visibile e
 * disabilitato con questo motivo (tooltip e nota visibile accanto alle azioni).
 * - FIR nato in continuità: resta cartaceo anche a continuità chiusa (decisione Q2: gli adempimenti dovuti si
 *   fanno dall'elenco di riallineamento, senza creare il formulario digitale).
 * - Continuità attiva: l'ente non è raggiungibile (il backend risponde 409 `RENTRI_IN_CONTINUITA`).
 */
export function motivoAzioneDigitale(
  fir: Pick<FIR, 'continuita'> | null,
  inContinuita: boolean
): string | null {
  const badge = fir ? badgeContinuita(fir) : null
  if (badge) {
    return (
      `${badge.descrizione} Resta un formulario cartaceo: non si trasmette come digitale. ` +
      "Gli adempimenti dovuti si fanno dall'elenco di riallineamento."
    )
  }
  if (inContinuita) {
    return (
      "La continuità RENTRI è attiva: l'ente non è raggiungibile e le operazioni digitali sono sospese. " +
      "Emetti il formulario cartaceo; l'amministratore chiude la continuità quando l'ente torna."
    )
  }
  return null
}

/** Il modello da proporre per la stampa del cartaceo: a 4 copie, di preferenza quello predefinito. */
export interface ModelloStampaCartacea {
  modello: ModelloStampaElenco | null
  /** Presente se non c'è un modello a 4 copie: si stampa col predefinito e si dice come rimediare. */
  avviso: string | null
}

export function modelloPerStampaCartacea(
  modelli: readonly ModelloStampaElenco[]
): ModelloStampaCartacea {
  const adatti = modelli.filter(
    m => m.ambito !== 'DISTINTA_RITIRI' && m.copie === COPIE_FIR_CARTACEO
  )
  const modello = adatti.find(m => m.predefinito) ?? adatti[0] ?? null
  return {
    modello,
    avviso: modello
      ? null
      : `Nessun modello di stampa a ${COPIE_FIR_CARTACEO} copie: il PDF esce col modello predefinito. ` +
        `Crea un modello di stampa a ${COPIE_FIR_CARTACEO} copie da Impostazioni per avere tutte le copie del formulario.`,
  }
}
