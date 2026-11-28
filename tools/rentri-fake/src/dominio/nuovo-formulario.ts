import { SCHEMA_NUOVO_FORMULARIO, DEFINIZIONI_NUOVO_FORMULARIO } from './schema-nuovo-formulario'
import { creaValidatoreContratto } from './validatore-contratto'

/**
 * Validazione del corpo di `POST /formulari/v1.0/` contro
 * `NuovoFormularioModel` del contratto ufficiale, modelli annidati compresi.
 *
 * Le regole NON sono scritte qui: vengono dallo schema generato dal contratto
 * (`schema-nuovo-formulario.ts`, verbatim), compilato da
 * `creaValidatoreContratto` (`validatore-contratto.ts`, condiviso con
 * `trasmissione-dati.ts`). Un validatore scritto a mano sarebbe di nuovo «la
 * nostra idea del contratto» — cioe' il meccanismo che ha lasciato passare
 * per mesi il segnaposto del backend.
 *
 * Restituisce il motivo del rifiuto, oppure `null` se il corpo e' accettabile.
 */
const validaSchemaNuovoFormulario = creaValidatoreContratto(
  SCHEMA_NUOVO_FORMULARIO,
  DEFINIZIONI_NUOVO_FORMULARIO
)

/**
 * Regola scritta nella descrizione di `DatiPartenzaModel.trasbordo_parziale_origine` (non esprimibile nello
 * schema): «Se il dato viene valorizzato, la proprieta' "produttore" non deve essere valorizzata». Il produttore
 * del formulario figlio e' quello originario, indicato dentro `trasbordo_parziale_origine`.
 */
export function validaNuovoFormulario(corpo: unknown): string | null {
  const motivoSchema = validaSchemaNuovoFormulario(corpo)
  if (motivoSchema) return motivoSchema
  const partenza = (corpo as { dati_partenza?: Record<string, unknown> } | null)?.dati_partenza
  if (
    partenza &&
    partenza.trasbordo_parziale_origine != null &&
    partenza.produttore != null
  ) {
    return "Con 'dati_partenza.trasbordo_parziale_origine' valorizzato la proprieta' 'dati_partenza.produttore' non deve essere valorizzata."
  }
  return null
}
