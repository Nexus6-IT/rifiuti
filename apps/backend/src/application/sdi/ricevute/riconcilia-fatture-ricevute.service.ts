// Polling di ripiego delle fatture passive di UNA azienda (4.5p): se un webhook va perso, la fattura non
// arriverebbe mai. La chiama `SdiFattureRicevuteJob` ogni 6 ore.
//
// Qui si accodano soltanto eventi nell'inbox del webhook (`eventi_sdi_ricevuti`): scarico, lettura e
// archivio li fa `SdiEventiJob`. La dedup e' sugli eventi, non sul file archiviato: se la fattura c'era
// gia' (es. caricata a mano) il file puo' non essere stato salvato, e la si riaccoderebbe a ogni giro.
// Un evento `ric:` chiuso per un guasto si riapre; uno scarto per il contenuto resta chiuso.
//
// L'intervallo chiesto al provider parte dall'ultimo giro andato a buon fine
// (`configurazioni_sdi.ricevute_riconciliate_fino_al`), che avanza solo quando l'elenco e' stato
// accodato per intero: dopo un fermo, anche lungo, si recupera in piu' giri.
import { createHash } from 'node:crypto'
import { Injectable, Logger } from '@nestjs/common'
import { segnalaErroreJob } from '../../../core/monitoring/segnala-errore-job'
import { nomePulito } from '../../../infrastructure/fatturapa/ricevute/apri-file-fattura'
import { PrismaService } from '../../../infrastructure/persistence/prisma.service'
import type { FatturaRicevutaGrezza, ProviderSdi } from '../../fatturazione/sdi/provider-sdi.port'
import {
  ProviderSdiNonDisponibileError,
  RegistroProviderSdi,
} from '../../fatturazione/sdi/registro-provider-sdi'
import { nelContestoTenant } from '../../pese/nel-contesto-tenant'
import { ConfigurazioneSdiService } from '../configurazione-sdi.service'
import { corpoDaFatturaRicevuta, eMemorizzabile } from '../evento-sdi'
import { segnalaScartoFatturaRicevuta } from './segnala-scarto-fattura-ricevuta'

const GIORNO_MS = 86_400_000
/** Intervallo minimo chiesto al provider: ogni giro ricopre i due giorni precedenti. */
export const FINESTRA_RICONCILIAZIONE_RICEVUTE_MS = 3 * GIORNO_MS
/** Sovrapposizione con l'ultimo giro riuscito. */
const MARGINE_ULTIMO_GIRO_MS = GIORNO_MS
/** Oltre non si va indietro, anche dopo un fermo piu' lungo. */
export const FINESTRA_MASSIMA_RICEVUTE_MS = 60 * GIORNO_MS
/** Fatture accodate o riaperte al massimo per azienda e per giro; le altre al giro dopo. */
export const LIMITE_RICEVUTE_PER_GIRO = 200
/** Attesa massima dell'elenco del provider. */
export const TIMEOUT_ELENCO_RICEVUTE_MS = 30_000
const MOTIVO_ID_NON_VALIDO = 'ID_PROVIDER_NON_VALIDO'
/** Senza questo passo di onboarding il provider non si interroga. */
const PASSO_CODICE_DESTINATARIO = 'CODICE_DESTINATARIO_REGISTRATO'
/** Chiusure dovute a un guasto, non al contenuto: se il provider elenca ancora la fattura si riprova. */
const CHIUSURE_DA_RIAPRIRE = [
  'SCARTATA:PROVIDER_NON_DISPONIBILE',
  'SCARTATA:ERRORE_ARCHIVIAZIONE',
  'ERRORE',
]

export interface EsitoGiroRicezioneSdi {
  /** Fatture elencate dal provider nella finestra. */
  elencate: number
  /** Eventi nuovi o riaperti. */
  accodate: number
  errori: number
}

interface StatoRicezione {
  registrato: boolean
  passoIl: string | null
  finoAl: Date | null
}

interface EventoEsistente {
  id: string
  idFattura: string | null
  chiuso: boolean
  esito: string | null
}

interface DaAccodare {
  idEvento: string
  fattura: FatturaRicevutaGrezza
  riapre: boolean
}

/** `id_evento_provider` di una fattura riconciliata; oltre 100 caratteri, SHA-256 come nel webhook. */
function idEventoRiconciliazione(idProvider: string): string {
  const id = `ric:${idProvider}`
  return id.length <= 100 ? id : impronta(id)
}

const impronta = (testo: string): string =>
  `sha:${createHash('sha256').update(testo, 'utf8').digest('hex')}`

function inizioFinestra(stato: StatoRicezione, ora: Date): Date {
  const adesso = ora.getTime()
  const ultimo = stato.finoAl
    ? stato.finoAl.getTime() - MARGINE_ULTIMO_GIRO_MS
    : Date.parse(stato.passoIl ?? '')
  const minimo = adesso - FINESTRA_RICONCILIAZIONE_RICEVUTE_MS
  const dal = Number.isNaN(ultimo) ? minimo : Math.min(minimo, ultimo)
  return new Date(Math.max(dal, adesso - FINESTRA_MASSIMA_RICEVUTE_MS))
}

@Injectable()
export class RiconciliaFattureRicevuteService {
  private readonly logger = new Logger(RiconciliaFattureRicevuteService.name)
  /** Sostituibile nei test. */
  timeoutElencoMs = TIMEOUT_ELENCO_RICEVUTE_MS

  constructor(
    private readonly prisma: PrismaService,
    private readonly configurazione: ConfigurazioneSdiService,
    private readonly registro: RegistroProviderSdi
  ) {}

  /** Lancia se il provider non da' l'elenco, senza riportarne il messaggio. */
  async giroAzienda(tenantId: string, ora: Date): Promise<EsitoGiroRicezioneSdi> {
    const esito: EsitoGiroRicezioneSdi = { elencate: 0, accodate: 0, errori: 0 }
    const config = await this.configurazione.leggiPerInvio(tenantId)
    if (!config) return esito
    const stato = await this.statoRicezione(tenantId)
    if (!stato?.registrato) return esito
    let provider: ProviderSdi
    try {
      provider = this.registro.trova(config.provider)
    } catch (e) {
      if (e instanceof ProviderSdiNonDisponibileError) {
        this.logger.warn(
          `Provider SDI non disponibile per l'azienda ${tenantId}: fatture ricevute saltate`
        )
        return esito
      }
      throw e
    }

    let elencate: FatturaRicevutaGrezza[]
    try {
      elencate = await this.conTetto(
        provider.fattureRicevute(config.contesto, {
          dal: inizioFinestra(stato, ora),
          al: ora,
        })
      )
    } catch (e) {
      throw new Error(`fatture ricevute: elenco non riuscito (${tipoErrore(e)})`)
    }
    esito.elencate = elencate.length

    let fallite = 0
    let tipoFallimento = ''
    const fallita = (e: unknown): void => {
      fallite++
      tipoFallimento = tipoErrore(e)
      this.logger.warn(`Fattura ricevuta non accodata (azienda ${tenantId}): ${tipoFallimento}`)
    }

    const perEvento = new Map<string, FatturaRicevutaGrezza>()
    let scartate = 0
    for (const f of elencate) {
      if (f.idProvider.trim().length > 0 && eMemorizzabile(f.idProvider)) {
        perEvento.set(idEventoRiconciliazione(f.idProvider), f)
        continue
      }
      try {
        scartate += await this.registraScartata(tenantId, config.provider, f, ora)
      } catch (e) {
        fallita(e)
      }
    }
    esito.errori += scartate
    if (scartate > 0) segnalaScartoFatturaRicevuta(tenantId, MOTIVO_ID_NON_VALIDO)

    const daFare = await this.daAccodare(tenantId, config.provider, perEvento)
    for (const { idEvento, fattura, riapre } of daFare.slice(0, LIMITE_RICEVUTE_PER_GIRO)) {
      try {
        esito.accodate += riapre
          ? await this.riapri(tenantId, config.provider, idEvento)
          : await this.accoda(tenantId, config.provider, idEvento, fattura)
      } catch (e) {
        fallita(e)
      }
    }
    esito.errori += fallite
    if (fallite > 0) {
      segnalaErroreJob(
        'eseguiRicezione',
        new Error(`fatture ricevute: accodamento non riuscito (${tipoFallimento})`),
        { tenantId }
      )
    }

    const oltre = daFare.length - LIMITE_RICEVUTE_PER_GIRO
    if (oltre > 0) {
      this.logger.warn(
        `Fatture ricevute dell'azienda ${tenantId}: ${oltre} oltre il limite, al giro dopo`
      )
    } else if (fallite === 0) {
      await this.avanza(tenantId, config.provider, ora)
    }
    return esito
  }

  /** Nell'ordine dell'elenco: le fatture senza evento e quelle con un evento da riaprire. */
  private async daAccodare(
    tenantId: string,
    provider: string,
    perEvento: Map<string, FatturaRicevutaGrezza>
  ): Promise<DaAccodare[]> {
    const chiavi = [...perEvento.keys()]
    const idFatture = [...perEvento.values()].map(f => f.idProvider)
    const esistenti = await nelContestoTenant(
      tenantId,
      async () =>
        this.prisma.$queryRaw<EventoEsistente[]>`
        SELECT id_evento_provider AS id, corpo->>'idFatturaProvider' AS "idFattura",
               elaborato_il IS NOT NULL AS chiuso, esito_elaborazione AS esito
        FROM "eventi_sdi_ricevuti"
        WHERE tenant_id = ${tenantId}::uuid AND provider = ${provider}
          AND (id_evento_provider = ANY(${chiavi}::text[])
            OR (corpo->>'idFatturaProvider' = ANY(${idFatture}::text[])
              AND esito_elaborazione IN ('ARCHIVIATA', 'GIA_PRESENTE')))`
    )
    const perChiave = new Map(esistenti.map(e => [e.id, e]))
    // Chiuse bene da un evento qualsiasi, anche del webhook.
    const concluse = new Set(
      esistenti
        .filter(e => e.esito === 'ARCHIVIATA' || e.esito === 'GIA_PRESENTE')
        .map(e => e.idFattura)
    )
    return [...perEvento].flatMap(([idEvento, fattura]): DaAccodare[] => {
      if (concluse.has(fattura.idProvider)) return []
      const e = perChiave.get(idEvento)
      if (!e) return [{ idEvento, fattura, riapre: false }]
      const riapre = e.chiuso && CHIUSURE_DA_RIAPRIRE.includes(e.esito ?? '')
      return riapre ? [{ idEvento, fattura, riapre }] : []
    })
  }

  private accoda(
    tenantId: string,
    provider: string,
    idEvento: string,
    fattura: FatturaRicevutaGrezza
  ): Promise<number> {
    const corpo = JSON.stringify(corpoDaFatturaRicevuta(fattura))
    return nelContestoTenant(
      tenantId,
      async () =>
        this.prisma.$executeRaw`
        INSERT INTO "eventi_sdi_ricevuti" (tenant_id, provider, id_evento_provider, corpo)
        VALUES (${tenantId}::uuid, ${provider}, ${idEvento}, ${corpo}::jsonb)
        ON CONFLICT (tenant_id, provider, id_evento_provider) DO NOTHING`
    )
  }

  /**
   * Id del provider vuoto o non salvabile: il file non si potra' mai scaricare. Come fa il webhook,
   * l'evento entra gia' chiuso, senza quel valore, perche' compaia fra gli scartati una volta sola.
   */
  private registraScartata(
    tenantId: string,
    provider: string,
    fattura: FatturaRicevutaGrezza,
    ora: Date
  ): Promise<number> {
    const corpo = JSON.stringify({
      tipoEvento: 'FATTURA_RICEVUTA',
      nomeFile: nomePulito(fattura.nomeFile),
    })
    return nelContestoTenant(
      tenantId,
      async () =>
        this.prisma.$executeRaw`
        INSERT INTO "eventi_sdi_ricevuti"
          (tenant_id, provider, id_evento_provider, corpo, elaborato_il, esito_elaborazione)
        VALUES (${tenantId}::uuid, ${provider}, ${impronta(`ric:${fattura.idProvider}`)},
                ${corpo}::jsonb, ${ora}::timestamptz, ${`SCARTATA:${MOTIVO_ID_NON_VALIDO}`})
        ON CONFLICT (tenant_id, provider, id_evento_provider) DO NOTHING`
    )
  }

  /** Azzera anche l'esito: l'elaborazione vi tiene l'istante del primo errore. */
  private riapri(tenantId: string, provider: string, idEvento: string): Promise<number> {
    return nelContestoTenant(
      tenantId,
      async () =>
        this.prisma.$executeRaw`
        UPDATE "eventi_sdi_ricevuti" SET elaborato_il = NULL, esito_elaborazione = NULL
        WHERE tenant_id = ${tenantId}::uuid AND provider = ${provider}
          AND id_evento_provider = ${idEvento} AND elaborato_il IS NOT NULL
          AND esito_elaborazione = ANY(${CHIUSURE_DA_RIAPRIRE}::text[])`
    )
  }

  private async statoRicezione(tenantId: string): Promise<StatoRicezione | undefined> {
    const righe = await nelContestoTenant(
      tenantId,
      async () =>
        this.prisma.$queryRaw<StatoRicezione[]>`
        SELECT onboarding ? ${PASSO_CODICE_DESTINATARIO}::text AS registrato,
               onboarding -> ${PASSO_CODICE_DESTINATARIO}::text ->> 'il' AS "passoIl",
               ricevute_riconciliate_fino_al AS "finoAl"
        FROM "configurazioni_sdi" WHERE tenant_id = ${tenantId}::uuid`
    )
    return righe[0]
  }

  /** Non tocca versione ne' `updated_at`: non e' una modifica della configurazione. */
  private async avanza(tenantId: string, provider: string, ora: Date): Promise<void> {
    await nelContestoTenant(
      tenantId,
      async () =>
        this.prisma.$executeRaw`
        UPDATE "configurazioni_sdi" SET ricevute_riconciliate_fino_al = ${ora}::timestamptz
        WHERE tenant_id = ${tenantId}::uuid AND provider = ${provider}`
    )
  }

  /** Il risultato della chiamata, o un errore dopo il tetto; il timer si ripulisce sempre. */
  private async conTetto<T>(promessa: Promise<T>): Promise<T> {
    promessa.catch(() => undefined)
    let timer: NodeJS.Timeout | undefined
    const scaduto = new Promise<never>((_, rifiuta) => {
      timer = setTimeout(
        () => rifiuta(Object.assign(new Error('tempo scaduto'), { name: 'TempoScaduto' })),
        this.timeoutElencoMs
      )
    })
    try {
      return await Promise.race([promessa, scaduto])
    } finally {
      clearTimeout(timer)
    }
  }
}

/** Solo codice o nome: il messaggio puo' citare dati della fattura. */
function tipoErrore(errore: unknown): string {
  const { code, name } = (errore ?? {}) as { code?: unknown; name?: unknown }
  return typeof code === 'string' ? code : typeof name === 'string' ? name : 'errore'
}
