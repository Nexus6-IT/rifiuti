import { Inject, Injectable, NotFoundException, Optional, OnModuleDestroy } from '@nestjs/common'
import {
  RentriVidimazioneClient,
  BloccoModel,
  EfirPublicModel,
} from '../../../infrastructure/rentri/rentri-vidimazione.client'
import {
  EsitoIncertoEnteError,
  TOLLERANZA_OROLOGI_MS,
  dataEnteInMs,
} from '../../../infrastructure/rentri/esito-incerto.error'
import { RedisConfig } from '../../../infrastructure/cache/redis.config'
import {
  ETA_MASSIMA_RECUPERO_MS,
  IStoreRecuperoVidimazione,
  MarcatoreRecuperoVidimazione,
  OPZIONI_RECUPERO_VIDIMAZIONE,
  OpzioniRecuperoVidimazione,
  StoreRecuperoVidimazioneRedis,
} from './avvia-vidimazione-scorta.recupero'
import { RentriScortaRepository } from '../../../infrastructure/persistence/rentri-scorta.repository'
import { LoggerService } from '../../../core/logger/logger.service'
import { PrismaService } from '../../../infrastructure/persistence/prisma.service'
import { risolviCfTenant } from './risolvi-cf-tenant'

export interface EsitoAvvioVidimazioneScorta {
  richiesti: number
  riusciti: number
  falliti: number
  /**
   * Numeri vidimati dall'ente di cui non si e' avuto l'esito (5xx, timeout, polling scaduto) e ritrovati poi
   * nell'elenco dell'ente: sono entrati nella scorta, ma restano contati anche in `falliti`.
   */
  recuperati: number
}

const DIMENSIONE_PAGINA_RECUPERO = 100
const MAX_PAGINE_RECUPERO = 20
/** Dettagli (uno per numero) che un singolo recupero legge per verificare l'origine: oltre, e' un caso anomalo. */
const MAX_DETTAGLI_RECUPERO = 50
/** Oltre questa eta' un recupero ancora irrisolto si segnala come «sta per scadere» (l'abbandono e' a 24 ore). */
const ETA_AVVISO_RECUPERO_MS = 20 * 60 * 60 * 1000
const ATTESA_RILETTURA_MS = 60 * 1000
const TENTATIVI_RILETTURA = 3

/** Esito di una lettura dell'elenco dell'ente in cerca dei numeri persi. */
interface EsitoRecupero {
  recuperati: number
  /** Piu' numeri API dei posti: non si adotta nulla, e rileggere non risolve. */
  ambiguo: boolean
}

/**
 * Avvia (e attende, uno alla volta) la vidimazione di un lotto di numeri sul
 * blocco indicato, rifornendo la scorta (R6). Usato sia da
 * `POST /rentri/scorta/vidima` (in "fire and forget": il controller non
 * attende questa promise, restituisce subito 202 — la vidimazione NON è
 * immediata, v. `docs/audits/rentri-blocchi-come-fanno-gli-altri-2026-09-11.md`)
 * sia da `RentriRifornimentoScortaJob` (che invece attende, essendo già in
 * background).
 *
 * Un numero alla volta, non in parallelo: il contratto `vidimazione-formulari`
 * vidima UN FIR per chiamata (`POST /{codice_blocco}`, nessun parametro
 * quantità) — "quantità" è nostro, un ciclo su questa singola operazione.
 *
 * **Isolamento per numero**: un fallimento (rete, esito con `errore: true`)
 * NON interrompe gli altri del lotto — stesso principio già in uso in
 * `RentriRiconciliazioneJob` (isolamento per tenant): un ente lento o
 * intermittente non deve azzerare un intero rifornimento programmato.
 *
 * **Fail-closed sul `codiceBlocco`, PRIMA di scrivere**: `POST
 * /rentri/scorta/vidima` prende `codiceBlocco` dal corpo della richiesta,
 * scelto dal chiamante — non da un elenco già validato come in
 * `ImpostaBloccoPredefinitoUseCase` (che lo risolve sempre da `GET
 * /rentri/blocchi`). Senza una verifica preventiva qui, un `codiceBlocco`
 * inventato o di un'altra sede finirebbe comunque a `vidimaFir`, che lo gira
 * all'ente: l'ente resta il vero backstop, ma questo use case scriverebbe
 * (o proverebbe a scrivere) prima di sapere se il blocco esiste per questo
 * operatore. Stessa regola di `ImpostaBloccoPredefinitoUseCase`: si
 * interroga `elencaBlocchi` per quel `codiceBlocco` e si rifiuta con 404 se
 * non risulta, PRIMA di qualunque chiamata a `vidimaFir`.
 *
 * Questa verifica è esposta anche come metodo pubblico separato,
 * {@link AvviaVidimazioneScortaUseCase.verificaBlocco}: il controller la
 * `await`a PRIMA di rispondere 202, cosa che `execute` da solo non permette
 * di fare in "fire and forget" (un `NotFoundException` lanciato dentro una
 * promise non attesa muore in un `.catch(log)`, invisibile al chiamante —
 * il difetto corretto qui). Il ciclo di vidimazione vero e proprio resta
 * "avvia e dimentica": solo l'esito della verifica risale al chiamante come
 * errore reale.
 *
 * **Blocco inesistente vs. ente irraggiungibile — NON sono lo stesso esito.**
 * Un `codiceBlocco` confermato assente nella risposta dell'ente è un
 * rifiuto DEFINITIVO (404, fail-closed, non si scrive). Un errore nel
 * *contattare* l'ente (rete, timeout, 5xx) durante questa verifica è
 * TRANSITORIO: non possiamo affermare né negare che il blocco esista. In
 * questo caso NON si rifiuta la richiesta — si prosegue con il ciclo di
 * vidimazione, che isola per-numero (v. sopra) esattamente come faceva
 * prima che questa verifica preventiva esistesse: se l'ente è davvero
 * irraggiungibile, ogni chiamata a `vidimaFir` fallirà a sua volta e verrà
 * contata in `falliti`. Trattare un guasto transitorio come un rifiuto
 * definitivo (o peggio, come nella regressione corretta qui, farlo morire
 * in un log dentro un fire-and-forget) sarebbe più fail-closed di quanto
 * serva e, nel caso fire-and-forget, silenzioso — il progetto vuole
 * fail-closed sulle scritture, non il silenzio sui guasti di rete.
 */
@Injectable()
export class AvviaVidimazioneScortaUseCase implements OnModuleDestroy {
  private readonly store: IStoreRecuperoVidimazione | null
  private readonly attesaRilettura: number
  private readonly tentativiRilettura: number
  private clienteRedis: ReturnType<RedisConfig['createClient']> | null = null

  constructor(
    private readonly vidimazioneClient: RentriVidimazioneClient,
    private readonly scortaRepo: RentriScortaRepository,
    private readonly logger: LoggerService,
    private readonly prisma: PrismaService,
    // Stessa `RedisConfig` del limitatore RENTRI: senza Redis il recupero ripiega sulle riletture ritardate.
    @Optional() redisConfig?: RedisConfig,
    @Optional()
    @Inject(OPZIONI_RECUPERO_VIDIMAZIONE)
    opzioni?: OpzioniRecuperoVidimazione
  ) {
    this.logger.setContext('AvviaVidimazioneScortaUseCase')
    this.attesaRilettura = opzioni?.attesaMs ?? ATTESA_RILETTURA_MS
    this.tentativiRilettura = opzioni?.tentativi ?? TENTATIVI_RILETTURA
    if (opzioni && opzioni.store !== undefined) {
      this.store = opzioni.store
    } else if (redisConfig) {
      this.store = new StoreRecuperoVidimazioneRedis(() => {
        if (!this.clienteRedis) {
          const nuovo = redisConfig.createClient()
          // Un errore di connessione non deve diventare un'eccezione non gestita: i comandi falliscono e si ripiega.
          nuovo.on('error', () => undefined)
          this.clienteRedis = nuovo
        }
        return this.clienteRedis
      })
    } else {
      this.store = null
    }
  }

  async onModuleDestroy(): Promise<void> {
    await this.clienteRedis?.quit().catch(() => undefined)
  }

  /**
   * Verifica preventiva del `codiceBlocco`, PRIMA di scrivere.
   *
   * Rifiuta con `NotFoundException` (rifiuto definitivo, fail-closed) solo
   * se l'ente RISPONDE e il blocco non risulta nell'elenco. Se l'ente non
   * risponde (errore di comunicazione, condizione transitoria), NON
   * rifiuta: si limita a loggare e a restituire, lasciando che sia il
   * ciclo di vidimazione a scoprire — e contare come `falliti` — un ente
   * davvero irraggiungibile, come faceva prima di questa verifica.
   *
   * Chiamato sia dal controller (atteso, PRIMA del 202) sia da `execute`
   * stesso (per chi lo invoca direttamente, come `RentriRifornimentoScortaJob`).
   */
  async verificaBlocco(tenantId: string, codiceBlocco: string): Promise<void> {
    const cf = await risolviCfTenant(this.prisma, tenantId)

    let risultati: BloccoModel[]
    try {
      ;({ risultati } = await this.vidimazioneClient.elencaBlocchi(
        cf,
        { codiceBlocco, ancheDisattivi: true },
        tenantId
      ))
    } catch (error: unknown) {
      this.logger.warn(
        'Verifica preventiva del blocco RENTRI non riuscita per un errore di comunicazione con l’ente ' +
          '(condizione transitoria): si procede comunque con la vidimazione, sarà il ciclo per-numero a ' +
          'rilevare ed a contare un ente davvero irraggiungibile',
        {
          tenantId,
          codiceBlocco,
          errore: error instanceof Error ? error.message : String(error),
        }
      )
      return
    }

    const blocco = risultati.find(b => b.codice_blocco === codiceBlocco)
    if (!blocco) {
      throw new NotFoundException(
        `Nessun blocco virtuale RENTRI con codice ${codiceBlocco} trovato per questo operatore.`
      )
    }
  }

  async execute(
    tenantId: string,
    codiceBlocco: string,
    quantita: number
  ): Promise<EsitoAvvioVidimazioneScorta> {
    const inizioLotto = Date.now()
    await this.verificaBlocco(tenantId, codiceBlocco)

    let riusciti = 0
    let falliti = 0
    // Numeri di cui non si conosce l'esito: a fine ciclo si ritrovano dall'elenco dell'ente, al massimo tanti quanti.
    let incerti = 0
    // Recupero lasciato in sospeso da un giro precedente (stessa finestra e stessi limiti di allora).
    let recuperati = await this.riprendiRecuperoPendente(tenantId, codiceBlocco)
    // Il massimo noto PRIMA del lotto: un numero perso a meta' lotto, con altri riusciti dopo, resta sopra questa
    // soglia (quello a fine ciclo lo scavalcherebbe).
    const massimoPrima = await this.massimoLocale(tenantId, codiceBlocco)

    for (let i = 0; i < quantita; i++) {
      // Dopo `vidimaFir` riuscito il numero e' gia' stato richiesto all'ente: ogni guasto successivo e' incerto.
      let richiestoAllEnte = false
      try {
        const { transazioneId } = await this.vidimazioneClient.vidimaFir(
          codiceBlocco,
          undefined,
          tenantId
        )
        richiestoAllEnte = true
        const esito = await this.vidimazioneClient.attendiEsitoVidimazione(
          transazioneId,
          undefined,
          tenantId
        )

        if (esito.errore || !esito.esito) {
          falliti++
          this.logger.warn('Vidimazione RENTRI rifiutata dall’ente', {
            tenantId,
            codiceBlocco,
            transazioneId,
          })
          continue
        }

        const { esito: efir } = esito
        if (!efir.numero_fir || !efir.qr_code_bytes || !efir.num_iscr_sito) {
          falliti++
          // Il numero esiste presso l'ente ma l'esito e' incompleto: si ritrova dall'elenco.
          incerti++
          this.logger.error(
            'Esito di vidimazione RENTRI privo di campi obbligatori (numero_fir/qr_code_bytes/num_iscr_sito)',
            new Error('Esito vidimazione incompleto'),
            { tenantId, codiceBlocco, transazioneId }
          )
          continue
        }

        await this.scortaRepo.inserisciSeAssente(tenantId, {
          numIscrSito: efir.num_iscr_sito,
          codiceBlocco,
          progressivo: efir.progressivo,
          numeroFir: efir.numero_fir,
          qrCodeBytes: efir.qr_code_bytes,
          dataVidimazione: new Date(efir.data_richiesta),
        })
        riusciti++
      } catch (error: unknown) {
        falliti++
        // 5xx/timeout sul POST, oppure un guasto dopo che il numero e' stato richiesto (polling scaduto, scrittura
        // non riuscita): il numero puo' esistere presso l'ente senza essere entrato nella scorta.
        if (error instanceof EsitoIncertoEnteError || richiestoAllEnte) incerti++
        this.logger.error(
          'Vidimazione RENTRI non riuscita per un numero del lotto, si prosegue con gli altri',
          error instanceof Error ? error : new Error(String(error)),
          { tenantId, codiceBlocco }
        )
      }
    }

    if (incerti > 0) {
      recuperati += await this.recuperaDopoIncerto(tenantId, codiceBlocco, {
        inizioLotto,
        massimoPrima:
          massimoPrima === undefined
            ? ((await this.massimoLocale(tenantId, codiceBlocco)) ?? null)
            : massimoPrima,
        rimanenti: incerti,
        creatoIl: Date.now(),
      })
    }

    this.logger.info('Rifornimento scorta RENTRI completato', {
      tenantId,
      codiceBlocco,
      richiesti: quantita,
      riusciti,
      falliti,
      recuperati,
    })

    return { richiesti: quantita, riusciti, falliti, recuperati }
  }

  /** Il progressivo piu' alto noto in locale, o `undefined` se non si e' potuto leggere (si rilegge a fine ciclo). */
  private async massimoLocale(
    tenantId: string,
    codiceBlocco: string
  ): Promise<number | null | undefined> {
    try {
      return await this.scortaRepo.massimoProgressivo(tenantId, codiceBlocco)
    } catch (error: unknown) {
      this.logger.warn('Lettura del massimo progressivo della scorta non riuscita', {
        tenantId,
        errore: error instanceof Error ? error.message : String(error),
      })
      return undefined
    }
  }

  /**
   * Fine lotto con numeri di cui non si conosce l'esito: una lettura subito; se ne restano da ritrovare (la
   * vidimazione e' asincrona, l'ente puo' non averli ancora in elenco) si lascia un marcatore «recupero da fare» per
   * il giro successivo e, se non si puo' salvarlo (Redis non disponibile), si rilegge qualche volta a distanza di un
   * minuto. Ritorna quanti numeri sono entrati nella scorta.
   */
  private async recuperaDopoIncerto(
    tenantId: string,
    codiceBlocco: string,
    marcatore: MarcatoreRecuperoVidimazione
  ): Promise<number> {
    let esito = await this.recuperaDallEnte(tenantId, codiceBlocco, marcatore)
    let recuperati = esito.recuperati
    let rimanenti = marcatore.rimanenti - recuperati
    if (rimanenti <= 0 || esito.ambiguo) return recuperati

    if (await this.aggiungiMarcatore(tenantId, codiceBlocco, { ...marcatore, rimanenti })) {
      return recuperati
    }
    for (let t = 1; t <= this.tentativiRilettura && rimanenti > 0; t++) {
      await new Promise(r => setTimeout(r, this.attesaRilettura))
      esito = await this.recuperaDallEnte(tenantId, codiceBlocco, { ...marcatore, rimanenti })
      recuperati += esito.recuperati
      rimanenti -= esito.recuperati
      if (esito.ambiguo) break
    }
    if (rimanenti > 0) {
      this.logger.warn(
        'Numeri vidimati non ritrovati presso l’ente dopo un esito incerto: da verificare a mano',
        { tenantId, rimanenti }
      )
    }
    return recuperati
  }

  /** Un recupero lasciato in sospeso da un giro precedente: stessa finestra, stessi limiti. Non lancia mai. */
  private async riprendiRecuperoPendente(tenantId: string, codiceBlocco: string): Promise<number> {
    if (!this.store) return 0
    let marcatore: MarcatoreRecuperoVidimazione | null
    try {
      marcatore = await this.store.leggi(tenantId, codiceBlocco)
    } catch (error: unknown) {
      this.avvisaStore('lettura', tenantId, error)
      return 0
    }
    if (!marcatore) return 0

    const eta = Date.now() - marcatore.creatoIl
    if (eta > ETA_MASSIMA_RECUPERO_MS) {
      this.logger.warn(
        'Recupero dei numeri vidimati abbandonato dopo 24 ore: da verificare a mano sul portale',
        { tenantId, codiceBlocco, rimanenti: marcatore.rimanenti }
      )
      await this.sottraiMarcatore(tenantId, codiceBlocco, marcatore.rimanenti)
      return 0
    }
    if (eta > ETA_AVVISO_RECUPERO_MS) {
      this.logger.warn(
        'Recupero dei numeri vidimati ancora irrisolto: sta per scadere, da verificare a mano sul portale',
        { tenantId, codiceBlocco, rimanenti: marcatore.rimanenti }
      )
    }

    const esito = await this.recuperaDallEnte(tenantId, codiceBlocco, marcatore)
    // Si scala solo quanto questo giro ha trattato: un lotto concorrente che ha aggiunto il suo contributo non si
    // perde. Con un'ambiguita' (rileggere non risolve) si scala tutto quello che si e' letto.
    const trattati = esito.ambiguo ? marcatore.rimanenti : esito.recuperati
    if (trattati > 0) await this.sottraiMarcatore(tenantId, codiceBlocco, trattati)
    return esito.recuperati
  }

  /** Unisce il marcatore a quello aperto, in modo atomico. `false` se lo store non c'e' o non risponde. */
  private async aggiungiMarcatore(
    tenantId: string,
    codiceBlocco: string,
    marcatore: MarcatoreRecuperoVidimazione
  ): Promise<boolean> {
    if (!this.store) return false
    try {
      await this.store.aggiungi(tenantId, codiceBlocco, marcatore)
      return true
    } catch (error: unknown) {
      this.avvisaStore('scrittura', tenantId, error)
      return false
    }
  }

  private async sottraiMarcatore(
    tenantId: string,
    codiceBlocco: string,
    quanti: number
  ): Promise<void> {
    try {
      await this.store?.sottrai(tenantId, codiceBlocco, quanti)
    } catch (error: unknown) {
      this.avvisaStore('aggiornamento', tenantId, error)
    }
  }

  private avvisaStore(operazione: string, tenantId: string, error: unknown): void {
    this.logger.warn(
      `Marcatore del recupero della vidimazione non disponibile (${operazione}): si ripiega sulle riletture ritardate`,
      { tenantId, errore: error instanceof Error ? error.message : String(error) }
    )
  }

  /**
   * Legge dall'elenco dell'ente i numeri che il lotto ha richiesto e di cui non si e' avuto l'esito, e li inserisce
   * nella scorta. Adozione prudente (regola Q3 della trasmissione, estesa qui):
   * - solo numeri completi, non annullati, del blocco, richiesti dal lotto (`data_richiesta` non anteriore all'inizio
   *   del lotto meno la tolleranza degli orologi) e sconosciuti in locale;
   * - solo se il dettaglio dell'ente dice `origine === 'Api'`: un numero vidimato dal portale o da un altro programma
   *   non e' nostro (finirebbe su un formulario compilato altrove). Origine non determinabile = non si adotta;
   * - al massimo `rimanenti` numeri (gli esiti incerti): con piu' numeri API dei posti non si adotta nulla.
   * Un errore di lettura non fa fallire il lotto: non si adotta nulla e il marcatore resta.
   */
  private async recuperaDallEnte(
    tenantId: string,
    codiceBlocco: string,
    marcatore: MarcatoreRecuperoVidimazione
  ): Promise<EsitoRecupero> {
    try {
      const progressivoIniziale = (marcatore.massimoPrima ?? 0) + 1
      const dal = marcatore.inizioLotto - TOLLERANZA_OROLOGI_MS

      const candidati: EfirPublicModel[] = []
      for (let page = 1; page <= MAX_PAGINE_RECUPERO; page++) {
        const pagina = await this.vidimazioneClient.elencaFirVidimati(
          codiceBlocco,
          { progressivoIniziale, paging: { page, pageSize: DIMENSIONE_PAGINA_RECUPERO } },
          tenantId
        )
        candidati.push(...pagina.risultati.filter(e => this.eDelLotto(e, codiceBlocco, dal)))
        if (page >= pagina.paging.pageCount) break
        if (page === MAX_PAGINE_RECUPERO) {
          this.logger.warn(
            'Recupero dei numeri vidimati: raggiunto il limite di pagine dell’elenco, i numeri piu’ recenti potrebbero non essere stati letti',
            { tenantId, pagine: MAX_PAGINE_RECUPERO, pagineTotali: pagina.paging.pageCount }
          )
        }
      }
      if (candidati.length === 0) return { recuperati: 0, ambiguo: false }

      const noti = await this.scortaRepo.progressiviNoti(
        tenantId,
        codiceBlocco,
        candidati.map(c => c.progressivo)
      )
      const ignoti = candidati.filter(c => !noti.has(c.progressivo))
      if (ignoti.length === 0) return { recuperati: 0, ambiguo: false }

      const verificati: EfirPublicModel[] = []
      let nonVerificabili = 0
      for (const efir of ignoti.slice(0, MAX_DETTAGLI_RECUPERO)) {
        try {
          const dettaglio = await this.vidimazioneClient.dettaglioFir(
            codiceBlocco,
            efir.progressivo,
            undefined,
            tenantId
          )
          if (dettaglio?.origine === 'Api') verificati.push(efir)
          else if (dettaglio?.origine !== 'Portale') nonVerificabili++
        } catch {
          nonVerificabili++
        }
      }
      // Oltre il limite dei dettagli letti, i numeri non esaminati sono altrettanti non verificabili.
      nonVerificabili += Math.max(0, ignoti.length - MAX_DETTAGLI_RECUPERO)
      if (nonVerificabili > 0) {
        // Anche uno solo: adottarne altri farebbe scendere i posti a zero e il nostro numero, di cui non si vede
        // l'origine, resterebbe perso. Non si adotta nulla; il marcatore resta per il giro successivo.
        this.logger.warn(
          'Recupero dei numeri vidimati sospeso: origine non determinabile per alcuni numeri, non si adotta nulla',
          { tenantId, numeri: nonVerificabili }
        )
        return { recuperati: 0, ambiguo: false }
      }

      if (verificati.length > marcatore.rimanenti) {
        this.logger.warn(
          'Recupero dei numeri vidimati ambiguo: piu numeri di origine API degli esiti incerti, non si adotta nulla',
          { tenantId, numeriApi: verificati.length, esitiIncerti: marcatore.rimanenti }
        )
        return { recuperati: 0, ambiguo: true }
      }

      let recuperati = 0
      for (const efir of verificati) {
        const inserito = await this.scortaRepo.inserisciSeAssente(tenantId, {
          numIscrSito: efir.num_iscr_sito as string,
          codiceBlocco,
          progressivo: efir.progressivo,
          numeroFir: efir.numero_fir as string,
          qrCodeBytes: efir.qr_code_bytes as string,
          dataVidimazione: new Date(dataEnteInMs(efir.data_richiesta)),
        })
        if (inserito) recuperati++
      }
      if (recuperati > 0) {
        this.logger.info('Numeri vidimati ritrovati presso l’ente dopo un esito incerto', {
          tenantId,
          recuperati,
        })
      }
      return { recuperati, ambiguo: false }
    } catch (error: unknown) {
      this.logger.warn(
        'Recupero dei numeri vidimati dopo un esito incerto non riuscito: restano da ritrovare',
        { tenantId, errore: error instanceof Error ? error.message : String(error) }
      )
      return { recuperati: 0, ambiguo: false }
    }
  }

  /** Il numero e' completo, non annullato, del blocco e richiesto dal lotto (non anteriore a `dalMs`). */
  private eDelLotto(efir: EfirPublicModel, codiceBlocco: string, dalMs: number): boolean {
    if (!efir.numero_fir || !efir.qr_code_bytes || !efir.num_iscr_sito) return false
    if (efir.is_annullato) return false
    if (efir.codice_blocco && efir.codice_blocco !== codiceBlocco) return false
    const richiesta = dataEnteInMs(efir.data_richiesta)
    return Number.isFinite(richiesta) && richiesta >= dalMs
  }
}
