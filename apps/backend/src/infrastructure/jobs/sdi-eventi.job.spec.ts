import { SdiEventiJob } from './sdi-eventi.job'

const VUOTO = { elaborati: 0, inAttesa: 0, scartati: 0, errori: 0 }

describe('SdiEventiJob', () => {
  let elenco: jest.Mock
  let giroFatturePassive: jest.Mock
  let tenantConModulo: jest.Mock
  let giroAzienda: jest.Mock
  let job: SdiEventiJob

  beforeEach(() => {
    elenco = jest.fn().mockResolvedValue([{ tenantId: 'a' }, { tenantId: 'b' }])
    giroAzienda = jest.fn().mockResolvedValue(VUOTO)
    giroFatturePassive = jest.fn().mockResolvedValue(VUOTO)
    tenantConModulo = jest.fn(async (ids: string[]) => new Set(ids))
    job = new SdiEventiJob(
      { $queryRaw: elenco } as never,
      { giroAzienda, giroFatturePassive } as never,
      { tenantConModulo } as never
    )
  })

  const sql = (): string => (elenco.mock.calls[0][0] as string[]).join('?')

  it('senza eventi da elaborare non fa nulla (default in produzione)', async () => {
    elenco.mockResolvedValue([])
    const r = await job.eseguiEventi()
    expect(r).toEqual({ aziende: 0, aziendeInErrore: 0, elaborati: 0 })
    expect(giroAzienda).not.toHaveBeenCalled()
  })

  it('elenca solo le aziende con eventi non elaborati e li elabora azienda per azienda', async () => {
    giroAzienda.mockResolvedValue({ ...VUOTO, elaborati: 2 })
    const r = await job.eseguiEventi()
    expect(sql()).toContain('elaborato_il IS NULL')
    expect(sql()).toContain("IS DISTINCT FROM 'FATTURA_RICEVUTA'")
    expect(giroAzienda.mock.calls.map(c => c[0])).toEqual(['a', 'b'])
    expect(r?.elaborati).toBe(4)
  })

  it('un errore su un’azienda non ferma le altre', async () => {
    giroAzienda.mockRejectedValueOnce(new Error('guasto')).mockResolvedValueOnce(VUOTO)
    const r = await job.eseguiEventi()
    expect(giroAzienda).toHaveBeenCalledTimes(2)
    expect(r?.aziendeInErrore).toBe(1)
  })

  it('due giri sovrapposti nello stesso processo: il secondo salta', async () => {
    let sblocca: () => void = () => undefined
    elenco.mockReturnValue(new Promise(r => (sblocca = () => r([]))))
    const primo = job.eseguiEventi()
    expect(await job.eseguiEventi()).toBeNull()
    sblocca()
    await primo
  })

  it('un errore dell’elenco non butta giu il job: restituisce null', async () => {
    elenco.mockRejectedValue(new Error('db'))
    await expect(job.eseguiEventi()).resolves.toBeNull()
  })

  describe('fatture passive', () => {
    it('elenca in ordine casuale le sole aziende con passive e il modulo sdi', async () => {
      tenantConModulo.mockResolvedValue(new Set(['b']))
      giroFatturePassive.mockResolvedValue({ ...VUOTO, elaborati: 1 })

      const r = await job.eseguiFatturePassive()

      expect(sql()).toContain("= 'FATTURA_RICEVUTA'")
      expect(sql()).toContain('random()')
      expect(tenantConModulo).toHaveBeenCalledWith(['a', 'b'], 'sdi')
      expect(giroFatturePassive.mock.calls.map(c => c[0])).toEqual(['b'])
      expect(r).toEqual({ aziende: 1, aziendeInErrore: 0, elaborati: 1 })
      expect(giroAzienda).not.toHaveBeenCalled()
    })

    it('oltre 4 minuti non passa ad altri eventi né ad altre aziende', async () => {
      let adesso = 0
      job.cronometro = () => adesso
      let prima: boolean | undefined
      let dopo: boolean | undefined
      giroFatturePassive.mockImplementation(async (_t, _ora, continua: () => boolean) => {
        adesso = 4 * 60_000 - 1
        prima = continua()
        adesso = 4 * 60_000
        dopo = continua()
        return VUOTO
      })

      await job.eseguiFatturePassive()

      expect([prima, dopo]).toEqual([true, false])
      expect(giroFatturePassive).toHaveBeenCalledTimes(1)
    })

    it('ha un flag suo: un giro lungo non ferma le notifiche, ma non si sovrappone a sé', async () => {
      let sblocca: () => void = () => undefined
      giroFatturePassive.mockReturnValueOnce(new Promise(r => (sblocca = () => r(VUOTO))))
      const lungo = job.eseguiFatturePassive()
      await new Promise(r => setImmediate(r))
      expect(await job.eseguiFatturePassive()).toBeNull()
      expect(await job.eseguiEventi()).not.toBeNull()
      sblocca()
      await lungo
    })

    it('un errore su un’azienda non ferma le altre', async () => {
      giroFatturePassive.mockRejectedValueOnce(new Error('guasto')).mockResolvedValueOnce(VUOTO)
      const r = await job.eseguiFatturePassive()
      expect(giroFatturePassive).toHaveBeenCalledTimes(2)
      expect(r?.aziendeInErrore).toBe(1)
    })
  })
})
