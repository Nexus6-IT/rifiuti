import type { HttpErrorResponse } from '@angular/common/http';

/** I dati di una voce in coda (esito o ricevuta) che dicono di chi e' e per quale azienda e' nata. */
export interface VoceDiCoda {
  /** `sub` di chi l'ha registrata. */
  utenteId: string;
  /**
   * Azienda in cui e' nata (dal token al momento della registrazione). Assente nelle voci salvate
   * dalla versione precedente dell'app: non si indovina, la voce resta ferma finche' non e' certa.
   */
  aziendaId?: string;
  /** `true` se l'azienda l'ha indicata l'autista a mano: un 404 vuol dire che era un'altra. */
  aziendaDaConferma?: boolean;
}

export type Appartenenza = 'MIA' | 'SENZA_AZIENDA' | 'ALTRA_AZIENDA' | 'ALTRO_UTENTE';

/** A chi appartiene la voce rispetto alla sessione aperta. Si spedisce SOLO `MIA`. */
export function appartenenza(
  v: VoceDiCoda,
  utenteId: string | null,
  aziendaId: string | null,
): Appartenenza {
  if (utenteId === null || v.utenteId !== utenteId) return 'ALTRO_UTENTE';
  if (!v.aziendaId) return 'SENZA_AZIENDA';
  return v.aziendaId === aziendaId ? 'MIA' : 'ALTRA_AZIENDA';
}

/**
 * Intestazione con l'azienda della voce. Il server la confronta con quella dell'utente e, se non
 * coincide, risponde 403 senza scrivere nulla: copre anche il token rinnovato a meta' di un invio.
 */
export const intestazioniAzienda = (v: VoceDiCoda): Record<string, string> =>
  v.aziendaId ? { 'X-Tenant-ID': v.aziendaId } : {};

/** La voce torna «senza azienda»: l'autista aveva indicato quella sbagliata. */
export const SENZA_AZIENDA = { aziendaId: undefined, aziendaDaConferma: undefined } as const;

/** Testo del 403 che ferma gli invii, chiaro anche quando e' cambiata l'azienda dell'utente. */
export function motivoBlocco(err: unknown, messaggio: string | null): string {
  const codice = (err as HttpErrorResponse | null)?.error as { error?: unknown } | null | undefined;
  if (codice?.error === 'AZIENDA_SELEZIONATA_NON_ACCESSIBILE')
    return "il tuo accesso non vale più per l'azienda di queste voci. Esci e rientra nell'app.";
  return messaggio ?? "Accesso non consentito: contatta l'ufficio.";
}
