import { Component, Injector, OnInit, computed, inject, signal } from '@angular/core'
import { CommonModule } from '@angular/common'
import { FormsModule } from '@angular/forms'
import { RouterLink } from '@angular/router'
import { ButtonModule } from 'primeng/button'
import { TagModule } from 'primeng/tag'
import { DialogModule } from 'primeng/dialog'
import { MessageModule } from 'primeng/message'
import { InputTextModule } from 'primeng/inputtext'
import { DropdownModule } from 'primeng/dropdown'
import { quandoConsentito } from '../../core/quando-consentito'
import { AuthService } from '../../core/services/auth.service'
import { ToastService } from '../../core/services/toast.service'
import {
  ConfermaSedeTrasmissione,
  ElencoTrasmissioni,
  FirDaTrasmettere,
  FirDaTrasmettereElenco,
  RentriTrasmissioniService,
  StatoTrasmissione,
  TrasmissionePericolosi,
} from './rentri-trasmissioni.service'

/** Ruoli con visibilità sulla pagina (stessa politica del ciclo di vita RENTRI: nessun VIEWER nelle scritture). */
const RUOLI_LETTURA = ['SUPER_ADMIN', 'ADMIN', 'OPERATOR', 'VIEWER']
/** Ruoli che possono trasmettere o annullare. */
const RUOLI_SCRITTURA = ['SUPER_ADMIN', 'ADMIN', 'OPERATOR']

/** Formato del numero di iscrizione dell'unità locale (contratto dell'ente). */
const NUM_ISCR_SITO = /^OP[0-9]{4}[A-Z0-9]{3}[0-9]{6}-[A-Z]{2}[0-9]{4}$/

const ETICHETTA_STATO: Record<StatoTrasmissione, string> = {
  ESTRATTA: 'Dati estratti',
  TRASMESSA: 'Trasmessa',
  ANNULLATA: 'Annullata',
  ERRORE: 'Non riuscita',
}
const GRAVITA_STATO: Record<StatoTrasmissione, 'success' | 'secondary' | 'danger' | 'info'> = {
  ESTRATTA: 'info',
  TRASMESSA: 'success',
  ANNULLATA: 'secondary',
  ERRORE: 'danger',
}

/**
 * Pagina «Trasmissioni pericolosi» (FIR in viaggio, P12): i FIR con rifiuti pericolosi accettati dei quali non sono
 * ancora stati trasmessi i dati all'ente, e il registro delle trasmissioni fatte. La trasmissione è SEMPRE un gesto
 * dell'utente: nessun invio parte da solo. Il termine mostrato è «indicativo»: non è un termine di legge confermato.
 */
@Component({
  selector: 'app-rentri-trasmissioni',
  standalone: true,
  imports: [
    CommonModule,
    FormsModule,
    RouterLink,
    ButtonModule,
    TagModule,
    DialogModule,
    MessageModule,
    InputTextModule,
    DropdownModule,
  ],
  template: `
    <div class="page">
      <header class="page-header">
        <div class="page-header__titles">
          <h1 class="page-title">Trasmissioni pericolosi</h1>
          <p class="page-subtitle">
            Trasmissione all'ente dei dati dei FIR con rifiuti pericolosi accettati
          </p>
        </div>
      </header>

      <section
        *ngIf="!isAutorizzato()"
        class="surface-card"
        data-testid="trasmissioni-non-autorizzato"
      >
        <div class="empty-state">
          <i class="pi pi-lock empty-state__icon" aria-hidden="true"></i>
          <span class="empty-state__title">Accesso riservato</span>
          <p>Il tuo ruolo non ha visibilità sulle trasmissioni RENTRI.</p>
        </div>
      </section>

      <ng-container *ngIf="isAutorizzato()">
        <p-message
          data-guida="rentri-trasmissioni.nota"
          severity="info"
          styleClass="w-full mb-4"
          data-testid="trasmissioni-nota"
          [text]="nota()"
        ></p-message>

        <section
          *ngIf="errore()"
          class="surface-card mb-4"
          role="alert"
          data-testid="trasmissioni-errore"
        >
          <div class="empty-state">
            <i class="pi pi-exclamation-triangle empty-state__icon" aria-hidden="true"></i>
            <span class="empty-state__title">Impossibile caricare le trasmissioni</span>
            <p>I dati non sono arrivati. Riprova fra qualche istante.</p>
            <p-button
              label="Riprova"
              icon="pi pi-refresh"
              (onClick)="carica()"
              data-testid="trasmissioni-riprova"
            ></p-button>
          </div>
        </section>

        <!-- Da trasmettere -->
        <section
          data-guida="rentri-trasmissioni.da-fare"
          *ngIf="!errore() && !caricamento()"
          class="surface-card mb-4"
          data-testid="trasmissioni-da-trasmettere"
        >
          <h2 class="trasmissioni-titolo mb-3">FIR da trasmettere</h2>
          <p
            *ngIf="daTrasmettere().length === 0"
            class="text-secondary"
            data-testid="trasmissioni-da-vuoto"
          >
            Nessun FIR con rifiuti pericolosi in attesa di trasmissione.
          </p>
          <div
            *ngFor="let f of daTrasmettere()"
            class="trasmissioni-riga"
            [attr.data-testid]="'trasmissioni-da-' + f.numeroFir"
          >
            <div class="trasmissioni-riga__main">
              <a [routerLink]="['/fir', f.firId]" class="trasmissioni-riga__numero">{{
                f.numeroFir
              }}</a>
              <span class="text-secondary">
                accettato il {{ f.accettatoIl | date: 'dd/MM/yyyy' }} ·
                {{ f.giorniDaAccettazione === 1 ? '1 giorno' : f.giorniDaAccettazione + ' giorni' }}
              </span>
            </div>
            <p-tag
              *ngIf="f.oltreTermine"
              severity="warning"
              value="Oltre il termine indicativo"
              data-testid="trasmissioni-oltre-termine"
            ></p-tag>
            <p-button
              *ngIf="puoScrivere()"
              label="Trasmetti i dati"
              icon="pi pi-send"
              size="small"
              (onClick)="apriTrasmissione(f.firId, f.numeroFir, false)"
              [attr.data-testid]="'trasmissioni-trasmetti-' + f.numeroFir"
            ></p-button>
          </div>
        </section>

        <!-- Registro -->
        <section
          data-guida="rentri-trasmissioni.registro"
          *ngIf="!errore() && !caricamento()"
          class="surface-card"
          data-testid="trasmissioni-registro"
        >
          <h2 class="trasmissioni-titolo mb-3">Trasmissioni effettuate</h2>
          <div class="trasmissioni-filtri mb-3">
            <input
              pInputText
              type="text"
              placeholder="Numero FIR"
              aria-label="Filtra per numero FIR"
              [(ngModel)]="filtroNumeroFir"
              (keyup.enter)="applicaFiltri()"
              data-testid="trasmissioni-filtro-numero"
            />
            <p-dropdown
              [options]="opzioniStato"
              optionLabel="label"
              optionValue="value"
              [(ngModel)]="filtroStato"
              ariaLabel="Filtra per stato"
              (onChange)="applicaFiltri()"
              data-testid="trasmissioni-filtro-stato"
            ></p-dropdown>
            <p-button
              label="Cerca"
              icon="pi pi-search"
              [text]="true"
              (onClick)="applicaFiltri()"
              data-testid="trasmissioni-cerca"
            ></p-button>
          </div>

          <p
            *ngIf="elenco().righe.length === 0"
            class="text-secondary"
            data-testid="trasmissioni-vuoto"
          >
            Nessuna trasmissione registrata con questi filtri.
          </p>
          <div
            *ngFor="let t of elenco().righe"
            class="trasmissioni-riga"
            [attr.data-testid]="'trasmissioni-riga-' + t.id"
          >
            <div class="trasmissioni-riga__main">
              <a [routerLink]="['/fir', t.firId]" class="trasmissioni-riga__numero">{{
                t.numeroFir
              }}</a>
              <span class="text-secondary">
                {{ t.numIscrSito }}
                <ng-container *ngIf="t.numIscrSitoProduttore">
                  · per conto del produttore {{ t.numIscrSitoProduttore }}
                </ng-container>
              </span>
              <span class="text-secondary">
                <ng-container *ngIf="t.trasmessaIl"
                  >trasmessa il {{ t.trasmessaIl | date: 'dd/MM/yyyy HH:mm' }}</ng-container
                >
                <ng-container *ngIf="!t.trasmessaIl && t.interrotta"
                  >interrotta il {{ t.creataIl | date: 'dd/MM/yyyy HH:mm' }}:
                  ritrasmetti</ng-container
                >
                <ng-container *ngIf="!t.trasmessaIl && !t.interrotta"
                  >avviata il {{ t.creataIl | date: 'dd/MM/yyyy HH:mm' }}</ng-container
                >
                <ng-container *ngIf="t.identificativoEnte">
                  · identificativo {{ t.identificativoEnte }}</ng-container
                >
              </span>
              <span *ngIf="t.sostituitaDaId" class="text-secondary"
                >sostituita da una trasmissione successiva</span
              >
              <span *ngIf="t.errore" class="trasmissioni-errore-riga">{{ t.errore }}</span>
            </div>
            <p-tag
              [severity]="t.interrotta ? 'secondary' : gravita(t.stato)"
              [value]="t.interrotta ? 'Interrotta' : etichetta(t.stato)"
              [attr.data-testid]="'trasmissioni-stato-' + t.id"
            ></p-tag>
            <div
              class="trasmissioni-riga__azioni"
              *ngIf="puoScrivere() && (t.stato === 'TRASMESSA' || t.interrotta)"
            >
              <p-button
                label="Ritrasmetti"
                icon="pi pi-refresh"
                [text]="true"
                size="small"
                (onClick)="
                  apriTrasmissione(
                    t.firId,
                    t.numeroFir,
                    t.stato === 'TRASMESSA',
                    t.numIscrSitoProduttore
                  )
                "
                [attr.data-testid]="'trasmissioni-ritrasmetti-' + t.id"
              ></p-button>
              <p-button
                *ngIf="t.stato === 'TRASMESSA' && puoAnnullare()"
                label="Annulla trasmissione"
                icon="pi pi-times"
                severity="danger"
                [text]="true"
                size="small"
                (onClick)="apriAnnullamento(t)"
                [attr.data-testid]="'trasmissioni-annulla-' + t.id"
              ></p-button>
            </div>
          </div>
          <p class="text-secondary mt-3" *ngIf="elenco().totale > elenco().righe.length">
            Mostrate {{ elenco().righe.length }} di {{ elenco().totale }}: restringi i filtri.
          </p>
        </section>
      </ng-container>

      <!-- Trasmetti -->
      <p-dialog
        [(visible)]="mostraTrasmissione"
        [modal]="true"
        [style]="{ width: '32rem' }"
        header="Trasmetti i dati all'ente"
        closeAriaLabel="Chiudi la finestra Trasmetti i dati"
        data-testid="trasmissioni-dialog-trasmetti"
      >
        <p>
          FIR <strong>{{ bersaglioNumero }}</strong
          >: i dati si estraggono dall'ultimo xFIR archiviato e si inviano all'ente.
        </p>
        <p
          *ngIf="sostituisci"
          class="trasmissioni-avviso"
          data-testid="trasmissioni-avviso-sostituzione"
        >
          I dati di questo FIR risultano già trasmessi: la nuova trasmissione annulla e sostituisce
          la precedente.
        </p>
        <p
          *ngIf="avvisoSede"
          class="trasmissioni-avviso"
          role="alert"
          data-testid="trasmissioni-avviso-sede"
        >
          {{ avvisoSede }}
        </p>
        <div class="field mb-3">
          <label for="trasm-produttore" class="block mb-2"
            >Per conto del produttore (solo il primo trasportatore)</label
          >
          <input
            pInputText
            id="trasm-produttore"
            type="text"
            class="w-full"
            placeholder="Numero di iscrizione dell'unità locale del produttore"
            [(ngModel)]="numIscrSitoProduttore"
            data-testid="trasmissioni-input-produttore"
          />
          <small class="text-secondary"
            >Lascia vuoto se trasmetti per la tua azienda. Serve il numero FIR vidimato al
            trasportatore.</small
          >
          <small
            *ngIf="produttoreNonValido()"
            class="trasmissioni-errore-riga block"
            data-testid="trasmissioni-produttore-errore"
            >Il numero non è nel formato dell'ente (esempio OP1234ABC000001-AB0001).</small
          >
        </div>
        <ng-template pTemplate="footer">
          <p-button label="Annulla" [text]="true" (onClick)="mostraTrasmissione = false"></p-button>
          <p-button
            [label]="avvisoSede ? 'Trasmetti lo stesso' : 'Trasmetti'"
            icon="pi pi-send"
            [loading]="inCorso()"
            [disabled]="produttoreNonValido()"
            (onClick)="confermaTrasmissione()"
            data-testid="trasmissioni-conferma-trasmetti"
          ></p-button>
        </ng-template>
      </p-dialog>

      <!-- Annulla -->
      <p-dialog
        [(visible)]="mostraAnnullamento"
        [modal]="true"
        [style]="{ width: '30rem' }"
        header="Annulla la trasmissione"
        closeAriaLabel="Chiudi la finestra Annulla la trasmissione"
        data-testid="trasmissioni-dialog-annulla"
      >
        <p>
          Annulli la trasmissione dei dati del FIR <strong>{{ annullando?.numeroFir }}</strong
          >?
        </p>
        <p class="trasmissioni-avviso">
          L'annullamento presso l'ente non si può disfare: per avere di nuovo i dati trasmessi
          dovrai trasmetterli un'altra volta.
        </p>
        <ng-template pTemplate="footer">
          <p-button
            label="Non annullare"
            [text]="true"
            (onClick)="mostraAnnullamento = false"
          ></p-button>
          <p-button
            label="Annulla la trasmissione"
            icon="pi pi-times"
            severity="danger"
            [loading]="inCorso()"
            (onClick)="confermaAnnullamento()"
            data-testid="trasmissioni-conferma-annulla"
          ></p-button>
        </ng-template>
      </p-dialog>
    </div>
  `,
  styles: [
    `
      .trasmissioni-titolo {
        font-family: var(--font-display);
        font-size: var(--font-size-lg);
        margin: 0;
      }
      .trasmissioni-riga {
        display: flex;
        align-items: center;
        flex-wrap: wrap;
        gap: var(--spacing-sm);
        padding: var(--spacing-base) 0;
        border-bottom: 1px solid var(--surface-border-strong);
      }
      .trasmissioni-riga:last-of-type {
        border-bottom: none;
      }
      .trasmissioni-riga__main {
        display: flex;
        flex-direction: column;
        gap: 2px;
        min-width: 220px;
        flex: 1;
      }
      .trasmissioni-riga__numero {
        font-weight: var(--font-weight-semibold);
        font-family: var(--font-family-mono);
      }
      .trasmissioni-riga__azioni {
        display: flex;
        gap: var(--spacing-xs);
      }
      .trasmissioni-filtri {
        display: flex;
        flex-wrap: wrap;
        gap: var(--spacing-sm);
        align-items: center;
      }
      .trasmissioni-errore-riga {
        color: var(--color-danger, var(--text-secondary));
      }
      .trasmissioni-avviso {
        padding: var(--spacing-sm) var(--spacing-base);
        border-left: 3px solid var(--color-warning, var(--surface-border-strong));
        background: var(--surface-ground);
      }
      .text-secondary {
        color: var(--text-secondary);
      }
      .mb-4 {
        margin-bottom: var(--spacing-xl);
      }
      .mb-3 {
        margin-bottom: var(--spacing-base);
      }
      .mt-3 {
        margin-top: var(--spacing-base);
      }
    `,
  ],
})
export class RentriTrasmissioniComponent implements OnInit {
  private readonly service = inject(RentriTrasmissioniService)
  private readonly auth = inject(AuthService)
  private readonly injector = inject(Injector)
  private readonly toast = inject(ToastService)

  readonly elenco = signal<ElencoTrasmissioni>({ righe: [], totale: 0, pagina: 1, perPagina: 50 })
  private readonly daTrasmettereDati = signal<FirDaTrasmettereElenco>({
    giorniTermineIndicativo: 0,
    fir: [],
  })
  readonly daTrasmettere = computed<FirDaTrasmettere[]>(() => this.daTrasmettereDati().fir)
  readonly caricamento = signal(false)
  readonly errore = signal(false)
  readonly inCorso = signal(false)

  readonly isAutorizzato = computed(() => {
    const role = this.auth.currentUser()?.role
    return !!role && RUOLI_LETTURA.includes(role)
  })
  readonly puoScrivere = computed(() => {
    const role = this.auth.currentUser()?.role
    return !!role && RUOLI_SCRITTURA.includes(role)
  })
  /** L'annullamento presso l'ente non e' reversibile: solo un amministratore (lo impone anche il backend). */
  readonly puoAnnullare = computed(() => {
    const role = this.auth.currentUser()?.role
    return role === 'ADMIN' || role === 'SUPER_ADMIN'
  })

  /** Nota sul termine: «indicativo», mai «di legge» (non è confermato). */
  readonly nota = computed(() => {
    const giorni = this.daTrasmettereDati().giorniTermineIndicativo
    const termine =
      giorni > 0
        ? ` Il promemoria segnala i FIR accettati da più di ${giorni} giorni: è un termine indicativo, non un termine di legge confermato.`
        : ''
    return `La trasmissione dei dati parte solo quando la chiedi tu.${termine}`
  })

  readonly opzioniStato = [
    { label: 'Tutti gli stati', value: '' },
    { label: 'Trasmesse', value: 'TRASMESSA' },
    { label: 'Annullate', value: 'ANNULLATA' },
    { label: 'Non riuscite', value: 'ERRORE' },
    { label: 'Dati estratti', value: 'ESTRATTA' },
  ]
  filtroStato: StatoTrasmissione | '' = ''
  filtroNumeroFir = ''

  mostraTrasmissione = false
  bersaglioFirId: string | null = null
  bersaglioNumero = ''
  sostituisci = false
  /** Il perché della conferma «trasmetti dalla principale»; `null` = non è stata chiesta. */
  avvisoSede: string | null = null
  /** Ciò che l'avviso ha mostrato: la conferma lo rimanda. */
  private sedeDaConfermare: ConfermaSedeTrasmissione | null = null
  numIscrSitoProduttore = ''

  mostraAnnullamento = false
  annullando: TrasmissionePericolosi | null = null

  ngOnInit(): void {
    quandoConsentito(this.isAutorizzato, () => this.carica(), this.injector)
  }

  etichetta(stato: StatoTrasmissione): string {
    return ETICHETTA_STATO[stato] ?? stato
  }

  gravita(stato: StatoTrasmissione): 'success' | 'secondary' | 'danger' | 'info' {
    return GRAVITA_STATO[stato] ?? 'secondary'
  }

  produttoreNonValido(): boolean {
    const v = this.numIscrSitoProduttore.trim()
    return v !== '' && !NUM_ISCR_SITO.test(v)
  }

  carica(): void {
    this.caricamento.set(true)
    this.errore.set(false)
    let attese = 2
    const fine = () => {
      attese -= 1
      if (attese === 0) this.caricamento.set(false)
    }
    this.service
      .elenco({ stato: this.filtroStato, numeroFir: this.filtroNumeroFir, perPagina: 50 })
      .subscribe({
        next: e => {
          this.elenco.set(e)
          fine()
        },
        error: () => {
          this.errore.set(true)
          this.toast.error('Impossibile caricare le trasmissioni')
          fine()
        },
      })
    this.service.daTrasmettere().subscribe({
      next: d => {
        this.daTrasmettereDati.set(d)
        fine()
      },
      error: () => {
        this.errore.set(true)
        this.toast.error('Impossibile caricare i FIR da trasmettere')
        fine()
      },
    })
  }

  applicaFiltri(): void {
    this.carica()
  }

  apriTrasmissione(
    firId: string,
    numeroFir: string,
    sostituisci: boolean,
    produttore: string | null = null
  ): void {
    this.bersaglioFirId = firId
    this.bersaglioNumero = numeroFir
    this.sostituisci = sostituisci
    this.avvisoSede = null
    // Ritrasmettere una trasmissione per conto del produttore non la deve trasformare in una trasmissione propria.
    this.numIscrSitoProduttore = produttore ?? ''
    this.mostraTrasmissione = true
  }

  confermaTrasmissione(): void {
    if (!this.bersaglioFirId || this.produttoreNonValido()) return
    const produttore = this.numIscrSitoProduttore.trim()
    this.inCorso.set(true)
    this.service
      .trasmetti(this.bersaglioFirId, {
        ...(produttore ? { numIscrSitoProduttore: produttore } : {}),
        ...(this.sostituisci ? { sostituisci: true } : {}),
        ...(this.avvisoSede && this.sedeDaConfermare
          ? { sedeConfermata: this.sedeDaConfermare }
          : {}),
      })
      .subscribe({
        next: esito => {
          this.inCorso.set(false)
          this.mostraTrasmissione = false
          this.toast.success(
            esito.sostituita
              ? 'Dati trasmessi: la trasmissione precedente è stata sostituita'
              : 'Dati trasmessi'
          )
          this.carica()
        },
        error: err => {
          this.inCorso.set(false)
          const codice = err?.error?.error
          // La conferma vale solo per la domanda appena mostrata: ogni altro esito la azzera.
          this.avvisoSede = null
          this.sedeDaConfermare = null
          // «Già trasmesso»: si passa alla conferma della sostituzione, non si butta via la richiesta.
          if (codice === 'TRASMISSIONE_GIA_PRESENTE' && !this.sostituisci) {
            this.sostituisci = true
            this.toast.warn(err.error.message)
            // La trasmissione può essere stata ritrovata presso l'ente e registrata adesso.
            this.carica()
            return
          }
          // Il rischio si legge nel dialog: premere di nuovo «Trasmetti» è la conferma.
          if (codice === 'TRASMISSIONE_SEDE_DA_CONFERMARE') {
            this.avvisoSede = err.error.message
            this.sedeDaConfermare = err.error.details?.conferma ?? null
            return
          }
          this.toast.error(err?.error?.message || 'Trasmissione non riuscita')
          this.carica()
        },
      })
  }

  apriAnnullamento(t: TrasmissionePericolosi): void {
    this.annullando = t
    this.mostraAnnullamento = true
  }

  confermaAnnullamento(): void {
    if (!this.annullando) return
    this.inCorso.set(true)
    this.service.annulla(this.annullando.id).subscribe({
      next: esito => {
        this.inCorso.set(false)
        this.mostraAnnullamento = false
        this.toast.success(
          esito.giaAnnullataPressoEnte
            ? "La trasmissione risultava già annullata presso l'ente: registro allineato"
            : 'Trasmissione annullata'
        )
        this.carica()
      },
      error: err => {
        this.inCorso.set(false)
        this.toast.error(err?.error?.message || 'Annullamento non riuscito')
      },
    })
  }
}
