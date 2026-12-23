import { CommonModule } from '@angular/common'
import { Component, DestroyRef, OnInit, computed, inject, signal } from '@angular/core'
import { takeUntilDestroyed } from '@angular/core/rxjs-interop'
import { FormsModule } from '@angular/forms'
import { ActivatedRoute, Router, RouterLink } from '@angular/router'
import { ConfirmationService } from 'primeng/api'
import { ButtonModule } from 'primeng/button'
import { ConfirmDialogModule } from 'primeng/confirmdialog'
import { TagModule } from 'primeng/tag'
import { AuthService } from '../../core/services/auth.service'
import { ToastService } from '../../core/services/toast.service'
import { erroreDaBlob, salvaFile } from '../fatturazione/download-fatturazione'
import { FileScaricato } from '../fatturazione/fatturazione.service'
import { Observable } from 'rxjs'
import {
  AMBIENTI_ETICHETTE,
  EVENTI_ETICHETTE,
  MOTIVI_ANNULLAMENTO_ETICHETTE,
  NOTA_ANNULLAMENTO_MAX,
  PacchettoDettaglio,
  STATI_PACCHETTO_VOCI,
  StatoPacchetto,
  TIPI_DOCUMENTO_ETICHETTE,
  eSorgenteAlterata,
  motivoAnnullabile,
  puoRiprovare,
  puoRiscaricareXfir,
  xfirGiaRiscaricato,
  testoErroreConservazione,
} from './conservazione.model'
import { PacchettiConservazioneService } from './pacchetti-conservazione.service'

type SeveritaTag = 'success' | 'info' | 'warning' | 'danger'
const SEVERITA_TAG = {
  successo: 'success',
  info: 'info',
  avviso: 'warning',
  errore: 'danger',
} as const satisfies Record<string, SeveritaTag>

/**
 * Dettaglio di un pacchetto (C10): stato, documenti con le impronte, cronologia degli eventi, download
 * dell'indice e del rapporto, «Riprova», «Annulla» e «Riscarica xFIR da RENTRI» (solo ADMIN). Un pacchetto fermo per sorgente
 * alterata non si riprova: si mostra «bloccato: sorgente alterata» e l'ADMIN puo' annullarlo.
 */
@Component({
  selector: 'app-pacchetto-dettaglio',
  standalone: true,
  imports: [CommonModule, FormsModule, RouterLink, ButtonModule, ConfirmDialogModule, TagModule],
  providers: [ConfirmationService],
  template: `
    <div class="page pagina-lavoro">
      <header class="page-header">
        <div class="page-header__titles">
          <h1 class="page-title">Pacchetto di conservazione</h1>
          <p class="page-subtitle">
            <a routerLink="/conservazione/pacchetti" data-testid="pd-indietro"
              >← Tutti i pacchetti</a
            >
          </p>
        </div>
      </header>

      <p *ngIf="errore() as e" role="alert" class="field-error" data-testid="pd-errore">{{ e }}</p>
      <section *ngIf="!pacchetto() && !errore()" class="surface-card" data-testid="pd-caricamento">
        <p role="status">Caricamento in corso...</p>
      </section>

      <ng-container *ngIf="pacchetto() as p">
        <section
          class="surface-card"
          aria-label="Riepilogo del pacchetto"
          data-guida="cons-dett.riepilogo"
        >
          <p>
            <p-tag
              [value]="voce(p.stato).etichetta"
              [severity]="severita(p.stato)"
              data-testid="pd-stato"
            />
            {{ tipi[p.tipo] }} · <strong>{{ p.chiaveNaturale }}</strong> · v{{ p.versione }} ·
            ambiente <span data-testid="pd-ambiente">{{ ambienti[p.ambiente] }}</span>
          </p>
          <p class="nota-pagina">
            Periodo {{ p.periodoDa | date: 'dd/MM/yyyy' }} – {{ p.periodoA | date: 'dd/MM/yyyy' }} ·
            {{ p.numeroDocumenti }} documenti · conservatore {{ p.conservatore }}
            <ng-container *ngIf="p.idVersamento"> · versamento {{ p.idVersamento }}</ng-container>
          </p>
          <p *ngIf="p.motivoAnnullamento" class="nota-pagina" data-testid="pd-motivo">
            Motivo dell’annullamento: {{ motivo(p.motivoAnnullamento) }}
          </p>
          <p *ngIf="bloccato()" class="field-error" role="status" data-testid="pd-bloccato">
            Bloccato: sorgente alterata. Il documento è cambiato dopo la preparazione del pacchetto:
            non si può riprovare.
          </p>
          <p
            *ngIf="p.ultimoErroreCodice && !bloccato()"
            class="field-error"
            data-testid="pd-ultimo-errore"
          >
            Ultimo errore ({{ p.ultimoErroreCodice }}): {{ p.ultimoErroreMessaggio }}
          </p>
          <p
            *ngIf="p.rapportoPresente && p.rapportoCorrisponde === false"
            class="field-error"
            role="status"
            data-testid="pd-rapporto-non-corrisponde"
          >
            Il rapporto del conservatore non corrisponde all’indice: decide il responsabile della
            conservazione.
          </p>
          <p class="nota-pagina" data-testid="pd-impronta-indice">
            Impronta dell’indice (SHA-256): <code>{{ p.indiceSha256 }}</code>
          </p>

          <div class="riga-azioni">
            <p-button
              label="Scarica l’indice"
              icon="pi pi-download"
              [outlined]="true"
              [disabled]="inScarico()"
              (onClick)="scarica('indice')"
              data-testid="pd-scarica-indice"
            />
            <p-button
              *ngIf="p.rapportoPresente"
              label="Scarica il rapporto"
              icon="pi pi-download"
              [outlined]="true"
              [disabled]="inScarico()"
              (onClick)="scarica('rapporto')"
              data-testid="pd-scarica-rapporto"
            />
            <p-button
              *ngIf="puoRiprovareOra()"
              label="Riprova"
              icon="pi pi-refresh"
              styleClass="wf-primario"
              [disabled]="inCorso()"
              (onClick)="riprova()"
              data-testid="pd-riprova"
            />
            <p-button
              *ngIf="puoRiscaricareOra()"
              label="Riscarica xFIR da RENTRI"
              icon="pi pi-cloud-download"
              [outlined]="true"
              [disabled]="inCorso()"
              (onClick)="chiediRiscaricaXfir()"
              data-testid="pd-riscarica-xfir"
            />
          </div>

          <div *ngIf="motivoDaAnnullare() as m" class="campo">
            <label for="pd-nota">Nota di annullamento (facoltativa)</label>
            <textarea
              id="pd-nota"
              rows="2"
              [maxLength]="notaMax"
              [(ngModel)]="nota"
              aria-describedby="pd-nota-aiuto"
              data-testid="pd-nota"
            ></textarea>
            <small id="pd-nota-aiuto" class="nota-pagina" data-testid="pd-nota-aiuto">
              Non scrivere dati personali. Al massimo {{ notaMax }} caratteri: la nota resta nella
              cronologia dell’azienda.
            </small>
            <p-button
              label="Annulla il pacchetto"
              icon="pi pi-times"
              severity="danger"
              [outlined]="true"
              [disabled]="inCorso()"
              (onClick)="chiediAnnulla(m)"
              data-testid="pd-annulla"
            />
          </div>
        </section>

        <section
          class="surface-card"
          aria-label="Documenti del pacchetto"
          data-guida="cons-dett.documenti"
        >
          <h2>Documenti</h2>
          <table class="tabella-semplice">
            <caption class="sr-only">
              Documenti del pacchetto con le impronte
            </caption>
            <thead>
              <tr>
                <th scope="col">File</th>
                <th scope="col">Tipo</th>
                <th scope="col">Dimensione</th>
                <th scope="col">Impronta SHA-256</th>
              </tr>
            </thead>
            <tbody>
              <tr *ngFor="let d of p.documenti" data-testid="pd-documento">
                <td>{{ d.nomeFile }}</td>
                <td>{{ d.tipoMime }}</td>
                <td>{{ d.dimensione }} byte</td>
                <td>
                  <code data-testid="pd-impronta-documento">{{ d.sha256 }}</code>
                </td>
              </tr>
            </tbody>
          </table>
        </section>

        <section
          class="surface-card"
          aria-label="Cronologia del pacchetto"
          data-guida="cons-dett.cronologia"
        >
          <h2>Cronologia</h2>
          <ol class="elenco-passi">
            <li *ngFor="let e of p.eventi" data-testid="pd-evento">
              {{ e.creatoIl | date: 'dd/MM/yyyy HH:mm:ss' }} — {{ evento(e.tipo) }}
              <ng-container *ngIf="e.statoA"> ({{ voce(e.statoA).etichetta }})</ng-container>
              <ng-container *ngIf="e.messaggio"> · {{ e.messaggio }}</ng-container>
            </li>
          </ol>
        </section>
      </ng-container>
      <p-confirmDialog />
    </div>
  `,
})
export class PacchettoDettaglioComponent implements OnInit {
  private readonly servizio = inject(PacchettiConservazioneService)
  private readonly auth = inject(AuthService)
  private readonly toast = inject(ToastService)
  private readonly route = inject(ActivatedRoute)
  private readonly router = inject(Router)
  private readonly destroyRef = inject(DestroyRef)
  private readonly conferma = inject(ConfirmationService)

  readonly pacchetto = signal<PacchettoDettaglio | null>(null)
  readonly errore = signal<string | null>(null)
  readonly inCorso = signal(false)
  readonly inScarico = signal(false)
  nota = ''

  readonly tipi = TIPI_DOCUMENTO_ETICHETTE
  readonly ambienti = AMBIENTI_ETICHETTE
  readonly notaMax = NOTA_ANNULLAMENTO_MAX

  private readonly ruolo = () => this.auth.currentUser()?.role
  readonly bloccato = computed(() => {
    const p = this.pacchetto()
    return !!p && eSorgenteAlterata(p)
  })
  readonly puoRiprovareOra = computed(() => {
    const p = this.pacchetto()
    return !!p && puoRiprovare(p, this.ruolo())
  })
  /** Vero dopo un riscarico riuscito in questa pagina (la cronologia si ricarica, ma il pulsante non deve ricomparire). */
  private readonly riscaricato = signal(false)
  readonly puoRiscaricareOra = computed(() => {
    const p = this.pacchetto()
    return (
      !!p && !this.riscaricato() && !xfirGiaRiscaricato(p) && puoRiscaricareXfir(p, this.ruolo())
    )
  })
  readonly motivoDaAnnullare = computed(() => {
    const p = this.pacchetto()
    return p ? motivoAnnullabile(p, this.ruolo()) : null
  })

  readonly voce = (s: StatoPacchetto) => STATI_PACCHETTO_VOCI[s]
  readonly severita = (s: StatoPacchetto): SeveritaTag =>
    SEVERITA_TAG[STATI_PACCHETTO_VOCI[s].severita]
  readonly evento = (t: string) => EVENTI_ETICHETTE[t] ?? t
  readonly motivo = (m: string) => MOTIVI_ANNULLAMENTO_ETICHETTE[m] ?? m

  ngOnInit(): void {
    this.route.paramMap.pipe(takeUntilDestroyed(this.destroyRef)).subscribe(m => {
      const id = m.get('id')
      if (id) {
        this.riscaricato.set(false)
        this.carica(id)
      }
    })
  }

  private carica(id: string): void {
    this.pacchetto.set(null)
    this.errore.set(null)
    this.servizio
      .dettaglio(id)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: p => this.pacchetto.set(p),
        error: err =>
          this.errore.set(testoErroreConservazione(err, 'Impossibile caricare il pacchetto.')),
      })
  }

  scarica(quale: 'indice' | 'rapporto'): void {
    const p = this.pacchetto()
    if (!p || this.inScarico()) return
    this.inScarico.set(true)
    this.errore.set(null)
    const chiamata: Observable<FileScaricato> =
      quale === 'indice' ? this.servizio.scaricaIndice(p.id) : this.servizio.scaricaRapporto(p.id)
    chiamata.pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: f => {
        this.inScarico.set(false)
        salvaFile(f, quale === 'indice' ? `indice-${p.id}.xml` : `rapporto-${p.id}.xml`)
      },
      error: async err => {
        this.inScarico.set(false)
        this.errore.set(
          testoErroreConservazione(await erroreDaBlob(err), 'Impossibile scaricare il file.')
        )
      },
    })
  }

  riprova(): void {
    const p = this.pacchetto()
    if (!p || this.inCorso()) return
    this.inCorso.set(true)
    this.errore.set(null)
    this.servizio
      .riprova(p.id)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: nuovo => {
          this.inCorso.set(false)
          this.toast.success(`Creata la versione ${nuovo.versione}.`, 'Conservazione')
          void this.router.navigate(['/conservazione/pacchetti', nuovo.id])
        },
        error: err => {
          this.inCorso.set(false)
          this.errore.set(testoErroreConservazione(err, 'Impossibile riprovare il pacchetto.'))
        },
      })
  }

  chiediRiscaricaXfir(): void {
    this.conferma.confirm({
      header: 'Riscarica xFIR da RENTRI',
      message:
        'L’xFIR del formulario viene scaricato di nuovo dall’ente e archiviato come copia nuova: quella alterata resta in archivio. Vuoi procedere?',
      icon: 'pi pi-question-circle',
      acceptLabel: 'Riscarica',
      rejectLabel: 'Indietro',
      defaultFocus: 'reject',
      accept: () => this.riscaricaXfir(),
    })
  }

  private riscaricaXfir(): void {
    const p = this.pacchetto()
    if (!p || this.inCorso()) return
    this.inCorso.set(true)
    this.errore.set(null)
    this.servizio
      .riscaricaXfir(p.id)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: () => {
          this.inCorso.set(false)
          this.riscaricato.set(true)
          this.toast.success(
            'xFIR riscaricato: la prossima preparazione rifà il pacchetto.',
            'Conservazione'
          )
          this.carica(p.id)
        },
        error: err => {
          this.inCorso.set(false)
          this.errore.set(testoErroreConservazione(err, 'Impossibile riscaricare l’xFIR.'))
        },
      })
  }

  chiediAnnulla(motivo: 'MANUALE' | 'SORGENTE_ALTERATA'): void {
    this.conferma.confirm({
      header: 'Annulla il pacchetto',
      message: 'L’annullamento non si può disfare. Vuoi annullare questo pacchetto?',
      icon: 'pi pi-exclamation-triangle',
      acceptLabel: 'Annulla il pacchetto',
      rejectLabel: 'Indietro',
      defaultFocus: 'reject',
      accept: () => this.annulla(motivo),
    })
  }

  private annulla(motivo: 'MANUALE' | 'SORGENTE_ALTERATA'): void {
    const p = this.pacchetto()
    if (!p || this.inCorso()) return
    const nota = this.nota.trim()
    this.inCorso.set(true)
    this.errore.set(null)
    this.servizio
      .annulla(p.id, { motivo, ...(nota ? { nota } : {}) })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: () => {
          this.inCorso.set(false)
          this.nota = ''
          this.toast.success('Pacchetto annullato.', 'Conservazione')
          this.carica(p.id)
        },
        error: err => {
          this.inCorso.set(false)
          this.errore.set(testoErroreConservazione(err, 'Impossibile annullare il pacchetto.'))
        },
      })
  }
}
