/**
 * Letterali del dominio «continuità RENTRI» (pila 8, K0).
 *
 * Devono coincidere ESATTAMENTE con gli enum della migration di K3
 * (piano `docs/superpowers/plans/2026-12-08-continuita-rentri.md`, §6):
 * `rentri_stato_ente`, `rentri_servizio`, `rentri_riallineamento_tipo`,
 * `rentri_riallineamento_stato` e la colonna `fonte` di `rentri_stato_ente_eventi`.
 * Dominio puro: nessun import da framework o infrastruttura.
 */

/** Servizi dell'ente monitorati (§3.4). Uno stato per servizio. */
export const SERVIZI_RENTRI = [
  'FORMULARI',
  'CA_RENTRI',
  'VIDIMAZIONE_FORMULARI',
  'DATI_REGISTRI',
  'ANAGRAFICHE',
  'CODIFICHE',
] as const
export type ServizioRentri = (typeof SERVIZI_RENTRI)[number]

/** Stati dell'ente per servizio (§3.3, §6 `rentri_stato_ente`). */
export const STATI_ENTE = [
  'SCONOSCIUTO',
  'OPERATIVO',
  'LENTO',
  'NON_DISPONIBILE',
  'IN_RIPRESA',
] as const
export type StatoEnte = (typeof STATI_ENTE)[number]

/** Da dove viene una transizione di stato (§6 `rentri_stato_ente_eventi.fonte`). */
export const FONTI_STATO = ['PASSIVO', 'SONDA', 'DICHIARAZIONE'] as const
export type FonteStato = (typeof FONTI_STATO)[number]

/** Classe di un singolo tentativo HTTP verso l'ente (§3.2). */
export const CLASSI_ESITO = [
  'OK',
  'INDISPONIBILE',
  'CONGESTIONE',
  'LENTO',
  'PROBLEMA_AZIENDA',
] as const
export type ClasseEsito = (typeof CLASSI_ESITO)[number]

/** Tipi di voce del riallineamento (§5.2, §6 `rentri_riallineamento_tipo`). */
export const RIALLINEAMENTO_TIPI = [
  'TRASMISSIONE_PERICOLOSO',
  'COPIA_CARTACEA',
  'TRASMISSIONE_REGISTRO',
  'OPERAZIONE_SOSPESA',
  'NUMERO_DA_ANNULLARE',
  'FIR_DIGITALE_DA_VERIFICARE',
] as const
export type RiallineamentoTipo = (typeof RIALLINEAMENTO_TIPI)[number]

/** Stati di una voce (§5.3, §6 `rentri_riallineamento_stato`). */
export const RIALLINEAMENTO_STATI = [
  'DA_FARE',
  'IN_CORSO',
  'FATTA',
  'IN_ERRORE',
  'NON_DOVUTA',
  'FATTA_ALTROVE',
] as const
export type RiallineamentoStato = (typeof RIALLINEAMENTO_STATI)[number]

/**
 * Servizi per cui, se non disponibili, si propone la continuità (§3.4):
 * `formulari` (niente FIR digitale) e `ca-rentri` (niente firma remota).
 * Gli altri mostrano solo stato o banner dedicato.
 */
const SERVIZI_CONTINUITA: ReadonlySet<ServizioRentri> = new Set<ServizioRentri>([
  'FORMULARI',
  'CA_RENTRI',
])

export function serviziCheProponganoContinuita(): readonly ServizioRentri[] {
  return SERVIZI_RENTRI.filter(s => SERVIZI_CONTINUITA.has(s))
}
