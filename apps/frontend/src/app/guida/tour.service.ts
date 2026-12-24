import { Injectable, InjectionToken, inject } from '@angular/core'
import { NavigationStart, Router } from '@angular/router'
import type { Driver, DriveStep } from 'driver.js'
import { GuidaContesto } from './contesto'
import { PassoTour } from './modello'
import { inHtmlSicuro } from './testo'

/** La libreria dei tour si scarica solo quando serve. */
export const CARICA_DRIVER = new InjectionToken<() => Promise<typeof import('driver.js')>>(
  'CARICA_DRIVER',
  { providedIn: 'root', factory: () => () => import('driver.js') }
)

/** `annullato`: chiuso prima di comparire, quindi l'utente non l'ha visto. */
export type EsitoTour = 'finito' | 'chiuso' | 'vuoto' | 'annullato'

/** Il primo elemento con quell'ancora che si vede davvero (non nascosto). */
function elementoVisibile(ancora: string): HTMLElement | undefined {
  return Array.from(document.querySelectorAll<HTMLElement>(`[data-guida="${ancora}"]`)).find(
    e => e.getClientRects().length > 0
  )
}

/**
 * Converte i passi della guida nei passi della libreria. Un passo la cui ancora non si vede
 * (riga assente, pulsante di un altro ruolo, menu chiuso sul telefono) si salta.
 */
export function inPassiDriver(passi: PassoTour[]): DriveStep[] {
  return passi.flatMap(p => {
    const passo: DriveStep = {
      popover: {
        title: inHtmlSicuro(p.titolo),
        description: inHtmlSicuro(p.testo),
        side: p.lato,
      },
    }
    if (p.ancora) {
      const elemento = elementoVisibile(p.ancora)
      if (!elemento) return []
      passo.element = elemento
    }
    return [passo]
  })
}

@Injectable({ providedIn: 'root' })
export class TourService {
  private readonly carica = inject(CARICA_DRIVER)
  private readonly contesto = inject(GuidaContesto)
  private readonly router = inject(Router)
  private corrente: Driver | null = null
  private generazione = 0

  async avvia(passi: PassoTour[]): Promise<EsitoTour> {
    this.chiudi()
    const mia = ++this.generazione
    // Il tour descrive la schermata: se si cambia pagina si chiude.
    const navigazione = this.router.events.subscribe(e => {
      if (e instanceof NavigationStart) this.chiudi()
    })
    // Esc chiude solo il tour e non arriva ai dialog sottostanti. Lo gestiamo qui: la
    // libreria lo ignora se il keydown viene fermato prima di arrivare a `window`.
    const esc = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      e.stopImmediatePropagation()
      this.chiudi()
    }
    try {
      const { driver } = await this.carica()
      // Un altro avvia o un chiudi e' arrivato durante il caricamento.
      if (mia !== this.generazione) return 'annullato'
      const steps = inPassiDriver(passi)
      if (!steps.length) return 'vuoto'
      document.addEventListener('keydown', esc, true)

      return await new Promise<EsitoTour>(risolvi => {
        const istanza = driver({
          steps,
          showProgress: true,
          disableActiveInteraction: true,
          nextBtnText: 'Avanti',
          prevBtnText: 'Indietro',
          doneBtnText: 'Fine',
          closeBtnLabel: 'Chiudi la guida',
          progressText: 'Passo {{current}} di {{total}}',
          animate: !this.contesto.animazioniRidotte(),
          onDestroyed: (_elemento, _passo, opzioni) => {
            if (this.corrente === istanza) this.corrente = null
            risolvi(opzioni.reason === 'done' ? 'finito' : 'chiuso')
          },
        })
        this.corrente = istanza
        istanza.drive()
      })
    } finally {
      navigazione.unsubscribe()
      document.removeEventListener('keydown', esc, true)
    }
  }

  chiudi(): void {
    this.generazione++
    this.corrente?.destroy()
  }
}
