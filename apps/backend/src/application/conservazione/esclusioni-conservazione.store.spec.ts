import {
  EsclusioniConservazioneStore,
  TTL_AVVISATO_SECONDI,
  TTL_CONTEGGI_SECONDI,
} from './esclusioni-conservazione.store'

class RedisFinto {
  readonly dati = new Map<string, { v: string; ttl?: number }>()
  set = jest.fn((k: string, v: string, ttl?: number) => {
    this.dati.set(k, { v, ttl })
    return Promise.resolve()
  })
  get = jest.fn((k: string) => Promise.resolve(this.dati.get(k)?.v ?? null))
  delete = jest.fn((k: string) => {
    this.dati.delete(k)
    return Promise.resolve()
  })
}

describe('EsclusioniConservazioneStore', () => {
  let redis: RedisFinto
  let store: EsclusioniConservazioneStore
  beforeEach(() => {
    redis = new RedisFinto()
    store = new EsclusioniConservazioneStore(redis as never)
  })

  it('salva solo i motivi che interessano, con conteggi positivi e una scadenza', async () => {
    await store.salva('t1', {
      METADATO_MANCANTE: 2,
      GIA_PREPARATO: 9,
      FIR_SENZA_XFIR: 0,
      SHA_NON_CORRISPONDE: 1.9,
    })
    expect(redis.set).toHaveBeenCalledWith(
      'conservazione:esclusioni:t1',
      JSON.stringify({ METADATO_MANCANTE: 2, SHA_NON_CORRISPONDE: 1 }),
      TTL_CONTEGGI_SECONDI
    )
    expect(await store.leggi('t1')).toEqual({ METADATO_MANCANTE: 2, SHA_NON_CORRISPONDE: 1 })
  })

  it('un giro senza esclusioni salva un riepilogo vuoto (serve a chiudere gli avvisi), nessun giro = null', async () => {
    expect(await store.leggi('t1')).toBeNull()
    await store.salva('t1', { GIA_PREPARATO: 3 })
    expect(await store.leggi('t1')).toEqual({})
  })

  it('un valore illeggibile o dal formato inatteso vale «nessun giro»', async () => {
    redis.dati.set('conservazione:esclusioni:t1', { v: 'non-json' })
    expect(await store.leggi('t1')).toBeNull()
    redis.dati.set('conservazione:esclusioni:t1', { v: '[1,2]' })
    expect(await store.leggi('t1')).toBeNull()
  })

  it('le chiavi sono per azienda: un azienda non legge i conteggi di un altra', async () => {
    await store.salva('t1', { METADATO_MANCANTE: 1 })
    expect(await store.leggi('t2')).toBeNull()
  })

  it('il marcatore «gia avvisato a quota N» si scrive, si legge e si cancella', async () => {
    expect(await store.leggiAvvisato('t1', 'FIR_SENZA_XFIR')).toBeNull()
    await store.scriviAvvisato('t1', 'FIR_SENZA_XFIR', 4)
    expect(redis.set).toHaveBeenLastCalledWith(
      'conservazione:esclusioni-avvisate:t1:FIR_SENZA_XFIR',
      '4',
      TTL_AVVISATO_SECONDI
    )
    expect(await store.leggiAvvisato('t1', 'FIR_SENZA_XFIR')).toBe(4)
    await store.scriviAvvisato('t1', 'FIR_SENZA_XFIR', null)
    expect(await store.leggiAvvisato('t1', 'FIR_SENZA_XFIR')).toBeNull()
  })
})
