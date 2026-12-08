import { Inject, Injectable } from '@nestjs/common'
import { CONSERVATORI, type Conservatore } from './conservatore.port'
import type { CodiceConservatore } from '../../domain/conservazione/codici'

/** Errore di configurazione: conservatore sconosciuto o non ammesso nell'ambiente. */
export class ConservatoreNonDisponibileError extends Error {
  constructor(
    readonly codice: string,
    readonly motivo: 'SCONOSCIUTO' | 'FAKE_IN_PRODUZIONE'
  ) {
    super(
      motivo === 'FAKE_IN_PRODUZIONE'
        ? 'Il conservatore fake non è ammesso in produzione'
        : `Conservatore «${codice}» non disponibile`
    )
  }
}

/**
 * Sceglie l'adattatore dal codice salvato nella configurazione dell'azienda. In produzione
 * (`NODE_ENV=production`) il `fake` e' rifiutato: una conservazione simulata non deve mai
 * sembrare reale.
 */
@Injectable()
export class RegistroConservatori {
  private readonly perCodice = new Map<CodiceConservatore, Conservatore>()

  constructor(@Inject(CONSERVATORI) adattatori: readonly Conservatore[]) {
    for (const a of adattatori) {
      if (this.perCodice.has(a.codice)) {
        throw new Error(`Conservatore «${a.codice}» duplicato.`)
      }
      this.perCodice.set(a.codice, a)
    }
  }

  codiciDisponibili(nodeEnv: string | undefined = process.env.NODE_ENV): CodiceConservatore[] {
    return [...this.perCodice.keys()].filter(c => !(c === 'fake' && nodeEnv === 'production'))
  }

  trova(codice: string, nodeEnv: string | undefined = process.env.NODE_ENV): Conservatore {
    if (codice === 'fake' && nodeEnv === 'production') {
      throw new ConservatoreNonDisponibileError(codice, 'FAKE_IN_PRODUZIONE')
    }
    const a = this.perCodice.get(codice as CodiceConservatore)
    if (a === undefined) throw new ConservatoreNonDisponibileError(codice, 'SCONOSCIUTO')
    return a
  }
}
