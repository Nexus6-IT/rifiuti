import { Injectable } from '@nestjs/common'
import { DomainException } from '../../domain/shared/domain-exception'
import { IFIRRepository } from '../../domain/fir/repositories/fir-repository.interface'
import { IXfirRentriRepository, XfirArchiviato } from './xfir-rentri.port'

/**
 * Legge dall'archivio locale una versione dell'xFIR gia' scaricata (per id, o l'ultima), con il contenuto
 * (FIR in viaggio, P9). **Solo lettura locale: nessuna chiamata all'ente**, quindi funziona anche con l'ente giu' o
 * quando non consente piu' il download. Un FIR (o una versione) di un altro tenant risponde NOT_FOUND.
 */
@Injectable()
export class LeggiXfirArchiviatoUseCase {
  constructor(
    private readonly firRepository: IFIRRepository,
    private readonly archivio: IXfirRentriRepository
  ) {}

  async execute(firId: string, tenantId: string, xfirId?: string): Promise<XfirArchiviato> {
    const fir = await this.firRepository.findById(firId)
    if (!fir || fir.tenantId !== tenantId) {
      throw DomainException.notFound('FIR', firId)
    }
    const xfir = xfirId
      ? await this.archivio.leggi(tenantId, firId, xfirId)
      : await this.archivio.ultimo(tenantId, firId)
    if (!xfir) {
      throw DomainException.notFound('xFIR archiviato', xfirId ?? firId)
    }
    return xfir
  }
}
