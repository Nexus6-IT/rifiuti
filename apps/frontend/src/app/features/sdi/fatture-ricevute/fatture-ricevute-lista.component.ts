import { CommonModule } from '@angular/common'
import { Component, DestroyRef, Injector, ViewChild, computed, inject, signal } from '@angular/core'
import { takeUntilDestroyed } from '@angular/core/rxjs-interop'
import { FormsModule } from '@angular/forms'
import { Router, RouterLink } from '@angular/router'
import { ConfirmationService } from 'primeng/api'
import { ButtonModule } from 'primeng/button'
import { CalendarModule } from 'primeng/calendar'
import { ConfirmDialogModule } from 'primeng/confirmdialog'
import { DropdownModule } from 'primeng/dropdown'
import { InputTextModule } from 'primeng/inputtext'
import { PaginatorModule, PaginatorState } from 'primeng/paginator'
import { TableModule } from 'primeng/table'
import { TagModule } from 'primeng/tag'
import { EMPTY, Subject } from 'rxjs'
import { catchError, debounceTime, switchMap } from 'rxjs/operators'
import { ConConfermaUscita } from '../../../core/guards/conferma-uscita.guard'
import { quandoConsentito } from '../../../core/quando-consentito'
import { AuthService } from '../../../core/services/auth.service'
import { isoLocale } from '../../fatturazione/impostazioni/numerazione-scheda.component'
import { messaggioDaCodice } from '../../fatturazione/messaggio-da-codice'
import { permessiFatturazione } from '../../fatturazione/permessi-fatturazione'
import { formattaGiorno } from '../../giacenze/giorno'
import { ArrivoRisoltoDialogComponent } from './arrivo-risolto-dialog.component'
import { CaricamentoFattureDialogComponent } from './caricamento-fatture-dialog.component'
import {
  ArrivoScartato,
  FatturaRicevutaRiga,
  FiltroProva,
  formattaImportoRicevuto,
  OrigineRicevuta,
  TESTO_CONSERVAZIONE,
  TIPI_DOCUMENTO_RICEVUTI,
  testoMotivoScarto,
  tipoDocumentoRicevuto,
  VistaScartate,
} from './fatture-ricevute.model'
import { FattureRicevuteService } from './fatture-ricevute.service'

export const RIGHE_PER_PAGINA = 25
export const MSG_NESSUNA_FATTURA = 'Nessuna fattura ricevuta.'
/** Solo per chi può caricare. */
export const MSG_COME_CARICARE =
  'Scarica i file dal cassetto fiscale e caricali con Carica fatture.'
export const MSG_NESSUNA_COI_FILTRI = 'Nessuna fattura con questi filtri.'
export const MSG_NON_CARICATE = 'Impossibile caricare le fatture ricevute.'
export const MSG_SCARTATE_NON_CARICATE = 'Impossibile caricare gli arrivi scartati.'
export const MSG_NON_RISOLTO = 'Impossibile segnare l’arrivo come risolto. Riprova.'
export const MSG_PERIODO = 'La data iniziale è dopo quella finale.'

interface Filtri {
  tipo: string | null
  dal: Date | null
  al: Date | null
  origine: OrigineRicevuta | null
  prova: FiltroProva | null
}

/** Elenco delle fatture ricevute (4.5p): filtri, paginazione server, caricamento, scartate. */
@Component({
  selector: 'app-fatture-ricevute-lista',
  standalone: true,
  providers: [ConfirmationService],
  imports: [
    CommonModule,
    FormsModule,
    RouterLink,
    ButtonModule,
    CalendarModule,
    ConfirmDialogModule,
    DropdownModule,
    InputTextModule,
    PaginatorModule,
    TableModule,
    TagModule,
    ArrivoRisoltoDialogComponent,
    CaricamentoFattureDialogComponent,
  ],
  template: `
    <div class="page pagina-lavoro">
      <header class="page-header">
        <div class="page-header__titles">
          <h1 class="page-title">Fatture ricevute</h1>
          <p class="page-subtitle">Le fatture dei fornitori, dal provider o caricate a mano.</p>
        </div>
        <div class="page-actions">
          <p-button
            *ngIf="permessi().prepara"
            label="Carica fatture"
            icon="pi pi-upload"
            (onClick)="dialogAperto.set(true)"
            data-testid="fr-carica"
            data-guida="fatt-ric.carica"
          />
        </div>
      </header>

      <p class="text-secondary" data-testid="fr-conservazione">{{ testoConservazione }}</p>

      <section
        *ngIf="mostraScartate()"
        class="avviso-nota fr-scartate"
        aria-labelledby="fr-scartate-titolo"
        data-testid="fr-scartate"
      >
        <div class="fr-scartate-testata">
          <h2 id="fr-scartate-titolo">
            {{ vistaRisolti() ? 'Arrivi risolti' : 'Arrivi scartati' }} ({{ totaleScartate() }})
          </h2>
          <p-button
            label="Chiudi"
            [text]="true"
            size="small"
            (onClick)="chiudiScartate()"
            data-testid="fr-scartate-chiudi"
          />
        </div>
        <ul>
          <li *ngFor="let s of scartate()">
            {{ s.ricevutoIl | date: 'dd/MM/yyyy HH:mm' }} · {{ s.provider }} ·
            {{ s.nomeFile ?? 'file senza nome' }}: {{ motivo(s.motivo) }}
            <p-tag
              *ngIf="s.prova"
              value="Prova"
              severity="warning"
              icon="pi pi-exclamation-triangle"
              title="Arrivato dall’ambiente di prova del provider"
              data-testid="fr-prova"
            />
            <span *ngIf="s.risolto as r">
              · Risolto il {{ r.il | date: 'dd/MM/yyyy HH:mm' }} da
              {{ r.da ?? 'un utente esterno all’azienda' }}: {{ r.motivo }}
            </span>
            <p-button
              *ngIf="!s.risolto"
              label="Segna come risolto"
              [text]="true"
              size="small"
              (onClick)="apriRisolto(s)"
              data-testid="fr-risolvi"
            />
          </li>
        </ul>
        <p-paginator
          *ngIf="totaleScartate() > righePerPagina"
          [first]="(paginaScartate() - 1) * righePerPagina"
          [rows]="righePerPagina"
          [totalRecords]="totaleScartate()"
          (onPageChange)="cambiaPaginaScartate($event)"
        />
      </section>
      <p-button
        *ngIf="!vistaRisolti() && totaleRisolti() > 0"
        [label]="'Arrivi risolti (' + totaleRisolti() + ')'"
        icon="pi pi-check-circle"
        [text]="true"
        size="small"
        (onClick)="vediRisolti()"
        data-testid="fr-vedi-risolti"
      />
      <p
        *ngIf="erroreScartate() as e"
        role="alert"
        class="field-error"
        data-testid="fr-errore-scartate"
      >
        {{ e }}
      </p>

      <div class="fr-filtri" data-guida="fatt-ric.filtri">
        <div class="fr-campo">
          <label for="fr-q">Cerca</label>
          <input
            pInputText
            id="fr-q"
            type="search"
            placeholder="Fornitore, numero o partita IVA"
            [ngModel]="q"
            (ngModelChange)="cerca($event)"
            data-testid="fr-filtro-q"
          />
        </div>
        <div class="fr-campo">
          <label for="fr-tipo">Tipo documento</label>
          <p-dropdown
            inputId="fr-tipo"
            [options]="opzioniTipo"
            optionLabel="label"
            optionValue="value"
            [ngModel]="filtri.tipo"
            (ngModelChange)="cambia('tipo', $event)"
            [showClear]="true"
            placeholder="Tutti"
            styleClass="w-full"
            data-testid="fr-filtro-tipo"
          />
        </div>
        <div class="fr-campo">
          <label for="fr-dal">Dal</label>
          <p-calendar
            inputId="fr-dal"
            [ngModel]="filtri.dal"
            (ngModelChange)="cambia('dal', $event)"
            [showIcon]="true"
            [showClear]="true"
            dateFormat="dd/mm/yy"
            styleClass="w-full"
            data-testid="fr-filtro-dal"
          />
        </div>
        <div class="fr-campo">
          <label for="fr-al">Al</label>
          <p-calendar
            inputId="fr-al"
            [ngModel]="filtri.al"
            (ngModelChange)="cambia('al', $event)"
            [showIcon]="true"
            [showClear]="true"
            dateFormat="dd/mm/yy"
            styleClass="w-full"
            data-testid="fr-filtro-al"
          />
        </div>
        <div class="fr-campo">
          <label for="fr-origine">Arrivo</label>
          <p-dropdown
            inputId="fr-origine"
            [options]="opzioniOrigine"
            optionLabel="label"
            optionValue="value"
            [ngModel]="filtri.origine"
            (ngModelChange)="cambia('origine', $event)"
            [showClear]="true"
            placeholder="Tutti"
            styleClass="w-full"
            data-testid="fr-filtro-origine"
          />
        </div>
        <div class="fr-campo">
          <label for="fr-prova">Fatture di prova</label>
          <p-dropdown
            inputId="fr-prova"
            [options]="opzioniProva"
            optionLabel="label"
            optionValue="value"
            [ngModel]="filtri.prova"
            (ngModelChange)="cambia('prova', $event)"
            [showClear]="true"
            placeholder="Mostra"
            styleClass="w-full"
            data-testid="fr-filtro-prova"
          />
        </div>
      </div>
      <p *ngIf="periodoRovesciato()" role="alert" class="field-error" data-testid="fr-periodo">
        {{ msgPeriodo }}
      </p>
      <p *ngIf="errore() as e" role="alert" class="field-error" data-testid="fr-errore">
        {{ e }}
        <p-button
          label="Riprova"
          icon="pi pi-refresh"
          [text]="true"
          size="small"
          (onClick)="carica()"
          data-testid="fr-riprova"
        />
      </p>

      <p *ngIf="totaleProva() > 0" class="text-secondary" data-testid="fr-conteggio">
        Fatture: {{ totale() - totaleProva() }}. Di prova, escluse dal conteggio:
        {{ totaleProva() }}.
      </p>
      <div class="table-card" data-testid="fr-lista" data-guida="fatt-ric.elenco">
        <p-table
          [value]="righe()"
          [loading]="caricamento()"
          dataKey="id"
          styleClass="p-datatable-sm tabella-schede"
          aria-label="Fatture ricevute"
        >
          <ng-template pTemplate="header">
            <tr>
              <th scope="col">Data</th>
              <th scope="col">Fornitore</th>
              <th scope="col">Tipo</th>
              <th scope="col">Numero</th>
              <th scope="col" class="num-col">Totale</th>
              <th scope="col">Arrivo</th>
              <th scope="col">Firma</th>
            </tr>
          </ng-template>
          <ng-template pTemplate="body" let-r>
            <tr class="fr-riga" (click)="apri(r)" [attr.data-testid]="'fr-riga-' + r.numero">
              <td class="cell-nowrap" data-etichetta="Data">{{ giorno(r.data) }}</td>
              <td data-etichetta="Fornitore">{{ r.cedente }}</td>
              <td data-etichetta="Tipo">{{ tipo(r.tipoDocumento) }}</td>
              <td data-etichetta="Numero">
                <a
                  [routerLink]="['/sdi/fatture-ricevute', r.id]"
                  (click)="$event.stopPropagation()"
                >
                  {{ r.numero }}
                </a>
                <p-tag
                  *ngIf="r.prova"
                  value="Prova"
                  severity="warning"
                  icon="pi pi-exclamation-triangle"
                  title="Arrivata dall’ambiente di prova del provider: non è una fattura vera"
                  data-testid="fr-prova"
                />
              </td>
              <td class="num-col cell-nowrap" data-etichetta="Totale">
                {{ importo(r.totale, r.divisa) }}
              </td>
              <td class="cell-nowrap" data-etichetta="Arrivo">
                <i
                  *ngIf="r.daProvider"
                  class="pi pi-cloud-download fr-icona"
                  role="img"
                  aria-label="Arrivata dal provider"
                  title="Arrivata dal provider"
                  data-testid="fr-canale-provider"
                ></i>
                <i
                  *ngIf="r.daCaricamento"
                  class="pi pi-upload fr-icona"
                  role="img"
                  aria-label="Caricata a mano"
                  title="Caricata a mano"
                  data-testid="fr-canale-caricamento"
                ></i>
              </td>
              <td data-etichetta="Firma">
                <i
                  *ngIf="r.firmato"
                  class="pi pi-shield fr-icona"
                  role="img"
                  aria-label="File firmato, firma non verificata"
                  title="File firmato, firma non verificata"
                  data-testid="fr-firmato"
                ></i>
              </td>
            </tr>
          </ng-template>
          <ng-template pTemplate="emptymessage">
            <tr>
              <td colspan="7">
                <div class="empty-state" *ngIf="!errore() && !periodoRovesciato()">
                  <span class="empty-state__title">{{ testoVuoto() }}</span>
                </div>
              </td>
            </tr>
          </ng-template>
        </p-table>
        <p-paginator
          [first]="(pagina() - 1) * righePerPagina"
          [rows]="righePerPagina"
          [totalRecords]="totale()"
          (onPageChange)="cambiaPagina($event)"
          data-testid="fr-paginatore"
        />
      </div>

      <app-caricamento-fatture-dialog
        *ngIf="permessi().prepara"
        [visible]="dialogAperto()"
        (chiuso)="dialogAperto.set(false)"
        (caricate)="dopoCaricamento()"
      />
      <app-arrivo-risolto-dialog
        [visible]="daRisolvere() !== null"
        [nomeFile]="daRisolvere()?.nomeFile ?? null"
        [inCorso]="risoltoInCorso()"
        [errore]="erroreRisolto()"
        (confermato)="risolvi($event)"
        (chiuso)="daRisolvere.set(null)"
      />
      <p-confirmDialog />
    </div>
  `,
  styles: [
    `
      .fr-filtri {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(12rem, 1fr));
        gap: var(--spacing-md);
        margin-bottom: var(--spacing-md);
      }
      .fr-campo {
        display: flex;
        flex-direction: column;
        gap: var(--spacing-xs);
        min-width: 0;
      }
      .fr-riga {
        cursor: pointer;
      }
      .fr-icona {
        margin-right: var(--spacing-sm);
      }
      .fr-scartate {
        margin-bottom: var(--spacing-md);
        overflow-wrap: anywhere;
      }
      .fr-scartate-testata {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: var(--spacing-sm);
      }
      .fr-scartate h2 {
        margin: 0;
        font-size: var(--font-size-sm);
      }
    `,
  ],
})
export class FattureRicevuteListaComponent implements ConConfermaUscita {
  private readonly servizio = inject(FattureRicevuteService)
  private readonly router = inject(Router)
  private readonly auth = inject(AuthService)
  private readonly conferma = inject(ConfirmationService)
  private readonly destroyRef = inject(DestroyRef)
  @ViewChild(CaricamentoFattureDialogComponent)
  private readonly dialogCaricamento?: CaricamentoFattureDialogComponent

  readonly permessi = computed(() => permessiFatturazione(this.auth.currentUser()?.role))

  q = ''
  filtri: Filtri = { tipo: null, dal: null, al: null, origine: null, prova: null }

  readonly righe = signal<FatturaRicevutaRiga[]>([])
  readonly totale = signal(0)
  readonly totaleProva = signal(0)
  readonly pagina = signal(1)
  readonly caricamento = signal(false)
  readonly errore = signal<string | null>(null)
  readonly periodoRovesciato = signal(false)
  readonly dialogAperto = signal(false)

  readonly scartate = signal<ArrivoScartato[]>([])
  readonly totaleScartate = signal(0)
  readonly paginaScartate = signal(1)
  readonly scartateChiuse = signal(false)
  readonly erroreScartate = signal<string | null>(null)
  readonly vistaScartate = signal<VistaScartate>('APERTI')
  readonly vistaRisolti = computed(() => this.vistaScartate() === 'RISOLTI')
  readonly totaleRisolti = signal(0)
  readonly mostraScartate = computed(
    () => this.permessi().imposta && !this.scartateChiuse() && this.totaleScartate() > 0
  )
  readonly daRisolvere = signal<ArrivoScartato | null>(null)
  readonly risoltoInCorso = signal(false)
  readonly erroreRisolto = signal<string | null>(null)

  readonly righePerPagina = RIGHE_PER_PAGINA
  readonly testoConservazione = TESTO_CONSERVAZIONE
  readonly msgPeriodo = MSG_PERIODO
  readonly giorno = formattaGiorno
  readonly tipo = tipoDocumentoRicevuto
  readonly motivo = testoMotivoScarto
  readonly importo = formattaImportoRicevuto
  readonly opzioniTipo = Object.entries(TIPI_DOCUMENTO_RICEVUTI).map(([value, nome]) => ({
    value,
    label: `${value} ${nome}`,
  }))
  readonly opzioniOrigine: { value: OrigineRicevuta; label: string }[] = [
    { value: 'PROVIDER', label: 'Dal provider' },
    { value: 'CARICAMENTO', label: 'Caricate a mano' },
  ]
  readonly opzioniProva: { value: FiltroProva; label: string }[] = [
    { value: 'ESCLUSE', label: 'Nascondi' },
    { value: 'SOLE', label: 'Solo quelle di prova' },
  ]

  /** `switchMap`: la risposta di una lettura superata non sovrascrive quella nuova. */
  private readonly richiesta$ = new Subject<void>()
  private readonly ricerca$ = new Subject<void>()
  private readonly richiestaScartate$ = new Subject<void>()

  constructor() {
    this.richiesta$
      .pipe(
        switchMap(() => this.leggi()),
        takeUntilDestroyed()
      )
      .subscribe(p => {
        this.righe.set(p.elementi)
        this.totale.set(p.totale)
        this.totaleProva.set(p.totaleProva)
        this.caricamento.set(false)
      })
    this.ricerca$.pipe(debounceTime(300), takeUntilDestroyed()).subscribe(() => this.daCapo())
    this.richiestaScartate$
      .pipe(
        switchMap(() => {
          this.erroreScartate.set(null)
          return this.servizio
            .scartate(this.paginaScartate(), RIGHE_PER_PAGINA, this.vistaScartate())
            .pipe(
              catchError(err => {
                this.erroreScartate.set(messaggioDaCodice(err, MSG_SCARTATE_NON_CARICATE))
                return EMPTY
              })
            )
        }),
        takeUntilDestroyed()
      )
      .subscribe(p => {
        this.scartate.set(p.elementi)
        this.totaleScartate.set(p.totale)
        this.totaleRisolti.set(p.risolti)
      })
    this.carica()
    quandoConsentito(
      computed(() => this.permessi().imposta),
      () => this.caricaScartate(),
      inject(Injector)
    )
  }

  /** Uscire distrugge la pagina, e con lei la coda dei file ancora da inviare. */
  puoUscire(): boolean | Promise<boolean> {
    if (!this.dialogCaricamento?.inCorso()) return true
    return new Promise(resolve =>
      this.conferma.confirm({
        header: 'Caricamento in corso',
        message: 'Se esci ora, i file non ancora inviati non vengono caricati. Vuoi uscire?',
        icon: 'pi pi-exclamation-triangle',
        acceptLabel: 'Esci',
        rejectLabel: 'Resta',
        defaultFocus: 'reject',
        accept: () => resolve(true),
        reject: () => resolve(false),
      })
    )
  }

  carica(): void {
    this.richiesta$.next()
  }

  cerca(testo: string): void {
    this.q = testo
    this.ricerca$.next()
  }

  cambia<K extends keyof Filtri>(chiave: K, valore: Filtri[K]): void {
    this.filtri = { ...this.filtri, [chiave]: valore }
    this.daCapo()
  }

  cambiaPagina(e: PaginatorState): void {
    this.pagina.set((e.page ?? 0) + 1)
    this.carica()
  }

  cambiaPaginaScartate(e: PaginatorState): void {
    this.paginaScartate.set((e.page ?? 0) + 1)
    this.caricaScartate()
  }

  vediRisolti(): void {
    this.scartateChiuse.set(false)
    this.mostraVista('RISOLTI')
  }

  /** Dai risolti si torna agli scartati; dagli scartati il pannello si chiude. */
  chiudiScartate(): void {
    if (this.vistaRisolti()) this.mostraVista('APERTI')
    else this.scartateChiuse.set(true)
  }

  private mostraVista(vista: VistaScartate): void {
    this.vistaScartate.set(vista)
    this.paginaScartate.set(1)
    this.caricaScartate()
  }

  apriRisolto(s: ArrivoScartato): void {
    this.erroreRisolto.set(null)
    this.daRisolvere.set(s)
  }

  risolvi(motivo: string): void {
    const arrivo = this.daRisolvere()
    if (!arrivo || this.risoltoInCorso()) return
    this.risoltoInCorso.set(true)
    this.erroreRisolto.set(null)
    const fatto = (): void => {
      this.risoltoInCorso.set(false)
      this.daRisolvere.set(null)
      this.mostraVista('APERTI')
    }
    this.servizio
      .risolvi(arrivo.id, motivo)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: fatto,
        error: err => {
          // L'ha già risolto qualcun altro: si rilegge l'elenco.
          if (err?.status === 409) {
            fatto()
            return
          }
          this.risoltoInCorso.set(false)
          this.erroreRisolto.set(messaggioDaCodice(err, MSG_NON_RISOLTO))
        },
      })
  }

  apri(r: FatturaRicevutaRiga): void {
    void this.router.navigate(['/sdi/fatture-ricevute', r.id])
  }

  dopoCaricamento(): void {
    this.daCapo()
    this.caricaScartate()
  }

  testoVuoto(): string {
    const filtrata = this.q.trim() !== '' || Object.values(this.filtri).some(v => v !== null)
    if (filtrata) return MSG_NESSUNA_COI_FILTRI
    return this.permessi().prepara
      ? `${MSG_NESSUNA_FATTURA} ${MSG_COME_CARICARE}`
      : MSG_NESSUNA_FATTURA
  }

  private daCapo(): void {
    this.pagina.set(1)
    this.carica()
  }

  private caricaScartate(): void {
    if (this.permessi().imposta) this.richiestaScartate$.next()
  }

  private svuota(): void {
    this.righe.set([])
    this.totale.set(0)
    this.totaleProva.set(0)
    this.caricamento.set(false)
  }

  private leggi() {
    const { tipo, dal, al, origine, prova } = this.filtri
    this.errore.set(null)
    this.periodoRovesciato.set(!!dal && !!al && isoLocale(dal) > isoLocale(al))
    if (this.periodoRovesciato()) {
      this.svuota()
      return EMPTY
    }
    this.caricamento.set(true)
    return this.servizio
      .lista({
        q: this.q.trim() || undefined,
        tipo: tipo ?? undefined,
        dal: dal ? isoLocale(dal) : undefined,
        al: al ? isoLocale(al) : undefined,
        origine: origine ?? undefined,
        prova: prova ?? undefined,
        pagina: this.pagina(),
        perPagina: RIGHE_PER_PAGINA,
      })
      .pipe(
        catchError(err => {
          this.svuota()
          this.errore.set(messaggioDaCodice(err, MSG_NON_CARICATE))
          return EMPTY
        })
      )
  }
}
