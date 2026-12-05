import { errore, Esito, ok } from './risultato'

/**
 * Decodifica dei campi di `ADDEBITI` del gestionale precedente (pezzo I12a). Funzioni pure, SENZA
 * `number`: prezzi e percentuali restano stringhe decimali e si calcolano con cifre intere, mai con
 * un double. Nessun valore finisce nei messaggi (D8): solo il codice dell'errore e il nome del campo.
 *
 * Forme PRESUNTE dalla documentazione (nessun `.bak`; il pezzo T0 le conferma sui dati del cliente):
 *  - prezzo: `varchar(10)` it-IT (`1.234,5`; la virgola decimale e' obbligatoria per avere decimali);
 *  - sconto e provvigione: `varchar(8)`, cascata `10+5` con al massimo tre termini;
 *  - tipo provvigione: `1` = sullo scontato, `2` = sul lordo.
 * Un valore diverso e' un errore (scarto della riga nel rapporto), mai corretto in silenzio.
 */

const PREZZO_INTERO = /^\d+$/
const PREZZO_CON_VIRGOLA = /^(\d+|\d{1,3}(\.\d{3})+),(\d+)$/
const CIFRE_INTERE_MASSIME = 8
const DECIMALI_MASSIMI = 6
const TERMINE_CASCATA = /^\d{1,2}(\.\d{1,2})?$/

export interface PrezzoDecodificato {
  /** Stringa decimale canonica (punto, niente zeri superflui) oppure `null` se il campo e' vuoto. */
  readonly prezzo: string | null
  /** `true` se le cifre oltre la sesta decimale sono state arrotondate (meta' per eccesso). */
  readonly arrotondato: boolean
  /**
   * `true` se il sorgente era zero (`0`, `0,00`): decisione del 04/12, uno zero e' «nessun prezzo»
   * (`prezzo` = `null`), perche' un listino a zero risulterebbe «pieno» per il motore 4.2 (E7).
   * Da riconfermare sul `.bak` reale (T0).
   */
  readonly zero: boolean
}

/** Toglie gli zeri iniziali dalla parte intera (almeno una cifra). */
const senzaZeriIniziali = (s: string): string => s.replace(/^0+(?=\d)/, '')

/**
 * Prezzo a testo -> decimale esatto a 6 decimali al massimo (colonna `Decimal(14,6)`). Oltre la sesta
 * decimale si arrotonda meta' per eccesso con l'aritmetica dei numeri interi (`BigInt`), e il fatto e'
 * segnalato in `arrotondato`: il rapporto lo conta, il valore non cambia in silenzio.
 */
export function decodificaPrezzoLegacy(
  valore: string | null
): Esito<PrezzoDecodificato, 'PREZZO_NON_VALIDO'> {
  const t = (valore ?? '').trim()
  if (t === '') return ok({ prezzo: null, arrotondato: false, zero: false })
  let intero: string
  let decimali = ''
  if (PREZZO_INTERO.test(t)) {
    intero = t
  } else {
    const m = PREZZO_CON_VIRGOLA.exec(t)
    if (m === null)
      return errore('PREZZO_NON_VALIDO', 'prezzo non in formato it-IT con virgola decimale')
    intero = m[1].replace(/\./g, '')
    decimali = m[3]
  }
  intero = senzaZeriIniziali(intero)
  let arrotondato = false
  if (decimali.length > DECIMALI_MASSIMI) {
    const cifraDecisiva = decimali.charCodeAt(DECIMALI_MASSIMI) - 48
    const base = decimali.slice(0, DECIMALI_MASSIMI)
    arrotondato = /[1-9]/.test(decimali.slice(DECIMALI_MASSIMI))
    if (cifraDecisiva >= 5) {
      const scala = 10n ** BigInt(DECIMALI_MASSIMI)
      const somma = BigInt(intero) * scala + BigInt(base) + 1n
      intero = (somma / scala).toString()
      decimali = (somma % scala).toString().padStart(DECIMALI_MASSIMI, '0')
    } else {
      decimali = base
    }
  }
  if (intero.length > CIFRE_INTERE_MASSIME) {
    return errore('PREZZO_NON_VALIDO', `prezzo oltre ${CIFRE_INTERE_MASSIME} cifre intere`)
  }
  const dec = decimali.replace(/0+$/, '')
  const prezzo = dec === '' ? intero : `${intero}.${dec}`
  if (prezzo === '0') return ok({ prezzo: null, arrotondato, zero: true })
  return ok({ prezzo, arrotondato, zero: false })
}

/** Un termine della cascata `n`, `nn`, `n,n`, `nn,nn` -> forma canonica (`05` -> `5`, `10,50` -> `10.5`). */
function terminePulito(t: string): string {
  const [i, d = ''] = t.split('.')
  const dec = d.replace(/0+$/, '')
  const int = senzaZeriIniziali(i)
  return dec === '' ? int : `${int}.${dec}`
}

/**
 * Sconto o provvigione a cascata -> forma canonica di WasteFlow (`10 + 5,5` -> `10+5.5`). Vuoto o
 * fatto di soli zeri = nessuna cascata (`null`). Al massimo tre termini, ciascuno fino a 99,99; piu'
 * di due decimali o un termine fuori forma sono un errore (una formula non si arrotonda).
 */
export function decodificaCascataLegacy(
  valore: string | null
): Esito<string | null, 'CASCATA_NON_VALIDA'> {
  const t = (valore ?? '').replace(/\s+/g, '').replace(/,/g, '.')
  if (t === '') return ok(null)
  const termini = t.split('+')
  if (termini.length > 3 || !termini.every(x => TERMINE_CASCATA.test(x))) {
    return errore('CASCATA_NON_VALIDA', 'cascata: al massimo tre percentuali fino a 99,99')
  }
  const puliti = termini.map(terminePulito)
  if (puliti.every(x => x === '0')) return ok(null)
  return ok(puliti.join('+'))
}

/** `COD` di `ADDEBITI`: da 1 a 5 cifre, riempito a cinque; `00000` e' riservato. */
export function decodificaCodiceAddebito(
  valore: string | null
): Esito<string, 'CODICE_NON_VALIDO'> {
  const t = (valore ?? '').trim()
  if (!/^\d{1,5}$/.test(t) || /^0+$/.test(t)) {
    return errore('CODICE_NON_VALIDO', 'codice addebito: da 1 a 5 cifre, diverso da zero')
  }
  return ok(t.padStart(5, '0'))
}

export type TipoProvvigioneLegacy = 'SCONTATO' | 'LORDO'

/** `TIPOPROVV`: vuoto o `1` = sullo scontato, `2` = sul lordo. */
export function decodificaTipoProvvigioneLegacy(
  valore: string | null
): Esito<TipoProvvigioneLegacy, 'TIPO_PROVVIGIONE_NON_VALIDO'> {
  const t = (valore ?? '').trim()
  if (t === '' || t === '1') return ok('SCONTATO')
  if (t === '2') return ok('LORDO')
  return errore('TIPO_PROVVIGIONE_NON_VALIDO', 'tipo provvigione: 1 (scontato) o 2 (lordo)')
}
