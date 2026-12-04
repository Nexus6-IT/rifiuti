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
  TrasmissioneRentri,
} from './trasmissioni-rentri.port'

export interface TrasmissioniDelFir {
  trasmissioni: TrasmissioneRentri[]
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
      trasmissioni,
      pericoloso,
      puoTrasmettere,
      puoTrasmetterePerConto,
      inVigore: trasmissioni.find(t => t.stato === 'TRASMESSA') ?? null,
    }
  }

  async elenca(tenantId: string, filtri: FiltriTrasmissioni): Promise<PaginaTrasmissioni> {
    return this.trasmissioni.elenca(tenantId, filtri)
  }
}
