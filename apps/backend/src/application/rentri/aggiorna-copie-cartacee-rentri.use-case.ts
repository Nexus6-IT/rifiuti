import { Injectable } from '@nestjs/common'
import { TenantContext } from '../../core/context/tenant-context'
import { LoggerService } from '../../core/logger/logger.service'
import { FIR } from '../../domain/fir/aggregates/fir.aggregate'
import { IFIRRepository } from '../../domain/fir/repositories/fir-repository.interface'
import { normalizzaCodiceFiscaleSoggetto } from '../../domain/shared/codice-fiscale-soggetto'
import { PrismaService } from '../../infrastructure/persistence/prisma.service'
import {
  CopiaCartaceaResultModel,
  CopiaCartaceaRuoloModel,
  RentriCopieClient,
} from '../../infrastructure/rentri/rentri-copie.client'
import {
  CopiaCartaceaRentri,
  ICopieCartaceeRentriRepository,
  RuoloCopiaCartacea,
} from './copie-cartacee-rentri.port'
import { AvvisoCopieRentri, VISTA_SENZA_FIR_PREDEFINITA } from './aggiorna-copie-rentri.avviso'
import { normalizzaNumeroFir } from './copia-cartacea-condizioni'
import { trovaFirPerNumeroEnte } from './trova-fir-per-numero-ente'
import { codiceFiscaleDaInterrogare, identificativiTenant } from './soggetto-tenant-rentri'

export interface EsitoAggiornaCopieCartacee {
  /** Copie lette dall'ente. */
  lette: number
  /** Copie (ricevute) ancora da confermare dopo l'aggiornamento. */
  daConfermare: CopiaCartaceaRentri[]
  /** Quante sono passate a «confermata» perche' l'ente mostra la presa visione (non data da noi). */
  confermateDallEnte: number
  /** `false` se il giro e' parziale (lettura rifiutata dall'ente con 400/403/404, azienda senza identificativi). */
  completo: boolean
}

/**
 * Pagine lette al massimo per richiesta. Il giro dopo riparte dalla prima pagina: oltre il tetto le copie NON si
 * leggono, finche' non si restringe la ricerca (numero FIR). Se il tetto e' raggiunto si scrive un avviso.
 */
const MAX_PAGINE = 10
const DIMENSIONE_PAGINA = 100

/** Cio' che si legge una volta sola per giro. */
interface ContestoGiro {
  ricevute: CopiaCartaceaRentri[]
  fir: Map<string, FIR | null>
}

/**
 * Le copie cartacee rese disponibili all'azienda (FIR in viaggio, P11): interroga l'ente
 * (`GET /copia-cartacea/conferma/{cf}`) e aggiorna il registro locale, una riga per copia e per ruolo in cui l'azienda
 * compare (produttore, trasportatore, intermediario). **Non conferma ne' respinge mai niente**: registra le copie da
 * decidere (`DA_CONFERMARE`) e come `CONFERMATA` solo cio' che l'ente mostra gia' con la data di presa visione
 * (confermata altrove, ad esempio dal portale). Una copia puo' riguardare un FIR che non e' in WasteFlow: la riga ha
 * allora `firId` nullo. Le copie caricate da noi non si rileggono come ricevute.
 *
 * Si chiama solo su richiesta dell'utente (nessuna lettura all'apertura di una pagina). Come per le copie digitali,
 * si assorbe SOLO il rifiuto di una singola richiesta (400/403/404): 423/429, 5xx a tentativi esauriti, timeout e rete
 * risalgono, cosi' con l'ente in difficolta' non si moltiplicano le chiamate.
 */
@Injectable()
export class AggiornaCopieCartaceeRentriUseCase {
  constructor(
    private readonly firRepository: IFIRRepository,
    private readonly copieClient: RentriCopieClient,
    private readonly copie: ICopieCartaceeRentriRepository,
    private readonly prisma: PrismaService,
    private readonly logger: LoggerService,
    readonly avvisi: Pick<AvvisoCopieRentri, 'valuta'> = new AvvisoCopieRentri(
      prisma,
      VISTA_SENZA_FIR_PREDEFINITA,
      logger
    )
  ) {
    this.logger.setContext('AggiornaCopieCartaceeRentriUseCase')
  }

  async execute(
    tenantId: string,
    opzioni?: { numeroFir?: string; avvisa?: boolean }
  ): Promise<EsitoAggiornaCopieCartacee> {
    return TenantContext.run({ tenantId }, () =>
      this.eseguiNelContesto(tenantId, opzioni?.numeroFir, opzioni?.avvisa ?? true)
    )
  }

  /** Valuta l'avviso agli ADMIN; il job lo chiama una volta dopo i due giri. Non lancia mai. */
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

  private async eseguiNelContesto(
    tenantId: string,
    numeroFir: string | undefined,
    avvisa: boolean
  ): Promise<EsitoAggiornaCopieCartacee> {
    const esito: EsitoAggiornaCopieCartacee = {
      lette: 0,
      daConfermare: [],
      confermateDallEnte: 0,
      completo: true,
    }
    const identificativi = await identificativiTenant(this.prisma, tenantId)
    // Verso l'ente SOLO il codice fiscale; CF e P.IVA servono a riconoscere l'azienda fra i soggetti.
    const cfEnte = await codiceFiscaleDaInterrogare(this.prisma, tenantId)
    if (identificativi.length === 0 || !cfEnte) return { ...esito, completo: false }

    let letti: CopiaCartaceaResultModel[]
    try {
      letti = await this.leggiTutte(cfEnte, numeroFir, tenantId)
    } catch (errore) {
      const status = (errore as { status?: unknown } | null)?.status
      if (status !== 400 && status !== 403 && status !== 404) throw errore
      this.logger.warn('Lettura delle copie cartacee dall ente rifiutata', {
        tenantId,
        status,
        errore: errore instanceof Error ? errore.message : String(errore),
      })
      return { ...esito, completo: false }
    }

    // Le righe locali si leggono UNA volta per giro (il numero di query non dipende dal numero di voci).
    const nostre = new Set(
      (await this.copie.elenca(tenantId, { verso: 'CARICATA' })).map(c => c.identificativoEnte)
    )
    const contesto: ContestoGiro = {
      ricevute: await this.copie.elenca(tenantId, { verso: 'RICEVUTA' }),
      fir: new Map(),
    }
    for (const item of letti) {
      esito.lette++
      if (item.identificativo && nostre.has(item.identificativo)) continue
      await this.applica(tenantId, identificativi, item, esito, contesto)
    }
    esito.daConfermare = await this.copie.elenca(tenantId, {
      verso: 'RICEVUTA',
      stato: 'DA_CONFERMARE',
    })
    if (esito.daConfermare.length > 0) {
      this.logger.warn('Copie cartacee del FIR da confermare', {
        tenantId,
        daConfermare: esito.daConfermare.length,
      })
    }
    // Solo il giro completo: con il numero FIR si legge una parte sola e i conteggi non sarebbero quelli dell'azienda.
    if (!numeroFir && avvisa) await this.avvisa(tenantId)
    return esito
  }

  private async leggiTutte(
    identificativo: string,
    numeroFir: string | undefined,
    tenantId: string
  ): Promise<CopiaCartaceaResultModel[]> {
    const tutte: CopiaCartaceaResultModel[] = []
    for (let page = 1; page <= MAX_PAGINE; page++) {
      const r = await this.copieClient.elencaCopieCartaceePerSoggetto(
        identificativo,
        { ...(numeroFir ? { numeroFir } : {}), paging: { page, pageSize: DIMENSIONE_PAGINA } },
        tenantId
      )
      tutte.push(...r.risultati)
      if (page >= r.paging.pageCount) break
      if (page === MAX_PAGINE) {
        this.logger.warn(
          'Copie cartacee oltre il tetto di pagine: restringi la ricerca per numero FIR',
          {
            tenantId,
            pagine: r.paging.pageCount,
          }
        )
      }
    }
    return tutte
  }

  private async applica(
    tenantId: string,
    identificativi: readonly string[],
    item: CopiaCartaceaResultModel,
    esito: EsitoAggiornaCopieCartacee,
    contesto: ContestoGiro
  ): Promise<void> {
    if (!item.numero_fir || !item.identificativo) return
    // Il numero come lo conserviamo noi (l'ente puo' restituirlo con separatori).
    const numero = normalizzaNumeroFir(item.numero_fir)
    const sono = (r: CopiaCartaceaRuoloModel | null | undefined): boolean =>
      !!r?.codice_fiscale &&
      identificativi.includes(normalizzaCodiceFiscaleSoggetto(r.codice_fiscale))
    const ruoli: { ruolo: RuoloCopiaCartacea; voce: CopiaCartaceaRuoloModel }[] = []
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

    if (!contesto.fir.has(numero)) {
      contesto.fir.set(
        numero,
        await trovaFirPerNumeroEnte(this.firRepository, this.prisma, tenantId, numero)
      )
    }
    const fir = contesto.fir.get(numero) ?? null
    for (const { ruolo, voce } of ruoli) {
      const confermataIl = voce.data_conferma ? new Date(voce.data_conferma) : null
      const precedente = contesto.ricevute.find(
        c =>
          c.numeroFir === numero &&
          c.identificativoEnte === item.identificativo &&
          c.ruolo === ruolo
      )
      const registrata = await this.copie.registra(tenantId, {
        // Non trovato = non si tocca: un collegamento gia' scritto non si perde rileggendo l'ente.
        firId: fir?.id,
        numeroFir: numero,
        verso: 'RICEVUTA',
        ruolo,
        stato: confermataIl ? 'CONFERMATA' : 'DA_CONFERMARE',
        identificativoEnte: item.identificativo,
        numIscrSito: voce.num_iscr_sito ?? precedente?.numIscrSito ?? null,
        dataEmissione: item.data_emissione ? new Date(item.data_emissione) : null,
        produttoreDenominazione: item.produttore?.denominazione?.slice(0, 255) ?? null,
        caricataIl: item.data_caricamento ? new Date(item.data_caricamento) : null,
        confermataIl,
      })
      const i = contesto.ricevute.findIndex(c => c.id === registrata.id)
      if (i >= 0) contesto.ricevute[i] = registrata
      else contesto.ricevute.push(registrata)
      if (
        confermataIl &&
        precedente?.stato === 'DA_CONFERMARE' &&
        registrata.stato === 'CONFERMATA'
      ) {
        esito.confermateDallEnte++
      }
    }
  }
}
