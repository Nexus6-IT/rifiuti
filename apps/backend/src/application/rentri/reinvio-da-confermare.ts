import { createHash } from 'crypto'
import { eRichiestaNonPartita } from '../../infrastructure/rentri/esito-incerto.error'
import type { EsitoFormulario } from '../../infrastructure/rentri/rentri-api.client'
import { DomainException } from '../../domain/shared/domain-exception'
import { STATUS_RIFIUTO_CERTO } from './carica-copia-cartacea.use-case'
import { EventoFirRentri, NuovoEventoFirRentri } from './eventi-fir-rentri.port'
import { richiestaDiConferma } from './richiesta-di-conferma'

/**
 * Reinvio di una scrittura che si AGGIUNGE al formulario (sosta, annotazione, trasbordi, nuovo destinatario)
 * quando un invio precedente e' rimasto senza esito e l'ente non lo mostra: non si ripete mai da soli, si chiede.
 */

/** Cio' che la domanda mostra; il client la rimanda com'e' in `reinvioConfermato`. */
export interface ConfermaReinvio {
  /** Id della riga dello storico rimasta senza esito. */
  tentativo: string
  /** Impronta dell'elenco letto presso l'ente. */
  pressoEnte: string
}

export type EsitoTransazioneNota =
  | 'IN_ELABORAZIONE'
  | 'ANCORA_IN_ELABORAZIONE'
  | 'RIFIUTATA'
  | 'DA_VERIFICARE'

/** Dopo quanto tempo dall'invio una transazione sempre «in elaborazione» smette di bloccare e si chiede. */
export const ATTESA_MASSIMA_ELABORAZIONE_MS = 24 * 3600_000

/**
 * Che cosa dice la transazione di un invio senza esito partito a `partenza`. `IN_ELABORAZIONE` blocca per 24 ore;
 * poi `ANCORA_IN_ELABORAZIONE`: si guarda il dettaglio e, se l'operazione manca, si chiede. `NON_TROVATA` e una
 * conclusione senza errore non provano che l'operazione manchi: si guarda il dettaglio, senza saltare la
 * finestra.
 */
export function classificaTransazione(
  transazione:
    | { stato: 'IN_ELABORAZIONE' }
    | { stato: 'NON_TROVATA' }
    | { stato: 'COMPLETATA'; esito: EsitoFormulario },
  partenza: Date
): EsitoTransazioneNota {
  if (transazione.stato === 'IN_ELABORAZIONE') {
    return Date.now() - partenza.getTime() < ATTESA_MASSIMA_ELABORAZIONE_MS
      ? 'IN_ELABORAZIONE'
      : 'ANCORA_IN_ELABORAZIONE'
  }
  return transazione.stato === 'COMPLETATA' && transazione.esito.errore
    ? 'RIFIUTATA'
    : 'DA_VERIFICARE'
}

/** L'ente non ha di certo acquisito la richiesta: si puo' ripetere senza domanda. 408 e 409 restano incerti. */
export function eRifiutoCerto(errore: unknown): boolean {
  const status = (errore as { status?: unknown } | null)?.status
  return (
    eRichiestaNonPartita(errore) || (typeof status === 'number' && STATUS_RIFIUTO_CERTO.has(status))
  )
}

/** sha256 dell'elenco letto presso l'ente (una voce per operazione registrata), indipendente dall'ordine. */
export function improntaPressoEnte(voci: readonly string[]): string {
  return createHash('sha256')
    .update(JSON.stringify([...voci].sort()), 'utf8')
    .digest('hex')
}

export function confermaValida(
  conferma: ConfermaReinvio | undefined,
  tentativo: string,
  pressoEnte: string
): boolean {
  return conferma?.tentativo === tentativo && conferma.pressoEnte === pressoEnte
}

const DATA_ORA = new Intl.DateTimeFormat('it-IT', {
  timeZone: 'Europe/Rome',
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
})

/** `gg/mm/aaaa hh:mm`, ora italiana. */
export function dataOraItaliana(istante: Date | string): string {
  return DATA_ORA.format(new Date(istante)).replace(',', '')
}

/** `hh:mm` italiane del primo minuto in cui la finestra dell'invio partito a `partenza` e' passata. */
export function oraDiRiprova(partenza: Date, finestraMs: number): string {
  const fine = Math.ceil((partenza.getTime() + finestraMs) / 60_000) * 60_000
  return dataOraItaliana(new Date(fine)).slice(-5)
}

/** Testo per un errore nato prima di partire (certificato, firma, limitatore): l'ente non ha ricevuto nulla. */
export function motivoNonPartita(errore: unknown): string {
  const causa = errore instanceof Error ? errore.message : String(errore)
  return `la richiesta non è partita verso l'ente (${causa}): nessuna operazione è stata inviata, riprova.`
}

/**
 * Quando e' partito il tentativo: la sua riga INVIATA (storico dal piu' recente), scritta prima del POST. La
 * riga INCERTA ha l'ora in cui si e' smesso di aspettare l'esito. Solo per cio' che si mostra.
 */
function inviatoIl(storico: readonly EventoFirRentri[], tentativo: EventoFirRentri): Date {
  const indice = storico.findIndex(r => r.id === tentativo.id)
  if (tentativo.esito !== 'INCERTA' || indice < 0) return tentativo.createdAt
  const corpo = JSON.stringify(tentativo.payload)
  const prima = storico
    .slice(indice + 1)
    .find(r => r.operazione === tentativo.operazione && JSON.stringify(r.payload) === corpo)
  return prima?.esito === 'INVIATA' ? prima.createdAt : tentativo.createdAt
}

/** La domanda: 409 `*_REINVIO_DA_CONFERMARE` con `metadata.conferma`. */
export function domandaDiReinvio(domanda: {
  rule: string
  /** Che cosa si era inviato, con i suoi dati (es. «la sosta tecnica (luogo, dal ... al ...)»). */
  cosa: string
  /** Che cosa mostra ora l'ente. */
  oraPressoEnte: string
  /** La transazione e' ancora aperta presso l'ente dopo 24 ore. */
  ancoraInElaborazione?: boolean
  tentativo: EventoFirRentri
  /** Lo storico che contiene il tentativo, dal piu' recente. */
  storico: readonly EventoFirRentri[]
  pressoEnte: string
}): DomainException {
  const { rule, cosa, oraPressoEnte, ancoraInElaborazione, tentativo, storico, pressoEnte } =
    domanda
  const conferma: ConfermaReinvio = { tentativo: tentativo.id, pressoEnte }
  const elaborazione = ancoraInElaborazione
    ? "l'ente la dà ancora in elaborazione dopo oltre 24 ore; "
    : ''
  return richiestaDiConferma(
    rule,
    `Il ${dataOraItaliana(inviatoIl(storico, tentativo))} è stato inviato ${cosa}: l'esito non è arrivato e ` +
      `${elaborazione}${oraPressoEnte} Se invii di nuovo può risultare due volte: prima controlla sul portale RENTRI.`,
    conferma
  )
}

const TRACCIA = /^nuovo invio confermato dopo il tentativo ([^\s.]+)\./

/** Il tentativo senza esito che la riga ha sostituito con un nuovo invio confermato, se c'e'. */
export function tentativoSostituito(riga: EventoFirRentri): string | null {
  return TRACCIA.exec(riga.dettaglioEnte ?? '')?.[1] ?? null
}

/** `dettaglioEnte` di ogni riga di un nuovo invio confermato: chi l'ha confermato e' l'`utenteId` della riga. */
export function conTraccia(tentativo: string | null | undefined, testo: string): string {
  return tentativo ? `nuovo invio confermato dopo il tentativo ${tentativo}. ${testo}` : testo
}

/**
 * L'invio di `operazione` rimasto senza esito (storico dal piu' recente): l'ultima riga se `INVIATA`/`INCERTA`.
 * Un nuovo invio confermato e poi rifiutato non chiude il tentativo che doveva sostituire: resta aperto quello.
 * `azzera` indica le righe dopo le quali (andando indietro) non c'e' piu' nulla da chiedere.
 */
export function invioAperto(
  storico: readonly EventoFirRentri[],
  operazione: string,
  azzera: (riga: EventoFirRentri) => boolean = () => false
): EventoFirRentri | null {
  const aperta = (r: EventoFirRentri | undefined): EventoFirRentri | null =>
    r && (r.esito === 'INVIATA' || r.esito === 'INCERTA') ? r : null
  for (const riga of storico) {
    if (azzera(riga)) return null
    if (riga.operazione !== operazione) continue
    if (riga.esito !== 'RIFIUTATA') return aperta(riga)
    const sostituito = tentativoSostituito(riga)
    return sostituito ? aperta(storico.find(r => r.id === sostituito)) : null
  }
  return null
}

/** Identita' dei dati di un invio, dal `payload` dello storico; `null` se non ricostruibile. */
export type IdentitaInvio = (payload: unknown) => string | null

/**
 * I tentativi di `operazione` mai chiusi da un esito certo, uno per identita' dei dati (storico dal piu'
 * recente), dall'ultimo Reset/RollbackFirma accettato. Comprende quelli sostituiti da un invio di altri dati:
 * possono ancora comparire presso l'ente, e ripeterli puo' duplicarli.
 */
export function tentativiSenzaEsito(
  storico: readonly EventoFirRentri[],
  operazione: string,
  identita: IdentitaInvio
): EventoFirRentri[] {
  const decise = new Set<string>()
  // Reinvio confermato e poi rifiutato: per quell'identita' decide la riga che sostituiva.
  const attese = new Map<string, string>()
  const aperti: EventoFirRentri[] = []
  for (const riga of storico) {
    if (
      riga.esito === 'ACCETTATA' &&
      (riga.operazione === 'Reset' || riga.operazione === 'RollbackFirma')
    ) {
      break
    }
    if (riga.operazione !== operazione) continue
    const id = identita(riga.payload)
    if (id === null || decise.has(id)) continue
    const attesa = attese.get(id)
    if (attesa !== undefined && attesa !== riga.id) continue
    if (riga.esito === 'RIFIUTATA') {
      const sostituito = storico.find(r => r.id === tentativoSostituito(riga))
      if (sostituito && identita(sostituito.payload) === id) {
        attese.set(id, sostituito.id)
        continue
      }
    }
    decise.add(id)
    if (riga.esito === 'INVIATA' || riga.esito === 'INCERTA') aperti.push(riga)
  }
  return aperti
}

/**
 * Che cosa riconciliare prima di un invio o di una firma. `soggetto`: il tentativo con gli stessi dati che si
 * stanno per inviare (`stessa`), altrimenti l'ultimo aperto; e' quello su cui valgono finestra e domanda.
 * `altri`: i restanti senza esito, da riconoscere se l'ente li mostra.
 */
export function tentativiDaRiconciliare(
  storico: readonly EventoFirRentri[],
  operazione: string,
  identita: IdentitaInvio,
  ultimoAperto: EventoFirRentri | null,
  stessa: string | null = null
): { soggetto: EventoFirRentri | null; altri: EventoFirRentri[] } {
  const aperti = tentativiSenzaEsito(storico, operazione, identita)
  const stesso = stessa === null ? undefined : aperti.find(r => identita(r.payload) === stessa)
  const soggetto = stesso ?? ultimoAperto
  const idSoggetto = soggetto && identita(soggetto.payload)
  return {
    soggetto,
    altri: aperti.filter(r => r.id !== soggetto?.id && identita(r.payload) !== idSoggetto),
  }
}

/** La riga che chiude (o adotta) un invio rimasto senza esito, con i suoi dati. */
export function rigaDiRiconciliazione(
  pendente: EventoFirRentri,
  esito: 'ACCETTATA' | 'RIFIUTATA',
  dettaglio: string,
  statoFormularioDopo: string | null
): NuovoEventoFirRentri {
  const { tenantId, firId, operazione, payload, transazioneId, utenteId } = pendente
  return {
    tenantId,
    firId,
    operazione,
    payload,
    transazioneId,
    utenteId,
    esito,
    // Una riga RIFIUTATA di un nuovo invio confermato non deve nascondere quello che sostituiva.
    dettaglioEnte:
      esito === 'RIFIUTATA' ? conTraccia(tentativoSostituito(pendente), dettaglio) : dettaglio,
    statoFormularioDopo,
  }
}

/** Rifiuto che la lettura dello stato puo' superare da sola: si ripete. */
const STATUS_LETTURA_TRANSITORIA: ReadonlySet<number> = new Set([408, 423, 429])

/**
 * La transazione non si potra' leggere neanche riprovando (3xx anomalo o 4xx definitivo su `/status`): non dice
 * nulla, e bloccare qui sarebbe senza uscita. Non e' MAI un rifiuto dell'operazione.
 */
function eLetturaImpossibile(errore: unknown): boolean {
  const { status, retryable } = (errore ?? {}) as { status?: unknown; retryable?: unknown }
  return (
    typeof status === 'number' &&
    status >= 300 &&
    status < 500 &&
    retryable !== true &&
    !STATUS_LETTURA_TRANSITORIA.has(status)
  )
}

/**
 * Primo passo della riconciliazione, uguale per tutte le operazioni: la transazione del tentativo aperto.
 * `inElaborazione`: si aspetta, per il tentativo a cui appartiene la transazione. Conclusa con errore: `RIFIUTATA` e si passa al tentativo che sostituiva. Un
 * errore transitorio di lettura si propaga; uno definitivo manda al dettaglio (v. {@link eLetturaImpossibile}).
 * Altrimenti il tentativo da cercare nel dettaglio dell'ente; `null`: nessuno.
 */
export async function esaminaTransazione(
  storico: readonly EventoFirRentri[],
  aperto: EventoFirRentri | null,
  leggiStato: (transazioneId: string) => Promise<Parameters<typeof classificaTransazione>[0]>,
  registra: (riga: NuovoEventoFirRentri) => Promise<void>
): Promise<
  | { pendente: EventoFirRentri; ancoraInElaborazione: boolean }
  | { inElaborazione: EventoFirRentri }
  | null
> {
  let pendente = aperto
  while (pendente) {
    if (!pendente.transazioneId) return { pendente, ancoraInElaborazione: false }
    let esito: EsitoTransazioneNota
    try {
      esito = classificaTransazione(await leggiStato(pendente.transazioneId), pendente.createdAt)
    } catch (errore) {
      if (!eLetturaImpossibile(errore)) throw errore
      esito = 'DA_VERIFICARE'
    }
    if (esito === 'IN_ELABORAZIONE') return { inElaborazione: pendente }
    if (esito !== 'RIFIUTATA') {
      return { pendente, ancoraInElaborazione: esito === 'ANCORA_IN_ELABORAZIONE' }
    }
    await registra(
      rigaDiRiconciliazione(
        pendente,
        'RIFIUTATA',
        "riconciliata: l'ente ha concluso la transazione con errore",
        null
      )
    )
    const sostituito = tentativoSostituito(pendente)
    pendente = storico.find(r => r.id === sostituito) ?? null
  }
  return null
}

/** Quante voci dell'elenco dell'ente sono andate perse nella lettura. */
export function vociIlleggibili(dati: unknown, lette: number): number {
  return Array.isArray(dati) ? dati.length - lette : 0
}

/** In coda al messaggio «ancora in elaborazione»: da quando la persona potra' decidere. */
export function quandoSiPotraDecidere(tentativo: EventoFirRentri): string {
  const fine = tentativo.createdAt.getTime() + ATTESA_MASSIMA_ELABORAZIONE_MS
  return (
    ` Se resta così, dal ${dataOraItaliana(new Date(Math.ceil(fine / 60_000) * 60_000))} ` +
    'potrai confermare un nuovo invio.'
  )
}

/** Senza una conferma valida per quel tentativo e quell'elenco solleva la domanda; restituisce il tentativo. */
export function esigiConferma(
  domanda: Omit<Parameters<typeof domandaDiReinvio>[0], 'pressoEnte'> & {
    voci: readonly string[]
    conferma: ConfermaReinvio | undefined
    /** Voci del dettaglio dell'ente che non si e' riusciti a leggere: la nostra potrebbe essere fra quelle. */
    illeggibili?: number
  }
): string {
  const { voci, conferma, illeggibili = 0, ...resto } = domanda
  const pressoEnte = improntaPressoEnte(
    illeggibili > 0 ? [...voci, `illeggibili:${illeggibili}`] : voci
  )
  if (!confermaValida(conferma, resto.tentativo.id, pressoEnte)) {
    if (illeggibili > 0) {
      resto.oraPressoEnte =
        `ora l'ente mostra ${illeggibili === 1 ? 'una voce' : `${illeggibili} voci`} che WasteFlow non riesce a ` +
        'leggere: potrebbe essere fra quelle.'
    }
    throw domandaDiReinvio({ ...resto, pressoEnte })
  }
  return resto.tentativo.id
}

/** La stessa operazione gia' accettata, e non azzerata da un reset o un rollback successivi. */
export function accettataInPrecedenza(
  storico: readonly EventoFirRentri[],
  operazione: string,
  stessa: (payload: unknown) => boolean
): boolean {
  for (const riga of storico) {
    if (riga.esito !== 'ACCETTATA') continue
    if (riga.operazione === 'Reset' || riga.operazione === 'RollbackFirma') return false
    if (riga.operazione === operazione && stessa(riga.payload)) return true
  }
  return false
}

/** Cio' che si scrive e si dice quando {@link eRifiutoCerto}: risposta dell'ente o richiesta mai partita. */
export function motivoRifiutoCerto(errore: unknown): {
  nonPartita: boolean
  /** Per il messaggio all'utente. */
  motivo: string
  /** Per `dettaglioEnte`. */
  registrato: string
} {
  if (eRichiestaNonPartita(errore)) {
    const motivo = motivoNonPartita(errore)
    return { nonPartita: true, motivo, registrato: motivo }
  }
  const { status, problemTitle, problemDetail } = errore as {
    status?: number
    problemTitle?: string
    problemDetail?: string
  }
  const motivo = [problemTitle, problemDetail].filter(Boolean).join(': ')
  return { nonPartita: false, motivo, registrato: `${status} ${motivo}`.trim() }
}
