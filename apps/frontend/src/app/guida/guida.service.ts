import { Injectable, InjectionToken, inject, signal } from '@angular/core'
import { GuidaContesto } from './contesto'
import { filtraScheda } from './filtro'
import { GuidaPagina, VoceRegistro } from './modello'
import { REGISTRO_GUIDA } from './registro'
import { trovaVoce } from './registro-rotte'
import { RisultatoRicerca, cercaNelleSchede } from './ricerca'
import { StatoGuida } from './stato-guida'

export const GUIDA_REGISTRO = new InjectionToken<readonly VoceRegistro[]>('GUIDA_REGISTRO', {
  providedIn: 'root',
  factory: () => REGISTRO_GUIDA,
})

@Injectable({ providedIn: 'root' })
export class GuidaService {
  private readonly ctx = inject(GuidaContesto)
  private readonly registro = inject(GUIDA_REGISTRO)

  readonly aperta = signal(false)
  readonly proceduraRichiesta = signal<number | null>(null)

  private grezze: Promise<GuidaPagina[]> | null = null

  /** La scheda della URL (o `@guscio`), filtrata per ruolo e moduli. */
  async schedaPer(url: string): Promise<GuidaPagina | null> {
    const voce =
      url === '@guscio' ? this.registro.find(v => v.rotta === url) : trovaVoce(url, this.registro)
    if (!voce) return null
    return filtraScheda(await voce.carica(), this.ctx)
  }

  async tutteVisibili(): Promise<GuidaPagina[]> {
    if (!this.grezze) {
      this.grezze = Promise.all(this.registro.map(v => v.carica()))
      // Un caricamento fallito si ritenta alla prossima richiesta.
      this.grezze.catch(() => (this.grezze = null))
    }
    return (await this.grezze)
      .map(s => filtraScheda(s, this.ctx))
      .filter((s): s is GuidaPagina => s !== null)
  }

  /** Senza testo: l'indice alfabetico delle schede visibili. */
  async cerca(testo: string): Promise<RisultatoRicerca[]> {
    const schede = await this.tutteVisibili()
    if (testo.trim()) return cercaNelleSchede(schede, testo)
    return [...schede]
      .sort((a, b) => a.titolo.localeCompare(b.titolo, 'it'))
      .map(s => ({ rotta: s.rotta, titolo: s.titolo }))
  }

  apriSu(procedura?: number): void {
    this.proceduraRichiesta.set(procedura ?? null)
    this.aperta.set(true)
  }

  /** Senza identita' invito e pallino restano spenti. */
  daVedere(scheda: GuidaPagina): boolean {
    if (!this.ctx.identita()) return false
    return !this.stato().vista(scheda.rotta, scheda.versione)
  }

  stato(): StatoGuida {
    let archivio: Storage | null = null
    try {
      archivio = localStorage
    } catch {
      archivio = null
    }
    return new StatoGuida(archivio, this.ctx.identita())
  }
}
