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
