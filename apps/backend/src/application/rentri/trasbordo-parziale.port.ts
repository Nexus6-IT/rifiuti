/**
 * Porta del legame fra un FIR figlio e il FIR d'origine di un trasbordo parziale (FIR in viaggio, P7).
 *
 * Il legame sta su colonne dedicate di `firs` (`rentri_trasbordo_origine_*`), fuori dall'aggregate, dall'hash di
 * integrita' e dal documento firmato: nasce alla creazione del figlio, PRIMA di qualunque chiamata all'ente, cosi'
 * un figlio rimasto senza dichiarazione sull'origine si riconosce sempre.
 */

/** Cio' che il figlio ricorda della sua origine. */
export interface OrigineTrasbordoParziale {
  origineFirId: string
  /** Numero RENTRI del FIR d'origine: e' il `numero_fir_origine` del corpo di creazione del figlio. */
  origineNumero: string
  causale: string
}

/** Un figlio di un trasbordo parziale, come lo vede il dettaglio del FIR d'origine. */
export interface FiglioTrasbordoParziale {
  firId: string
  numeroProgressivo: string | null
  /** Numero RENTRI del figlio (null finche' non e' legato all'ente). */
  numeroFirRentri: string | null
  statoFormularioRentri: string | null
  quantita: number
  unitaMisura: string
  causale: string
  /** FIR figlio annullato (da noi o presso l'ente). Non blocca nuovi trasbordi; conta nel residuo solo se l'ente lo aveva ricevuto. */
  annullato: boolean
}

export abstract class ITrasbordoParzialeRepository {
  /**
   * Lega il figlio alla sua origine. Idempotente per lo stesso legame; un figlio gia' legato a un'ORIGINE
   * DIVERSA e' un errore (mai riassegnato in silenzio). Non tocca `versione` ne' le colonne firmate.
   */
  abstract collega(
    tenantId: string,
    figlioFirId: string,
    origine: OrigineTrasbordoParziale
  ): Promise<void>
  /** L'origine del FIR, se e' un figlio di trasbordo parziale. */
  abstract leggiOrigine(tenantId: string, firId: string): Promise<OrigineTrasbordoParziale | null>
  /**
   * TUTTI i figli di un FIR d'origine, dal piu' vecchio, annullati compresi (con il flag `annullato`): se un
   * annullato conti nella quantita' residua dipende da cio' che l'ente ha ricevuto, non da questo repository.
   */
  abstract elencaFigli(tenantId: string, origineFirId: string): Promise<FiglioTrasbordoParziale[]>
}
