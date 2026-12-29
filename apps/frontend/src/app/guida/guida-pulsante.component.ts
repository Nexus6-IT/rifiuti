import {
  ChangeDetectionStrategy,
  Component,
  effect,
  inject,
  input,
  signal,
  untracked,
} from '@angular/core'
import { toSignal } from '@angular/core/rxjs-interop'
import { NavigationEnd, Router } from '@angular/router'
import { filter, map } from 'rxjs'
import { GuidaService } from './guida.service'

/** Pulsante «?» che apre il pannello Aiuto; il pallino dice che la scheda non e' ancora stata letta. */
@Component({
  selector: 'app-guida-pulsante',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <button
      type="button"
      class="guida-pulsante"
      data-testid="guida-apri"
      data-guida="guscio.aiuto"
      aria-label="Aiuto su questa schermata (F1)"
      [attr.aria-expanded]="guida.aperta()"
      (click)="guida.aperta.set(!guida.aperta())"
    >
      <span aria-hidden="true">?</span>
      @if (!compatto()) {
        <span>Aiuto</span>
      }
      @if (nuovo()) {
        <span class="guida-nuovo" data-testid="guida-nuovo" aria-hidden="true"></span>
      }
    </button>
  `,
})
export class GuidaPulsanteComponent {
  readonly compatto = input(false)

  protected readonly guida = inject(GuidaService)
  private readonly router = inject(Router)
  protected readonly nuovo = signal(false)
  private readonly url = toSignal(
    this.router.events.pipe(
      filter((e): e is NavigationEnd => e instanceof NavigationEnd),
      map(e => e.urlAfterRedirects)
    ),
    { initialValue: this.router.url }
  )
  private conta = 0

  constructor() {
    // Si rivaluta al cambio di URL e all'apertura/chiusura del pannello (che segna la scheda).
    effect(() => {
      const url = this.url()
      this.guida.aperta()
      this.guida.letture()
      this.guida.moduli()
      untracked(() => void this.valuta(url))
    })
  }

  private async valuta(url: string): Promise<void> {
    const mia = ++this.conta
    const scheda = await this.guida.schedaPer(url).catch(() => null)
    if (mia === this.conta) this.nuovo.set(scheda !== null && this.guida.daVedere(scheda))
  }
}
