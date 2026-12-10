/** Il periodo di continuita' indicato non esiste per l'azienda (o e' di un'altra: la RLS lo nasconde). */
export class PeriodoContinuitaNonTrovatoError extends Error {
  readonly code = 'PERIODO_CONTINUITA_NON_TROVATO'
  constructor() {
    super('Periodo di continuità RENTRI non trovato.')
    this.name = 'PeriodoContinuitaNonTrovatoError'
  }
}

/** L'elenco di riallineamento nasce alla chiusura: un periodo ancora aperto non ne ha uno. */
export class PeriodoContinuitaApertoError extends Error {
  readonly code = 'PERIODO_CONTINUITA_APERTO'
  constructor() {
    super("La continuità RENTRI è ancora attiva: l'elenco di riallineamento nasce alla chiusura.")
    this.name = 'PeriodoContinuitaApertoError'
  }
}

export class VoceRiallineamentoNonTrovataError extends Error {
  readonly code = 'VOCE_RIALLINEAMENTO_NON_TROVATA'
  constructor() {
    super('Voce di riallineamento non trovata.')
    this.name = 'VoceRiallineamentoNonTrovataError'
  }
}

/** La transizione richiesta non e' ammessa dallo stato attuale della voce (terminale, o non in errore). */
export class TransizioneVoceNonAmmessaError extends Error {
  readonly code = 'RIALLINEAMENTO_STATO_NON_AMMESSO'
  constructor(
    readonly stato: string,
    azione: string
  ) {
    super(`La voce è «${stato}»: non si può ${azione}.`)
    this.name = 'TransizioneVoceNonAmmessaError'
  }
}

/** Un'esecuzione automatica sta lavorando la voce (lock non scaduto): non si chiude da sotto. */
export class VoceInEsecuzioneError extends Error {
  readonly code = 'RIALLINEAMENTO_VOCE_IN_ESECUZIONE'
  constructor() {
    super('La voce è in esecuzione automatica in questo momento: riprova tra qualche minuto.')
    this.name = 'VoceInEsecuzioneError'
  }
}
