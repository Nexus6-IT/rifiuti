import {
  bisestile,
  formatta,
  giorniDelMese,
  type PeriodoFatturazione,
} from '../../contratti-cliente/periodi-fatturazione'
import {
  scadenzeNelPeriodo as scadenzeNelPeriodoLegacy,
  type Scadenza,
} from '../../listino/scadenze-fisse'
import type { Scaglione, TipoCalcoloScaglione } from '../../listino/prezzo-speciale'
import { dataValida, errore, Esito, iso, ok } from './risultato'
import { decodificaCascataLegacy } from './addebiti'

/**
 * Decodifica dei campi di `CONTRATTI`, `ELENCHIADDEB` e `ADDEBCON` del gestionale precedente (pezzo I12b).
 * Funzioni pure, SENZA `number` per gli importi: restano stringhe decimali esatte. Nessun valore finisce
 * nei messaggi (D8): solo il codice dell'errore e il nome del campo.
 *
 * Forme PRESUNTE dalla documentazione (nessun `.bak`; il pezzo T0 le conferma sui dati del cliente):
 *  - date `aaaammgg`; periodi di fatturazione `ddmm-ddmm` separati da `;`;
 *  - `SOSP`: 0 attivo, 1 sospeso, 2 sospeso solo per i movimenti (seconda casella);
 *  - `C3` di `CONTRATTI`: campi separati da `§`, posizioni 1-based come nella documentazione;
 *  - `SPECIAL` di `ADDEBCON`: sette righe da cinque campi (fino a, prezzo, sconto, provvigione, tipo
 *    calcolo) in sequenza, separati da `§`; la riga 7 e' «oltre»;
 *  - `SCA1..SCA12`: scadenze `ggmmaa`, anno `??` = ogni anno; `GIAF1..GIAF12`: se valorizzato la scadenza
 *    e' stata fatturata. NON sono scaglioni di prezzo: il piano 4.4 li dava per tali, la documentazione
 *    (fatturazione.md, correzione a contratti.md) e il codice della fatturazione li smentiscono.
 * Un valore diverso e' un errore (scarto), mai corretto in silenzio.
 */

const TRIMMA = (v: string | null | undefined): string => (v ?? '').trim()

// ---------------------------------------------------------------------------------------------
// Date e periodi
// ---------------------------------------------------------------------------------------------

/** `aaaammgg` -> `AAAA-MM-GG`; vuoto o `00000000` = nessuna data (`null`). */
export function decodificaDataCompatta(
  valore: string | null
): Esito<string | null, 'DATA_NON_VALIDA'> {
  const t = TRIMMA(valore)
  if (t === '' || /^0+$/.test(t)) return ok(null)
  const m = /^(\d{4})(\d{2})(\d{2})$/.exec(t)
  if (m === null || !dataValida(Number(m[1]), Number(m[2]), Number(m[3]))) {
    return errore('DATA_NON_VALIDA', 'data nel formato aaaammgg')
  }
  return ok(iso(Number(m[1]), Number(m[2]), Number(m[3])))
}

/** `ddmm-ddmm;ddmm-ddmm` (fino a 12, il `;` finale e' ammesso) -> periodi. Una forma diversa e' un errore. */
export function decodificaPeriodiLegacy(
  valore: string | null
): Esito<PeriodoFatturazione[], 'PERIODI_NON_VALIDI'> {
  const t = TRIMMA(valore)
  const pezzi = t.split(';').filter(x => x.trim() !== '')
  if (pezzi.length > 12) return errore('PERIODI_NON_VALIDI', 'al massimo 12 periodi')
  const out: PeriodoFatturazione[] = []
  for (const p of pezzi) {
    const m = /^(\d{2})(\d{2})-(\d{2})(\d{2})$/.exec(p.trim())
    if (m === null) return errore('PERIODI_NON_VALIDI', 'periodo nella forma ddmm-ddmm')
    out.push({
      giornoInizio: Number(m[1]),
      meseInizio: Number(m[2]),
      giornoFine: Number(m[3]),
      meseFine: Number(m[4]),
    })
  }
  return ok(out)
}

// ---------------------------------------------------------------------------------------------
// Contratto
// ---------------------------------------------------------------------------------------------

export type StatoContrattoLegacy = 'ATTIVO' | 'SOSPESO' | 'SOSPESO_MOVIMENTI'

/** `SOSP`: vuoto o `0` attivo, `1` sospeso, `2` sospeso solo per i movimenti. */
export function decodificaStatoContratto(
  valore: string | null
): Esito<StatoContrattoLegacy, 'STATO_NON_VALIDO'> {
  const t = TRIMMA(valore)
  if (t === '' || t === '0') return ok('ATTIVO')
  if (t === '1') return ok('SOSPESO')
  if (t === '2') return ok('SOSPESO_MOVIMENTI')
  return errore('STATO_NON_VALIDO', 'SOSP: 0, 1 o 2')
}

/** `RINNOVO`: vuoto o `0` no, `1` si. */
export function decodificaRinnovoAutomatico(
  valore: string | null
): Esito<boolean, 'RINNOVO_NON_VALIDO'> {
  const t = TRIMMA(valore)
  if (t === '' || t === '0') return ok(false)
  if (t === '1') return ok(true)
  return errore('RINNOVO_NON_VALIDO', 'RINNOVO: 0 o 1')
}

/** Codice di rinnovo del gestionale precedente (`O` o `S`) -> `S`; `N` -> `N`; vuoto -> `null`. */
export function decodificaCodiceRinnovo(
  valore: string | null
): Esito<'S' | 'N' | null, 'CODICE_RINNOVO_NON_VALIDO'> {
  const t = TRIMMA(valore).toUpperCase()
  if (t === '') return ok(null)
  if (t === 'O' || t === 'S') return ok('S')
  if (t === 'N') return ok('N')
  return errore('CODICE_RINNOVO_NON_VALIDO', 'codice rinnovo: O, S o N')
}

/** Campo `n` (1-based) di `C3`, separato da `§`; assente = stringa vuota. */
export function campoC3(c3: string | null, posizione: number): string {
  return TRIMMA(TRIMMA(c3).split('§')[posizione - 1])
}

/** Importo `1.234,50` o `1234,5` o `1234` -> `1234.50`-like canonico, al massimo `decimaliMax` decimali. */
export function decodificaDecimaleIt(
  valore: string | null,
  opzioni: { decimaliMax: number; cifreIntereMax: number }
): Esito<string | null, 'IMPORTO_NON_VALIDO'> {
  const t = TRIMMA(valore)
  if (t === '') return ok(null)
  const m = /^(\d+|\d{1,3}(\.\d{3})+)(?:,(\d+))?$/.exec(t)
  if (m === null) return errore('IMPORTO_NON_VALIDO', 'importo it-IT con virgola decimale')
  const intero = m[1].replace(/\./g, '').replace(/^0+(?=\d)/, '')
  const dec = (m[3] ?? '').replace(/0+$/, '')
  if (dec.length > opzioni.decimaliMax || intero.length > opzioni.cifreIntereMax) {
    return errore('IMPORTO_NON_VALIDO', 'importo con troppe cifre')
  }
  return ok(dec === '' ? intero : `${intero}.${dec}`)
}

// ---------------------------------------------------------------------------------------------
// Righe di addebito (`ADDEBCON`)
// ---------------------------------------------------------------------------------------------

export type TipoQuantitaLegacy = 'PESO_NETTO' | 'PESO_LORDO' | 'VOLUME' | 'UNO'

/** `QTA` di una riga `CER`/`V`: `P` peso netto, `L` lordo, `V` volume, `X` forfait. */
export function decodificaTipoQuantita(
  valore: string | null
): Esito<TipoQuantitaLegacy, 'TIPO_QUANTITA_NON_VALIDO'> {
  switch (TRIMMA(valore).toUpperCase()) {
    case 'P':
      return ok('PESO_NETTO')
    case 'L':
      return ok('PESO_LORDO')
    case 'V':
      return ok('VOLUME')
    case 'X':
      return ok('UNO')
    default:
      return errore('TIPO_QUANTITA_NON_VALIDO', 'QTA di una riga CER/V: P, L, V o X')
  }
}

export type ApplicaLegacy = 'DOCUMENTO' | 'PERIODO' | 'PROGRESSIVO_DA_DATA' | 'CONGUAGLIO_365'

/** `INTEND`: 1 documento, 2 periodo, 3 progressivo da data, 4 conguaglio a 365 giorni. */
export function decodificaApplicaA(
  valore: string | null
): Esito<ApplicaLegacy | null, 'INTEND_NON_VALIDO'> {
  switch (TRIMMA(valore)) {
    case '':
      return ok(null)
    case '1':
      return ok('DOCUMENTO')
    case '2':
      return ok('PERIODO')
    case '3':
      return ok('PROGRESSIVO_DA_DATA')
    case '4':
      return ok('CONGUAGLIO_365')
    default:
      return errore('INTEND_NON_VALIDO', 'INTEND: da 1 a 4')
  }
}

/** `DATAC` `gg-mm`; vuoto o `00-00` = dall'inizio del contratto (`null`). */
export function decodificaDataConguaglio(
  valore: string | null
): Esito<{ giorno: number; mese: number } | null, 'DATAC_NON_VALIDA'> {
  const t = TRIMMA(valore)
  if (t === '' || t === '00-00') return ok(null)
  const m = /^(\d{2})-(\d{2})$/.exec(t)
  if (m === null || !dataValida(2000, Number(m[2]), Number(m[1]))) {
    return errore('DATAC_NON_VALIDA', 'DATAC: gg-mm')
  }
  return ok({ giorno: Number(m[1]), mese: Number(m[2]) })
}

const TIPI_CALCOLO = 'ABCDEXYZWH'

/**
 * `SPECIAL`: sette righe da cinque campi separati da `§`. Una riga con tutti e cinque i campi vuoti non
 * c'e'; l'ordine e' la posizione. Prezzo e soglia in decimale esatto (zero ammesso), sconto e
 * provvigione a cascata. Le regole delle fasce (consecutive, crescenti, D/W seguite da A/X) NON si
 * controllano qui: le applica `validaRiga` del listino, la stessa del motore 4.2.
 */
export function decodificaScaglioniLegacy(
  valore: string | null
): Esito<Scaglione[], 'SPECIAL_NON_VALIDA'> {
  const t = TRIMMA(valore)
  if (t === '') return ok([])
  const campi = t.split('§')
  if (campi.length > 35)
    return errore('SPECIAL_NON_VALIDA', 'al massimo sette fasce da cinque campi')
  const out: Scaglione[] = []
  for (let r = 0; r < 7; r++) {
    const c = [0, 1, 2, 3, 4].map(i => TRIMMA(campi[r * 5 + i]))
    if (c.every(x => x === '')) continue
    const soglia = decodificaDecimaleIt(c[0], { decimaliMax: 3, cifreIntereMax: 11 })
    const prezzo = decodificaDecimaleIt(c[1], { decimaliMax: 6, cifreIntereMax: 8 })
    const sconto = decodificaCascataLegacy(c[2])
    const provv = decodificaCascataLegacy(c[3])
    if (!soglia.ok || !prezzo.ok || !sconto.ok || !provv.ok) {
      return errore('SPECIAL_NON_VALIDA', `fascia ${r + 1}: importo o cascata non valido`)
    }
    const tipo = c[4].toUpperCase()
    if (tipo.length !== 1 || !TIPI_CALCOLO.includes(tipo)) {
      return errore('SPECIAL_NON_VALIDA', `fascia ${r + 1}: tipo di calcolo non valido`)
    }
    out.push({
      ordine: r + 1,
      finoA: soglia.valore,
      // Un prezzo assente resta stringa vuota: la regola «fascia incompleta» del listino lo rifiuta.
      prezzo: prezzo.valore ?? '',
      sconto: sconto.valore,
      provvigione: provv.valore,
      tipoCalcolo: tipo as TipoCalcoloScaglione,
    })
  }
  return ok(out)
}

/** `ggmmaa` (anno `??` = ogni anno, `aa` = 20aa) -> scadenza; vuoto = nessuna (`null`). */
export function decodificaScadenzaLegacy(
  valore: string | null,
  ordine: number
): Esito<Scadenza | null, 'SCADENZA_NON_VALIDA'> {
  const t = TRIMMA(valore)
  if (t === '') return ok(null)
  const m = /^(\d{2})(\d{2})(\d{2}|\?\?)$/.exec(t)
  if (m === null) return errore('SCADENZA_NON_VALIDA', 'scadenza nella forma ggmmaa')
  const giorno = Number(m[1])
  const mese = Number(m[2])
  const anno = m[3] === '??' ? null : 2000 + Number(m[3])
  // Il 29/02 con anno vuoto e' ammesso dal listino (scivola al 28/02): qui si controlla solo la forma.
  if (mese < 1 || mese > 12 || giorno < 1 || giorno > giorniDelMese(mese, anno ?? 2000)) {
    return errore('SCADENZA_NON_VALIDA', 'data della scadenza non esistente')
  }
  return ok({ ordine, giorno, mese, anno })
}

// ---------------------------------------------------------------------------------------------
// Pregresso gia' fatturato (I12b, T3)
// ---------------------------------------------------------------------------------------------

export interface MarcatorePregressoDominio {
  readonly tipo: 'SCADENZA_FISSO' | 'PERIODO_CANONE'
  readonly chiaveCompetenza: string
}

/** `AAAA-MM-GG` + 1 giorno. */
export function giornoDopo(data: string): string {
  const d = new Date(`${data}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + 1)
  return d.toISOString().slice(0, 10)
}

/** `data` meno 12 mesi (il 29/02 scivola al 28/02): come i 12 mesi di arretrati di `righeFisse`. */
export function menoDodiciMesi(data: string): string {
  const anno = Number(data.slice(0, 4)) - 1
  const mese = Number(data.slice(5, 7))
  const giorno = Math.min(Number(data.slice(8, 10)), giorniDelMese(mese, anno))
  return iso(anno, mese, giorno)
}

/**
 * Fine (`AAAA-MM-GG`) dell'ultimo periodo di fatturazione del contratto che termina entro il taglio, nell'anno
 * del taglio o nel precedente; `null` se il contratto non ha periodi. Il gestionale precedente fattura un
 * periodo nell'elaborazione in cui cade la sua FINE: un periodo che attraversa il taglio non era ancora
 * stato fatturato e lo fatturera' WasteFlow per intero.
 */
export function fineUltimoPeriodoConcluso(
  periodi: readonly PeriodoFatturazione[],
  dataTaglio: string
): string | null {
  const anno = Number(dataTaglio.slice(0, 4))
  let migliore: string | null = null
  for (const y of [anno, anno - 1]) {
    for (const p of periodi) {
      // il 28/02 di fine periodo diventa 29/02 negli anni bisestili (come `periodi-fatturazione`)
      const giorno = p.meseFine === 2 && p.giornoFine === 28 && bisestile(y) ? 29 : p.giornoFine
      const fine = formatta(y, p.meseFine, giorno)
      if (fine <= dataTaglio && (migliore === null || fine > migliore)) migliore = fine
    }
  }
  return migliore
}

/**
 * Marcatori «gia' fatturato fino al taglio» di una riga (decisione del 05/12: l'import li scrive, la
 * fatturazione li legge come sempre). Solo per gli addebiti fissi `F` con quantita' diversa da zero.
 *
 *  - CANONE (nessuna scadenza): il periodo `inizio del contratto / fine dell'ultimo periodo concluso entro il
 *    taglio` (o fine del contratto, se prima) e' gia' fatturato; senza periodi, fino al taglio. Un periodo che
 *    attraversa il taglio resta fuori e lo fattura WasteFlow per intero. Non c'e' traccia nel gestionale
 *    precedente (i canoni senza scadenze non lasciano marcatori): si ASSUME il contratto fatturato fino a li'.
 *  - SCADENZE: una scadenza e' fatturata se il suo `GIAFn` e' valorizzato. Anno esplicito: marcatore sempre
 *    (anche dopo il taglio, se fatturata in anticipo). «Ogni anno» (`??`): marcatore per OGNI occorrenza dal
 *    primo giorno del contratto al taglio (e' innocuo, e protegge anche un'elaborazione di un periodo
 *    precedente al taglio, la cui finestra di arretrati scende piu' indietro). Il flag `GIAFn` di una `??` vale
 *    per l'anno dell'archivio: chi chiama deve garantire un taglio al 31/12 (la preparazione lo impone).
 *    Una scadenza non fatturata nei 12 mesi che precedono il giorno dopo il taglio NON ha il marcatore e viene
 *    contata: la fatturazione la proporra' come arretrato (`ARRETRATI_PRESENTI`), com'e' giusto.
 */
export function marcatoriPregresso(i: {
  tipo: string
  quantitaFissa: string | null
  scadenze: readonly Scadenza[]
  /** Per `ordine` della scadenza: `true` se `GIAFn` e' valorizzato. */
  fatturate: ReadonlyMap<number, boolean>
  contratto: {
    dataInizio: string
    dataFine: string | null
    periodi: readonly PeriodoFatturazione[]
  }
  dataTaglio: string
}): { marcatori: MarcatorePregressoDominio[]; scadenzeNonFatturate: number } {
  const vuoto = { marcatori: [] as MarcatorePregressoDominio[], scadenzeNonFatturate: 0 }
  if (i.tipo !== 'F') return vuoto
  if (i.quantitaFissa !== null && /^0+(\.0+)?$/.test(i.quantitaFissa)) return vuoto

  if (i.scadenze.length === 0) {
    let fine = fineUltimoPeriodoConcluso(i.contratto.periodi, i.dataTaglio) ?? i.dataTaglio
    if (i.contratto.dataFine !== null && i.contratto.dataFine < fine) fine = i.contratto.dataFine
    if (i.contratto.dataInizio > fine) return vuoto
    return {
      marcatori: [
        { tipo: 'PERIODO_CANONE', chiaveCompetenza: `${i.contratto.dataInizio}/${fine}` },
      ],
      scadenzeNonFatturate: 0,
    }
  }

  const dalFinestra = menoDodiciMesi(giornoDopo(i.dataTaglio))
  const marcatori: MarcatorePregressoDominio[] = []
  const viste = new Set<string>()
  let nonFatturate = 0
  for (const s of i.scadenze) {
    const fatturata = i.fatturate.get(s.ordine) === true
    const [dal, al] =
      s.anno === null
        ? [fatturata ? i.contratto.dataInizio : dalFinestra, i.dataTaglio]
        : [iso(s.anno, 1, 1), iso(s.anno, 12, 31)]
    for (const t of scadenzeNelPeriodoLegacy([s], dal, al, i.contratto)) {
      const nellaFinestra = t.data >= dalFinestra && t.data <= i.dataTaglio
      if (fatturata && !viste.has(t.data)) {
        viste.add(t.data)
        marcatori.push({ tipo: 'SCADENZA_FISSO', chiaveCompetenza: t.data })
      } else if (!fatturata && nellaFinestra) {
        nonFatturate++
      }
    }
  }
  return { marcatori, scadenzeNonFatturate: nonFatturate }
}
