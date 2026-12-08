/**
 * Regole condivise da campanella e pagina delle notifiche.
 */

/**
 * Il percorso interno a cui porta una notifica, o null.
 *
 * L'`actionUrl` arriva dal backend: si accetta solo un percorso relativo all'app
 * (inizia con una sola «/»). Indirizzi esterni, «//host», «/\host», schemi come
 * `javascript:`, spazi e caratteri di controllo non si aprono mai.
 */
export function percorsoInternoNotifica(url: string | null | undefined): string | null {
  if (!url || !url.startsWith('/') || url.startsWith('//')) return null
  // Backslash (i browser lo trattano come «/») e caratteri di controllo o spazi.
  // eslint-disable-next-line no-control-regex
  if (/[\\\u0000- \u007f]/.test(url)) return null
  return url
}

const ICONE_PER_TIPO: Record<string, string> = {
  // Tipi veri del backend (enum NotificationType) e quelli storici.
  SIGNATURE_REQUIRED: 'pi pi-file-edit',
  FIR_DEADLINE_APPROACHING: 'pi pi-clock',
  MUD_DEADLINE_APPROACHING: 'pi pi-clock',
  SUBSCRIPTION_EXPIRING: 'pi pi-credit-card',
  AUTORIZZAZIONE_IN_SCADENZA: 'pi pi-clock',
  CERTIFICATO_RENTRI_IN_SCADENZA: 'pi pi-clock',
  TRASPORTATORE_ISCRIZIONE_IN_SCADENZA: 'pi pi-clock',
  DESTINATARIO_AUTORIZZAZIONE_IN_SCADENZA: 'pi pi-clock',
  TRASMISSIONE_REGISTRO_IN_SCADENZA: 'pi pi-clock',
  COPIE_RENTRI_DA_GESTIRE: 'pi pi-copy',
  SYSTEM_ERROR: 'pi pi-exclamation-triangle',
  FIR_SIGNATURE_REQUIRED: 'pi pi-file-edit',
  FIR_COMPLETED: 'pi pi-check-circle',
  RENTRI_SYNC_FAILED: 'pi pi-exclamation-triangle',
  RENTRI_SYNC_SUCCESS: 'pi pi-check',
  COMPLIANCE_ALERT: 'pi pi-shield',
  CONSERVAZIONE_VERSAMENTO_FALLITO: 'pi pi-exclamation-triangle',
  CONSERVAZIONE_IN_SCADENZA: 'pi pi-clock',
  SYSTEM_NOTIFICATION: 'pi pi-info-circle',
}

const ICONE_PER_GRAVITA: Record<string, string> = {
  INFO: 'pi pi-info-circle',
  WARNING: 'pi pi-exclamation-triangle',
  ERROR: 'pi pi-times-circle',
  SUCCESS: 'pi pi-check-circle',
}

/** L'icona del tipo; se il tipo non è noto, quella della gravità; infine il campanello. */
export function iconaNotifica(tipo: string, gravita?: string): string {
  return ICONE_PER_TIPO[tipo] ?? (gravita ? ICONE_PER_GRAVITA[gravita] : undefined) ?? 'pi pi-bell'
}
