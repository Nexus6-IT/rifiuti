import {
  ChangeDetectionStrategy,
  Component,
  Injector,
  OnInit,
  computed,
  inject,
  signal,
} from '@angular/core'
import { HttpErrorResponse } from '@angular/common/http'
import { CommonModule } from '@angular/common'
import { ButtonModule } from 'primeng/button'
import {
  PushUfficioService,
  type StatoAvvisiTelefono,
} from '../../core/services/push-ufficio.service'
import { quandoConsentito } from '../../core/quando-consentito'
import { AuthService } from '../../core/services/auth.service'
import { ToastService } from '../../core/services/toast.service'

/** Testo per ogni stato: cosa succede e, se serve, cosa fare. */
export const TESTO_STATO: Record<StatoAvvisiTelefono, string> = {
  sconosciuto: 'Controllo in corso…',
  'non-supportato': 'Questo browser non supporta gli avvisi push.',
  installare:
    'Su iPhone gli avvisi funzionano solo con l’app installata: da Safari tocca Condividi, poi «Aggiungi a Home», e riaprila da lì.',
  'non-disponibile': 'Gli avvisi push non sono disponibili per la tua azienda.',
  negato: 'Hai bloccato le notifiche per questo sito: riattivale dalle impostazioni del browser.',
  spento:
    'Ricevi sul telefono un avviso per gli esiti dal campo da riconciliare e per le voci critiche del cruscotto.',
  acceso: 'Questo telefono riceve gli avvisi.',
}

/**
 * Scheda «Avvisi sul telefono» (P8): attiva o toglie le notifiche push di questo dispositivo e
 * l'interruttore per i tipi di avviso d'ufficio. Il push non contiene dati dell'azienda.
 */
@Component({
  selector: 'app-avvisi-telefono',
  standalone: true,
  imports: [CommonModule, ButtonModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (visibile()) {
      <section
        class="surface-card avvisi"
        aria-labelledby="avvisi-titolo"
        data-guida="notifiche.avvisi-telefono"
        data-testid="avvisi-telefono"
      >
        <div class="avvisi__testo">
          <h2 id="avvisi-titolo" class="avvisi__titolo">Avvisi sul telefono</h2>
          <p class="avvisi__descrizione" data-testid="avvisi-stato">{{ testo() }}</p>
        </div>
        <div class="avvisi__azioni">
          @if (push.stato() === 'spento') {
            <p-button
              label="Attiva avvisi"
              icon="pi pi-bell"
              [loading]="push.occupato()"
              (onClick)="attiva()"
              data-testid="avvisi-attiva"
            ></p-button>
          }
          @if (push.stato() === 'acceso') {
            <p-button
              label="Disattiva su questo telefono"
              icon="pi pi-bell-slash"
              [outlined]="true"
              [loading]="push.occupato()"
              (onClick)="disattiva()"
              data-testid="avvisi-disattiva"
            ></p-button>
            <label class="avvisi__interruttore">
              <input
                type="checkbox"
                [checked]="avvisiUfficio()"
                (change)="cambiaAvvisi($any($event.target).checked)"
                data-testid="avvisi-ufficio"
              />
              Esiti da riconciliare e voci critiche
            </label>
          }
        </div>
      </section>
    }
  `,
  styles: [
    `
      .avvisi {
        display: flex;
        flex-wrap: wrap;
        gap: var(--spacing-base);
        align-items: center;
        justify-content: space-between;
        margin-bottom: var(--spacing-base);
      }
      .avvisi__testo {
        flex: 1 1 18rem;
        min-width: 0;
      }
      .avvisi__titolo {
        margin: 0;
        font-size: var(--font-size-lg);
      }
      .avvisi__descrizione {
        margin: 0.25rem 0 0;
        color: var(--text-secondary);
      }
      .avvisi__azioni {
        display: flex;
        flex-direction: column;
        gap: var(--spacing-sm);
        align-items: flex-start;
      }
      .avvisi__interruttore {
        display: flex;
        align-items: center;
        gap: 0.5rem;
        min-height: 44px;
      }
      .avvisi__interruttore input {
        width: 1.25rem;
        height: 1.25rem;
      }
      @media (max-width: 575.98px) {
        .avvisi__azioni {
          width: 100%;
        }
        .avvisi__azioni .p-button {
          width: 100%;
        }
      }
    `,
  ],
})
export class AvvisiTelefonoComponent implements OnInit {
  protected readonly push = inject(PushUfficioService)
  private readonly toast = inject(ToastService)
  private readonly auth = inject(AuthService)
  private readonly injector = inject(Injector)
  protected readonly avvisiUfficio = signal(true)
  /** Gli avvisi d'ufficio sono solo per gli amministratori (decisione 29/11): agli altri ruoli la scheda non compare. */
  protected readonly visibile = computed(() => this.auth.currentUser()?.role === 'ADMIN')

  protected testo(): string {
    return TESTO_STATO[this.push.stato()]
  }

  ngOnInit(): void {
    quandoConsentito(this.visibile, () => void this.leggiStato(), this.injector)
  }

  private async leggiStato(): Promise<void> {
    const stato = await this.push.aggiorna()
    if (stato === 'acceso') this.leggiPreferenze()
  }

  protected async attiva(): Promise<void> {
    try {
      const stato = await this.push.attiva()
      if (stato === 'acceso') this.leggiPreferenze()
    } catch (err) {
      const status = err instanceof HttpErrorResponse ? err.status : 0
      this.toast.error(
        status === 409
          ? 'Questo telefono è già collegato a un altro utente o a un’altra app: toglilo da lì (logout) e riprova.'
          : 'Non è stato possibile attivare gli avvisi su questo telefono. Riprova.'
      )
    }
  }

  protected async disattiva(): Promise<void> {
    try {
      await this.push.disattiva()
    } catch {
      this.toast.error('Non è stato possibile disattivare gli avvisi. Riprova.')
    }
  }

  protected cambiaAvvisi(valore: boolean): void {
    this.avvisiUfficio.set(valore)
    this.push.impostaAvvisiUfficio(valore).subscribe({
      next: p => this.avvisiUfficio.set(p.avvisiUfficio),
      error: () => {
        this.avvisiUfficio.set(!valore)
        this.toast.error('Preferenza non salvata. Riprova.')
      },
    })
  }

  private leggiPreferenze(): void {
    this.push.preferenze().subscribe({
      next: p => this.avvisiUfficio.set(p.avvisiUfficio),
      error: () => undefined,
    })
  }
}
