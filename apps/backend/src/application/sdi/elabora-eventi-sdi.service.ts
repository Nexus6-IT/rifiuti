// Elaborazione dell'inbox del webhook SDI di UNA azienda (4.5c, piano §4.5): `eventi_sdi_ricevuti`.
// Due giri distinti, che `SdiEventiJob` lancia azienda per azienda (i test li chiamano direttamente):
// - `giroAzienda`: notifiche delle fatture emesse -> `notifiche_sdi` -> ricalcolo dello stato. Tutto
//   locale, gira anche con gli invii spenti;
// - `giroFatturePassive` (4.5p): scarico dal provider e archivio, un file alla volta. Sta a parte
//   perche' un provider lento o un file rotto non devono fermare le notifiche.
//
// Ogni evento e' elaborato per conto suo e l'elaborazione e' idempotente (dedup delle notifiche e
// dell'archivio, UPDATE condizionato). Per le notifiche basta che il segno finale `elaborato_il` sia
// condizionato a `IS NULL`. Una passiva dipende invece dalla rete: due istanze insieme potrebbero avere
// una lo scarico riuscito e l'altra un errore, e scartare una fattura che si sta archiviando. Percio'
// chi la elabora prima la prende (`in_carico_fino_al`), e senza la presa non scrive ne' errori ne' scarti.
import { Injectable, Logger } from '@nestjs/common'
import { PrismaService } from '../../infrastructure/persistence/prisma.service'
import { nelContestoTenant } from '../pese/nel-contesto-tenant'
import { segnalaErroreJob } from '../../core/monitoring/segnala-errore-job'
import type { AmbienteSdi, CodiceProviderSdi } from '../../domain/fatturazione/sdi/codici'
import { fatturaRicevutaDaCorpo, notificaDaCorpo } from './evento-sdi'
import { RegistraNotificheSdiService } from './registra-notifiche-sdi.service'
import {
  ErroreScaricoFattura,
  RiceviFatturaSdiService,
} from './ricevute/ricevi-fattura-sdi.service'
import { segnalaScartoFatturaRicevuta } from './ricevute/segnala-scarto-fattura-ricevuta'

/** Eventi elaborati al massimo per azienda e per giro. */
export const LIMITE_EVENTI_PER_GIRO = 100
/** Un evento che non trova la sua trasmissione dopo cosi' tanto si chiude come sconosciuto. */
export const ATTESA_MASSIMA_TRASMISSIONE_SDI_MS = 24 * 3_600_000
/** Errori di una fattura passiva, contati dal primo, dopo i quali l'evento si scarta. */
export const DURATA_MASSIMA_ERRORI_PASSIVA_MS = 24 * 3_600_000
/** Come sopra, quando il provider risponde che la fattura non c'e'. */
export const DURATA_MASSIMA_NON_SCARICABILE_MS = 3_600_000
/** Tentativi falliti prima di scartare: dopo un fermo lungo il tempo da solo non basta. */
export const TENTATIVI_MINIMI_PRIMA_DELLO_SCARTO = 5
/** Scarichi falliti di fila dopo i quali il resto dell'azienda aspetta il giro dopo. */
export const SCARICHI_FALLITI_MASSIMI_DI_FILA = 3
/** Durata della presa: oltre il tetto dello scarico e l'archiviazione. Dopo un crash scade da se'. */
const DURATA_PRESA_SECONDI = 5 * 60
/** `esito_elaborazione` di una passiva in errore: il prefisso, poi l'istante ISO del primo errore. */
const PREFISSO_ERRORE_PASSIVA = 'ERRORE_DAL:'

/**
 * Notifica trattenuta da oltre 24 ore: potrebbe spettare a un invio ancora senza esito, quindi non si
 * chiude. In ordine alfabetico viene dopo gli altri esiti di attesa: nel giro passa per ultima.
 */
const TRATTENUTA = 'TRATTENUTA_INVIO_IN_SOSPESO'

export interface EsitoGiroEventiSdi {
  elaborati: number
  /** Eventi la cui trasmissione non e' ancora nota (webhook arrivato prima dell'esito dell'invio). */
  inAttesa: number
  scartati: number
  errori: number
}

interface EventoDaElaborare {
  id: string
  provider: string
  corpo: unknown
  ricevutoIl: Date
  esito: string | null
}

interface EventoPassivoDaElaborare {
  id: string
  provider: string
  corpo: unknown
}

interface Presa {
  /** Scadenza della presa, che la identifica. */
  finoAl: Date
  esitoPrecedente: string | null
  tentativi: number
}

const attesaScaduta = (e: EventoDaElaborare, ora: Date): boolean =>
  ora.getTime() - new Date(e.ricevutoIl).getTime() > ATTESA_MASSIMA_TRASMISSIONE_SDI_MS

/** Motivo dello scarto finale e attesa dal primo errore prima di arrivarci. */
function scartoPer(errore: unknown): { motivo: string; attesa: number } {
  if (!(errore instanceof ErroreScaricoFattura)) {
    return { motivo: 'ERRORE_ARCHIVIAZIONE', attesa: DURATA_MASSIMA_ERRORI_PASSIVA_MS }
  }
  return errore.permanente
    ? { motivo: 'FATTURA_NON_DISPONIBILE', attesa: DURATA_MASSIMA_NON_SCARICABILE_MS }
    : { motivo: 'PROVIDER_NON_DISPONIBILE', attesa: DURATA_MASSIMA_ERRORI_PASSIVA_MS }
}

@Injectable()
export class ElaboraEventiSdiService {
  private readonly logger = new Logger(ElaboraEventiSdiService.name)

  constructor(
    private readonly prisma: PrismaService,
    private readonly notifiche: RegistraNotificheSdiService,
    private readonly ricevute: RiceviFatturaSdiService
  ) {}

  async giroAzienda(tenantId: string, ora: Date): Promise<EsitoGiroEventiSdi> {
    const esito: EsitoGiroEventiSdi = { elaborati: 0, inAttesa: 0, scartati: 0, errori: 0 }
    const eventi = await nelContestoTenant(
      tenantId,
      async () =>
        this.prisma.$queryRaw<EventoDaElaborare[]>`
        SELECT id::text AS id, provider, corpo, ricevuto_il AS "ricevutoIl",
               esito_elaborazione AS esito
        FROM "eventi_sdi_ricevuti"
        WHERE tenant_id = ${tenantId}::uuid AND elaborato_il IS NULL
          AND corpo->>'tipoEvento' IS DISTINCT FROM 'FATTURA_RICEVUTA'
        ORDER BY esito_elaborazione NULLS FIRST, ricevuto_il, id LIMIT ${LIMITE_EVENTI_PER_GIRO}::int`
    )
    for (const e of eventi) {
      try {
        const r = await this.elaboraUno(tenantId, e, ora)
        esito[r]++
      } catch (errore) {
        esito.errori++
        this.registraErrore(tenantId, e.id, errore)
        await this.segnaErrore(tenantId, e, ora).catch(() => undefined)
      }
    }
    return esito
  }

  /**
   * Fatture passive dell'azienda: prima quelle mai provate, poi quelle in errore in ordine casuale,
   * cosi' pochi file rotti non tengono fuori gli altri. `continua` si chiede prima di ogni evento.
   */
  async giroFatturePassive(
    tenantId: string,
    ora: Date,
    continua: () => boolean = () => true
  ): Promise<EsitoGiroEventiSdi> {
    const esito: EsitoGiroEventiSdi = { elaborati: 0, inAttesa: 0, scartati: 0, errori: 0 }
    const eventi = await nelContestoTenant(
      tenantId,
      async () =>
        this.prisma.$queryRaw<EventoPassivoDaElaborare[]>`
        SELECT id::text AS id, provider, corpo FROM "eventi_sdi_ricevuti"
        WHERE tenant_id = ${tenantId}::uuid AND elaborato_il IS NULL
          AND (in_carico_fino_al IS NULL OR in_carico_fino_al <= clock_timestamp())
          AND corpo->>'tipoEvento' = 'FATTURA_RICEVUTA'
        ORDER BY esito_elaborazione IS NOT NULL,
          CASE WHEN esito_elaborazione IS NULL THEN ricevuto_il END, random()
        LIMIT ${LIMITE_EVENTI_PER_GIRO}::int`
    )
    let scarichiFallitiDiFila = 0
    for (const e of eventi) {
      if (!continua() || scarichiFallitiDiFila >= SCARICHI_FALLITI_MASSIMI_DI_FILA) break
      const presa = await this.prendi(tenantId, e.id)
      if (!presa) continue
      try {
        esito[await this.elaboraPassiva(tenantId, e, presa, ora)]++
        scarichiFallitiDiFila = 0
      } catch (errore) {
        esito.errori++
        // Una fattura che manca non dice che il provider e' giu': le altre si provano.
        const providerGiu = errore instanceof ErroreScaricoFattura && !errore.permanente
        scarichiFallitiDiFila = providerGiu ? scarichiFallitiDiFila + 1 : 0
        this.registraErrore(tenantId, e.id, errore)
        await this.segnaErrorePassiva(tenantId, e.id, presa, ora, errore).catch(() => undefined)
      }
    }
    return esito
  }

  /** Prende l'evento, se e' ancora aperto e libero; con l'orologio del database, comune a tutti. */
  private async prendi(tenantId: string, id: string): Promise<Presa | undefined> {
    const righe = await nelContestoTenant(
      tenantId,
      async () =>
        this.prisma.$queryRaw<Presa[]>`
        UPDATE "eventi_sdi_ricevuti"
        SET in_carico_fino_al = clock_timestamp() + make_interval(secs => ${DURATA_PRESA_SECONDI}::int)
        WHERE id = ${id}::uuid AND tenant_id = ${tenantId}::uuid AND elaborato_il IS NULL
          AND (in_carico_fino_al IS NULL OR in_carico_fino_al <= clock_timestamp())
        RETURNING in_carico_fino_al AS "finoAl", esito_elaborazione AS "esitoPrecedente", tentativi`
    )
    return righe[0]
  }

  private async elaboraPassiva(
    tenantId: string,
    e: EventoPassivoDaElaborare,
    presa: Presa,
    ora: Date
  ): Promise<'elaborati' | 'scartati'> {
    const fattura = fatturaRicevutaDaCorpo(e.corpo)
    if (!fattura) {
      await this.chiudi(tenantId, e.id, ora, 'CORPO_NON_VALIDO')
      return 'scartati'
    }
    const esito = await this.ricevute.elabora(tenantId, e.provider as CodiceProviderSdi, fattura)
    if (esito === 'ARCHIVIATA' || esito === 'GIA_PRESENTE') {
      await this.chiudiInArchivio(tenantId, e.id, ora, esito)
      return 'elaborati'
    }
    await this.scarta(tenantId, e.id, presa, ora, esito.slice('SCARTATA:'.length))
    return 'scartati'
  }

  /**
   * Passati i tentativi minimi e l'attesa dal PRIMO errore (24 ore, una se il provider non ha la
   * fattura) la fattura si scarta e si segnala: mai persa in silenzio.
   */
  private async segnaErrorePassiva(
    tenantId: string,
    id: string,
    presa: Presa,
    ora: Date,
    errore: unknown
  ): Promise<void> {
    const primo = presa.esitoPrecedente?.startsWith(PREFISSO_ERRORE_PASSIVA)
      ? new Date(presa.esitoPrecedente.slice(PREFISSO_ERRORE_PASSIVA.length))
      : ora
    const { motivo, attesa } = scartoPer(errore)
    const tentativi = presa.tentativi + 1
    if (
      tentativi >= TENTATIVI_MINIMI_PRIMA_DELLO_SCARTO &&
      ora.getTime() - primo.getTime() > attesa
    ) {
      await this.scarta(tenantId, id, presa, ora, motivo)
      return
    }
    const nuovo = `${PREFISSO_ERRORE_PASSIVA}${primo.toISOString()}`
    await nelContestoTenant(
      tenantId,
      async () =>
        this.prisma.$executeRaw`
        UPDATE "eventi_sdi_ricevuti"
        SET tentativi = tentativi + 1, esito_elaborazione = ${nuovo}, in_carico_fino_al = NULL
        WHERE id = ${id}::uuid AND tenant_id = ${tenantId}::uuid AND elaborato_il IS NULL
          AND in_carico_fino_al = ${presa.finoAl}::timestamptz`
    )
  }

  /** Chiude e segnala uno scarto, solo se la presa e' ancora sua: altrimenti decide chi l'ha ripreso. */
  private async scarta(
    tenantId: string,
    id: string,
    presa: Presa,
    ora: Date,
    motivo: string
  ): Promise<void> {
    const chiuse = await nelContestoTenant(
      tenantId,
      async () =>
        this.prisma.$executeRaw`
        UPDATE "eventi_sdi_ricevuti"
        SET elaborato_il = ${ora}::timestamptz, esito_elaborazione = ${`SCARTATA:${motivo}`}
        WHERE id = ${id}::uuid AND tenant_id = ${tenantId}::uuid AND elaborato_il IS NULL
          AND in_carico_fino_al = ${presa.finoAl}::timestamptz`
    )
    if (chiuse > 0) segnalaScartoFatturaRicevuta(tenantId, motivo)
  }

  /** In archivio: vale anche a presa scaduta, e corregge lo scarto di chi intanto non l'ha scaricata. */
  private chiudiInArchivio(
    tenantId: string,
    id: string,
    ora: Date,
    esito: 'ARCHIVIATA' | 'GIA_PRESENTE'
  ): Promise<number> {
    return nelContestoTenant(
      tenantId,
      async () =>
        this.prisma.$executeRaw`
        UPDATE "eventi_sdi_ricevuti"
        SET elaborato_il = ${ora}::timestamptz, esito_elaborazione = ${esito}
        WHERE id = ${id}::uuid AND tenant_id = ${tenantId}::uuid
          AND (elaborato_il IS NULL OR esito_elaborazione LIKE 'SCARTATA:%')`
    )
  }

  /** Solo l'id dell'evento: il corpo puo' riportare dati del documento. */
  private registraErrore(tenantId: string, id: string, errore: unknown): void {
    this.logger.error(
      `Evento SDI ${id} (azienda ${tenantId}) non elaborato: ${
        errore instanceof Error ? errore.message : 'errore'
      }`
    )
  }

  private async elaboraUno(
    tenantId: string,
    e: EventoDaElaborare,
    ora: Date
  ): Promise<'elaborati' | 'inAttesa' | 'scartati'> {
    const letto = notificaDaCorpo(e.corpo)
    if (!letto) {
      await this.chiudi(tenantId, e.id, ora, 'CORPO_NON_VALIDO')
      return 'scartati'
    }
    const trasmissione = await this.trovaTrasmissione(
      tenantId,
      e.provider,
      letto.idProvider,
      letto.ambiente
    )
    if (trasmissione?.trattenuta && attesaScaduta(e, ora)) {
      await this.trattieni(tenantId, e.id)
      return 'inAttesa'
    }
    if (!trasmissione || trasmissione.trattenuta) {
      if (attesaScaduta(e, ora)) {
        await this.chiudi(tenantId, e.id, ora, 'TRASMISSIONE_SCONOSCIUTA')
        return 'scartati'
      }
      // Il provider puo' notificare prima che noi abbiamo scritto l'esito dell'invio: si riprova al giro dopo.
      await nelContestoTenant(
        tenantId,
        async () =>
          this.prisma.$executeRaw`
          UPDATE "eventi_sdi_ricevuti" SET esito_elaborazione = 'IN_ATTESA_TRASMISSIONE'
          WHERE id = ${e.id}::uuid AND tenant_id = ${tenantId}::uuid AND elaborato_il IS NULL`
      )
      return 'inAttesa'
    }
    const r = await this.notifiche.registra(
      tenantId,
      trasmissione.id,
      [letto.notifica],
      'WEBHOOK',
      ora
    )
    await this.chiudi(tenantId, e.id, ora, r ? `OK:${r.statoDopo}` : 'TRASMISSIONE_SCONOSCIUTA')
    return 'elaborati'
  }

  /**
   * Prima la trasmissione dell'ambiente dell'evento: gli id di prova e di produzione possono
   * coincidere. Una dell'altro ambiente vale solo se in questo non c'e' un invio di cui manca ancora
   * l'id, a cui la notifica potrebbe spettare: serve alle notifiche arrivate dopo un cambio di
   * ambiente, che riportano quello nuovo. Finche' quell'invio c'e', la notifica e' `trattenuta`. Conta
   * anche un invio tornato DA_INVIARE dopo un tentativo: il provider potrebbe averlo gia' ricevuto.
   * Senza ambiente (eventi vecchi), la piu' recente.
   */
  private async trovaTrasmissione(
    tenantId: string,
    provider: string,
    idProvider: string,
    ambiente: AmbienteSdi | null
  ): Promise<{ id: string; trattenuta: boolean } | undefined> {
    const righe = await nelContestoTenant(
      tenantId,
      async () =>
        this.prisma.$queryRaw<{ id: string; trattenuta: boolean }[]>`
        SELECT t.id::text AS id,
               COALESCE(t.ambiente <> ${ambiente}::text, false) AND EXISTS (
                 SELECT 1 FROM "trasmissioni_sdi" c
                 WHERE c.tenant_id = t.tenant_id AND c.provider = t.provider
                   AND c.ambiente = ${ambiente}::text AND c.id_provider IS NULL
                   AND (c.stato IN ('IN_INVIO', 'INCERTA')
                     OR (c.stato = 'DA_INVIARE' AND c.tentativi > 0))) AS trattenuta
        FROM "trasmissioni_sdi" t
        WHERE t.tenant_id = ${tenantId}::uuid AND t.provider = ${provider}
          AND t.id_provider = ${idProvider}
        ORDER BY (t.ambiente = ${ambiente}::text) DESC, t.created_at DESC LIMIT 1`
    )
    return righe[0]
  }

  /** Segna la notifica come trattenuta e lo segnala, solo la prima volta. */
  private async trattieni(tenantId: string, id: string): Promise<void> {
    const segnate = await nelContestoTenant(
      tenantId,
      async () =>
        this.prisma.$executeRaw`
        UPDATE "eventi_sdi_ricevuti" SET esito_elaborazione = ${TRATTENUTA}
        WHERE id = ${id}::uuid AND tenant_id = ${tenantId}::uuid AND elaborato_il IS NULL
          AND esito_elaborazione IS DISTINCT FROM ${TRATTENUTA}`
    )
    if (segnate > 0) {
      segnalaErroreJob(
        'eseguiEventi',
        new Error('notifica SDI in attesa da oltre 24 ore: un invio non ha ancora un esito'),
        { tenantId }
      )
    }
  }

  /**
   * Evento che lancia: dopo 24 ore si chiude, prima passa dietro agli eventi mai provati. Una notifica
   * trattenuta e' di sicuro nostra: un guasto non la chiude.
   */
  private async segnaErrore(tenantId: string, e: EventoDaElaborare, ora: Date): Promise<void> {
    if (e.esito === TRATTENUTA) return
    if (attesaScaduta(e, ora)) {
      await this.chiudi(tenantId, e.id, ora, 'ERRORE')
      return
    }
    await nelContestoTenant(
      tenantId,
      async () =>
        this.prisma.$executeRaw`
        UPDATE "eventi_sdi_ricevuti" SET esito_elaborazione = 'ERRORE'
        WHERE id = ${e.id}::uuid AND tenant_id = ${tenantId}::uuid AND elaborato_il IS NULL`
    )
  }

  /** Righe davvero chiuse: 0 se l'evento l'aveva gia' chiuso un altro giro. */
  private async chiudi(tenantId: string, id: string, ora: Date, esito: string): Promise<number> {
    return nelContestoTenant(
      tenantId,
      async () =>
        this.prisma.$executeRaw`
        UPDATE "eventi_sdi_ricevuti"
        SET elaborato_il = ${ora}::timestamptz, esito_elaborazione = ${esito.slice(0, 200)}
        WHERE id = ${id}::uuid AND tenant_id = ${tenantId}::uuid AND elaborato_il IS NULL`
    )
  }
}
