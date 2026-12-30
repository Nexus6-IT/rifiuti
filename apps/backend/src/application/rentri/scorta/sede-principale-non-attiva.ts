import { DomainException } from '../../../domain/shared/domain-exception'

/**
 * La sede principale non è attiva: nessuna nuova emissione, in nessuna modalità. I FIR già emessi
 * si concludono. Il motivo segue lo stato letto dall'ente; senza, la sede è stata segnata cessata
 * a mano.
 */
export class SedePrincipaleNonAttivaError extends DomainException {
  static readonly CODICE = 'RENTRI_SEDE_PRINCIPALE_NON_ATTIVA'

  constructor(statoEnte: string | null | undefined) {
    super(
      `La sede principale ${descrizione(statoEnte)}: scegline un'altra in Certificato RENTRI, ` +
        'Sedi RENTRI, con «Rendi principale». Se non hai altre sedi attive, aggiungine una o ' +
        'riattivala.',
      'BUSINESS_RULE_VIOLATION'
    )
    this.name = 'SedePrincipaleNonAttivaError'
    Object.setPrototypeOf(this, SedePrincipaleNonAttivaError.prototype)
  }
}

function descrizione(statoEnte: string | null | undefined): string {
  if (!statoEnte || statoEnte === 'Chiuso' || statoEnte === 'Eliminato') return 'è cessata'
  if (statoEnte === 'Sospeso') return 'è sospesa presso RENTRI'
  if (statoEnte === 'DaConfermare') return 'è da confermare presso RENTRI'
  return 'non è attiva'
}
