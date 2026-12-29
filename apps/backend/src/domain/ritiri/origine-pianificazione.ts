export type OriginePianificazione = 'PROPOSTA' | 'MANUALE'

export interface AssegnazioneRitiro {
  automezzoId: string | null
  autistaId: string | null
  ordineGiro: number | null
}

/** Mezzo, autista o posizione nel giro indicati: il ritiro è pianificato. */
export const conAssegnazione = (a: AssegnazioneRitiro): boolean =>
  a.automezzoId !== null || a.autistaId !== null || a.ordineGiro !== null

/**
 * Origine da usare in lettura. Un'assegnazione senza origine l'ha scritta una versione del programma che
 * non conosce la pianificazione dei giri (durante il deploy, o dopo un rollback): l'ha fatta una persona,
 * quindi vale MANUALE e i giri non la toccano.
 */
export const origineEffettiva = (
  r: AssegnazioneRitiro & { pianificazioneOrigine: OriginePianificazione | null }
): OriginePianificazione | null =>
  r.pianificazioneOrigine ?? (conAssegnazione(r) ? 'MANUALE' : null)
