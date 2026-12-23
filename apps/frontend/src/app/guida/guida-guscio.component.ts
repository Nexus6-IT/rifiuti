import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  HostListener,
  ViewEncapsulation,
  effect,
  inject,
  untracked,
} from '@angular/core'
import { FeatureFlagsService } from '../core/services/feature-flags.service'
import { GuidaContesto } from './contesto'
import { GuidaPannelloComponent } from './guida-pannello.component'
import { GuidaService } from './guida.service'
import { navigatoreAutomatico } from './navigatore'
import { TourService } from './tour.service'

/** Nei test automatici il tour del guscio parte solo con questa chiave a `1`. */
export const CHIAVE_FORZA_GUSCIO = 'wasteflow.guida.forza-guscio'

/**
 * La parte della guida che sta una volta sola nel guscio: pannello Aiuto, F1 e il giro
 * guidato del primo accesso. Porta anche gli stili (globali) della guida.
 */
@Component({
  selector: 'app-guida-guscio',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  encapsulation: ViewEncapsulation.None,
  imports: [GuidaPannelloComponent],
  template: `
    @defer (when guida.aperta()) {
      <app-guida-pannello />
    }
  `,
  styleUrls: ['../../../../../node_modules/driver.js/dist/driver.css', './guida.component.scss'],
})
export class GuidaGuscioComponent {
  protected readonly guida = inject(GuidaService)
  private readonly tour = inject(TourService)
  private readonly contesto = inject(GuidaContesto)
  private readonly ff = inject(FeatureFlagsService)
  private readonly automatico = inject(navigatoreAutomatico)
  private tentato = false
  private attesa: ReturnType<typeof setTimeout> | null = null

  constructor() {
    inject(DestroyRef).onDestroy(() => {
      if (this.attesa) clearTimeout(this.attesa)
      this.tour.chiudi()
    })
    // Il giro parte quando si sa chi e' l'utente e il menu e' completo (moduli caricati).
    effect(() => {
      if (!this.ff.loaded()) return
      untracked(() => {
        if (this.tentato || !this.contesto.identita()) return
        this.tentato = true
        this.attesa = setTimeout(() => void this.avviaTourGuscio(), 500)
      })
    })
  }

  @HostListener('document:keydown', ['$event'])
  scorciatoia(e: KeyboardEvent): void {
    if (e.key !== 'F1' || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return
    e.preventDefault()
    this.guida.aperta.set(!this.guida.aperta())
  }

  async avviaTourGuscio(): Promise<void> {
    if (this.automatico() && !this.forzato()) return
    const scheda = await this.guida.schedaPer('@guscio').catch(() => null)
    if (!scheda?.tour?.length || this.guida.aperta()) return
    if (this.guida.stato().tourFatto(scheda.rotta, scheda.versione)) return
    const esito = await this.tour.avvia(scheda.tour)
    if (esito !== 'vuoto') this.guida.stato().segnaTourFatto(scheda.rotta, scheda.versione)
  }

  private forzato(): boolean {
    try {
      return localStorage.getItem(CHIAVE_FORZA_GUSCIO) === '1'
    } catch {
      return false
    }
  }
}
