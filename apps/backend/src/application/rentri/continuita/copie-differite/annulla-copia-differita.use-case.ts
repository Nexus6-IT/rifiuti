import { Injectable } from '@nestjs/common'
import { LoggerService } from '../../../../core/logger/logger.service'
import { DomainException } from '../../../../domain/shared/domain-exception'
import { CopieDifferiteRepository } from './copie-differite.repository'

/**
 * «Elimina» la scansione salvata (pila 14, P3a): la riga passa a `ANNULLATA` e il file si cancella. Solo se era ancora
 * in attesa (`DA_CARICARE`, `IN_ERRORE` o un caricamento abbandonato da oltre 15 minuti): una scansione gia' caricata non si tocca (la copia e' presso l'ente).
 */
@Injectable()
export class AnnullaCopiaDifferitaUseCase {
  constructor(
    private readonly repository: CopieDifferiteRepository,
    private readonly logger: LoggerService
  ) {
    this.logger.setContext('AnnullaCopiaDifferitaUseCase')
  }

  async execute(tenantId: string, id: string): Promise<void> {
    const riga = await this.repository.leggi(tenantId, id)
    if (!riga) throw DomainException.notFound('CopiaCartaceaDifferita', id)
    if (!(await this.repository.annulla(tenantId, id))) {
      if (riga.stato === 'IN_CORSO') {
        throw DomainException.businessRuleViolation(
          'COPIA_DIFFERITA_IN_CORSO',
          'Questa scansione è in caricamento: attendi l’esito prima di eliminarla.'
        )
      }
      throw DomainException.businessRuleViolation(
        'COPIA_DIFFERITA_NON_CARICABILE',
        riga.stato === 'CARICATA'
          ? 'Questa scansione è già stata caricata: non si elimina.'
          : 'Questa scansione è già stata eliminata.'
      )
    }
    this.logger.info('Scansione salvata eliminata', {
      tenantId,
      firId: riga.firId,
      copiaDifferitaId: id,
    })
  }
}
