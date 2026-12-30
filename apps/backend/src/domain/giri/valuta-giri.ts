import {
  componiGiro,
  componiProposta,
  giriConStessoAutista,
  doppioGiaSalvato,
  type GiroComposto,
} from './componi-giro'
import { ordiniSalvati } from './ordini-salvati'
import { pianificaGiri } from './pianifica-giri'
import type {
  Assegnazione,
  AutistaPianificabile,
  CalcoloDistanze,
  ErroreAssegnazione,
  Giro,
  InputPianificazione,
  MezzoPianificabile,
  PropostaGiri,
  RitiroPianificabile,
} from './tipi'

const perId = <T extends { id: string }>(elenco: readonly T[]): Map<string, T> =>
  new Map(elenco.map(x => [x.id, x]))

/** Errori di un ritiro sul mezzo e con l'autista del giro. */
function erroriRitiro(
  r: RitiroPianificabile,
  mezzo: MezzoPianificabile,
  autista: AutistaPianificabile | undefined
): ErroreAssegnazione[] {
  const errori: ErroreAssegnazione[] = []
  if (r.trasportatoreId !== mezzo.trasportatoreId)
    errori.push({ codice: 'TRASPORTATORE_DIVERSO', ritiroId: r.id, automezzoId: mezzo.id })
  if (r.adr && !mezzo.adr)
    errori.push({ codice: 'ADR_MEZZO', ritiroId: r.id, automezzoId: mezzo.id })
  if (r.adr && autista && !autista.adrValido)
    errori.push({ codice: 'ADR_AUTISTA', ritiroId: r.id, autistaId: autista.id })
  return errori
}

/**
 * Valuta i giri corretti dall'ufficio così come sono, senza riordinare: carico, km, avvisi ed errori.
 * Gli errori impediscono la conferma; la portata superata è solo un avviso. Un ritiro ripetuto conta
 * nel primo giro in cui compare; quelli senza coordinate o di un giro con mezzo
 * sconosciuto tornano fra i non assegnati.
 */
export function valutaGiri(
  input: InputPianificazione,
  assegnazione: Assegnazione,
  distanze: CalcoloDistanze
): { proposta: PropostaGiri; errori: ErroreAssegnazione[] } {
  const { composti, errori, ritiriVisti } = componiAssegnazione(input, assegnazione, distanze)
  const collocati = new Set(composti.flatMap(c => c.giro.tappe.map(t => t.ritiroId)))
  const omessi = input.ritiri.filter(r => !collocati.has(r.id))
  return {
    proposta: componiProposta(composti, motiviOmessi(omessi, ritiriVisti, input, distanze)),
    errori,
  }
}

/** Come `valutaGiri` senza i motivi dei non assegnati, che ricalcolano l'intera proposta: per la conferma. */
export function verificaAssegnazione(
  input: InputPianificazione,
  assegnazione: Assegnazione,
  distanze: CalcoloDistanze
): { giri: Giro[]; errori: ErroreAssegnazione[] } {
  const { composti, errori } = componiAssegnazione(input, assegnazione, distanze)
  return { giri: componiProposta(composti, []).giri, errori }
}

function componiAssegnazione(
  input: InputPianificazione,
  assegnazione: Assegnazione,
  distanze: CalcoloDistanze
): { composti: GiroComposto[]; errori: ErroreAssegnazione[]; ritiriVisti: Set<string> } {
  const depositi = new Map(input.trasportatori.map(t => [t.id, t.deposito]))
  const mezzi = perId(input.mezzi)
  const autisti = perId(input.autisti)
  const ritiri = perId(input.ritiri)

  const errori: ErroreAssegnazione[] = []
  const composti: GiroComposto[] = []
  const mezziVisti = new Set<string>()
  const ritiriVisti = new Set<string>()
  const collocati = new Set<string>()

  for (const { automezzoId, autistaId, ritiroIds } of assegnazione.giri) {
    const mezzo = mezzi.get(automezzoId)
    const autista = autistaId === null ? undefined : autisti.get(autistaId)

    if (!mezzo) errori.push({ codice: 'MEZZO_SCONOSCIUTO', automezzoId })
    if (mezziVisti.has(automezzoId)) errori.push({ codice: 'MEZZO_DUPLICATO', automezzoId })
    mezziVisti.add(automezzoId)

    if (autistaId !== null) {
      if (!autista) errori.push({ codice: 'AUTISTA_SCONOSCIUTO', automezzoId, autistaId })
      if (mezzo && autista && autista.trasportatoreId !== mezzo.trasportatoreId)
        errori.push({ codice: 'TRASPORTATORE_DIVERSO', automezzoId, autistaId })
    }

    const tappe: RitiroPianificabile[] = []
    for (const ritiroId of ritiroIds) {
      const r = ritiri.get(ritiroId)
      if (!r) {
        errori.push({ codice: 'RITIRO_SCONOSCIUTO', ritiroId, automezzoId })
        continue
      }
      if (ritiriVisti.has(ritiroId))
        errori.push({ codice: 'RITIRO_DUPLICATO', ritiroId, automezzoId })
      ritiriVisti.add(ritiroId)
      // Senza coordinate non può essere una tappa: torna fra i non assegnati, come in pianificaGiri.
      if (!mezzo || r.punto === null) continue
      errori.push(...erroriRitiro(r, mezzo, autista))
      if (collocati.has(ritiroId)) continue
      collocati.add(ritiroId)
      tappe.push(r)
    }
    if (!mezzo) continue

    if (autistaId === null && tappe.some(r => r.blocco === null))
      errori.push({ codice: 'AUTISTA_MANCANTE', automezzoId })
    for (const r of ordiniSalvati(tappe).impossibili)
      errori.push({ codice: 'ORDINE_BLOCCATO_IMPOSSIBILE', ritiroId: r.id, automezzoId })
    composti.push(
      componiGiro(mezzo, autistaId, tappe, depositi.get(mezzo.trasportatoreId) ?? null, distanze)
    )
  }

  // Un doppio autista già salvato per intero è solo un avviso (R19, R23).
  for (const gruppo of giriConStessoAutista(composti)) {
    if (doppioGiaSalvato(gruppo)) continue
    for (const { automezzoId, autistaId } of gruppo.slice(1).map(c => c.giro))
      errori.push({ codice: 'AUTISTA_DUPLICATO', automezzoId, autistaId: autistaId ?? undefined })
  }

  return { composti, errori, ritiriVisti }
}

/**
 * Il motivo che darebbe la pianificazione. Se invece un posto ci sarebbe, un ritiro libero assente dai
 * giri inviati è fuori per scelta dell'ufficio.
 */
function motiviOmessi(
  omessi: readonly RitiroPianificabile[],
  inviati: ReadonlySet<string>,
  input: InputPianificazione,
  distanze: CalcoloDistanze
): PropostaGiri['nonAssegnati'] {
  if (omessi.length === 0) return []
  const motivi = new Map(
    pianificaGiri(input, distanze).nonAssegnati.map(n => [n.ritiroId, n.motivo])
  )
  return omessi.map(r => ({
    ritiroId: r.id,
    motivo:
      motivi.get(r.id) ??
      (r.blocco === null && !inviati.has(r.id) ? 'TOLTO_A_MANO' : 'NESSUN_MEZZO_O_AUTISTA'),
  }))
}
