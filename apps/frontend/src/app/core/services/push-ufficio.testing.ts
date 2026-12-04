import type { PermessoNotifiche, PortaPushUfficio } from './push-ufficio.service'

/** Porta finta per i test: registra le chiamate e non tocca il browser. */
export function portaFinta(
  inizio: {
    supportato?: boolean
    installare?: boolean
    permesso?: PermessoNotifiche
    risposta?: PermessoNotifiche
    endpoint?: string | null
  } = {}
): PortaPushUfficio & {
  chiamate: string[]
  endpoint: string | null
  permessoAttuale: PermessoNotifiche
} {
  const stato = {
    chiamate: [] as string[],
    endpoint: inizio.endpoint ?? null,
    permessoAttuale: inizio.permesso ?? 'default',
  }
  return Object.assign(stato, {
    supportato: () => inizio.supportato ?? true,
    richiedeInstallazione: () => inizio.installare ?? false,
    permesso: () => stato.permessoAttuale,
    chiediPermesso: async () => {
      stato.chiamate.push('chiediPermesso')
      stato.permessoAttuale = inizio.risposta ?? 'granted'
      return stato.permessoAttuale
    },
    registra: async () => void stato.chiamate.push('registra'),
    endpointAttuale: async () => stato.endpoint,
    sottoscrivi: async (chiave: string) => {
      stato.chiamate.push(`sottoscrivi:${chiave}`)
      stato.endpoint = 'https://fcm.googleapis.com/fcm/send/xyz-123456789'
      return stato.endpoint
    },
    annullaLocale: async () => {
      stato.chiamate.push('annullaLocale')
      stato.endpoint = null
    },
  })
}
