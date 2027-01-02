import { randomUUID } from 'crypto'
import {
  EventoFirRentri,
  IEventiFirRentriRepository,
  NuovoEventoFirRentri,
} from './eventi-fir-rentri.port'

/** Implementazione in memoria per i test unitari. */
export class EventiFirRentriInMemoria extends IEventiFirRentriRepository {
  readonly righe: EventoFirRentri[] = []

  async registra(evento: NuovoEventoFirRentri): Promise<EventoFirRentri> {
    const riga: EventoFirRentri = { ...evento, id: randomUUID(), createdAt: new Date() }
    this.righe.push(riga)
    return riga
  }

  async registraInvio(
    evento: NuovoEventoFirRentri,
    ultimoInvioVisto: string | null
  ): Promise<EventoFirRentri | null> {
    const ultimo = (await this.elenca(evento.tenantId, evento.firId)).find(
      r => r.operazione === evento.operazione
    )
    return (ultimo?.id ?? null) === ultimoInvioVisto ? this.registra(evento) : null
  }

  async elenca(tenantId: string, firId: string, limite?: number): Promise<EventoFirRentri[]> {
    return this.righe
      .filter(r => r.tenantId === tenantId && r.firId === firId)
      .slice()
      .reverse()
      .slice(0, limite)
  }
}
