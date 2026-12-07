import { ArchiviaXfirAEsitoFinale, haEsitoFinale } from './archivia-xfir-a-esito-finale'
import { XfirRentriInMemoria } from './xfir-rentri.in-memoria'
import { LimiteRitentativiXfirInMemoria } from './limite-ritentativi-xfir'

describe('ArchiviaXfirAEsitoFinale (FIR in viaggio P9, T3)', () => {
  const logger: any = {
    setContext: jest.fn(),
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  }
  const fir = { id: 'fir-1', tenantId: 't-1' }
  const costruisci = (
    scarica: any,
    archivio = new XfirRentriInMemoria(),
    pausaMs?: number,
    limite?: LimiteRitentativiXfirInMemoria
  ) => new ArchiviaXfirAEsitoFinale(scarica, archivio, logger, pausaMs, limite)
  const versione = (archivio: XfirRentriInMemoria) =>
    archivio.salva('t-1', 'fir-1', {
      numeroFir: 'N',
      contenuto: Buffer.from('PK'),
      sha256: 'h',
      nomeFile: null,
      statoFormulario: 'Accettato',
      origine: 'AUTOMATICO',
    })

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
    const a = costruisci(scarica)
    await a.dopoCambioStato(fir, 'FirmaAccettazione', 'Accettato')
    expect(scarica.execute).toHaveBeenCalledWith({
      firId: 'fir-1',
      tenantId: 't-1',
      origine: 'AUTOMATICO',
    })
  })

  it('anche dopo un respingimento parziale; e da null (primo stato noto) a finale', async () => {
    const scarica = { execute: jest.fn().mockResolvedValue({}) }
    const a = costruisci(scarica)
    await a.dopoCambioStato(fir, 'FirmaAccettazione', 'RespintoAccettatoParzialmente')
    await a.dopoCambioStato(fir, null, 'Accettato')
    expect(scarica.execute).toHaveBeenCalledTimes(2)
  })

  it.each([
    ['stato non finale', 'InserimentoAccettazione', 'FirmaAccettazione'],
    ['stato assente', 'Accettato', null],
  ])('non scarica: %s', async (_n, prima, dopo) => {
    const scarica = { execute: jest.fn() }
    await costruisci(scarica).dopoCambioStato(fir, prima as any, dopo as any)
    expect(scarica.execute).not.toHaveBeenCalled()
  })

  it('un errore del download non si propaga mai (best effort): solo un avviso nel log', async () => {
    const scarica = { execute: jest.fn().mockRejectedValue(new Error('ente giu')) }
    const a = costruisci(scarica)
    await expect(a.dopoCambioStato(fir, 'FirmaAccettazione', 'Accettato')).resolves.toBeUndefined()
    expect(logger.warn).toHaveBeenCalled()
  })

  describe('M2: ritentativo con stato finale e nessuna versione archiviata', () => {
    it('stato gia finale e invariato ma archivio vuoto: scarica', async () => {
      const scarica = { execute: jest.fn().mockResolvedValue({}) }
      await costruisci(scarica).dopoCambioStato(fir, 'Accettato', 'Accettato')
      expect(scarica.execute).toHaveBeenCalledTimes(1)
    })

    it('versione intermedia scaricata a mano (stato non finale): il ritentativo parte lo stesso', async () => {
      const scarica = { execute: jest.fn().mockResolvedValue({}) }
      const archivio = new XfirRentriInMemoria()
      await archivio.salva('t-1', 'fir-1', {
        numeroFir: 'N',
        contenuto: Buffer.from('PK'),
        sha256: 'i',
        nomeFile: null,
        statoFormulario: 'FirmaAccettazione',
        origine: 'MANUALE',
      })
      await costruisci(scarica, archivio).dopoCambioStato(fir, 'Accettato', 'Accettato')
      expect(scarica.execute).toHaveBeenCalledTimes(1)
    })

    it('stato finale invariato con una versione gia archiviata: nessun download', async () => {
      const scarica = { execute: jest.fn() }
      const archivio = new XfirRentriInMemoria()
      await versione(archivio)
      await costruisci(scarica, archivio).dopoCambioStato(fir, 'Accettato', 'Accettato')
      expect(scarica.execute).not.toHaveBeenCalled()
    })

    it('senza tempeste: un solo ritentativo per FIR entro la pausa, di nuovo dopo la pausa', async () => {
      jest.useFakeTimers()
      try {
        const scarica = { execute: jest.fn().mockRejectedValue(new Error('ente giu')) }
        const a = costruisci(scarica, new XfirRentriInMemoria(), 60_000)
        await a.dopoCambioStato(fir, 'Accettato', 'Accettato')
        await a.dopoCambioStato(fir, 'Accettato', 'Accettato')
        await a.dopoCambioStato(fir, 'Accettato', 'Accettato')
        expect(scarica.execute).toHaveBeenCalledTimes(1)
        jest.advanceTimersByTime(61_000)
        await a.dopoCambioStato(fir, 'Accettato', 'Accettato')
        expect(scarica.execute).toHaveBeenCalledTimes(2)
        // Un FIR diverso non e' limitato dal primo.
        await a.dopoCambioStato({ id: 'fir-2', tenantId: 't-1' }, 'Accettato', 'Accettato')
        expect(scarica.execute).toHaveBeenCalledTimes(3)
      } finally {
        jest.useRealTimers()
      }
    })

    it('la transizione verso lo stato finale scarica sempre, anche entro la pausa', async () => {
      const scarica = { execute: jest.fn().mockRejectedValue(new Error('ente giu')) }
      const a = costruisci(scarica)
      await a.dopoCambioStato(fir, 'Accettato', 'Accettato')
      await a.dopoCambioStato(fir, 'FirmaAccettazione', 'Accettato')
      expect(scarica.execute).toHaveBeenCalledTimes(2)
    })

    it('limite condiviso: una seconda istanza sullo stesso limite non ritenta nella pausa', async () => {
      const limite = new LimiteRitentativiXfirInMemoria()
      const scarica = { execute: jest.fn().mockRejectedValue(new Error('ente giu')) }
      const a = costruisci(scarica, new XfirRentriInMemoria(), 60_000, limite)
      const b = costruisci(scarica, new XfirRentriInMemoria(), 60_000, limite)
      await a.dopoCambioStato(fir, 'Accettato', 'Accettato')
      await b.dopoCambioStato(fir, 'Accettato', 'Accettato')
      expect(scarica.execute).toHaveBeenCalledTimes(1)
    })

    it('download riuscito: la voce del limite si cancella (la mappa non cresce)', async () => {
      const limite = new LimiteRitentativiXfirInMemoria()
      const scarica = { execute: jest.fn().mockResolvedValue({}) }
      await costruisci(scarica, new XfirRentriInMemoria(), 60_000, limite).dopoCambioStato(
        fir,
        'Accettato',
        'Accettato'
      )
      expect(limite.dimensione).toBe(0)
    })

    it('download fallito: la voce resta fino alla fine della pausa', async () => {
      const limite = new LimiteRitentativiXfirInMemoria()
      const scarica = { execute: jest.fn().mockRejectedValue(new Error('ente giu')) }
      await costruisci(scarica, new XfirRentriInMemoria(), 60_000, limite).dopoCambioStato(
        fir,
        'Accettato',
        'Accettato'
      )
      expect(limite.dimensione).toBe(1)
    })

    it('versione finale gia archiviata: nessun download e nessuna voce residua', async () => {
      const limite = new LimiteRitentativiXfirInMemoria()
      const archivio = new XfirRentriInMemoria()
      await versione(archivio)
      const scarica = { execute: jest.fn() }
      await costruisci(scarica, archivio, 60_000, limite).dopoCambioStato(
        fir,
        'Accettato',
        'Accettato'
      )
      expect(scarica.execute).not.toHaveBeenCalled()
      expect(limite.dimensione).toBe(0)
    })

    it('un errore dell archivio nel controllo non si propaga', async () => {
      const archivio = new XfirRentriInMemoria()
      archivio.errore = new Error('db giu')
      const scarica = { execute: jest.fn() }
      await expect(
        costruisci(scarica, archivio).dopoCambioStato(fir, 'Accettato', 'Accettato')
      ).resolves.toBeUndefined()
      expect(scarica.execute).not.toHaveBeenCalled()
      expect(logger.warn).toHaveBeenCalled()
    })
  })

  describe('M1: avvia non fa attendere chi chiama', () => {
    it('ritorna subito anche con il download lento, che prosegue in coda', async () => {
      let finisci!: () => void
      const lento = new Promise<void>(r => (finisci = r))
      const scarica = { execute: jest.fn().mockReturnValue(lento) }
      const a = costruisci(scarica)
      const esito = a.avvia(fir, 'FirmaAccettazione', 'Accettato')
      expect(esito).toBeUndefined()
      await new Promise(r => setImmediate(r))
      expect(scarica.execute).toHaveBeenCalledTimes(1)
      finisci()
    })

    it('un fallimento del download non esce come promessa rifiutata: solo un avviso senza dati personali', async () => {
      const scarica = { execute: jest.fn().mockRejectedValue(new Error('ente giu')) }
      costruisci(scarica).avvia(fir, 'FirmaAccettazione', 'Accettato')
      await new Promise(r => setImmediate(r))
      expect(logger.warn).toHaveBeenCalled()
    })
  })
})
