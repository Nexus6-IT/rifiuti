/**
 * Contratto HTTP della pianificazione dei giri (`/giri/proposta`, `/giri/valuta`, `/giri/conferma`)
 * e testi italiani dei codici che il backend restituisce.
 */
import { FasciaRitiro } from '../ritiri/ritiri.model'

export type MotivoNonAssegnato =
  | 'COORDINATE_MANCANTI'
  | 'PORTATA'
  | 'ADR'
  | 'NESSUN_MEZZO_O_AUTISTA'
  | 'BLOCCATO_SENZA_MEZZO'
  /** Libero e collocabile, ma l'ufficio lo ha tolto dai giri. */
  | 'TOLTO_A_MANO'

export type AvvisoTappa =
  | 'FUORI_GIORNO_ZONA'
  | 'QUANTITA_IGNOTA'
  | 'MEZZO_NON_PREFERITO_PER_ZONA'
  | 'ORDINE_BLOCCATO_SPOSTATO'
  /** La conferma non scrive i ritiri con FIR: nell'app l'autista potrebbe non vederlo. */
  | 'FIR_SENZA_ORDINE_O_AUTISTA'

export type AvvisoGiro =
  | 'PORTATA_SCONOSCIUTA'
  | 'PORTATA_SUPERATA'
  | 'DEPOSITO_SENZA_COORDINATE'
  | 'AUTISTI_DIVERSI_NEI_BLOCCATI'
  | 'SENZA_AUTISTA'
  /** Stesso autista in piu' giri con sole tappe bloccate: la conferma non li riscrive. */
  | 'AUTISTA_IN_PIU_GIRI'

export type AvvisoGenerale = 'TRASPORTATORE_PRINCIPALE_ASSENTE'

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
  | 'ORDINE_BLOCCATO_IMPOSSIBILE'

export interface ErroreAssegnazione {
  codice: CodiceErroreAssegnazione
  ritiroId?: string
  automezzoId?: string
  autistaId?: string
}

export interface TappaVista {
  ritiroId: string
  /** 0 = ritiro con FIR, che la conferma non scrive: va rimandata com'e' arrivata. */
  versione: number
  /** Il ritiro puo' stare solo su mezzi di questo trasportatore. */
  trasportatoreId: string
  /** Da 1 a n. */
  ordine: number
  bloccata: boolean
  /** MANUALE si può sbloccare dall'anteprima, FIR no. */
  motivoBlocco: 'MANUALE' | 'FIR' | null
  /** Ritiro bloccato con l'autista gia' salvato: la conferma non lo cambia. */
  autistaSalvato: boolean
  avvisi: AvvisoTappa[]
  produttore: string
  /** Unità locale del ritiro: apre la sua riga nella pagina delle coordinate. */
  sedeId: string
  /** Denominazione della sede, o via e civico. */
  sede: string
  comune: string
  cerCode: string
  descrizione: string
  quantita: number
  unita: string
  /** null = quantità non convertibile in kg. */
  kg: number | null
  adr: boolean
  fascia: FasciaRitiro | null
  latitudine: number
  longitudine: number
}

export type NonAssegnatoVista = Omit<TappaVista, 'ordine' | 'latitudine' | 'longitudine'> & {
  motivo: MotivoNonAssegnato
  latitudine: number | null
  longitudine: number | null
}

export interface GiroVista {
  automezzo: { id: string; targa: string; portataKg: number | null; adr: boolean }
  autista: { id: string; etichetta: string } | null
  trasportatoreId: string
  tappe: TappaVista[]
  caricoKg: number
  km: number
  avvisi: AvvisoGiro[]
}

export interface MezzoDisponibile {
  id: string
  targa: string
  trasportatoreId: string
  portataKg: number | null
  adr: boolean
}

export interface AutistaDisponibile {
  id: string
  etichetta: string
  trasportatoreId: string
  /** Abilitazione ADR valida alla data del giro. */
  adrValido: boolean
}

export interface PropostaGiriVista {
  /** AAAA-MM-GG */
  data: string
  giri: GiroVista[]
  nonAssegnati: NonAssegnatoVista[]
  ritiriTerzi: Array<{
    ritiroId: string
    trasportatore: string
    produttore: string
    comune: string
  }>
  depositi: Array<{
    trasportatoreId: string
    etichetta: string
    latitudine: number | null
    longitudine: number | null
  }>
  mezziDisponibili: MezzoDisponibile[]
  autistiDisponibili: AutistaDisponibile[]
  kmTotali: number
  /** Impediscono la conferma. Possono esserci anche nella proposta (due giri bloccati in conflitto). */
  errori: ErroreAssegnazione[]
  /** Non impediscono la conferma e non riguardano un giro preciso. */
  avvisiGenerali: AvvisoGenerale[]
}

export interface RichiestaProposta {
  /** AAAA-MM-GG */
  data: string
  sbloccati?: string[]
  autistiEsclusi?: string[]
}

/** Un giro deciso dall'ufficio: l'ordine delle tappe è quello di `ritiroIds`. */
export interface GiroAssegnato {
  automezzoId: string
  autistaId: string | null
  ritiroIds: string[]
}

export interface RichiestaValutazione extends RichiestaProposta {
  giri: GiroAssegnato[]
}

export interface RitiroVersionato {
  ritiroId: string
  versione: number
}

export interface RichiestaConferma {
  data: string
  sbloccati?: string[]
  giri: Array<{ automezzoId: string; autistaId: string | null; tappe: RitiroVersionato[] }>
  nonAssegnati: RitiroVersionato[]
}

/** Motivo come lo vede l'ufficio: chi e' bloccato a mano si puo' sbloccare, chi ha un FIR no. */
export type MotivoMostrato = MotivoNonAssegnato | 'MANUALE_SENZA_MEZZO'

export function motivoMostrato(r: NonAssegnatoVista): MotivoMostrato {
  return r.motivo === 'BLOCCATO_SENZA_MEZZO' && r.motivoBlocco === 'MANUALE'
    ? 'MANUALE_SENZA_MEZZO'
    : r.motivo
}

export const TESTO_MOTIVO: Readonly<Record<MotivoMostrato, string>> = {
  COORDINATE_MANCANTI: 'Unità locale senza coordinate',
  PORTATA: 'Supera la portata di ogni mezzo',
  ADR: 'Nessun mezzo o autista ADR disponibile',
  NESSUN_MEZZO_O_AUTISTA: 'Nessun mezzo o autista libero',
  BLOCCATO_SENZA_MEZZO: 'Bloccato, ma senza un mezzo disponibile',
  MANUALE_SENZA_MEZZO:
    'Assegnato a mano senza un mezzo disponibile: sbloccalo o scegli il mezzo nel ritiro',
  TOLTO_A_MANO: 'Tolto a mano dal giro',
}

/** Pagina in cui si sistema cio' che un motivo o un avviso segnala. */
export interface Rimedio {
  rotta: string
  testo: string
  /** Modulo che apre la pagina, se non e' quello dei ritiri. */
  modulo?: string
  /** La pagina apre l'unità locale indicata in `?sede=`. */
  perSede?: boolean
}

const TRASPORTATORI: Rimedio = {
  rotta: '/trasportatori',
  testo: 'Trasportatori',
  modulo: 'anagrafiche',
}
const COORDINATE: Rimedio = { rotta: '/ritiri/coordinate', testo: 'Coordinate', perSede: true }
const MEZZI: Rimedio = { rotta: '/ritiri/mezzi', testo: 'Mezzi' }
const AUTISTI: Rimedio = { rotta: '/autisti', testo: 'Autisti' }
const ZONE_DEPOSITI: Rimedio = { rotta: '/ritiri/impostazioni-giri', testo: 'Zone e depositi' }

/** Codici assenti: si risolvono nella pagina stessa, o nel ritiro. */
export const RIMEDI: Readonly<
  Partial<Record<MotivoMostrato | AvvisoTappa | AvvisoGiro | AvvisoGenerale, Rimedio[]>>
> = {
  COORDINATE_MANCANTI: [COORDINATE],
  PORTATA: [MEZZI],
  ADR: [MEZZI, AUTISTI],
  NESSUN_MEZZO_O_AUTISTA: [MEZZI, AUTISTI],
  BLOCCATO_SENZA_MEZZO: [MEZZI],
  FUORI_GIORNO_ZONA: [ZONE_DEPOSITI],
  MEZZO_NON_PREFERITO_PER_ZONA: [ZONE_DEPOSITI],
  PORTATA_SCONOSCIUTA: [MEZZI],
  DEPOSITO_SENZA_COORDINATE: [ZONE_DEPOSITI],
  SENZA_AUTISTA: [AUTISTI],
  TRASPORTATORE_PRINCIPALE_ASSENTE: [TRASPORTATORI, MEZZI, AUTISTI],
}

export const TESTO_AVVISO_TAPPA: Readonly<Record<AvvisoTappa, string>> = {
  FUORI_GIORNO_ZONA: 'Fuori dai giorni della zona',
  QUANTITA_IGNOTA: 'Quantità non convertibile in kg: non conta nel carico',
  MEZZO_NON_PREFERITO_PER_ZONA: 'Mezzo non preferito per la zona',
  ORDINE_BLOCCATO_SPOSTATO: 'Non è nella posizione bloccata a mano',
  FIR_SENZA_ORDINE_O_AUTISTA:
    'Ha un FIR ma gli mancano ordine o autista, e la conferma non li aggiunge: l’autista potrebbe non vederlo',
}

export const TESTO_AVVISO_GIRO: Readonly<Record<AvvisoGiro, string>> = {
  PORTATA_SCONOSCIUTA: 'Portata del mezzo non registrata',
  PORTATA_SUPERATA: 'Portata superata',
  DEPOSITO_SENZA_COORDINATE: 'Deposito senza coordinate: km calcolati solo fra le tappe',
  AUTISTI_DIVERSI_NEI_BLOCCATI: 'Su questo mezzo alcuni ritiri hanno già un altro autista',
  SENZA_AUTISTA: 'Giro senza autista',
  AUTISTA_IN_PIU_GIRI: 'L’autista è anche in un altro giro bloccato',
}

export const TESTO_AVVISO_GENERALE: Readonly<Record<AvvisoGenerale, string>> = {
  TRASPORTATORE_PRINCIPALE_ASSENTE:
    'Fra i trasportatori manca la tua azienda, con la stessa partita IVA: aggiungila, oppure indica il trasportatore su ogni mezzo e autista.',
}

const TESTO_ERRORE: Readonly<Record<CodiceErroreAssegnazione, string>> = {
  ADR_MEZZO: 'Rifiuto ADR su un mezzo non abilitato ADR',
  ADR_AUTISTA: 'Rifiuto ADR con un autista senza abilitazione ADR valida',
  TRASPORTATORE_DIVERSO: 'Il ritiro è di un altro trasportatore: spostalo su un suo mezzo',
  MEZZO_DUPLICATO: 'Il mezzo compare in due giri',
  AUTISTA_DUPLICATO: 'L’autista è già in un altro giro',
  RITIRO_DUPLICATO: 'Il ritiro compare due volte',
  RITIRO_SCONOSCIUTO: 'Un ritiro non è più da pianificare: premi «Proponi giri»',
  MEZZO_SCONOSCIUTO: 'Un mezzo non è più disponibile: premi «Proponi giri»',
  AUTISTA_SCONOSCIUTO: 'L’autista non è disponibile in questa data',
  AUTISTA_MANCANTE: 'Scegli l’autista del giro',
  ORDINE_BLOCCATO_IMPOSSIBILE:
    'Il numero già salvato su questo ritiro non lascia posto alle altre tappe: spostale prima o dopo di lui, o sbloccalo',
}

export function testoErrore(e: ErroreAssegnazione): string {
  // Lo stesso codice vale per il ritiro e per l'autista: li distingue la presenza di `ritiroId`.
  if (e.codice === 'TRASPORTATORE_DIVERSO' && !e.ritiroId) {
    return 'L’autista è di un altro trasportatore'
  }
  return TESTO_ERRORE[e.codice] ?? 'Assegnazione non valida'
}
