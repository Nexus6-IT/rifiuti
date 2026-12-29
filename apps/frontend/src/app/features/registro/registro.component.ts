/**
 * Registro Cronologico di Carico/Scarico — Art. 190 D.Lgs 152/2006
 *
 * Pagina del registro operativo: mostra la lista dei movimenti e permette
 * la registrazione di un nuovo movimento (CARICO o SCARICO) tramite un
 * dialog con form validato, raggruppato in sezioni logiche.
 *
 * Stile «Libro mastro» (giro 2): token del tema, Geist, griglia 8pt, WCAG 2.1 AA.
 */

import { Component, DestroyRef, Injector, OnInit, inject, signal, computed } from '@angular/core'
import { takeUntilDestroyed } from '@angular/core/rxjs-interop'
import { EMPTY, Subject, Subscription, combineLatest, merge, of } from 'rxjs'
import {
  auditTime,
  catchError,
  distinctUntilChanged,
  filter,
  map,
  startWith,
  switchMap,
} from 'rxjs/operators'
import { CommonModule, DatePipe } from '@angular/common'
import {
  FormBuilder,
  FormGroup,
  FormsModule,
  ReactiveFormsModule,
  Validators,
} from '@angular/forms'
import { ButtonModule } from 'primeng/button'
import { SplitButtonModule } from 'primeng/splitbutton'
import { MenuItem } from 'primeng/api'
import { TableModule } from 'primeng/table'
import { TagModule } from 'primeng/tag'
import { ProgressSpinnerModule } from 'primeng/progressspinner'
import { DialogModule } from 'primeng/dialog'
import { CalendarModule } from 'primeng/calendar'
import { InputNumberModule } from 'primeng/inputnumber'
import { InputTextModule } from 'primeng/inputtext'
import { InputTextareaModule } from 'primeng/inputtextarea'
import { DropdownModule } from 'primeng/dropdown'
import {
  AutoCompleteModule,
  AutoCompleteCompleteEvent,
  AutoCompleteSelectEvent,
} from 'primeng/autocomplete'
import { TooltipModule } from 'primeng/tooltip'
import { PaginatorModule } from 'primeng/paginator'
import { ToastService } from '../../core/services/toast.service'
import { ExportService } from '../../core/services/export.service'
import { AuthService } from '../../core/services/auth.service'
import { FeatureFlagsService } from '../../core/services/feature-flags.service'
import { AdminTenantContextService } from '../../core/services/admin-tenant-context.service'
import { CompanyService } from '../../core/services/company.service'
import { FirService } from '../fir/fir.service'
import { RegistryService } from '../registry/registry.service'
import { FIR, ParteFIR } from '../../shared/models/fir.model'
import { Produttore, SedeDitta } from '../../shared/models/registry.model'
import {
  RegistroService,
  Movimento,
  PaginatedMovimenti,
  TipoMovimento,
  STATI_FISICI,
  EsitoVerificaCatena,
  StatoProgressivoIniziale,
  RegistroVista,
  offrireProgressivoIniziale,
  offrireRegistrazione,
  annoItaliano,
  EsitoCorrezioneMovimento,
} from './registro.service'
import { etichettaRegistro, registroPredefinito } from './registro-sede'
import {
  indirizzoDaSede,
  sceltaDaAnagrafica,
  sceltaDaSedeScelta,
  sedeControparteDaInviare,
  type SceltaControparte,
} from './registro-controparte'
import { messaggioMovimentoRegistrato } from './registro-messaggi'
import { giorniDiRitardo } from './registro-ritardo'
import {
  causalePredefinitaDaFir,
  dataOperazioneDaFir,
  firCollegabileNelRegistro,
  quantitaDaFir,
  RuoloFir,
} from './registro-fir'
import { CerSelectComponent } from '../cer/cer-select.component'
import { PillolaStatoComponent } from '../../shared/components/pillola-stato.component'
import {
  GiacenzeInizialiDialogComponent,
  etichettaUnita,
} from './giacenze-iniziali-dialog.component'
import {
  RentriRegistroPannelloComponent,
  RentriRigaAzioniComponent,
  StatoPannelloRentri,
} from './rentri-registro-pannello.component'
import { eSelezionabileRiga } from './stato-rentri'
import { CausaliRegistroDialogComponent } from './causali-registro-dialog.component'
import {
  CorreggiMovimentoDialogComponent,
  ModoCorrezione,
  messaggioErroreCorrezione,
} from './correggi-movimento-dialog.component'
import {
  MESSAGGIO_CAUSALE_NON_VALIDA,
  causaleSelezionabile,
  giornoLocale,
  opzioniCausali,
} from './registro-opzioni'
import { CausaliRegistroService, OpzioneCausaleApi } from './causali-registro.service'
import {
  eVigente,
  testoAnnotazione,
  testoCorrezione,
  testoEsitoVerifica,
} from './registro-correzioni'
import { NumeroItalianoDirective } from '../../shared/directives/numero-it.directive'
import { AriaInternoDirective } from '../../shared/directives/aria-interno.directive'
import { focalizzaPasso } from '../../shared/utils/focalizza-passo'
import { catturaFocus } from '../../shared/utils/ripristina-focus'
import {
  BloccoFatturazioneComponent,
  DatiMovimentoLegame,
  SceltaLegame,
  StatoBlocco,
} from '../legami/blocco-fatturazione.component'
import { DatiLegameRegistrazione } from '../legami/legami.model'
import { EsitoRiquadro, RiquadroLegameComponent } from '../legami/riquadro-legame.component'
import { MarcaturaMovimentoComponent } from '../comunicazioni/marcatura-movimento.component'
import { ConsorziService } from '../comunicazioni/consorzi.service'
import { MarcaturaMovimento, etichetteMovimento } from '../comunicazioni/consorzi.model'

interface DropdownOption<T> {
  label: string
  value: T
}

/** Opzione dell'autocomplete FIR: il FIR + l'etichetta mostrata nel menu. */
interface FirOption {
  fir: FIR
  label: string
}

/** Ultimo istante del giorno di calendario (locale) della data indicata. */
function fineGiornata(d: Date): Date {
  const f = new Date(d)
  f.setHours(23, 59, 59, 999)
  return f
}

/** Quanti formulari mostra al massimo il selettore del FIR collegato. */
const FIR_SUGGERITI_MASSIMI = 50

/** Oltre, il PDF si genera nel browser troppo lentamente: l'Excel arriva a 20.000. */
const MOVIMENTI_MASSIMI_PDF = 5000
const MESSAGGIO_PDF_TROPPO_GRANDE =
  'Il PDF del registro contiene al massimo 5.000 movimenti: scarica l’Excel o scegli un periodo più breve.'

@Component({
  selector: 'app-registro',
  standalone: true,
  imports: [
    CommonModule,
    FormsModule,
    ReactiveFormsModule,
    ButtonModule,
    SplitButtonModule,
    TableModule,
    TagModule,
    PillolaStatoComponent,
    ProgressSpinnerModule,
    DialogModule,
    CalendarModule,
    InputNumberModule,
    NumeroItalianoDirective,
    AriaInternoDirective,
    InputTextModule,
    InputTextareaModule,
    DropdownModule,
    AutoCompleteModule,
    TooltipModule,
    PaginatorModule,
    CerSelectComponent,
    GiacenzeInizialiDialogComponent,
    RentriRegistroPannelloComponent,
    RentriRigaAzioniComponent,
    CausaliRegistroDialogComponent,
    CorreggiMovimentoDialogComponent,
    BloccoFatturazioneComponent,
    RiquadroLegameComponent,
    MarcaturaMovimentoComponent,
  ],
  providers: [DatePipe],
  template: `
    <div class="page pagina-lavoro">
      <!-- Intestazione -------------------------------------------------------->
      <header class="page-header">
        <div class="page-header__titles">
          <h1 class="page-title">Registro cronologico C/S</h1>
          <p class="page-subtitle">
            Registro di carico e scarico rifiuti — art. 190 D.Lgs 152/2006 · DM 59/2023
          </p>
        </div>
        <div class="page-actions">
          <p-splitButton
            label="Esporta"
            icon="pi pi-download"
            data-guida="registro.esporta"
            [model]="exportMenuItems"
            [outlined]="true"
            [disabled]="loading() || exporting() || paginazione().total === 0"
            (onClick)="esportaPdf()"
            ariaLabel="Esporta il registro filtrato"
            pTooltip="Esporta il registro cronologico filtrato"
          ></p-splitButton>
          <p-button
            *ngIf="offriProgressivo()"
            label="Imposta il primo numero dell'anno"
            icon="pi pi-sort-numeric-up"
            [outlined]="true"
            (onClick)="apriProgressivo()"
            ariaLabel="Imposta il primo numero del registro dell'anno"
          ></p-button>
          <p-button
            *ngIf="offriGiacenzeIniziali()"
            label="Giacenze iniziali"
            icon="pi pi-database"
            [outlined]="true"
            data-testid="registro-giacenze-iniziali"
            (onClick)="apriGiacenzeIniziali()"
            ariaLabel="Apri le giacenze iniziali del registro"
          ></p-button>
          <p-button
            *ngIf="offriGestioneCausali()"
            label="Causali"
            icon="pi pi-tags"
            [outlined]="true"
            data-guida="registro.causali"
            data-testid="registro-causali"
            (onClick)="apriGestioneCausali()"
            ariaLabel="Gestisci le causali del registro"
          ></p-button>
          <p-button
            *ngIf="offriVerificaCatena()"
            label="Verifica catena"
            icon="pi pi-shield"
            [outlined]="true"
            [loading]="verificando()"
            data-guida="registro.verifica"
            data-testid="registro-verifica-catena"
            (onClick)="verificaCatena()"
            ariaLabel="Verifica l'integrità del registro dell'anno corrente"
          ></p-button>
          <p-button
            *ngIf="offriRegistrazione()"
            label="Registra movimento"
            icon="pi pi-plus"
            styleClass="wf-primario"
            (onClick)="apriForm()"
            data-guida="registro.nuovo"
            data-testid="registro-nuovo"
            ariaLabel="Registra un nuovo movimento di carico o scarico"
          ></p-button>
        </div>
      </header>

      <!-- Filtri rapidi -------------------------------------------------------->
      <section class="filters" aria-label="Filtri registro" data-guida="registro.filtri">
        <div class="filters__field filters__field--tipo">
          <label class="filters__label" for="filtro-tipo">Tipo movimento</label>
          <p-dropdown
            inputId="filtro-tipo"
            [options]="tipoOptions"
            [(ngModel)]="filtroTipo"
            [ngModelOptions]="{ standalone: true }"
            (onChange)="onFiltroTipoChange()"
            optionLabel="label"
            optionValue="value"
            placeholder="Tutti i movimenti"
            styleClass="w-full"
            ariaLabel="Filtra per tipo movimento"
          ></p-dropdown>
        </div>

        <div class="filters__field" *ngIf="piuRegistri()">
          <label class="filters__label" for="filtro-sede">Sede</label>
          <p-dropdown
            inputId="filtro-sede"
            data-testid="registro-sede-filtro"
            [options]="registriFiltroOptions()"
            [(ngModel)]="filtroRegistro"
            [ngModelOptions]="{ standalone: true }"
            (onChange)="onFiltroRegistroChange()"
            optionLabel="label"
            optionValue="value"
            placeholder="Tutte le sedi"
            [showClear]="true"
            styleClass="w-full"
            ariaLabel="Filtra per sede del registro"
          ></p-dropdown>
        </div>

        <div class="filters__field filters__field--cer">
          <label class="filters__label" for="filtro-cer">Codice CER</label>
          <span class="p-input-icon-left filters__search">
            <i class="pi pi-search" aria-hidden="true"></i>
            <input
              id="filtro-cer"
              pInputText
              type="search"
              class="filtro-cer"
              placeholder="Es. 20 03 01"
              [(ngModel)]="filtroCer"
              [ngModelOptions]="{ standalone: true }"
              (keyup.enter)="ricarica()"
              aria-label="Filtra per codice CER"
            />
          </span>
        </div>

        <div class="filters__field">
          <label class="filters__label" for="filtro-dal">Dal</label>
          <p-calendar
            inputId="filtro-dal"
            [(ngModel)]="filtroDal"
            [ngModelOptions]="{ standalone: true }"
            (onSelect)="ricarica()"
            (onClear)="ricarica()"
            [maxDate]="filtroAl"
            dateFormat="dd/mm/yy"
            [showIcon]="true"
            [showClear]="true"
            appendTo="body"
            styleClass="w-full"
          ></p-calendar>
        </div>

        <div class="filters__field">
          <label class="filters__label" for="filtro-al">Al</label>
          <p-calendar
            inputId="filtro-al"
            [(ngModel)]="filtroAl"
            [ngModelOptions]="{ standalone: true }"
            (onSelect)="ricarica()"
            (onClear)="ricarica()"
            [minDate]="filtroDal"
            dateFormat="dd/mm/yy"
            [showIcon]="true"
            [showClear]="true"
            appendTo="body"
            styleClass="w-full"
          ></p-calendar>
        </div>

        <div class="filters__actions">
          <p-button
            label="Filtra"
            icon="pi pi-search"
            [outlined]="true"
            [loading]="loading()"
            (onClick)="ricarica()"
            ariaLabel="Applica filtri"
          ></p-button>
          <p-button
            label="Azzera"
            icon="pi pi-times"
            [text]="true"
            (onClick)="resetFiltri()"
            ariaLabel="Azzera filtri"
          ></p-button>
        </div>
      </section>

      <!-- Esito della verifica della catena ----------------------------------->
      <section
        *ngIf="esitoVerifica() as e"
        class="esito-verifica"
        [class.esito-verifica--errore]="!!e.primoErrore"
        role="status"
        data-testid="registro-esito-verifica"
      >
        <i
          [class]="e.primoErrore ? 'pi pi-times-circle' : 'pi pi-check-circle'"
          aria-hidden="true"
        ></i>
        <span>{{ testoEsito(e) }}</span>
      </section>

      <!-- Trasmissione a RENTRI (solo con un registro determinato) -------------->
      <app-rentri-registro-pannello
        *ngIf="registroRentri() as registroId"
        [registroId]="registroId"
        [selezionati]="rentriSelezionati()"
        [annoCorrente]="annoCorrente"
        [aggiornamento]="rentriVersione()"
        (statoChange)="rentriStato.set($event)"
        (aggiornato)="onRentriAggiornato()"
      ></app-rentri-registro-pannello>

      <!-- Errore ---------------------------------------------------------------->
      <section *ngIf="error()" class="surface-card" role="alert">
        <div class="empty-state">
          <i
            class="pi pi-exclamation-triangle empty-state__icon"
            style="color: var(--color-danger);"
            aria-hidden="true"
          ></i>
          <p class="empty-state__title">{{ error() }}</p>
          <p>Si è verificato un errore durante il recupero del registro. Riprova.</p>
          <p-button
            label="Riprova"
            icon="pi pi-refresh"
            [outlined]="true"
            (onClick)="ricarica()"
          ></p-button>
        </div>
      </section>

      <!-- Loading --------------------------------------------------------------->
      <section *ngIf="loading()" class="surface-card">
        <div class="flex justify-content-center p-5">
          <p-progressSpinner
            strokeWidth="4"
            [style]="{ width: '48px', height: '48px' }"
            ariaLabel="Caricamento registro"
          ></p-progressSpinner>
        </div>
      </section>

      <!-- Tabella --------------------------------------------------------------->
      <section
        class="surface-card table-card"
        *ngIf="!loading() && !error()"
        data-guida="registro.elenco"
      >
        <div class="table-responsive">
          <p-table
            [value]="movimenti()"
            styleClass="p-datatable-sm lista-telefono"
            [rowHover]="true"
            [responsiveLayout]="'scroll'"
            [tableStyle]="{ 'min-width': '64rem' }"
            aria-label="Registro cronologico carico e scarico"
          >
            <ng-template pTemplate="caption">
              <span class="sr-only">Elenco cronologico dei movimenti di carico e scarico</span>
            </ng-template>

            <ng-template pTemplate="header">
              <tr>
                <th *ngIf="rentriSelezionabile()" scope="col" style="width: 40px">
                  <span class="sr-only">Seleziona per la trasmissione a RENTRI</span>
                </th>
                <th scope="col">N° prog.</th>
                <th *ngIf="piuRegistri()" scope="col" data-testid="registro-col-sede">Sede</th>
                <th scope="col">Tipo</th>
                <th scope="col">Data op.</th>
                <th scope="col">CER</th>
                <th scope="col" style="min-width: 8rem">Causale</th>
                <th scope="col" class="num-col">Quantità</th>
                <th scope="col" style="min-width: 7rem">Controparte</th>
                <th scope="col">FIR</th>
                <th scope="col">Stato</th>
                <th *ngIf="rentriColonna()" scope="col" data-testid="registro-col-rentri">
                  RENTRI
                </th>
                <th *ngIf="offriCorrezioni()" scope="col">
                  <span class="sr-only">Correzioni</span>
                </th>
              </tr>
            </ng-template>

            <ng-template pTemplate="body" let-m>
              <tr
                [class.riga-non-vigente]="!vigente(m)"
                [attr.data-testid]="'registro-riga-' + m.id"
              >
                <td *ngIf="rentriSelezionabile()" class="c-sel">
                  <input
                    type="checkbox"
                    [attr.data-testid]="'registro-rentri-sel-' + m.id"
                    [checked]="rentriSelezionati().includes(m.id)"
                    [disabled]="!rentriSelezionabileRiga(m)"
                    (change)="rentriSeleziona(m, $any($event.target).checked)"
                    [attr.aria-label]="
                      'Seleziona l\\'annotazione ' +
                      numeroMovimento(m) +
                      ' per la trasmissione a RENTRI'
                    "
                  />
                </td>
                <td class="cell-nowrap c-prog">
                  <div class="cella-prog">
                    <span class="prog-badge"
                      >{{ m.progressiveYear }}/{{ m.progressiveNumber }}</span
                    >
                    <p-button
                      icon="pi pi-eye"
                      [text]="true"
                      [rounded]="true"
                      size="small"
                      [attr.data-testid]="'registro-dettaglio-' + m.id"
                      [ariaLabel]="'Dettaglio del movimento ' + numeroMovimento(m)"
                      pTooltip="Dettaglio e fatturazione"
                      (onClick)="apriDettaglio(m)"
                    ></p-button>
                  </div>
                </td>
                <td *ngIf="piuRegistri()" class="c-sede" data-testid="registro-col-sede">
                  {{ etichettaSede(m.registroId) }}
                </td>
                <td class="c-tipo">
                  <span class="tipo-mov" data-testid="registro-tipo">
                    <i
                      class="pi tipo-mov__freccia"
                      [class.pi-arrow-down]="m.type === 'CARICO'"
                      [class.pi-arrow-up]="m.type !== 'CARICO'"
                      aria-hidden="true"
                    ></i
                    >{{ m.type === 'CARICO' ? 'Carico' : 'Scarico' }}
                  </span>
                </td>
                <td class="cell-nowrap c-data">{{ m.movementDate | date: 'dd/MM/yyyy' }}</td>
                <td class="c-cer">
                  <span class="cell-mono">{{ m.cerCode }}</span>
                  <span
                    *ngFor="let e of etichetteConsorzi(m.id)"
                    class="etichetta-consorzio"
                    [attr.data-testid]="'registro-consorzio-' + m.id"
                    >{{ e.testo }}</span
                  >
                </td>
                <td class="c-causale">
                  <span class="causale-label">{{ causaleLabel(m) }}</span>
                  <span
                    *ngIf="m.wasteDescription"
                    class="waste-desc cell-ellipsis"
                    [attr.title]="m.wasteDescription"
                    >{{ m.wasteDescription }}</span
                  >
                </td>
                <td class="num-col c-qta">
                  <span class="num">{{ m.quantity | number: '1.0-2' }}</span>
                  <span class="unit">{{ unitaLeggibile(m.unit) }}</span>
                </td>
                <td class="c-contr" [class.m-hide]="!m.counterpartName">
                  <span
                    *ngIf="m.counterpartName; else nessuno"
                    class="cell-ellipsis"
                    [attr.title]="m.counterpartName"
                    >{{ m.counterpartName }}</span
                  >
                  <ng-template #nessuno><span class="text-muted">—</span></ng-template>
                </td>
                <td class="c-fir" [class.m-hide]="!m.firId">
                  <span *ngIf="m.firId" class="fir-ref" [pTooltip]="m.firId">FIR</span>
                  <span *ngIf="!m.firId" class="text-muted">—</span>
                </td>
                <td class="c-stato">
                  <div class="stato-stack">
                    <app-pillola-stato
                      *ngIf="!m.fuoriTermine"
                      tono="none"
                      testo="Nei termini"
                      pTooltip="Registrato entro il termine di legge"
                    />
                    <p-tag
                      *ngIf="correzione(m) as c"
                      [value]="c"
                      severity="secondary"
                      icon="pi pi-history"
                      styleClass="stato-tag stato-tag--correzione"
                      [pTooltip]="tooltipCorrezione(m)"
                      [attr.data-testid]="'registro-correzione-' + m.id"
                    ></p-tag>
                    <p-tag
                      *ngIf="annotazione(m) as a"
                      [value]="a"
                      severity="secondary"
                      icon="pi pi-pencil"
                      styleClass="stato-tag stato-tag--correzione"
                      [pTooltip]="m.motivoAnnotazione ? 'Motivo: ' + m.motivoAnnotazione : a"
                      [attr.data-testid]="'registro-annotazione-' + m.id"
                    ></p-tag>
                    <app-pillola-stato
                      *ngIf="m.fuoriTermine"
                      tono="warn"
                      [testo]="'Fuori termine' + (m.ritardoGg ? ' · +' + m.ritardoGg + ' gg' : '')"
                      [pTooltip]="
                        'Registrato con ' +
                        (m.ritardoGg ?? 0) +
                        ' gg di ritardo sul termine di legge'
                      "
                    />
                  </div>
                </td>
                <td *ngIf="rentriColonna()" class="c-rentri">
                  <app-rentri-riga-azioni
                    [movimentoId]="m.id"
                    [registroId]="m.registroId ?? registroRentri() ?? null"
                    [numero]="numeroMovimento(m)"
                    [trasmissione]="m.trasmissioneRentri ?? null"
                    [puoTrasmettere]="rentriStato().puoTrasmettere"
                    [puoConfigurare]="rentriStato().puoConfigurare === true"
                    (cambiato)="onRentriAggiornato()"
                  ></app-rentri-riga-azioni>
                </td>
                <td *ngIf="offriCorrezioni()" class="azioni-col">
                  <div *ngIf="vigente(m)" class="azioni-stack">
                    <p-button
                      label="Rettifica"
                      icon="pi pi-pencil"
                      [text]="true"
                      size="small"
                      [attr.data-testid]="'registro-rettifica-' + m.id"
                      (onClick)="apriCorrezione(m, 'rettifica')"
                      [ariaLabel]="'Rettifica il movimento ' + numeroMovimento(m)"
                    ></p-button>
                    <p-button
                      label="Annulla"
                      icon="pi pi-ban"
                      [text]="true"
                      severity="danger"
                      size="small"
                      [attr.data-testid]="'registro-annulla-' + m.id"
                      (onClick)="apriCorrezione(m, 'annullamento')"
                      [ariaLabel]="'Annulla il movimento ' + numeroMovimento(m)"
                    ></p-button>
                  </div>
                </td>
              </tr>
            </ng-template>

            <ng-template pTemplate="emptymessage">
              <tr>
                <td [attr.colspan]="colonne()">
                  <div class="empty-state">
                    <i class="pi pi-book empty-state__icon" aria-hidden="true"></i>
                    <p class="empty-state__title">Nessun movimento registrato</p>
                    <p>
                      Usa il tasto "Registra movimento" per aggiungere il primo carico o scarico.
                    </p>
                  </div>
                </td>
              </tr>
            </ng-template>
          </p-table>
        </div>

        <!-- Paginazione -------------------------------------------------------->
        <p-paginator
          *ngIf="paginazione().total > paginazione().limit"
          [rows]="paginazione().limit"
          [totalRecords]="paginazione().total"
          [first]="(paginazione().page - 1) * paginazione().limit"
          (onPageChange)="onPageChange($event)"
          [rowsPerPageOptions]="[20, 50, 100]"
        ></p-paginator>
      </section>

      <!-- Dialog form registrazione -------------------------------------------->
      <p-dialog
        [(visible)]="formVisible"
        [header]="formTitolo()"
        [modal]="true"
        [closable]="true"
        [style]="{ width: '640px', maxWidth: '95vw' }"
        (onHide)="chiudiForm()"
        closeAriaLabel="Chiudi la finestra di registrazione movimento"
      >
        <form [formGroup]="form" class="mov-form">
          <p class="form-legend">
            I campi contrassegnati con <span class="req">*</span> sono obbligatori.
          </p>

          <!-- ===== Sezione 1: Movimento ===== -->
          <section class="form-section" aria-labelledby="mov-sec-movimento">
            <h3 id="mov-sec-movimento" class="form-section__title">Movimento</h3>

            <div class="field" *ngIf="piuRegistri()">
              <label for="registroSede"
                >Sede del registro <span class="req" aria-hidden="true">*</span></label
              >
              <p-dropdown
                inputId="registroSede"
                data-testid="registro-sede-select"
                formControlName="registroId"
                [options]="registriFormOptions()"
                optionLabel="label"
                optionValue="value"
                placeholder="Scegli la sede"
                styleClass="w-full"
                ariaLabel="Sede del registro in cui registrare il movimento"
                [attr.aria-invalid]="hasError('registroId') ? true : null"
              ></p-dropdown>
              <small *ngIf="hasError('registroId')" class="field-error" role="alert"
                >Scegli la sede: l'azienda ha più registri e nessuno è predefinito.</small
              >
              <small *ngIf="sedeBloccataDaFir()" data-testid="sede-bloccata-fir"
                >Un FIR si registra nel registro della sede principale.</small
              >
            </div>

            <!-- Collegamento a un FIR (opzionale): auto-compila rifiuto e controparte -->
            <div class="field">
              <label for="firSelect">FIR collegato</label>
              <p-autoComplete
                inputId="firSelect"
                [(ngModel)]="selectedFir"
                [ngModelOptions]="{ standalone: true }"
                [suggestions]="firSuggestions"
                (completeMethod)="cercaFir($event)"
                (onSelect)="onFirSelect($event)"
                (onClear)="onFirClear()"
                field="label"
                [dropdown]="true"
                [forceSelection]="true"
                [showClear]="true"
                [delay]="200"
                [scrollHeight]="'260px'"
                placeholder="Cerca per numero, produttore, destinatario o CER…"
                ariaLabel="Formulario (FIR) da collegare al movimento"
                styleClass="w-full"
                inputStyleClass="w-full"
              >
                <ng-template let-opt pTemplate="item">
                  <div class="fir-opt">
                    <span class="fir-opt__num">{{ firNumeroLabel(opt.fir) }}</span>
                    <span class="fir-opt__parti"
                      >{{ parteLabel(opt.fir.produttore) }} →
                      {{ parteLabel(opt.fir.destinatario) }}</span
                    >
                    <span class="fir-opt__rifiuto"
                      >{{ opt.fir.rifiuto.cerCode }} ·
                      {{ opt.fir.rifiuto.quantita | number: '1.0-2' }}
                      {{ opt.fir.rifiuto.unitaMisura }}</span
                    >
                  </div>
                </ng-template>
                <ng-template pTemplate="empty">
                  <div class="fir-empty">Nessun FIR trovato.</div>
                </ng-template>
              </p-autoComplete>
              @if (firTroncati()) {
                <small class="field-hint" data-testid="registro-fir-troncati"
                  >L’elenco dei formulari è tagliato: scrivi di più per restringere.</small
                >
              }
              <small class="field-hint">
                Opzionale. Collegando un FIR i dati del rifiuto e la controparte vengono
                precompilati (restano modificabili).
              </small>
              <div *ngIf="ruoloHint()" class="ruolo-hint" role="status">
                <i class="pi pi-info-circle" aria-hidden="true"></i>
                <span>{{ ruoloHint() }}</span>
              </div>
            </div>

            <div class="field">
              <label id="tipo-label"
                >Tipo movimento <span class="req" aria-hidden="true">*</span></label
              >
              <div class="type-toggle" role="group" aria-labelledby="tipo-label">
                <p-button
                  label="Carico"
                  icon="pi pi-arrow-down"
                  [outlined]="tipoCorrente() !== 'CARICO'"
                  (onClick)="setTipo('CARICO')"
                  styleClass="type-toggle__btn"
                  [attr.aria-pressed]="tipoCorrente() === 'CARICO'"
                ></p-button>
                <p-button
                  label="Scarico"
                  icon="pi pi-arrow-up"
                  [outlined]="tipoCorrente() !== 'SCARICO'"
                  (onClick)="setTipo('SCARICO')"
                  styleClass="type-toggle__btn"
                  [attr.aria-pressed]="tipoCorrente() === 'SCARICO'"
                ></p-button>
              </div>
            </div>

            <div class="field">
              <label for="causale">Causale <span class="req" aria-hidden="true">*</span></label>
              <p-dropdown
                formControlName="causale"
                [options]="causaliOptions()"
                optionLabel="label"
                optionValue="value"
                placeholder="Seleziona causale"
                inputId="causale"
                aria-required="true"
                [styleClass]="hasError('causale') ? 'w-full p-invalid' : 'w-full'"
                [attr.aria-invalid]="hasError('causale') ? true : null"
                [attr.aria-describedby]="hasError('causale') ? 'causale-err' : null"
              ></p-dropdown>
              <small *ngIf="hasError('causale')" id="causale-err" class="field-error" role="alert"
                >Seleziona una causale.</small
              >
              <small
                *ngIf="messaggioCausale() as msg"
                class="field-hint"
                role="status"
                data-testid="registro-causale-messaggio"
                >{{ msg }}</small
              >
            </div>

            <div class="grid">
              <div class="col-12 sm:col-6">
                <div class="field">
                  <label for="movementDate"
                    >Data operazione <span class="req" aria-hidden="true">*</span></label
                  >
                  <p-calendar
                    formControlName="movementDate"
                    [showIcon]="true"
                    dateFormat="dd/mm/yy"
                    [maxDate]="oggi"
                    inputId="movementDate"
                    aria-required="true"
                    ariaLabel="Data effettiva dell'operazione"
                    styleClass="w-full"
                  ></p-calendar>
                  <small class="field-hint">Data effettiva del carico o scarico.</small>
                </div>
              </div>
              <div class="col-12 sm:col-6">
                <div class="field">
                  <label for="registrationDate">Data registrazione</label>
                  <!-- In sola lettura: la data di registrazione la assegna il server. -->
                  <p-calendar
                    formControlName="registrationDate"
                    [showIcon]="true"
                    dateFormat="dd/mm/yy"
                    inputId="registrationDate"
                    ariaLabel="Data di annotazione nel registro, assegnata dal sistema"
                    styleClass="w-full"
                  ></p-calendar>
                  <small class="field-hint">Assegnata dal sistema alla conferma.</small>
                </div>
              </div>
            </div>

            <!-- Alert ritardo -->
            <div *ngIf="ritardoAvvertimento()" class="avvertimento-ritardo" role="alert">
              <i class="pi pi-clock" aria-hidden="true"></i>
              <span>
                Attenzione: sono trascorsi {{ ritardoGgCalcolato() }} gg dalla data dell'operazione.
                Il termine di legge per i produttori è di 10 giorni lavorativi (≈ 14 gg di
                calendario).
              </span>
            </div>
          </section>

          <hr class="form-divider" aria-hidden="true" />

          <!-- ===== Sezione 2: Rifiuto ===== -->
          <section class="form-section" aria-labelledby="mov-sec-rifiuto">
            <h3 id="mov-sec-rifiuto" class="form-section__title">Rifiuto</h3>

            <div class="grid">
              <div class="col-12 sm:col-6">
                <div class="field">
                  <label for="cerCode"
                    >Codice CER <span class="req" aria-hidden="true">*</span></label
                  >
                  <app-cer-select
                    inputId="cerCode"
                    formControlName="cerCode"
                    ariaLabel="Codice CER del rifiuto"
                    placeholder="Cerca per codice o descrizione…"
                    [required]="true"
                    [invalid]="hasError('cerCode')"
                    [ariaDescribedBy]="hasError('cerCode') ? 'cer-err' : null"
                  />
                  <small *ngIf="hasError('cerCode')" id="cer-err" class="field-error" role="alert"
                    >Il codice CER è obbligatorio.</small
                  >
                </div>
              </div>
              <div class="col-12 sm:col-6">
                <div class="field">
                  <label for="quantity"
                    >Quantità ({{ form.get('unit')?.value ?? 'KG' }})
                    <span class="req" aria-hidden="true">*</span></label
                  >
                  <p-inputNumber
                    appNumeroIt
                    [useGrouping]="false"
                    formControlName="quantity"
                    inputId="quantity"
                    [minFractionDigits]="0"
                    [maxFractionDigits]="2"
                    [min]="0.01"
                    mode="decimal"
                    locale="it-IT"
                    ariaRequired="true"
                    [styleClass]="hasError('quantity') ? 'w-full p-invalid' : 'w-full'"
                    [appAriaInterno]="hasError('quantity')"
                    [ariaDescrittoDa]="hasError('quantity') ? 'qta-err' : null"
                  ></p-inputNumber>
                  <small *ngIf="hasError('quantity')" id="qta-err" class="field-error" role="alert"
                    >Indica una quantità maggiore di zero.</small
                  >
                </div>
              </div>

              <div class="col-12">
                <div class="field">
                  <label for="wasteDescription">Descrizione rifiuto</label>
                  <input
                    pInputText
                    formControlName="wasteDescription"
                    id="wasteDescription"
                    class="w-full"
                    placeholder="Descrizione del rifiuto"
                  />
                </div>
              </div>

              <div class="col-12 sm:col-6">
                <div class="field">
                  <label for="wastePhysicalState">Stato fisico</label>
                  <p-dropdown
                    formControlName="wastePhysicalState"
                    [options]="statiFisiciOptions"
                    placeholder="Seleziona stato"
                    inputId="wastePhysicalState"
                    styleClass="w-full"
                    [showClear]="true"
                  ></p-dropdown>
                </div>
              </div>
              <div class="col-12 sm:col-6">
                <div class="field">
                  <label for="wasteHazardClasses">
                    Classi pericolo HP
                    <i
                      class="pi pi-info-circle field-norm"
                      pTooltip="Obbligatorio per rifiuti pericolosi (es. HP4,HP14)"
                      aria-hidden="true"
                    ></i>
                  </label>
                  <input
                    pInputText
                    formControlName="wasteHazardClasses"
                    id="wasteHazardClasses"
                    class="w-full"
                    placeholder="es. HP4,HP14"
                  />
                </div>
              </div>

              <div class="col-12 sm:col-6">
                <div class="field">
                  <label for="operationCode">
                    Codice operazione R/D
                    <i
                      class="pi pi-info-circle field-norm"
                      pTooltip="Allegati B e C D.Lgs 152/2006 (es. R13, D15)"
                      aria-hidden="true"
                    ></i>
                  </label>
                  <input
                    pInputText
                    formControlName="operationCode"
                    id="operationCode"
                    class="w-full"
                    placeholder="es. R1, D13"
                  />
                </div>
              </div>
            </div>
          </section>

          <hr class="form-divider" aria-hidden="true" />

          <!-- ===== Sezione 3: Controparte e note ===== -->
          <section class="form-section" aria-labelledby="mov-sec-controparte">
            <h3 id="mov-sec-controparte" class="form-section__title">Controparte e note</h3>

            <div class="grid">
              <div class="col-12">
                <div class="field">
                  <label for="produttoreSelect">Seleziona da anagrafica produttori</label>
                  <p-autoComplete
                    inputId="produttoreSelect"
                    [(ngModel)]="selectedProduttore"
                    [ngModelOptions]="{ standalone: true }"
                    [suggestions]="produttoreSuggestions"
                    (completeMethod)="cercaProduttore($event)"
                    (onSelect)="onProduttoreSelect($event)"
                    (onClear)="onProduttoreClear()"
                    field="ragioneSociale"
                    [dropdown]="true"
                    [forceSelection]="true"
                    [showClear]="true"
                    [delay]="200"
                    [scrollHeight]="'240px'"
                    placeholder="Cerca per ragione sociale o partita IVA…"
                    ariaLabel="Seleziona la controparte dall'anagrafica produttori"
                    styleClass="w-full"
                    inputStyleClass="w-full"
                  >
                    <ng-template let-p pTemplate="item">
                      <div class="prod-opt">
                        <span class="prod-opt__nome">{{ p.ragioneSociale }}</span>
                        <span class="prod-opt__piva">P.IVA {{ p.partitaIVA }}</span>
                      </div>
                    </ng-template>
                    <ng-template pTemplate="empty">
                      <div class="fir-empty">Nessun produttore trovato.</div>
                    </ng-template>
                  </p-autoComplete>
                  <small class="field-hint"
                    >Compila i campi controparte sottostanti (restano modificabili).</small
                  >
                </div>
              </div>

              <div class="col-12" *ngIf="sediControparte().length > 1">
                <div class="field">
                  <label for="sedeControparte">Sede della controparte</label>
                  <p-dropdown
                    inputId="sedeControparte"
                    data-testid="registro-sede-controparte"
                    [options]="sediControparteOptions()"
                    [ngModel]="sedeControparteSelezionata()"
                    [ngModelOptions]="{ standalone: true }"
                    (onChange)="onSedeControparteChange($event.value)"
                    optionLabel="label"
                    optionValue="value"
                    placeholder="Scegli la sede"
                    styleClass="w-full"
                    ariaLabel="Sede della controparte"
                  ></p-dropdown>
                  <small class="field-hint"
                    >La ditta ha più sedi: è preselezionata la sede indicata (predefinita o del
                    FIR), l'indirizzo segue la sede scelta.</small
                  >
                </div>
              </div>

              <div class="col-12 sm:col-6">
                <div class="field">
                  <label for="counterpartName">
                    {{
                      form.get('type')?.value === 'CARICO' ? 'Cedente / Produttore' : 'Destinatario'
                    }}
                  </label>
                  <input
                    pInputText
                    formControlName="counterpartName"
                    id="counterpartName"
                    class="w-full"
                    placeholder="Denominazione"
                  />
                </div>
              </div>
              <div class="col-12 sm:col-6">
                <div class="field">
                  <label for="counterpartAddress">Indirizzo impianto / sede</label>
                  <input
                    pInputText
                    formControlName="counterpartAddress"
                    id="counterpartAddress"
                    class="w-full"
                    placeholder="Via, Comune, Provincia"
                  />
                </div>
              </div>

              <div class="col-12">
                <div class="field">
                  <label for="notes">Note</label>
                  <textarea
                    pInputTextarea
                    formControlName="notes"
                    id="notes"
                    rows="2"
                    placeholder="Annotazioni libere"
                    class="w-full mov-textarea"
                  ></textarea>
                </div>
              </div>
            </div>
          </section>

          <!-- ===== Sezione 4: Fatturazione (visibile solo con causale fatturabile) ===== -->
          <app-blocco-fatturazione
            [datiMovimento]="datiLegame()"
            [(scelta)]="sceltaLegame"
            (legameChange)="legame = $event"
            (validoChange)="bloccoFatturazioneValido = $event"
            (inAttesaChange)="bloccoInAttesa = $event"
            (statoChange)="bloccoStato = $event"
          ></app-blocco-fatturazione>
        </form>

        <ng-template pTemplate="footer">
          <p
            id="registra-senza-collegare-motivo"
            class="footer-motivo"
            role="status"
            *ngIf="senzaCollegareBloccato"
          >
            «Registra senza collegare» è disattivato: correggi prima i campi in errore nella tabella
            delle righe del blocco «Fatturazione».
          </p>
          <p-button
            label="Annulla"
            [text]="true"
            (onClick)="chiudiForm()"
            ariaLabel="Annulla e chiudi"
          ></p-button>
          <ng-container *ngIf="bloccoStato.visibile; else registraSingolo">
            <p-button
              label="Registra senza collegare"
              [outlined]="true"
              [loading]="saving()"
              [disabled]="bloccoInAttesa || senzaCollegareBloccato"
              [appAriaInterno]="false"
              [ariaDescrittoDa]="senzaCollegareBloccato ? 'registra-senza-collegare-motivo' : null"
              (onClick)="salva('PROPOSTA')"
              data-testid="registra-senza-collegare"
            ></p-button>
            <p-button
              label="Registra e conferma legame"
              icon="pi pi-check"
              [loading]="saving()"
              [disabled]="!bloccoStato.confermabile"
              (onClick)="salva('CONFERMA')"
              data-testid="registra-e-conferma"
            ></p-button>
          </ng-container>
          <ng-template #registraSingolo>
            <p-button
              label="Registra"
              icon="pi pi-check"
              [loading]="saving()"
              [disabled]="bloccoInAttesa"
              (onClick)="salva()"
              data-testid="registra"
              ariaLabel="Registra il movimento"
            ></p-button>
          </ng-template>
        </ng-template>
      </p-dialog>

      <!-- Dialog progressivo iniziale (C-W-02) ---------------------------------->
      <p-dialog
        [(visible)]="progressivoVisible"
        [header]="titoloProgressivo()"
        [modal]="true"
        [closable]="true"
        [style]="{ width: '480px', maxWidth: '95vw' }"
        (onHide)="chiudiProgressivo()"
        closeAriaLabel="Chiudi la finestra del primo numero del registro"
      >
        <form [formGroup]="progressivoForm" class="mov-form">
          <p
            *ngIf="etichettaSedeProgressivo() as sede"
            class="progressivo-sede"
            data-testid="progressivo-sede"
          >
            Il numero vale per il registro di <strong>{{ sede }}</strong
            >. L'impostazione è irreversibile.
          </p>
          <p class="progressivo-nota">
            Serve solo a chi arriva da un altro programma a metà anno: il primo movimento registrato
            qui prenderà questo numero. Si imposta una volta sola.
          </p>
          <div class="field">
            <label for="primoProgressivo"
              >Primo numero <span class="req" aria-hidden="true">*</span></label
            >
            <p-inputNumber
              appNumeroIt
              locale="it-IT"
              soloIntero
              [maxFractionDigits]="0"
              formControlName="primoProgressivo"
              inputId="primoProgressivo"
              [min]="1"
              [max]="9999999"
              [useGrouping]="false"
              ariaRequired="true"
              [styleClass]="errorProgressivo('primoProgressivo') ? 'w-full p-invalid' : 'w-full'"
              [attr.aria-invalid]="errorProgressivo('primoProgressivo') ? true : null"
              [attr.aria-describedby]="
                errorProgressivo('primoProgressivo') ? 'primo-progressivo-err' : null
              "
            ></p-inputNumber>
            <small
              *ngIf="errorProgressivo('primoProgressivo')"
              id="primo-progressivo-err"
              class="field-error"
              role="alert"
              >Indica un numero intero da 1 a 9999999.</small
            >
          </div>
          <div class="field">
            <label for="motivoProgressivo"
              >Motivo <span class="req" aria-hidden="true">*</span></label
            >
            <textarea
              id="motivoProgressivo"
              pInputTextarea
              formControlName="motivo"
              rows="3"
              maxlength="500"
              placeholder="Es. migrazione dal gestionale precedente: ultimo movimento trasmesso il n. 811"
              aria-required="true"
              [class.p-invalid]="errorProgressivo('motivo')"
              [attr.aria-invalid]="errorProgressivo('motivo') ? true : null"
              [attr.aria-describedby]="errorProgressivo('motivo') ? 'motivo-progressivo-err' : null"
            ></textarea>
            <small
              *ngIf="errorProgressivo('motivo')"
              id="motivo-progressivo-err"
              class="field-error"
              role="alert"
              >Scrivi il motivo (da 5 a 500 caratteri).</small
            >
          </div>
        </form>

        <ng-template pTemplate="footer">
          <p-button
            label="Annulla"
            [text]="true"
            (onClick)="chiudiProgressivo()"
            ariaLabel="Annulla e chiudi"
          ></p-button>
          <p-button
            label="Imposta"
            icon="pi pi-check"
            [loading]="savingProgressivo()"
            (onClick)="salvaProgressivo()"
            ariaLabel="Imposta il primo numero del registro"
          ></p-button>
        </ng-template>
      </p-dialog>

      <!-- Dettaglio del movimento con il riquadro del legame ------------------>
      <p-dialog
        [visible]="!!dettaglioMovimento"
        (visibleChange)="$event ? null : chiudiDettaglio()"
        [focusOnShow]="false"
        (onShow)="focalizzaDettaglio()"
        [modal]="true"
        [header]="dettaglioMovimento ? 'Movimento ' + numeroMovimento(dettaglioMovimento) : ''"
        [style]="{ width: '720px', maxWidth: '95vw' }"
        closeAriaLabel="Chiudi il dettaglio del movimento"
      >
        <ng-container *ngIf="dettaglioMovimento as d">
          <section class="dettaglio-mov" tabindex="-1" data-testid="registro-dettaglio">
            <strong>{{ d.type === 'CARICO' ? 'Carico' : 'Scarico' }}</strong>
            · {{ d.movementDate | date: 'dd/MM/yyyy' }} ·
            <span class="cell-mono">{{ d.cerCode }}</span> · {{ d.quantity | number: '1.0-3' }}
            {{ d.unit }} · {{ causaleLabel(d) }}
            <span *ngIf="d.counterpartName"> · {{ d.counterpartName }}</span>
          </section>
          <app-marcatura-movimento
            *ngIf="ff.has('comunicazioni')"
            [movimentoId]="d.id"
            [marcatura]="consorziMovimenti()[d.id] ?? null"
            (cambiato)="aggiornaConsorzi(d.id, $event)"
          ></app-marcatura-movimento>
          <ng-container *ngIf="ff.has('contratti')">
            <app-riquadro-legame
              [movimentoId]="d.id"
              [eTesta]="vigente(d)"
              (esitoChange)="dettaglioEsito = $event"
            ></app-riquadro-legame>
            <p
              *ngIf="dettaglioEsito === 'assente'"
              class="text-muted"
              data-testid="registro-dettaglio-senza-legame"
            >
              Questo movimento non è collegato alla fatturazione.
            </p>
          </ng-container>
        </ng-container>
      </p-dialog>

      <!-- Dialog rettifica / annullamento ------------------------------------->
      <app-correggi-movimento-dialog
        *ngIf="correzioneVisibile"
        [(visible)]="correzioneVisibile"
        (visibleChange)="$event ? null : chiudiCorrezione()"
        [modo]="correzioneModo"
        [movimento]="correzioneMovimento"
        (corretto)="onCorretto($event)"
      ></app-correggi-movimento-dialog>

      <!-- Dialog gestione causali (solo ADMIN) -------------------------------->
      <app-causali-registro-dialog
        *ngIf="causaliVisible"
        [(visible)]="causaliVisible"
      ></app-causali-registro-dialog>

      <!-- Dialog giacenze iniziali -------------------------------------------->
      <app-giacenze-iniziali-dialog
        *ngIf="giacenzeInizialiVisible"
        [(visible)]="giacenzeInizialiVisible"
        [registroId]="registroGiacenzeIniziali()"
        [sede]="etichettaSedeProgressivo()"
      ></app-giacenze-iniziali-dialog>
    </div>
  `,
  styles: [
    `
      /* Toggle Carico/Scarico nel form: due p-button (selezionato = teal pieno,
         non selezionato = outlined). Evita il SelectButton di PrimeNG, il cui
         pseudo-elemento ::before (tema Aura) copre lo sfondo del segmento
         attivo rendendolo bianco su bianco con le override globali del DS. */
      .etichetta-consorzio {
        display: inline-block;
        margin-left: var(--spacing-sm, 0.5rem);
        padding: 0 var(--spacing-sm, 0.5rem);
        border: 1px solid var(--brand-primary-dark, currentColor);
        border-radius: var(--radius-md, 0.375rem);
        background: var(--brand-primary-50, transparent);
        color: var(--text-primary, inherit);
        font-size: var(--font-size-xs, 0.75rem);
        line-height: 1.25rem;
        white-space: nowrap;
      }
      .type-toggle {
        display: flex;
        gap: var(--spacing-sm);
      }
      :host ::ng-deep .type-toggle .type-toggle__btn {
        flex: 1 1 0;
      }

      /* ─── Tabella ─────────────────────────────────────────────────────────── */
      /* Numero progressivo: mono semplice, senza pillola (la pillola teal su ogni riga era rumore). */
      .prog-badge {
        font-family: var(--font-family-mono);
        font-variant-numeric: tabular-nums;
        font-size: var(--font-size-sm);
        font-weight: var(--font-weight-medium);
        color: var(--text-primary);
        white-space: nowrap;
      }
      .causale-label {
        color: var(--text-primary);
      }
      /* Numero e occhio sulla stessa linea della prima riga delle altre celle: il bottone da 32px
         non deve alzare la cella (prima il numero finiva ~6px piu' in basso del resto). */
      .cella-prog {
        display: inline-flex;
        align-items: center;
        gap: var(--spacing-xs);
        height: 1.3125rem;
      }
      .cella-prog .p-button {
        margin: -0.4rem 0;
      }
      .waste-desc {
        display: block;
        font-size: var(--font-size-xs);
        color: var(--text-tertiary);
      }
      .num {
        font-variant-numeric: tabular-nums;
        font-weight: var(--font-weight-medium);
        color: var(--text-primary);
      }
      /* «kg» come testo normale grigio dopo la cifra: mai maiuscolo ne' maiuscoletto. */
      .unit {
        margin-left: 4px;
        font-size: var(--font-size-xs);
        font-weight: var(--font-weight-normal);
        text-transform: none;
        font-variant-caps: normal;
        color: var(--text-secondary);
      }
      /* Carico / Scarico: parola in sentence case, la freccia e' un'icona grigia (nessun colore di stato). */
      .tipo-mov {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        white-space: nowrap;
        text-transform: none;
        color: var(--text-primary);
      }
      .tipo-mov__freccia {
        font-size: var(--font-size-xs);
        color: var(--text-tertiary);
      }
      .fir-ref {
        font-size: var(--font-size-xs);
        font-weight: var(--font-weight-medium);
        background: var(--brand-primary-50);
        color: var(--brand-primary-dark);
        border: 1px solid var(--brand-primary-100);
        border-radius: var(--radius-sm);
        padding: 2px 6px;
        cursor: default;
      }
      :host ::ng-deep .stato-tag {
        white-space: nowrap;
      }
      :host ::ng-deep .stato-tag--correzione {
        margin-top: 4px;
      }
      /* Annotazioni non più vigenti: restano leggibili ma attenuate. */
      .riga-non-vigente > td {
        opacity: 0.6;
      }
      .azioni-col {
        white-space: nowrap;
        text-align: right;
      }
      /* Telefono (pattern lista-telefono): ogni movimento e' una scheda a due colonne. Numero (e
         spunta RENTRI) in alto, tipo e quantita', CER e data, poi causale, controparte, sede, FIR,
         stato, RENTRI e correzioni a tutta riga. Le celle vuote (controparte, FIR) si nascondono.
         Righe senza gap: quelle non occupate non devono lasciare vuoti. */
      @media (max-width: 640px) {
        :host ::ng-deep .p-datatable.lista-telefono .p-datatable-table {
          min-width: 0 !important;
        }
        :host ::ng-deep .p-datatable.lista-telefono .p-datatable-tbody > tr {
          row-gap: 0;
        }
        :host ::ng-deep .p-datatable.lista-telefono .p-datatable-tbody > tr > td {
          padding-top: var(--spacing-xs);
        }
        :host ::ng-deep .p-datatable.lista-telefono .p-datatable-tbody > tr > td.c-prog {
          grid-column: 1;
          grid-row: 1;
          padding-top: 0;
        }
        :host ::ng-deep .p-datatable.lista-telefono .p-datatable-tbody > tr > td.c-sel {
          grid-column: 2;
          grid-row: 1;
          justify-self: end;
          padding-top: 0;
        }
        :host ::ng-deep .p-datatable.lista-telefono .p-datatable-tbody > tr > td.c-sel input {
          width: 1.5rem;
          height: 1.5rem;
          margin: 0.625rem;
        }
        :host ::ng-deep .p-datatable.lista-telefono .p-datatable-tbody > tr > td.c-tipo {
          grid-column: 1;
          grid-row: 2;
        }
        :host ::ng-deep .p-datatable.lista-telefono .p-datatable-tbody > tr > td.c-qta {
          grid-column: 2;
          grid-row: 2;
          justify-self: end;
        }
        :host ::ng-deep .p-datatable.lista-telefono .p-datatable-tbody > tr > td.c-cer {
          grid-column: 1;
          grid-row: 3;
          font-size: var(--font-size-sm);
          color: var(--text-tertiary);
        }
        :host ::ng-deep .p-datatable.lista-telefono .p-datatable-tbody > tr > td.c-data {
          grid-column: 2;
          grid-row: 3;
          justify-self: end;
          font-size: var(--font-size-sm);
          color: var(--text-tertiary);
        }
        :host ::ng-deep .p-datatable.lista-telefono .p-datatable-tbody > tr > td.c-causale {
          grid-column: 1 / -1;
          grid-row: 4;
        }
        :host ::ng-deep .p-datatable.lista-telefono .p-datatable-tbody > tr > td.c-contr {
          grid-column: 1 / -1;
          grid-row: 5;
          font-size: var(--font-size-sm);
        }
        :host ::ng-deep .p-datatable.lista-telefono .p-datatable-tbody > tr > td.c-sede {
          grid-column: 1 / -1;
          grid-row: 6;
          font-size: var(--font-size-sm);
          color: var(--text-tertiary);
        }
        :host ::ng-deep .p-datatable.lista-telefono .p-datatable-tbody > tr > td.c-fir {
          grid-column: 1 / -1;
          grid-row: 7;
        }
        :host ::ng-deep .p-datatable.lista-telefono .p-datatable-tbody > tr > td.c-stato {
          grid-column: 1 / -1;
          grid-row: 8;
        }
        :host ::ng-deep .p-datatable.lista-telefono .p-datatable-tbody > tr > td.c-rentri {
          grid-column: 1 / -1;
          grid-row: 9;
        }
        :host ::ng-deep .p-datatable.lista-telefono .p-datatable-tbody > tr > td.azioni-col {
          grid-column: 1 / -1;
          grid-row: 10;
          justify-self: stretch;
          text-align: left;
        }
        td.azioni-col .azioni-stack {
          flex-direction: row;
          flex-wrap: wrap;
          align-items: center;
        }
        .cella-prog {
          height: auto;
        }
        .cella-prog .p-button {
          margin: 0;
        }
        :host ::ng-deep .p-datatable.lista-telefono td.c-prog .p-button {
          min-width: 44px;
          height: 44px;
        }
      }
      /* Rettifica e Annulla impilati: la colonna dimezza la larghezza. */
      .azioni-stack {
        display: flex;
        flex-direction: column;
        align-items: flex-end;
      }
      .esito-verifica {
        display: flex;
        align-items: center;
        gap: var(--spacing-sm);
        padding: var(--spacing-sm) var(--spacing-base);
        margin-bottom: var(--spacing-base);
        border: 1px solid var(--brand-primary-100);
        background: var(--brand-primary-50);
        color: var(--brand-primary-dark);
        border-radius: var(--radius-md);
        font-size: var(--font-size-sm);
      }
      .esito-verifica--errore {
        border-color: var(--color-danger);
        background: var(--color-danger-bg);
        color: var(--color-danger);
      }
      .text-muted {
        color: var(--text-tertiary);
      }

      /* ─── Form dialog ─────────────────────────────────────────────────────── */
      .mov-form {
        display: flex;
        flex-direction: column;
        gap: var(--spacing-lg);
      }
      .form-legend {
        margin: 0;
        font-size: var(--font-size-xs);
        color: var(--text-tertiary);
      }
      .form-legend .req {
        color: var(--color-danger);
        font-weight: var(--font-weight-bold);
      }
      .progressivo-nota {
        margin: 0;
        font-size: var(--font-size-sm);
        color: var(--text-secondary);
        line-height: 1.5;
      }
      .form-section {
        display: flex;
        flex-direction: column;
        gap: var(--spacing-base);
      }
      .form-section__title {
        margin: 0;
        font-family: var(--font-display);
        font-size: var(--font-size-sm);
        font-weight: var(--font-weight-semibold);
        color: var(--text-secondary);
      }
      .form-divider {
        border: 0;
        border-top: 1px solid var(--surface-border);
        margin: 0;
      }
      /* Griglia PrimeFlex: annulla il gutter negativo di default per allineare
         i campi al titolo di sezione. */
      .mov-form .grid {
        margin: 0 calc(-1 * var(--spacing-sm));
      }

      .field {
        display: flex;
        flex-direction: column;
        gap: var(--spacing-sm);
      }
      .field > label {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        font-size: var(--font-size-sm);
        font-weight: var(--font-weight-medium);
        color: var(--text-secondary);
      }
      .req {
        color: var(--color-danger);
        font-weight: var(--font-weight-bold);
      }
      .field-hint {
        font-size: var(--font-size-xs);
        color: var(--text-tertiary);
        line-height: 1.3;
      }
      .field-error {
        font-size: var(--font-size-xs);
        font-weight: var(--font-weight-medium);
        color: var(--color-danger);
        line-height: 1.3;
      }
      .input-error,
      .input-error:enabled:focus {
        border-color: var(--color-danger) !important;
        box-shadow: 0 0 0 1px var(--color-danger) !important;
      }
      .field-norm {
        font-size: var(--font-size-sm);
        color: var(--text-tertiary);
        cursor: help;
      }
      .mov-textarea {
        min-height: 64px;
        resize: vertical;
      }

      /* ─── Autocomplete FIR / Produttore ───────────────────────────────────── */
      .fir-opt {
        display: flex;
        flex-direction: column;
        gap: 2px;
        line-height: 1.3;
        min-width: 0;
      }
      .fir-opt__num {
        font-family: var(--font-family-mono);
        font-variant-numeric: tabular-nums;
        font-weight: var(--font-weight-semibold);
        color: var(--text-primary);
      }
      .fir-opt__parti {
        font-size: var(--font-size-sm);
        color: var(--text-secondary);
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .fir-opt__rifiuto {
        font-size: var(--font-size-xs);
        color: var(--text-tertiary);
      }
      .prod-opt {
        display: flex;
        flex-direction: column;
        gap: 0;
        line-height: 1.3;
        min-width: 0;
      }
      .prod-opt__nome {
        font-weight: var(--font-weight-medium);
        color: var(--text-primary);
      }
      .prod-opt__piva {
        font-size: var(--font-size-xs);
        color: var(--text-tertiary);
        font-variant-numeric: tabular-nums;
      }
      .fir-empty {
        padding: var(--spacing-sm) var(--spacing-base);
        font-size: var(--font-size-sm);
        color: var(--text-tertiary);
      }
      .ruolo-hint {
        display: flex;
        align-items: flex-start;
        gap: var(--spacing-sm);
        padding: var(--spacing-sm) var(--spacing-base);
        background: var(--brand-primary-50);
        border: 1px solid var(--brand-primary-100);
        border-radius: var(--radius-md);
        font-size: var(--font-size-sm);
        color: var(--brand-primary-dark);
      }
      .ruolo-hint i {
        margin-top: 2px;
      }
      :host ::ng-deep .p-autocomplete {
        width: 100%;
      }
      :host ::ng-deep .p-autocomplete .p-inputtext {
        width: 100%;
      }

      .avvertimento-ritardo {
        display: flex;
        align-items: flex-start;
        gap: var(--spacing-sm);
        padding: var(--spacing-sm) var(--spacing-base);
        background: var(--color-warning-bg);
        border: 1px solid var(--color-warning);
        border-radius: var(--radius-md);
        font-size: var(--font-size-sm);
        color: var(--color-warning);
      }
      .avvertimento-ritardo i {
        margin-top: 2px;
      }

      .w-full {
        width: 100%;
      }
    `,
  ],
})
export class RegistroComponent implements OnInit {
  private readonly registroService = inject(RegistroService)
  private readonly causali = inject(CausaliRegistroService)
  private readonly destroyRef = inject(DestroyRef)
  private readonly toast = inject(ToastService)
  private readonly fb = inject(FormBuilder)
  private readonly datePipe = inject(DatePipe)
  private readonly exportService = inject(ExportService)
  private readonly auth = inject(AuthService)
  protected readonly ff = inject(FeatureFlagsService)
  private readonly tenantContext = inject(AdminTenantContextService)
  private readonly company = inject(CompanyService)
  private readonly firService = inject(FirService)
  private readonly registryService = inject(RegistryService)

  // ─── Stato ────────────────────────────────────────────────────────────────

  readonly movimenti = signal<Movimento[]>([])
  /** Consorzi dei movimenti della pagina (modulo `comunicazioni`), per l'etichetta nella riga. */
  readonly consorziMovimenti = signal<Record<string, MarcaturaMovimento>>({})
  private readonly injector = inject(Injector)
  readonly paginazione = signal({ total: 0, page: 1, limit: 20, totalPages: 0 })
  readonly loading = signal(false)
  readonly saving = signal(false)

  // ─── Blocco «Fatturazione» (4.3c) ─────────────────────────────────────────

  /** Dati del movimento per la proposta di legame; null finché il form è incompleto. */
  private readonly datiForm = signal<DatiMovimentoLegame | null>(null)
  /**
   * Come `datiForm`, ma null se l'API dice che la causale scelta non è fatturabile: la proposta
   * non si chiede nemmeno. Una causale che l'API non descrive resta «forse fatturabile».
   */
  readonly datiLegame = computed<DatiMovimentoLegame | null>(() => {
    const dati = this.datiForm()
    const o = this.opzioniApi()
    if (!dati || !o || o.tipo !== dati.type) return dati
    const causale = o.causali.find(c => c.codice === dati.causale)
    return causale?.fatturabile === false ? null : dati
  })
  /** Contratto ed elenco scelti dall'utente nel blocco. */
  sceltaLegame: SceltaLegame | null = null
  /** Blocco `legame` da inviare con la registrazione (null = nessuno). */
  legame: DatiLegameRegistrazione | null = null
  /** Falso se un campo del blocco è in errore: la registrazione aspetta. */
  bloccoFatturazioneValido = true

  /**
   * Un campo della tabella delle righe e' in errore: anche «Registra senza collegare» manderebbe
   * valori diversi da quelli che l'utente vede. Il pulsante si disattiva e dice perche'.
   */
  get senzaCollegareBloccato(): boolean {
    return this.bloccoStato.visibile && !!this.legame && !this.bloccoFatturazioneValido
  }
  /** Vero mentre il blocco aggiorna la proposta: il `legame` emesso sarebbe superato. */
  bloccoInAttesa = false
  /** Blocco visibile e conferma possibile: decidono i pulsanti del footer. */
  bloccoStato: StatoBlocco = { visibile: false, confermabile: false }
  private firIdLegame: string | null = null
  private sottoscrizioneDatiLegame: Subscription | null = null
  private sottoscrizioneConsorzi: Subscription | null = null
  readonly exporting = signal(false)
  readonly error = signal<string | null>(null)

  formVisible = false
  filtroTipo: TipoMovimento | null = null
  filtroCer = ''
  filtroDal: Date | null = null
  filtroAl: Date | null = null
  /** Filtri dell'elenco a schermo: sono quelli che l'export usa. */
  private filtriApplicati: Omit<
    Parameters<RegistroService['listaCompleta']>[0] & object,
    'page' | 'limit'
  > = {}

  // ─── Collegamento FIR / anagrafica (autocomplete) ──────────────────────────

  /** Opzione FIR attualmente selezionata nell'autocomplete (null se nessuna). */
  selectedFir: FirOption | null = null
  /** Suggerimenti mostrati nel menu FIR (filtrati client-side sul catalogo). */
  firSuggestions: FirOption[] = []
  /** Opzione produttore selezionata (o testo digitato) nell'autocomplete controparte. */
  selectedProduttore: Produttore | string | null = null
  /**
   * Sede della controparte scelta dall'anagrafica o dal FIR (D5), con i testi compilati dalla scelta.
   * Campo del componente, non un controllo del form: niente `valueChanges` (un `patchValue` emette per
   * ogni controllo e l'ordine delle chiavi azzererebbe la sede appena scelta). Alla registrazione
   * `sedeControparteDaInviare` la manda solo se nome e indirizzo non sono stati modificati a mano.
   */
  private sceltaControparte: SceltaControparte | null = null

  /** Sedi attive della ditta controparte, solo se ne ha piu' di una (il selettore compare allora). */
  private sceltaControparteDittaId: string | null = null
  readonly sediControparte = signal<SedeDitta[]>([])
  /** Sede della controparte mostrata nel selettore (segue `sceltaControparte`). */
  readonly sedeControparteSelezionata = signal<string | null>(null)
  /** Tutte le sedi della ditta, anche disattivate: servono a mostrare una sede ricordata e chiusa. */
  private readonly sediControparteTutte = signal<SedeDitta[]>([])
  readonly sediControparteOptions = computed(() => {
    const etichetta = (s: SedeDitta, nota: string) =>
      [s.denominazione, indirizzoDaSede(s)].filter(Boolean).join(' — ') + nota
    const opzioni = this.sediControparte().map(s => ({
      value: s.id,
      label: etichetta(s, s.principale ? ' (principale)' : ''),
    }))
    // sede ricordata (FIR o movimento) ma disattivata: voce selezionata, non un placeholder
    const scelta = this.sedeControparteSelezionata()
    const chiusa = this.sediControparteTutte().find(s => s.id === scelta && !s.attiva)
    if (chiusa) opzioni.push({ value: chiusa.id, label: etichetta(chiusa, ' (disattivata)') })
    return opzioni
  })
  /** Suggerimenti produttori (filtrati client-side sull'anagrafica del tenant). */
  produttoreSuggestions: Produttore[] = []

  /** Messaggio informativo sul ruolo determinato per la società attiva. */
  readonly ruoloHint = signal<string | null>(null)

  /** Cache in memoria dei FIR del tenant (caricata all'apertura del form). */
  private tuttiFir: FIR[] = []
  /** Il selettore FIR non mostra tutti i risultati: invita a restringere la ricerca. */
  readonly firTroncati = signal(false)
  private altriFir = false
  /** Testo cercato nel selettore FIR: `switchMap` scarta le risposte di un testo superato. */
  private readonly ricercaFir$ = new Subject<string>()
  private ascoltoRicercaFir: Subscription | null = null
  /** Cache in memoria dei produttori del tenant. */
  private tuttiProduttori: Produttore[] = []
  /** FIR attualmente collegato (per ricalcolare la controparte al cambio tipo). */
  private firCollegato: FIR | null = null

  /**
   * Limite massimo del campo «Data operazione»: la FINE del giorno di oggi, non l'istante in cui il
   * componente e' stato creato. PrimeNG confronta il valore con `maxDate` come istante: il form si
   * apre con `new Date()` (piu' recente di un limite fissato prima) e il campo restava vuoto, senza
   * data e quindi senza il blocco «Fatturazione». Si ricalcola a ogni apertura del form (mezzanotte).
   */
  oggi = fineGiornata(new Date())

  /** Voci del menu di export (allineate al pattern del FIR). */
  readonly exportMenuItems: MenuItem[] = [
    { label: 'Esporta PDF', icon: 'pi pi-file-pdf', command: () => this.esportaPdf() },
    { label: 'Esporta Excel', icon: 'pi pi-file-excel', command: () => this.esportaExcel() },
  ]

  // ─── Form ─────────────────────────────────────────────────────────────────

  form!: FormGroup

  // ─── Opzioni dropdown ────────────────────────────────────────────────────

  readonly tipoOptions: DropdownOption<TipoMovimento | null>[] = [
    { label: 'Tutti', value: null },
    { label: 'Carico', value: 'CARICO' },
    { label: 'Scarico', value: 'SCARICO' },
  ]

  /**
   * Signal reattivo che rispecchia il valore del controllo "type" nel form.
   * Necessario perché computed() non traccia le proprietà di un FormControl
   * (non sono signal): senza questo, causaliOptions/formTitolo e lo stato attivo
   * del toggle Carico/Scarico non si aggiornerebbero al cambio di tipo.
   */
  readonly tipoCorrente = signal<TipoMovimento>('CARICO')

  /** Opzioni arrivate dall'API per un tipo e un giorno (assenti finché non arrivano). */
  private readonly opzioniApi = signal<{
    tipo: TipoMovimento
    giorno: string
    causali: OpzioneCausaleApi[]
  } | null>(null)

  /** Spiega perché la causale è stata azzerata dopo un cambio di data. */
  readonly messaggioCausale = signal<string | null>(null)

  /** Causali del tipo e della data del form, dall'API: mai quelle di un altro tipo. */
  readonly causaliOptions = computed<DropdownOption<string>[]>(() => {
    const o = this.opzioniApi()
    return o && o.tipo === this.tipoCorrente() ? opzioniCausali(o.causali) : []
  })

  private readonly ricaricaOpzioni = new Subject<{ tipo: TipoMovimento; giorno: string }>()
  private sottoscrizioneOpzioni: Subscription | null = null
  private sottoscrizioneProposta: Subscription | null = null

  readonly statiFisiciOptions = STATI_FISICI.map(s => ({ label: s, value: s }))

  readonly formTitolo = computed(() =>
    this.tipoCorrente() === 'SCARICO' ? 'Registra scarico' : 'Registra carico'
  )

  // ─── Avvertimento ritardo ────────────────────────────────────────────────

  readonly ritardoGgCalcolati = computed(() => {
    const mov = this.form?.get('movementDate')?.value as Date | null
    // La registrazione avviene alla conferma: il ritardo si misura rispetto a oggi,
    // in giorni di calendario italiani come fa il backend.
    if (!mov) return 0
    return giorniDiRitardo(mov)
  })

  readonly ritardoGgCalcolato = computed(() => this.ritardoGgCalcolati())

  readonly ritardoAvvertimento = computed(() => this.ritardoGgCalcolati() > 14)

  // ─── Lifecycle ───────────────────────────────────────────────────────────

  ngOnInit(): void {
    this.initForm()
    this.ricarica()
    this.caricaRegistri()
    // Identità della società attiva: serve all'auto-tipo carico/scarico dal FIR.
    this.company.loadActiveCompany().subscribe()
  }

  // ─── Form ─────────────────────────────────────────────────────────────────

  initForm(): void {
    this.form = this.fb.group({
      registroId: [null as string | null],
      type: ['CARICO', Validators.required],
      movementDate: [new Date(), Validators.required],
      // Sola lettura: mostra la data di oggi, il server assegna quella vera alla conferma.
      registrationDate: [{ value: new Date(), disabled: true }],
      causale: [null, Validators.required],
      cerCode: ['', [Validators.required, Validators.maxLength(10)]],
      wasteDescription: [''],
      quantity: [null, [Validators.required, Validators.min(0.01)]],
      unit: ['KG'],
      wastePhysicalState: [null],
      wasteHazardClasses: [''],
      operationCode: [''],
      counterpartName: [''],
      counterpartAddress: [''],
      firId: [''],
      notes: [''],
    })
    this.avviaOpzioniCausali()
    this.avviaDatiLegame()
  }

  /** Il blocco «Fatturazione» chiede la proposta a ogni cambio dei campi che la determinano. */
  private avviaDatiLegame(): void {
    this.sottoscrizioneDatiLegame?.unsubscribe()
    this.sottoscrizioneDatiLegame = this.form.valueChanges
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe(() => {
        const dati = this.costruisciDatiLegame()
        // Un altro FIR può avere un altro cliente: la scelta di contratto ed elenco non vale più.
        const firId = dati?.firId ?? null
        if (firId !== this.firIdLegame && dati) this.sceltaLegame = null
        this.firIdLegame = dati ? firId : this.firIdLegame
        this.datiForm.set(dati)
      })
    this.datiForm.set(this.costruisciDatiLegame())
  }

  /** Solo con i campi obbligatori compilati e la quantità positiva: prima non c'è nulla da proporre. */
  private costruisciDatiLegame(): DatiMovimentoLegame | null {
    const v = this.form.getRawValue() as Record<string, unknown>
    const cer = typeof v['cerCode'] === 'string' ? v['cerCode'].trim() : ''
    const quantita = v['quantity']
    const data = v['movementDate']
    if (
      !v['type'] ||
      !v['causale'] ||
      !cer ||
      !(data instanceof Date) ||
      typeof quantita !== 'number' ||
      !(quantita > 0)
    ) {
      return null
    }
    return {
      causale: v['causale'] as string,
      type: v['type'] as TipoMovimento,
      cerCode: cer,
      movementDate: giornoLocale(data),
      unit: (v['unit'] as string) || 'KG',
      quantity: String(quantita),
      ...(v['firId'] ? { firId: v['firId'] as string } : {}),
    }
  }

  /**
   * Le opzioni delle causali si caricano con `switchMap` sulle modifiche di tipo e di data (il
   * giorno, non la `Date`: nessuna richiesta per ogni tasto e nessuno spostamento di fuso). Se
   * dopo un cambio di data la causale scelta non è più fra le opzioni, si azzera con un messaggio.
   */
  private avviaOpzioniCausali(): void {
    this.sottoscrizioneOpzioni?.unsubscribe()
    const tipo = this.form.get('type')!
    const data = this.form.get('movementDate')!
    const chiavi$ = combineLatest([
      tipo.valueChanges.pipe(startWith(tipo.value as TipoMovimento)),
      data.valueChanges.pipe(startWith(data.value as Date | null)),
    ]).pipe(
      // tipo e data cambiano in sequenza (anche con un reset): una sola richiesta
      auditTime(0),
      map(([t, d]) =>
        d instanceof Date && !isNaN(d.getTime())
          ? { tipo: t as TipoMovimento, giorno: giornoLocale(d) }
          : null
      ),
      filter((k): k is { tipo: TipoMovimento; giorno: string } => k !== null),
      distinctUntilChanged((a, b) => a.tipo === b.tipo && a.giorno === b.giorno)
    )
    this.sottoscrizioneOpzioni = merge(chiavi$, this.ricaricaOpzioni)
      .pipe(
        switchMap(k =>
          this.causali.opzioni(k.tipo, k.giorno).pipe(
            map(causali => ({ ...k, causali })),
            catchError(() => {
              this.toast.error('Impossibile caricare le causali: riprova fra poco.')
              return EMPTY
            })
          )
        ),
        takeUntilDestroyed(this.destroyRef)
      )
      .subscribe(o => {
        const precedente = this.opzioniApi()
        this.opzioniApi.set(o)
        const ctrl = this.form.get('causale')
        const scelta = ctrl?.value as string | null
        if (scelta && !causaleSelezionabile(o.causali, scelta)) {
          ctrl?.reset(null)
          // al cambio di tipo la causale si azzera comunque (`onTipoChange`): il messaggio
          // serve solo quando a far decadere la scelta è stata la data
          this.messaggioCausale.set(
            precedente && precedente.tipo === o.tipo ? MESSAGGIO_CAUSALE_NON_VALIDA : null
          )
        } else {
          this.messaggioCausale.set(null)
        }
      })
  }

  private ripristinaForm: (() => void) | null = null

  apriForm(): void {
    this.ripristinaForm = catturaFocus('registro-nuovo')
    this.oggi = fineGiornata(new Date())
    // opzioni fresche a ogni apertura: il catalogo può essere cambiato nel frattempo
    this.causali.invalida()
    this.messaggioCausale.set(null)
    this.tipoCorrente.set('CARICO')
    this.form.reset({
      type: 'CARICO',
      movementDate: new Date(),
      registrationDate: new Date(),
      causale: null,
      unit: 'KG',
    })
    // la chiave dopo il reset puo' essere uguale all'ultima vista (distinctUntilChanged) e il
    // catalogo e' stato invalidato: la rilettura va chiesta esplicitamente
    this.ricaricaOpzioni.next({ tipo: 'CARICO', giorno: giornoLocale(new Date()) })
    this.sottoscrizioneProposta?.unsubscribe()
    this.sottoscrizioneProposta = null
    this.sceltaLegame = null
    this.legame = null
    this.bloccoFatturazioneValido = true
    this.bloccoInAttesa = false
    this.bloccoStato = { visibile: false, confermabile: false }
    this.firIdLegame = null
    this.sedeBloccataDaFir.set(false)
    this.form.get('registroId')?.enable({ emitEvent: false })
    this.applicaRegistroAlForm(true)
    // Azzera lo stato del collegamento FIR / anagrafica.
    this.selectedFir = null
    this.selectedProduttore = null
    this.sceltaControparte = null
    this.azzeraSediControparte()
    this.firCollegato = null
    this.ruoloHint.set(null)
    // Precarica i cataloghi per gli autocomplete (best-effort, non bloccante).
    this.caricaFir()
    this.caricaProduttori()
    this.company.loadActiveCompany().subscribe()
    this.formVisible = true
  }

  /**
   * Con più sedi la sede è obbligatoria e si precompila: la sede filtrata (se attiva), altrimenti
   * il predefinito; se non c'è, si deve scegliere. Con `precompila` false non tocca un valore già scelto.
   */
  private applicaRegistroAlForm(precompila: boolean): void {
    const regCtrl = this.form.get('registroId')
    if (!regCtrl) return
    regCtrl.setValidators(this.piuRegistri() ? [Validators.required] : [])
    if (!this.piuRegistri()) regCtrl.setValue(null)
    else if (precompila || !regCtrl.value) {
      const filtrato = this.registri().find(r => r.id === this.filtroRegistro && r.attivo)
      regCtrl.setValue(filtrato?.id ?? registroPredefinito(this.registri()) ?? null)
    }
    regCtrl.updateValueAndValidity()
  }

  chiudiForm(): void {
    this.formVisible = false
    this.sceltaControparte = null
    this.azzeraSediControparte()
    this.ripristinaForm?.()
    this.ripristinaForm = null
  }

  /** Imposta il tipo movimento dal toggle Carico/Scarico e aggiorna lo stato. */
  setTipo(tipo: TipoMovimento): void {
    this.form.get('type')?.setValue(tipo)
    this.onTipoChange()
  }

  onTipoChange(): void {
    // Aggiorna il signal reattivo (per causaliOptions/formTitolo/toggle) e azzera
    // la causale perché il set valido è diverso tra CARICO e SCARICO.
    const tipo: TipoMovimento = this.form?.get('type')?.value ?? 'CARICO'
    this.tipoCorrente.set(tipo)
    this.form.get('causale')?.reset(null)
    this.messaggioCausale.set(null)
    // Se è collegato un FIR, controparte e quantità dipendono dalla direzione: per un
    // CARICO la controparte è il produttore/cedente, per uno SCARICO il destinatario; la
    // quantità è il peso a destino solo per il carico del destinatario (C-W-01).
    if (this.firCollegato) {
      this.applicaControparteDaFir(this.firCollegato, tipo)
      const q = quantitaDaFir(this.firCollegato, tipo, this.determinaRuolo(this.firCollegato))
      this.form.patchValue({ quantity: q.quantita, unit: q.unita })
    }
  }

  // ─── Collegamento FIR (autocomplete ricercabile + auto-compilazione) ────────

  /** Carica (una volta) i FIR del tenant per l'autocomplete. */
  private caricaFir(): void {
    if (this.tuttiFir.length > 0) return
    this.firService.getFIRList(1, 200).subscribe({
      next: res => {
        this.tuttiFir = (res.items ?? []).filter(firCollegabileNelRegistro)
        this.altriFir = res.total > (res.items?.length ?? 0)
      },
      error: () => {
        this.tuttiFir = []
        this.altriFir = false
      },
    })
  }

  /** Carica (una volta) i produttori del tenant per l'autocomplete controparte. */
  private caricaProduttori(): void {
    if (this.tuttiProduttori.length > 0) return
    this.registryService.getProduttori(1, 1000).subscribe({
      next: res => {
        this.tuttiProduttori = res.items ?? []
      },
      error: () => {
        this.tuttiProduttori = []
      },
    })
  }

  /**
   * Senza testo mostra i FIR in cache (la prima pagina); con un testo cerca sul server, che vede
   * tutti i formulari e non solo i primi 200.
   */
  cercaFir(event: AutoCompleteCompleteEvent): void {
    if (!this.ascoltoRicercaFir) {
      this.ascoltoRicercaFir = this.ricercaFir$
        .pipe(
          switchMap(q =>
            q
              ? this.firService.getFIRList(1, 200, undefined, q).pipe(
                  map(res => ({
                    trovati: (res.items ?? []).filter(firCollegabileNelRegistro),
                    altri: res.total > (res.items?.length ?? 0),
                  })),
                  catchError((err: { status?: number }) => {
                    this.toast.error(
                      err?.status === 429
                        ? 'Troppe ricerche ravvicinate: riprova fra poco.'
                        : 'Ricerca dei formulari non riuscita: riprova.'
                    )
                    return of(null)
                  })
                )
              : of({ trovati: this.tuttiFir, altri: this.altriFir })
          ),
          takeUntilDestroyed(this.destroyRef)
        )
        .subscribe(esito => {
          // Ricerca fallita: restano i risultati di prima; l'array nuovo ferma il caricamento.
          if (!esito) {
            this.firSuggestions = [...this.firSuggestions]
            return
          }
          this.firTroncati.set(esito.altri || esito.trovati.length > FIR_SUGGERITI_MASSIMI)
          this.firSuggestions = esito.trovati
            .slice(0, FIR_SUGGERITI_MASSIMI)
            .map(fir => ({ fir, label: this.firLabel(fir) }))
        })
    }
    this.ricercaFir$.next((event.query || '').trim())
  }

  /** Filtra i produttori in cache in base alla query digitata. */
  cercaProduttore(event: AutoCompleteCompleteEvent): void {
    const q = (event.query || '').trim().toLowerCase()
    if (!q) {
      this.produttoreSuggestions = this.tuttiProduttori.slice(0, 50)
      return
    }
    this.produttoreSuggestions = this.tuttiProduttori
      .filter(
        p =>
          p.ragioneSociale.toLowerCase().includes(q) ||
          (p.partitaIVA ?? '').toLowerCase().includes(q)
      )
      .slice(0, 50)
  }

  /** Selezione di un FIR: imposta tipo/causale (se determinabile) e auto-compila. */
  onFirSelect(event: AutoCompleteSelectEvent): void {
    const fir = (event.value as FirOption)?.fir
    if (!fir) return
    this.firCollegato = fir
    this.bloccaSedeSeFir()

    // Determina il ruolo della società attiva rispetto alle parti del FIR.
    const ruolo = this.determinaRuolo(fir)
    let tipo: TipoMovimento = this.form.get('type')?.value ?? 'CARICO'
    if (ruolo === 'PRODUTTORE') tipo = 'SCARICO'
    else if (ruolo === 'DESTINATARIO') tipo = 'CARICO'

    this.form.get('type')?.setValue(tipo)
    this.tipoCorrente.set(tipo)

    // Causale di default solo con il ruolo riconosciuto (Decisione 13): altrimenti il
    // campo resta com'è e, se vuoto, la sceglie l'utente (è obbligatorio). Si applica più
    // sotto, dopo che sono arrivate le opzioni del tipo e della data del FIR.
    const causaleDefault = causalePredefinitaDaFir(tipo, ruolo)

    // Data dell'operazione solo se WasteFlow la conosce davvero e non è nel futuro;
    // altrimenti resta quella del form e il suggerimento spiega dove trovarla.
    const esito = dataOperazioneDaFir(fir, tipo)
    let suggerimentoData: string | null = esito.suggerimento
    if (esito.data) {
      if (this.giornoLocale(esito.data) > this.giornoLocale(new Date())) {
        suggerimentoData =
          'La data del FIR è successiva a oggi: inserisci la data effettiva dell’operazione.'
      } else {
        this.form.get('movementDate')?.setValue(esito.data)
      }
    }

    // Auto-compilazione dei dati del rifiuto dal FIR (campi modificabili). La quantità
    // dipende dal verso: il carico del destinatario prende il peso verificato a destino.
    const r = fir.rifiuto
    const q = quantitaDaFir(fir, tipo, ruolo)
    this.form.patchValue({
      firId: fir.id,
      cerCode: r.cerCode,
      quantity: q.quantita,
      unit: q.unita,
      wasteDescription: r.descrizione ?? '',
      wastePhysicalState: this.matchStatoFisico(r.statoFisico),
      wasteHazardClasses: r.caratteristichePericolo ?? '',
      operationCode: r.codiceOperazione ?? '',
    })

    // Controparte in base alla direzione del movimento.
    this.applicaControparteDaFir(fir, tipo)

    this.proponiCausaleDaFir(causaleDefault, tipo)

    // Hint sul ruolo determinato, seguito dagli eventuali suggerimenti su data e quantità.
    let hint: string
    if (ruolo === 'PRODUTTORE') {
      hint = 'La società attiva risulta PRODUTTORE del FIR: movimento impostato come SCARICO.'
    } else if (ruolo === 'DESTINATARIO') {
      hint = 'La società attiva risulta DESTINATARIO del FIR: movimento impostato come CARICO.'
    } else {
      hint =
        'Ruolo della società non determinabile dal FIR: verifica il tipo (carico/scarico) ' +
        'e scegli la causale. I dati del rifiuto sono stati comunque precompilati.'
    }
    this.ruoloHint.set([hint, suggerimentoData, q.suggerimento].filter(Boolean).join(' '))
  }

  /**
   * M7. La causale proposta dal FIR si applica solo quando le opzioni del tipo e della data
   * del form (già quelli del FIR) sono arrivate e la contengono: prima non si imposta nulla
   * (un caricamento lento non deve cancellare né saltare la proposta), e se la causale è
   * disattivata o non valida a quella data non c'è proposta e si sceglie a mano.
   */
  private proponiCausaleDaFir(codice: string | null, tipo: TipoMovimento): void {
    this.sottoscrizioneProposta?.unsubscribe()
    this.sottoscrizioneProposta = null
    if (!codice) return
    const data = this.form.get('movementDate')?.value as Date | null
    if (!(data instanceof Date) || isNaN(data.getTime())) return
    const giorno = giornoLocale(data)
    const ctrl = this.form.get('causale')
    const valorePrima = (ctrl?.value ?? null) as string | null
    this.sottoscrizioneProposta = this.causali
      .opzioni(tipo, giorno)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: righe => {
          const corrente = this.form.get('movementDate')?.value as Date | null
          const ancoraQuesto =
            this.form.get('type')?.value === tipo &&
            corrente instanceof Date &&
            giornoLocale(corrente) === giorno
          if (!ancoraQuesto) return
          if (!causaleSelezionabile(righe, codice)) {
            this.ruoloHint.update(h =>
              [
                h,
                'La causale prevista per questo FIR non è disponibile alla data indicata: scegli la causale.',
              ]
                .filter(Boolean)
                .join(' ')
            )
            return
          }
          // se nel frattempo l'utente ha scelto un'altra causale, la sua scelta vince
          const attuale = (ctrl?.value ?? null) as string | null
          if (attuale === null || attuale === valorePrima) ctrl?.setValue(codice)
        },
        error: () => {
          // il messaggio di errore lo mostra già il caricamento delle opzioni del form
        },
      })
  }

  /** Giorno di calendario locale ('AAAA-MM-GG'), come lo invia `toIsoDate` al backend. */
  private giornoLocale(d: Date): string {
    return giornoLocale(d)
  }

  /** D10: un FIR si ricopia solo nel registro della sede principale; senza principale la scelta resta libera. */
  readonly sedeBloccataDaFir = signal(false)

  private bloccaSedeSeFir(): void {
    const principale = this.registri().find(r => r.principale)
    if (!this.piuRegistri() || !principale) return
    const ctrl = this.form.get('registroId')
    ctrl?.setValue(principale.id)
    ctrl?.disable({ emitEvent: false })
    this.sedeBloccataDaFir.set(true)
  }

  /** Rimozione del FIR collegato: azzera il riferimento e l'hint. */
  onFirClear(): void {
    this.selectedFir = null
    this.firCollegato = null
    this.sedeBloccataDaFir.set(false)
    this.form.get('registroId')?.enable({ emitEvent: false })
    this.ruoloHint.set(null)
    this.form.get('firId')?.setValue('')
  }

  /**
   * Selezione di un produttore dall'anagrafica: compila i campi controparte. Con piu' sedi carica
   * l'elenco per il selettore. Ordine della sede: scelta esplicita > sede del FIR > predefinita.
   */
  onProduttoreSelect(event: AutoCompleteSelectEvent): void {
    const p = event.value as Produttore
    if (!p) return
    const nome = p.ragioneSociale
    const indirizzo = this.indirizzoProduttore(p)
    this.form.patchValue({ counterpartName: nome, counterpartAddress: indirizzo })
    // La sede predefinita del ruolo; l'indirizzo scritto resta quello della sede legale (Q1).
    this.sceltaControparte = sceltaDaAnagrafica(this.sceltaControparte, {
      sedeId: p.sedeId ?? null,
      nome,
      indirizzo,
    })
    // se la sede ricordata (FIR o scelta esplicita) resta, resta anche il suo indirizzo
    this.form.patchValue({ counterpartAddress: this.sceltaControparte.indirizzo })
    this.sedeControparteSelezionata.set(this.sceltaControparte.sedeId ?? null)
    this.caricaSediControparte(p)
  }

  /** Cancellazione del produttore scelto: il selettore sparisce, i campi compilati restano. */
  onProduttoreClear(): void {
    this.azzeraSediControparte()
  }

  /** Scelta della sede nel selettore: l'indirizzo segue la sede e la scelta diventa esplicita. */
  onSedeControparteChange(sedeId: string | null): void {
    const sede = this.sediControparte().find(s => s.id === sedeId)
    if (!sede) return
    const nome = this.form.get('counterpartName')?.value ?? ''
    this.sceltaControparte = sceltaDaSedeScelta(nome, sede)
    this.sedeControparteSelezionata.set(sede.id)
    this.form.patchValue({ counterpartAddress: this.sceltaControparte.indirizzo })
  }

  private azzeraSediControparte(): void {
    this.sediControparte.set([])
    this.sediControparteTutte.set([])
    this.sedeControparteSelezionata.set(null)
    this.sceltaControparteDittaId = null
  }

  /** Con una sola sede (o senza ditta) resta tutto automatico: nessuna chiamata, nessun selettore. */
  private caricaSediControparte(p: Produttore): void {
    // l'id della ditta si azzera prima di ogni ritorno: una risposta tardiva di una ditta
    // precedente non deve popolare il selettore di quella attuale
    this.sediControparte.set([])
    this.sediControparteTutte.set([])
    this.sceltaControparteDittaId = null
    if (!p.dittaId || (p.numeroSedi ?? 0) < 2) return
    const dittaId = p.dittaId
    this.sceltaControparteDittaId = dittaId
    this.registryService.getDitta(dittaId).subscribe({
      next: ditta => {
        if (this.sceltaControparte === null || this.sceltaControparteDittaId !== dittaId) return
        const attive = ditta.sedi.filter(s => s.attiva)
        this.sediControparteTutte.set(ditta.sedi)
        this.sediControparte.set(attive.length > 1 ? attive : [])
      },
      error: () => {
        if (this.sceltaControparteDittaId !== dittaId) return
        this.sediControparte.set([])
        this.sediControparteTutte.set([])
      },
    })
  }

  /** Imposta la controparte (nome + indirizzo) dallo snapshot del FIR. */
  private applicaControparteDaFir(fir: FIR, tipo: TipoMovimento): void {
    const parte = tipo === 'CARICO' ? fir.produttore : fir.destinatario
    const nome = parte?.ragioneSociale ?? ''
    const indirizzo = parte?.indirizzo ?? ''
    this.form.patchValue({ counterpartName: nome, counterpartAddress: indirizzo })
    this.sceltaControparte = { sedeId: parte?.sedeId ?? null, nome, indirizzo, origine: 'fir' }
    this.azzeraSediControparte()
  }

  /**
   * Determina se la società attiva è il PRODUTTORE o il DESTINATARIO del FIR,
   * confrontando (per prima) la partita IVA e (in fallback) la ragione sociale
   * dello snapshot con l'identità della società attiva. `null` se non
   * determinabile in modo affidabile.
   */
  private determinaRuolo(fir: FIR): RuoloFir | null {
    const azienda = this.company.activeCompany()
    if (!azienda) return null
    const piva = this.normalizza(azienda.partitaIva)
    const rag = this.normalizza(azienda.ragioneSociale)
    const combacia = (parte?: ParteFIR | null): boolean => {
      if (!parte) return false
      if (piva && this.normalizza(parte.partitaIva) === piva) return true
      if (rag && this.normalizza(parte.ragioneSociale) === rag) return true
      return false
    }
    if (combacia(fir.produttore)) return 'PRODUTTORE'
    if (combacia(fir.destinatario)) return 'DESTINATARIO'
    return null
  }

  /** Normalizza un identificativo per il confronto (senza spazi, maiuscolo). */
  private normalizza(v?: string | null): string {
    return (v ?? '').replace(/\s+/g, '').toUpperCase()
  }

  /** Mappa lo stato fisico del FIR su una delle opzioni valide (o null). */
  private matchStatoFisico(stato?: string): string | null {
    if (!stato) return null
    const norm = stato.trim().toLowerCase()
    return STATI_FISICI.find(s => s.toLowerCase() === norm) ?? null
  }

  /** Etichetta compatta del FIR per input e ricerca dell'autocomplete. */
  private firLabel(fir: FIR): string {
    const num = this.firNumeroLabel(fir)
    const prod = this.parteLabel(fir.produttore)
    const dest = this.parteLabel(fir.destinatario)
    const r = fir.rifiuto
    return `${num} · ${prod} → ${dest} · ${r.cerCode} · ${r.quantita} ${r.unitaMisura}`
  }

  /** Numero progressivo del FIR o, in mancanza, un id breve leggibile. */
  firNumeroLabel(fir: FIR): string {
    return fir.numeroProgressivo || `Bozza ${fir.id.slice(0, 8)}`
  }

  /** Ragione sociale di una parte del FIR (o segnaposto). */
  parteLabel(parte?: ParteFIR | null): string {
    return parte?.ragioneSociale?.trim() || '—'
  }

  /** Compone l'indirizzo di un produttore in stringa unica per la controparte. */
  private indirizzoProduttore(p: Produttore): string {
    const s = p.sedeLegale
    if (!s) return ''
    const via = [s.via, s.civico].filter(Boolean).join(' ').trim()
    const comune = [s.cap, s.comune].filter(Boolean).join(' ').trim()
    const prov = s.provincia ? `(${s.provincia})` : ''
    return [via, comune, prov].filter(Boolean).join(', ').replace(', (', ' (')
  }

  /** True se un controllo è invalido ed è stato toccato (per mostrare l'errore inline). */
  hasError(controlName: string): boolean {
    const control = this.form?.get(controlName)
    return !!(control && control.invalid && control.touched)
  }

  // ─── Salvataggio ─────────────────────────────────────────────────────────

  /**
   * `azione` solo con il blocco «Fatturazione» visibile: PROPOSTA («senza collegare») o CONFERMA.
   * Senza blocco si registra e basta.
   */
  salva(azione?: 'PROPOSTA' | 'CONFERMA'): void {
    if (this.form.invalid) {
      this.form.markAllAsTouched()
      this.toast.error('Controlla i campi evidenziati e riprova.')
      return
    }
    // Il blocco pesa solo se c'è un `legame` da mandare: un blocco nascosto non deve mai impedire di registrare.
    if (this.legame && !this.bloccoFatturazioneValido) {
      this.toast.error('Correggi i campi evidenziati nel blocco «Fatturazione» e riprova.')
      return
    }
    if (azione === 'CONFERMA' && !this.bloccoStato.confermabile) {
      this.toast.error(
        'Il legame non si può confermare: completa i dati del blocco «Fatturazione».'
      )
      return
    }
    if (this.bloccoInAttesa) {
      this.toast.info('Sto calcolando la fatturazione: riprova fra un istante.')
      return
    }

    const v = this.form.value
    // il controllo della sede è disabilitato (assente da `value`) quando la blocca il FIR
    const registroScelto: string | null = this.form.get('registroId')?.value ?? null
    this.saving.set(true)

    // Usa i componenti locali della data per evitare lo shift UTC negativo
    // (es. GMT+2: scegliendo il 29 giugno, toISOString() restituirebbe il 28).
    const toIsoDate = giornoLocale

    this.registroService
      .registra({
        registroId: this.piuRegistri() && registroScelto ? registroScelto : undefined,
        type: v.type,
        movementDate: toIsoDate(v.movementDate),
        causale: v.causale,
        cerCode: v.cerCode?.trim(),
        wasteDescription: v.wasteDescription || undefined,
        quantity: v.quantity,
        unit: v.unit || 'KG',
        wastePhysicalState: v.wastePhysicalState || undefined,
        wasteHazardClasses: v.wasteHazardClasses || undefined,
        operationCode: v.operationCode || undefined,
        counterpartName: v.counterpartName || undefined,
        counterpartAddress: v.counterpartAddress || undefined,
        counterpartSedeId: sedeControparteDaInviare(
          this.sceltaControparte,
          v.counterpartName,
          v.counterpartAddress
        ),
        firId: v.firId || undefined,
        notes: v.notes || undefined,
        ...(this.legame
          ? { legame: { ...this.legame, azione: azione ?? this.legame.azione } }
          : {}),
      })
      .subscribe({
        next: m => {
          this.saving.set(false)
          this.chiudiForm()
          const messaggio = messaggioMovimentoRegistrato(m)
          if (m.giaRegistrato) this.toast.info(messaggio)
          else this.toast.success(messaggio)
          for (const avviso of m.avvisi ?? []) this.toast.warn(avviso)
          this.ricarica()
          // Dopo il primo movimento dell'anno il progressivo iniziale non si offre più.
          this.caricaProgressivo()
        },
        error: err => {
          this.saving.set(false)
          const msg = err?.error?.message ?? err?.message ?? 'Errore durante la registrazione'
          this.toast.error(msg)
          if (err?.status === 409 && err?.error?.error === 'CAUSALE_MODIFICATA') {
            // la causale è cambiata mentre si compilava: opzioni nuove per tipo e data del form
            this.causali.invalida()
            this.ricaricaOpzioni.next({ tipo: v.type, giorno: toIsoDate(v.movementDate) })
          }
        },
      })
  }

  // ─── Rettifica, annullamento, verifica della catena (Fase 2 pezzo 3) ───────

  correzioneVisibile = false
  correzioneModo: ModoCorrezione = 'rettifica'
  correzioneMovimento: Movimento | null = null

  // ─── Dettaglio del movimento (con il riquadro «Fatturazione») ──────────────

  dettaglioMovimento: Movimento | null = null
  dettaglioEsito: EsitoRiquadro | null = null

  private ripristinaDettaglio: (() => void) | null = null

  apriDettaglio(m: Movimento): void {
    this.ripristinaDettaglio = catturaFocus(`registro-dettaglio-${m.id}`)
    this.dettaglioEsito = null
    this.dettaglioMovimento = m
  }

  /**
   * PrimeNG sposta il focus solo su un elemento focalizzabile del contenuto: se non ce n'è (riquadro
   * in sola lettura, caricamento) resterebbe sul pulsante fuori dalla finestra. Il riepilogo
   * (`tabindex="-1"`) lo riceve comunque e il lettore di schermo annuncia il movimento.
   */
  focalizzaDettaglio(): void {
    focalizzaPasso('registro-dettaglio')
  }

  chiudiDettaglio(): void {
    this.dettaglioMovimento = null
    this.dettaglioEsito = null
    this.ripristinaDettaglio?.()
    this.ripristinaDettaglio = null
  }

  readonly esitoVerifica = signal<EsitoVerificaCatena | null>(null)
  readonly verificando = signal(false)

  vigente(m: Movimento): boolean {
    return eVigente(m)
  }
  correzione(m: Movimento): string | null {
    return testoCorrezione(m)
  }
  annotazione(m: Movimento): string | null {
    return testoAnnotazione(m)
  }
  testoEsito(e: EsitoVerificaCatena): string {
    const sede = this.piuRegistri() ? `${this.etichettaSede(e.registroId)}: ` : ''
    return sede + testoEsitoVerifica(e)
  }
  numeroMovimento(m: Movimento): string {
    return `${m.progressiveNumber}/${m.progressiveYear}`
  }
  /** Unità come si legge («kg», «t», «m³»): il backend le salva in maiuscolo. */
  unitaLeggibile(unita: string): string {
    return etichettaUnita(unita)
  }

  tooltipCorrezione(m: Movimento): string {
    return m.stato === 'ANNULLATO'
      ? 'Annullato: la registrazione non conta più nei calcoli'
      : 'Sostituito da una rettifica: non conta più nei calcoli'
  }

  /** Come "Registra movimento": il backend è l'arbitro, qui si nasconde solo la sola consultazione. */
  readonly offriCorrezioni = computed(() => offrireRegistrazione(this.statoProgressivo()))

  /** Colonne della tabella (serve al colspan del messaggio di elenco vuoto). */
  readonly colonne = computed(
    () =>
      9 +
      (this.piuRegistri() ? 1 : 0) +
      (this.offriCorrezioni() ? 1 : 0) +
      (this.rentriColonna() ? 1 : 0) +
      (this.rentriSelezionabile() ? 1 : 0)
  )

  // ─── Trasmissione a RENTRI ────────────────────────────────────────────────

  /** Stato comunicato dal pannello: collegato a RENTRI e permesso di trasmettere (dal backend). */
  readonly rentriStato = signal<StatoPannelloRentri>({ collegato: false, puoTrasmettere: false })
  readonly rentriSelezionati = signal<string[]>([])
  /** Il pannello c'è solo con un registro determinato (come le giacenze iniziali). */
  registroRentri(): string | undefined {
    // Il pannello chiama /rentri/registro/*: senza il modulo rentri non si monta (evita il 403).
    if (!this.ff.has('rentri')) return undefined
    return this.registroGiacenzeIniziali()
  }
  /**
   * Con più sedi la colonna e la selezione valgono solo con la sede filtrata: senza filtro
   * l'elenco mescola registri diversi e un invio con id di altri registri fallirebbe per intero.
   */
  readonly rentriColonna = () =>
    !!this.registroRentri() &&
    this.rentriStato().collegato &&
    (!this.piuRegistri() || !!this.filtroRegistro)
  readonly rentriVersione = signal(0)
  readonly rentriSelezionabile = () => this.rentriColonna() && this.rentriStato().puoTrasmettere

  rentriSelezionabileRiga(m: Movimento): boolean {
    return eSelezionabileRiga(m.trasmissioneRentri) && m.registroId === this.registroRentri()
  }

  rentriSeleziona(m: Movimento, scelta: boolean): void {
    if (scelta && !this.rentriSelezionabileRiga(m)) return
    this.rentriSelezionati.update(ids =>
      scelta ? (ids.includes(m.id) ? ids : [...ids, m.id]) : ids.filter(id => id !== m.id)
    )
  }

  /** Dopo un invio o un'azione di riga: selezione svuotata ed elenco riletto. */
  onRentriAggiornato(): void {
    this.rentriSelezionati.set([])
    this.rentriVersione.update(v => v + 1)
    this.ricarica(this.paginazione().page)
  }

  /** Registro da verificare: lo stesso delle giacenze iniziali (filtro, predefinito, stato). */
  private registroVerifica(): string | undefined {
    return this.registroGiacenzeIniziali()
  }

  /** Solo chi amministra l'azienda (lo dice il backend, non il token) e con un registro determinato. */
  readonly offriVerificaCatena = computed(
    () =>
      this.statoProgressivo()?.puoImpostare === true &&
      (!this.piuRegistri() || !!this.registroVerifica())
  )

  private ripristinaCorrezione: (() => void) | null = null

  apriCorrezione(m: Movimento, modo: ModoCorrezione): void {
    this.ripristinaCorrezione = catturaFocus(
      `registro-${modo === 'rettifica' ? 'rettifica' : 'annulla'}-${m.id}`
    )
    this.correzioneMovimento = m
    this.correzioneModo = modo
    this.correzioneVisibile = true
  }

  chiudiCorrezione(): void {
    this.ripristinaCorrezione?.()
    this.ripristinaCorrezione = null
  }

  /** Dopo una correzione riuscita: elenco e stato del progressivo si rileggono. */
  onCorretto(esito?: EsitoCorrezioneMovimento): void {
    // Correzione di un'annotazione già su RENTRI: l'utente deve sapere come verrà trasmessa.
    if (esito?.avvisoRentri) this.toast.warn(esito.avvisoRentri)
    this.esitoVerifica.set(null)
    this.ricarica(this.paginazione().page)
    this.caricaProgressivo()
  }

  verificaCatena(): void {
    this.verificando.set(true)
    this.registroService.verificaCatena(this.annoCorrente, this.registroVerifica()).subscribe({
      next: esito => {
        this.verificando.set(false)
        this.esitoVerifica.set(esito)
      },
      error: err => {
        this.verificando.set(false)
        this.esitoVerifica.set(null)
        this.toast.error(messaggioErroreCorrezione(err))
      },
    })
  }

  // ─── Progressivo iniziale (C-W-02) ─────────────────────────────────────────

  /** Stato letto dal backend; null finché non arriva o se la lettura fallisce. */
  readonly statoProgressivo = signal<StatoProgressivoIniziale | null>(null)
  readonly savingProgressivo = signal(false)
  /** Il pulsante dipende da ruolo e movimenti come li vede il backend, non dal token. */
  readonly offriProgressivo = computed(
    () =>
      offrireProgressivoIniziale(this.statoProgressivo()) &&
      // Con più sedi e nessuna scelta non si offre un valore di cui non si sa il registro.
      (!this.piuRegistri() || !!this.statoProgressivo()?.registroId)
  )
  /**
   * Registro delle giacenze iniziali: lo stesso del progressivo (sede filtrata, predefinito o
   * quello risolto dal backend). Undefined = non determinato (più sedi senza scelta).
   */
  registroGiacenzeIniziali(): string | undefined {
    return (
      this.filtroRegistro ??
      registroPredefinito(this.registri()) ??
      this.statoProgressivo()?.registroId ??
      undefined
    )
  }
  /** Visibile a tutti quando il registro è determinato: la scrittura la decide il backend. */
  offriGiacenzeIniziali(): boolean {
    return !this.piuRegistri() || !!this.registroGiacenzeIniziali()
  }
  giacenzeInizialiVisible = false

  /** La gestione delle causali e' per l'amministratore effettivo (lo dice il backend); il 403 si mostra. */
  readonly offriGestioneCausali = computed(() => this.statoProgressivo()?.puoImpostare === true)
  causaliVisible = false

  apriGestioneCausali(): void {
    this.causaliVisible = true
  }

  apriGiacenzeIniziali(): void {
    this.giacenzeInizialiVisible = true
  }

  /** Nasconde "Registra movimento" a chi è in sola consultazione nell'azienda selezionata. */
  readonly offriRegistrazione = computed(() => offrireRegistrazione(this.statoProgressivo()))
  readonly annoCorrente = annoItaliano(new Date())

  // ─── Registri (uno per sede) ───────────────────────────────────────────────

  readonly registri = signal<RegistroVista[]>([])
  /** Selettore, filtro e colonna "Sede" compaiono solo se l'azienda ha più di un registro. */
  readonly piuRegistri = computed(() => this.registri().length > 1)
  readonly registriFiltroOptions = computed(() =>
    this.registri().map(r => ({ label: etichettaRegistro(r), value: r.id }))
  )
  readonly registriFormOptions = computed(() =>
    this.registri()
      .filter(r => r.attivo)
      .map(r => ({ label: etichettaRegistro(r), value: r.id }))
  )
  filtroRegistro: string | null = null

  /**
   * Registro a cui si riferisce il progressivo iniziale: la sede filtrata, altrimenti il
   * predefinito. Con più sedi e nessuna scelta resta `undefined`: nessun valore finché
   * la sede non è scelta.
   */
  private registroProgressivo(): string | undefined {
    return this.filtroRegistro ?? registroPredefinito(this.registri())
  }

  /** Sede a cui si applica il progressivo; null con un solo registro (nessuna ambiguità). */
  etichettaSedeProgressivo(): string | null {
    if (!this.piuRegistri()) return null
    const id = this.registroProgressivo() ?? this.statoProgressivo()?.registroId ?? undefined
    const r = this.registri().find(x => x.id === id)
    return r ? etichettaRegistro(r) : null
  }

  titoloProgressivo(): string {
    const sede = this.etichettaSedeProgressivo()
    return `Primo numero del registro ${this.annoCorrente}` + (sede ? ` · ${sede}` : '')
  }

  etichettaSede(registroId?: string | null): string {
    const r = this.registri().find(x => x.id === registroId)
    return r ? etichettaRegistro(r) : '—'
  }

  /**
   * All'apertura: lo stato del backend dice se l'utente può registrare. Chi può chiede
   * `assicura` (crea il registro di ogni sede); gli altri, o se `assicura` rifiuta con
   * 403, ripiegano sulla sola lettura senza mostrare errori.
   */
  caricaRegistri(): void {
    this.registroService.getProgressivoIniziale(this.annoCorrente).subscribe({
      next: stato => {
        this.statoProgressivo.set(stato)
        this.leggiRegistri(offrireRegistrazione(stato))
      },
      error: () => {
        this.statoProgressivo.set(null)
        this.leggiRegistri(false)
      },
    })
  }

  private leggiRegistri(puoRegistrare: boolean): void {
    const ripiego = () =>
      this.registroService.listRegistri().subscribe({
        next: r => this.impostaRegistri(r),
        error: () => this.impostaRegistri([]),
      })
    if (!puoRegistrare) {
      ripiego()
      return
    }
    this.registroService.assicuraRegistri().subscribe({
      next: r => this.impostaRegistri(r),
      error: () => ripiego(),
    })
  }

  private impostaRegistri(registri: RegistroVista[]): void {
    this.registri.set(registri)
    // Registri arrivati a form già aperto: validatore e valore vanno applicati anche qui.
    if (this.formVisible) this.applicaRegistroAlForm(false)
    this.caricaProgressivo()
  }

  onFiltroRegistroChange(): void {
    this.rentriStato.set({ collegato: false, puoTrasmettere: false })
    this.rentriSelezionati.set([])
    this.rentriVersione.update(v => v + 1)
    this.esitoVerifica.set(null)
    this.ricarica(1)
    this.caricaProgressivo()
  }
  progressivoVisible = false

  readonly progressivoForm: FormGroup = this.fb.group({
    primoProgressivo: [
      null,
      [
        Validators.required,
        Validators.min(1),
        Validators.max(9999999),
        Validators.pattern(/^\d+$/),
      ],
    ],
    motivo: ['', [Validators.required, Validators.minLength(5), Validators.maxLength(500)]],
  })

  caricaProgressivo(): void {
    this.registroService
      .getProgressivoIniziale(this.annoCorrente, this.registroProgressivo())
      .subscribe({
        next: stato => this.statoProgressivo.set(stato),
        // In errore non si offre l'impostazione (non si sa a che punto è la sede), ma si
        // conserva ciò che si sapeva sul ruolo: "Registra movimento" non sparisce né compare.
        error: () =>
          this.statoProgressivo.update(prec =>
            prec ? { ...prec, puoImpostare: false, primoProgressivo: null } : null
          ),
      })
  }

  apriProgressivo(): void {
    this.progressivoForm.reset({ primoProgressivo: null, motivo: '' })
    this.progressivoVisible = true
  }

  chiudiProgressivo(): void {
    this.progressivoVisible = false
  }

  errorProgressivo(controlName: string): boolean {
    const control = this.progressivoForm.get(controlName)
    return !!(control && control.invalid && control.touched)
  }

  salvaProgressivo(): void {
    if (this.progressivoForm.invalid) {
      this.progressivoForm.markAllAsTouched()
      this.toast.error('Controlla i campi evidenziati e riprova.')
      return
    }
    const { primoProgressivo, motivo } = this.progressivoForm.value
    this.savingProgressivo.set(true)
    this.registroService
      .impostaProgressivoIniziale(
        this.annoCorrente,
        primoProgressivo,
        String(motivo).trim(),
        this.registroProgressivo()
      )
      .subscribe({
        next: r => {
          this.savingProgressivo.set(false)
          this.chiudiProgressivo()
          this.toast.success(
            `Il primo movimento del ${r.anno} registrato qui prenderà il numero ${r.primoProgressivo}.`
          )
          this.caricaProgressivo()
        },
        error: err => {
          this.savingProgressivo.set(false)
          const msg =
            err?.error?.message ?? err?.message ?? "Impossibile impostare il primo numero dell'anno"
          this.toast.error(msg)
          this.caricaProgressivo()
        },
      })
  }

  // ─── Lista ────────────────────────────────────────────────────────────────

  ricarica(page = 1): void {
    this.loading.set(true)
    this.error.set(null)

    const filtri = {
      type: this.filtroTipo ?? undefined,
      cerCode: this.filtroCer || undefined,
      registroId: this.filtroRegistro ?? undefined,
      ...this.filtroPeriodo(),
    }
    this.registroService
      .lista({
        ...filtri,
        page,
        limit: this.paginazione().limit,
      })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (data: PaginatedMovimenti) => {
          this.filtriApplicati = filtri
          this.movimenti.set(data.items)
          this.caricaConsorzi(data.items)
          this.rentriSelezionati.set([])
          this.paginazione.set({
            total: data.total,
            page: data.page,
            limit: data.limit,
            totalPages: data.totalPages,
          })
          this.loading.set(false)
        },
        error: () => {
          this.error.set('Impossibile caricare il registro')
          this.toast.error('Errore nel caricamento del registro')
          this.loading.set(false)
        },
      })
  }

  /** Etichette dei consorzi di un movimento (vuote se il modulo non c'e' o nessuna regola lo prende). */
  etichetteConsorzi(movimentoId: string) {
    return etichetteMovimento(this.consorziMovimenti()[movimentoId])
  }

  aggiornaConsorzi(movimentoId: string, m: MarcaturaMovimento): void {
    this.consorziMovimenti.update(c => ({ ...c, [movimentoId]: m }))
  }

  /**
   * Legge in un colpo i consorzi dei movimenti della pagina. Solo col modulo `comunicazioni`:
   * senza, l'API risponde 403. Un errore non blocca il registro (le etichette mancano e basta).
   */
  private caricaConsorzi(items: Movimento[]): void {
    // Una sola richiesta in volo: la risposta di una pagina vecchia non deve sovrascrivere la nuova.
    this.sottoscrizioneConsorzi?.unsubscribe()
    this.sottoscrizioneConsorzi = null
    this.consorziMovimenti.set({})
    if (!this.ff.has('comunicazioni') || items.length === 0) return
    let servizio: ConsorziService
    try {
      servizio = this.injector.get(ConsorziService)
    } catch {
      return
    }
    this.sottoscrizioneConsorzi = servizio
      .consorziDeiMovimenti(items.slice(0, 200).map(m => m.id))
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: r => this.consorziMovimenti.set(r),
        error: () => undefined,
      })
  }

  onFiltroTipoChange(): void {
    this.ricarica(1)
  }

  resetFiltri(): void {
    this.filtroTipo = null
    this.filtroCer = ''
    this.filtroDal = null
    this.filtroAl = null
    const cambiaSede = this.filtroRegistro !== null
    this.filtroRegistro = null
    if (cambiaSede) {
      this.esitoVerifica.set(null)
      this.rentriStato.set({ collegato: false, puoTrasmettere: false })
      this.rentriSelezionati.set([])
      this.rentriVersione.update(v => v + 1)
    }
    this.ricarica(1)
    if (cambiaSede) this.caricaProgressivo()
  }

  onPageChange(event: { page?: number }): void {
    this.ricarica((event.page ?? 0) + 1)
  }

  /** Periodo scelto, come giorni di calendario; il server li legge sul calendario di Roma. */
  private filtroPeriodo(): { dataFrom?: string; dataTo?: string } {
    return {
      ...(this.filtroDal ? { dataFrom: giornoLocale(this.filtroDal) } : {}),
      ...(this.filtroAl ? { dataTo: giornoLocale(this.filtroAl) } : {}),
    }
  }

  // ─── Export ─────────────────────────────────────────────────────────────────

  esportaPdf(): void {
    this.esporta('pdf')
  }

  esportaExcel(): void {
    this.esporta('excel')
  }

  /**
   * Esporta la lista movimenti con i filtri applicati all'elenco, NON solo la
   * pagina visibile: recupera l'intero set filtrato dal backend e delega la
   * generazione del file (PDF/Excel) all'ExportService condiviso.
   */
  private esporta(formato: 'pdf' | 'excel'): void {
    if (this.paginazione().total === 0) {
      this.toast.error('Nessun movimento da esportare')
      return
    }

    if (formato === 'pdf' && this.paginazione().total > MOVIMENTI_MASSIMI_PDF) {
      this.toast.error(MESSAGGIO_PDF_TROPPO_GRANDE)
      return
    }

    this.exporting.set(true)

    // Quelli dell'elenco a schermo, non quelli scelti e non ancora applicati. Si leggono prima della
    // richiesta: l'intestazione deve dire quelli usati.
    const filtri = this.filtriApplicati
    const meta = {
      filtroDal: filtri.dataFrom ?? null,
      filtroAl: filtri.dataTo ?? null,
      companyName: this.tenantContext.selectedTenantName(),
      operatore: this.nomeOperatore(),
      filtroTipo: filtri.type ?? null,
      filtroCer: filtri.cerCode ?? null,
      // più registri: con il filtro la sede va nell'intestazione, senza nella colonna
      sede: this.piuRegistri() && filtri.registroId ? this.etichettaSede(filtri.registroId) : null,
      etichettaSede:
        this.piuRegistri() && !filtri.registroId
          ? (m: Movimento) => this.etichettaSede(m.registroId)
          : undefined,
    }
    this.registroService
      .listaCompleta(filtri)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: movimenti => {
          // L'elenco può essere cresciuto dall'ultimo caricamento.
          if (formato === 'pdf' && movimenti.length > MOVIMENTI_MASSIMI_PDF) {
            this.exporting.set(false)
            this.toast.error(MESSAGGIO_PDF_TROPPO_GRANDE)
            return
          }
          if (formato === 'pdf') {
            this.exportService.exportRegistroToPDF(movimenti, meta)
          } else {
            this.exportService.exportRegistroToExcel(movimenti, meta)
          }
          this.exporting.set(false)
          this.toast.success(
            `Registro esportato (${movimenti.length} movimenti) in ${formato.toUpperCase()}`
          )
        },
        error: (err: { status?: number; error?: { message?: unknown } }) => {
          this.exporting.set(false)
          const messaggio = err?.status === 400 ? err.error?.message : null
          this.toast.error(
            typeof messaggio === 'string'
              ? messaggio
              : 'Registro non esportato: nessun file è stato creato. Riprova.'
          )
        },
      })
  }

  /** Nome leggibile dell'operatore corrente per l'intestazione dell'export. */
  private nomeOperatore(): string | null {
    const u = this.auth.currentUser()
    if (!u) return null
    const nome = [u.firstName, u.lastName].filter(Boolean).join(' ').trim()
    return nome || u.email || null
  }

  // ─── Helpers ──────────────────────────────────────────────────────────────

  /** Etichetta della causale nell'elenco: la descrizione alla data del movimento, o il codice. */
  causaleLabel(m: Pick<Movimento, 'causale' | 'causaleDescrizione'>): string {
    return m.causaleDescrizione || m.causale
  }
}
