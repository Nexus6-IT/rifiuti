import type { Cluster, Redis } from 'ioredis'

/**
 * «Recupero da fare» dopo un esito incerto della vidimazione: i numeri richiesti all'ente di cui non si e' avuto
 * l'esito (polling scaduto, 5xx dopo l'accettazione) possono comparire nell'elenco dell'ente DOPO la lettura
 * immediata a fine lotto (la vidimazione e' asincrona). Il marcatore, per tenant e blocco, conserva la finestra e i
 * limiti del lotto, perche' il prossimo giro del cron riprenda il recupero con le stesse regole.
 */
export interface MarcatoreRecuperoVidimazione {
  /** Inizio del lotto (ms): i numeri richiesti prima, meno la tolleranza degli orologi, non sono suoi. */
  inizioLotto: number
  /** Massimo progressivo locale PRIMA del lotto (`null`: nessun numero in locale per il blocco). */
  massimoPrima: number | null
  /** Quanti numeri restano da ritrovare: tetto di adozione (mai piu' degli esiti incerti). */
  rimanenti: number
  /** Quando e' nato il marcatore (ms): oltre 24 ore si rinuncia. */
  creatoIl: number
}

/** Oltre questa eta' un recupero ancora irrisolto si abbandona (con un avviso). */
export const ETA_MASSIMA_RECUPERO_MS = 24 * 60 * 60 * 1000

/** TTL del marcatore su Redis: largamente sopra {@link ETA_MASSIMA_RECUPERO_MS}, e' solo una rete di sicurezza. */
export const TTL_MARCATORE_RECUPERO_S = 48 * 60 * 60

/**
 * Le operazioni LANCIANO se lo store non e' raggiungibile: chi chiama ripiega sulle riletture ritardate.
 *
 * Unione e consumo sono ATOMICI (due `execute` sullo stesso blocco possono intrecciarsi: cron e `POST /scorta/vidima`,
 * o due giri sovrapposti): non c'e' un «leggi, modifica, scrivi» lato chiamante, quindi un marcatore gia' risolto non
 * riappare e il contributo di un lotto concorrente non si perde.
 */
export interface IStoreRecuperoVidimazione {
  leggi(tenantId: string, codiceBlocco: string): Promise<MarcatoreRecuperoVidimazione | null>
  /** Unisce il marcatore a quello aperto (finestra piu' larga, limiti sommati) o lo crea. */
  aggiungi(
    tenantId: string,
    codiceBlocco: string,
    marcatore: MarcatoreRecuperoVidimazione
  ): Promise<void>
  /** Scala `quanti` dai rimanenti; a zero o meno cancella. Su un marcatore assente non fa nulla (non lo ricrea). */
  sottrai(tenantId: string, codiceBlocco: string, quanti: number): Promise<void>
  /** Cancellazione incondizionata (manutenzione e test). */
  rimuovi(tenantId: string, codiceBlocco: string): Promise<void>
}

/** Opzioni del recupero (i test accorciano le attese e iniettano lo store). */
export interface OpzioniRecuperoVidimazione {
  /** `undefined`: Redis se disponibile; `null`: nessuno store (solo riletture ritardate). */
  store?: IStoreRecuperoVidimazione | null
  /** Attesa fra le riletture ritardate, usate se lo store non e' disponibile (default 60 s). */
  attesaMs?: number
  /** Numero di riletture ritardate (default 3). */
  tentativi?: number
}

export const OPZIONI_RECUPERO_VIDIMAZIONE = Symbol('OPZIONI_RECUPERO_VIDIMAZIONE')

export function chiaveRecuperoVidimazione(tenantId: string, codiceBlocco: string): string {
  return `rentri:vidimazione-recupero:${tenantId}:${codiceBlocco}`
}

/** Unisce un marcatore nuovo a uno ancora aperto: finestra piu' larga, limiti sommati. */
export function unisciMarcatori(
  esistente: MarcatoreRecuperoVidimazione | null,
  nuovo: MarcatoreRecuperoVidimazione
): MarcatoreRecuperoVidimazione {
  if (!esistente) return nuovo
  return {
    inizioLotto: Math.min(esistente.inizioLotto, nuovo.inizioLotto),
    massimoPrima:
      esistente.massimoPrima === null || nuovo.massimoPrima === null
        ? null
        : Math.min(esistente.massimoPrima, nuovo.massimoPrima),
    rimanenti: esistente.rimanenti + nuovo.rimanenti,
    creatoIl: Math.min(esistente.creatoIl, nuovo.creatoIl),
  }
}

/** Implementazione in memoria: per i test (e come doppio dello store Redis). */
export class StoreRecuperoVidimazioneInMemoria implements IStoreRecuperoVidimazione {
  private readonly dati = new Map<string, MarcatoreRecuperoVidimazione>()

  async leggi(
    tenantId: string,
    codiceBlocco: string
  ): Promise<MarcatoreRecuperoVidimazione | null> {
    const m = this.dati.get(chiaveRecuperoVidimazione(tenantId, codiceBlocco))
    return m ? { ...m } : null
  }

  async aggiungi(
    tenantId: string,
    codiceBlocco: string,
    marcatore: MarcatoreRecuperoVidimazione
  ): Promise<void> {
    const chiave = chiaveRecuperoVidimazione(tenantId, codiceBlocco)
    this.dati.set(chiave, unisciMarcatori(this.dati.get(chiave) ?? null, marcatore))
  }

  async sottrai(tenantId: string, codiceBlocco: string, quanti: number): Promise<void> {
    const chiave = chiaveRecuperoVidimazione(tenantId, codiceBlocco)
    const m = this.dati.get(chiave)
    if (!m) return
    const rimanenti = m.rimanenti - quanti
    if (rimanenti <= 0) this.dati.delete(chiave)
    else this.dati.set(chiave, { ...m, rimanenti })
  }

  async rimuovi(tenantId: string, codiceBlocco: string): Promise<void> {
    this.dati.delete(chiaveRecuperoVidimazione(tenantId, codiceBlocco))
  }
}

type ClienteRedisMinimo = Pick<Redis | Cluster, 'get' | 'del' | 'eval'>

/**
 * Unione atomica. KEYS[1] = chiave; ARGV[1] = marcatore nuovo (JSON), ARGV[2] = TTL in secondi.
 * Stessa regola di {@link unisciMarcatori}: `inizioLotto` e `creatoIl` il minimo, `massimoPrima` il minimo con `null`
 * (blocco vuoto) che prevale, `rimanenti` la somma.
 */
const LUA_AGGIUNGI = `
local nuovo = cjson.decode(ARGV[1])
local grezzo = redis.call('GET', KEYS[1])
if grezzo then
  local es = cjson.decode(grezzo)
  nuovo.inizioLotto = math.min(es.inizioLotto, nuovo.inizioLotto)
  nuovo.creatoIl = math.min(es.creatoIl, nuovo.creatoIl)
  nuovo.rimanenti = es.rimanenti + nuovo.rimanenti
  if es.massimoPrima == cjson.null or nuovo.massimoPrima == cjson.null then
    nuovo.massimoPrima = cjson.null
  else
    nuovo.massimoPrima = math.min(es.massimoPrima, nuovo.massimoPrima)
  end
end
redis.call('SET', KEYS[1], cjson.encode(nuovo), 'EX', tonumber(ARGV[2]))
return nuovo.rimanenti
`

/** Consumo atomico. ARGV[1] = quanti; il TTL residuo si conserva; a zero o meno cancella; assente = nulla. */
const LUA_SOTTRAI = `
local grezzo = redis.call('GET', KEYS[1])
if not grezzo then return -1 end
local m = cjson.decode(grezzo)
m.rimanenti = m.rimanenti - tonumber(ARGV[1])
if m.rimanenti <= 0 then
  redis.call('DEL', KEYS[1])
  return 0
end
local ttl = redis.call('PTTL', KEYS[1])
if ttl > 0 then
  redis.call('SET', KEYS[1], cjson.encode(m), 'PX', ttl)
else
  redis.call('SET', KEYS[1], cjson.encode(m), 'EX', tonumber(ARGV[2]))
end
return m.rimanenti
`

/** Store su Redis: marcatore JSON con TTL di 48 ore, unione e consumo con script Lua (atomici). Nessuna migration. */
export class StoreRecuperoVidimazioneRedis implements IStoreRecuperoVidimazione {
  constructor(private readonly cliente: () => ClienteRedisMinimo) {}

  async leggi(
    tenantId: string,
    codiceBlocco: string
  ): Promise<MarcatoreRecuperoVidimazione | null> {
    const grezzo = await this.cliente().get(chiaveRecuperoVidimazione(tenantId, codiceBlocco))
    if (!grezzo) return null
    const m = JSON.parse(grezzo) as Partial<MarcatoreRecuperoVidimazione>
    if (
      typeof m.inizioLotto !== 'number' ||
      typeof m.rimanenti !== 'number' ||
      typeof m.creatoIl !== 'number' ||
      (m.massimoPrima !== null && typeof m.massimoPrima !== 'number')
    ) {
      return null
    }
    return {
      inizioLotto: m.inizioLotto,
      massimoPrima: m.massimoPrima,
      rimanenti: m.rimanenti,
      creatoIl: m.creatoIl,
    }
  }

  async aggiungi(
    tenantId: string,
    codiceBlocco: string,
    marcatore: MarcatoreRecuperoVidimazione
  ): Promise<void> {
    await this.cliente().eval(
      LUA_AGGIUNGI,
      1,
      chiaveRecuperoVidimazione(tenantId, codiceBlocco),
      JSON.stringify(marcatore),
      String(TTL_MARCATORE_RECUPERO_S)
    )
  }

  async sottrai(tenantId: string, codiceBlocco: string, quanti: number): Promise<void> {
    await this.cliente().eval(
      LUA_SOTTRAI,
      1,
      chiaveRecuperoVidimazione(tenantId, codiceBlocco),
      String(quanti),
      String(TTL_MARCATORE_RECUPERO_S)
    )
  }

  async rimuovi(tenantId: string, codiceBlocco: string): Promise<void> {
    await this.cliente().del(chiaveRecuperoVidimazione(tenantId, codiceBlocco))
  }
}
