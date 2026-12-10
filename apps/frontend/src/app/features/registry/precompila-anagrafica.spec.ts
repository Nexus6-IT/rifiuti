import { leggiPrecompila, statoPrecompila } from './precompila-anagrafica'

describe('precompila-anagrafica', () => {
  const valido = {
    ragioneSociale: 'Acme SRL',
    partitaIva: '12345678903',
    codiceFiscale: '',
    indirizzo: 'Via Roma 12, 00100 Roma RM',
    ritorno: '/fir/abc-123',
  }

  it('statoPrecompila costruisce lo stato del router dalla parte del FIR', () => {
    expect(
      statoPrecompila(
        {
          ragioneSociale: 'Acme SRL',
          partitaIva: '12345678903',
          indirizzo: 'Via Roma 12, 00100 Roma RM',
        },
        'abc-123'
      )
    ).toEqual({
      precompila: {
        ragioneSociale: 'Acme SRL',
        partitaIva: '12345678903',
        codiceFiscale: '',
        indirizzo: 'Via Roma 12, 00100 Roma RM',
        ritorno: '/fir/abc-123',
      },
    })
  })

  it('statoPrecompila tollera una parte assente o malformata', () => {
    expect(statoPrecompila(null, 'x').precompila.ragioneSociale).toBe('')
    expect(statoPrecompila({ ragioneSociale: 5, partitaIva: {} } as never, 'x').precompila).toEqual(
      { ragioneSociale: '', partitaIva: '', codiceFiscale: '', ritorno: '/fir/x' }
    )
  })

  it('legge uno stato ben formato', () => {
    expect(leggiPrecompila({ precompila: valido })).toEqual(valido)
  })

  it('ignora lo stato assente, non oggetto o senza la chiave', () => {
    for (const s of [undefined, null, 'x', 42, [], {}, { precompila: null }, { precompila: 'x' }]) {
      expect(leggiPrecompila(s)).toBeNull()
    }
  })

  it('ignora campi di tipo sbagliato o troppo lunghi', () => {
    expect(leggiPrecompila({ precompila: { ...valido, ragioneSociale: 5 } })).toBeNull()
    expect(leggiPrecompila({ precompila: { ...valido, partitaIva: null } })).toBeNull()
    expect(
      leggiPrecompila({ precompila: { ...valido, ragioneSociale: 'x'.repeat(300) } })
    ).toBeNull()
    expect(leggiPrecompila({ precompila: { ...valido, codiceFiscale: 'x'.repeat(40) } })).toBeNull()
  })

  it("l'indirizzo e facoltativo: assente vale stringa vuota", () => {
    const { indirizzo: _i, ...senza } = valido
    expect(leggiPrecompila({ precompila: senza })?.indirizzo).toBe('')
  })

  it('un indirizzo non stringa o troppo lungo si scarta, senza perdere ragione sociale, P.IVA e CF', () => {
    for (const ind of [5, null, 'x'.repeat(400)]) {
      expect(leggiPrecompila({ precompila: { ...valido, indirizzo: ind } })).toEqual({
        ...valido,
        indirizzo: '',
      })
    }
  })

  it('statoPrecompila scarta un indirizzo non stringa o troppo lungo', () => {
    expect(
      statoPrecompila({ indirizzo: 'x'.repeat(400) } as never, 'x').precompila.indirizzo
    ).toBeUndefined()
    expect(statoPrecompila({ indirizzo: 7 } as never, 'x').precompila.indirizzo).toBeUndefined()
  })

  it('il ritorno deve essere un percorso interno di un FIR', () => {
    for (const r of [
      'https://evil.example/fir/1',
      '//evil.example',
      '/produttori',
      '/fir/',
      '/fir/a/b',
      'javascript:alert(1)',
      '/fir/a b',
    ]) {
      expect(leggiPrecompila({ precompila: { ...valido, ritorno: r } })).toBeNull()
    }
  })

  it('senza ritorno la precompilazione vale lo stesso (nessun pulsante «Torna al FIR»)', () => {
    const { ritorno: _r, ...senza } = valido
    expect(leggiPrecompila({ precompila: senza })).toEqual({ ...valido, ritorno: null })
  })
})
