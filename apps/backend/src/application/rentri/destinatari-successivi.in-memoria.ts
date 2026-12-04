import { randomUUID } from 'crypto'
import {
  DestinatarioSuccessivo,
  EsitoAggiuntaDestinatario,
  IDestinatariSuccessiviRepository,
  NuovoDestinatarioSuccessivo,
} from './destinatari-successivi.port'

/** Implementazione in memoria della porta, per i test unitari e l'oracolo (nessun database). */
export class DestinatariSuccessiviInMemoria extends IDestinatariSuccessiviRepository {
  readonly righe: DestinatarioSuccessivo[] = []
  /** Per far fallire la scrittura nei test. */
  errore: Error | null = null

  async aggiungi(
    tenantId: string,
    firId: string,
    dati: NuovoDestinatarioSuccessivo
  ): Promise<EsitoAggiuntaDestinatario> {
    if (this.errore) throw this.errore
    const stesse = this.righe.filter(r => r.tenantId === tenantId && r.firId === firId)
    const gia = stesse.find(r => r.eventoInvioId === dati.eventoInvioId)
    if (gia) return { creato: false, destinatario: gia }
    const riga: DestinatarioSuccessivo = {
      ...dati,
      id: randomUUID(),
      tenantId,
      firId,
      ordine: Math.max(0, ...stesse.map(r => r.ordine)) + 1,
      annullato: false,
      createdAt: new Date(),
    }
    this.righe.push(riga)
    return { creato: true, destinatario: riga }
  }

  async elenca(tenantId: string, firId: string): Promise<DestinatarioSuccessivo[]> {
    return this.righe
      .filter(r => r.tenantId === tenantId && r.firId === firId)
      .sort((a, b) => a.ordine - b.ordine)
  }

  async annullaUltimo(tenantId: string, firId: string): Promise<boolean> {
    const ultimo = [...(await this.elenca(tenantId, firId))].reverse().find(r => !r.annullato)
    if (!ultimo) return false
    ultimo.annullato = true
    return true
  }
}
