import { LimitatoreUnSecondo } from './limitatore-un-secondo'
import { NominatimAdapter } from './nominatim.adapter'

const INDIRIZZO = {
  via: 'Via dell’Industria',
  civico: '12/A',
  cap: '71121',
  comune: 'Foggia',
  provincia: 'FG',
}

/** `fetch` e' SEMPRE simulato: nessuna chiamata di rete. */
describe('NominatimAdapter', () => {
  const urlPrima = process.env.NOMINATIM_URL
  let fetchFinto: jest.SpyInstance
  let adapter: NominatimAdapter
  let esegui: jest.SpyInstance

  beforeEach(() => {
    delete process.env.NOMINATIM_URL
    fetchFinto = jest.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('non simulata'))
    const limitatore = new LimitatoreUnSecondo()
    esegui = jest.spyOn(limitatore, 'esegui')
    adapter = new NominatimAdapter(limitatore)
  })
  afterEach(() => {
    jest.restoreAllMocks()
    if (urlPrima === undefined) delete process.env.NOMINATIM_URL
    else process.env.NOMINATIM_URL = urlPrima
  })

  const risponde = (corpo: unknown, status = 200) =>
    fetchFinto.mockResolvedValue(new Response(JSON.stringify(corpo), { status }))

  it('URL, parametri, User-Agent e timeout esatti, attraverso il limitatore', async () => {
    const timeout = jest.spyOn(AbortSignal, 'timeout')
    risponde([{ lat: '41.4621', lon: '15.5446', display_name: 'x' }])

    await expect(adapter.geocodifica(INDIRIZZO)).resolves.toEqual({ lat: 41.4621, lon: 15.5446 })

    expect(esegui).toHaveBeenCalledTimes(1)
    expect(fetchFinto).toHaveBeenCalledTimes(1)
    const [url, opzioni] = fetchFinto.mock.calls[0]
    const u = new URL(String(url))
    expect(u.origin + u.pathname).toBe('https://nominatim.openstreetmap.org/search')
    expect([...u.searchParams.entries()]).toEqual([
      ['format', 'jsonv2'],
      ['limit', '1'],
      ['countrycodes', 'it'],
      ['street', '12/A Via dell’Industria'],
      ['postalcode', '71121'],
      ['city', 'Foggia'],
      ['county', 'FG'],
    ])
    expect(opzioni.headers).toEqual({ 'User-Agent': 'WasteFlow-geocodifica/1.0' })
    // Un redirect porterebbe l'indirizzo a un host non previsto.
    expect(opzioni.redirect).toBe('error')
    expect(timeout).toHaveBeenCalledWith(10_000)
    expect(opzioni.signal).toBe(timeout.mock.results[0].value)
  })

  it.each(['SNC', 's.n.c.', '-', 'n.d.'])('civico senza cifre (%s): resta fuori', async civico => {
    risponde([])
    await adapter.geocodifica({ ...INDIRIZZO, civico })
    const u = new URL(String(fetchFinto.mock.calls[0][0]))
    expect(u.searchParams.get('street')).toBe('Via dell’Industria')
  })

  it('NOMINATIM_URL cambia il servizio; vuoto vale il default', async () => {
    process.env.NOMINATIM_URL = 'http://nominatim.test/cerca'
    risponde([])
    await adapter.geocodifica(INDIRIZZO)
    expect(String(fetchFinto.mock.calls[0][0])).toMatch(/^http:\/\/nominatim\.test\/cerca\?format=/)
  })

  it('NOMINATIM_URL vuoto: servizio predefinito', async () => {
    process.env.NOMINATIM_URL = ' '
    risponde([])
    await adapter.geocodifica(INDIRIZZO)
    expect(String(fetchFinto.mock.calls[0][0])).toMatch(
      /^https:\/\/nominatim\.openstreetmap\.org\/search\?/
    )
  })

  it('nessun risultato: null', async () => {
    risponde([])
    await expect(adapter.geocodifica(INDIRIZZO)).resolves.toBeNull()
  })

  it.each([500, 429, 403])('HTTP %p: eccezione senza indirizzo', async status => {
    risponde({ errore: 'Via dell’Industria' }, status)
    await expect(adapter.geocodifica(INDIRIZZO)).rejects.toThrow(`Geocodifica: HTTP ${status}`)
  })

  it.each([
    ['non e un elenco', { ok: true }],
    ['coordinate non numeriche', [{ lat: 'x', lon: '15' }]],
    ['coordinate assenti', [{}]],
    ['fuori limiti', [{ lat: '91', lon: '15' }]],
  ])('risposta non valida (%s): eccezione', async (_n, corpo) => {
    risponde(corpo)
    await expect(adapter.geocodifica(INDIRIZZO)).rejects.toThrow('Geocodifica: risposta non valida')
  })

  it.each([
    [400, true],
    [403, false],
    [429, false],
    [500, false],
    [503, false],
  ])('HTTP %p: dipende dal solo indirizzo = %p', async (status, soloIndirizzo) => {
    risponde({}, status)
    await expect(adapter.geocodifica(INDIRIZZO)).rejects.toMatchObject({ soloIndirizzo })
  })

  it('risposta non valida: dipende dal solo indirizzo; rete e timeout no', async () => {
    risponde([{}])
    await expect(adapter.geocodifica(INDIRIZZO)).rejects.toMatchObject({ soloIndirizzo: true })
    fetchFinto.mockResolvedValue(new Response('<html>'))
    await expect(adapter.geocodifica(INDIRIZZO)).rejects.toMatchObject({
      soloIndirizzo: true,
      message: 'Geocodifica: risposta non valida',
    })
    for (const errore of [new TypeError('rete'), new DOMException('x', 'TimeoutError')]) {
      fetchFinto.mockRejectedValue(errore)
      await expect(adapter.geocodifica(INDIRIZZO)).rejects.toMatchObject({ soloIndirizzo: false })
    }
  }, 15_000)

  it('errore di rete: eccezione senza il messaggio originale', async () => {
    fetchFinto.mockRejectedValue(new TypeError('fetch failed: Via dell’Industria'))
    const errore = await adapter.geocodifica(INDIRIZZO).catch(e => e)
    expect(errore).toBeInstanceOf(Error)
    expect(errore.message).toBe('Geocodifica: richiesta non riuscita (TypeError)')
  })
})
