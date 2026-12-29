import { Component, DestroyRef, computed, inject, output, signal } from '@angular/core'
import { takeUntilDestroyed } from '@angular/core/rxjs-interop'
import { NavigationEnd, Router } from '@angular/router'
import { filter } from 'rxjs'
import { AuthService } from '../../core/services/auth.service'
import { RICARICA_PAGINA } from '../../core/services/ricarica-pagina'

/**
 * Tiene noto il ruolo nell'azienda attiva dopo la prima apertura, quando `authGuard` (che sta solo sulla
 * rotta padre) non gira piu':
 *  - ruolo non letto: lo richiede a ogni navigazione, senza bloccare la pagina, e avvisa;
 *  - azienda o utente cambiati in un'altra scheda (il token sta in localStorage, comune a tutte): li
 *    rilegge. La pagina non si ricarica da sola, potrebbe avere modifiche non salvate.
 */
@Component({
  selector: 'app-avviso-ruolo',
  standalone: true,
  template: `
    <div role="status" aria-live="polite">
      @if (auth.ruoloNonLetto()) {
        <div class="avviso" data-testid="avviso-ruolo">
          <span>
            Non è stato possibile leggere il tuo ruolo.
            @if (oraProssimoTentativo(); as ora) {
              Troppe richieste: nuovo tentativo alle {{ ora }}.
            } @else if (auth.letturaRuoloInCorso()) {
              Nuovo tentativo in corso…
            } @else {
              Alcune azioni non sono disponibili.
            }
          </span>
          <button
            type="button"
            [attr.aria-disabled]="auth.letturaRuoloInCorso()"
            (click)="chiediRuolo()"
          >
            Riprova
          </button>
        </div>
      }
      @if (paginaDiPrima()) {
        <div class="avviso" data-testid="avviso-azienda">
          <span>
            Hai cambiato azienda o utente in un'altra scheda: i dati di questa pagina possono essere
            quelli di prima.
          </span>
          <button type="button" (click)="ricaricaPagina()">Ricarica la pagina</button>
        </div>
      }
    </div>
  `,
  styles: [
    `
      .avviso {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 0.5rem 1rem;
        padding: 0.5rem clamp(1rem, 2vw, 1.5rem);
        font-size: var(--font-size-sm, 0.875rem);
        line-height: 1.35;
        border-bottom: 2px solid currentColor;
        background: var(--stato-warn-bg, #fff0c2);
        color: var(--stato-warn-ink, #6b4b00);
      }
      span {
        flex: 1 1 18rem;
        font-weight: 600;
      }
      button {
        font: inherit;
        color: inherit;
        background: none;
        border: 1px solid currentColor;
        border-radius: 4px;
        padding: 0.25rem 0.75rem;
        cursor: pointer;
      }
      button[aria-disabled='true'] {
        opacity: 0.7;
        cursor: default;
      }
    `,
  ],
})
export class AvvisoRuoloComponent {
  protected readonly auth = inject(AuthService)
  private readonly ricarica = inject(RICARICA_PAGINA)

  /** Azienda o utente del token cambiati da un'altra scheda. */
  readonly aziendaCambiata = output<void>()

  /** Azienda e utente con cui la pagina e' stata caricata, e quelli del token attuale. */
  private readonly identitaPagina = this.auth.identitaDelToken()
  private readonly identita = signal(this.identitaPagina)
  protected readonly paginaDiPrima = computed(() => this.identita() !== this.identitaPagina)

  /** Ora del prossimo tentativo (HH:mm), al minuto superiore: non promette prima del dovuto. */
  protected readonly oraProssimoTentativo = computed(() => {
    const quando = this.auth.prossimaLetturaRuolo()
    if (!quando) return null
    return new Date(Math.ceil(quando.getTime() / 60_000) * 60_000).toLocaleTimeString('it-IT', {
      hour: '2-digit',
      minute: '2-digit',
    })
  })

  constructor() {
    inject(Router)
      .events.pipe(
        filter(e => e instanceof NavigationEnd),
        takeUntilDestroyed()
      )
      .subscribe(() => this.chiediRuolo())

    const ascolta = (e: StorageEvent): void => this.seguiAltraScheda(e)
    window.addEventListener('storage', ascolta)
    inject(DestroyRef).onDestroy(() => window.removeEventListener('storage', ascolta))
  }

  /** Senza effetto se il ruolo e' noto; con una richiesta gia' in volo si aspetta quella. */
  protected chiediRuolo(): void {
    if (this.auth.ruoloIgnoto()) this.auth.caricaRuolo().subscribe()
  }

  protected ricaricaPagina(): void {
    this.ricarica()
  }

  private seguiAltraScheda(evento: StorageEvent): void {
    if (evento.key !== 'accessToken' || !evento.newValue) return
    const nuova = this.auth.identitaDelToken()
    if (!nuova || nuova === this.identita()) return
    this.identita.set(nuova)
    this.auth.riallineaAlToken()
    this.chiediRuolo()
    this.aziendaCambiata.emit()
  }
}
