/** Errori dello sblocco dell'invio dell'import (I9). Messaggi senza dati personali: solo ruoli, stati e id tecnici. */

/** Solo il SUPER_ADMIN sblocca (Q5 del piano). */
export class SbloccoNonConsentitoError extends Error {
  constructor() {
    super('lo sblocco dell invio lo puo fare solo un SUPER_ADMIN')
    this.name = 'SbloccoNonConsentitoError'
  }
}

/** La conferma esplicita manca: il pulsante la manda solo al secondo passaggio. */
export class SbloccoSenzaConfermaError extends Error {
  constructor() {
    super('lo sblocco richiede la conferma esplicita')
    this.name = 'SbloccoSenzaConfermaError'
  }
}

export class LottoNonTrovatoError extends Error {
  constructor() {
    super('lotto di import inesistente per l azienda')
    this.name = 'LottoNonTrovatoError'
  }
}

/** Il lotto non e' sbloccabile: non concluso, o senza movimenti ne FIR (anagrafiche, giacenze). */
export class LottoNonSbloccabileError extends Error {
  constructor(motivo: string) {
    super(`il lotto non si puo sbloccare: ${motivo}`)
    this.name = 'LottoNonSbloccabileError'
  }
}

export class LottoGiaSbloccatoError extends Error {
  constructor() {
    super('il lotto e gia sbloccato')
    this.name = 'LottoGiaSbloccatoError'
  }
}

/** Il rapporto non e' chiuso alla versione indicata, o non comprende il lotto. */
export class RapportoNonChiusoError extends Error {
  constructor(motivo: string) {
    super(`il rapporto non permette lo sblocco: ${motivo}`)
    this.name = 'RapportoNonChiusoError'
  }
}

export class VerbaleMancanteError extends Error {
  constructor() {
    super('manca il verbale firmato dal cliente: caricarlo sul rapporto prima di sbloccare')
    this.name = 'VerbaleMancanteError'
  }
}

/** L'azienda non ha una data d'inizio dell'obbligo RENTRI: la imposta il SUPER_ADMIN (nessun default). */
export class DataObbligoMancanteError extends Error {
  constructor() {
    super(
      'data d inizio dell obbligo RENTRI non impostata per l azienda: impostarla prima di sbloccare'
    )
    this.name = 'DataObbligoMancanteError'
  }
}

/** Movimenti senza identificativo in registri non collegati a RENTRI (o chiusi): da sistemare prima, lo sblocco non si annulla. */
export class RegistroNonCollegatoError extends Error {
  constructor(readonly movimenti: number) {
    super(
      `${movimenti} movimenti del lotto stanno in registri non collegati a RENTRI o chiusi: collega il registro prima di sbloccare`
    )
    this.name = 'RegistroNonCollegatoError'
  }
}

/** Un lotto del rapporto e stato annullato (D7): il verbale firmato e decaduto, serve un nuovo rapporto. */
export class VerbaleDecadutoError extends Error {
  constructor() {
    super('verbale decaduto: genera un nuovo rapporto')
    this.name = 'VerbaleDecadutoError'
  }
}
