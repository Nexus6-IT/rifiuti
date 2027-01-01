import { LoggerService } from '../../core/logger/logger.service'
import type { CredenzialeFirmaUsata } from './completa-operazione-con-firma.use-case'
import { IEventiFirRentriRepository, NuovoEventoFirRentri } from './eventi-fir-rentri.port'

/**
 * Evento da registrare. `credenziale` (C1) e' presente solo per la firma con credenziale PERSONALE: finisce
 * nel `payload` come `origineCredenziale` e `credenzialePersonaId` (mai il `credentials_id`, mai il codice
 * fiscale). L'assenza significa credenziale dell'azienda: i payload esistenti restano identici.
 */
export type EventoDaRegistrare = NuovoEventoFirRentri & { credenziale?: CredenzialeFirmaUsata }

/**
 * Scrive un evento nello storico del viaggio SENZA mai mascherare l'esito dell'operazione: lo storico e'
 * un'aggiunta di tracciabilita', e un suo errore (database, vincolo) si registra nel log e si ingoia.
 */
export async function registraEventoFirRentri(
  eventi: IEventiFirRentriRepository,
  logger: LoggerService,
  evento: EventoDaRegistrare
): Promise<void> {
  const { credenziale, ...base } = evento
  const daSalvare: NuovoEventoFirRentri = credenziale
    ? {
        ...base,
        payload: {
          ...(base.payload && typeof base.payload === 'object' ? (base.payload as object) : {}),
          origineCredenziale: credenziale.origine,
          credenzialePersonaId: credenziale.credenzialePersonaId,
        },
      }
    : base
  try {
    await eventi.registra(daSalvare)
  } catch (errore) {
    logger.error('Scrittura dello storico RENTRI non riuscita', errore as Error, {
      firId: evento.firId,
      tenantId: evento.tenantId,
      operazione: evento.operazione,
      esito: evento.esito,
    })
  }
}

/**
 * Scrittura delle righe di riconciliazione, con lo stesso compare-and-set di `registraInvio`: la riga entra solo
 * se l'ultima dell'operazione e' ancora quella di `storico` (letto prima di interrogare l'ente) o l'ultima scritta
 * da qui. Altrimenti non si sovrascrive cio' che ha scritto un altro: si solleva `superata()` e chi riprova
 * rilegge lo storico. Un errore del database si registra nel log e si ingoia, come per le altre righe.
 */
export function scrittoreDiRiconciliazione(
  eventi: IEventiFirRentriRepository,
  logger: LoggerService,
  storico: readonly { id: string; operazione: string }[],
  operazione: string,
  superata: () => Error
): (riga: NuovoEventoFirRentri) => Promise<void> {
  let visto = storico.find(r => r.operazione === operazione)?.id ?? null
  return async riga => {
    let scritta: { id: string } | null
    try {
      scritta = await eventi.registraInvio(riga, visto)
    } catch (errore) {
      logger.error('Scrittura dello storico RENTRI non riuscita', errore as Error, {
        firId: riga.firId,
        tenantId: riga.tenantId,
        operazione: riga.operazione,
        esito: riga.esito,
      })
      return
    }
    if (!scritta) throw superata()
    visto = scritta.id
  }
}
