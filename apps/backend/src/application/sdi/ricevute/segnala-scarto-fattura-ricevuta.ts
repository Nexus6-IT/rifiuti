import * as Sentry from '@sentry/node'

/**
 * Segnala a Bugsink una fattura arrivata dal provider e non archiviata (4.5p). Solo azienda e codice
 * del motivo, mai il contenuto. Un Bugsink irraggiungibile non deve cambiare l'esito.
 */
export function segnalaScartoFatturaRicevuta(tenantId: string, motivo: string): void {
  segnala('Fattura ricevuta dal provider scartata', { tenantId, motivo })
}

/** Fattura arrivata a un indirizzo del webhook sostituito: chi la manda usa ancora quello di prima. */
export function segnalaFatturaAlVecchioIndirizzo(tenantId: string): void {
  segnala('Fattura ricevuta a un indirizzo del webhook sostituito', { tenantId })
}

function segnala(messaggio: string, tags: Record<string, string>): void {
  try {
    Sentry.captureMessage(messaggio, { level: 'warning', tags })
  } catch {
    // Come `segnalaErroreJob`
  }
}
