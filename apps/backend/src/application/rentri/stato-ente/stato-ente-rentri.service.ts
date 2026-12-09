import { Injectable, Logger } from '@nestjs/common'
import {
  SERVIZI_RENTRI,
  serviziCheProponganoContinuita,
  type FonteStato,
  type ServizioRentri,
  type StatoEnte,
} from '../../../domain/rentri/continuita/codici'
import { leggiSoglie, type Soglie } from '../../../domain/rentri/continuita/soglie'
import {
  valutaStatoEnte,
  type FinestraEsiti,
  type RisultatoValutazione,
  type SondeRecenti,
  type StatoPrecedente,
} from '../../../domain/rentri/continuita/valuta-stato-ente'
import { DisponibilitaRentriService } from '../../../infrastructure/rentri/disponibilita/disponibilita-rentri.service'
import {
  RentriStatusClient,
  esitoSonda,
  sanificaMessaggioEnte,
  sondaEnteAttiva,
} from '../../../infrastructure/rentri/rentri-status.client'
import { segnalaErroreJob } from '../../../core/monitoring/segnala-errore-job'
import { AvvisiStatoEnteService } from './avvisi-stato-ente.service'
import { EventiStatoEnteRepository, type EventoStatoEnte } from './eventi-stato-ente.repository'
import { SONDA_VUOTA, StatoEnteRedis, type SondaLetta } from './stato-ente.redis'

/** Una sonda ogni 2 minuti: oltre 3 intervalli senza una sonda valutabile, la sonda non conta piu'. */
export const INTERVALLO_SONDA_MS = 120_000
export const VALIDITA_SONDA_MS = 3 * INTERVALLO_SONDA_MS
const TTL_LOCK_VALUTAZIONE_MS = 50_000
const TTL_LOCK_SONDA_MS = 100_000

export interface EsitoSondaGiro {
  sondati: number
  errori: number
}

export interface EsitoValutazione {
  /** Servizi valutati senza errori. */
  valutati: number
  /** Servizi saltati (errore, esito incerto): si riprovano al giro dopo. */
  saltati: number
  transizioni: Array<{ servizio: ServizioRentri; da: StatoEnte; a: StatoEnte }>
}

export interface StatoServizioVista {
  servizio: ServizioRentri
  stato: StatoEnte
  /** Da quando si trova in questo stato; `null` se mai valutato. */
  dal: string | null
  /** Istante dell'ultima sonda (anche non valutabile); `null` se la sonda non ha mai girato. */
  ultimoEsitoIl: string | null
  /** Testo dell'ente (avvisi), sanificato. */
  messaggioEnte: string | null
  /** Manutenzioni annunciate dall'ente (`planned_notices` dell'ultima sonda). */
  manutenzioni: string[]
  /** Il servizio e' giu' e fra quelli che rendono proponibile la continuita'. */
  continuitaConsigliata: boolean
}

export interface StatoEnteVista {
  servizi: StatoServizioVista[]
  continuitaConsigliata: boolean
  aggiornatoIl: string
}

/**
 * Stato dell'ente per servizio (K5): unisce la finestra passiva di K4 e la sonda, valuta con la logica
 * di dominio di K0, scrive lo stato in Redis (K4) e ogni transizione nello storico durevole.
 *
 * Invarianti:
 * - lo storico (`rentri_stato_ente_eventi`) e' la verita' durevole; Redis e' la copia veloce. Se le due
 *   divergono (scrittura Redis arrivata in ritardo dopo un timeout, evento non scritto) la valutazione
 *   registra l'evento mancante («riconciliazione») prima di valutare;
 * - un errore o un timeout di `finestra` o `scriviStato` e' un ESITO INCERTO: nessuna transizione, log,
 *   si riprova al giro dopo. Un `scriviStato` andato in timeout puo' essere applicato piu' tardi (offline
 *   queue di ioredis): e' idempotente, e la riconciliazione registra l'evento al giro successivo;
 * - un disservizio DICHIARATO da un SUPER_ADMIN resta fino a una dichiarazione contraria: la valutazione
 *   automatica non lo scioglie;
 * - un solo giro alla volta fra le istanze (lock Redis): un solo evento per transizione.
 */
@Injectable()
export class StatoEnteRentriService {
  private readonly logger = new Logger(StatoEnteRentriService.name)
  private readonly avvisiVisti = new Set<string>()
  /** Avvisi non consegnati (errore su un'azienda): si ripetono ai giri successivi, sono idempotenti. */
  private readonly avvisiDaRiprovare = new Map<string, EventoStatoEnte>()
  /** Sostituibile nei test. */
  orologio: () => Date = () => new Date()

  constructor(
    private readonly disponibilita: DisponibilitaRentriService,
    private readonly redis: StatoEnteRedis,
    private readonly eventi: EventiStatoEnteRepository,
    private readonly avvisi: AvvisiStatoEnteService,
    private readonly status: RentriStatusClient
  ) {}

  private soglie(): Soglie {
    return leggiSoglie(process.env, messaggio => {
      if (this.avvisiVisti.has(messaggio)) return
      this.avvisiVisti.add(messaggio)
      this.logger.warn(messaggio)
    })
  }

  // ---------------------------------------------------------------- sonda

  /**
   * Un giro di sonda: UN `GET /status` per servizio. Spenta di default: senza `RENTRI_SONDA_ENTE_ATTIVA=true`
   * non esce nessuna chiamata e ritorna `null`. Con un altro giro gia' in corso (altra istanza) ritorna `null`.
   */
  async eseguiSonda(): Promise<EsitoSondaGiro | null> {
    if (!sondaEnteAttiva(process.env.RENTRI_SONDA_ENTE_ATTIVA)) return null
    const token = await this.prendiLock('sonda', TTL_LOCK_SONDA_MS)
    if (!token) return null
    try {
      const soglie = this.soglie()
      const esito: EsitoSondaGiro = { sondati: 0, errori: 0 }
      for (const servizio of SERVIZI_RENTRI) {
        try {
          const grezzo = await this.status.leggi(servizio)
          const e = esitoSonda(grezzo, soglie.latenzaLentaMs)
          await this.redis.registraSonda(servizio, {
            esito: e.esito,
            ora: this.orologio().getTime(),
            warnings: e.warnings,
            planned: e.planned,
          })
          esito.sondati++
        } catch (errore: unknown) {
          esito.errori++
          this.logger.warn(
            `Sonda ${servizio}: giro saltato (${errore instanceof Error ? errore.message : errore})`
          )
        }
      }
      return esito
    } finally {
      await this.redis.rilasciaLock('sonda', token)
    }
  }

  // ---------------------------------------------------------- valutazione

  /** Un giro di valutazione per tutti i servizi. `null` se un'altra istanza ha gia' il giro o Redis non risponde. */
  async valuta(): Promise<EsitoValutazione | null> {
    const token = await this.prendiLock('valutazione', TTL_LOCK_VALUTAZIONE_MS)
    if (!token) return null
    try {
      const ora = this.orologio()
      const soglie = this.soglie()
      const esito: EsitoValutazione = { valutati: 0, saltati: 0, transizioni: [] }
      const stati = new Map<ServizioRentri, StatoEnte>()
      for (const servizio of SERVIZI_RENTRI) {
        try {
          const r = await this.valutaServizio(servizio, ora, soglie)
          stati.set(servizio, r.stato)
          esito.valutati++
          if (r.transizione) {
            esito.transizioni.push({ servizio, da: r.transizione.da, a: r.transizione.a })
          }
        } catch (errore: unknown) {
          esito.saltati++
          this.logger.warn(
            `Stato ente ${servizio}: giro saltato, esito incerto, si riprova al prossimo ` +
              `(${errore instanceof Error ? errore.message : errore})`
          )
          segnalaErroreJob('valutaStatoEnte', errore, { servizio })
        }
      }
      await this.ripetiAvvisi()
      await this.promemoria(ora, stati)
      return esito
    } finally {
      await this.redis.rilasciaLock('valutazione', token)
    }
  }

  /**
   * Esegue `fn` con il lock della valutazione (stesso dei giri automatici): le dichiarazioni dei SUPER_ADMIN
   * non si accavallano a una valutazione in corso. `null` se il lock e' di un altro.
   */
  async conLockValutazione<T>(fn: () => Promise<T>): Promise<T | null> {
    const token = await this.prendiLock('valutazione', TTL_LOCK_VALUTAZIONE_MS)
    if (!token) return null
    try {
      return await fn()
    } finally {
      await this.redis.rilasciaLock('valutazione', token)
    }
  }

  private async prendiLock(giro: string, ttlMs: number): Promise<string | null> {
    try {
      return await this.redis.acquisisciLock(giro, ttlMs)
    } catch (errore: unknown) {
      this.logger.warn(
        `Stato ente: lock ${giro} non ottenuto, giro saltato (${errore instanceof Error ? errore.message : errore})`
      )
      return null
    }
  }

  private async valutaServizio(
    servizio: ServizioRentri,
    ora: Date,
    soglie: Soglie
  ): Promise<{ stato: StatoEnte; transizione: { da: StatoEnte; a: StatoEnte } | null }> {
    // Prima la finestra: se Redis e' giu' propaga l'errore e il servizio si salta (esito incerto).
    const finestra = await this.disponibilita.finestra(servizio, ora)
    const ultimo = await this.eventi.ultimoPerServizio(servizio)
    const corrente = await this.disponibilita.leggiStato(servizio)

    let statoDurevole: StatoEnte = ultimo?.statoA ?? 'SCONOSCIUTO'
    let precedente: StatoPrecedente
    if (corrente.dal !== null) {
      // Redis ha uno stato scritto: se lo storico non lo conosce, registra l'evento mancante.
      if (corrente.stato !== statoDurevole) {
        const mancante = await this.eventi.inserisci({
          servizio,
          statoDa: statoDurevole,
          statoA: corrente.stato,
          fonte: 'PASSIVO',
          riepilogo: { riconciliato: true },
          createdAt: corrente.dal,
        })
        this.logger.warn(
          `Stato ente ${servizio}: storico riallineato a Redis (${statoDurevole} -> ${corrente.stato})`
        )
        await this.avvisaSeNonDisponibile(mancante)
        statoDurevole = corrente.stato
      }
      precedente = { stato: corrente.stato, dal: corrente.dal }
    } else if (ultimo) {
      // Redis senza stato (svuotato) ma lo storico lo conosce: vale lo storico, e Redis si ripristina
      // (altrimenti K7/K8b leggerebbero SCONOSCIUTO con l'ente giu'). Se la scrittura fallisce: esito incerto.
      await this.disponibilita.scriviStato(servizio, ultimo.statoA, ultimo.createdAt)
      precedente = { stato: ultimo.statoA, dal: ultimo.createdAt }
    } else {
      precedente = { stato: 'SCONOSCIUTO', dal: ora }
    }

    // Disservizio dichiarato da un SUPER_ADMIN: resta finche' non lo si dichiara chiuso.
    if (ultimo?.fonte === 'DICHIARAZIONE' && precedente.stato === 'NON_DISPONIBILE') {
      return { stato: precedente.stato, transizione: null }
    }

    const sonda = await this.redis.leggiSonda(servizio).catch(errore => {
      // Senza i dati della sonda si valuta col solo passivo: lo stesso di sonda spenta.
      this.logger.warn(
        `Sonda ${servizio} illeggibile (${errore instanceof Error ? errore.message : errore})`
      )
      return { ...SONDA_VUOTA }
    })
    const sonde = this.sondeRecenti(sonda, ora)
    const r = valutaStatoEnte(precedente, finestra, sonde, ora, soglie)
    if (!r.cambiato) return { stato: precedente.stato, transizione: null }

    // Esito incerto: se scriviStato rifiuta (o scade) non si registra nessuna transizione.
    // TODO(K7): quando `scriviStato` avra' il 4o argomento opzionale `precedente`, passare qui `precedente.stato`
    // (accordo del coordinatore; dopo il merge di K7 in feat/pila-8). Non si tocca `disponibilita-rentri.service.ts`.
    await this.disponibilita.scriviStato(servizio, r.stato, r.dal)
    const evento = await this.eventi.inserisci({
      servizio,
      statoDa: statoDurevole,
      statoA: r.stato,
      fonte: this.fonte(r, finestra, sonde, soglie, precedente),
      riepilogo: this.riepilogo(r, finestra, sonde),
      messaggioEnte: this.messaggioEnte(sonda),
      createdAt: ora,
    })
    this.logger.log(
      `Stato ente ${servizio}: ${statoDurevole} -> ${r.stato} (${r.motivo}, fonte ${evento.fonte})`
    )
    await this.avvisaSeNonDisponibile(evento)
    return { stato: r.stato, transizione: { da: statoDurevole, a: r.stato } }
  }

  private sondeRecenti(s: SondaLetta, ora: Date): SondeRecenti {
    const attiva =
      sondaEnteAttiva(process.env.RENTRI_SONDA_ENTE_ATTIVA) &&
      s.ultimaValidaMs !== null &&
      ora.getTime() - s.ultimaValidaMs <= VALIDITA_SONDA_MS
    return {
      attiva,
      fallitiConsecutivi: attiva ? s.fallitiConsecutivi : 0,
      okConsecutivi: attiva ? s.okConsecutivi : 0,
      warning: attiva && s.warning,
    }
  }

  /** `SONDA` se la transizione l'ha decisa la sonda (non il traffico delle aziende), altrimenti `PASSIVO`. */
  private fonte(
    r: RisultatoValutazione,
    finestra: FinestraEsiti,
    sonde: SondeRecenti,
    soglie: Soglie,
    precedente: StatoPrecedente
  ): FonteStato {
    switch (r.motivo) {
      case 'SONDE_FALLITE':
      case 'SONDA_WARNING':
        return 'SONDA'
      case 'RIPRESA':
        return sonde.attiva &&
          sonde.okConsecutivi >= soglie.sondeOk &&
          finestra.okConsecutivi < soglie.esitiOkRipresa
          ? 'SONDA'
          : 'PASSIVO'
      case 'PRIMO_ESITO_OK':
        return finestra.ok === 0 ? 'SONDA' : 'PASSIVO'
      case 'NUOVO_INDISPONIBILE': {
        const passivo =
          finestra.ultimoIndisponibileIl !== null &&
          finestra.ultimoIndisponibileIl.getTime() > precedente.dal.getTime()
        return passivo ? 'PASSIVO' : 'SONDA'
      }
      default:
        return 'PASSIVO'
    }
  }

  /** Conteggi della finestra e della sonda: nessun id di azienda (la tabella e' globale). */
  private riepilogo(
    r: RisultatoValutazione,
    f: FinestraEsiti,
    s: SondeRecenti
  ): Record<string, unknown> {
    return {
      motivo: r.motivo,
      finestra: {
        totale: f.totale,
        ok: f.ok,
        lenti: f.lenti,
        indisponibili: f.indisponibili,
        aziendeConIndisponibili: f.aziendeConIndisponibili,
        okConsecutivi: f.okConsecutivi,
        quotaIndisponibile: f.totale > 0 ? Number((f.indisponibili / f.totale).toFixed(3)) : 0,
      },
      sonda: {
        attiva: s.attiva,
        fallitiConsecutivi: s.fallitiConsecutivi,
        okConsecutivi: s.okConsecutivi,
        warning: s.warning,
      },
    }
  }

  private messaggioEnte(s: SondaLetta): string | null {
    const testi = [...s.warnings, ...s.planned].map(sanificaMessaggioEnte).filter(Boolean)
    return testi.length > 0 ? testi.join(' | ').slice(0, 500) : null
  }

  // --------------------------------------------------------------- avvisi

  /** Avvisa gli ADMIN di una transizione a NON_DISPONIBILE; un errore non si propaga, si riprova ai giri dopo. */
  async avvisaSeNonDisponibile(evento: EventoStatoEnte): Promise<void> {
    if (evento.statoA !== 'NON_DISPONIBILE') return
    try {
      await this.avvisi.avvisaNonDisponibile(evento)
      this.avvisiDaRiprovare.delete(evento.id)
    } catch (errore: unknown) {
      this.avvisiDaRiprovare.set(evento.id, evento)
      this.logger.error(
        `Avvisi dell'evento ${evento.id} non consegnati a tutte le aziende, si riprova`,
        errore instanceof Error ? errore.stack : undefined
      )
    }
  }

  private async ripetiAvvisi(): Promise<void> {
    for (const evento of [...this.avvisiDaRiprovare.values()]) {
      await this.avvisaSeNonDisponibile(evento)
    }
  }

  /** Promemoria a 24 h (§3.5): solo se tutti i servizi che propongono la continuita' sono OPERATIVO. */
  private async promemoria(ora: Date, stati: Map<ServizioRentri, StatoEnte>): Promise<void> {
    const rilevanti = serviziCheProponganoContinuita()
    if (!rilevanti.every(s => stati.get(s) === 'OPERATIVO')) return
    try {
      await this.avvisi.promemoriaContinuita(ora)
    } catch (errore: unknown) {
      this.logger.error(
        'Promemoria continuità non consegnato, si riprova',
        errore instanceof Error ? errore.stack : undefined
      )
    }
  }

  // -------------------------------------------------------------- lettura

  /** Stato per servizio per `GET /rentri/stato-ente`: solo dati gia' raccolti, nessuna chiamata all'ente. */
  async leggi(): Promise<StatoEnteVista> {
    const ora = this.orologio()
    const propongono = new Set<ServizioRentri>(serviziCheProponganoContinuita())
    const servizi = await Promise.all(
      SERVIZI_RENTRI.map(async (servizio): Promise<StatoServizioVista> => {
        const stato = await this.disponibilita.leggiStato(servizio)
        const sonda = await this.redis.leggiSonda(servizio).catch(() => ({ ...SONDA_VUOTA }))
        return {
          servizio,
          stato: stato.stato,
          dal: stato.dal ? stato.dal.toISOString() : null,
          ultimoEsitoIl: sonda.ultimoEsitoMs ? new Date(sonda.ultimoEsitoMs).toISOString() : null,
          messaggioEnte: this.messaggioEnte(sonda),
          manutenzioni: sonda.planned,
          continuitaConsigliata: stato.stato === 'NON_DISPONIBILE' && propongono.has(servizio),
        }
      })
    )
    return {
      servizi,
      continuitaConsigliata: servizi.some(s => s.continuitaConsigliata),
      aggiornatoIl: ora.toISOString(),
    }
  }
}
