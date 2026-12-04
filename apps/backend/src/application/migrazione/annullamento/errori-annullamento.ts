/** Errori dell'annullamento del lotto di import (I10). Messaggi senza dati personali: solo ruoli, stati, categorie e conteggi. */

/** Solo il SUPER_ADMIN annulla (Q6 del piano, come per lo sblocco). */
export class AnnullamentoNonConsentitoError extends Error {
  constructor() {
    super('l annullamento di un lotto lo puo fare solo un SUPER_ADMIN')
    this.name = 'AnnullamentoNonConsentitoError'
  }
}

/** La conferma esplicita manca: il pulsante la manda solo al secondo passaggio. */
export class AnnullamentoSenzaConfermaError extends Error {
  constructor() {
    super('l annullamento richiede la conferma esplicita')
    this.name = 'AnnullamentoSenzaConfermaError'
  }
}

/** Il motivo e' obbligatorio (da 10 a 500 caratteri): finisce nella traccia. */
export class MotivoAnnullamentoMancanteError extends Error {
  constructor() {
    super('il motivo dell annullamento e obbligatorio (da 10 a 500 caratteri)')
    this.name = 'MotivoAnnullamentoMancanteError'
  }
}

/** Il lotto non e' annullabile per il suo stato (in corso, o gia annullato). */
export class LottoNonAnnullabileError extends Error {
  constructor(
    readonly motivo: string,
    readonly giaAnnullato = false
  ) {
    super(`il lotto non si puo annullare: ${motivo}`)
    this.name = 'LottoNonAnnullabileError'
  }
}

/** Almeno una riga del lotto e' stata sbloccata: lo sblocco non si annulla (I9). */
export class LottoSbloccatoError extends Error {
  constructor() {
    super('il lotto ha righe sbloccate per l invio: non si annulla')
    this.name = 'LottoSbloccatoError'
  }
}

/** Qualcosa dipende dal lotto: categoria -> quante righe (correzioni, legami, abbinamenti, ricopie, ...). */
export class LottoConDipendenzeError extends Error {
  constructor(readonly dipendenze: Readonly<Record<string, number>>) {
    super(
      `il lotto ha dipendenze: ${Object.entries(dipendenze)
        .map(([categoria, n]) => `${categoria} ${n}`)
        .join(', ')}`
    )
    this.name = 'LottoConDipendenzeError'
  }
}
