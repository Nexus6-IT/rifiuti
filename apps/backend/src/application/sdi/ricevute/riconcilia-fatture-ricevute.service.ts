// Polling di ripiego delle fatture passive di UNA azienda (4.5p): se un webhook va perso, la fattura non
// arriverebbe mai. La chiama `SdiFattureRicevuteJob` ogni 6 ore.
//
// Qui si accodano soltanto eventi nell'inbox del webhook (`eventi_sdi_ricevuti`): scarico, lettura e
// archivio li fa `SdiEventiJob`. La dedup e' sull'evento (`ric:<id del provider>`), non sul file
// archiviato: se la fattura c'era gia' (es. caricata a mano) il file puo' non essere stato salvato, e la
// si riaccoderebbe a ogni giro. Una fattura gia' arrivata dal webhook produce un secondo evento, che
// l'elaborazione chiude come `GIA_PRESENTE`.
import { createHash } from 'node:crypto'
import { Injectable, Logger } from '@nestjs/common'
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

/** Intervallo chiesto al provider: ogni giro ricopre i due giorni precedenti. */
export const FINESTRA_RICONCILIAZIONE_RICEVUTE_MS = 3 * 86_400_000
/** Fatture NUOVE accodate al massimo per azienda e per giro; le altre al giro dopo. */
export const LIMITE_RICEVUTE_PER_GIRO = 200
/** Senza questo passo di onboarding il provider non si interroga. */
const PASSO_CODICE_DESTINATARIO = 'CODICE_DESTINATARIO_REGISTRATO'

export interface EsitoGiroRicezioneSdi {
  /** Fatture elencate dal provider nella finestra. */
  elencate: number
  accodate: number
  errori: number
}

/** `id_evento_provider` di una fattura riconciliata; oltre 100 caratteri, SHA-256 come nel webhook. */
function idEventoRiconciliazione(idProvider: string): string {
  const id = `ric:${idProvider}`
  return id.length <= 100 ? id : `sha:${createHash('sha256').update(id, 'utf8').digest('hex')}`
}

@Injectable()
export class RiconciliaFattureRicevuteService {
  private readonly logger = new Logger(RiconciliaFattureRicevuteService.name)

  constructor(
    private readonly prisma: PrismaService,
    private readonly configurazione: ConfigurazioneSdiService,
    private readonly registro: RegistroProviderSdi
  ) {}

  /** Lancia se il provider non da' l'elenco, senza riportarne il messaggio. */
  async giroAzienda(tenantId: string, ora: Date): Promise<EsitoGiroRicezioneSdi> {
    const esito: EsitoGiroRicezioneSdi = { elencate: 0, accodate: 0, errori: 0 }
    const config = await this.configurazione.leggiPerInvio(tenantId)
    if (!config || !(await this.codiceDestinatarioRegistrato(tenantId))) return esito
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
      elencate = await provider.fattureRicevute(config.contesto, {
        dal: new Date(ora.getTime() - FINESTRA_RICONCILIAZIONE_RICEVUTE_MS),
        al: ora,
      })
    } catch (e) {
      throw new Error(`fatture ricevute: elenco non riuscito (${tipoErrore(e)})`)
    }
    esito.elencate = elencate.length

    const perEvento = new Map<string, FatturaRicevutaGrezza>()
    for (const f of elencate) {
      if (eMemorizzabile(f.idProvider)) perEvento.set(idEventoRiconciliazione(f.idProvider), f)
      else esito.errori++
    }
    if (esito.errori > 0) segnalaScartoFatturaRicevuta(tenantId, 'ID_PROVIDER_NON_VALIDO')

    // Il limite vale dopo aver tolto le gia' accodate, cosi' i giri successivi avanzano.
    const gia = await nelContestoTenant(
      tenantId,
      async () =>
        this.prisma.$queryRaw<{ id: string }[]>`
        SELECT id_evento_provider AS id FROM "eventi_sdi_ricevuti"
        WHERE tenant_id = ${tenantId}::uuid AND provider = ${config.provider}
          AND id_evento_provider = ANY(${[...perEvento.keys()]}::text[])`
    )
    for (const { id } of gia) perEvento.delete(id)

    for (const [idEvento, f] of [...perEvento].slice(0, LIMITE_RICEVUTE_PER_GIRO)) {
      try {
        const corpo = JSON.stringify(corpoDaFatturaRicevuta(f))
        esito.accodate += await nelContestoTenant(
          tenantId,
          async () =>
            this.prisma.$executeRaw`
            INSERT INTO "eventi_sdi_ricevuti" (tenant_id, provider, id_evento_provider, corpo)
            VALUES (${tenantId}::uuid, ${config.provider}, ${idEvento}, ${corpo}::jsonb)
            ON CONFLICT (tenant_id, provider, id_evento_provider) DO NOTHING`
        )
      } catch (e) {
        esito.errori++
        this.logger.warn(`Fattura ricevuta non accodata (azienda ${tenantId}): ${tipoErrore(e)}`)
      }
    }
    return esito
  }

  private async codiceDestinatarioRegistrato(tenantId: string): Promise<boolean> {
    const righe = await nelContestoTenant(
      tenantId,
      async () =>
        this.prisma.$queryRaw<{ registrato: boolean }[]>`
        SELECT onboarding ? ${PASSO_CODICE_DESTINATARIO}::text AS registrato
        FROM "configurazioni_sdi" WHERE tenant_id = ${tenantId}::uuid`
    )
    return righe[0]?.registrato === true
  }
}

/** Solo codice o nome: il messaggio puo' citare dati della fattura. */
function tipoErrore(errore: unknown): string {
  const { code, name } = (errore ?? {}) as { code?: unknown; name?: unknown }
  return typeof code === 'string' ? code : typeof name === 'string' ? name : 'errore'
}
