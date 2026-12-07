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

/** Le operazioni LANCIANO se lo store non e' raggiungibile: chi chiama ripiega sulle riletture ritardate. */
export interface IStoreRecuperoVidimazione {
  leggi(tenantId: string, codiceBlocco: string): Promise<MarcatoreRecuperoVidimazione | null>
  salva(
    tenantId: string,
    codiceBlocco: string,
    marcatore: MarcatoreRecuperoVidimazione
  ): Promise<void>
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

  async salva(
    tenantId: string,
    codiceBlocco: string,
    marcatore: MarcatoreRecuperoVidimazione
  ): Promise<void> {
    this.dati.set(chiaveRecuperoVidimazione(tenantId, codiceBlocco), { ...marcatore })
  }

  async rimuovi(tenantId: string, codiceBlocco: string): Promise<void> {
    this.dati.delete(chiaveRecuperoVidimazione(tenantId, codiceBlocco))
  }
}

type ClienteRedisMinimo = Pick<Redis | Cluster, 'get' | 'set' | 'del'>

/** Store su Redis: `SET chiave json EX 48h`, nessuna migration. */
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

  async salva(
    tenantId: string,
    codiceBlocco: string,
    marcatore: MarcatoreRecuperoVidimazione
  ): Promise<void> {
    await this.cliente().set(
      chiaveRecuperoVidimazione(tenantId, codiceBlocco),
      JSON.stringify(marcatore),
      'EX',
      TTL_MARCATORE_RECUPERO_S
    )
  }

  async rimuovi(tenantId: string, codiceBlocco: string): Promise<void> {
    await this.cliente().del(chiaveRecuperoVidimazione(tenantId, codiceBlocco))
  }
}
