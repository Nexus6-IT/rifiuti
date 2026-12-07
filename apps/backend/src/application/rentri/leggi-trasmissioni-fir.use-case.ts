import { Injectable } from '@nestjs/common'
import { rifiutoPericoloso } from '../../domain/fir/rifiuto-pericoloso'
import { IFIRRepository } from '../../domain/fir/repositories/fir-repository.interface'
import { DomainException } from '../../domain/shared/domain-exception'
import { PrismaService } from '../../infrastructure/persistence/prisma.service'
import { haEsitoFinale } from './archivia-xfir-a-esito-finale'
import { RisolviDestinatarioCorrente } from './risolvi-destinatario-corrente'
import { identificativiTenant, soggettoCoincide } from './soggetto-tenant-rentri'
import {
  FiltriTrasmissioni,
  ITrasmissioniRentriRepository,
  PaginaTrasmissioni,
  SOGLIA_TRASMISSIONE_INTERROTTA_MS,
  TrasmissioneRentri,
} from './trasmissioni-rentri.port'

/** Una trasmissione come la mostra l'interfaccia: `interrotta` per le righe `ESTRATTA` rimaste orfane. */
export type TrasmissioneLetta = TrasmissioneRentri & { interrotta: boolean }

/**
 * Una riga `ESTRATTA` piu' vecchia di 24 ore e' un tentativo interrotto (processo caduto, richiesta persa): non e'
 * «avviata il ...» ma da ritrasmettere.
 */
export function conInterruzione(
  t: TrasmissioneRentri,
  adesso: Date = new Date()
): TrasmissioneLetta {
  return {
    ...t,
    interrotta:
      t.stato === 'ESTRATTA' &&
      adesso.getTime() - t.creataIl.getTime() > SOGLIA_TRASMISSIONE_INTERROTTA_MS,
  }
}

export interface PaginaTrasmissioniLette extends Omit<PaginaTrasmissioni, 'righe'> {
  righe: TrasmissioneLetta[]
}

export interface TrasmissioniDelFir {
  trasmissioni: TrasmissioneLetta[]
  /** `true` se il rifiuto del FIR e' pericoloso (EER con asterisco o HP): solo questi si trasmettono. */
  pericoloso: boolean
  /** `true` se l'azienda puo' trasmettere ora: FIR pericoloso, legato, in stato finale, non bloccato, soggetto del FIR. */
  puoTrasmettere: boolean
  /** `true` se l'azienda e' il primo trasportatore (puo' trasmettere anche per conto del produttore). */
  puoTrasmetterePerConto: boolean
  /** La trasmissione in vigore, se c'e'. */
  inVigore: TrasmissioneRentri | null
}

/**
 * Le trasmissioni dei dati di un FIR e che cosa puo' farne l'azienda (FIR in viaggio, P12), piu' l'elenco con
 * filtri per la pagina «Trasmissioni pericolosi». Solo lettura locale: nessuna chiamata all'ente.
 */
@Injectable()
export class LeggiTrasmissioniFirUseCase {
  constructor(
    private readonly firRepository: IFIRRepository,
    private readonly trasmissioni: ITrasmissioniRentriRepository,
    private readonly prisma: PrismaService,
    private readonly destinatarioCorrente: RisolviDestinatarioCorrente
  ) {}

  async perFir(firId: string, tenantId: string): Promise<TrasmissioniDelFir> {
    const fir = await this.firRepository.findById(firId)
    if (!fir || fir.tenantId !== tenantId) {
      throw DomainException.notFound('FIR', firId)
    }
    const trasmissioni = await this.trasmissioni.elencaDelFir(tenantId, firId)
    const pericoloso = rifiutoPericoloso(fir.rifiuto)
    let puoTrasmettere = false
    let puoTrasmetterePerConto = false
    if (
      pericoloso &&
      fir.rentriNumeroFir &&
      haEsitoFinale(fir.rentriStatoFormulario) &&
      !fir.bloccatoInvio
    ) {
      const identificativi = await identificativiTenant(this.prisma, tenantId)
      const primo = soggettoCoincide(
        identificativi,
        fir.trasportatore?.codiceFiscale,
        fir.trasportatore?.partitaIva
      )
      puoTrasmettere =
        primo ||
        soggettoCoincide(
          identificativi,
          fir.produttore?.codiceFiscale,
          fir.produttore?.partitaIva
        ) ||
        soggettoCoincide(
          identificativi,
          fir.destinatario?.codiceFiscale,
          fir.destinatario?.partitaIva
        ) ||
        fir.trasportatoriAggiuntivi.some(t =>
          soggettoCoincide(identificativi, t.codiceFiscale, t.partitaIva)
        ) ||
        // Solo dati locali: il destinatario successivo di un altro tenant lo risolve l'azione, non la lettura.
        (await this.destinatarioCorrente.aziendaEDestinatarioLocale(fir, tenantId))
      puoTrasmetterePerConto = primo
    }
    return {
      trasmissioni: trasmissioni.map(t => conInterruzione(t)),
      pericoloso,
      puoTrasmettere,
      puoTrasmetterePerConto,
      inVigore: trasmissioni.find(t => t.stato === 'TRASMESSA') ?? null,
    }
  }

  async elenca(tenantId: string, filtri: FiltriTrasmissioni): Promise<PaginaTrasmissioniLette> {
    const pagina = await this.trasmissioni.elenca(tenantId, filtri)
    return { ...pagina, righe: pagina.righe.map(t => conInterruzione(t)) }
  }
}
