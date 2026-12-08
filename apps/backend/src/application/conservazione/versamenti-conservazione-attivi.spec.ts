import { versamentiConservazioneAttivi } from './versamenti-conservazione-attivi'

describe('versamentiConservazioneAttivi', () => {
  const originale = process.env.CONSERVAZIONE_VERSAMENTI_ATTIVI
  afterEach(() => {
    if (originale === undefined) delete process.env.CONSERVAZIONE_VERSAMENTI_ATTIVI
    else process.env.CONSERVAZIONE_VERSAMENTI_ATTIVI = originale
  })

  it('assente: spento (default)', () => {
    delete process.env.CONSERVAZIONE_VERSAMENTI_ATTIVI
    expect(versamentiConservazioneAttivi()).toBe(false)
  })

  it('solo il letterale "true" li accende', () => {
    process.env.CONSERVAZIONE_VERSAMENTI_ATTIVI = 'true'
    expect(versamentiConservazioneAttivi()).toBe(true)
  })

  it.each(['', '1', 'yes', 'TRUE', 'True', ' true', 'true ', 'false', 'on'])(
    '"%s": spento',
    valore => {
      process.env.CONSERVAZIONE_VERSAMENTI_ATTIVI = valore
      expect(versamentiConservazioneAttivi()).toBe(false)
    }
  )

  it('si legge a ogni chiamata (nessuna cache)', () => {
    process.env.CONSERVAZIONE_VERSAMENTI_ATTIVI = 'true'
    expect(versamentiConservazioneAttivi()).toBe(true)
    process.env.CONSERVAZIONE_VERSAMENTI_ATTIVI = 'false'
    expect(versamentiConservazioneAttivi()).toBe(false)
    process.env.CONSERVAZIONE_VERSAMENTI_ATTIVI = 'true'
    expect(versamentiConservazioneAttivi()).toBe(true)
  })
})
