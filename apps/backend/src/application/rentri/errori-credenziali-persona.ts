// Errori di dominio della credenziale CA-RENTRI per persona (app campo, C1). Il controller li
// traduce in HTTP; i messaggi sono per l'utente, in italiano, senza id e senza codice fiscale.
import { DomainError } from '../../core/domain/errors'

/** 404: la credenziale (o l'utente) non esiste in questa azienda. */
export class CredenzialePersonaNonTrovataError extends DomainError {
  constructor() {
    super('Credenziale di firma non trovata.')
    this.name = 'CredenzialePersonaNonTrovataError'
  }
}

/** 404: l'utente da collegare non esiste in questa azienda. */
export class CredenzialePersonaUtenteNonTrovatoError extends DomainError {
  constructor() {
    super('Utente non trovato.')
    this.name = 'CredenzialePersonaUtenteNonTrovatoError'
  }
}

/** 409 `CREDENZIALE_PERSONA_GIA_ATTIVA`: la persona ha gia' una credenziale attiva (usare «Sostituisci»). */
export class CredenzialePersonaGiaAttivaError extends DomainError {
  readonly code = 'CREDENZIALE_PERSONA_GIA_ATTIVA'
  constructor() {
    super('Questa persona ha già una credenziale di firma attiva: usa «Sostituisci».')
    this.name = 'CredenzialePersonaGiaAttivaError'
  }
}

/** 409 `CREDENZIALE_PERSONA_IN_USO`: il codice e' gia' attivo su un'altra persona dell'azienda. */
export class CredenzialePersonaInUsoError extends DomainError {
  readonly code = 'CREDENZIALE_PERSONA_IN_USO'
  constructor() {
    super('Questo codice è già collegato a un’altra persona.')
    this.name = 'CredenzialePersonaInUsoError'
  }
}

/** 409 `CREDENZIALE_PERSONA_REVOCATA`: l'operazione richiede una credenziale ancora attiva. */
export class CredenzialePersonaRevocataError extends DomainError {
  readonly code = 'CREDENZIALE_PERSONA_REVOCATA'
  constructor() {
    super('La credenziale è già stata revocata.')
    this.name = 'CredenzialePersonaRevocataError'
  }
}

/** 422 `CREDENZIALE_PERSONA_DIFFORME`: l'ente la associa a un'altra persona (o al solo soggetto). */
export class CredenzialePersonaDifformeError extends DomainError {
  readonly code = 'CREDENZIALE_PERSONA_DIFFORME'
  constructor(motivo: 'CODICE_FISCALE' | 'SOLO_SOGGETTO') {
    super(
      motivo === 'SOLO_SOGGETTO'
        ? 'Questa credenziale è abbinata all’azienda e non a una persona: non può essere personale.'
        : 'La credenziale non risulta intestata a questa persona (il codice fiscale non coincide).'
    )
    this.name = 'CredenzialePersonaDifformeError'
  }
}

/** 422 `CREDENZIALE_PERSONA_NON_ATTIVA`: l'ente non la considera attiva. */
export class CredenzialePersonaNonAttivaError extends DomainError {
  readonly code = 'CREDENZIALE_PERSONA_NON_ATTIVA'
  constructor() {
    super('L’ente non considera attiva questa credenziale di firma.')
    this.name = 'CredenzialePersonaNonAttivaError'
  }
}

/** 422 `CREDENZIALE_PERSONA_NON_TROVATA`: l'ente non conosce il codice (o lo rifiuta). */
export class CredenzialePersonaNonTrovataPressoEnteError extends DomainError {
  readonly code = 'CREDENZIALE_PERSONA_NON_TROVATA'
  constructor() {
    super('L’ente non riconosce questo codice di credenziale: controlla di averlo copiato bene.')
    this.name = 'CredenzialePersonaNonTrovataPressoEnteError'
  }
}

/** 503 `CREDENZIALE_PERSONA_ENTE_NON_RAGGIUNGIBILE`: la verifica non e' stata possibile, niente viene salvato. */
export class CredenzialePersonaEnteNonRaggiungibileError extends DomainError {
  readonly code = 'CREDENZIALE_PERSONA_ENTE_NON_RAGGIUNGIBILE'
  constructor() {
    super('Non riesco a verificare la credenziale presso l’ente: riprova più tardi.')
    this.name = 'CredenzialePersonaEnteNonRaggiungibileError'
  }
}

/** 400: dati non validi (porta il messaggio). */
export class CredenzialePersonaDatiNonValidiError extends DomainError {
  constructor(messaggio: string) {
    super(messaggio)
    this.name = 'CredenzialePersonaDatiNonValidiError'
  }
}

/**
 * 422 `CREDENZIALE_PERSONA_NON_ATTIVA` in firma: la credenziale personale e' stata rifiutata
 * dall'ente al momento di firmare (inattiva, revocata, bloccata). MAI ricaduta sull'azienda.
 */
export class CredenzialePersonaRifiutataInFirmaError extends DomainError {
  readonly code = 'CREDENZIALE_PERSONA_NON_ATTIVA'
  constructor() {
    super(
      'La tua credenziale di firma non risulta attiva presso l’ente: contatta l’ufficio per ricollegarla.'
    )
    this.name = 'CredenzialePersonaRifiutataInFirmaError'
  }
}
