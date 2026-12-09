import { giornoItaliano } from '../../../../core/time/anno-italiano'
import type { RiallineamentoTipo } from '../../../../domain/rentri/continuita/codici'
import { leggiSoglie } from '../../../../domain/rentri/continuita/soglie'
import { giorniAvvisoTrasmissionePericolosi } from '../../fir-pericolosi-da-trasmettere'
import { scadenzaTrasmissione } from '../../registro/scadenza-trasmissione-rentri'

/**
 * Scadenze delle voci di riallineamento (piano §5.2).
 *
 * ATTENZIONE, TERMINI INDICATIVI (§7 L4): non e' confermato se i termini dopo un disservizio dell'ente decorrano dal
 * disservizio o dal ritorno, ne' se esistano proroghe. Qui i giorni si contano dalla CHIUSURA del periodo (il ritorno
 * dell'ente: prima l'obbligo non si puo' adempiere) e sono configurabili. Ogni risposta API che li espone porta
 * `scadenzaIndicativa: true`; nessun testo parla di sanzioni.
 * Limiti noti: per un pericoloso il termine parte dalla chiusura anche se l'accettazione arriva dopo (§5.2 dice «dall'accettazione»:
 * K8b puo' ricalcolarlo); il registro usa il termine E0 ordinario, senza alcuna proroga per il disservizio (puo' risultare gia'
 * scaduto alla chiusura). Il termine dei pericolosi viene da `RENTRI_TRASMISSIONE_PERICOLOSI_GIORNI`, non da `soglie.ts`.
 */
export interface ContestoScadenza {
  /** Chiusura del periodo di continuita'. */
  chiusoIl: Date
  /** Per `TRASMISSIONE_REGISTRO`: la data di annotazione piu' vecchia ancora da trasmettere. */
  annotazionePiuVecchia?: Date | null
}

type Ambiente = Readonly<Record<string, string | undefined>>

/** `giorno` ('AAAA-MM-GG') + `n` giorni, come mezzanotte UTC (la colonna `scadenza` e' una `date`). */
function giornoPiu(giorno: string, n: number): Date {
  const [a, m, g] = giorno.split('-').map(Number)
  return new Date(Date.UTC(a, m - 1, g + n))
}

/**
 * La scadenza (indicativa) della voce, o `null` se non ne esiste una calcolabile: le voci a gesto senza termine
 * (`NUMERO_DA_ANNULLARE`, `OPERAZIONE_SOSPESA`, `FIR_DIGITALE_DA_VERIFICARE`) non ne hanno una inventata.
 */
export function calcolaScadenzaVoce(
  tipo: RiallineamentoTipo,
  contesto: ContestoScadenza,
  env: Ambiente = process.env
): Date | null {
  const chiusura = giornoItaliano(contesto.chiusoIl)
  switch (tipo) {
    case 'TRASMISSIONE_PERICOLOSO':
      return giornoPiu(chiusura, giorniAvvisoTrasmissionePericolosi({ ...env }))
    case 'COPIA_CARTACEA':
      return giornoPiu(chiusura, leggiSoglie(env).copiaGiorni)
    case 'TRASMISSIONE_REGISTRO': {
      if (!contesto.annotazionePiuVecchia) return null
      // Termine E0 gia' calcolato (fine del mese successivo): stessa funzione dell'avviso del registro.
      const termine = scadenzaTrasmissione([contesto.annotazionePiuVecchia], contesto.chiusoIl)
      return termine ? giornoPiu(termine.entro, 0) : null
    }
    case 'NUMERO_DA_ANNULLARE':
    case 'OPERAZIONE_SOSPESA':
    case 'FIR_DIGITALE_DA_VERIFICARE':
      return null
  }
}
