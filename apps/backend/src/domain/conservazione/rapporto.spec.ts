import { valutaRapporto } from './rapporto'

const attese = [{ nomeFile: 'a.xml', sha256: 'aa' }]

describe('valutaRapporto', () => {
  it('impronte uguali: CONSERVATO, corrisponde, nessun avviso', () => {
    expect(valutaRapporto(attese, { 'a.xml': 'aa' })).toEqual({
      statoFinale: 'CONSERVATO',
      rapportoCorrisponde: true,
      differenze: [],
      eventi: ['RAPPORTO_RICEVUTO'],
      avvisaAdmin: false,
    })
  })

  it('impronte diverse: comunque CONSERVATO, rapporto_corrisponde=false, evento e avviso', () => {
    const r = valutaRapporto(attese, { 'a.xml': 'xx' })
    expect(r.statoFinale).toBe('CONSERVATO')
    expect(r.rapportoCorrisponde).toBe(false)
    expect(r.eventi).toEqual(['RAPPORTO_RICEVUTO', 'RAPPORTO_NON_CORRISPONDENTE'])
    expect(r.avvisaAdmin).toBe(true)
    expect(r.differenze).toHaveLength(1)
  })

  it('documento mancante e in piu: non corrisponde', () => {
    expect(valutaRapporto(attese, {}).rapportoCorrisponde).toBe(false)
    expect(valutaRapporto(attese, { 'a.xml': 'aa', 'b.xml': 'bb' }).rapportoCorrisponde).toBe(false)
  })
})
