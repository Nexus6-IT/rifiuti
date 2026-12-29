import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  effect,
  inject,
  signal,
  untracked,
} from '@angular/core'
import { toSignal } from '@angular/core/rxjs-interop'
import { NavigationEnd, Router } from '@angular/router'
import { filter, map } from 'rxjs'
import { GuidaService } from './guida.service'
import { GuidaPagina } from './modello'
import { navigatoreAutomatico } from './navigatore'

/**
 * Invito alla prima visita, in un angolo in basso: sta sopra la pagina e non sposta il contenuto.
 * La regione `status` resta sempre nel DOM, cosi' lo screen reader annuncia il testo quando arriva.
 */
@Component({
  selector: 'app-guida-invito',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div role="status">
      @if (scheda(); as s) {
        <div class="guida-invito" data-testid="guida-invito" (keydown.escape)="chiudi(s)">
          <span>Prima volta in questa schermata?</span>
          <button type="button" class="guida-invito-apri" (click)="guida.apriSu()">
            Mostrami come si usa
          </button>
          <button
            type="button"
            class="guida-invito-chiudi"
            aria-label="Chiudi l'invito"
            (click)="chiudi(s)"
          >
            ×
          </button>
        </div>
      }
    </div>
  `,
})
export class GuidaInvitoComponent {
  protected readonly guida = inject(GuidaService)
  private readonly router = inject(Router)
  private readonly automatico = inject(navigatoreAutomatico)

  /** La scheda per cui l'invito e' visibile; null = invito nascosto. */
  protected readonly scheda = signal<GuidaPagina | null>(null)
  private readonly url = toSignal(
    this.router.events.pipe(
      filter((e): e is NavigationEnd => e instanceof NavigationEnd),
      map(e => e.urlAfterRedirects)
    ),
    { initialValue: this.router.url }
  )
  private readonly elemento = inject<ElementRef<HTMLElement>>(ElementRef)
  private conta = 0

  constructor() {
    effect(() => {
      const url = this.url()
      this.guida.aperta()
      this.guida.moduli()
      untracked(() => void this.valuta(url))
    })
  }

  protected chiudi(s: GuidaPagina): void {
    // Chiuso da tastiera, il focus non deve finire sul `body`: torna al contenuto.
    if (this.elemento.nativeElement.contains(document.activeElement)) {
      document.getElementById('main-content')?.focus({ preventScroll: true })
    }
    this.guida.segnaVista(s)
    this.scheda.set(null)
  }

  private async valuta(url: string): Promise<void> {
    const mia = ++this.conta
    // Nei test automatici l'invito coprirebbe parte della pagina.
    if (this.automatico()) return
    const s = await this.guida.schedaPer(url).catch(() => null)
    if (mia !== this.conta) return
    this.scheda.set(s && !this.guida.aperta() && this.guida.daVedere(s) ? s : null)
  }
}
