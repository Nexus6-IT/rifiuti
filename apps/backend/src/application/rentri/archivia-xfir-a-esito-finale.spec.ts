import { ArchiviaXfirAEsitoFinale, haEsitoFinale } from './archivia-xfir-a-esito-finale'

describe('ArchiviaXfirAEsitoFinale (FIR in viaggio P9, T3)', () => {
  const logger: any = {
    setContext: jest.fn(),
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  }
  const fir = { id: 'fir-1', tenantId: 't-1' }

  it('haEsitoFinale: solo Accettato e RespintoAccettatoParzialmente', () => {
    expect(haEsitoFinale('Accettato')).toBe(true)
    expect(haEsitoFinale('RespintoAccettatoParzialmente')).toBe(true)
    for (const s of [
      'InserimentoAccettazione',
      'Annullato',
      'FirmaAccettazione',
      null,
      undefined,
    ]) {
      expect(haEsitoFinale(s)).toBe(false)
    }
  })

  it('scarica l xFIR (origine AUTOMATICO) quando lo stato diventa finale', async () => {
    const scarica = { execute: jest.fn().mockResolvedValue({}) }
    const a = new ArchiviaXfirAEsitoFinale(scarica as any, logger)
    await a.dopoCambioStato(fir, 'FirmaAccettazione', 'Accettato')
    expect(scarica.execute).toHaveBeenCalledWith({
      firId: 'fir-1',
      tenantId: 't-1',
      origine: 'AUTOMATICO',
    })
  })

  it('anche dopo un respingimento parziale; e da null (primo stato noto) a finale', async () => {
    const scarica = { execute: jest.fn().mockResolvedValue({}) }
    const a = new ArchiviaXfirAEsitoFinale(scarica as any, logger)
    await a.dopoCambioStato(fir, 'FirmaAccettazione', 'RespintoAccettatoParzialmente')
    await a.dopoCambioStato(fir, null, 'Accettato')
    expect(scarica.execute).toHaveBeenCalledTimes(2)
  })

  it.each([
    ['stato gia finale e invariato', 'Accettato', 'Accettato'],
    ['stato non finale', 'InserimentoAccettazione', 'FirmaAccettazione'],
    ['stato assente', 'Accettato', null],
  ])('non scarica: %s', async (_n, prima, dopo) => {
    const scarica = { execute: jest.fn() }
    await new ArchiviaXfirAEsitoFinale(scarica as any, logger).dopoCambioStato(
      fir,
      prima as any,
      dopo as any
    )
    expect(scarica.execute).not.toHaveBeenCalled()
  })

  it('un errore del download non si propaga mai (best effort): solo un avviso nel log', async () => {
    const scarica = { execute: jest.fn().mockRejectedValue(new Error('ente giu')) }
    const a = new ArchiviaXfirAEsitoFinale(scarica as any, logger)
    await expect(a.dopoCambioStato(fir, 'FirmaAccettazione', 'Accettato')).resolves.toBeUndefined()
    expect(logger.warn).toHaveBeenCalled()
  })
})
