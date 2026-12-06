import { Injectable } from '@nestjs/common'
import { IFIRRepository } from '../../domain/fir/repositories/fir-repository.interface'
import { DomainException } from '../../domain/shared/domain-exception'
import { haEsitoFinale } from './archivia-xfir-a-esito-finale'
import { CopiaRentri, ICopieRentriRepository, RuoloCopia } from './copie-rentri.port'
import { RisolviDestinatarioCorrente } from './risolvi-destinatario-corrente'

export interface CopieDelFir {
  copie: CopiaRentri[]
  /** `true` se l'azienda puo' restituire la copia: destinatario, FIR in stato finale e copia non ancora restituita. */
  puoRestituire: boolean
  /** I ruoli in cui l'azienda ha una copia ancora da confermare. */
  ruoliDaConfermare: RuoloCopia[]
}

/**
 * Le copie digitali di un FIR e che cosa puo' farne l'azienda (FIR in viaggio, P10). Solo lettura locale: nessuna
 * chiamata all'ente (chi non e' un altro soggetto noto del FIR vede il pulsante: all'azione decide l'ente). Un FIR di un altro tenant risponde NOT_FOUND.
 */
@Injectable()
export class LeggiCopieFirUseCase {
  constructor(
    private readonly firRepository: IFIRRepository,
    private readonly copie: ICopieRentriRepository,
    private readonly destinatarioCorrente: RisolviDestinatarioCorrente
  ) {}

  async execute(firId: string, tenantId: string): Promise<CopieDelFir> {
    const fir = await this.firRepository.findById(firId)
    if (!fir || fir.tenantId !== tenantId) {
      throw DomainException.notFound('FIR', firId)
    }
    const copie = await this.copie.elenca(tenantId, firId)
    let puoRestituire = false
    if (fir.rentriNumeroFir && haEsitoFinale(fir.rentriStatoFormulario) && !fir.bloccatoInvio) {
      puoRestituire =
        (await this.destinatarioCorrente.aziendaPuoEssereDestinatario(fir, tenantId)) &&
        !copie.some(c => c.ruolo === 'DESTINATARIO')
    }
    return {
      copie,
      puoRestituire,
      ruoliDaConfermare: copie.filter(c => c.stato === 'DA_CONFERMARE').map(c => c.ruolo),
    }
  }
}
