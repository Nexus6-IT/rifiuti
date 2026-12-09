import { Component, DestroyRef, OnInit, computed, inject, signal } from '@angular/core'
import { DOCUMENT } from '@angular/common'
import { FormsModule } from '@angular/forms'
import { RouterLink } from '@angular/router'
import { AuthService } from '../../../core/services/auth.service'
import { ToastService } from '../../../core/services/toast.service'
import {
  CODICE_MOTIVO_OBBLIGATORIO,
  ContinuitaService,
  StatoContinuita,
  StatoEnteVista,
  codiceErrore,
  inContinuita,
  messaggioErroreContinuita,
  motivoPredefinito,
  oraLocale,
  serviziGiu,
} from './continuita.service'

export type VarianteBanner = 'ROSSO' | 'GIALLO' | 'BLU' | 'VIOLA' | 'VERDE'

/** Intervallo di lettura dello stato: dato gia' raccolto dal backend, nessuna chiamata all'ente. */
export const INTERVALLO_POLLING_MS = 60_000

const SERVIZI_CHE_PROPONGONO = ['FORMULARI', 'CA_RENTRI']

function dataLocale(iso: string): string {
  const d = new Date(iso)
  return `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}/${d.getFullYear()} ${oraLocale(iso)}`
}

/**
 * Quale banner mostrare (piano §3.5 / K9). ROSSO solo con FORMULARI o CA_RENTRI non disponibili (stessa regola del
 * motivo facoltativo di K6); con la continuita' attiva: VERDE se i due servizi sono tornati, altrimenti VIOLA.
 */
export function varianteBanner(
  stato: StatoEnteVista | null,
  continuita: StatoContinuita | null
): VarianteBanner | null {
  // Una risposta senza `servizi` (proxy, versione diversa del backend) vale come stato non letto: il banner sta
  // nel layout, e un errore qui fermerebbe il rendering di ogni pagina.
  if (!stato || !Array.isArray(stato.servizi)) return inContinuita(continuita) ? 'VIOLA' : null
  const chiavi = stato.servizi.filter(s => SERVIZI_CHE_PROPONGONO.includes(s.servizio))
  if (inContinuita(continuita)) {
    const tornato = chiavi.length > 0 && chiavi.every(s => s.stato === 'OPERATIVO')
    return tornato ? 'VERDE' : 'VIOLA'
  }
  if (chiavi.some(s => s.stato === 'NON_DISPONIBILE')) return 'ROSSO'
  if (
    stato.servizi.some(
      s => s.stato === 'LENTO' || s.stato === 'IN_RIPRESA' || s.stato === 'NON_DISPONIBILE'
    )
  ) {
    return 'GIALLO'
  }
  if (stato.servizi.some(s => (s.manutenzioni ?? []).length > 0)) return 'BLU'
  return null
}

/**
 * Banner globale sotto la topbar: stato dell'ente RENTRI e continuita'. Polling ogni 60 s, fermo con la scheda
 * nascosta. I testi dicono sempre «secondo le verifiche di WasteFlow»: non e' una dichiarazione dell'ente.
 */
@Component({
  selector: 'app-stato-ente-banner',
  standalone: true,
  imports: [FormsModule, RouterLink],
  template: `
    @if (variante(); as v) {
      <div
        class="seb"
        [class]="'seb seb--' + v.toLowerCase()"
        role="status"
        aria-live="polite"
        data-testid="stato-ente-banner"
        [attr.data-variante]="v"
      >
        <div class="seb__riga">
          <span class="seb__testo" data-testid="stato-ente-banner-testo">{{ testo() }}</span>
          <a class="seb__link" routerLink="/rentri/continuita">Dettagli</a>
          @if (isAdmin() && v === 'ROSSO' && continuita() !== null) {
            <button
              type="button"
              class="seb__azione"
              data-testid="banner-attiva"
              (click)="apri('attiva')"
            >
              Attiva la continuità
            </button>
          }
          @if (isAdmin() && v === 'VERDE') {
            <button
              type="button"
              class="seb__azione"
              data-testid="banner-chiudi"
              (click)="apri('chiudi')"
            >
              Chiudi la continuità
            </button>
          }
        </div>
        @if (pannello(); as p) {
          <form class="seb__form" (ngSubmit)="conferma()" data-testid="banner-form">
            <label class="seb__etichetta" for="seb-motivo">
              {{ motivoObbligatorio() ? 'Motivo (obbligatorio)' : 'Motivo (facoltativo)' }}
            </label>
            <textarea
              id="seb-motivo"
              name="motivo"
              class="seb__motivo"
              rows="2"
              maxlength="500"
              [required]="motivoObbligatorio()"
              [(ngModel)]="motivo"
              data-testid="banner-motivo"
            ></textarea>
            @if (errore()) {
              <p class="seb__errore" role="alert" data-testid="banner-errore">{{ errore() }}</p>
            }
            <div class="seb__bottoni">
              <button
                type="submit"
                class="seb__azione"
                [disabled]="invio() || (motivoObbligatorio() && !motivo.trim())"
                data-testid="banner-conferma"
              >
                {{
                  p === 'attiva'
                    ? 'Conferma: attiva la continuità'
                    : 'Conferma: chiudi la continuità'
                }}
              </button>
              <button type="button" class="seb__link-btn" (click)="annulla()">Annulla</button>
            </div>
          </form>
        }
      </div>
    }
  `,
  styles: [
    `
      :host {
        display: block;
      }
      .seb {
        padding: 0.5rem clamp(1rem, 2vw, 1.5rem);
        font-size: var(--font-size-sm, 0.875rem);
        line-height: 1.35;
        border-bottom: 2px solid currentColor;
      }
      .seb--rosso {
        background: var(--stato-err-bg, #fde4e1);
        color: var(--stato-err-ink, #8f1d1d);
      }
      .seb--giallo {
        background: var(--stato-warn-bg, #fff0c2);
        color: var(--stato-warn-ink, #6b4b00);
      }
      .seb--blu {
        background: #dbeafe;
        color: #1e3a8a;
      }
      .seb--viola {
        background: #ede9fe;
        color: #4c1d95;
      }
      .seb--verde {
        background: var(--stato-ok-bg, #dcefe2);
        color: var(--stato-ok-ink, #1d5a35);
      }
      :host-context([data-theme='dark']) .seb--blu {
        background: #1e3a8a;
        color: #dbeafe;
      }
      :host-context([data-theme='dark']) .seb--viola {
        background: #3b2a73;
        color: #ede9fe;
      }
      .seb__riga {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 0.5rem 1rem;
      }
      .seb__testo {
        flex: 1 1 18rem;
        font-weight: 600;
      }
      .seb__link,
      .seb__link-btn {
        color: inherit;
        text-decoration: underline;
        background: none;
        border: 0;
        padding: 0;
        font: inherit;
        cursor: pointer;
      }
      .seb__azione {
        font: inherit;
        font-weight: 600;
        color: inherit;
        background: transparent;
        border: 2px solid currentColor;
        border-radius: 4px;
        padding: 0.25rem 0.75rem;
        cursor: pointer;
      }
      .seb__azione:disabled {
        opacity: 0.55;
        cursor: not-allowed;
      }
      .seb__form {
        display: flex;
        flex-direction: column;
        gap: 0.375rem;
        margin-top: 0.5rem;
        max-width: 40rem;
      }
      .seb__motivo {
        width: 100%;
        font: inherit;
        padding: 0.375rem;
        color: #141414;
      }
      .seb__errore {
        margin: 0;
        font-weight: 600;
      }
      .seb__bottoni {
        display: flex;
        gap: 1rem;
        align-items: center;
      }
    `,
  ],
})
export class StatoEnteBannerComponent implements OnInit {
  private readonly service = inject(ContinuitaService)
  private readonly auth = inject(AuthService)
  private readonly toast = inject(ToastService)
  private readonly doc = inject(DOCUMENT)
  private readonly destroyRef = inject(DestroyRef)

  readonly stato = signal<StatoEnteVista | null>(null)
  readonly continuita = signal<StatoContinuita | null>(null)
  readonly pannello = signal<'attiva' | 'chiudi' | null>(null)
  readonly motivoObbligatorio = signal(false)
  readonly errore = signal<string | null>(null)
  readonly invio = signal(false)
  motivo = ''

  /** Solo l'ADMIN dell'azienda accende e spegne la continuita' (Q1: il SUPER_ADMIN no). */
  readonly isAdmin = computed(() => this.auth.currentUser()?.role === 'ADMIN')
  readonly variante = computed(() => varianteBanner(this.stato(), this.continuita()))

  readonly testo = computed(() => {
    const v = this.variante()
    const s = this.stato()
    const periodo = this.continuita()?.periodoAperto
    switch (v) {
      case 'ROSSO': {
        const giu = serviziGiu(s ?? null)
        const dal = giu
          .filter(x => x.dal)
          .map(x => x.dal as string)
          .sort()[0]
        const ora = dal ? ` dalle ${oraLocale(dal)}` : ''
        // Una dichiarazione della piattaforma non e' una verifica automatica: non si presenta come tale.
        if (giu.some(x => x.fonte === 'DICHIARAZIONE')) {
          return `Segnalazione dell'amministrazione di WasteFlow: l'ente RENTRI non risulta disponibile${ora}.`
        }
        return `L'ente RENTRI non risponde${ora} (secondo le verifiche di WasteFlow).`
      }
      case 'GIALLO':
        return "L'ente RENTRI risponde lentamente o solo in parte (secondo le verifiche di WasteFlow): le operazioni possono richiedere più tempo."
      case 'BLU':
        return "Manutenzione programmata dell'ente RENTRI: alcuni servizi potrebbero non essere disponibili."
      case 'VIOLA':
        return `Continuità attiva${periodo ? ` dal ${dataLocale(periodo.apertoIl)}` : ''}: i FIR si emettono su carta.`
      case 'VERDE':
        return this.isAdmin()
          ? "L'ente è tornato (secondo le verifiche di WasteFlow): chiudi la continuità."
          : "L'ente è tornato (secondo le verifiche di WasteFlow): un amministratore può chiudere la continuità."
      default:
        return ''
    }
  })

  private timer: ReturnType<typeof setInterval> | null = null

  ngOnInit(): void {
    this.leggi()
    this.timer = setInterval(() => {
      if (this.doc.visibilityState !== 'hidden') this.leggi()
    }, INTERVALLO_POLLING_MS)
    const alRitorno = (): void => {
      if (this.doc.visibilityState !== 'hidden') this.leggi()
    }
    this.doc.addEventListener('visibilitychange', alRitorno)
    this.destroyRef.onDestroy(() => {
      if (this.timer) clearInterval(this.timer)
      this.doc.removeEventListener('visibilitychange', alRitorno)
    })
  }

  /** Letture indipendenti: se una fallisce resta l'ultimo dato noto (il banner non deve sparire per un errore di rete). */
  leggi(): void {
    this.service.statoEnte().subscribe({
      next: s => {
        if (Array.isArray(s?.servizi)) this.stato.set(s)
      },
      error: () => undefined,
    })
    this.service
      .continuita()
      .subscribe({ next: c => this.continuita.set(c), error: () => undefined })
  }

  apri(quale: 'attiva' | 'chiudi'): void {
    this.pannello.set(quale)
    this.motivo = quale === 'attiva' ? motivoPredefinito(this.stato()) : ''
    this.errore.set(null)
    this.motivoObbligatorio.set(false)
  }

  annulla(): void {
    this.pannello.set(null)
    this.errore.set(null)
  }

  conferma(): void {
    const quale = this.pannello()
    if (!quale || this.invio()) return
    if (this.motivoObbligatorio() && !this.motivo.trim()) return
    this.invio.set(true)
    this.errore.set(null)
    const chiamata =
      quale === 'attiva' ? this.service.attiva(this.motivo) : this.service.disattiva(this.motivo)
    chiamata.subscribe({
      next: () => {
        this.invio.set(false)
        this.pannello.set(null)
        this.toast.success(quale === 'attiva' ? 'Continuità attivata.' : 'Continuità chiusa.')
        this.leggi()
      },
      error: err => {
        this.invio.set(false)
        if (codiceErrore(err) === CODICE_MOTIVO_OBBLIGATORIO) this.motivoObbligatorio.set(true)
        this.errore.set(messaggioErroreContinuita(err, 'Operazione non riuscita.'))
      },
    })
  }
}
