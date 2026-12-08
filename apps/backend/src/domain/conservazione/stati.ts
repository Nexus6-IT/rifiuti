import type { StatoPacchetto } from './codici'

/**
 * Coppie (da, a) ammesse nel ciclo di vita del pacchetto (piano conservazione §4.4).
 * Stessa tabella del trigger Postgres: il test Postgres ne copia l'elenco.
 */
export const TRANSIZIONI_AMMESSE: readonly (readonly [StatoPacchetto, StatoPacchetto])[] = [
  ['DA_VERSARE', 'IN_VERSAMENTO'],
  ['IN_VERSAMENTO', 'VERSATO'],
  ['IN_VERSAMENTO', 'DA_VERSARE'],
  ['IN_VERSAMENTO', 'ERRORE_VERSAMENTO'],
  ['IN_VERSAMENTO', 'RIFIUTATO'],
  ['IN_VERSAMENTO', 'INCERTO'],
  ['INCERTO', 'VERSATO'],
  ['INCERTO', 'DA_VERSARE'],
  ['VERSATO', 'CONSERVATO'],
  ['VERSATO', 'RIFIUTATO'],
  ['DA_VERSARE', 'ANNULLATO'],
  // B1 (C8): con la sorgente alterata (verificata dal service) l'ADMIN annulla, la chiave si libera e la preparazione ricostruisce.
  ['ERRORE_VERSAMENTO', 'ANNULLATO'],
  ['RIFIUTATO', 'ANNULLATO'],
]

export function transizioneAmmessa(da: StatoPacchetto, a: StatoPacchetto): boolean {
  return TRANSIZIONI_AMMESSE.some(([d, n]) => d === da && n === a)
}
