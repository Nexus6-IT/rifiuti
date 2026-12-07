import { LoggerService } from '../../core/logger/logger.service'
import { FIR } from '../../domain/fir/aggregates/fir.aggregate'
import { normalizzaCodiceFiscaleSoggetto } from '../../domain/shared/codice-fiscale-soggetto'
import { PrismaService } from '../../infrastructure/persistence/prisma.service'
import { RENTRIApiClient } from '../../infrastructure/rentri/rentri-api.client'
import { RentriUnitaLocaleService } from '../../infrastructure/rentri/rentri-unita-locale.service'
import { IDestinatariSuccessiviRepository } from './destinatari-successivi.port'
import {
  aziendaEDestinatarioCorrente,
  identificativiTenant,
  soggettoCoincide,
} from './soggetto-tenant-rentri'

/**
 * Dice se l'azienda e' il destinatario CORRENTE del formulario (FIR in viaggio P10, dopo un nuovo destinatario P8).
 * Il destinatario successivo puo' essere un ALTRO tenant, che non ha righe locali di destinatari successivi (le scrive
 * solo chi lo indica): la fonte e' quindi l'ente. Si legge il dettaglio del formulario col PROPRIO tenant (nessun
 * accesso ai dati di altre aziende): se `dati_destinazioni_successive` ha voci, il corrente e' l'ultimo; senza voci e'
 * quello di partenza (dal FIR locale). Se l'ente non risponde o l'ultima voce non ha un'identita' riconoscibile si ricade
 * sul dato locale (destinatario di partenza o ultimo successivo locale): la decisione finale resta dell'ente.
 */
export class RisolviDestinatarioCorrente {
  constructor(
    private readonly prisma: PrismaService,
    private readonly rentriApi: Pick<RENTRIApiClient, 'leggiFormulario'>,
    private readonly unitaLocale: Pick<RentriUnitaLocaleService, 'listForTenant'>,
    private readonly successivi: IDestinatariSuccessiviRepository,
    private readonly logger: Pick<LoggerService, 'warn'>
  ) {}

  /**
   * Solo dato locale, MAI l'ente (per la lettura del dettaglio FIR): destinatario di partenza o ultimo successivo
   * locale. Chi e' successivo su un altro tenant non e' riconoscibile qui: decide l'azione di restituzione.
   */
  async aziendaEDestinatarioLocale(fir: FIR, tenantId: string): Promise<boolean> {
    const identificativi = await identificativiTenant(this.prisma, tenantId)
    return aziendaEDestinatarioCorrente(identificativi, fir, this.successivi)
  }

  /**
   * Deduzione locale per la LETTURA del dettaglio (mai l'ente): `true` se l'azienda e' il destinatario corrente noto
   * in locale, oppure se NON coincide con nessun altro soggetto noto del FIR (produttore, trasportatori, destinatario
   * di partenza): puo' essere un destinatario successivo di un altro tenant, che non ha righe locali. In quel caso
   * il pulsante «Restituisci la copia» e' visibile e all'azione decide l'ente (`aziendaEDestinatario`).
   * Senza identificativi dell'azienda non si deduce nulla.
   */
  async aziendaPuoEssereDestinatario(fir: FIR, tenantId: string): Promise<boolean> {
    const identificativi = await identificativiTenant(this.prisma, tenantId)
    if (await aziendaEDestinatarioCorrente(identificativi, fir, this.successivi)) return true
    if (identificativi.length === 0) return false
    const altri = [
      fir.produttore,
      fir.trasportatore,
      fir.destinatario,
      ...fir.trasportatoriAggiuntivi,
    ]
    const coincideConAltro = altri.some(
      parte => !!parte && soggettoCoincide(identificativi, parte.codiceFiscale, parte.partitaIva)
    )
    return !coincideConAltro
  }

  async aziendaEDestinatario(fir: FIR, tenantId: string): Promise<boolean> {
    const identificativi = await identificativiTenant(this.prisma, tenantId)
    if (fir.rentriNumeroFir) {
      try {
        const dettaglio = (await this.rentriApi.leggiFormulario(
          tenantId,
          fir.rentriNumeroFir
        )) as unknown as { dati_destinazioni_successive?: unknown }
        const voci = dettaglio?.dati_destinazioni_successive
        if (Array.isArray(voci) && voci.length > 0) {
          const ultimo = (
            voci[voci.length - 1] as { destinatario?: Record<string, unknown> } | null
          )?.destinatario
          const cf =
            typeof ultimo?.codice_fiscale === 'string' && ultimo.codice_fiscale.trim() !== ''
              ? normalizzaCodiceFiscaleSoggetto(ultimo.codice_fiscale)
              : null
          const sito =
            typeof ultimo?.num_iscr_sito === 'string' && ultimo.num_iscr_sito.trim() !== ''
              ? ultimo.num_iscr_sito.trim().toUpperCase()
              : null
          if (cf !== null || sito !== null) {
            if (cf !== null && identificativi.includes(cf)) return true
            if (sito !== null) {
              const sedi = await this.unitaLocale.listForTenant(tenantId)
              if (sedi.some(s => s.numIscrSito.toUpperCase() === sito)) return true
            }
            return false
          }
        } else if (Array.isArray(voci)) {
          // Nessun destinatario successivo presso l'ente: vale quello di partenza.
          return aziendaEDestinatarioCorrente(identificativi, fir, {
            elenca: async () => [],
          } as unknown as IDestinatariSuccessiviRepository)
        }
      } catch (errore) {
        this.logger.warn(
          'Lettura del destinatario corrente dall ente non riuscita: si usa il dato locale',
          {
            tenantId,
            errore: errore instanceof Error ? errore.message : String(errore),
          }
        )
      }
    }
    return aziendaEDestinatarioCorrente(identificativi, fir, this.successivi)
  }
}
