import {
  CRON_RIALLINEAMENTO_PREDEFINITO,
  CRON_SONDA_PREDEFINITO,
  CRON_VALUTAZIONE_PREDEFINITO,
  cronRiallineamentoRentri,
  cronSondaRentri,
  cronValutazioneRentri,
} from './rentri-cron-collaudo'

describe('cron del rilevamento e del riallineamento RENTRI (solo collaudo)', () => {
  it('i default sono quelli di produzione: sonda ogni 2 minuti, valutazione ogni minuto, riallineamento ogni 5', () => {
    expect(CRON_SONDA_PREDEFINITO).toBe('0 */2 * * * *')
    expect(CRON_VALUTAZIONE_PREDEFINITO).toBe('30 * * * * *')
    expect(CRON_RIALLINEAMENTO_PREDEFINITO).toBe('0 */5 * * * *')
  })

  it.each([
    ['sonda', cronSondaRentri, CRON_SONDA_PREDEFINITO],
    ['valutazione', cronValutazioneRentri, CRON_VALUTAZIONE_PREDEFINITO],
    ['riallineamento', cronRiallineamentoRentri, CRON_RIALLINEAMENTO_PREDEFINITO],
  ])(
    '%s: senza variabile o con valore non valido resta il default',
    (_nome, leggi, predefinito) => {
      const avvisa = jest.fn()
      expect(leggi(undefined, avvisa)).toBe(predefinito)
      expect(leggi('   ', avvisa)).toBe(predefinito)
      expect(avvisa).not.toHaveBeenCalled()
      for (const v of ['*/5 * * * *', 'ogni minuto', '*/5 * * * * ; rm', '$(x) * * * * *']) {
        expect(leggi(v, avvisa)).toBe(predefinito)
      }
      expect(avvisa).toHaveBeenCalledTimes(4)
    }
  )

  it('un valore valido a sei campi sostituisce il default', () => {
    const avvisa = jest.fn()
    expect(cronSondaRentri(' */5 * * * * * ', avvisa)).toBe('*/5 * * * * *')
    expect(cronValutazioneRentri('*/5 * * * * *', avvisa)).toBe('*/5 * * * * *')
    expect(cronRiallineamentoRentri('*/10 * * * * *', avvisa)).toBe('*/10 * * * * *')
    expect(avvisa).not.toHaveBeenCalled()
  })
})
