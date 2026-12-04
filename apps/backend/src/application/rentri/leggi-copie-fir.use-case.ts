import { Injectable } from '@nestjs/common'
import { IFIRRepository } from '../../domain/fir/repositories/fir-repository.interface'
import { DomainException } from '../../domain/shared/domain-exception'
import { PrismaService } from '../../infrastructure/persistence/prisma.service'
import { haEsitoFinale } from './archivia-xfir-a-esito-finale'
import { CopiaRentri, ICopieRentriRepository, RuoloCopia } from './copie-rentri.port'
import { IDestinatariSuccessiviRepository } from './destinatari-successivi.port'
import { aziendaEDestinatarioCorrente, identificativiTenant } from './soggetto-tenant-rentri'

export interface CopieDelFir {
  copie: CopiaRentri[]
  /** `true` se l'azienda puo' restituire la copia: destinatario, FIR in stato finale e copia non ancora restituita. */
  puoRestituire: boolean
  /** I ruoli in cui l'azienda ha una copia ancora da confermare. */
  ruoliDaConfermare: RuoloCopia[]
}

/**
 * Le copie digitali di un FIR e che cosa puo' farne l'azienda (FIR in viaggio, P10). Solo lettura locale: nessuna
 * chiamata all'ente. Un FIR di un altro tenant risponde NOT_FOUND.
 */
@Injectable()
export class LeggiCopieFirUseCase {
  constructor(
    private readonly firRepository: IFIRRepository,
    private readonly copie: ICopieRentriRepository,
    private readonly prisma: PrismaService,
    private readonly successivi: IDestinatariSuccessiviRepository
  ) {}

  async execute(firId: string, tenantId: string): Promise<CopieDelFir> {
    const fir = await this.firRepository.findById(firId)
    if (!fir || fir.tenantId !== tenantId) {
      throw DomainException.notFound('FIR', firId)
    }
    const copie = await this.copie.elenca(tenantId, firId)
    let puoRestituire = false
    if (fir.rentriNumeroFir && haEsitoFinale(fir.rentriStatoFormulario) && !fir.bloccatoInvio) {
      const identificativi = await identificativiTenant(this.prisma, tenantId)
      puoRestituire =
        (await aziendaEDestinatarioCorrente(identificativi, fir, this.successivi)) &&
        !copie.some(c => c.ruolo === 'DESTINATARIO')
    }
    return {
      copie,
      puoRestituire,
      ruoliDaConfermare: copie.filter(c => c.stato === 'DA_CONFERMARE').map(c => c.ruolo),
    }
  }
}
