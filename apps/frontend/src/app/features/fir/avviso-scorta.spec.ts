import { avvisoScortaDa, EsitoEmissioneConContinuita } from './avviso-scorta'
import { RentriEmissionePossibile } from '../rentri/rentri-blocchi.service'

const esito = (o: Partial<RentriEmissionePossibile> = {}): RentriEmissionePossibile => ({
  possibile: true,
  numeriDisponibili: 20,
  scortaRichiesta: true,
  inEsaurimento: false,
  soglia: null,
  ...o,
})

describe('avvisoScortaDa', () => {
  it('nessun esito (chiamata fallita o non ancora arrivata): nessun avviso', () => {
    expect(avvisoScortaDa(null)).toBeNull()
  })

  it('scorta abbondante: nessun avviso', () => {
    expect(avvisoScortaDa(esito())).toBeNull()
  })

  it('l emissione non consuma scorta (es. MANUALE): nessun avviso, anche con la scorta vuota', () => {
    expect(
      avvisoScortaDa(
        esito({ scortaRichiesta: false, possibile: false, numeriDisponibili: 0, motivo: 'x' })
      )
    ).toBeNull()
  })

  it('scorta vuota: avviso di errore con il motivo del backend e l emissione bloccata', () => {
    const avviso = avvisoScortaDa(
      esito({
        possibile: false,
        numeriDisponibili: 0,
        motivo: 'Nessun numero FIR vidimato disponibile.',
      })
    )

    expect(avviso).toEqual({
      gravita: 'error',
      testo: 'Nessun numero FIR vidimato disponibile.',
    })
  })

  it('scorta vuota senza motivo: testo di ripiego che dice cosa fare', () => {
    const avviso = avvisoScortaDa(esito({ possibile: false, numeriDisponibili: 0 }))

    expect(avviso?.gravita).toBe('error')
    expect(avviso?.testo).toMatch(/vidim/i)
  })

  it('in esaurimento: avviso warn con quanti numeri restano e la soglia, senza bloccare', () => {
    const avviso = avvisoScortaDa(esito({ numeriDisponibili: 3, inEsaurimento: true, soglia: 10 }))

    expect(avviso?.gravita).toBe('warn')
    expect(avviso?.testo).toContain('3')
    expect(avviso?.testo).toContain('10')
  })

  it('un solo numero rimasto: singolare', () => {
    const avviso = avvisoScortaDa(esito({ numeriDisponibili: 1, inEsaurimento: true, soglia: 10 }))
    expect(avviso?.testo).toMatch(/1 numero /)
  })
})

describe('avvisoScortaDa in continuità RENTRI (K10)', () => {
  const inContinuita = (
    o: Partial<EsitoEmissioneConContinuita> = {},
    nonRifornibile = false
  ): EsitoEmissioneConContinuita =>
    ({
      ...esito(),
      ...o,
      continuita: { vidimazioneNonRifornibile: nonRifornibile },
    }) as EsitoEmissioneConContinuita

  it('scorta vuota e ente che non vidima: errore con «non rifornibile»', () => {
    const a = avvisoScortaDa(
      inContinuita({ possibile: false, numeriDisponibili: 0, motivo: 'Nessun numero.' }, true)
    )
    expect(a?.gravita).toBe('error')
    expect(a?.testo).toContain('Nessun numero.')
    expect(a?.testo).toMatch(/non rifornibile/i)
  })

  it('scorta vuota ma ente che vidima: errore col motivo, senza «non rifornibile»', () => {
    const a = avvisoScortaDa(
      inContinuita({ possibile: false, numeriDisponibili: 0, motivo: 'Nessun numero.' }, false)
    )
    expect(a?.gravita).toBe('error')
    expect(a?.testo).not.toMatch(/non rifornibile/i)
  })

  it('numeri rimasti con ente che non vidima: avviso con i numeri rimasti e «non rifornibile»', () => {
    const a = avvisoScortaDa(inContinuita({ numeriDisponibili: 3 }, true))
    expect(a?.gravita).toBe('warn')
    expect(a?.testo).toContain('Restano 3 numeri vidimati')
    expect(a?.testo).toMatch(/non rifornibile/i)
  })

  it('un solo numero rimasto: singolare', () => {
    const a = avvisoScortaDa(inContinuita({ numeriDisponibili: 1 }, true))
    expect(a?.testo).toContain('Resta 1 numero vidimato')
  })

  it('numeri rimasti con ente che vidima: avviso informativo con i numeri rimasti', () => {
    const a = avvisoScortaDa(inContinuita({ numeriDisponibili: 12 }, false))
    expect(a?.gravita).toBe('info')
    expect(a?.testo).toContain('Restano 12 numeri vidimati')
    expect(a?.testo).not.toMatch(/non rifornibile/i)
  })

  it('in continuità ma l emissione non consuma scorta: nessun avviso', () => {
    expect(avvisoScortaDa(inContinuita({ scortaRichiesta: false }, true))).toBeNull()
  })
})
