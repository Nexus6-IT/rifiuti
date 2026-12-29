import { Injectable, InjectionToken, computed, inject, signal } from '@angular/core'
import { takeUntilDestroyed } from '@angular/core/rxjs-interop'
import { NavigationEnd, Router } from '@angular/router'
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

  /** Cambia quando una scheda diventa «letta»: il pallino del «?» si rivaluta. */
  readonly letture = signal(0)

  private grezze: Promise<GuidaPagina[]> | null = null

  constructor() {
    // La procedura richiesta vale solo per la pagina in cui e' stata chiesta.
    const router = inject(Router)
    const percorso = () => router.url.split(/[?#]/)[0]
    let precedente = percorso()
    router.events.pipe(takeUntilDestroyed()).subscribe(e => {
      if (!(e instanceof NavigationEnd) || percorso() === precedente) return
      precedente = percorso()
      this.proceduraRichiesta.set(null)
    })
  }

  /**
   * Letto negli effect: le schede si rivalutano quando arrivano i moduli. `computed`: la rilettura
   * degli stessi moduli non riesegue gli effect (e non fa perdere la scheda scelta).
   */
  readonly moduli = computed(() => this.ctx.moduli())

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

  /** La scheda con quella rotta di registro, se l'utente puo' vederla. */
  async schedaDiRotta(rotta: string): Promise<GuidaPagina | null> {
    return (await this.tutteVisibili()).find(s => s.rotta === rotta) ?? null
  }

  segnaVista(scheda: GuidaPagina): void {
    this.stato().segnaVista(scheda.rotta, scheda.versione)
    this.letture.update(n => n + 1)
  }

  chiudi(): void {
    this.aperta.set(false)
    this.proceduraRichiesta.set(null)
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
