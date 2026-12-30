// Tempo italiano: unica sede delle funzioni che dipendono dal calendario di Roma.
// Il processo gira in UTC e NON si imposta TZ globalmente (decisioni 9 e 10): il fuso
// italiano si applica solo qui, dove serve.

/**
 * Anno solare italiano di un istante, usato per il progressivo del registro e per il MUD.
 *
 * Decisione 9: il registro riparte alle 00:00 italiane del 1° gennaio, cioè alle 23:00 UTC
 * del 31 dicembre (in gennaio vige l'ora solare, UTC+1). Aggiungere un'ora e leggere
 * l'anno UTC è esatto per l'unico istante che conta, il cambio d'anno; a metà anno
 * (ora legale) l'anno non cambia comunque.
 */
export function annoSolareItaliano(istante: Date): number {
  return new Date(istante.getTime() + 60 * 60 * 1000).getUTCFullYear()
}

const formatoGiornoRoma = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Europe/Rome',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
})

/** Giorno di calendario di Roma dell'istante, nel formato 'AAAA-MM-GG'. */
export function giornoItaliano(istante: Date): string {
  return formatoGiornoRoma.format(istante)
}

/** Vero se `testo` e' un giorno di calendario esistente nel formato 'AAAA-MM-GG' (no 30 febbraio). */
export function eGiornoDiCalendario(testo: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(testo)) return false
  const d = new Date(`${testo}T00:00:00.000Z`)
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === testo
}

/**
 * Primo istante (00:00 a Roma) del giorno 'AAAA-MM-GG', con l'ora legale. Serve a leggere un
 * periodo «dal giorno X al giorno Y» sul calendario di Roma e non su quello UTC.
 */
export function inizioGiornoItaliano(giorno: string): Date {
  const [anno, mese, g] = giorno.split('-').map(Number)
  // Roma e' UTC+1 o UTC+2: la mezzanotte locale cade alle 23:00 o alle 22:00 UTC del giorno prima.
  for (const scarto of [2, 1]) {
    const t = new Date(Date.UTC(anno, mese - 1, g, -scarto))
    if (giornoItaliano(t) === giorno && giornoItaliano(new Date(t.getTime() - 1)) !== giorno) {
      return t
    }
  }
  throw new Error(`Giorno non valido: ${giorno}`)
}

/** Mese di calendario di Roma 'AAAA-MM' di `istante`, spostato di `scarto` mesi. */
export function meseItaliano(istante: Date, scarto = 0): string {
  const [anno, mese] = giornoItaliano(istante).split('-').map(Number)
  return new Date(Date.UTC(anno, mese - 1 + scarto, 1)).toISOString().slice(0, 7)
}

/** Primo istante del mese di Roma di `istante`, spostato di `scarto` mesi. */
export function inizioMeseDiRoma(istante: Date, scarto = 0): Date {
  return inizioGiornoItaliano(`${meseItaliano(istante, scarto)}-01`)
}

/**
 * Estremi di un periodo scelto dall'utente: un giorno 'AAAA-MM-GG' e' un giorno di Roma, dal primo
 * all'ultimo millisecondo; ogni altro formato resta l'istante indicato.
 */
export function daIstanteDelPeriodo(valore: string): Date {
  return eGiornoDiCalendario(valore) ? inizioGiornoItaliano(valore) : new Date(valore)
}

export function aIstanteDelPeriodo(valore: string): Date {
  if (!eGiornoDiCalendario(valore)) return new Date(valore)
  const domani = new Date(Date.parse(`${valore}T00:00:00.000Z`) + 24 * 60 * 60 * 1000)
  return new Date(inizioGiornoItaliano(domani.toISOString().slice(0, 10)).getTime() - 1)
}

/** Giorno di calendario di Roma dell'istante, nel formato 'GG/MM/AAAA'. */
export function formattaDataItaliana(istante: Date): string {
  const [anno, mese, giorno] = giornoItaliano(istante).split('-')
  return `${giorno}/${mese}/${anno}`
}

const formatoDataOraRoma = new Intl.DateTimeFormat('it-IT', {
  timeZone: 'Europe/Rome',
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
})

/**
 * Data e ora di Roma dell'istante, nel formato 'GG/MM/AAAA HH:MM'. Ricomposta dalle parti
 * del formatter, così non dipende dalla punteggiatura che la versione di ICU mette tra data e ora.
 */
export function formattaDataOraItaliana(istante: Date): string {
  const parti: Record<string, string> = {}
  for (const parte of formatoDataOraRoma.formatToParts(istante)) parti[parte.type] = parte.value
  return `${parti.day}/${parti.month}/${parti.year} ${parti.hour}:${parti.minute}`
}

const formatoOrarioRoma = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Europe/Rome',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
})

/** Ora di Roma dell'istante, nel formato 'HH:MM:SS', ricomposta dalle parti del formatter. */
export function orarioItaliano(istante: Date): string {
  const parti: Record<string, string> = {}
  for (const parte of formatoOrarioRoma.formatToParts(istante)) parti[parte.type] = parte.value
  return `${parti.hour}:${parti.minute}:${parti.second}`
}
