/**
 * Porta dello storico delle operazioni del viaggio inviate all'ente (FIR in viaggio, P2): una riga per
 * operazione (quantita', trasporto, rollback, reset, ...), scritta a esito noto. SOLO INSERIMENTO: la
 * tabella `fir_eventi_rentri` non ammette UPDATE ne' DELETE ai ruoli applicativi.
 *
 * Il `payload` e' il corpo di DOMINIO inviato all'ente: mai dati di firma, token ne' certificati.
 */

export type EsitoEventoFirRentri = 'INVIATA' | 'ACCETTATA' | 'RIFIUTATA' | 'INCERTA'

export interface EventoFirRentri {
  id: string
  tenantId: string
  firId: string
  /** Nome dell'`Operazione` del contratto (`DatiQuantita`, `Trasporto`, `Reset`, ...). */
  operazione: string
  payload: unknown | null
  transazioneId: string | null
  esito: EsitoEventoFirRentri
  /** Dettaglio dell'ente (validazione) o del problema locale, in testo. */
  dettaglioEnte: string | null
  /** Stato del formulario riletto dall'ente dopo l'operazione (`StatoFormulario`). */
  statoFormularioDopo: string | null
  utenteId: string | null
  createdAt: Date
}

export type NuovoEventoFirRentri = Omit<EventoFirRentri, 'id' | 'createdAt'>

export abstract class IEventiFirRentriRepository {
  abstract registra(evento: NuovoEventoFirRentri): Promise<EventoFirRentri>
  /**
   * La riga INVIATA di una scrittura che non si puo' ripetere: sotto il blocco del FIR si inserisce solo se
   * l'ultima riga della stessa `operazione` e' ancora `ultimoInvioVisto` (`null`: nessuna). `null` in uscita:
   * un'altra richiesta e' passata nel frattempo, non si scrive e non si invia.
   */
  abstract registraInvio(
    evento: NuovoEventoFirRentri,
    ultimoInvioVisto: string | null
  ): Promise<EventoFirRentri | null>
  /**
   * Dal piu' recente. Senza `limite` e' tutto lo storico del FIR: chi decide (invio, firma, riconciliazione) non
   * deve mai vedere una storia troncata. La sola consultazione passa il suo limite.
   */
  abstract elenca(tenantId: string, firId: string, limite?: number): Promise<EventoFirRentri[]>
}
