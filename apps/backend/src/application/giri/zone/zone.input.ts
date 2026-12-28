// Normalizzazione dei dati di una zona. L'esistenza di comuni e mezzi la controlla il servizio.
import type { DatiZona } from './zone.tipi'

export interface ValoriZona {
  nome: string
  /** Bit 0 = lunedì … bit 6 = domenica. */
  giorniSettimana: number
  codiciIstat: string[]
  automezziIds: string[]
}

export type EsitoZona = { ok: true; valori: ValoriZona } | { ok: false; messaggi: string[] }

const GIORNI = [1, 2, 3, 4, 5, 6, 7]

export const giorniInMaschera = (giorni: number[]): number =>
  giorni.reduce((maschera, g) => maschera | (1 << (g - 1)), 0)

export const mascheraInGiorni = (maschera: number): number[] =>
  GIORNI.filter(g => maschera & (1 << (g - 1)))

export function normalizzaZona(dati: DatiZona): EsitoZona {
  const messaggi: string[] = []
  const nome = dati.nome?.trim() ?? ''
  if (!nome) messaggi.push('Indica il nome della zona.')
  else if (nome.length > 100) messaggi.push('Il nome può avere al massimo 100 caratteri.')
  if (!dati.giorni?.length || dati.giorni.some(g => !GIORNI.includes(g))) {
    messaggi.push('Scegli almeno un giorno della settimana, da lunedì (1) a domenica (7).')
  }
  if (messaggi.length > 0) return { ok: false, messaggi }
  return {
    ok: true,
    valori: {
      nome,
      giorniSettimana: giorniInMaschera(dati.giorni),
      // Ordinati: due salvataggi concorrenti bloccano l'indice unico nello stesso ordine.
      codiciIstat: [...new Set(dati.codiciIstat)].sort(),
      automezziIds: [...new Set(dati.automezziIds)],
    },
  }
}
