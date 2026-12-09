import { calcolaScadenzaVoce } from './scadenze-riallineamento'

const CHIUSO_IL = new Date('2026-12-09T15:00:00Z') // 09/12/2026 Roma

describe('scadenze delle voci di riallineamento (indicative, K0)', () => {
  it('pericoloso: giorni dalla chiusura, default 5 e RENTRI_TRASMISSIONE_PERICOLOSI_GIORNI', () => {
    expect(calcolaScadenzaVoce('TRASMISSIONE_PERICOLOSO', { chiusoIl: CHIUSO_IL }, {})).toEqual(
      new Date('2026-12-14T00:00:00Z')
    )
    expect(
      calcolaScadenzaVoce(
        'TRASMISSIONE_PERICOLOSO',
        { chiusoIl: CHIUSO_IL },
        { RENTRI_TRASMISSIONE_PERICOLOSI_GIORNI: '10' }
      )
    ).toEqual(new Date('2026-12-19T00:00:00Z'))
  })

  it('copia cartacea: RENTRI_CONTINUITA_COPIA_GIORNI (default 30)', () => {
    expect(calcolaScadenzaVoce('COPIA_CARTACEA', { chiusoIl: CHIUSO_IL }, {})).toEqual(
      new Date('2027-01-08T00:00:00Z')
    )
    expect(
      calcolaScadenzaVoce(
        'COPIA_CARTACEA',
        { chiusoIl: CHIUSO_IL },
        { RENTRI_CONTINUITA_COPIA_GIORNI: '7' }
      )
    ).toEqual(new Date('2026-12-16T00:00:00Z'))
  })

  it('un valore non valido ripiega sul default', () => {
    expect(
      calcolaScadenzaVoce(
        'COPIA_CARTACEA',
        { chiusoIl: CHIUSO_IL },
        { RENTRI_CONTINUITA_COPIA_GIORNI: 'abc' }
      )
    ).toEqual(new Date('2027-01-08T00:00:00Z'))
  })

  it('il giorno si conta sul calendario di Roma (mezzanotte vicina)', () => {
    // 23:30 UTC del 09/12 = 00:30 del 10/12 a Roma
    expect(
      calcolaScadenzaVoce(
        'TRASMISSIONE_PERICOLOSO',
        { chiusoIl: new Date('2026-12-09T23:30:00Z') },
        {}
      )
    ).toEqual(new Date('2026-12-15T00:00:00Z'))
  })

  it('registro: termine E0 (fine del mese successivo alla annotazione piu vecchia)', () => {
    expect(
      calcolaScadenzaVoce(
        'TRASMISSIONE_REGISTRO',
        { chiusoIl: CHIUSO_IL, annotazionePiuVecchia: new Date('2026-11-20T10:00:00Z') },
        {}
      )
    ).toEqual(new Date('2026-12-31T00:00:00Z'))
    expect(calcolaScadenzaVoce('TRASMISSIONE_REGISTRO', { chiusoIl: CHIUSO_IL }, {})).toBeNull()
  })

  it.each(['NUMERO_DA_ANNULLARE', 'OPERAZIONE_SOSPESA', 'FIR_DIGITALE_DA_VERIFICARE'] as const)(
    '%s: nessuna scadenza inventata',
    tipo => {
      expect(calcolaScadenzaVoce(tipo, { chiusoIl: CHIUSO_IL }, {})).toBeNull()
    }
  )
})
