import { Injectable } from '@nestjs/common'
import { TenantContext } from '../../core/context/tenant-context'
import { LoggerService } from '../../core/logger/logger.service'
import { IFIRRepository } from '../../domain/fir/repositories/fir-repository.interface'
import { normalizzaCodiceFiscaleSoggetto } from '../../domain/shared/codice-fiscale-soggetto'
import { PrismaService } from '../../infrastructure/persistence/prisma.service'
import {
  CopiaDigitaleItemModel,
  CopiaDigitaleRuoloModel,
  RentriCopieClient,
} from '../../infrastructure/rentri/rentri-copie.client'
import {
  AvvisoCopieRentri,
  CopiaSenzaFirLocale,
  IVistaSenzaFirLocale,
  VISTA_SENZA_FIR_PREDEFINITA,
} from './aggiorna-copie-rentri.avviso'
import { CopiaRentri, ICopieRentriRepository, RuoloCopia } from './copie-rentri.port'
import { codiceFiscaleDaInterrogare, identificativiTenant } from './soggetto-tenant-rentri'
import { normalizzaNumeroFir } from './copia-cartacea-condizioni'

export type { CopiaSenzaFirLocale }

export interface EsitoAggiornaCopie {
  /** Copie lette dall'ente. */
  lette: number
  /** Copie ancora da confermare dopo l'aggiornamento (solo dei FIR locali). */
  daConfermare: CopiaRentri[]
  /** Quante sono passate a «confermata» perche' l'ente mostra la presa visione (non da noi). */
  confermateDallEnte: number
  /** Copie disponibili per noi di formulari che non conosciamo. */
  senzaFirLocale: CopiaSenzaFirLocale[]
  /**
   * `false` se il giro e' parziale (una lettura rifiutata dall'ente con 400/403/404, vista non salvata, azienda senza
   * identificativi): la vista e l'avviso restano quelli di prima, e chi coordina il giro non avvisa.
   */
  completo: boolean
}

/** Pagine lette al massimo per ogni richiesta: oltre, il giro dopo continua (e' un controllo periodico). */
const MAX_PAGINE = 10
const DIMENSIONE_PAGINA = 100

/** Il ruolo in cui un soggetto del contratto coincide con l'azienda. */
function soggettoDi(ruolo: CopiaDigitaleRuoloModel | null | undefined): string | null {
  const r = ruolo as
    | (CopiaDigitaleRuoloModel & { identificativo?: string | null })
    | null
    | undefined
  return r?.identificativo ?? r?.codice_fiscale ?? null
}

/**
 * Le copie digitali rese disponibili all'azienda (FIR in viaggio, P10): interroga l'ente
 * (`GET /copia-digitale/conferma/{cf}`) e aggiorna il registro locale, una riga per FIR e ruolo in cui l'azienda
 * compare (produttore, trasportatore, intermediario). **Non conferma mai niente**: segnala le copie da confermare
 * (`DA_CONFERMARE`) e registra come `CONFERMATA` solo cio' che l'ente mostra gia' con la data di presa visione
 * (confermata altrove, ad esempio dal portale).
 *
 * Con `firId` legge solo le copie di quel formulario (azione dell'utente); senza, tutte le non confermate
 * dell'azienda (riconciliazione periodica) e poi ricontrolla, formulario per formulario, quelle che localmente
 * risultavano da confermare e non compaiono piu' nell'elenco.
 */
@Injectable()
export class AggiornaCopieRentriUseCase {
  constructor(
    private readonly firRepository: IFIRRepository,
    private readonly copieClient: RentriCopieClient,
    private readonly copie: ICopieRentriRepository,
    private readonly prisma: PrismaService,
    private readonly logger: LoggerService,
    /** Ultima vista delle copie senza FIR locale (Redis in produzione; senza, non disponibile e mai una memoria locale). */
    readonly vista: IVistaSenzaFirLocale = VISTA_SENZA_FIR_PREDEFINITA,
    readonly avvisi: Pick<AvvisoCopieRentri, 'valuta'> = new AvvisoCopieRentri(
      prisma,
      vista,
      logger
    )
  ) {
    this.logger.setContext('AggiornaCopieRentriUseCase')
  }

  /** Le copie digitali senza FIR locale lette dall'ultimo giro completo (dato locale: nessuna chiamata all'ente). */
  async senzaFirLocale(tenantId: string): Promise<CopiaSenzaFirLocale[]> {
    try {
      return (await this.vista.leggi(tenantId)) ?? []
    } catch (errore) {
      this.logger.warn('Vista delle copie senza FIR locale non leggibile', {
        tenantId,
        errore: errore instanceof Error ? errore.message : String(errore),
      })
      return []
    }
  }

  /** Il chiamante puo' essere un job (nessuna richiesta HTTP): apre qui il contesto dell'azienda. */
  async execute(
    tenantId: string,
    opzioni?: { firId?: string; avvisa?: boolean }
  ): Promise<EsitoAggiornaCopie> {
    return TenantContext.run({ tenantId }, () =>
      this.eseguiNelContesto(tenantId, opzioni?.firId, opzioni?.avvisa ?? true)
    )
  }

  /**
   * Valuta l'avviso agli ADMIN (una notifica per cambio dei conteggi). Il job lo chiama UNA volta dopo i due giri
   * (digitali e cartacee) con `avvisa: false` sui due `execute`. Non lancia mai.
   */
  async avvisa(tenantId: string, opzioni?: { digitaliNonDisponibili?: boolean }): Promise<void> {
    try {
      await TenantContext.run({ tenantId }, () => this.avvisi.valuta(tenantId, opzioni))
    } catch (errore) {
      this.logger.warn('Avviso delle copie RENTRI da gestire non aggiornato', {
        tenantId,
        errore: errore instanceof Error ? errore.message : String(errore),
      })
    }
  }

  /**
   * Il job registra l'esito del giro digitale: completo azzera il contatore dei giri incompleti di fila, incompleto
   * lo aumenta. Restituisce i giri incompleti di fila (0 se completo o se Redis non risponde: nessuna scorciatoia).
   */
  async segnaGiro(tenantId: string, completo: boolean): Promise<number> {
    try {
      if (completo) {
        await this.vista.azzeraGiriIncompleti(tenantId)
        return 0
      }
      return await this.vista.incrementaGiriIncompleti(tenantId)
    } catch (errore) {
      this.logger.warn('Contatore dei giri digitali incompleti non aggiornato', {
        tenantId,
        errore: errore instanceof Error ? errore.message : String(errore),
      })
      return 0
    }
  }

  private async eseguiNelContesto(
    tenantId: string,
    firId: string | undefined,
    avvisa: boolean
  ): Promise<EsitoAggiornaCopie> {
    const identificativi = await identificativiTenant(this.prisma, tenantId)
    const esito: EsitoAggiornaCopie = {
      lette: 0,
      daConfermare: [],
      confermateDallEnte: 0,
      senzaFirLocale: [],
      completo: true,
    }
    const cfEnte = await codiceFiscaleDaInterrogare(this.prisma, tenantId)
    if (identificativi.length === 0 || !cfEnte) return { ...esito, completo: false }

    let numeroFirFiltro: string | undefined
    if (firId) {
      const fir = await this.firRepository.findById(firId)
      if (!fir || fir.tenantId !== tenantId || !fir.rentriNumeroFir) {
        return { ...esito, completo: false }
      }
      numeroFirFiltro = fir.rentriNumeroFir
    }

    const viste = new Set<string>() // `${numeroFir}|${ruolo}` letti in questo giro
    const leggi = async (filtro: { numeroFir?: string; confermate?: boolean }): Promise<void> => {
      // Si interroga l'ente SOLO col codice fiscale; CF e P.IVA servono a riconoscere l'azienda fra i soggetti.
      let letti: CopiaDigitaleItemModel[]
      try {
        letti = await this.leggiTutte(cfEnte, filtro, tenantId)
      } catch (errore) {
        const status = (errore as { status?: unknown } | null)?.status
        // Si assorbe SOLO il rifiuto di una singola richiesta (400/403/404): le altre possono andare. Tutto il resto
        // (423/429, 5xx a tentativi esauriti, timeout, rete) ferma il giro dell'azienda con l'errore vero: con l'ente
        // in difficolta' non si moltiplicano le chiamate e l'utente non riceve un messaggio fuorviante.
        if (status !== 400 && status !== 403 && status !== 404) throw errore
        esito.completo = false
        this.logger.warn('Lettura delle copie digitali dall ente rifiutata: richiesta saltata', {
          tenantId,
          numeroFir: filtro.numeroFir,
          status,
          errore: errore instanceof Error ? errore.message : String(errore),
        })
        return
      }
      for (const item of letti) {
        esito.lette++
        await this.applica(tenantId, identificativi, item, esito, viste)
      }
    }

    if (numeroFirFiltro) {
      await leggi({ numeroFir: numeroFirFiltro })
    } else {
      await leggi({ confermate: false })
      // Quelle che localmente aspettavano la conferma e ora non sono piu' nell'elenco: forse confermate altrove.
      const attese = await this.copie.elencaDaConfermare(tenantId)
      for (const riga of attese) {
        if (viste.has(`${normalizzaNumeroFir(riga.numeroFir)}|${riga.ruolo}`)) continue
        await leggi({ numeroFir: riga.numeroFir })
      }
    }

    esito.daConfermare = firId
      ? (await this.copie.elenca(tenantId, firId)).filter(c => c.stato === 'DA_CONFERMARE')
      : await this.copie.elencaDaConfermare(tenantId)
    if (esito.daConfermare.length > 0 || esito.senzaFirLocale.length > 0) {
      this.logger.warn('Copie digitali del FIR da confermare', {
        tenantId,
        daConfermare: esito.daConfermare.length,
        senzaFirLocale: esito.senzaFirLocale.length,
      })
    }
    // Solo il giro completo conosce tutte le copie dell'azienda: la lettura di un FIR non sostituisce la vista, e un
    // giro parziale (lettura rifiutata, vista non salvabile) lascia vista, firma e avviso come erano.
    if (!firId) await this.aggiornaVistaEAvvisa(tenantId, esito, avvisa)
    return esito
  }

  /** Best effort: un guasto di Redis o delle notifiche non fa mai fallire il giro delle copie. */
  private async aggiornaVistaEAvvisa(
    tenantId: string,
    esito: EsitoAggiornaCopie,
    avvisa: boolean
  ): Promise<void> {
    if (!esito.completo) {
      this.logger.warn(
        'Giro delle copie digitali parziale: vista e avviso restano quelli di prima',
        {
          tenantId,
        }
      )
      return
    }
    try {
      await this.vista.salva(tenantId, esito.senzaFirLocale)
    } catch (errore) {
      esito.completo = false
      this.logger.warn('Vista delle copie senza FIR locale non salvata: nessun avviso', {
        tenantId,
        errore: errore instanceof Error ? errore.message : String(errore),
      })
      return
    }
    if (avvisa) await this.avvisa(tenantId)
  }

  private async leggiTutte(
    identificativo: string,
    filtro: { numeroFir?: string; confermate?: boolean },
    tenantId: string
  ): Promise<CopiaDigitaleItemModel[]> {
    const tutte: CopiaDigitaleItemModel[] = []
    for (let page = 1; page <= MAX_PAGINE; page++) {
      const r = await this.copieClient.elencaCopieDigitaliPerSoggetto(
        identificativo,
        { ...filtro, paging: { page, pageSize: DIMENSIONE_PAGINA } },
        tenantId
      )
      tutte.push(...r.risultati)
      if (page >= r.paging.pageCount) break
    }
    return tutte
  }

  private async applica(
    tenantId: string,
    identificativi: readonly string[],
    item: CopiaDigitaleItemModel,
    esito: EsitoAggiornaCopie,
    viste: Set<string>
  ): Promise<void> {
    if (!item.numero_fir || !item.identificativo) return
    const sono = (r: CopiaDigitaleRuoloModel | null | undefined): boolean => {
      const id = soggettoDi(r)
      return !!id && identificativi.includes(normalizzaCodiceFiscaleSoggetto(id))
    }
    const ruoli: { ruolo: RuoloCopia; voce: CopiaDigitaleRuoloModel }[] = []
    if (item.produttore && sono(item.produttore)) {
      ruoli.push({ ruolo: 'PRODUTTORE', voce: item.produttore })
    }
    for (const t of item.trasportatori ?? []) {
      if (sono(t)) ruoli.push({ ruolo: 'TRASPORTATORE', voce: t })
    }
    for (const i of item.intermediari ?? []) {
      if (sono(i)) ruoli.push({ ruolo: 'INTERMEDIARIO', voce: i })
    }
    if (ruoli.length === 0) return

    // Il contratto accetta i separatori nel numero: in locale e nelle chiavi si lavora sulla forma compatta.
    const numeroFir = normalizzaNumeroFir(item.numero_fir)
    const fir = await this.firRepository.findByRentriNumeroFir(tenantId, numeroFir)
    for (const { ruolo, voce } of ruoli) {
      viste.add(`${numeroFir}|${ruolo}`)
      if (!fir) {
        esito.senzaFirLocale.push({
          numeroFir,
          identificativoEnte: item.identificativo,
          ruolo,
        })
        continue
      }
      const confermataIl = voce.data_conferma ? new Date(voce.data_conferma) : null
      const precedente = (await this.copie.elenca(tenantId, fir.id)).find(c => c.ruolo === ruolo)
      await this.copie.registra(tenantId, {
        firId: fir.id,
        numeroFir,
        ruolo,
        stato: confermataIl ? 'CONFERMATA' : 'DA_CONFERMARE',
        identificativoEnte: item.identificativo,
        numIscrSito:
          voce.num_iscr_sito ?? voce.num_iscr_sito_conferma ?? precedente?.numIscrSito ?? null,
        caricataIl: item.data_caricamento ? new Date(item.data_caricamento) : null,
        confermataIl,
      })
      if (confermataIl && precedente?.stato === 'DA_CONFERMARE') esito.confermateDallEnte++
    }
  }
}
