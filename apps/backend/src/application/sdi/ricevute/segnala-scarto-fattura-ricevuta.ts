import * as Sentry from '@sentry/node'

/**
 * Segnala a Bugsink una fattura arrivata dal provider e non archiviata (4.5p). Solo azienda e codice
 * del motivo, mai il contenuto. Un Bugsink irraggiungibile non deve cambiare l'esito.
 */
export function segnalaScartoFatturaRicevuta(tenantId: string, motivo: string): void {
  try {
    Sentry.captureMessage('Fattura ricevuta dal provider scartata', {
      level: 'warning',
      tags: { tenantId, motivo },
    })
  } catch {
    // Come `segnalaErroreJob`
  }
}
