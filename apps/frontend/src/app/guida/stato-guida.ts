import { Identita } from './contesto'

type Archivio = Pick<Storage, 'getItem' | 'setItem'>

interface Dati {
  viste: Record<string, number>
  tour: Record<string, number>
}

export const PREFISSO_STATO = 'wasteflow.guida.'

export function chiaveStato(identita: Identita): string {
  return `${PREFISSO_STATO}${identita.utente}.${identita.azienda}`
}

/** Stato «gia' vista» per utente e azienda. Non salva nulla senza archivio o identita'. */
export class StatoGuida {
  constructor(
    private readonly storage: Archivio | null,
    private readonly identita: Identita | null
  ) {}

  vista(rotta: string, versione: number): boolean {
    return (this.leggi().viste[rotta] ?? 0) >= versione
  }

  segnaVista(rotta: string, versione: number): void {
    this.segna('viste', rotta, versione)
  }

  tourFatto(rotta: string, versione: number): boolean {
    return (this.leggi().tour[rotta] ?? 0) >= versione
  }

  segnaTourFatto(rotta: string, versione: number): void {
    this.segna('tour', rotta, versione)
  }

  private segna(campo: keyof Dati, rotta: string, versione: number): void {
    if (!this.storage || !this.identita) return
    const dati = this.leggi()
    dati[campo][rotta] = Math.max(dati[campo][rotta] ?? 0, versione)
    try {
      this.storage.setItem(chiaveStato(this.identita), JSON.stringify(dati))
    } catch {
      // archivio pieno o bloccato: la guida funziona lo stesso
    }
  }

  private leggi(): Dati {
    const vuoto: Dati = { viste: {}, tour: {} }
    if (!this.storage || !this.identita) return vuoto
    try {
      const dati = JSON.parse(
        this.storage.getItem(chiaveStato(this.identita)) ?? 'null'
      ) as Partial<Dati> | null
      return { viste: { ...dati?.viste }, tour: { ...dati?.tour } }
    } catch {
      return vuoto
    }
  }
}
