import { Injectable, InjectionToken, inject } from '@angular/core'
import type { Driver, DriveStep } from 'driver.js'
import { GuidaContesto } from './contesto'
import { PassoTour } from './modello'
import { inHtmlSicuro } from './testo'

/** La libreria dei tour si scarica solo quando serve. */
export const CARICA_DRIVER = new InjectionToken<() => Promise<typeof import('driver.js')>>(
  'CARICA_DRIVER',
  { providedIn: 'root', factory: () => () => import('driver.js') }
)

export type EsitoTour = 'finito' | 'chiuso' | 'vuoto'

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
  private corrente: Driver | null = null
  private generazione = 0

  async avvia(passi: PassoTour[]): Promise<EsitoTour> {
    this.chiudi()
    const mia = ++this.generazione
    const { driver } = await this.carica()
    // Un altro avvia o un chiudi e' arrivato durante il caricamento.
    if (mia !== this.generazione) return 'chiuso'
    const steps = inPassiDriver(passi)
    if (!steps.length) return 'vuoto'

    return new Promise<EsitoTour>(risolvi => {
      const istanza = driver({
        steps,
        showProgress: true,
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
  }

  chiudi(): void {
    this.generazione++
    this.corrente?.destroy()
  }
}
