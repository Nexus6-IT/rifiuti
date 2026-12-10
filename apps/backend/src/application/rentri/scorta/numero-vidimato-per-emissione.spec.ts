import { conNumeroEnte } from './numero-vidimato-per-emissione'

const ente = { numeroFir: 'BCDFG 000001 L', qrCodeBytes: 'cXI=' }

describe('conNumeroEnte: numero e QR sempre in coppia dalla stessa fonte', () => {
  it('senza numero consumato: il FIR esce com e (stessa istanza)', () => {
    const fir = { rentriNumeroFir: null, rentriQrCodeBytes: null }
    expect(conNumeroEnte(fir, undefined)).toBe(fir)
  })

  it('FIR senza numero proprio: numero e QR della vidimazione', () => {
    const r = conNumeroEnte({ rentriNumeroFir: null, rentriQrCodeBytes: null }, ente)
    expect(r).toMatchObject({ rentriNumeroFir: 'BCDFG 000001 L', rentriQrCodeBytes: 'cXI=' })
  })

  it('FIR AUTOMATICA prima del legame: numero consumato e QR; dopo il legame con lo STESSO numero: stessa coppia', () => {
    const prima = conNumeroEnte({ rentriNumeroFir: null, rentriQrCodeBytes: null }, ente)
    const dopo = conNumeroEnte({ rentriNumeroFir: 'BCDFG-000001-L', rentriQrCodeBytes: null }, ente)
    expect(prima.rentriQrCodeBytes).toBe('cXI=')
    expect(dopo).toMatchObject({ rentriNumeroFir: 'BCDFG-000001-L', rentriQrCodeBytes: 'cXI=' })
  })

  it('FIR legato a un numero DIVERSO, senza QR proprio: numero del FIR e nessun QR (mai il QR di un altro numero)', () => {
    const fir = { rentriNumeroFir: 'ZZZZZ 000999 Q', rentriQrCodeBytes: null }
    const r = conNumeroEnte(fir, ente)
    expect(r).toBe(fir)
    expect(r.rentriQrCodeBytes).toBeNull()
  })

  it('RENTRI_NUMERO_FIR_DIVERSO: la scorta non va sul PDF', () => {
    const fir = {
      rentriNumeroFir: null,
      rentriQrCodeBytes: null,
      rentriLastSyncErrorCode: 'RENTRI_NUMERO_FIR_DIVERSO',
    }
    expect(conNumeroEnte(fir, ente)).toBe(fir)
  })

  it('un altro codice di errore di sync non esclude la scorta', () => {
    const r = conNumeroEnte(
      { rentriNumeroFir: null, rentriQrCodeBytes: null, rentriLastSyncErrorCode: 'RENTRI_TIMEOUT' },
      ente
    )
    expect(r.rentriNumeroFir).toBe('BCDFG 000001 L')
  })
})
