export interface Punto {
  lat: number
  lon: number
}

export type Fascia = 'MATTINA' | 'POMERIGGIO' | null

/** Porta del calcolo delle distanze: oggi in linea d'aria, domani stradali. Dev'essere simmetrica. */
export interface CalcoloDistanze {
  km(a: Punto, b: Punto): number
}

export interface MezzoPianificabile {
  id: string
  targa: string
  trasportatoreId: string
  /** null = portata non registrata: il mezzo accetta tutto, con avviso. */
  portataKg: number | null
  adr: boolean
  /** Id delle zone per cui il mezzo è preferito; vuoto = nessuna preferenza. */
  zonePreferite: string[]
}

export interface AutistaPianificabile {
  id: string
  etichetta: string
  trasportatoreId: string
  /** Abilitazione ADR valida alla data del giro. */
  adrValido: boolean
}

/** Scelte che la proposta non tocca: fatte a mano dall'ufficio, o già finite in un FIR. */
export interface BloccoRitiro {
  motivo: 'MANUALE' | 'FIR'
  automezzoId: string | null
  autistaId: string | null
  ordineGiro: number | null
}

export interface RitiroPianificabile {
  id: string
  /** ISO 8601: a parità di ordine la distinta segue la creazione, poi l'id. */
  creatoIl: string
  trasportatoreId: string
  punto: Punto | null
  /** null = quantità ignota o in un'unità non di massa: conta zero, con avviso. */
  kg: number | null
  adr: boolean
  fascia: Fascia
  zonaId: string | null
  fuoriGiornoZona: boolean
  blocco: BloccoRitiro | null
}

export interface InputPianificazione {
  trasportatori: Array<{ id: string; deposito: Punto | null }>
  mezzi: MezzoPianificabile[]
  autisti: AutistaPianificabile[]
  ritiri: RitiroPianificabile[]
}

export type MotivoNonAssegnato =
  | 'COORDINATE_MANCANTI'
  | 'PORTATA'
  | 'ADR'
  | 'NESSUN_MEZZO_O_AUTISTA'
  | 'BLOCCATO_SENZA_MEZZO'
  /** Solo da `valutaGiri`: un posto ci sarebbe, l'ufficio ha lasciato fuori il ritiro. */
  | 'TOLTO_A_MANO'

export type AvvisoTappa =
  | 'FUORI_GIORNO_ZONA'
  | 'QUANTITA_IGNOTA'
  | 'MEZZO_NON_PREFERITO_PER_ZONA'
  | 'ORDINE_BLOCCATO_SPOSTATO'
  /** Un ritiro con FIR non si scrive: la posizione o l'autista mostrati qui non verranno salvati. */
  | 'FIR_SENZA_ORDINE_O_AUTISTA'

export type AvvisoGiro =
  | 'PORTATA_SCONOSCIUTA'
  | 'PORTATA_SUPERATA'
  | 'DEPOSITO_SENZA_COORDINATE'
  /** Una tappa bloccata ha già un autista diverso da quello del giro o di un'altra tappa bloccata. */
  | 'AUTISTI_DIVERSI_NEI_BLOCCATI'
  | 'SENZA_AUTISTA'
  /** Lo stesso autista già salvato in più giri, e nessuna tappa lo riceverebbe alla conferma. */
  | 'AUTISTA_IN_PIU_GIRI'

export interface Tappa {
  ritiroId: string
  /** Da 1 a n. */
  ordine: number
  bloccata: boolean
  avvisi: AvvisoTappa[]
}

export interface Giro {
  automezzoId: string
  autistaId: string | null
  trasportatoreId: string
  tappe: Tappa[]
  caricoKg: number
  km: number
  avvisi: AvvisoGiro[]
}

export interface PropostaGiri {
  giri: Giro[]
  nonAssegnati: Array<{ ritiroId: string; motivo: MotivoNonAssegnato }>
  kmTotali: number
}

/** Giri decisi dall'ufficio: l'ordine delle tappe è l'ordine di `ritiroIds`. */
export interface Assegnazione {
  giri: Array<{ automezzoId: string; autistaId: string | null; ritiroIds: string[] }>
}

export type CodiceErroreAssegnazione =
  | 'ADR_MEZZO'
  | 'ADR_AUTISTA'
  | 'TRASPORTATORE_DIVERSO'
  | 'MEZZO_DUPLICATO'
  | 'AUTISTA_DUPLICATO'
  | 'RITIRO_DUPLICATO'
  | 'RITIRO_SCONOSCIUTO'
  | 'MEZZO_SCONOSCIUTO'
  | 'AUTISTA_SCONOSCIUTO'
  | 'AUTISTA_MANCANTE'
  /** Troppe tappe prima di un ritiro fermo: con il suo ordine la distinta lo metterebbe prima. */
  | 'ORDINE_BLOCCATO_IMPOSSIBILE'

export interface ErroreAssegnazione {
  codice: CodiceErroreAssegnazione
  ritiroId?: string
  automezzoId?: string
  autistaId?: string
}
