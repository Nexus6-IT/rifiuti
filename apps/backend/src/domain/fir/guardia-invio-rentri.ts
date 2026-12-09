/**
 * Fase 3 (3.1), D4/Q5: guardia unica per il blocco all'invio a RENTRI dei FIR importati da un altro
 * programma (gestionale precedente). Vale per TUTTE le scritture verso RENTRI su quel FIR (creazione del
 * formulario, accettazione, annullamento, firma, allegati, rilascio, aggancio come bersaglio): uno
 * stesso punto d'ingresso, chiamato PRIMA di ogni I/O, cosi' un FIR importato non genera mai una
 * POST finche' non e' riconciliato (3.6). Il test d'architettura `scritture-rentri-guardate.spec.ts`
 * fa fallire un nuovo punto di scrittura privo della chiamata.
 *
 * `conferma-legame-rentri` non ha la guardia di proposito: lavora solo in locale (nessuna chiamata a
 * RENTRI) e un importato non puo' avere un legame proposto (la modalita' IBRIDA non parte per lui).
 *
 * Un FIR riacquisito da RENTRI (`acquisisci-formulario-rentri`, scelta NUOVO) nasce legato e NON e'
 * un import: non ha `import_source` e non e' bloccato.
 */
import { DomainError } from '../../core/domain/errors'

export class FirBloccatoAllInvioError extends DomainError {
  /** Codice e messaggio della risposta HTTP (409), senza id e senza il motivo interno. */
  static readonly CODICE: string = 'FIR_BLOCCATO_ALL_INVIO'
  static readonly MESSAGGIO_UTENTE: string =
    "FIR importato: l'invio a RENTRI è bloccato fino alla riconciliazione"

  constructor(
    firId: string,
    readonly motivo: string | null,
    /** Messaggio interno alternativo (per le sottoclassi che non sono un import). */
    messaggio?: string
  ) {
    super(
      messaggio ??
        `Il FIR ${firId} e' bloccato all'invio a RENTRI${motivo ? `: ${motivo}` : ''} (importato, in attesa di riconciliazione)`
    )
    this.name = 'FirBloccatoAllInvioError'
  }
}

/** Parte del FIR che serve alla guardia (l'aggregate la soddisfa). */
export interface FirConBloccoInvio {
  readonly id: string
  readonly bloccatoInvio: boolean
  readonly motivoBloccoInvio: string | null
}

/** @throws FirBloccatoAllInvioError se il FIR e' bloccato all'invio a RENTRI */
export function verificaFirNonBloccato(fir: FirConBloccoInvio): void {
  if (fir.bloccatoInvio) throw new FirBloccatoAllInvioError(fir.id, fir.motivoBloccoInvio)
}

/**
 * K6b (Q2): un FIR emesso in continuita' RENTRI (`firs.continuita_periodo_id`) resta CARTACEO per sempre, anche a
 * periodo chiuso: nessun percorso crea o modifica il suo formulario digitale presso l'ente. Estende
 * `FirBloccatoAllInvioError` di proposito: job (rifiuto definitivo, nessun retry), sync e controller lo gestiscono
 * come un blocco all'invio; il filtro HTTP lo risponde con codice e messaggio propri (409).
 */
export class FirCartaceoContinuitaError extends FirBloccatoAllInvioError {
  static override readonly CODICE: string = 'RENTRI_FIR_CARTACEO_CONTINUITA'
  static override readonly MESSAGGIO_UTENTE: string =
    "Questo FIR è stato emesso in continuità RENTRI: è un formulario cartaceo e non si trasmette né si modifica in digitale presso l'ente. " +
    "Per gli adempimenti dopo l'indisponibilità segui l'elenco di riallineamento."

  constructor(firId: string) {
    super(
      firId,
      'emesso in continuità RENTRI (cartaceo)',
      `Il FIR ${firId} è stato emesso in continuità RENTRI: cartaceo, nessuna scrittura digitale presso l'ente`
    )
    this.name = 'FirCartaceoContinuitaError'
  }
}

/** Parte del FIR che serve alla guardia (l'aggregate la soddisfa). */
export interface FirConPeriodoContinuita {
  readonly id: string
  readonly continuitaPeriodoId: string | null
}

/**
 * Guardia dei percorsi che creano o modificano il formulario DIGITALE presso l'ente (K6b). NON va chiamata dai casi
 * d'uso degli adempimenti del riallineamento (trasmissione dei dati dei pericolosi, copia cartacea, annullo di una
 * trasmissione): per un cartaceo di continuita' sono dovuti.
 * @throws FirCartaceoContinuitaError se il FIR e' nato in continuita'
 */
export function verificaFirNonCartaceoContinuita(fir: FirConPeriodoContinuita): void {
  if (fir.continuitaPeriodoId) throw new FirCartaceoContinuitaError(fir.id)
}

/**
 * Codice e messaggio della risposta HTTP (409) per QUALUNQUE blocco all'invio, letti dalla classe concreta: un
 * FIR importato e un cartaceo di continuita' non devono scambiarsi codice e messaggio (K6b). Senza id.
 */
export function descriviBloccoInvio(errore: FirBloccatoAllInvioError): {
  codice: string
  messaggio: string
} {
  const classe = errore.constructor as typeof FirBloccatoAllInvioError
  return { codice: classe.CODICE, messaggio: classe.MESSAGGIO_UTENTE }
}
