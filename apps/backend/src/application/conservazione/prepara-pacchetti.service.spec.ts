import { readFileSync, readdirSync, statSync } from 'fs'
import { join } from 'path'
import { STATI_PACCHETTO, type StatoPacchetto } from '../../domain/conservazione/codici'
import { decidiVersione } from './prepara-pacchetti.service'

describe('decidiVersione (regole di versione della preparazione, vincolo C5)', () => {
  const p = (versione: number, stato: StatoPacchetto, id = `p${versione}`) => ({
    id,
    versione,
    stato,
  })

  it('nessun pacchetto: crea la versione 1 senza predecessore', () => {
    expect(decidiVersione([])).toEqual({ azione: 'CREA', versione: 1, sostituisceId: null })
  })

  it('l`ultimo e` ANNULLATO: crea la versione successiva che lo sostituisce', () => {
    expect(decidiVersione([p(1, 'ANNULLATO')])).toEqual({
      azione: 'CREA',
      versione: 2,
      sostituisceId: 'p1',
    })
    expect(decidiVersione([p(1, 'ANNULLATO'), p(2, 'ANNULLATO')])).toEqual({
      azione: 'CREA',
      versione: 3,
      sostituisceId: 'p2',
    })
  })

  it('conta l`ultima versione, non l`ordine dell`elenco', () => {
    expect(decidiVersione([p(2, 'ANNULLATO'), p(1, 'ANNULLATO')])).toMatchObject({ versione: 3 })
  })

  it('dopo un RIFIUTATO o un ERRORE_VERSAMENTO non crea mai: solo «Riprova» (C7)', () => {
    expect(decidiVersione([p(1, 'RIFIUTATO')])).toEqual({ azione: 'SALTA', motivo: 'DA_RIPROVARE' })
    expect(decidiVersione([p(1, 'ERRORE_VERSAMENTO')])).toEqual({
      azione: 'SALTA',
      motivo: 'DA_RIPROVARE',
    })
    expect(decidiVersione([p(1, 'ANNULLATO'), p(2, 'RIFIUTATO')])).toEqual({
      azione: 'SALTA',
      motivo: 'DA_RIPROVARE',
    })
  })

  it.each(
    STATI_PACCHETTO.filter(s => !['ANNULLATO', 'RIFIUTATO', 'ERRORE_VERSAMENTO'].includes(s))
  )('con l`ultimo in %s la chiave e` gia` preparata', stato => {
    expect(decidiVersione([p(1, stato)])).toEqual({ azione: 'SALTA', motivo: 'GIA_PREPARATO' })
  })

  it('una sola coppia (ultimo stato) porta a una versione > 1: ANNULLATO', () => {
    const crea = STATI_PACCHETTO.filter(s => decidiVersione([p(1, s)]).azione === 'CREA')
    expect(crea).toEqual(['ANNULLATO'])
  })
})

describe('decidiVersione: fattura conservata come «emessa a mano» e poi passata dallo SDI (G10, Q3)', () => {
  const p = (
    versione: number,
    stato: StatoPacchetto,
    canale: 'ESTERNO' | 'SDI' | null = 'ESTERNO',
    id = `p${versione}`
  ) => ({ id, versione, stato, canale })

  it.each(['VERSATO', 'CONSERVATO'] as const)(
    'ultimo %s dichiarato ESTERNO e sorgente SDI: nuova versione che lo sostituisce, marcandolo',
    stato => {
      expect(decidiVersione([p(1, stato)], 'SDI')).toEqual({
        azione: 'CREA',
        versione: 2,
        sostituisceId: 'p1',
        sostituisceVersato: true,
      })
    }
  )

  it('senza la sorgente SDI (ancora a mano, o canale non indicato) la chiave resta preparata', () => {
    expect(decidiVersione([p(1, 'CONSERVATO')])).toEqual({
      azione: 'SALTA',
      motivo: 'GIA_PREPARATO',
    })
    expect(decidiVersione([p(1, 'CONSERVATO')], 'ESTERNO')).toEqual({
      azione: 'SALTA',
      motivo: 'GIA_PREPARATO',
    })
  })

  it('un pacchetto gia` SDI, o di canale ignoto, non si sostituisce', () => {
    expect(decidiVersione([p(1, 'CONSERVATO', 'SDI')], 'SDI')).toMatchObject({ azione: 'SALTA' })
    expect(decidiVersione([p(1, 'VERSATO', null)], 'SDI')).toMatchObject({ azione: 'SALTA' })
  })

  it.each(['DA_VERSARE', 'IN_VERSAMENTO', 'INCERTO'] as const)(
    'ultimo %s ESTERNO: si aspetta (annullo o esito li decide la riconciliazione)',
    stato => {
      expect(decidiVersione([p(1, stato)], 'SDI')).toEqual({
        azione: 'SALTA',
        motivo: 'GIA_PREPARATO',
      })
    }
  )

  it('un RIFIUTATO resta di «Riprova», anche se la sorgente e` passata allo SDI', () => {
    expect(decidiVersione([p(1, 'RIFIUTATO')], 'SDI')).toEqual({
      azione: 'SALTA',
      motivo: 'DA_RIPROVARE',
    })
  })

  it('dopo la sostituzione l`ultimo e` la versione SDI: nessun altro giro', () => {
    expect(decidiVersione([p(1, 'CONSERVATO'), p(2, 'DA_VERSARE', 'SDI')], 'SDI')).toMatchObject({
      azione: 'SALTA',
    })
  })
})

describe('perimetro del pezzo C5', () => {
  const radice = __dirname
  const file = (dir: string): string[] =>
    readdirSync(dir).flatMap(n => {
      const f = join(dir, n)
      return statSync(f).isDirectory()
        ? file(f)
        : f.endsWith('.ts') && !f.endsWith('.spec.ts')
          ? [f]
          : []
    })
  const nuovi = file(radice).filter(
    f =>
      !/conservatore\.port|registro-conservatori/.test(f) && !f.endsWith('.schema.postgres.spec.ts')
  )

  it('nessun modulo Nest e nessuna scrittura sulle tabelle sorgente', () => {
    for (const f of nuovi) {
      const testo = readFileSync(f, 'utf8')
      expect(testo).not.toMatch(/@Module\(/)
      expect(testo).not.toMatch(
        /(INSERT INTO|UPDATE|DELETE FROM)\s+(esportazioni_registro_rentri|fir_xfir_rentri|documenti_fattura|notifiche_sdi|trasmissioni_sdi)\b/
      )
    }
  })

  it('mai il nome del gestionale precedente', () => {
    for (const f of nuovi) expect(readFileSync(f, 'utf8').toLowerCase()).not.toContain('winwaste')
  })
})
