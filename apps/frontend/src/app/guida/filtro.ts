import { Condizioni, GuidaPagina, RuoloGuida } from './modello'

export interface ContestoFiltro {
  ruolo(): RuoloGuida | null
  haModulo(chiave: string): boolean
}

export function consentito(voce: Condizioni, ctx: ContestoFiltro): boolean {
  if (voce.ruoli) {
    const ruolo = ctx.ruolo()
    if (ruolo === null || !voce.ruoli.includes(ruolo)) return false
  }
  if (voce.modulo !== undefined && ![voce.modulo].flat().some(m => ctx.haModulo(m))) return false
  return true
}

/** La scheda come la vede l'utente, o null se non la vede. Non modifica l'oggetto ricevuto. */
export function filtraScheda(scheda: GuidaPagina, ctx: ContestoFiltro): GuidaPagina | null {
  if (!consentito(scheda, ctx)) return null
  return {
    ...scheda,
    comeSiFa: scheda.comeSiFa.filter(p => consentito(p, ctx)),
    ...(scheda.tour ? { tour: scheda.tour.filter(p => consentito(p, ctx)) } : {}),
  }
}
