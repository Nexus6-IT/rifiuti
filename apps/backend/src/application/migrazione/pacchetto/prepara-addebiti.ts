/**
 * `migrazione:prepara`, ambito ADDEBITI (I12a): `ADDEBITI` (sei listini) -> fase `addebiti`. Pura:
 * niente Prisma ne' NestJS, gira sulla workstation, senza database.
 *
 * Corrispondenze dalla MAPPA (sezione `addebiti`), mai create dall'import: codice IVA, gruppo,
 * categoria, centro di ricavo e categorie statistiche dell'addebito, piu' le condizioni di pagamento
 * del gestionale precedente. Un valore senza corrispondenza BLOCCA la preparazione
 * (`CODICE_NON_MAPPATO`, uscita 2, nessun pacchetto scritto), anche se la sua riga verrebbe scartata
 * per altro: l'operatore completa la mappa, non si perde un codice in silenzio. Le condizioni di
 * pagamento non sono un campo dell'addebito: servono ai contratti (I12b) e qui si controlla solo che
 * ogni condizione dello staging abbia la sua corrispondenza, cosi' il blocco e' unico e chiaro.
 *
 * Una riga non valida e' uno SCARTO tipato e contato, mai corretta (D8). Importi come stringhe
 * decimali esatte (`domain/migrazione/legacy/addebiti`). Il rapporto non riporta mai valori.
 *
 * Forme PRESUNTE dalla documentazione (T0 le conferma sul `.bak`): vedi il commento del dominio. Non
 * importati: contropartita (`CONTROP`, 4.4 D30), articolo di magazzino (`ARTICMAG`, `VARIANTE`), `C3`.
 */
import { chiaveAddebito } from '../../../domain/migrazione/chiavi-legacy'
import { famigliaTipo, tipoAmmessoInArchivio } from '../../../domain/listino/tipi-addebito'
import {
  decodificaCascataLegacy,
  decodificaCodiceAddebito,
  decodificaPrezzoLegacy,
  decodificaTipoProvvigioneLegacy,
} from '../../../domain/migrazione/legacy/addebiti'
import { StagingAperto } from '../staging/lettore-staging'
import { sorgenteDa, richiediColonne } from '../staging/parser/scarti'
import { parsaTabellaEstesa } from '../staging/parser/tabelle-anagrafiche'
import { PacchettoError } from './errori-pacchetto'
import type { GenereCodificaMappa, MappaImport } from './mappa-import'
import type { VoceConteggio } from './prepara-anagrafiche'
import {
  APPUNTI_MAX,
  DESCRIZIONE_ADDEBITO_MAX,
  NOTA_USO_INTERNO_MAX,
  PrezzoListinoRecord,
  RecordAddebito,
} from './record-addebiti'

export type CodiceScartoAddebiti =
  | 'CHIAVE_VUOTA'
  | 'CHIAVE_DUPLICATA'
  | 'CODICE_NON_VALIDO'
  | 'CODICE_DUPLICATO'
  | 'DESCRIZIONE_ASSENTE'
  | 'DESCRIZIONE_TROPPO_LUNGA'
  | 'DESCRIZIONE_NON_VALIDA'
  | 'GRUPPO_ASSENTE'
  | 'UNITA_MISURA_NON_VALIDA'
  | 'TIPO_NON_AMMESSO'
  | 'TIPO_PROVVIGIONE_NON_VALIDO'
  | 'PREZZO_NON_VALIDO'
  | 'CASCATA_NON_VALIDA'
  | 'APPUNTI_NON_VALIDI'

export type CodiceAvvisoAddebiti =
  | 'SEZIONE_MAPPA_ASSENTE'
  | 'IVA_ASSENTE'
  | 'PREZZO_ARROTONDATO'
  | 'PREZZO_ZERO'
  | 'CONTROPARTITA_NON_IMPORTATA'
  | 'ARTICOLO_MAGAZZINO_NON_IMPORTATO'
  | 'CAMPO_C3_NON_IMPORTATO'
  | 'NOTA_USO_INTERNO_TROPPO_LUNGA'

export interface RisultatoAddebitiPacchetto {
  readonly addebiti: readonly RecordAddebito[]
  readonly scarti: ReadonlyArray<VoceConteggio<string>>
  readonly avvisi: ReadonlyArray<VoceConteggio<CodiceAvvisoAddebiti>>
}

const VUOTO: RisultatoAddebitiPacchetto = { addebiti: [], scarti: [], avvisi: [] }
const UNITA_MISURA = /^[A-Z0-9/%#]{1,3}$/
// eslint-disable-next-line no-control-regex
const CONTROLLO = /[\u0000-\u001f\u007f]/
// eslint-disable-next-line no-control-regex
const CONTROLLO_TESTO = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/
const ELENCO_MASSIMO = 20

const chiaveLookup = (v: string): string => v.trim().toUpperCase()

class Conteggi<C extends string> {
  private readonly m = new Map<C, number>()
  aggiungi(codice: C, n = 1): void {
    this.m.set(codice, (this.m.get(codice) ?? 0) + n)
  }
  elenco(): Array<VoceConteggio<C>> {
    return [...this.m.entries()].map(([codice, conteggio]) => ({
      tabella: 'ADDEBITI',
      codice,
      conteggio,
    }))
  }
}

/** Codici del gestionale precedente che la mappa non traduce, per genere. */
class NonMappati {
  private readonly per = new Map<string, Set<string>>()
  aggiungi(genere: string, valore: string): void {
    const s = this.per.get(genere) ?? new Set<string>()
    s.add(valore)
    this.per.set(genere, s)
  }
  get vuoto(): boolean {
    return this.per.size === 0
  }
  /** Una riga per genere con i valori (ordinati, al massimo venti): serve all'operatore per completare la mappa. */
  descrivi(): string {
    return [...this.per.entries()]
      .map(([genere, valori]) => {
        const v = [...valori].sort()
        const resto = v.length > ELENCO_MASSIMO ? ` e altri ${v.length - ELENCO_MASSIMO}` : ''
        return `${genere} [${v.slice(0, ELENCO_MASSIMO).join(', ')}${resto}]`
      })
      .join('; ')
  }
}

export async function preparaAddebiti(
  staging: StagingAperto,
  mappa: MappaImport
): Promise<RisultatoAddebitiPacchetto> {
  const haAddebiti = staging.ha('ADDEBITI')
  const haCondizioni = staging.ha('CONDIZIONI DI PAGAMENTO')
  if (!haAddebiti && !haCondizioni) return VUOTO
  if (mappa.addebiti === undefined) {
    return {
      ...VUOTO,
      avvisi: [{ tabella: 'ADDEBITI', codice: 'SEZIONE_MAPPA_ASSENTE', conteggio: 1 }],
    }
  }
  const sezione = mappa.addebiti
  const iva = new Map(sezione.codiciIva.map(c => [chiaveLookup(c.legacy), c.codice]))
  const condizioni = new Set(sezione.condizioniPagamento.map(c => chiaveLookup(c.legacy)))
  const codifiche = new Map(
    sezione.codifiche.map(c => [`${c.genere}|${chiaveLookup(c.legacy)}`, c.codice])
  )
  const nonMappati = new NonMappati()
  const scarti = new Conteggi<string>()
  const avvisi = new Conteggi<CodiceAvvisoAddebiti>()

  if (haCondizioni) {
    const cond = await parsaTabellaEstesa(
      'CONDIZIONI DI PAGAMENTO',
      sorgenteDa(staging, 'CONDIZIONI DI PAGAMENTO')
    )
    for (const c of cond.record) {
      const cod = c.campi.COD ?? ''
      if (cod !== '' && !condizioni.has(chiaveLookup(cod))) {
        nonMappati.aggiungi('CONDIZIONI_PAGAMENTO', cod)
      }
    }
  }

  const addebiti: RecordAddebito[] = []
  if (haAddebiti) {
    const colonne = staging.colonne('ADDEBITI')
    richiediColonne('ADDEBITI', colonne, ['COD', 'DES', 'GRUPPO', 'UM'])
    const esito = await parsaTabellaEstesa('ADDEBITI', sorgenteDa(staging, 'ADDEBITI'))
    for (const s of esito.scarti) scarti.aggiungi(s.codice)
    const viste = new Set<string>()

    for (const rec of esito.record) {
      const t = (n: string): string => rec.campi[n] ?? ''
      const locali = new Conteggi<CodiceAvvisoAddebiti>()

      // 1. Corrispondenze: si raccolgono per OGNI riga, prima di qualunque scarto.
      const tradotto = (genere: GenereCodificaMappa, legacy: string): string | null => {
        if (legacy === '') return null
        const codice = codifiche.get(`${genere}|${chiaveLookup(legacy)}`)
        if (codice === undefined) {
          nonMappati.aggiungi(genere, legacy)
          return null
        }
        return codice
      }
      let codiceIva: string | null = null
      if (t('IVA') !== '') {
        const c = iva.get(chiaveLookup(t('IVA')))
        if (c === undefined) nonMappati.aggiungi('IVA', t('IVA'))
        else codiceIva = c
      }
      const gruppo = tradotto('GRUPPO', t('GRUPPO'))
      const categoria = tradotto('CATEGORIA', t('CATADD'))
      const centroRicavo = tradotto('CENTRO_RICAVO', t('CENTROCR'))
      const statistica1 = tradotto('CATEGORIA_STATISTICA_1', t('CATSTAT1'))
      const statistica2 = tradotto('CATEGORIA_STATISTICA_2', t('CATSTAT2'))

      // 2. Decodifica: il primo problema scarta la riga, con un codice solo.
      const codice = decodificaCodiceAddebito(t('COD'))
      if (!codice.ok) {
        scarti.aggiungi('CODICE_NON_VALIDO')
        continue
      }
      if (viste.has(codice.valore)) {
        scarti.aggiungi('CODICE_DUPLICATO')
        continue
      }
      const descrizione = t('DES')
      if (descrizione === '') {
        scarti.aggiungi('DESCRIZIONE_ASSENTE')
        continue
      }
      if (descrizione.length > DESCRIZIONE_ADDEBITO_MAX) {
        scarti.aggiungi('DESCRIZIONE_TROPPO_LUNGA')
        continue
      }
      if (CONTROLLO.test(descrizione)) {
        scarti.aggiungi('DESCRIZIONE_NON_VALIDA')
        continue
      }
      if (t('GRUPPO') === '') {
        scarti.aggiungi('GRUPPO_ASSENTE')
        continue
      }
      const unitaMisura = t('UM').toUpperCase()
      if (!UNITA_MISURA.test(unitaMisura)) {
        scarti.aggiungi('UNITA_MISURA_NON_VALIDA')
        continue
      }
      const tipo = t('TIPADD') === '' ? 'V' : t('TIPADD').toUpperCase()
      if (!tipoAmmessoInArchivio(tipo)) {
        scarti.aggiungi('TIPO_NON_AMMESSO')
        continue
      }
      if (
        famigliaTipo(tipo) === 'QUANTITA_MOVIMENTI' &&
        unitaMisura !== 'KG' &&
        unitaMisura !== 'TON'
      ) {
        scarti.aggiungi('UNITA_MISURA_NON_VALIDA')
        continue
      }
      const provv = decodificaTipoProvvigioneLegacy(t('TIPOPROVV'))
      if (!provv.ok) {
        scarti.aggiungi('TIPO_PROVVIGIONE_NON_VALIDO')
        continue
      }
      const listini: PrezzoListinoRecord[] = []
      let scartoListino: string | null = null
      for (const numero of [1, 2, 3, 4, 5, 6] as const) {
        const p = decodificaPrezzoLegacy(t(`PREZZO${numero}`))
        if (!p.ok) {
          scartoListino = 'PREZZO_NON_VALIDO'
          break
        }
        const s = decodificaCascataLegacy(t(`SCONTO${numero}`))
        const v = decodificaCascataLegacy(t(`PROVVAG${numero}`))
        if (!s.ok || !v.ok) {
          scartoListino = 'CASCATA_NON_VALIDA'
          break
        }
        if (p.valore.arrotondato) locali.aggiungi('PREZZO_ARROTONDATO')
        if (p.valore.zero) locali.aggiungi('PREZZO_ZERO')
        listini.push({ numero, prezzo: p.valore.prezzo, sconto: s.valore, provvigione: v.valore })
      }
      if (scartoListino !== null) {
        scarti.aggiungi(scartoListino)
        continue
      }

      // 3. Testi: nota d'uso interno (primo campo di `C4`, separatore `§`) e appunti (`C1`, `C2`).
      let nota: string | null = (t('C4').split('§')[0] ?? '').trim()
      if (nota === '') nota = null
      const parti = [t('C1'), t('C2')].filter(x => x !== '')
      if (nota !== null && nota.length > NOTA_USO_INTERNO_MAX) {
        // Il testo non si taglia ne' si perde: passa negli appunti e il rapporto lo conta.
        parti.unshift(nota)
        nota = null
        locali.aggiungi('NOTA_USO_INTERNO_TROPPO_LUNGA')
      }
      const appunti = parti.length === 0 ? null : parti.join('\n')
      if (
        (nota !== null && CONTROLLO.test(nota)) ||
        (appunti !== null && (CONTROLLO_TESTO.test(appunti) || appunti.length > APPUNTI_MAX))
      ) {
        scarti.aggiungi('APPUNTI_NON_VALIDI')
        continue
      }
      if (gruppo === null) continue // non mappato: la preparazione si ferma piu' sotto
      if (t('IVA') === '') locali.aggiungi('IVA_ASSENTE')
      if (t('CONTROP') !== '') locali.aggiungi('CONTROPARTITA_NON_IMPORTATA')
      if (t('ARTICMAG') !== '' || t('VARIANTE') !== '') {
        locali.aggiungi('ARTICOLO_MAGAZZINO_NON_IMPORTATO')
      }
      if (t('C3') !== '') locali.aggiungi('CAMPO_C3_NON_IMPORTATO')

      viste.add(codice.valore)
      for (const a of locali.elenco()) avvisi.aggiungi(a.codice, a.conteggio)
      addebiti.push({
        legacyKey: chiaveAddebito(mappa.ditta, codice.valore),
        codice: codice.valore,
        descrizione,
        unitaMisura,
        tipo,
        tipoProvvigione: provv.valore,
        codiceIva,
        gruppo,
        categoria,
        centroRicavo,
        categoriaStatistica1: statistica1,
        categoriaStatistica2: statistica2,
        notaUsoInterno: nota,
        appunti,
        listini,
      })
    }
  }

  if (!nonMappati.vuoto) {
    throw new PacchettoError(
      'CODICE_NON_MAPPATO',
      `ADDEBITI: valori senza corrispondenza nella mappa (sezione addebiti): ${nonMappati.descrivi()}`
    )
  }
  return { addebiti, scarti: scarti.elenco(), avvisi: avvisi.elenco() }
}
