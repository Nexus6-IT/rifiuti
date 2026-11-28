import type { MotivoAvvisoUfficio } from './push-campo.service'

/**
 * Porta verso gli avvisi d'ufficio (web push all'amministratore sul telefono, P8). I servizi che
 * registrano esiti dal campo non conoscono il push: chiamano la porta, se c'e', dopo aver
 * confermato la scrittura. Un guasto dell'avviso non deve mai far fallire una registrazione.
 */
export interface NotificaUfficioPorta {
  notificaUfficio(tenantId: string, motivo: MotivoAvvisoUfficio): Promise<unknown>
}
export const NOTIFICA_UFFICIO = Symbol('NOTIFICA_UFFICIO')
