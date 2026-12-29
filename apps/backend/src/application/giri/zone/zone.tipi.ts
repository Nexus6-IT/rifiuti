// Tipi ed errori di zone e depositi. I messaggi sono per l'utente, senza id.
import { DomainError } from '../../../core/domain/errors'

export interface DatiZona {
  nome: string
  /** 1 = lunedì … 7 = domenica. */
  giorni: number[]
  codiciIstat: string[]
  automezziIds: string[]
}

export interface ZonaVista {
  id: string
  nome: string
  giorni: number[]
  comuni: Array<{ codiceIstat: string; nome: string; provincia: string }>
  automezziPreferiti: Array<{ id: string; targa: string }>
  versione: number
}

export interface DepositoVista {
  trasportatoreId: string
  ragioneSociale: string
  sedeId: string
  indirizzo: string
  /** true = nessuna scelta, si usa la sede principale. */
  predefinito: boolean
  sediDisponibili: Array<{ id: string; etichetta: string }>
}

export class ZonaDatiNonValidiError extends DomainError {
  constructor(public readonly messaggi: string[]) {
    super(messaggi.join(' '))
    this.name = 'ZonaDatiNonValidiError'
  }
}

export class ZonaNonTrovataError extends DomainError {
  constructor() {
    super('Zona non trovata.')
    this.name = 'ZonaNonTrovataError'
  }
}

export class ZonaModificataError extends DomainError {
  constructor() {
    super('La zona è stata modificata nel frattempo: ricarica e riprova.')
    this.name = 'ZonaModificataError'
  }
}

export class ZonaNomeDuplicatoError extends DomainError {
  constructor() {
    super('Esiste già una zona con questo nome.')
    this.name = 'ZonaNomeDuplicatoError'
  }
}

export class ComuneGiaInZonaError extends DomainError {
  constructor(comune: string, zona: string) {
    super(`Il comune ${comune} è già nella zona «${zona}».`)
    this.name = 'ComuneGiaInZonaError'
  }
}

export class DepositoDatiNonValidiError extends DomainError {
  constructor() {
    super('Scegli una sede attiva del trasportatore.')
    this.name = 'DepositoDatiNonValidiError'
  }
}

/** Il trasportatore non è fra quelli dell'azienda (nessun mezzo attivo e non è il principale). */
export class TrasportatoreSenzaDepositoError extends DomainError {
  constructor() {
    super('Trasportatore non trovato.')
    this.name = 'TrasportatoreSenzaDepositoError'
  }
}
