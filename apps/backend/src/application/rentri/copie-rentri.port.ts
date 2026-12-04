/**
 * Registro locale delle copie digitali del FIR (FIR in viaggio, P10, «quarta copia digitale»). Il destinatario
 * restituisce all'ente l'xFIR del formulario chiuso; l'ente rende la copia disponibile a produttore, trasportatori e
 * intermediari, che ne confermano la presa visione. Qui si tiene, per FIR e per ruolo in cui la NOSTRA azienda
 * compare, a che punto e' la copia presso l'ente. La conferma e' sempre un gesto dell'utente: mai automatica.
 */

/** Ruolo della nostra azienda rispetto alla copia. */
export type RuoloCopia = 'DESTINATARIO' | 'PRODUTTORE' | 'TRASPORTATORE' | 'INTERMEDIARIO'

export const RUOLI_CONFERMA: readonly RuoloCopia[] = [
  'PRODUTTORE',
  'TRASPORTATORE',
  'INTERMEDIARIO',
]

/**
 * `CARICATA`: restituita da noi (ruolo `DESTINATARIO`). `DA_CONFERMARE`: l'ente la rende disponibile a noi e non
 * abbiamo ancora confermato la presa visione. `CONFERMATA`: presa visione data (da noi o letta dall'ente).
 */
export type StatoCopia = 'CARICATA' | 'DA_CONFERMARE' | 'CONFERMATA'

/** Nome del ruolo nel contratto (`RuoloConfermaCopiaDigitale`). */
export type RuoloContratto = 'Produttore' | 'Trasportatore' | 'Intermediario'

export function ruoloPerContratto(ruolo: RuoloCopia): RuoloContratto | null {
  switch (ruolo) {
    case 'PRODUTTORE':
      return 'Produttore'
    case 'TRASPORTATORE':
      return 'Trasportatore'
    case 'INTERMEDIARIO':
      return 'Intermediario'
    default:
      return null
  }
}

export interface CopiaRentri {
  id: string
  tenantId: string
  firId: string
  numeroFir: string
  ruolo: RuoloCopia
  stato: StatoCopia
  /** Identificativo della copia presso l'ente. */
  identificativoEnte: string
  /** Unita' locale con cui si e' caricata o confermata la copia (se nota). */
  numIscrSito: string | null
  /** Hash dell'xFIR caricato (solo per il ruolo `DESTINATARIO`). */
  xfirSha256: string | null
  /** Data di caricamento presso l'ente. */
  caricataIl: Date | null
  /** Data di presa visione. */
  confermataIl: Date | null
  /** Prima volta che la copia e' stata vista da noi. */
  rilevataIl: Date
  aggiornataIl: Date
}

export interface NuovaCopia {
  firId: string
  numeroFir: string
  ruolo: RuoloCopia
  stato: StatoCopia
  identificativoEnte: string
  numIscrSito?: string | null
  xfirSha256?: string | null
  caricataIl?: Date | null
  confermataIl?: Date | null
}

export abstract class ICopieRentriRepository {
  /**
   * Scrive la copia del FIR per il ruolo (una per ruolo): la crea o ne aggiorna stato e dati. Una copia
   * `CONFERMATA` non torna mai `DA_CONFERMARE`: la presa visione data non si ritira da qui.
   */
  abstract registra(tenantId: string, dati: NuovaCopia): Promise<CopiaRentri>
  /** Le copie del FIR (una per ruolo). */
  abstract elenca(tenantId: string, firId: string): Promise<CopiaRentri[]>
  /** Le copie ancora da confermare dell'azienda, dalla piu' vecchia. */
  abstract elencaDaConfermare(tenantId: string): Promise<CopiaRentri[]>
}
