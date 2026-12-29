// Polling di ripiego delle fatture passive di UNA azienda (4.5p): se un webhook va perso, la fattura non
// arriverebbe mai. La chiama `SdiFattureRicevuteJob` ogni 6 ore.
//
// Qui si accodano soltanto eventi nell'inbox del webhook (`eventi_sdi_ricevuti`): scarico, lettura e
// archivio li fa `SdiEventiJob`. La dedup e' sugli eventi, non sul file archiviato: se la fattura c'era
// gia' (es. caricata a mano) il file puo' non essere stato salvato, e la si riaccoderebbe a ogni giro.
// Un evento di riconciliazione chiuso per un guasto si riapre, cercandolo nell'inbox (la fattura puo'
// essere gia' fuori dall'intervallo chiesto); uno scarto per il contenuto, o che una persona ha segnato
// come risolto, resta chiuso. Tutti i confronti
// valgono dentro un ambiente: gli id di prova e di produzione possono coincidere. Gli eventi del webhook
// si riconoscono dal `canale` (o, i piu' vecchi, dall'ambiente assente) e non si riaprono.
//
// L'intervallo chiesto al provider parte dall'ultimo giro andato a buon fine
// (`configurazioni_sdi.ricevute_riconciliate_fino_al`), che avanza solo quando l'elenco e' stato
// accodato per intero, comprese le riaperture che dipendono dall'elenco: dopo un fermo, anche lungo,
// si recupera in piu' giri.
import { createHash } from 'node:crypto'
import { Injectable, Logger } from '@nestjs/common'
import { Prisma } from '@prisma/client'
import {
  cessionarioEAzienda,
  type IdentitaAzienda,
  type IdentitaFiscaleXml,
} from '../../../domain/fatturazione/ricevute/identita-fiscale'
import { segnalaErroreJob } from '../../../core/monitoring/segnala-errore-job'
import { nomePulito } from '../../../infrastructure/fatturapa/ricevute/apri-file-fattura'
import type { AmbienteSdi, PassoOnboardingSdi } from '../../../domain/fatturazione/sdi/codici'
import { PrismaService } from '../../../infrastructure/persistence/prisma.service'
import type {
  ContestoProvider,
  FatturaRicevutaGrezza,
  ProviderSdi,
} from '../../fatturazione/sdi/provider-sdi.port'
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
const PASSO_CODICE_DESTINATARIO: PassoOnboardingSdi = 'CODICE_DESTINATARIO_REGISTRATO'
/** Chiusure dovute a un guasto, non al contenuto: quando il provider risponde si riprova. */
const CHIUSURE_DA_RIAPRIRE = [
  'SCARTATA:PROVIDER_NON_DISPONIBILE',
  'SCARTATA:AMBIENTE_DIVERSO',
  'SCARTATA:ERRORE_ARCHIVIAZIONE',
  'ERRORE',
]
/** Il provider ha risposto di non averla: si riprova solo se la elenca ancora. */
const CHIUSURA_NON_DISPONIBILE = 'SCARTATA:FATTURA_NON_DISPONIBILE'
/**
 * Esiti di un evento (anche del webhook) dopo i quali la stessa fattura non si scarica piu': e' in
 * archivio, oppure il suo contenuto non e' accettabile e riscaricarla darebbe lo stesso scarto.
 */
const CHIUSURE_DEFINITIVE = [
  'ARCHIVIATA',
  'GIA_PRESENTE',
  'SCARTATA:FILE_NON_VALIDO',
  'SCARTATA:CESSIONARIO_DIVERSO',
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
  /** Da quando vale il collegamento di ora; null = da sempre. */
  collegamentoDal: Date | null
  /** Credenziali (cifrate) e id di configurazione: dicono di quale account e' l'elenco. */
  credenziali: string | null
  idConfigurazione: string | null
}

interface Collegamento {
  provider: string
  ambiente: AmbienteSdi
}

interface Riapertura {
  idEvento: string
  /** Si riapre solo perche' la fattura e' nell'elenco di ora: fuori dalla finestra non lo sarebbe piu'. */
  soloSeElencata: boolean
}

interface NuovaFattura {
  idEvento: string
  fattura: FatturaRicevutaGrezza
}

/** `id_evento_provider` di una fattura riconciliata; oltre 100 caratteri, SHA-256 come nel webhook. */
function idEventoRiconciliazione(ambiente: AmbienteSdi, idProvider: string): string {
  const id = `ric:${ambiente}:${idProvider}`
  return id.length <= 100 ? id : impronta(id)
}

const impronta = (testo: string): string =>
  `sha:${createHash('sha256').update(testo, 'utf8').digest('hex')}`

/** `tagliata`: il tetto di 60 giorni ha lasciato fuori una parte dell'intervallo. */
function inizioFinestra(stato: StatoRicezione, ora: Date): { dal: Date; tagliata: boolean } {
  const adesso = ora.getTime()
  const ultimo = stato.finoAl
    ? stato.finoAl.getTime() - MARGINE_ULTIMO_GIRO_MS
    : Date.parse(stato.passoIl ?? '')
  const minimo = adesso - FINESTRA_RICONCILIAZIONE_RICEVUTE_MS
  const voluto = Number.isNaN(ultimo) ? minimo : Math.min(minimo, ultimo)
  const tetto = adesso - FINESTRA_MASSIMA_RICEVUTE_MS
  return { dal: new Date(Math.max(voluto, tetto)), tagliata: voluto < tetto }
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
    // Letto PRIMA delle credenziali: se cambiano in mezzo, `avanza` non trova piu' la riga.
    const stato = await this.statoRicezione(tenantId)
    if (!stato?.registrato) return esito
    const config = await this.configurazione.leggiPerInvio(tenantId)
    if (!config) return esito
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

    const intestataria = await this.intestataria(tenantId, config.contesto)

    const { dal, tagliata } = inizioFinestra(stato, ora)
    if (tagliata) {
      this.logger.warn(
        `Fatture ricevute dell'azienda ${tenantId}: intervallo limitato a 60 giorni, le precedenti non si recuperano`
      )
    }
    let elencate: FatturaRicevutaGrezza[]
    try {
      elencate = await this.conTetto(provider.fattureRicevute(config.contesto, { dal, al: ora }))
    } catch (e) {
      throw new Error(`fatture ricevute: elenco non riuscito (${tipoErrore(e)})`)
    }
    let fallite = 0
    let tipoFallimento = ''
    const fallita = (e: unknown): void => {
      fallite++
      tipoFallimento = tipoErrore(e)
      this.logger.warn(`Fattura ricevuta non accodata (azienda ${tenantId}): ${tipoFallimento}`)
    }

    if (intestataria) {
      elencate = this.soloProprie(tenantId, intestataria, elencate)
    }
    esito.elencate = elencate.length

    const perEvento = new Map<string, FatturaRicevutaGrezza>()
    let scartate = 0
    for (const f of elencate) {
      if (intestataria && !haCessionario(f)) {
        // Potrebbe essere di chiunque: accodarla mostrerebbe a un'azienda i dati di un'altra.
        fallita({ name: 'CessionarioAssente' })
        continue
      }
      if (f.idProvider.trim().length > 0 && eMemorizzabile(f.idProvider)) {
        perEvento.set(idEventoRiconciliazione(config.ambiente, f.idProvider), f)
        continue
      }
      try {
        scartate += await this.registraScartata(tenantId, config, f, ora)
      } catch (e) {
        fallita(e)
      }
    }
    esito.errori += scartate
    if (scartate > 0) segnalaScartoFatturaRicevuta(tenantId, MOTIVO_ID_NON_VALIDO)

    const nuove = await this.nuove(tenantId, config, perEvento)
    for (const { idEvento, fattura } of nuove.slice(0, LIMITE_RICEVUTE_PER_GIRO)) {
      try {
        esito.accodate += await this.accoda(tenantId, config, idEvento, fattura)
      } catch (e) {
        fallita(e)
      }
    }
    // Quello che si perderebbe se la data avanzasse: il giro dopo chiede un elenco piu' corto.
    let daElencareAncora = fallite

    // Le nuove hanno la precedenza: le riaperture usano i posti rimasti.
    const posti = LIMITE_RICEVUTE_PER_GIRO - Math.min(nuove.length, LIMITE_RICEVUTE_PER_GIRO)
    const elencateOra = [...perEvento.values()].map(f => f.idProvider)
    const riaperture = await this.daRiaprire(
      tenantId,
      config,
      { elencateOra, collegamentoDal: stato.collegamentoDal },
      ora
    )
    for (const { idEvento, soloSeElencata } of riaperture.slice(0, posti)) {
      try {
        esito.accodate += await this.riapri(tenantId, config.provider, idEvento)
      } catch (e) {
        fallita(e)
        if (soloSeElencata) daElencareAncora++
      }
    }
    daElencareAncora += riaperture.slice(posti).filter(r => r.soloSeElencata).length
    esito.errori += fallite
    if (fallite > 0) {
      segnalaErroreJob(
        'eseguiRicezione',
        new Error(`fatture ricevute: accodamento non riuscito (${tipoFallimento})`),
        { tenantId }
      )
    }

    const oltre = nuove.length - LIMITE_RICEVUTE_PER_GIRO
    if (oltre > 0) {
      this.logger.warn(
        `Fatture ricevute dell'azienda ${tenantId}: ${oltre} oltre il limite, al giro dopo`
      )
    } else if (daElencareAncora === 0) {
      await this.avanza(tenantId, config, stato, ora)
    }
    return esito
  }

  /**
   * Con l'account di piattaforma l'elenco puo' contenere le fatture di piu' aziende: serve sapere di
   * chi tenerle, e senza l'id di configurazione il provider non si interroga nemmeno. Null con le
   * credenziali proprie dell'azienda.
   */
  private async intestataria(
    tenantId: string,
    { credenziali, idConfigurazioneProvider }: ContestoProvider
  ): Promise<IdentitaAzienda | null> {
    if (credenziali !== null) return null
    if (!idConfigurazioneProvider?.trim()) {
      throw new Error('fatture ricevute: account di piattaforma senza id di configurazione')
    }
    const azienda = await nelContestoTenant(tenantId, () =>
      this.prisma.tenant.findUnique({
        where: { id: tenantId },
        select: { partitaIva: true, codiceFiscale: true },
      })
    )
    if (!azienda?.partitaIva?.trim() && !azienda?.codiceFiscale?.trim()) {
      throw new Error('fatture ricevute: azienda senza identita fiscale su account di piattaforma')
    }
    return azienda
  }

  /**
   * Via le fatture di altre aziende, segnalate (senza i loro dati): o il provider non filtra, o
   * l'identita' fiscale dell'azienda e' sbagliata. Quelle senza cessionario restano: si segnalano poi.
   */
  private soloProprie(
    tenantId: string,
    azienda: IdentitaAzienda,
    elencate: FatturaRicevutaGrezza[]
  ): FatturaRicevutaGrezza[] {
    const tenute = elencate.filter(
      f => !haCessionario(f) || cessionarioEAzienda(f.cessionario, azienda)
    )
    const estranee = elencate.length - tenute.length
    if (estranee > 0) {
      this.logger.warn(
        `Fatture ricevute dell'azienda ${tenantId}: ${estranee} di altre aziende, ignorate`
      )
      segnalaErroreJob(
        'eseguiRicezione',
        new Error("fatture ricevute: fatture di altre aziende nell'elenco del provider"),
        { tenantId, numero: String(estranee) }
      )
    }
    return tenute
  }

  /** Nell'ordine dell'elenco: le fatture senza evento e non gia' chiuse in via definitiva. */
  private async nuove(
    tenantId: string,
    { provider, ambiente }: Collegamento,
    perEvento: Map<string, FatturaRicevutaGrezza>
  ): Promise<NuovaFattura[]> {
    const idFatture = [...perEvento.values()].map(f => f.idProvider)
    // `left(..., 200)` e' la chiave dell'indice: si accompagna sempre al confronto intero.
    const iniziali = Prisma.sql`ARRAY(SELECT left(x, 200) FROM unnest(${idFatture}::text[]) x)`
    const { accodate, concluse } = await nelContestoTenant(tenantId, async () => ({
      accodate: await this.prisma.$queryRaw<{ id: string }[]>`
        SELECT corpo->>'idFatturaProvider' AS id FROM "eventi_sdi_ricevuti"
        WHERE tenant_id = ${tenantId}::uuid AND provider = ${provider}
          AND corpo->>'tipoEvento' = 'FATTURA_RICEVUTA'
          AND corpo->>'ambiente' = ${ambiente}
          AND corpo->>'canale' IS DISTINCT FROM 'WEBHOOK'
          AND left(corpo->>'idFatturaProvider', 200) = ANY(${iniziali})
          AND corpo->>'idFatturaProvider' = ANY(${idFatture}::text[])`,
      // Chiuse in via definitiva da un evento qualsiasi, anche del webhook. Quelli senza ambiente
      // non bastano: potrebbero essere dell'altro, e uno scarico in piu' costa meno di una perdita.
      concluse: await this.prisma.$queryRaw<{ id: string }[]>`
        SELECT corpo->>'idFatturaProvider' AS id FROM "eventi_sdi_ricevuti"
        WHERE tenant_id = ${tenantId}::uuid AND provider = ${provider}
          AND corpo->>'tipoEvento' = 'FATTURA_RICEVUTA'
          AND corpo->>'ambiente' = ${ambiente}
          AND esito_elaborazione = ANY(${CHIUSURE_DEFINITIVE}::text[])
          AND left(corpo->>'idFatturaProvider', 200) = ANY(${iniziali})
          AND corpo->>'idFatturaProvider' = ANY(${idFatture}::text[])`,
    }))
    const note = new Set([...accodate, ...concluse].map(e => e.id))
    return [...perEvento]
      .filter(([, f]) => !note.has(f.idProvider))
      .map(([idEvento, fattura]) => ({ idEvento, fattura }))
  }

  /**
   * Eventi di riconciliazione di questo ambiente chiusi per un guasto, da quello chiuso da piu' tempo.
   * Quelli arrivati con un altro account solo se il provider di ora elenca la fattura: con le
   * credenziali nuove lo scarico delle altre darebbe un errore al giorno per 60 giorni.
   */
  private async daRiaprire(
    tenantId: string,
    config: Collegamento,
    { elencateOra, collegamentoDal }: { elencateOra: string[]; collegamentoDal: Date | null },
    ora: Date
  ): Promise<Riapertura[]> {
    const ricevutiDal = new Date(ora.getTime() - FINESTRA_MASSIMA_RICEVUTE_MS)
    return nelContestoTenant(
      tenantId,
      async () =>
        this.prisma.$queryRaw<Riapertura[]>`
        SELECT e.id_evento_provider AS "idEvento",
               (e.esito_elaborazione = ${CHIUSURA_NON_DISPONIBILE}
                 OR COALESCE(e.ricevuto_il < ${collegamentoDal}::timestamptz, false))
                 AS "soloSeElencata"
        FROM "eventi_sdi_ricevuti" e
        WHERE e.tenant_id = ${tenantId}::uuid AND e.provider = ${config.provider}
          AND e.corpo->>'ambiente' = ${config.ambiente}
          AND e.corpo->>'canale' IS DISTINCT FROM 'WEBHOOK'
          AND e.elaborato_il IS NOT NULL AND e.risolto_il IS NULL
          AND (
            (e.esito_elaborazione = ANY(${CHIUSURE_DA_RIAPRIRE}::text[])
              AND (${collegamentoDal}::timestamptz IS NULL
                OR e.ricevuto_il >= ${collegamentoDal}::timestamptz))
            OR (e.esito_elaborazione = ANY(${[...CHIUSURE_DA_RIAPRIRE, CHIUSURA_NON_DISPONIBILE]}::text[])
              AND e.corpo->>'idFatturaProvider' = ANY(${elencateOra}::text[])))
          AND e.ricevuto_il >= ${ricevutiDal}::timestamptz
          AND NOT EXISTS (
            SELECT 1 FROM "eventi_sdi_ricevuti" b
            WHERE b.tenant_id = e.tenant_id AND b.provider = e.provider
              AND b.corpo->>'tipoEvento' = 'FATTURA_RICEVUTA'
              AND b.corpo->>'ambiente' = ${config.ambiente}
              AND b.esito_elaborazione = ANY(${CHIUSURE_DEFINITIVE}::text[])
              AND left(b.corpo->>'idFatturaProvider', 200) = left(e.corpo->>'idFatturaProvider', 200)
              AND b.corpo->>'idFatturaProvider' = e.corpo->>'idFatturaProvider')
        ORDER BY e.elaborato_il, e.id`
    )
  }

  private accoda(
    tenantId: string,
    config: Collegamento,
    idEvento: string,
    fattura: FatturaRicevutaGrezza
  ): Promise<number> {
    const corpo = JSON.stringify(corpoDaFatturaRicevuta(fattura, config.ambiente))
    return nelContestoTenant(
      tenantId,
      async () =>
        this.prisma.$executeRaw`
        INSERT INTO "eventi_sdi_ricevuti" (tenant_id, provider, id_evento_provider, corpo)
        VALUES (${tenantId}::uuid, ${config.provider}, ${idEvento}, ${corpo}::jsonb)
        ON CONFLICT (tenant_id, provider, id_evento_provider) DO NOTHING`
    )
  }

  /** Azzera anche esito e tentativi: l'elaborazione vi tiene l'istante del primo errore e quanti sono. */
  private riapri(tenantId: string, provider: string, idEvento: string): Promise<number> {
    return nelContestoTenant(
      tenantId,
      async () =>
        this.prisma.$executeRaw`
        UPDATE "eventi_sdi_ricevuti"
        SET elaborato_il = NULL, esito_elaborazione = NULL, tentativi = 0,
            in_carico_fino_al = NULL
        WHERE tenant_id = ${tenantId}::uuid AND provider = ${provider}
          AND id_evento_provider = ${idEvento} AND elaborato_il IS NOT NULL
          AND risolto_il IS NULL
          AND esito_elaborazione = ANY(${[...CHIUSURE_DA_RIAPRIRE, CHIUSURA_NON_DISPONIBILE]}::text[])`
    )
  }

  /**
   * Id del provider vuoto o non salvabile: il file non si potra' mai scaricare. Come fa il webhook,
   * l'evento entra gia' chiuso, senza quel valore, perche' compaia fra gli scartati una volta sola.
   */
  private registraScartata(
    tenantId: string,
    { provider, ambiente }: Collegamento,
    fattura: FatturaRicevutaGrezza,
    ora: Date
  ): Promise<number> {
    const corpo = JSON.stringify({
      tipoEvento: 'FATTURA_RICEVUTA',
      nomeFile: nomePulito(fattura.nomeFile),
      ambiente,
    })
    return nelContestoTenant(
      tenantId,
      async () =>
        this.prisma.$executeRaw`
        INSERT INTO "eventi_sdi_ricevuti"
          (tenant_id, provider, id_evento_provider, corpo, elaborato_il, esito_elaborazione)
        VALUES (${tenantId}::uuid, ${provider},
                ${impronta(`ric:${ambiente}:${fattura.idProvider}`)}, ${corpo}::jsonb, ${ora}::timestamptz,
                ${`SCARTATA:${MOTIVO_ID_NON_VALIDO}`})
        ON CONFLICT (tenant_id, provider, id_evento_provider) DO NOTHING`
    )
  }

  private async statoRicezione(tenantId: string): Promise<StatoRicezione | undefined> {
    const righe = await nelContestoTenant(
      tenantId,
      async () =>
        this.prisma.$queryRaw<StatoRicezione[]>`
        SELECT credenziali_cifrate AS credenziali,
               id_configurazione_provider AS "idConfigurazione",
               onboarding ? ${PASSO_CODICE_DESTINATARIO}::text AS registrato,
               onboarding -> ${PASSO_CODICE_DESTINATARIO}::text ->> 'il' AS "passoIl",
               ricevute_riconciliate_fino_al AS "finoAl",
               collegamento_dal AS "collegamentoDal"
        FROM "configurazioni_sdi" WHERE tenant_id = ${tenantId}::uuid`
    )
    return righe[0]
  }

  /**
   * Non tocca versione ne' `updated_at`: non e' una modifica della configurazione. Se intanto e'
   * cambiato il collegamento (provider, ambiente, credenziali, id di configurazione) la data resta
   * azzerata.
   */
  private async avanza(
    tenantId: string,
    config: Collegamento,
    stato: StatoRicezione,
    ora: Date
  ): Promise<void> {
    await nelContestoTenant(
      tenantId,
      async () =>
        this.prisma.$executeRaw`
        UPDATE "configurazioni_sdi" SET ricevute_riconciliate_fino_al = ${ora}::timestamptz
        WHERE tenant_id = ${tenantId}::uuid AND provider = ${config.provider}
          AND ambiente = ${config.ambiente}
          AND credenziali_cifrate IS NOT DISTINCT FROM ${stato.credenziali}::text
          AND id_configurazione_provider IS NOT DISTINCT FROM ${stato.idConfigurazione}::text`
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

function haCessionario(
  f: FatturaRicevutaGrezza
): f is FatturaRicevutaGrezza & { cessionario: IdentitaFiscaleXml } {
  return !!(f.cessionario?.idCodice?.trim() || f.cessionario?.codiceFiscale?.trim())
}

/** Solo codice o nome: il messaggio puo' citare dati della fattura. */
function tipoErrore(errore: unknown): string {
  const { code, name } = (errore ?? {}) as { code?: unknown; name?: unknown }
  return typeof code === 'string' ? code : typeof name === 'string' ? name : 'errore'
}
