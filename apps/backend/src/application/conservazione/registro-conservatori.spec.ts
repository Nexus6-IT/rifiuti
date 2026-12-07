import { ConservatoreNonDisponibileError, RegistroConservatori } from './registro-conservatori'
import { ConservatoreFake } from '../../infrastructure/conservazione/fake/conservatore-fake'

describe('RegistroConservatori', () => {
  const fake = new ConservatoreFake()
  const registro = new RegistroConservatori([fake])

  it('trova il fake fuori produzione', () => {
    expect(registro.trova('fake', 'test')).toBe(fake)
    expect(registro.trova('fake', undefined)).toBe(fake)
  })

  it('rifiuta il fake in produzione', () => {
    expect(() => registro.trova('fake', 'production')).toThrow(ConservatoreNonDisponibileError)
    try {
      registro.trova('fake', 'production')
    } catch (e) {
      expect((e as ConservatoreNonDisponibileError).motivo).toBe('FAKE_IN_PRODUZIONE')
    }
    expect(registro.codiciDisponibili('production')).toEqual([])
    expect(registro.codiciDisponibili('test')).toEqual(['fake'])
  })

  it('aruba e SCONOSCIUTO finche non c e l adattatore', () => {
    try {
      registro.trova('aruba', 'test')
      throw new Error('doveva lanciare')
    } catch (e) {
      expect(e).toBeInstanceOf(ConservatoreNonDisponibileError)
      expect((e as ConservatoreNonDisponibileError).motivo).toBe('SCONOSCIUTO')
    }
  })

  it('codice duplicato: errore', () => {
    expect(() => new RegistroConservatori([fake, new ConservatoreFake()])).toThrow(/duplicato/)
  })
})
