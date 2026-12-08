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
