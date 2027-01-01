import { createHash } from 'crypto'
import { eRichiestaNonPartita } from '../../infrastructure/rentri/esito-incerto.error'
import type { EsitoFormulario } from '../../infrastructure/rentri/rentri-api.client'
import { DomainException } from '../../domain/shared/domain-exception'
import { STATUS_RIFIUTO_CERTO } from './carica-copia-cartacea.use-case'
import { EventoFirRentri } from './eventi-fir-rentri.port'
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
  pressoEnte: string
}): DomainException {
  const { rule, cosa, oraPressoEnte, ancoraInElaborazione, tentativo, pressoEnte } = domanda
  const conferma: ConfermaReinvio = { tentativo: tentativo.id, pressoEnte }
  const elaborazione = ancoraInElaborazione
    ? "l'ente la dà ancora in elaborazione dopo oltre 24 ore; "
    : ''
  return richiestaDiConferma(
    rule,
    `Il ${dataOraItaliana(tentativo.createdAt)} è stato inviato ${cosa}: l'esito non è arrivato e ` +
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
