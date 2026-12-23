import { Component, OnInit, computed, inject, signal } from '@angular/core'
import { FormsModule } from '@angular/forms'
import { ActivatedRoute } from '@angular/router'
import { AuthService } from '../../../core/services/auth.service'
import { ToastService } from '../../../core/services/toast.service'
import {
  CODICE_MOTIVO_OBBLIGATORIO,
  ContinuitaService,
  ServizioRentri,
  StatoContinuita,
  StatoEnte,
  StatoEnteVista,
  StatoServizio,
  FonteStato,
  TransizioneStorico,
  codiceErrore,
  inContinuita,
  messaggioErroreContinuita,
  motivoPredefinito,
} from './continuita.service'
import { RiallineamentoComponent } from './riallineamento.component'

export const ETICHETTA_SERVIZIO: Readonly<Record<ServizioRentri, string>> = {
  FORMULARI: 'Formulari (FIR digitali)',
  CA_RENTRI: 'Firma remota (CA RENTRI)',
  VIDIMAZIONE_FORMULARI: 'Vidimazione dei formulari',
  DATI_REGISTRI: 'Registri di carico e scarico',
  ANAGRAFICHE: 'Anagrafiche',
  CODIFICHE: 'Codifiche',
}

export const ETICHETTA_STATO_ENTE: Readonly<Record<StatoEnte, string>> = {
  SCONOSCIUTO: 'Non verificato',
  OPERATIVO: 'Operativo',
  LENTO: 'Lento',
  NON_DISPONIBILE: 'Non disponibile',
  IN_RIPRESA: 'In ripresa',
}

export const ETICHETTA_DICHIARAZIONE = "Dichiarazione dell'amministrazione di WasteFlow"

/** Chi ha deciso un cambio di stato, detto senza attribuirlo all'ente. */
export const ETICHETTA_FONTE: Readonly<Record<FonteStato, string>> = {
  PASSIVO: 'Verifica di WasteFlow (esiti delle chiamate)',
  SONDA: 'Verifica di WasteFlow (sonda)',
  DICHIARAZIONE: ETICHETTA_DICHIARAZIONE,
  SCADENZA: 'Scadenza automatica di una segnalazione senza nuove evidenze',
}

const MOTIVI_NOTI: Readonly<Record<string, string>> = {
  NESSUNA_EVIDENZA_RECENTE: 'nessuna evidenza recente di disservizio',
}

/** Motivo di una transizione in forma leggibile: mai un codice grezzo; il testo libero (dichiarazioni) si mostra. */
export function motivoLeggibile(t: TransizioneStorico): string | null {
  if (t.fonte === 'SCADENZA' || !t.motivo) return null
  const noto = MOTIVI_NOTI[t.motivo]
  if (noto) return noto
  return /^[A-Z0-9_]+$/.test(t.motivo) ? null : t.motivo
}

/** Messaggio da mostrare per un servizio: una dichiarazione si riconosce dal campo `fonte`, non dal testo. */
export function messaggioServizio(
  s: StatoServizio
): { etichetta: string | null; testo: string } | null {
  if (s.fonte === 'DICHIARAZIONE') {
    return { etichetta: ETICHETTA_DICHIARAZIONE, testo: s.messaggioEnte ?? '' }
  }
  if (!s.messaggioEnte) return null
  return { etichetta: null, testo: s.messaggioEnte }
}

function dataOra(iso: string | null): string {
  if (!iso) return '—'
  const d = new Date(iso)
  const p = (n: number): string => String(n).padStart(2, '0')
  return `${p(d.getDate())}/${p(d.getMonth() + 1)}/${d.getFullYear()} ${p(d.getHours())}:${p(d.getMinutes())}`
}

/**
 * Pagina «Continuità RENTRI»: stato dell'ente per servizio, periodi di continuita', elenco di riallineamento.
 * Accetta `?fir=<id>` e l'ancora `#riallineamento` (K10 vi rimanda dal dettaglio del FIR).
 */
@Component({
  selector: 'app-continuita-rentri',
  standalone: true,
  imports: [FormsModule, RiallineamentoComponent],
  template: `
    <div class="page">
      <header class="page-header">
        <div class="page-header__titles">
          <h1 class="page-title">Continuità RENTRI</h1>
          <p class="page-subtitle">
            Stato dell’ente secondo le verifiche di WasteFlow e gestione dei FIR su carta durante un
            disservizio
          </p>
        </div>
      </header>

      @if (errore()) {
        <p class="cont__errore" role="alert" data-testid="cont-errore">{{ errore() }}</p>
      }

      <section
        data-guida="rentri-continuita.stato"
        class="surface-card"
        aria-labelledby="cont-stato"
        data-testid="cont-stato"
      >
        <h2 id="cont-stato">Stato dell’ente</h2>
        @if (inCont()) {
          <p role="status" aria-live="polite" data-testid="cont-attiva">
            Continuità attiva dal {{ ora(periodoAperto()?.apertoIl ?? null) }}: i FIR si emettono su
            carta.
          </p>
        }
        <table class="cont__tabella">
          <caption class="sr-only">
            Stato per servizio
          </caption>
          <thead>
            <tr>
              <th scope="col">Servizio</th>
              <th scope="col">Stato</th>
              <th scope="col">Dal</th>
              <th scope="col">Note</th>
            </tr>
          </thead>
          <tbody>
            @for (s of servizi(); track s.servizio) {
              <tr data-testid="cont-servizio">
                <th scope="row">{{ servizio(s.servizio) }}</th>
                <td data-testid="cont-servizio-stato">{{ statoEnte(s.stato) }}</td>
                <td>{{ ora(s.dal) }}</td>
                <td>
                  @if (messaggio(s); as m) {
                    @if (m.etichetta) {
                      <strong data-testid="cont-dichiarazione">{{ m.etichetta }}</strong>
                      @if (m.testo) {
                        : {{ m.testo }}
                      }
                    } @else {
                      Messaggio pubblicato dall’ente: {{ m.testo }}
                    }
                  }
                  @for (n of s.manutenzioni; track n) {
                    <div>Manutenzione programmata: {{ n }}</div>
                  }
                </td>
              </tr>
            }
          </tbody>
        </table>

        @if (isAdmin()) {
          @if (!inCont()) {
            <button type="button" data-testid="cont-attiva-btn" (click)="apri('attiva')">
              Attiva la continuità
            </button>
          } @else {
            <button type="button" data-testid="cont-chiudi-btn" (click)="apri('chiudi')">
              Chiudi la continuità
            </button>
          }
        }
        @if (pannello()) {
          <form class="cont__form" (ngSubmit)="conferma()" data-testid="cont-form">
            <label for="cont-motivo">{{
              motivoObbligatorio() ? 'Motivo (obbligatorio)' : 'Motivo (facoltativo)'
            }}</label>
            <textarea
              id="cont-motivo"
              name="motivo"
              rows="2"
              maxlength="500"
              [(ngModel)]="motivo"
              [required]="motivoObbligatorio()"
              data-testid="cont-motivo"
            ></textarea>
            @if (erroreForm()) {
              <p role="alert" class="cont__errore" data-testid="cont-errore-form">
                {{ erroreForm() }}
              </p>
            }
            <div>
              <button
                type="submit"
                data-testid="cont-conferma"
                [disabled]="invio() || (motivoObbligatorio() && !motivo.trim())"
              >
                Conferma
              </button>
              <button type="button" (click)="pannello.set(null)">Annulla</button>
            </div>
          </form>
        }

        @if (isSuperAdmin()) {
          <form class="cont__form" (ngSubmit)="dichiara()" data-testid="cont-dichiara-form">
            <h3>Dichiarazione dell’amministrazione di WasteFlow</h3>
            <label for="cont-dich-stato">Dichiaro</label>
            <select id="cont-dich-stato" name="stato" [(ngModel)]="dichStato">
              <option value="NON_DISPONIBILE">Ente non disponibile (tutti i servizi)</option>
              <option value="REVOCA">Revoca: torna alla verifica automatica</option>
            </select>
            <label for="cont-dich-motivo">Motivo (almeno 10 caratteri)</label>
            <textarea
              id="cont-dich-motivo"
              name="dichMotivo"
              rows="2"
              minlength="10"
              maxlength="500"
              [(ngModel)]="dichMotivo"
              data-testid="cont-dich-motivo"
            ></textarea>
            <button
              type="submit"
              data-testid="cont-dich-invia"
              [disabled]="dichMotivo.trim().length < 10 || invioDichiarazione()"
            >
              Registra la dichiarazione
            </button>
          </form>
        }
      </section>

      <section
        data-guida="rentri-continuita.storico"
        class="surface-card"
        aria-labelledby="cont-storico"
        data-testid="cont-storico"
      >
        <h2 id="cont-storico">Storico delle transizioni</h2>
        @if (storico().length === 0) {
          <p data-testid="cont-storico-vuoto">Nessuna transizione registrata.</p>
        } @else {
          <ul role="list">
            @for (t of storico(); track t.id) {
              <li data-testid="cont-storico-riga">
                {{ ora(t.quando) }} — {{ servizio(t.servizio) }}: {{ statoEnte(t.da) }} →
                {{ statoEnte(t.a) }}. {{ fonte(t) }}
                @if (motivoTransizione(t); as m) {
                  . Motivo: {{ m }}
                }
                @if (t.messaggioEnte) {
                  . Messaggio pubblicato dall’ente: {{ t.messaggioEnte }}
                }
              </li>
            }
          </ul>
        }
      </section>

      <section
        data-guida="rentri-continuita.periodi"
        class="surface-card"
        aria-labelledby="cont-periodi"
        data-testid="cont-periodi"
      >
        <h2 id="cont-periodi">Periodi di continuità</h2>
        @if (periodi().length === 0) {
          <p data-testid="cont-nessun-periodo">Nessun periodo di continuità registrato.</p>
        } @else {
          <ul role="list">
            @for (p of periodi(); track p.id) {
              <li data-testid="cont-periodo">
                Dal {{ ora(p.apertoIl) }}
                @if (p.chiusoIl) {
                  al {{ ora(p.chiusoIl) }}
                } @else {
                  (in corso)
                }
                : {{ p.motivoApertura }}
                @if (p.motivoChiusura) {
                  — chiusura: {{ p.motivoChiusura }}
                }
                <button type="button" (click)="periodoScelto.set(p.id)">
                  Mostra il riallineamento
                </button>
              </li>
            }
          </ul>
        }
      </section>

      <app-riallineamento
        data-guida="rentri-continuita.riallineamento"
        [periodoId]="periodoScelto()"
        [firEvidenziato]="fir()"
        [portaInVista]="ancora() === 'riallineamento'"
        [isAdmin]="isAdmin()"
        [puoRiprovare]="isAdmin() || isOperator()"
      />
    </div>
  `,
  styles: [
    `
      .cont__tabella {
        width: 100%;
        border-collapse: collapse;
      }
      .cont__tabella th,
      .cont__tabella td {
        text-align: left;
        padding: 0.375rem 0.5rem;
        border-bottom: 1px solid var(--surface-border-strong, #8a8780);
      }
      .cont__form {
        display: flex;
        flex-direction: column;
        gap: 0.25rem;
        max-width: 36rem;
        margin-top: 0.75rem;
      }
      .cont__errore {
        font-weight: 600;
        color: var(--stato-err-ink, #8f1d1d);
      }
      .sr-only {
        position: absolute;
        width: 1px;
        height: 1px;
        overflow: hidden;
        clip: rect(0 0 0 0);
      }
    `,
  ],
})
export class ContinuitaComponent implements OnInit {
  private readonly service = inject(ContinuitaService)
  private readonly auth = inject(AuthService)
  private readonly toast = inject(ToastService)
  private readonly route = inject(ActivatedRoute)

  readonly stato = signal<StatoEnteVista | null>(null)
  readonly continuita = signal<StatoContinuita | null>(null)
  readonly errore = signal<string | null>(null)
  readonly fir = signal<string | null>(null)
  readonly ancora = signal<string | null>(null)
  readonly storico = signal<TransizioneStorico[]>([])
  readonly invioDichiarazione = signal(false)
  readonly periodoScelto = signal<string | null>(null)
  readonly pannello = signal<'attiva' | 'chiudi' | null>(null)
  readonly motivoObbligatorio = signal(false)
  readonly erroreForm = signal<string | null>(null)
  readonly invio = signal(false)
  motivo = ''
  dichStato: 'NON_DISPONIBILE' | 'REVOCA' = 'NON_DISPONIBILE'
  dichMotivo = ''

  readonly ruolo = computed(() => this.auth.currentUser()?.role)
  readonly isAdmin = computed(() => this.ruolo() === 'ADMIN')
  readonly isOperator = computed(() => this.ruolo() === 'OPERATOR')
  readonly isSuperAdmin = computed(() => this.ruolo() === 'SUPER_ADMIN')
  readonly servizi = computed(() => this.stato()?.servizi ?? [])
  readonly periodi = computed(() => this.continuita()?.ultimiPeriodi ?? [])
  readonly periodoAperto = computed(() => this.continuita()?.periodoAperto ?? null)
  readonly inCont = computed(() => inContinuita(this.continuita()))

  ngOnInit(): void {
    this.route.queryParamMap.subscribe(p => this.fir.set(p.get('fir')))
    this.route.fragment.subscribe(f => this.ancora.set(f))
    this.leggi()
  }

  leggi(): void {
    this.service.statoEnte().subscribe({
      next: s => this.stato.set(s),
      error: err =>
        this.errore.set(messaggioErroreContinuita(err, 'Impossibile leggere lo stato dell’ente.')),
    })
    this.service.storico().subscribe({
      next: t => this.storico.set(t),
      error: () => this.storico.set([]),
    })
    this.service.continuita().subscribe({
      next: c => this.continuita.set(c),
      error: err =>
        this.errore.set(
          messaggioErroreContinuita(err, 'Impossibile leggere i periodi di continuità.')
        ),
    })
  }

  servizio(s: ServizioRentri): string {
    return ETICHETTA_SERVIZIO[s]
  }
  statoEnte(s: StatoEnte): string {
    return ETICHETTA_STATO_ENTE[s]
  }
  motivoTransizione(t: TransizioneStorico): string | null {
    return motivoLeggibile(t)
  }
  fonte(t: TransizioneStorico): string {
    return ETICHETTA_FONTE[t.fonte]
  }
  ora(iso: string | null): string {
    return dataOra(iso)
  }
  messaggio(s: StatoServizio): ReturnType<typeof messaggioServizio> {
    return messaggioServizio(s)
  }

  apri(quale: 'attiva' | 'chiudi'): void {
    this.pannello.set(quale)
    this.motivo = quale === 'attiva' ? motivoPredefinito(this.stato()) : ''
    this.motivoObbligatorio.set(false)
    this.erroreForm.set(null)
  }

  conferma(): void {
    const quale = this.pannello()
    if (!quale || this.invio()) return
    if (this.motivoObbligatorio() && !this.motivo.trim()) return
    this.invio.set(true)
    this.erroreForm.set(null)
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
        this.erroreForm.set(messaggioErroreContinuita(err, 'Operazione non riuscita.'))
      },
    })
  }

  dichiara(): void {
    const motivo = this.dichMotivo.trim()
    if (motivo.length < 10 || this.invioDichiarazione()) return
    this.invioDichiarazione.set(true)
    this.service.dichiara({ stato: this.dichStato, motivo }).subscribe({
      next: () => {
        this.invioDichiarazione.set(false)
        this.toast.success('Dichiarazione registrata.')
        this.dichMotivo = ''
        this.leggi()
      },
      error: err => {
        this.invioDichiarazione.set(false)
        this.toast.error(messaggioErroreContinuita(err, 'Dichiarazione non riuscita.'))
      },
    })
  }
}
