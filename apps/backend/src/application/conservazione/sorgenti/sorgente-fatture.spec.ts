import { selezionaFattura, termineDichiarazione } from './sorgente-fatture'

describe('sorgente fatture (unita`)', () => {
  it('senza trasmissione la fattura e` ESTERNA (emessa a mano): basta l`XML', () => {
    expect(selezionaFattura(null)).toEqual({ tipo: 'ESTERNO' })
  })

  it.each([
    ['CONSEGNATA', 'EMESSA'],
    ['NON_CONSEGNATA', 'EMESSA'],
    ['ACCETTATA', 'EMESSA'],
    ['DECORSI_TERMINI', 'EMESSA'],
    ['NON_RECAPITABILE', 'EMESSA'],
    ['RIFIUTATA', 'RIFIUTATA_DAL_COMMITTENTE'],
  ])('esito fiscale definitivo: %s -> %s', (stato, esito) => {
    expect(selezionaFattura(stato)).toEqual({ tipo: 'SDI', esito })
  })

  it.each(['DA_INVIARE', 'IN_INVIO', 'INVIATA', 'INCERTA', 'ERRORE_INVIO', 'SCARTATA'])(
    'esito non definitivo: %s non si versa',
    stato => {
      expect(selezionaFattura(stato).tipo).toBe('NON_DEFINITIVO')
    }
  )

  it('il termine della dichiarazione e` un parametro: 31 ottobre dell`anno dopo', () => {
    expect(termineDichiarazione(2026).toISOString().slice(0, 10)).toBe('2027-10-31')
  })
})
