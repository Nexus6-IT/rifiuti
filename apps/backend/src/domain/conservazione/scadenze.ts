import type { TipoDocumentoConservazione } from './codici'

/**
 * DA VERIFICARE CON IL LEGALE: i termini sono parametri, non verita' di legge
 * (piano conservazione §4.4 e §6).
 */
export const TERMINI_DA_VERIFICARE_CON_LEGALE = true

export const TERMINI_CONSERVAZIONE_ANNI: Readonly<Record<TipoDocumentoConservazione, number>> = {
  REGISTRO: 3,
  FIR: 3,
  FATTURA: 10,
}

export const TERMINI_VERSAMENTO = {
  /** 12 mesi dalla prima registrazione dell'anno di riferimento. */
  REGISTRO: { mesi: 12, menoUnGiorno: true },
  /** 3 mesi dal termine della dichiarazione dei redditi dell'anno. */
  FATTURA: { mesi: 3, menoUnGiorno: false },
} as const

export type DatiScadenza =
  | { tipo: 'REGISTRO'; primaRegistrazione: Date }
  | { tipo: 'FIR' }
  | { tipo: 'FATTURA'; termineDichiarazione: Date }

/** Data limite di versamento (UTC, a mezzanotte) oppure null se non c'e' scadenza. */
export function scadenzaVersamento(dati: DatiScadenza): Date | null {
  switch (dati.tipo) {
    case 'FIR':
      return null
    case 'REGISTRO':
      return aggiungi(dati.primaRegistrazione, TERMINI_VERSAMENTO.REGISTRO)
    case 'FATTURA':
      return aggiungi(dati.termineDichiarazione, TERMINI_VERSAMENTO.FATTURA)
  }
}

export function terminiConservazioneAnni(tipo: TipoDocumentoConservazione): number {
  return TERMINI_CONSERVAZIONE_ANNI[tipo]
}

function aggiungi(data: Date, t: { mesi: number; menoUnGiorno: boolean }): Date {
  if (Number.isNaN(data.getTime())) throw new Error('Data non valida')
  const anno = data.getUTCFullYear()
  const mese = data.getUTCMonth() + t.mesi
  const giorno = data.getUTCDate()
  // Se il giorno non esiste nel mese di arrivo (29/02, 31/..) si usa l'ultimo giorno.
  const ultimo = new Date(Date.UTC(anno, mese + 1, 0)).getUTCDate()
  const risultato = new Date(Date.UTC(anno, mese, Math.min(giorno, ultimo)))
  if (t.menoUnGiorno) risultato.setUTCDate(risultato.getUTCDate() - 1)
  return risultato
}
