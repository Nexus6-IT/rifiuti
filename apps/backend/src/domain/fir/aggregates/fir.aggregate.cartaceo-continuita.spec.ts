import { FIR } from './fir.aggregate'
import { UnitaMisura } from '../value-objects/quantita'
import {
  FirCartaceoContinuitaError,
  verificaFirNonCartaceoContinuita,
} from '../guardia-invio-rentri'

/** K6b (Q2): un FIR emesso in continuita' RENTRI resta cartaceo per sempre, anche a periodo chiuso. */
describe('FIR cartaceo di continuita (K6b)', () => {
  const emesso = (): FIR => {
    const fir = FIR.create({
      produttoreId: 'produttore-1',
      tenantId: 'tenant-1',
      rifiuto: { cerCode: '13 02 05*', quantita: 120, unitaMisura: UnitaMisura.KG },
      trasportatoreId: 'trasportatore-1',
      destinatarioId: 'destinatario-1',
    })
    fir.emetti('FIR-2026-000001', {
      firmatario: 'Mario Rossi',
      timestamp: new Date(),
      certificato: 'firma',
      userId: 'user-1',
      documentHash: 'h1',
      certificateHash: 'h2',
    } as any)
    return fir
  }
  const cartaceo = (fir: FIR): FIR => Object.assign(fir, { _continuitaPeriodoId: 'periodo-1' })

  it('un FIR ordinario non ha periodo e si trasmette', () => {
    const fir = emesso()
    expect(fir.continuitaPeriodoId).toBeNull()
    expect(fir.canSyncToRENTRI()).toBe(true)
    expect(() => verificaFirNonCartaceoContinuita(fir)).not.toThrow()
  })

  it('con un periodo: canSyncToRENTRI falso e avviaTentativoRentri rifiuta', () => {
    const fir = cartaceo(emesso())
    expect(fir.continuitaPeriodoId).toBe('periodo-1')
    expect(fir.canSyncToRENTRI()).toBe(false)
    expect(() => fir.avviaTentativoRentri(new Date())).toThrow('FIR non trasmissibile a RENTRI')
  })

  it('la guardia lancia FirCartaceoContinuitaError col codice e il messaggio italiano, senza id', () => {
    const errore = (() => {
      try {
        verificaFirNonCartaceoContinuita({ id: 'fir-segreto', continuitaPeriodoId: 'p' })
      } catch (e) {
        return e as FirCartaceoContinuitaError
      }
    })()
    expect(errore).toBeInstanceOf(FirCartaceoContinuitaError)
    expect(FirCartaceoContinuitaError.CODICE).toBe('RENTRI_FIR_CARTACEO_CONTINUITA')
    expect(FirCartaceoContinuitaError.MESSAGGIO_UTENTE).toMatch(/cartaceo/i)
    expect(FirCartaceoContinuitaError.MESSAGGIO_UTENTE).toMatch(/continuità/i)
    expect(FirCartaceoContinuitaError.MESSAGGIO_UTENTE).not.toContain('fir-segreto')
  })

  it('I3: il messaggio interno (log, failedReason del job) parla di cartaceo di continuita, mai di FIR importato', () => {
    const e = new FirCartaceoContinuitaError('fir-1')
    expect(e.message).toMatch(/continuità/i)
    expect(e.message).toMatch(/cartaceo/i)
    expect(e.message).not.toMatch(/importato|riconciliazione/i)
    expect(e.name).toBe('FirCartaceoContinuitaError')
  })
})
