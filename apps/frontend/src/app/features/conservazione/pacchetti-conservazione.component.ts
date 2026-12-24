import { CommonModule } from '@angular/common'
import { Component, DestroyRef, OnInit, inject, signal } from '@angular/core'
import { takeUntilDestroyed } from '@angular/core/rxjs-interop'
import { FormsModule } from '@angular/forms'
import { RouterLink } from '@angular/router'
import { ButtonModule } from 'primeng/button'
import { TagModule } from 'primeng/tag'
import { Subscription, forkJoin, take } from 'rxjs'
import { AuthService } from '../../core/services/auth.service'
import { ToastService } from '../../core/services/toast.service'
import { pollingTransitorio } from '../fatturazione/elaborazioni/polling-transitorio'
import {
  AMBIENTI_ETICHETTE,
  AmbienteConservazione,
  FiltriPacchetti,
  ListaPacchetti,
  PacchettoRiga,
  RiepilogoConservazione,
  STATI_PACCHETTO,
  STATI_PACCHETTO_IN_CORSO,
  STATI_PACCHETTO_VOCI,
  StatoPacchetto,
  TIPI_DOCUMENTO,
  TIPI_DOCUMENTO_ETICHETTE,
  TipoDocumentoConservazione,
  puoAmministrareConservazione,
  testoErroreConservazione,
} from './conservazione.model'
import { PacchettiConservazioneService } from './pacchetti-conservazione.service'

/** Attesa fra due letture mentre ci sono pacchetti in corso. */
export const INTERVALLO_POLLING_PACCHETTI_MS = 5000
/** Letture automatiche al massimo (dieci minuti): poi serve «Aggiorna». */
export const MAX_LETTURE_PACCHETTI = 120

type SeveritaTag = 'success' | 'info' | 'warning' | 'danger'
const SEVERITA_TAG = {
  successo: 'success',
  info: 'info',
  avviso: 'warning',
  errore: 'danger',
} as const satisfies Record<string, SeveritaTag>

interface Lettura {
  lista: ListaPacchetti
  riepilogo: RiepilogoConservazione
}

/**
 * Pagina «Pacchetti di conservazione» (C10): riepilogo in testa, tabella con filtri e badge di stato,
 * «Prepara ora» (ADMIN). Si rilegge da sola finche' ci sono pacchetti in corso (DA_VERSARE, IN_VERSAMENTO,
 * INCERTO, VERSATO), con un tetto di letture; si ferma alla distruzione del componente.
 */
@Component({
  selector: 'app-pacchetti-conservazione',
  standalone: true,
  imports: [CommonModule, FormsModule, RouterLink, ButtonModule, TagModule],
  template: `
    <div class="page pagina-lavoro">
      <header class="page-header">
        <div class="page-header__titles">
          <h1 class="page-title">Pacchetti di conservazione</h1>
          <p class="page-subtitle">
            Pacchetti preparati da WasteFlow e versati al conservatore dell’azienda.
          </p>
        </div>
        <div class="page-header__actions">
          <p-button
            label="Aggiorna"
            icon="pi pi-refresh"
            [outlined]="true"
            [disabled]="caricamento()"
            (onClick)="carica()"
            data-testid="pk-aggiorna"
          />
          <p-button
            *ngIf="puoAmministrare()"
            label="Prepara ora"
            icon="pi pi-box"
            styleClass="wf-primario"
            [disabled]="inCorso()"
            [loading]="inCorso()"
            (onClick)="preparaOra()"
            data-testid="pk-prepara"
            data-guida="cons-pacc.prepara"
          />
        </div>
      </header>

      <p *ngIf="errore() as e" role="alert" class="field-error" data-testid="pk-errore">{{ e }}</p>

      <p
        *ngIf="pollingSospeso()"
        role="status"
        class="nota-pagina"
        data-testid="pk-polling-sospeso"
      >
        Aggiornamento automatico sospeso dopo {{ maxLetture }} letture: lo stato dei pacchetti
        potrebbe non essere aggiornato.
        <p-button
          label="Aggiorna"
          icon="pi pi-refresh"
          [text]="true"
          (onClick)="carica()"
          data-testid="pk-polling-riprendi"
        />
      </p>

      <section
        *ngIf="riepilogo() as r"
        class="surface-card"
        aria-label="Riepilogo"
        data-testid="pk-riepilogo"
        data-guida="cons-pacc.riepilogo"
      >
        <p class="nota-pagina" data-testid="pk-riepilogo-ambiente">
          Ambiente: <strong>{{ r.ambiente ? ambienti[r.ambiente] : 'non configurato' }}</strong>
        </p>
        <ul class="elenco-passi">
          <li>
            <strong>{{ r.totale }}</strong> pacchetti in totale
          </li>
          <li *ngFor="let s of statiConConteggio(r)">
            <p-tag [value]="voce(s).etichetta" [severity]="severita(s)" />
            {{ r.perStato[s] }}
          </li>
        </ul>
        <p *ngIf="r.prossimaScadenzaRegistro as s" class="nota-pagina" data-testid="pk-scadenza">
          Prossima scadenza del registro: {{ s.scadenza | date: 'dd/MM/yyyy' }} ({{
            s.chiaveNaturale
          }})
        </p>
      </section>

      <section class="surface-card" aria-label="Filtri" data-guida="cons-pacc.filtri">
        <div class="riga-azioni">
          <div class="campo">
            <label for="pk-filtro-tipo">Tipo</label>
            <select id="pk-filtro-tipo" [(ngModel)]="filtri.tipo" data-testid="pk-filtro-tipo">
              <option value="">Tutti</option>
              <option *ngFor="let t of tipi" [value]="t">{{ etichettaTipo(t) }}</option>
            </select>
          </div>
          <div class="campo">
            <label for="pk-filtro-stato">Stato</label>
            <select id="pk-filtro-stato" [(ngModel)]="filtri.stato" data-testid="pk-filtro-stato">
              <option value="">Tutti</option>
              <option *ngFor="let s of stati" [value]="s">{{ voce(s).etichetta }}</option>
            </select>
          </div>
          <div class="campo">
            <label for="pk-filtro-ambiente">Ambiente</label>
            <select
              id="pk-filtro-ambiente"
              [(ngModel)]="filtri.ambiente"
              data-testid="pk-filtro-ambiente"
            >
              <option value="">Tutti</option>
              <option value="TEST">{{ ambienti.TEST }}</option>
              <option value="PRODUZIONE">{{ ambienti.PRODUZIONE }}</option>
            </select>
          </div>
          <div class="campo">
            <label for="pk-filtro-da">Periodo dal</label>
            <input
              id="pk-filtro-da"
              type="date"
              [(ngModel)]="filtri.da"
              data-testid="pk-filtro-da"
            />
          </div>
          <div class="campo">
            <label for="pk-filtro-a">al</label>
            <input id="pk-filtro-a" type="date" [(ngModel)]="filtri.a" data-testid="pk-filtro-a" />
          </div>
          <p-button
            label="Applica"
            icon="pi pi-filter"
            [outlined]="true"
            (onClick)="applica()"
            data-testid="pk-applica"
          />
        </div>
      </section>

      <section class="surface-card" aria-label="Elenco dei pacchetti" data-guida="cons-pacc.elenco">
        <p *ngIf="lista() && lista()!.elementi.length === 0" role="status" data-testid="pk-vuoto">
          Nessun pacchetto.
        </p>
        <table *ngIf="lista() && lista()!.elementi.length > 0" class="tabella-semplice">
          <caption class="sr-only">
            Pacchetti di conservazione
          </caption>
          <thead>
            <tr>
              <th scope="col">Tipo</th>
              <th scope="col">Chiave</th>
              <th scope="col">Versione</th>
              <th scope="col">Periodo</th>
              <th scope="col">Ambiente</th>
              <th scope="col">Stato</th>
              <th scope="col">Tentativi</th>
              <th scope="col"><span class="sr-only">Dettaglio</span></th>
            </tr>
          </thead>
          <tbody>
            <tr *ngFor="let p of lista()!.elementi" data-testid="pk-riga">
              <td>{{ etichettaTipo(p.tipo) }}</td>
              <td>{{ p.chiaveNaturale }}</td>
              <td>v{{ p.versione }}</td>
              <td>
                {{ p.periodoDa | date: 'dd/MM/yyyy' }} – {{ p.periodoA | date: 'dd/MM/yyyy' }}
              </td>
              <td data-testid="pk-ambiente">{{ ambienti[p.ambiente] }}</td>
              <td>
                <p-tag
                  [value]="voce(p.stato).etichetta"
                  [severity]="severita(p.stato)"
                  data-testid="pk-stato"
                />
                <small *ngIf="p.rapportoCorrisponde === false" class="field-error">
                  rapporto non corrispondente
                </small>
              </td>
              <td>{{ p.tentativi }}</td>
              <td>
                <a [routerLink]="['/conservazione/pacchetti', p.id]" data-testid="pk-apri">Apri</a>
              </td>
            </tr>
          </tbody>
        </table>
        <div *ngIf="lista() as l" class="riga-azioni" aria-label="Paginazione">
          <p-button
            label="Precedente"
            [text]="true"
            [disabled]="l.pagina <= 1 || caricamento()"
            (onClick)="vaiA(l.pagina - 1)"
            data-testid="pk-precedente"
          />
          <span class="nota-pagina">Pagina {{ l.pagina }} · {{ l.totale }} pacchetti</span>
          <p-button
            label="Successiva"
            [text]="true"
            [disabled]="l.pagina * l.dimensione >= l.totale || caricamento()"
            (onClick)="vaiA(l.pagina + 1)"
            data-testid="pk-successiva"
          />
        </div>
      </section>
    </div>
  `,
})
export class PacchettiConservazioneComponent implements OnInit {
  private readonly servizio = inject(PacchettiConservazioneService)
  private readonly auth = inject(AuthService)
  private readonly toast = inject(ToastService)
  private readonly destroyRef = inject(DestroyRef)

  readonly lista = signal<ListaPacchetti | null>(null)
  readonly riepilogo = signal<RiepilogoConservazione | null>(null)
  readonly errore = signal<string | null>(null)
  readonly caricamento = signal(false)
  readonly inCorso = signal(false)
  /** Il tetto di letture automatiche e' stato raggiunto con pacchetti ancora in corso. */
  readonly pollingSospeso = signal(false)
  readonly maxLetture = MAX_LETTURE_PACCHETTI

  readonly tipi = TIPI_DOCUMENTO
  readonly stati = STATI_PACCHETTO
  readonly ambienti = AMBIENTI_ETICHETTE

  /** Valori dei campi dei filtri (stringa vuota = nessun filtro). */
  filtri: {
    tipo: TipoDocumentoConservazione | ''
    stato: StatoPacchetto | ''
    ambiente: AmbienteConservazione | ''
    da: string
    a: string
  } = { tipo: '', stato: '', ambiente: '', da: '', a: '' }
  private pagina = 1
  private lettura: Subscription | null = null

  readonly puoAmministrare = () => puoAmministrareConservazione(this.auth.currentUser()?.role)
  readonly etichettaTipo = (t: TipoDocumentoConservazione) => TIPI_DOCUMENTO_ETICHETTE[t]
  readonly voce = (s: StatoPacchetto) => STATI_PACCHETTO_VOCI[s]
  readonly severita = (s: StatoPacchetto): SeveritaTag =>
    SEVERITA_TAG[STATI_PACCHETTO_VOCI[s].severita]
  readonly statiConConteggio = (r: RiepilogoConservazione): StatoPacchetto[] =>
    STATI_PACCHETTO.filter(s => r.perStato[s] > 0)

  ngOnInit(): void {
    this.carica()
  }

  applica(): void {
    this.pagina = 1
    this.carica()
  }

  vaiA(pagina: number): void {
    this.pagina = pagina
    this.carica()
  }

  /** Legge elenco e riepilogo; con pacchetti in corso continua a rileggere da solo. */
  carica(): void {
    this.lettura?.unsubscribe()
    this.caricamento.set(true)
    this.errore.set(null)
    this.pollingSospeso.set(false)
    let ultimaInCorso = false
    const filtri: FiltriPacchetti = { ...this.filtri, pagina: this.pagina }
    this.lettura = pollingTransitorio<Lettura>(
      () =>
        forkJoin({
          lista: this.servizio.lista(filtri),
          riepilogo: this.servizio.riepilogo(),
        }),
      v => v.lista.elementi.some((p: PacchettoRiga) => STATI_PACCHETTO_IN_CORSO.includes(p.stato)),
      { intervalloMs: INTERVALLO_POLLING_PACCHETTI_MS }
    )
      .pipe(take(MAX_LETTURE_PACCHETTI), takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: v => {
          this.lista.set(v.lista)
          this.riepilogo.set(v.riepilogo)
          this.caricamento.set(false)
          ultimaInCorso = v.lista.elementi.some((p: PacchettoRiga) =>
            STATI_PACCHETTO_IN_CORSO.includes(p.stato)
          )
        },
        // Il take() chiude il flusso anche con pacchetti ancora in corso: non va in silenzio.
        complete: () => this.pollingSospeso.set(ultimaInCorso),
        error: err => {
          this.caricamento.set(false)
          this.errore.set(testoErroreConservazione(err, 'Impossibile caricare i pacchetti.'))
        },
      })
  }

  preparaOra(): void {
    if (this.inCorso()) return
    this.inCorso.set(true)
    this.errore.set(null)
    this.servizio
      .preparaOra()
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: e => {
          this.inCorso.set(false)
          this.toast.success(
            e.creati > 0 ? `Creati ${e.creati} pacchetti.` : 'Nessun nuovo pacchetto da creare.',
            'Conservazione'
          )
          this.carica()
        },
        error: err => {
          this.inCorso.set(false)
          this.errore.set(testoErroreConservazione(err, 'Impossibile preparare i pacchetti.'))
        },
      })
  }
}
