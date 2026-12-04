import { Injectable } from '@nestjs/common'
import { DomainException } from '../../domain/shared/domain-exception'
import { IFIRRepository } from '../../domain/fir/repositories/fir-repository.interface'
import { IXfirRentriRepository, XfirArchiviatoSintesi } from './xfir-rentri.port'

/**
 * Le versioni dell'xFIR archiviate per un FIR (FIR in viaggio, P9), dalla piu' recente e senza il contenuto.
 * Solo lettura locale: nessuna chiamata all'ente. Un FIR di un altro tenant risponde NOT_FOUND.
 */
@Injectable()
export class ElencaXfirUseCase {
  constructor(
    private readonly firRepository: IFIRRepository,
    private readonly archivio: IXfirRentriRepository
  ) {}

  async execute(firId: string, tenantId: string): Promise<XfirArchiviatoSintesi[]> {
    const fir = await this.firRepository.findById(firId)
    if (!fir || fir.tenantId !== tenantId) {
      throw DomainException.notFound('FIR', firId)
    }
    return this.archivio.elenca(tenantId, firId)
  }
}
