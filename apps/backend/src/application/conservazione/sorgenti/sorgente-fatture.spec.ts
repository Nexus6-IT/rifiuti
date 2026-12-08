import { selezionaFattura, termineDichiarazione } from './sorgente-fatture'

describe('sorgente fatture (unita`)', () => {
  it('senza trasmissione la fattura e` ESTERNA (emessa a mano): basta l`XML', () => {
    expect(selezionaFattura(null, { oltreFinestra: true })).toEqual({ tipo: 'ESTERNO' })
  })

  it('senza indicazione sulla finestra non e` mai ESTERNA: di default non e` pronta', () => {
    expect(selezionaFattura(null)).toEqual({ tipo: 'NON_PRONTA' })
    expect(selezionaFattura(null, {})).toEqual({ tipo: 'NON_PRONTA' })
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

  it('finestra: senza trasmissione e dentro le 24 h non e` pronta; fuori e` ESTERNA', () => {
    expect(selezionaFattura(null, { oltreFinestra: false })).toEqual({ tipo: 'NON_PRONTA' })
    expect(selezionaFattura(null, { oltreFinestra: true })).toEqual({ tipo: 'ESTERNO' })
    // con una trasmissione la finestra non conta
    expect(selezionaFattura('CONSEGNATA', { oltreFinestra: false }).tipo).toBe('SDI')
  })

  it.each(['CONSEGNATA', 'NON_CONSEGNATA', 'INVIATA'])('PA: %s non e` definitivo', stato => {
    expect(selezionaFattura(stato, { formato: 'FPA12' }).tipo).toBe('NON_DEFINITIVO')
  })

  it.each([
    ['ACCETTATA', 'EMESSA'],
    ['DECORSI_TERMINI', 'EMESSA'],
    ['NON_RECAPITABILE', 'EMESSA'],
    ['RIFIUTATA', 'RIFIUTATA_DAL_COMMITTENTE'],
  ])('PA: %s -> %s', (stato, esito) => {
    expect(selezionaFattura(stato, { formato: 'FPA12' })).toEqual({ tipo: 'SDI', esito })
  })

  it('il termine della dichiarazione e` un parametro: 31 ottobre dell`anno dopo', () => {
    expect(termineDichiarazione(2026).toISOString().slice(0, 10)).toBe('2027-10-31')
  })
})
