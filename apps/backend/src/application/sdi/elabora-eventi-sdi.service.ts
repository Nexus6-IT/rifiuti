// Elaborazione dell'inbox del webhook SDI di UNA azienda (4.5c, piano §4.5): `eventi_sdi_ricevuti`.
// Due giri distinti, che `SdiEventiJob` lancia azienda per azienda (i test li chiamano direttamente):
// - `giroAzienda`: notifiche delle fatture emesse -> `notifiche_sdi` -> ricalcolo dello stato. Tutto
//   locale, gira anche con gli invii spenti;
// - `giroFatturePassive` (4.5p): scarico dal provider e archivio, un file alla volta. Sta a parte
//   perche' un provider lento o un file rotto non devono fermare le notifiche.
//
// Ogni evento e' elaborato per conto suo e l'elaborazione e' idempotente (dedup delle notifiche e
// dell'archivio, UPDATE condizionato), quindi due processi sullo stesso evento non fanno danni: basta
// che il segno finale `elaborato_il` sia condizionato a `IS NULL`.
import { Injectable, Logger } from '@nestjs/common'
import { PrismaService } from '../../infrastructure/persistence/prisma.service'
import { nelContestoTenant } from '../pese/nel-contesto-tenant'
import type { CodiceProviderSdi } from '../../domain/fatturazione/sdi/codici'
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
/** Scarichi falliti di fila dopo i quali il resto dell'azienda aspetta il giro dopo. */
export const SCARICHI_FALLITI_MASSIMI_DI_FILA = 3
/** `esito_elaborazione` di una passiva in errore: il prefisso, poi l'istante ISO del primo errore. */
const PREFISSO_ERRORE_PASSIVA = 'ERRORE_DAL:'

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
}

interface EventoPassivoDaElaborare {
  id: string
  provider: string
  corpo: unknown
  esitoPrecedente: string | null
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
        SELECT id::text AS id, provider, corpo, ricevuto_il AS "ricevutoIl" FROM "eventi_sdi_ricevuti"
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
        SELECT id::text AS id, provider, corpo, esito_elaborazione AS "esitoPrecedente"
        FROM "eventi_sdi_ricevuti"
        WHERE tenant_id = ${tenantId}::uuid AND elaborato_il IS NULL
          AND corpo->>'tipoEvento' = 'FATTURA_RICEVUTA'
        ORDER BY esito_elaborazione IS NOT NULL,
          CASE WHEN esito_elaborazione IS NULL THEN ricevuto_il END, random()
        LIMIT ${LIMITE_EVENTI_PER_GIRO}::int`
    )
    let scarichiFallitiDiFila = 0
    for (const e of eventi) {
      if (!continua() || scarichiFallitiDiFila >= SCARICHI_FALLITI_MASSIMI_DI_FILA) break
      try {
        esito[await this.elaboraPassiva(tenantId, e, ora)]++
        scarichiFallitiDiFila = 0
      } catch (errore) {
        esito.errori++
        const scarico = errore instanceof ErroreScaricoFattura
        scarichiFallitiDiFila = scarico ? scarichiFallitiDiFila + 1 : 0
        this.registraErrore(tenantId, e.id, errore)
        await this.segnaErrorePassiva(tenantId, e, ora, scarico).catch(() => undefined)
      }
    }
    return esito
  }

  private async elaboraPassiva(
    tenantId: string,
    e: EventoPassivoDaElaborare,
    ora: Date
  ): Promise<'elaborati' | 'scartati'> {
    const fattura = fatturaRicevutaDaCorpo(e.corpo)
    if (!fattura) {
      await this.chiudi(tenantId, e.id, ora, 'CORPO_NON_VALIDO')
      return 'scartati'
    }
    const esito = await this.ricevute.elabora(tenantId, e.provider as CodiceProviderSdi, fattura)
    const chiuse = await this.chiudi(tenantId, e.id, ora, esito)
    if (!esito.startsWith('SCARTATA:')) return 'elaborati'
    if (chiuse > 0) segnalaScartoFatturaRicevuta(tenantId, esito.slice('SCARTATA:'.length))
    return 'scartati'
  }

  /** Dopo 24 ore dal PRIMO errore la fattura si scarta e si segnala: mai persa in silenzio. */
  private async segnaErrorePassiva(
    tenantId: string,
    e: EventoPassivoDaElaborare,
    ora: Date,
    scarico: boolean
  ): Promise<void> {
    const primo = e.esitoPrecedente?.startsWith(PREFISSO_ERRORE_PASSIVA)
      ? new Date(e.esitoPrecedente.slice(PREFISSO_ERRORE_PASSIVA.length))
      : ora
    if (ora.getTime() - primo.getTime() > DURATA_MASSIMA_ERRORI_PASSIVA_MS) {
      const motivo = scarico ? 'PROVIDER_NON_DISPONIBILE' : 'ERRORE_ARCHIVIAZIONE'
      const chiuse = await this.chiudi(tenantId, e.id, ora, `SCARTATA:${motivo}`)
      if (chiuse > 0) segnalaScartoFatturaRicevuta(tenantId, motivo)
      return
    }
    const nuovo = `${PREFISSO_ERRORE_PASSIVA}${primo.toISOString()}`
    await nelContestoTenant(
      tenantId,
      async () =>
        this.prisma.$executeRaw`
        UPDATE "eventi_sdi_ricevuti" SET esito_elaborazione = ${nuovo}
        WHERE id = ${e.id}::uuid AND tenant_id = ${tenantId}::uuid AND elaborato_il IS NULL
          AND (esito_elaborazione IS NULL OR esito_elaborazione NOT LIKE 'ERRORE_DAL:%')`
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
    const righe = await nelContestoTenant(
      tenantId,
      async () =>
        this.prisma.$queryRaw<{ id: string }[]>`
        SELECT id::text AS id FROM "trasmissioni_sdi"
        WHERE tenant_id = ${tenantId}::uuid AND provider = ${e.provider} AND id_provider = ${letto.idProvider}
        ORDER BY created_at DESC LIMIT 1`
    )
    const trasmissione = righe[0]
    if (!trasmissione) {
      if (ora.getTime() - new Date(e.ricevutoIl).getTime() > ATTESA_MASSIMA_TRASMISSIONE_SDI_MS) {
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

  /** Evento che lancia: dopo 24 ore si chiude, prima passa dietro agli eventi mai provati. */
  private async segnaErrore(tenantId: string, e: EventoDaElaborare, ora: Date): Promise<void> {
    if (ora.getTime() - new Date(e.ricevutoIl).getTime() > ATTESA_MASSIMA_TRASMISSIONE_SDI_MS) {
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
