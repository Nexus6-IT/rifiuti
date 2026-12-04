/**
 * Porta dei destinatari SUCCESSIVI di un FIR RENTRI respinto o accettato parzialmente (FIR in viaggio, P8).
 *
 * Ogni riga e' lo snapshot di cio' che l'ente ha accettato con `POST /{numero_fir}/destinatario`: NON sostituisce
 * il destinatario del FIR (firmato all'emissione e fuori dall'hash), il FIR ne conserva piu' di uno, in ordine.
 * Si scrive SOLO dopo l'esito positivo dell'ente, mai prima: la copia locale segue il formulario.
 */

/** Cio' che si salva dopo l'esito positivo dell'ente. */
export interface NuovoDestinatarioSuccessivo {
  /** Anagrafica di provenienza, se il destinatario e' stato scelto dal registro. */
  destinatarioId: string | null
  sedeId: string | null
  denominazione: string
  codiceFiscale: string | null
  /** Solo per la forma «sito iscritto» del contratto. */
  numIscrSito: string | null
  indirizzo: string | null
  /** Il corpo di dominio inviato all'ente (mai dati di firma). */
  corpo: Record<string, unknown>
  /** Riga dello storico (`fir_eventi_rentri`) dell'invio: rende la scrittura idempotente. */
  eventoInvioId: string
}

export interface DestinatarioSuccessivo extends NuovoDestinatarioSuccessivo {
  id: string
  tenantId: string
  firId: string
  /** 1 = il primo destinatario successivo del FIR (il destinatario di partenza non e' qui). */
  ordine: number
  /** Tolto dall'ente con un reset prima della firma: resta come traccia. */
  annullato: boolean
  createdAt: Date
}

export interface EsitoAggiuntaDestinatario {
  /** `false` se lo stesso invio era gia' stato registrato: la scrittura e' idempotente. */
  creato: boolean
  destinatario: DestinatarioSuccessivo
}

export abstract class IDestinatariSuccessiviRepository {
  /**
   * Aggiunge il destinatario con `ordine` = ultimo + 1. **Idempotente per `eventoInvioId`**: lo stesso invio non
   * ne crea un secondo. Serializzata per FIR (due riconciliazioni concorrenti non duplicano ne' collidono).
   */
  abstract aggiungi(
    tenantId: string,
    firId: string,
    dati: NuovoDestinatarioSuccessivo
  ): Promise<EsitoAggiuntaDestinatario>
  /** Tutti i destinatari successivi del FIR, dal primo, annullati compresi. */
  abstract elenca(tenantId: string, firId: string): Promise<DestinatarioSuccessivo[]>
  /**
   * L'ente ha tolto con un reset l'ultimo destinatario non firmato: segna come annullato l'ultimo non annullato.
   * `false` se non ce n'e'. Mai una cancellazione.
   */
  abstract annullaUltimo(tenantId: string, firId: string): Promise<boolean>
}
