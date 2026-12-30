import { DomainException } from '../../domain/shared/domain-exception'

/**
 * Domanda da porre a una persona prima di un invio che puo' fare doppio. `conferma` e' cio' che la domanda mostra: il
 * client la rimanda e il si' vale solo finche' lo stato di allora copre quello di adesso.
 */
export function richiestaDiConferma(
  rule: string,
  details: string,
  conferma: object
): DomainException {
  const base = DomainException.businessRuleViolation(rule, details)
  return new DomainException(base.message, base.code, { ...base.metadata, conferma })
}
