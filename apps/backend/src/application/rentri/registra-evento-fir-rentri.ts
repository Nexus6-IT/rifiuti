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
