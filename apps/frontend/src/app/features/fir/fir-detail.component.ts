import {
  Component,
  OnInit,
  computed,
  inject,
  signal,
  WritableSignal,
  ElementRef,
} from '@angular/core'
import { CommonModule } from '@angular/common'
import { FormsModule } from '@angular/forms'
import { ActivatedRoute, Router, RouterModule } from '@angular/router'
import { ButtonModule } from 'primeng/button'
import { MessageModule } from 'primeng/message'
import { TagModule } from 'primeng/tag'
import { TooltipModule } from 'primeng/tooltip'
import { ProgressSpinnerModule } from 'primeng/progressspinner'
import { ConfirmDialogModule } from 'primeng/confirmdialog'
import { ToastModule } from 'primeng/toast'
import { DialogModule } from 'primeng/dialog'
import { RadioButtonModule } from 'primeng/radiobutton'
import { DropdownModule } from 'primeng/dropdown'
import { InputTextareaModule } from 'primeng/inputtextarea'
import { InputNumberModule } from 'primeng/inputnumber'
import { InputTextModule } from 'primeng/inputtext'
import { CheckboxModule } from 'primeng/checkbox'
import { ConfirmationService, MessageService } from 'primeng/api'
import { CandidatoParteFir, FirService, RuoloParteFir } from './fir.service'
import { motivoAzioneDigitale, modelloPerStampaCartacea } from './continuita-fir'
import { FirContinuitaBadgeComponent } from './components/fir-continuita-badge/fir-continuita-badge.component'
import { ModelliStampaService } from '../impostazioni/modelli-stampa/modelli-stampa.service'
import { puoCreareFir, puoModificareFir } from './fir-permissions'
import { testoMotivoNonModificabile } from './fir-form'
import {
  EsitoFirmaPartenzaDopoAzione,
  FIR,
  FIRStato,
  ParteFIR,
  ScostamentoPeso,
} from '../../shared/models/fir.model'
import { TONO_STATO_FIR, TonoStato } from '../../shared/models/stati-fir'
import { PillolaStatoComponent } from '../../shared/components/pillola-stato.component'
import {
  formattaNumero,
  formattaPercentuale,
  SOGLIA_AVVISO_SCOSTAMENTO_PESO_PERCENTO,
} from './scostamento-peso'
import { RENTRISyncBadgeComponent } from './components/rentri-sync-badge/rentri-sync-badge.component'
import { RENTRISyncLogsComponent } from './components/rentri-sync-logs/rentri-sync-logs.component'
import { etichettaIdentificativiCompleta } from '../registry/identificativo-fiscale'
import { statoPrecompila } from '../registry/precompila-anagrafica'
import {
  RENTRISyncService,
  legameVistoDa,
  eFirModificatoNelFrattempo,
  AVVISO_FIR_CAMBIATO,
} from './services/rentri-sync.service'
import { FeatureFlagsService } from '../../core/services/feature-flags.service'
import { AuthService } from '../../core/services/auth.service'
import { RentriFormulariService } from '../rentri/rentri-formulari.service'
import { RegistryService } from '../registry/registry.service'
import { Destinatario, Trasportatore } from '../../shared/models/registry.model'
import {
  ConfermeCopia,
  RentriFirLifecycleService,
  AllegatoFirRentri,
  AzioneRentri,
  DestinatarioSuccessivoFir,
  XfirVersione,
  CopieFir,
  RuoloCopiaFir,
  EsitoFirmaRemota,
  EventoFirRentri,
  LegamiTrasbordoParziale,
  OPERAZIONI_FIRMA_PARTENZA,
  ANNOTAZIONE_RENTRI_MAX,
  LUOGO_SOSTA_RENTRI_MAX,
  SessioneFirmaInAttesa,
  ConfermaReinvio,
  DatiSostaTecnica,
  DatiTrasbordoTotale,
  DatiNuovoDestinatario,
  DatiTrasbordoParziale,
} from '../rentri/rentri-fir-lifecycle.service'
import {
  CredenzialiPersonaService,
  MiaCredenzialeFirma,
} from '../rentri/credenziali-persona.service'
import { NumeroItalianoDirective } from '../../shared/directives/numero-it.directive'
import { sha256Hex } from '../../shared/utils/sha256'

/** Limite di dimensione dell'allegato (byte), replica lato UI del vincolo del
 * contratto (`DatiAllegatoModel.contenuto`, 1 MB) — difesa aggiuntiva,
 * l'autorità resta il backend (`GestisciAllegatiFIRUseCase`). */
const LIMITE_ALLEGATO_BYTES = 1 * 1024 * 1024

/** Opzioni del dialog di accettazione/respingimento (R3 Task 4). */
type OpzioneAccettazione = 'A' | 'P' | 'R'

/** Etichette leggibili della causale di respingimento (`CausaliRespingimento`, contratto RENTRI). */
const CAUSALI_RESPINGIMENTO: { value: 'NC' | 'IR' | 'A'; label: string }[] = [
  { value: 'NC', label: 'Non conformità' },
  { value: 'IR', label: 'Irricevibile' },
  { value: 'A', label: 'Altro' },
]

/** Data ISO 8601 con fuso esplicito, come la accetta il backend. */
const ISTANTE_CON_FUSO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,9})?)?(Z|[+-]\d{2}:\d{2})$/

/**
 * Identita' di una sosta (non ha altro identificativo), calcolata come `sostaSha256` del backend: luogo ripulito e
 * istanti in millisecondi. `null` se il contenuto non si legge.
 */
function hashSosta(payload: unknown): string | null {
  const p = (payload ?? {}) as Record<string, unknown>
  const istante = (v: unknown) =>
    typeof v === 'string' && ISTANTE_CON_FUSO.test(v.trim()) ? Date.parse(v.trim()) : NaN
  const sospensione = istante(p['data_ora_sospensione'])
  const ripresa = istante(p['data_ora_ripresa'])
  const luogo = p['luogo_stazionamento']
  if (typeof luogo !== 'string' || Number.isNaN(sospensione) || Number.isNaN(ripresa)) return null
  return sha256Hex(JSON.stringify([luogo.trim(), sospensione, ripresa]))
}

/** Il tentativo senza esito che la riga ha sostituito con un nuovo invio confermato (traccia del backend). */
function tentativoSostituito(riga: EventoFirRentri): string | undefined {
  return /^nuovo invio confermato dopo il tentativo ([^\s.]+)\./.exec(riga.dettaglioEnte ?? '')?.[1]
}

/** Origini di legame per cui il rilascio è ammesso (R2 Task 3): mai su TRASMESSO_DA_NOI. */
const ORIGINI_RILASCIABILI = ['ACQUISITO_DA_TERZI', 'AGGANCIO_MANUALE']

/** Ruoli autorizzati a trasmettere/confermare verso RENTRI (v. RENTRISyncController backend). */
const RENTRI_ROLES = ['SUPER_ADMIN', 'ADMIN', 'OPERATOR']
/** Ruoli ammessi dal backend alla sola lettura locale di xFIR e copie (allineati a `rentri-xfir.controller`). */
const RENTRI_ROLES_LETTURA = [...RENTRI_ROLES, 'VIEWER']

/** Istante ISO (UTC) mostrato nel fuso del browser, in italiano: «18/11/2026, 11:00». */
function formattaIstante(iso: string): string {
  const d = new Date(iso)
  return Number.isNaN(d.getTime())
    ? iso
    : d.toLocaleString('it-IT', { dateStyle: 'short', timeStyle: 'short' })
}

/** Etichette italiane per l'origine del legame RENTRI (v. RentriOrigineLegame nel dominio). */
const ORIGINE_LEGAME_LABELS: Record<string, string> = {
  TRASMESSO_DA_NOI: 'Trasmesso da noi',
  ACQUISITO_DA_TERZI: 'Acquisito da terzi',
  AGGANCIO_MANUALE: 'Aggancio manuale',
}

/**
 * Pagina di dettaglio del formulario FIR (R1 Task 4).
 *
 * Contenitore naturale di tutto ciò che riguarda un singolo formulario:
 * dati, stato verso RENTRI (con numero ufficiale e origine del legame),
 * cronologia delle trasmissioni e azioni disponibili — senza dover aprire
 * il portale RENTRI o cambiare modello mentale rispetto alla lista `/fir`.
 *
 * Il numero proposto in modalità ibrida (`rentriNumeroFirProposto` con
 * `rentriNumeroFir` nullo) NON è il legame ufficiale e va mostrato come
 * tale (v. `rentri-sync-badge`, riusato qui invariato).
 */
@Component({
  selector: 'app-fir-detail',
  standalone: true,
  imports: [
    CommonModule,
    FormsModule,
    RouterModule,
    ButtonModule,
    PillolaStatoComponent,
    MessageModule,
    TagModule,
    TooltipModule,
    ProgressSpinnerModule,
    ConfirmDialogModule,
    ToastModule,
    DialogModule,
    RadioButtonModule,
    DropdownModule,
    InputTextareaModule,
    InputNumberModule,
    InputTextModule,
    CheckboxModule,
    NumeroItalianoDirective,
    RENTRISyncBadgeComponent,
    RENTRISyncLogsComponent,
    FirContinuitaBadgeComponent,
  ],
  providers: [ConfirmationService, MessageService],
  template: `
    <div class="page pagina-lavoro fir-detail" data-testid="fir-detail-page">
      <header class="page-header">
        <div class="page-header__titles header-with-back">
          <button
            pButton
            type="button"
            icon="pi pi-arrow-left"
            class="p-button-text p-button-rounded"
            (click)="goBack()"
            aria-label="Torna all'elenco dei FIR"
            data-testid="fir-detail-back"
          ></button>
          <div>
            <h1 class="page-title">Formulario {{ fir()?.numeroProgressivo || fir()?.id || '' }}</h1>
            <p class="page-subtitle">Dettaglio del formulario, stato RENTRI e cronologia</p>
          </div>
        </div>
      </header>

      @if (loading()) {
        <div class="surface-card">
          <div
            class="loading-container"
            role="status"
            aria-live="polite"
            data-testid="fir-detail-loading"
          >
            <p-progressSpinner ariaLabel="Caricamento"></p-progressSpinner>
            <p>Caricamento del formulario...</p>
          </div>
        </div>
      }

      @if (error() && !loading()) {
        <div class="surface-card" role="alert">
          <div class="empty-state" data-testid="fir-detail-error">
            <i
              class="pi pi-exclamation-triangle empty-state__icon"
              style="color: var(--color-danger);"
              aria-hidden="true"
            ></i>
            <p class="empty-state__title">Impossibile mostrare il formulario</p>
            <p>{{ error() }}</p>
            <p-button
              label="Torna all'elenco"
              icon="pi pi-arrow-left"
              [outlined]="true"
              (onClick)="goBack()"
            />
          </div>
        </div>
      }

      @if (!loading() && !error() && fir(); as f) {
        <!-- Dati del formulario -->
        <section
          class="surface-card detail-section"
          aria-label="Dati del formulario"
          data-guida="fir-dettaglio.dati"
        >
          <h2 class="section-title">Dati del formulario</h2>
          <div class="detail-grid">
            <div class="detail-field">
              <span class="detail-label">Numero</span>
              <span class="detail-value cell-mono" data-testid="fir-detail-numero">{{
                f.numeroProgressivo || 'N/D'
              }}</span>
            </div>
            <div class="detail-field">
              <span class="detail-label">Stato</span>
              <span data-testid="fir-detail-stato">
                <app-pillola-stato
                  [tono]="tonoStato(f.stato)"
                  [testo]="getStatoLabel(f.stato)"
                  [barrato]="f.stato === FIRStato.ANNULLATO"
                />
              </span>
              @if (motivoNonModificabile(f); as motivo) {
                <small class="detail-hint" data-testid="fir-detail-motivo-non-modificabile">{{
                  motivo
                }}</small>
              }
              @if (f.stato === FIRStato.ANNULLATO && f.motivoAnnullamento) {
                <small class="detail-hint" data-testid="fir-detail-motivo-annullamento"
                  >Motivo dell'annullamento: {{ f.motivoAnnullamento }}</small
                >
              }
            </div>
            @if (f.continuita || f.numeroVidimatoConsumato) {
              <div class="detail-field">
                <span class="detail-label">Formulario cartaceo</span>
                <app-fir-continuita-badge [fir]="f" [conNumeroVidimato]="true" />
              </div>
            }
            <div class="detail-field">
              <span class="detail-label">Data creazione</span>
              <span class="detail-value" data-testid="fir-detail-data-creazione">{{
                f.createdAt | date: 'dd/MM/yyyy HH:mm'
              }}</span>
            </div>
            <div class="detail-field">
              <span class="detail-label">Data presa in carico</span>
              <span class="detail-value">{{
                f.dataPresaCarico ? (f.dataPresaCarico | date: 'dd/MM/yyyy HH:mm') : '—'
              }}</span>
            </div>
            <div class="detail-field">
              <span class="detail-label">Data consegna</span>
              <span class="detail-value">{{
                f.dataConsegna ? (f.dataConsegna | date: 'dd/MM/yyyy HH:mm') : '—'
              }}</span>
            </div>
            <div class="detail-field">
              <span class="detail-label">Quantità verificata a destino</span>
              <span class="detail-value" data-testid="fir-detail-quantita-verificata">
                @if (f.pesoEffettivo != null) {
                  {{ formattaQuantita(f.pesoEffettivo) }} {{ f.rifiuto.unitaMisura }}
                  @if (f.scostamentoPeso; as s) {
                    <span
                      class="detail-scostamento"
                      [class.detail-scostamento--oltre]="s.oltreSoglia"
                      data-testid="fir-detail-scostamento"
                    >
                      ({{ testoScostamento(s) }})
                    </span>
                  }
                } @else {
                  —
                }
              </span>
            </div>
          </div>
        </section>

        <!-- Parti coinvolte -->
        <section
          class="surface-card detail-section"
          aria-label="Parti coinvolte"
          data-guida="fir-dettaglio.parti"
        >
          <h2 class="section-title">Parti coinvolte</h2>
          <div class="parti-grid">
            <div class="parte-card" data-testid="fir-detail-produttore">
              <h3>Produttore</h3>
              <p class="parte-ragione">{{ f.produttore?.ragioneSociale || 'N/D' }}</p>
              <p class="parte-dettaglio">{{ identificativi(f.produttore) }}</p>
              @if (f.produttore?.indirizzo) {
                <p class="parte-dettaglio">{{ f.produttore?.indirizzo }}</p>
              }
              @if (puoCollegareParte(f, 'PRODUTTORE')) {
                <p-button
                  label="Collega all'anagrafica"
                  icon="pi pi-link"
                  size="small"
                  [outlined]="true"
                  (onClick)="apriCollegaParte('PRODUTTORE')"
                  data-testid="fir-detail-collega-produttore"
                />
              }
            </div>
            <div class="parte-card" data-testid="fir-detail-trasportatore">
              <h3>Trasportatore</h3>
              <p class="parte-ragione">{{ f.trasportatore?.ragioneSociale || 'N/D' }}</p>
              <p class="parte-dettaglio">{{ identificativi(f.trasportatore) }}</p>
              @if (f.trasportatore?.targaVeicolo) {
                <p class="parte-dettaglio">Targa {{ f.trasportatore?.targaVeicolo }}</p>
              }
              @if (puoCollegareParte(f, 'TRASPORTATORE')) {
                <p-button
                  label="Collega all'anagrafica"
                  icon="pi pi-link"
                  size="small"
                  [outlined]="true"
                  (onClick)="apriCollegaParte('TRASPORTATORE')"
                  data-testid="fir-detail-collega-trasportatore"
                />
              }
            </div>
            <div class="parte-card" data-testid="fir-detail-destinatario">
              <h3>Destinatario</h3>
              <p class="parte-ragione">{{ f.destinatario?.ragioneSociale || 'N/D' }}</p>
              <p class="parte-dettaglio">{{ identificativi(f.destinatario) }}</p>
              @if (f.destinatario?.indirizzo) {
                <p class="parte-dettaglio">{{ f.destinatario?.indirizzo }}</p>
              }
              @if (puoCollegareParte(f, 'DESTINATARIO')) {
                <p-button
                  label="Collega all'anagrafica"
                  icon="pi pi-link"
                  size="small"
                  [outlined]="true"
                  (onClick)="apriCollegaParte('DESTINATARIO')"
                  data-testid="fir-detail-collega-destinatario"
                />
              }
            </div>
          </div>
        </section>

        <!-- Dati rifiuto -->
        <section
          class="surface-card detail-section"
          aria-label="Dati rifiuto"
          data-guida="fir-dettaglio.rifiuto"
        >
          <h2 class="section-title">Dati rifiuto</h2>
          <div class="detail-grid" data-testid="fir-detail-rifiuto">
            <div class="detail-field">
              <span class="detail-label">Codice CER</span>
              <span class="detail-value cell-mono">{{ f.rifiuto.cerCode }}</span>
            </div>
            <div class="detail-field">
              <span class="detail-label">Quantità dichiarata</span>
              <span class="detail-value">{{ f.rifiuto.quantita }} {{ f.rifiuto.unitaMisura }}</span>
            </div>
            @if (f.rifiuto.statoFisico) {
              <div class="detail-field">
                <span class="detail-label">Stato fisico</span>
                <span class="detail-value">{{ f.rifiuto.statoFisico }}</span>
              </div>
            }
            @if (f.rifiuto.caratteristichePericolo) {
              <div class="detail-field">
                <span class="detail-label">Caratteristiche di pericolo HP</span>
                <span class="detail-value">{{ f.rifiuto.caratteristichePericolo }}</span>
              </div>
            }
            @if (f.rifiuto.numeroColli) {
              <div class="detail-field">
                <span class="detail-label">N° colli</span>
                <span class="detail-value">{{ f.rifiuto.numeroColli }}</span>
              </div>
            }
            @if (f.datiViaggio?.dichiarato?.quantita; as dq) {
              <div class="detail-field" data-testid="fir-detail-dichiarato-quantita">
                <span class="detail-label">Quantità dichiarata a RENTRI</span>
                <span class="detail-value"
                  >{{ dq.valore }} {{ dq.unitaMisura
                  }}{{ dq.numeroColli ? ' · ' + dq.numeroColli + ' colli' : ' · rinfusa' }}</span
                >
              </div>
            }
            @if (f.datiViaggio?.dichiarato?.trasporto?.targaAutomezzo; as dt) {
              <div class="detail-field" data-testid="fir-detail-dichiarato-trasporto">
                <span class="detail-label">Targa dichiarata a RENTRI</span>
                <span class="detail-value">{{ dt }}</span>
              </div>
            }
            @if (f.rifiuto.codiceOperazione) {
              <div class="detail-field">
                <span class="detail-label">Operazione destinatario R/D</span>
                <span class="detail-value">{{ f.rifiuto.codiceOperazione }}</span>
              </div>
            }
          </div>
          @if (f.annotazioni) {
            <div class="detail-field detail-field--full">
              <span class="detail-label">Annotazioni</span>
              <span class="detail-value">{{ f.annotazioni }}</span>
            </div>
          }
        </section>

        <!-- Stato verso RENTRI -->
        @if (mostraStatoRentri(f)) {
          <section
            class="surface-card detail-section"
            aria-label="Stato verso RENTRI"
            data-guida="fir-dettaglio.rentri"
          >
            <h2 class="section-title">Stato verso RENTRI</h2>
            @if (f.bloccatoInvio) {
              <p-tag
                severity="info"
                value="Importato: invio a RENTRI bloccato"
                icon="pi pi-lock"
                [pTooltip]="
                  f.motivoBloccoInvio ||
                  'Importato: invio a RENTRI bloccato fino alla riconciliazione'
                "
                data-testid="fir-detail-rentri-bloccato"
              />
            }
            <div class="rentri-status" data-testid="fir-detail-rentri-status">
              <app-rentri-sync-badge
                [numeroFir]="f.numeroProgressivo || f.id"
                [rentriSyncStatus]="f.rentriSyncStatus || 'PENDING'"
                [rentriNumeroFir]="f.rentriNumeroFir"
                [rentriNumeroFirProposto]="f.rentriNumeroFirProposto"
                [syncAttempts]="f.rentriSyncAttempts || 0"
                [lastSyncError]="f.rentriLastSyncError"
                [messaggioErrore]="f.rentriMessaggioErrore"
              />
            </div>
            @if (f.rentriMessaggioErrore) {
              <p-message
                severity="warn"
                [text]="f.rentriMessaggioErrore"
                styleClass="w-full mb-3"
                data-testid="fir-detail-rentri-messaggio-errore"
              />
            }
            @if (canFirmarePartenza(f)) {
              <div
                class="firma-in-attesa"
                role="status"
                data-testid="fir-detail-firma-partenza-banner"
              >
                <p class="firma-in-attesa__testo">
                  <i class="pi pi-pencil" aria-hidden="true"></i>
                  Firma RENTRI da completare: la partenza di questo formulario non è ancora firmata
                  su RENTRI, quindi il viaggio non risulta avviato presso l'ente.
                </p>
                @if (firmaCon(); as con) {
                  <p class="firma-in-attesa__testo" data-testid="fir-detail-firmerai-con">
                    Firmerai con: {{ con }}.
                  </p>
                }
                <div class="row-actions">
                  <p-button
                    [disabled]="!!motivoDigitale()"
                    [pTooltip]="motivoDigitale() ?? undefined"
                    tooltipPosition="top"
                    label="Firma la partenza su RENTRI"
                    icon="pi pi-pencil"
                    [loading]="firmaInCorso()"
                    (onClick)="firmaPartenza(f)"
                    data-testid="fir-detail-firma-partenza"
                  />
                </div>
              </div>
            }
            @if (canFirmareAnnotazione(f)) {
              <div
                class="firma-in-attesa"
                role="status"
                data-testid="fir-detail-firma-annotazione-banner"
              >
                <p class="firma-in-attesa__testo">
                  <i class="pi pi-pencil" aria-hidden="true"></i>
                  Firma RENTRI da completare: l'annotazione è stata registrata presso l'ente ma non
                  è ancora firmata. Stai per firmare questo testo:
                </p>
                <blockquote
                  class="firma-in-attesa__testo"
                  data-testid="fir-detail-firma-annotazione-testo"
                >
                  {{ annotazioneDaFirmare() }}
                </blockquote>
                @if (annotazioneDaVerificare()) {
                  <p
                    class="firma-in-attesa__testo"
                    data-testid="fir-detail-firma-annotazione-verifica"
                  >
                    <i class="pi pi-info-circle" aria-hidden="true"></i>
                    L'esito dell'invio non era arrivato: prima di chiedere la firma WasteFlow
                    verifica presso l'ente che l'annotazione in attesa sia proprio questa.
                  </p>
                }
                <div class="row-actions">
                  <p-button
                    [disabled]="!!motivoDigitale()"
                    [pTooltip]="motivoDigitale() ?? undefined"
                    tooltipPosition="top"
                    label="Firma l'annotazione"
                    icon="pi pi-pencil"
                    [loading]="firmaInCorso()"
                    (onClick)="firmaAnnotazione(f)"
                    data-testid="fir-detail-firma-annotazione"
                  />
                </div>
              </div>
            }
            @if (canFirmareSostaTecnica(f)) {
              <div
                class="firma-in-attesa"
                role="status"
                data-testid="fir-detail-firma-sosta-tecnica-banner"
              >
                <p class="firma-in-attesa__testo">
                  <i class="pi pi-pencil" aria-hidden="true"></i>
                  Firma RENTRI da completare: la sosta tecnica è stata registrata presso l'ente ma
                  non è ancora firmata. Stai per firmare come trasportatore questa sosta:
                </p>
                <blockquote
                  class="firma-in-attesa__testo"
                  data-testid="fir-detail-firma-sosta-tecnica-testo"
                >
                  {{ sostaDaFirmare() }}
                </blockquote>
                @if (sostaDaVerificare()) {
                  <p
                    class="firma-in-attesa__testo"
                    data-testid="fir-detail-firma-sosta-tecnica-verifica"
                  >
                    <i class="pi pi-info-circle" aria-hidden="true"></i>
                    L'esito dell'invio non era arrivato: prima di chiedere la firma WasteFlow
                    verifica presso l'ente che la sosta in attesa sia proprio questa.
                  </p>
                }
                <div class="row-actions">
                  <p-button
                    [disabled]="!!motivoDigitale()"
                    [pTooltip]="motivoDigitale() ?? undefined"
                    tooltipPosition="top"
                    label="Firma la sosta tecnica"
                    icon="pi pi-pencil"
                    [loading]="firmaInCorso()"
                    (onClick)="firmaSostaTecnica(f)"
                    data-testid="fir-detail-firma-sosta-tecnica"
                  />
                </div>
              </div>
            }
            @if (canVerificareSostaTecnica(f)) {
              <div
                class="firma-in-attesa"
                role="status"
                data-testid="fir-detail-sosta-tecnica-verifica"
              >
                <p class="firma-in-attesa__testo">
                  <i class="pi pi-info-circle" aria-hidden="true"></i>
                  L'esito dell'invio della sosta tecnica non è arrivato. WasteFlow non la reinvia da
                  solo: controlla con l'ente se la sosta è stata registrata.
                </p>
                <div class="row-actions">
                  <p-button
                    [disabled]="!!motivoDigitale()"
                    [pTooltip]="motivoDigitale() ?? undefined"
                    tooltipPosition="top"
                    label="Verifica con l'ente"
                    icon="pi pi-refresh"
                    [loading]="verificaSostaInCorso()"
                    (onClick)="verificaSostaTecnica(f)"
                    data-testid="fir-detail-sosta-tecnica-verifica-btn"
                  />
                </div>
              </div>
            }
            @if (canFirmareTrasbordoTotale(f)) {
              <div
                class="firma-in-attesa"
                role="status"
                data-testid="fir-detail-firma-trasbordo-totale-banner"
              >
                <p class="firma-in-attesa__testo">
                  <i class="pi pi-pencil" aria-hidden="true"></i>
                  Un trasportatore ha dichiarato il trasbordo totale del rifiuto a favore della tua
                  azienda. Firmando come nuovo trasportatore prendi in carico il rifiuto: la firma è
                  tua e solo tua. Prima di firmare controlla i dati sul portale RENTRI.
                </p>
                <div class="row-actions">
                  <p-button
                    [disabled]="!!motivoDigitale()"
                    [pTooltip]="motivoDigitale() ?? undefined"
                    tooltipPosition="top"
                    label="Firma il trasbordo totale"
                    icon="pi pi-pencil"
                    [loading]="firmaInCorso()"
                    (onClick)="firmaTrasbordoTotale(f)"
                    data-testid="fir-detail-firma-trasbordo-totale"
                  />
                </div>
              </div>
            }
            @if (trasbordoInAttesaDelNuovo(f)) {
              <div
                class="firma-in-attesa"
                role="status"
                data-testid="fir-detail-trasbordo-totale-in-attesa"
              >
                <p class="firma-in-attesa__testo">
                  <i class="pi pi-clock" aria-hidden="true"></i>
                  Trasbordo totale dichiarato: {{ trasbordoDichiarato() }}. Resta da firmare al
                  nuovo trasportatore, che deve confermare dal suo accesso o dall'app RENTRI FIR
                  Digitale.
                </p>
              </div>
            }
            @if (canVerificareTrasbordoTotale(f)) {
              <div
                class="firma-in-attesa"
                role="status"
                data-testid="fir-detail-trasbordo-totale-verifica"
              >
                <p class="firma-in-attesa__testo">
                  <i class="pi pi-info-circle" aria-hidden="true"></i>
                  L'esito dell'invio del trasbordo totale non è arrivato. WasteFlow non lo reinvia
                  da solo: controlla con l'ente se il trasbordo è stato registrato.
                </p>
                <div class="row-actions">
                  <p-button
                    [disabled]="!!motivoDigitale()"
                    [pTooltip]="motivoDigitale() ?? undefined"
                    tooltipPosition="top"
                    label="Verifica con l'ente"
                    icon="pi pi-refresh"
                    [loading]="verificaTrasbordoInCorso()"
                    (onClick)="verificaTrasbordoTotale(f)"
                    data-testid="fir-detail-trasbordo-totale-verifica-btn"
                  />
                </div>
              </div>
            }
            @if (canFirmareDestinatarioSuccessivo(f)) {
              <div
                class="firma-in-attesa"
                role="status"
                data-testid="fir-detail-firma-destinatario-successivo-banner"
              >
                <p class="firma-in-attesa__testo">
                  <i class="pi pi-pencil" aria-hidden="true"></i>
                  Firma RENTRI da completare: il nuovo destinatario {{ destinatarioDaFirmare() }} è
                  stato registrato presso l'ente ma i suoi dati non sono ancora firmati. Il
                  destinatario di partenza resta quello del formulario.
                </p>
                <div class="row-actions">
                  <p-button
                    [disabled]="!!motivoDigitale()"
                    [pTooltip]="motivoDigitale() ?? undefined"
                    tooltipPosition="top"
                    label="Firma il nuovo destinatario"
                    icon="pi pi-pencil"
                    [loading]="firmaInCorso()"
                    (onClick)="firmaNuovoDestinatario(f)"
                    data-testid="fir-detail-firma-destinatario-successivo"
                  />
                </div>
              </div>
            }
            @if (canVerificareNuovoDestinatario(f)) {
              <div
                class="firma-in-attesa"
                role="status"
                data-testid="fir-detail-destinatario-successivo-verifica"
              >
                <p class="firma-in-attesa__testo">
                  <i class="pi pi-info-circle" aria-hidden="true"></i>
                  L'esito dell'invio del nuovo destinatario non è arrivato. WasteFlow non lo reinvia
                  da solo: controlla con l'ente se il destinatario è stato registrato.
                </p>
                <div class="row-actions">
                  <p-button
                    [disabled]="!!motivoDigitale()"
                    [pTooltip]="motivoDigitale() ?? undefined"
                    tooltipPosition="top"
                    label="Verifica con l'ente"
                    icon="pi pi-refresh"
                    [loading]="verificaDestinatarioInCorso()"
                    (onClick)="verificaNuovoDestinatario(f)"
                    data-testid="fir-detail-destinatario-successivo-verifica-btn"
                  />
                </div>
              </div>
            }
            @if (canFirmareTrasbordoParziale(f)) {
              <div
                class="firma-in-attesa"
                role="status"
                data-testid="fir-detail-firma-trasbordo-parziale-banner"
              >
                <p class="firma-in-attesa__testo">
                  <i class="pi pi-pencil" aria-hidden="true"></i>
                  Firma RENTRI da completare: il trasbordo parziale ({{
                    trasbordoParzialeDichiarato()
                  }}) è stato registrato presso l'ente ma non è ancora firmato. La firma è del
                  trasportatore che effettua il trasbordo.
                </p>
                <div class="row-actions">
                  <p-button
                    [disabled]="!!motivoDigitale()"
                    [pTooltip]="motivoDigitale() ?? undefined"
                    tooltipPosition="top"
                    label="Firma il trasbordo parziale"
                    icon="pi pi-pencil"
                    [loading]="firmaInCorso()"
                    (onClick)="firmaTrasbordoParziale(f)"
                    data-testid="fir-detail-firma-trasbordo-parziale"
                  />
                </div>
              </div>
            }
            @if (sessioneFirma(); as sessione) {
              <div
                class="firma-in-attesa"
                role="status"
                aria-live="polite"
                data-testid="fir-detail-firma-in-attesa"
              >
                @if (sessione.stato === 'RIFIUTATA') {
                  <p class="firma-in-attesa__testo" data-testid="fir-detail-firma-rifiutata">
                    <i class="pi pi-times-circle" aria-hidden="true"></i>
                    La firma è stata rifiutata sull'app RENTRI FIR Digitale. Non è stato firmato
                    nulla: puoi chiederla di nuovo oppure annullare la richiesta.
                  </p>
                } @else if (sessione.scaduta) {
                  <p class="firma-in-attesa__testo" data-testid="fir-detail-firma-scaduta">
                    <i class="pi pi-clock" aria-hidden="true"></i>
                    La richiesta di firma è scaduta alle {{ sessione.scadenza | date: 'HH:mm' }}.
                    Non è stato firmato nulla: puoi chiederla di nuovo oppure annullare la
                    richiesta.
                  </p>
                } @else if (sessione.firmatario?.origine === 'PERSONA') {
                  <p class="firma-in-attesa__testo" data-testid="fir-detail-firma-attesa-persona">
                    <i class="pi pi-mobile" aria-hidden="true"></i>
                    In attesa della conferma di
                    <strong>{{ sessione.firmatario?.nome || 'la persona collegata' }}</strong>
                    sull'app RENTRI FIR Digitale, scade alle
                    {{ sessione.scadenza | date: 'HH:mm' }}.
                  </p>
                } @else if (sessione.firmatario?.origine === 'AZIENDA') {
                  <p class="firma-in-attesa__testo" data-testid="fir-detail-firma-attesa-azienda">
                    <i class="pi pi-mobile" aria-hidden="true"></i>
                    In attesa della conferma sull'app RENTRI FIR Digitale con la credenziale
                    dell'azienda, scade alle {{ sessione.scadenza | date: 'HH:mm' }}.
                  </p>
                } @else {
                  <p class="firma-in-attesa__testo">
                    <i class="pi pi-mobile" aria-hidden="true"></i>
                    In attesa della tua conferma sull'app RENTRI FIR Digitale, scade alle
                    {{ sessione.scadenza | date: 'HH:mm' }}.
                  </p>
                }
                <div class="row-actions">
                  @if (sessione.scaduta) {
                    <p-button
                      [disabled]="!!motivoDigitale()"
                      [pTooltip]="motivoDigitale() ?? undefined"
                      tooltipPosition="top"
                      label="Richiedi di nuovo la firma"
                      icon="pi pi-refresh"
                      [loading]="firmaInCorso()"
                      (onClick)="riprendiFirma(f, sessione, true)"
                      data-testid="fir-detail-firma-richiedi-di-nuovo"
                    />
                  } @else {
                    <p-button
                      [disabled]="!!motivoDigitale()"
                      [pTooltip]="motivoDigitale() ?? undefined"
                      tooltipPosition="top"
                      label="Ho confermato, controlla"
                      icon="pi pi-check"
                      [loading]="firmaInCorso()"
                      (onClick)="riprendiFirma(f, sessione, false)"
                      data-testid="fir-detail-firma-riprendi"
                    />
                  }
                  <p-button
                    label="Annulla la richiesta"
                    icon="pi pi-times"
                    severity="secondary"
                    [outlined]="true"
                    [disabled]="firmaInCorso() || !!motivoDigitale()"
                    [pTooltip]="motivoDigitale() ?? undefined"
                    tooltipPosition="top"
                    (onClick)="annullaRichiestaFirma(f)"
                    data-testid="fir-detail-firma-annulla-richiesta"
                  />
                </div>
              </div>
            }
            <ng-container *ngTemplateOutlet="numeroUfficialeTpl; context: { $implicit: f }" />
          </section>
        }

        @if (mostraNumeroUfficiale(f)) {
          <section class="surface-card detail-section" aria-label="Legame RENTRI">
            <h2 class="section-title">Legame RENTRI</h2>
            <ng-container *ngTemplateOutlet="numeroUfficialeTpl; context: { $implicit: f }" />
          </section>
        }

        <ng-template #numeroUfficialeTpl let-f>
          <div class="detail-grid">
            <div class="detail-field">
              <span class="detail-label">Numero FIR ufficiale</span>
              <span
                class="detail-value"
                [class.cell-mono]="!!f.rentriNumeroFir"
                data-testid="fir-detail-rentri-numero-ufficiale"
              >
                {{ f.rentriNumeroFir || 'Non ancora assegnato' }}
              </span>
            </div>
            @if (f.rentriNumeroFirProposto && !f.rentriNumeroFir) {
              <div class="detail-field">
                <span class="detail-label">Numero proposto (da confermare)</span>
                <span
                  class="detail-value cell-mono"
                  data-testid="fir-detail-rentri-numero-proposto"
                >
                  {{ f.rentriNumeroFirProposto }}
                </span>
              </div>
            }
            @if (f.rentriOrigineLegame) {
              <div class="detail-field">
                <span class="detail-label">Origine del legame</span>
                <span class="detail-value" data-testid="fir-detail-rentri-origine">
                  {{ getOrigineLegameLabel(f.rentriOrigineLegame) }}
                </span>
              </div>
            }
          </div>
        </ng-template>

        <!-- Azioni disponibili -->
        @if (haAzioni(f)) {
          <section
            class="surface-card detail-section"
            aria-label="Azioni disponibili"
            data-guida="fir-dettaglio.azioni"
          >
            <h2 class="section-title">Azioni disponibili</h2>
            @if (motivoDigitale(); as motivo) {
              <p class="continuita-nota" role="note" data-testid="fir-detail-continuita-nota">
                <i class="pi pi-info-circle" aria-hidden="true"></i>
                <span>Azioni digitali sospese. {{ motivo }}</span>
              </p>
            }
            <div class="row-actions" data-testid="fir-detail-actions">
              @if (f.continuita && f.stato !== FIRStato.BOZZA && f.stato !== FIRStato.ANNULLATO) {
                <p-button
                  label="Stampa il FIR cartaceo (4 copie)"
                  icon="pi pi-print"
                  [loading]="stampaCartaceaInCorso()"
                  (onClick)="stampaCartaceo(f)"
                  data-testid="fir-detail-stampa-cartaceo"
                  [attr.aria-label]="
                    'Stampa il formulario cartaceo ' +
                    (f.numeroProgressivo || f.id) +
                    ' in quattro copie'
                  "
                />
                <p-button
                  label="Voce di riallineamento"
                  icon="pi pi-list-check"
                  [outlined]="true"
                  routerLink="/rentri/continuita"
                  [queryParams]="{ fir: f.id }"
                  fragment="riallineamento"
                  data-testid="fir-detail-riallineamento"
                  [attr.aria-label]="
                    'Apri la voce di riallineamento del FIR ' + (f.numeroProgressivo || f.id)
                  "
                />
              }
              @if (puoModificare(f)) {
                <p-button
                  label="Modifica"
                  icon="pi pi-pencil"
                  [outlined]="true"
                  (onClick)="modifica(f)"
                  data-testid="fir-detail-modifica"
                  [attr.aria-label]="'Modifica FIR ' + (f.numeroProgressivo || f.id)"
                />
              }
              @if (puoOperare() && f.stato === 'BOZZA') {
                <p-button
                  [loading]="azioneInCorso()"
                  label="Emetti"
                  icon="pi pi-send"
                  (onClick)="emettiFIR(f)"
                  data-testid="fir-detail-emetti"
                  [attr.aria-label]="'Emetti FIR ' + (f.numeroProgressivo || f.id)"
                />
              }
              @if (puoOperare() && f.stato === 'EMESSO' && !canFirmarePartenza(f)) {
                <p-button
                  [loading]="azioneInCorso()"
                  label="Presa in carico"
                  icon="pi pi-truck"
                  (onClick)="presaInCarico(f)"
                  data-testid="fir-detail-presa-in-carico"
                  [attr.aria-label]="'Presa in carico FIR ' + (f.numeroProgressivo || f.id)"
                />
              }
              @if (puoConfermareConsegna(f)) {
                <p-button
                  label="Conferma consegna"
                  icon="pi pi-check"
                  (onClick)="apriConsegna()"
                  data-testid="fir-detail-conferma-consegna"
                  [attr.aria-label]="'Conferma consegna FIR ' + (f.numeroProgressivo || f.id)"
                />
              }
              @if (f.bloccatoInvio && mostraStatoRentri(f)) {
                <p-button
                  label="Trasmetti a RENTRI"
                  icon="pi pi-send"
                  [outlined]="true"
                  [disabled]="true"
                  [pTooltip]="
                    f.motivoBloccoInvio ||
                    'Importato: invio a RENTRI bloccato fino alla riconciliazione'
                  "
                  data-testid="fir-detail-rentri-trasmetti-bloccato"
                  [attr.aria-label]="
                    'Trasmissione a RENTRI bloccata per il FIR importato ' +
                    (f.numeroProgressivo || f.id)
                  "
                />
              }
              @if (canTrasmettereRentri(f)) {
                <p-button
                  [disabled]="!!motivoDigitale()"
                  [pTooltip]="motivoDigitale() ?? undefined"
                  tooltipPosition="top"
                  label="Trasmetti a RENTRI"
                  icon="pi pi-send"
                  [outlined]="true"
                  (onClick)="trasmettiRENTRI(f)"
                  data-testid="fir-detail-rentri-trasmetti"
                  [attr.aria-label]="'Trasmetti a RENTRI il FIR ' + (f.numeroProgressivo || f.id)"
                />
              }
              @if (canRiprovareRentri(f)) {
                <p-button
                  [disabled]="!!motivoDigitale()"
                  [pTooltip]="motivoDigitale() ?? undefined"
                  tooltipPosition="top"
                  label="Riprova"
                  icon="pi pi-refresh"
                  severity="warning"
                  [outlined]="true"
                  (onClick)="trasmettiRENTRI(f)"
                  data-testid="fir-detail-rentri-riprova"
                  [attr.aria-label]="
                    'Riprova la trasmissione RENTRI del FIR ' + (f.numeroProgressivo || f.id)
                  "
                />
              }
              @if (mostraRitrasmettiDopoVerifica(f)) {
                <p-button
                  [disabled]="!!motivoDigitale()"
                  [pTooltip]="motivoDigitale() ?? undefined"
                  tooltipPosition="top"
                  label="Ritrasmetti"
                  icon="pi pi-send"
                  severity="warning"
                  [outlined]="true"
                  (onClick)="ritrasmettiDopoVerifica(f)"
                  data-testid="fir-detail-rentri-ritrasmetti-dopo-verifica"
                  [attr.aria-label]="
                    'Ritrasmetti a RENTRI il FIR ' +
                    (f.numeroProgressivo || f.id) +
                    ' dopo la verifica sul portale'
                  "
                />
              }
              @if (mostraRileggiEsito(f)) {
                <p-button
                  [disabled]="!!motivoDigitale()"
                  [pTooltip]="motivoDigitale() ?? undefined"
                  tooltipPosition="top"
                  label="Rileggi esito"
                  icon="pi pi-replay"
                  severity="warning"
                  [outlined]="true"
                  (onClick)="rileggiEsito(f)"
                  data-testid="fir-detail-rentri-rileggi-esito"
                  [attr.aria-label]="
                    'Rileggi esito RENTRI del FIR ' + (f.numeroProgressivo || f.id)
                  "
                />
              }
              @if (mostraVaiAlCertificato(f)) {
                <p-button
                  label="Vai al certificato"
                  icon="pi pi-id-card"
                  severity="danger"
                  [outlined]="true"
                  routerLink="/rentri/certificato"
                  data-testid="fir-detail-rentri-vedi-certificato"
                  aria-label="Vai alla pagina del certificato RENTRI"
                />
              }
              @if (canConfermareLegameRentri(f)) {
                <p-button
                  label="Conferma il legame"
                  icon="pi pi-check-circle"
                  severity="info"
                  [outlined]="true"
                  (onClick)="confermaLegameRENTRI(f)"
                  data-testid="fir-detail-rentri-conferma-legame"
                  [attr.aria-label]="
                    'Conferma il legame RENTRI del FIR ' + (f.numeroProgressivo || f.id)
                  "
                />
              }
              @if (canRilasciareLegameRentri(f)) {
                <p-button
                  label="Rilascia legame RENTRI"
                  icon="pi pi-unlink"
                  severity="danger"
                  [outlined]="true"
                  (onClick)="rilasciaLegameRENTRI(f)"
                  data-testid="fir-detail-rentri-rilascia-legame"
                  [attr.aria-label]="
                    'Rilascia il legame RENTRI del FIR ' + (f.numeroProgressivo || f.id)
                  "
                />
              }
              @if (canAccettareCarico(f)) {
                <p-button
                  [disabled]="!!motivoDigitale()"
                  [pTooltip]="motivoDigitale() ?? undefined"
                  tooltipPosition="top"
                  label="Accetta il carico"
                  icon="pi pi-inbox"
                  severity="success"
                  [outlined]="true"
                  (onClick)="apriDialogAccettazione(f)"
                  data-testid="fir-detail-rentri-accetta-carico"
                  [attr.aria-label]="
                    'Accetta o respingi il carico del FIR ' + (f.numeroProgressivo || f.id)
                  "
                />
              }
              @if (canIndicareQuantita(f)) {
                <p-button
                  [disabled]="!!motivoDigitale()"
                  [pTooltip]="motivoDigitale() ?? undefined"
                  tooltipPosition="top"
                  [label]="etichettaQuantita()"
                  icon="pi pi-box"
                  [outlined]="true"
                  (onClick)="apriDialogQuantita(f)"
                  data-testid="fir-detail-rentri-indica-quantita"
                  [attr.aria-label]="
                    'Indica o correggi la quantità del FIR ' + (f.numeroProgressivo || f.id)
                  "
                />
              }
              @if (canIndicareTrasporto(f)) {
                <p-button
                  [disabled]="!!motivoDigitale()"
                  [pTooltip]="motivoDigitale() ?? undefined"
                  tooltipPosition="top"
                  [label]="etichettaTrasporto()"
                  icon="pi pi-truck"
                  [outlined]="true"
                  (onClick)="apriDialogTrasporto(f)"
                  data-testid="fir-detail-rentri-indica-trasporto"
                  [attr.aria-label]="
                    'Indica o correggi i dati del trasporto del FIR ' +
                    (f.numeroProgressivo || f.id)
                  "
                />
              }
              @if (canAggiungereAnnotazione(f)) {
                <p-button
                  [disabled]="!!motivoDigitale()"
                  [pTooltip]="motivoDigitale() ?? undefined"
                  tooltipPosition="top"
                  label="Aggiungi un'annotazione"
                  icon="pi pi-comment"
                  [outlined]="true"
                  (onClick)="apriDialogAnnotazione()"
                  data-testid="fir-detail-rentri-aggiungi-annotazione"
                  [attr.aria-label]="
                    'Aggiungi una annotazione al FIR ' + (f.numeroProgressivo || f.id)
                  "
                />
              }
              @if (canDichiararSostaTecnica(f)) {
                <p-button
                  [disabled]="!!motivoDigitale()"
                  [pTooltip]="motivoDigitale() ?? undefined"
                  tooltipPosition="top"
                  label="Dichiara una sosta tecnica"
                  icon="pi pi-clock"
                  [outlined]="true"
                  (onClick)="apriDialogSostaTecnica()"
                  data-testid="fir-detail-rentri-dichiara-sosta-tecnica"
                  [attr.aria-label]="
                    'Dichiara una sosta tecnica del FIR ' + (f.numeroProgressivo || f.id)
                  "
                />
              }
              @if (canDichiararTrasbordoTotale(f)) {
                <p-button
                  [disabled]="!!motivoDigitale()"
                  [pTooltip]="motivoDigitale() ?? undefined"
                  tooltipPosition="top"
                  label="Trasbordo totale"
                  icon="pi pi-arrow-right-arrow-left"
                  [outlined]="true"
                  (onClick)="apriDialogTrasbordoTotale(f)"
                  data-testid="fir-detail-rentri-dichiara-trasbordo-totale"
                  [attr.aria-label]="
                    'Dichiara il trasbordo totale del FIR ' + (f.numeroProgressivo || f.id)
                  "
                />
              }
              @if (canIndicareNuovoDestinatario(f)) {
                <p-button
                  [disabled]="!!motivoDigitale()"
                  [pTooltip]="motivoDigitale() ?? undefined"
                  tooltipPosition="top"
                  label="Nuovo destinatario"
                  icon="pi pi-truck"
                  [outlined]="true"
                  (onClick)="apriDialogNuovoDestinatario(f)"
                  data-testid="fir-detail-rentri-indica-nuovo-destinatario"
                  [attr.aria-label]="
                    'Indica il nuovo destinatario del FIR ' + (f.numeroProgressivo || f.id)
                  "
                />
              }
              @if (canDichiararTrasbordoParziale(f)) {
                <p-button
                  [disabled]="!!motivoDigitale()"
                  [pTooltip]="motivoDigitale() ?? undefined"
                  tooltipPosition="top"
                  label="Trasbordo parziale"
                  icon="pi pi-share-alt"
                  [outlined]="true"
                  (onClick)="apriDialogTrasbordoParziale(f)"
                  data-testid="fir-detail-rentri-dichiara-trasbordo-parziale"
                  [attr.aria-label]="
                    'Dichiara il trasbordo parziale del FIR ' + (f.numeroProgressivo || f.id)
                  "
                />
              }
              @if (canAnnullareRentri(f)) {
                <p-button
                  [disabled]="!!motivoDigitale() && !f.continuita"
                  [pTooltip]="(f.continuita ? null : motivoDigitale()) ?? undefined"
                  tooltipPosition="top"
                  label="Annulla il formulario"
                  icon="pi pi-ban"
                  severity="danger"
                  [outlined]="true"
                  (onClick)="apriDialogAnnullamento()"
                  data-testid="fir-detail-rentri-annulla-formulario"
                  [attr.aria-label]="
                    'Annulla il formulario RENTRI del FIR ' + (f.numeroProgressivo || f.id)
                  "
                />
              }
              @if (canScaricarePdfRentri(f)) {
                <p-button
                  label="Scarica il PDF"
                  icon="pi pi-file-pdf"
                  [outlined]="true"
                  [loading]="pdfScaricamentoInCorso()"
                  (onClick)="scaricaPdfRentri(f)"
                  data-testid="fir-detail-rentri-scarica-pdf"
                  [attr.aria-label]="
                    'Scarica il PDF del formulario RENTRI del FIR ' + (f.numeroProgressivo || f.id)
                  "
                />
                <p-button
                  [disabled]="!!motivoDigitale()"
                  [pTooltip]="motivoDigitale() ?? undefined"
                  tooltipPosition="top"
                  label="Scarica xFIR"
                  icon="pi pi-download"
                  [outlined]="true"
                  [loading]="xfirScaricamentoInCorso()"
                  (onClick)="scaricaXfirRentri(f)"
                  data-testid="fir-detail-rentri-scarica-xfir"
                  [attr.aria-label]="
                    'Scarica xFIR del formulario RENTRI del FIR ' + (f.numeroProgressivo || f.id)
                  "
                />
                <p-button
                  [disabled]="!!motivoDigitale()"
                  [pTooltip]="motivoDigitale() ?? undefined"
                  tooltipPosition="top"
                  label="Valida xFIR"
                  icon="pi pi-verified"
                  [outlined]="true"
                  severity="secondary"
                  [loading]="xfirValidazioneInCorso()"
                  (onClick)="validaXfirRentri(f)"
                  data-testid="fir-detail-rentri-valida-xfir"
                  [attr.aria-label]="
                    'Fai validare xFIR dall ente per il FIR ' + (f.numeroProgressivo || f.id)
                  "
                />
                @if (copieFir()?.puoRestituire) {
                  <p-button
                    [disabled]="!!motivoDigitale()"
                    [pTooltip]="motivoDigitale() ?? undefined"
                    tooltipPosition="top"
                    label="Restituisci la copia"
                    icon="pi pi-send"
                    [outlined]="true"
                    [loading]="copiaInCorso() === 'restituisci'"
                    (onClick)="restituisciCopiaRentri(f)"
                    data-testid="fir-detail-rentri-restituisci-copia"
                    [attr.aria-label]="
                      'Restituisci all’ente la copia digitale del FIR ' +
                      (f.numeroProgressivo || f.id)
                    "
                  />
                }
                @for (ruolo of copieFir()?.ruoliDaConfermare ?? []; track ruolo) {
                  <p-button
                    [disabled]="!!motivoDigitale()"
                    [pTooltip]="motivoDigitale() ?? undefined"
                    tooltipPosition="top"
                    [label]="etichettaConfermaCopia(ruolo)"
                    icon="pi pi-check-circle"
                    [outlined]="true"
                    [loading]="copiaInCorso() === ruolo"
                    (onClick)="confermaCopiaRentri(f, ruolo)"
                    [attr.data-testid]="'fir-detail-rentri-conferma-copia-' + ruolo.toLowerCase()"
                    [attr.aria-label]="
                      'Conferma la presa visione della copia digitale del FIR ' +
                      (f.numeroProgressivo || f.id) +
                      ' come ' +
                      nomeRuoloCopia(ruolo)
                    "
                  />
                }
                <p-button
                  [disabled]="!!motivoDigitale()"
                  [pTooltip]="motivoDigitale() ?? undefined"
                  tooltipPosition="top"
                  label="Controlla le copie"
                  icon="pi pi-sync"
                  [outlined]="true"
                  severity="secondary"
                  [loading]="copiaInCorso() === 'aggiorna'"
                  (onClick)="aggiornaCopieRentri(f)"
                  data-testid="fir-detail-rentri-aggiorna-copie"
                  [attr.aria-label]="
                    'Controlla presso l’ente le copie digitali del FIR ' +
                    (f.numeroProgressivo || f.id)
                  "
                />
                <p-button
                  label="Aggiorna lo stato"
                  icon="pi pi-refresh"
                  [outlined]="true"
                  severity="secondary"
                  [loading]="aggiornamentoStatoInCorso()"
                  (onClick)="aggiornaStatoRentri(f)"
                  data-testid="fir-detail-rentri-aggiorna-stato"
                  [attr.aria-label]="
                    'Aggiorna lo stato RENTRI del FIR ' + (f.numeroProgressivo || f.id)
                  "
                />
              }
            </div>
          </section>
        }

        <!-- Allegati del formulario (R3 Task 6) -->
        @if (canGestireAllegati(f)) {
          <section class="surface-card detail-section" aria-label="Allegati del formulario">
            <h2 class="section-title">Allegati</h2>

            <div class="field mb-3">
              <label for="fir-allegati-upload" class="block mb-2"
                >Aggiungi un allegato (solo PDF, max 1 MB)</label
              >
              <input
                id="fir-allegati-upload"
                type="file"
                accept="application/pdf"
                [disabled]="allegatiCaricamentoInCorso() || !!motivoDigitale()"
                [attr.title]="motivoDigitale()"
                (change)="onFileSelezionatoAllegato($event, f)"
                data-testid="fir-detail-allegati-upload-input"
                aria-describedby="fir-allegati-upload-hint"
              />
              <small id="fir-allegati-upload-hint" class="block mt-1 text-tertiary">
                Il file viene inviato a RENTRI: nessuna firma richiesta.
              </small>
            </div>

            @if (allegatiCaricamentoInCorso()) {
              <p-progressSpinner styleClass="small-spinner" strokeWidth="4" />
            }

            <ul class="allegati-list" data-testid="fir-detail-allegati-list">
              @for (allegato of allegati(); track allegato.id) {
                <li
                  class="allegati-row"
                  [attr.data-testid]="'fir-detail-allegati-row-' + allegato.id"
                >
                  <span class="allegati-nome">{{ allegato.filename }}</span>
                  <span class="allegati-dimensione"
                    >{{ (allegato.sizeBytes / 1024).toFixed(0) }} KB</span
                  >
                  <p-button
                    [disabled]="!!motivoDigitale()"
                    [pTooltip]="motivoDigitale() ?? undefined"
                    tooltipPosition="top"
                    label="Elimina"
                    icon="pi pi-trash"
                    severity="danger"
                    [outlined]="true"
                    [loading]="allegatoEliminazioneInCorso() === allegato.id"
                    (onClick)="eliminaAllegatoFir(f, allegato)"
                    [attr.data-testid]="'fir-detail-allegati-elimina-' + allegato.id"
                    [attr.aria-label]="'Elimina allegato ' + allegato.filename"
                  />
                </li>
              } @empty {
                <li class="allegati-vuoto">Nessun allegato caricato.</li>
              }
            </ul>
          </section>
        }

        <!-- Storico delle operazioni inviate a RENTRI (FIR in viaggio, P2) -->
        @if (mostraStoricoViaggio(f)) {
          <section
            class="surface-card detail-section"
            aria-label="Storico delle operazioni inviate a RENTRI"
            data-testid="fir-detail-storico-viaggio"
          >
            <h2 class="section-title">Storico delle operazioni</h2>
            <ul class="storico-list">
              @for (e of eventi(); track e.id) {
                <li class="storico-row" [attr.data-testid]="'fir-detail-storico-riga-' + e.id">
                  <span class="storico-quando">{{ e.createdAt | date: 'dd/MM/yyyy HH:mm' }}</span>
                  <span class="storico-cosa">{{ etichettaEvento(e.operazione) }}</span>
                  <span
                    class="storico-esito"
                    [class.storico-esito--ko]="e.esito === 'RIFIUTATA' || e.esito === 'INCERTA'"
                    >{{ etichettaEsitoEvento(e.esito) }}</span
                  >
                  @if (e.statoFormularioDopo) {
                    <span class="storico-stato">Stato: {{ e.statoFormularioDopo }}</span>
                  }
                </li>
              } @empty {
                <li class="allegati-vuoto" data-testid="fir-detail-storico-vuoto">
                  Nessuna operazione inviata da WasteFlow.
                </li>
              }
            </ul>
          </section>
        }

        <!-- xFIR archiviato (FIR in viaggio, P9): una riga per versione, con l'esito della validazione dell'ente -->
        @if (xfirVersioni().length > 0) {
          <section
            class="surface-card detail-section"
            aria-label="xFIR archiviato"
            data-testid="fir-detail-xfir"
          >
            <h2 class="section-title">xFIR archiviato</h2>
            <p class="text-tertiary">
              L'xFIR cambia a ogni firma: qui restano le versioni scaricate dall'ente.
            </p>
            <ul>
              @for (v of xfirVersioni(); track v.id) {
                <li [attr.data-testid]="'fir-detail-xfir-versione-' + v.id">
                  {{ v.scaricatoIl | date: 'dd/MM/yyyy HH:mm' }}
                  @if (v.statoFormulario) {
                    — stato {{ v.statoFormulario }}
                  }
                  — {{ formattaDimensioneXfir(v.dimensione) }} ({{
                    v.origine === 'AUTOMATICO' ? 'scaricato in automatico' : 'scaricato da te'
                  }})
                  <p-button
                    label="Scarica"
                    icon="pi pi-download"
                    [text]="true"
                    size="small"
                    (onClick)="scaricaXfirArchiviato(f, v)"
                    [attr.data-testid]="'fir-detail-xfir-scarica-' + v.id"
                    [attr.aria-label]="
                      'Scarica la versione archiviata dell xFIR del ' +
                      (v.scaricatoIl | date: 'dd/MM/yyyy HH:mm')
                    "
                  />
                  —
                  @if (v.validazione === null) {
                    <span class="text-tertiary">non ancora validato dall'ente</span>
                  } @else if (v.validazione.valido) {
                    <strong>validato dall'ente</strong>
                  } @else {
                    <strong>rifiutato dall'ente in validazione</strong>
                    @if (v.validazione.messaggi.length > 0) {
                      <ul>
                        @for (m of v.validazione.messaggi; track $index) {
                          <li>{{ m.codice_messaggio || m.campo || 'errore non specificato' }}</li>
                        }
                      </ul>
                    }
                  }
                </li>
              }
            </ul>
          </section>
        }

        <!-- Copie digitali (FIR in viaggio, P10): quella restituita dal destinatario e quelle da confermare -->
        @if ((copieFir()?.copie ?? []).length > 0) {
          <section
            class="surface-card detail-section"
            aria-label="Copie digitali"
            data-testid="fir-detail-copie"
          >
            <h2 class="section-title">Copie digitali</h2>
            <p class="text-tertiary">
              Il destinatario restituisce all'ente la copia del formulario chiuso; produttore,
              trasportatori e intermediari confermano di averla ricevuta. La conferma la dai tu: non
              è mai automatica.
            </p>
            <ul>
              @for (c of copieFir()!.copie; track c.id) {
                <li [attr.data-testid]="'fir-detail-copia-' + c.ruolo.toLowerCase()">
                  <strong>{{ nomeRuoloCopia(c.ruolo) }}</strong> —
                  @switch (c.stato) {
                    @case ('CARICATA') {
                      copia restituita all'ente
                      @if (c.caricataIl) {
                        il {{ c.caricataIl | date: 'dd/MM/yyyy HH:mm' }}
                      }
                    }
                    @case ('DA_CONFERMARE') {
                      <span>da confermare</span>
                    }
                    @case ('CONFERMATA') {
                      presa visione confermata
                      @if (c.confermataIl) {
                        il {{ c.confermataIl | date: 'dd/MM/yyyy HH:mm' }}
                      }
                    }
                  }
                </li>
              }
            </ul>
          </section>
        }

        <!-- Destinatari successivi (FIR in viaggio, P8): il destinatario di partenza resta, il FIR li conserva tutti -->
        @if (destinatariSuccessivi().length > 0) {
          <section
            class="surface-card detail-section"
            aria-label="Destinatari successivi"
            data-testid="fir-detail-destinatari-successivi"
          >
            <h2 class="section-title">Destinatari successivi</h2>
            <p class="text-tertiary">
              Dopo un respingimento il formulario può avere altri destinatari. Quello di partenza
              ({{ f.destinatario?.ragioneSociale }}) resta registrato com'era.
            </p>
            <ol>
              @for (d of destinatariSuccessivi(); track d.ordine) {
                <li
                  [attr.data-testid]="'fir-detail-destinatario-successivo-' + d.ordine"
                  [class.text-tertiary]="d.annullato"
                >
                  {{ d.denominazione }}
                  @if (d.codiceFiscale) {
                    ({{ d.codiceFiscale }})
                  }
                  @if (d.indirizzo) {
                    , {{ d.indirizzo }}
                  }
                  @if (d.annullato) {
                    <strong> — annullato prima della firma</strong>
                  }
                </li>
              }
            </ol>
          </section>
        }

        <!-- Trasbordo parziale (FIR in viaggio, P7): origine e figli, e i figli rimasti a meta' -->
        @if (legamiTrasbordo(); as legami) {
          @if (legami.origine || legami.figli.length > 0) {
            <section
              class="surface-card detail-section"
              aria-label="Trasbordo parziale"
              data-testid="fir-detail-trasbordo-parziale-legami"
            >
              <h2 class="section-title">Trasbordo parziale</h2>
              @if (legami.origine; as origine) {
                <p data-testid="fir-detail-trasbordo-parziale-origine">
                  Questo formulario nasce da un trasbordo parziale del formulario
                  <a
                    [routerLink]="['/fir', origine.firId]"
                    data-testid="fir-detail-trasbordo-parziale-origine-link"
                    >{{ origine.numeroFir }}</a
                  >. Causale: {{ origine.causale }}.
                </p>
              }
              @for (figlio of legami.figli; track figlio.firId) {
                <div
                  class="firma-in-attesa"
                  role="status"
                  [attr.data-testid]="'fir-detail-trasbordo-parziale-figlio-' + figlio.firId"
                >
                  <p class="firma-in-attesa__testo">
                    <i
                      class="pi"
                      [class.pi-check-circle]="figlio.dichiarato"
                      [class.pi-exclamation-triangle]="!figlio.dichiarato"
                      aria-hidden="true"
                    ></i>
                    Formulario figlio
                    <a [routerLink]="['/fir', figlio.firId]">{{
                      figlio.numeroFir || figlio.numeroProgressivo || figlio.firId
                    }}</a
                    >: {{ figlio.quantita }} {{ figlio.unitaMisura }}, causale «{{
                      figlio.causale
                    }}».
                    @if (figlio.dichiarato) {
                      Trasbordo dichiarato all'ente.
                    } @else {
                      <strong data-testid="fir-detail-trasbordo-parziale-non-dichiarato"
                        >Trasbordo non dichiarato</strong
                      >: il figlio esiste ma l'ente non ha ancora registrato il trasbordo
                      sull'origine. Non si crea un altro formulario: si porta a termine questo.
                    }
                  </p>
                  @if (!figlio.dichiarato && canRiprovareTrasbordoParziale(f)) {
                    <div class="row-actions">
                      <p-button
                        [disabled]="!!motivoDigitale()"
                        [pTooltip]="motivoDigitale() ?? undefined"
                        tooltipPosition="top"
                        label="Riprova"
                        icon="pi pi-refresh"
                        [loading]="parzialeInCorso()"
                        (onClick)="riprovaTrasbordoParziale(f, figlio.firId)"
                        data-testid="fir-detail-trasbordo-parziale-riprova"
                      />
                    </div>
                  }
                </div>
              }
            </section>
          }
        }

        <!-- Cronologia delle trasmissioni: chiama /rentri/sync/logs, solo con il modulo rentri -->
        @if (ff.has('rentri')) {
          <section class="detail-section" aria-label="Cronologia delle trasmissioni RENTRI">
            <app-rentri-sync-logs [firId]="f.id"></app-rentri-sync-logs>
          </section>
        }
      }
    </div>

    <p-confirmDialog></p-confirmDialog>
    <p-confirmDialog
      key="rentri-rilascia-legame"
      data-testid="fir-detail-rentri-rilascia-legame-confirm-dialog"
    ></p-confirmDialog>

    <!-- Quantita' del rifiuto (FIR in viaggio, P2) -->
    <p-dialog
      [header]="etichettaQuantita()"
      [(visible)]="quantitaDialogVisible"
      [modal]="true"
      [style]="{ width: '30rem' }"
      data-testid="fir-detail-rentri-quantita-dialog"
    >
      <div class="accettazione-form">
        <div class="form-field">
          <label for="qta-valore">Quantità *</label>
          <p-inputNumber
            appNumeroIt
            locale="it-IT"
            [useGrouping]="false"
            mode="decimal"
            inputId="qta-valore"
            [(ngModel)]="qtaValore"
            [min]="0"
            [maxFractionDigits]="2"
            data-testid="fir-detail-rentri-quantita-valore"
          ></p-inputNumber>
        </div>
        <div class="form-field">
          <label for="qta-unita">Unità di misura</label>
          <p-dropdown
            inputId="qta-unita"
            [options]="unitaQuantita"
            [(ngModel)]="qtaUnita"
            data-testid="fir-detail-rentri-quantita-unita"
          ></p-dropdown>
        </div>
        <label class="check-row" for="qta-rinfusa">
          <p-checkbox
            inputId="qta-rinfusa"
            [binary]="true"
            [(ngModel)]="qtaRinfusa"
            data-testid="fir-detail-rentri-quantita-rinfusa"
          ></p-checkbox>
          <span>Alla rinfusa (senza colli)</span>
        </label>
        @if (!qtaRinfusa) {
          <div class="form-field">
            <label for="qta-colli">Numero di colli *</label>
            <p-inputNumber
              appNumeroIt
              locale="it-IT"
              soloIntero
              [useGrouping]="false"
              inputId="qta-colli"
              [(ngModel)]="qtaColli"
              [min]="1"
              [maxFractionDigits]="0"
              data-testid="fir-detail-rentri-quantita-colli"
            ></p-inputNumber>
          </div>
        }
        <label class="check-row" for="qta-verificato">
          <p-checkbox
            inputId="qta-verificato"
            [binary]="true"
            [(ngModel)]="qtaVerificato"
            data-testid="fir-detail-rentri-quantita-verificato"
          ></p-checkbox>
          <span>Quantità verificata in partenza</span>
        </label>
        @if (quantitaErrore()) {
          <small class="form-error" role="alert" data-testid="fir-detail-rentri-quantita-errore">{{
            quantitaErrore()
          }}</small>
        }
      </div>
      <ng-template pTemplate="footer">
        <p-button
          label="Annulla"
          severity="secondary"
          [text]="true"
          (onClick)="quantitaDialogVisible.set(false)"
          data-testid="fir-detail-rentri-quantita-cancel"
        />
        <p-button
          label="Invia a RENTRI"
          [disabled]="!quantitaValida()"
          [loading]="quantitaInCorso()"
          (onClick)="confermaQuantita()"
          data-testid="fir-detail-rentri-quantita-confirm"
        />
      </ng-template>
    </p-dialog>

    <!-- Annotazione (FIR in viaggio, P4) -->
    <p-dialog
      header="Aggiungi un'annotazione"
      [visible]="annotazioneDialogVisible()"
      (visibleChange)="cambiaVisibilita(annotazioneDialogVisible, $event, annotazioneInCorso())"
      [closable]="!annotazioneInCorso()"
      [modal]="true"
      [style]="{ width: '34rem' }"
      data-testid="fir-detail-rentri-annotazione-dialog"
    >
      <div class="accettazione-form">
        <div class="form-field">
          <label for="annotazione-testo">Testo dell'annotazione *</label>
          <textarea
            id="annotazione-testo"
            pInputTextarea
            rows="6"
            [attr.maxlength]="annotazioneMax"
            [(ngModel)]="annotazioneTesto"
            data-testid="fir-detail-rentri-annotazione-testo"
          ></textarea>
          <small class="text-tertiary" data-testid="fir-detail-rentri-annotazione-contatore"
            >{{ annotazioneTesto.length }} / {{ annotazioneMax }} caratteri. L'annotazione è a nome
            della tua azienda e va firmata sull'app RENTRI FIR Digitale.</small
          >
        </div>
        @if (annotazioneErrore()) {
          <small
            class="form-error"
            role="alert"
            data-testid="fir-detail-rentri-annotazione-errore"
            >{{ annotazioneErrore() }}</small
          >
        }
      </div>
      <ng-template pTemplate="footer">
        <p-button
          label="Annulla"
          severity="secondary"
          [text]="true"
          [disabled]="annotazioneInCorso()"
          (onClick)="annotazioneDialogVisible.set(false)"
          data-testid="fir-detail-rentri-annotazione-cancel"
        />
        <p-button
          label="Invia e firma"
          [disabled]="!annotazioneValida()"
          [loading]="annotazioneInCorso()"
          (onClick)="confermaAnnotazione()"
          data-testid="fir-detail-rentri-annotazione-confirm"
        />
      </ng-template>
    </p-dialog>

    <!-- Sosta tecnica (FIR in viaggio, P5) -->
    <p-dialog
      header="Dichiara una sosta tecnica"
      [visible]="sostaDialogVisible()"
      (visibleChange)="cambiaVisibilita(sostaDialogVisible, $event, sostaInCorso())"
      [closable]="!sostaInCorso()"
      [modal]="true"
      [style]="{ width: '34rem' }"
      data-testid="fir-detail-rentri-sosta-dialog"
    >
      <div class="accettazione-form">
        <div class="form-field">
          <label for="sosta-luogo">Luogo di stazionamento *</label>
          <textarea
            id="sosta-luogo"
            pInputTextarea
            rows="3"
            [attr.maxlength]="sostaLuogoMax"
            [(ngModel)]="sostaLuogo"
            data-testid="fir-detail-rentri-sosta-luogo"
          ></textarea>
          <small class="text-tertiary" data-testid="fir-detail-rentri-sosta-contatore"
            >{{ sostaLuogo.length }} / {{ sostaLuogoMax }} caratteri.</small
          >
        </div>
        <div class="form-field">
          <label for="sosta-sospensione">Inizio della sosta (sospensione) *</label>
          <input
            id="sosta-sospensione"
            pInputText
            type="datetime-local"
            [(ngModel)]="sostaSospensione"
            data-testid="fir-detail-rentri-sosta-sospensione"
          />
        </div>
        <div class="form-field">
          <label for="sosta-ripresa">Fine della sosta (ripresa) *</label>
          <input
            id="sosta-ripresa"
            pInputText
            type="datetime-local"
            [(ngModel)]="sostaRipresa"
            data-testid="fir-detail-rentri-sosta-ripresa"
          />
          <small class="text-tertiary"
            >Le date sono nel tuo fuso orario e arrivano all'ente in UTC. La sosta è a nome della
            tua azienda come trasportatore e va firmata sull'app RENTRI FIR Digitale.</small
          >
        </div>
        @if (sostaMessaggioDate(); as messaggioDate) {
          <small
            class="form-error"
            role="alert"
            data-testid="fir-detail-rentri-sosta-date-errore"
            >{{ messaggioDate }}</small
          >
        }
        @if (sostaErrore()) {
          <small class="form-error" role="alert" data-testid="fir-detail-rentri-sosta-errore">{{
            sostaErrore()
          }}</small>
        }
      </div>
      <ng-template pTemplate="footer">
        <p-button
          label="Annulla"
          severity="secondary"
          [text]="true"
          [disabled]="sostaInCorso()"
          (onClick)="sostaDialogVisible.set(false)"
          data-testid="fir-detail-rentri-sosta-cancel"
        />
        <p-button
          label="Invia e firma"
          [disabled]="!sostaValida()"
          [loading]="sostaInCorso()"
          (onClick)="confermaSostaTecnica()"
          data-testid="fir-detail-rentri-sosta-confirm"
        />
      </ng-template>
    </p-dialog>

    <!-- Trasbordo totale (FIR in viaggio, P6) -->
    <p-dialog
      header="Trasbordo totale a un nuovo trasportatore"
      [visible]="trasbordoDialogVisible()"
      (visibleChange)="cambiaVisibilita(trasbordoDialogVisible, $event, trasbordoInCorso())"
      [closable]="!trasbordoInCorso()"
      [modal]="true"
      [style]="{ width: '34rem' }"
      data-testid="fir-detail-rentri-trasbordo-dialog"
    >
      <div class="accettazione-form">
        <p class="text-tertiary">
          Passi tutto il rifiuto a un altro trasportatore. Il nuovo trasportatore si aggiunge al
          formulario solo dopo l'esito positivo dell'ente e deve firmare lui stesso.
        </p>
        <div class="form-field">
          <label for="tb-trasportatore">Nuovo trasportatore *</label>
          <p-dropdown
            inputId="tb-trasportatore"
            [options]="trasbordoTrasportatori()"
            optionLabel="ragioneSociale"
            optionValue="id"
            placeholder="Seleziona un trasportatore"
            [filter]="true"
            filterBy="ragioneSociale"
            [(ngModel)]="tbTrasportatoreId"
            data-testid="fir-detail-rentri-trasbordo-trasportatore"
          ></p-dropdown>
          @if (trasbordoTrasportatoriTotale() > trasbordoTrasportatori().length) {
            <small class="text-tertiary" data-testid="fir-detail-rentri-trasbordo-troncato">
              Mostrati i primi {{ trasbordoTrasportatori().length }} trasportatori su
              {{ trasbordoTrasportatoriTotale() }}: se non trovi quello che cerchi, completane
              l'anagrafica dalla scheda Trasportatori.
            </small>
          }
        </div>
        <div class="form-field">
          <label for="tb-nome">Nome del conducente *</label>
          <input
            id="tb-nome"
            pInputText
            maxlength="50"
            [(ngModel)]="tbNome"
            data-testid="fir-detail-rentri-trasbordo-nome"
          />
        </div>
        <div class="form-field">
          <label for="tb-cognome">Cognome del conducente *</label>
          <input
            id="tb-cognome"
            pInputText
            maxlength="50"
            [(ngModel)]="tbCognome"
            data-testid="fir-detail-rentri-trasbordo-cognome"
          />
        </div>
        <div class="form-field">
          <label for="tb-targa">Targa automezzo</label>
          <input
            id="tb-targa"
            pInputText
            maxlength="10"
            [(ngModel)]="tbTargaAutomezzo"
            data-testid="fir-detail-rentri-trasbordo-targa"
          />
        </div>
        <div class="form-field">
          <label for="tb-rimorchio">Targa rimorchio</label>
          <input
            id="tb-rimorchio"
            pInputText
            maxlength="10"
            [(ngModel)]="tbTargaRimorchio"
            data-testid="fir-detail-rentri-trasbordo-rimorchio"
          />
          <small class="text-tertiary">Serve la targa dell'automezzo o quella del rimorchio.</small>
        </div>
        <label class="check-row" for="tb-rimorchio-prec">
          <p-checkbox
            inputId="tb-rimorchio-prec"
            [binary]="true"
            [(ngModel)]="tbRimorchioPrecedente"
            data-testid="fir-detail-rentri-trasbordo-rimorchio-precedente"
          ></p-checkbox>
          <span>Il nuovo trasportatore prende in carico anche il rimorchio precedente</span>
        </label>
        <div class="form-field">
          <label for="tb-percorso">Percorso (se diverso dal più breve)</label>
          <input
            id="tb-percorso"
            pInputText
            maxlength="250"
            [(ngModel)]="tbPercorso"
            data-testid="fir-detail-rentri-trasbordo-percorso"
          />
        </div>
        <div class="form-field">
          <label for="tb-inizio">Inizio del trasporto del nuovo trasportatore *</label>
          <input
            id="tb-inizio"
            pInputText
            type="datetime-local"
            [(ngModel)]="tbInizio"
            data-testid="fir-detail-rentri-trasbordo-inizio"
          />
          <small class="text-tertiary">Ora nel tuo fuso orario: all'ente arriva in UTC.</small>
        </div>
        @if (trasbordoErrore()) {
          <small class="form-error" role="alert" data-testid="fir-detail-rentri-trasbordo-errore">{{
            trasbordoErrore()
          }}</small>
        }
      </div>
      <ng-template pTemplate="footer">
        <p-button
          label="Annulla"
          severity="secondary"
          [text]="true"
          [disabled]="trasbordoInCorso()"
          (onClick)="trasbordoDialogVisible.set(false)"
          data-testid="fir-detail-rentri-trasbordo-cancel"
        />
        <p-button
          label="Invia a RENTRI"
          [disabled]="!trasbordoValido()"
          [loading]="trasbordoInCorso()"
          (onClick)="confermaTrasbordoTotale()"
          data-testid="fir-detail-rentri-trasbordo-confirm"
        />
      </ng-template>
    </p-dialog>

    <!-- Nuovo destinatario (FIR in viaggio, P8) -->
    <p-dialog
      header="Nuovo destinatario del rifiuto"
      [visible]="destinatarioDialogVisible()"
      (visibleChange)="cambiaVisibilita(destinatarioDialogVisible, $event, destinatarioInCorso())"
      [closable]="!destinatarioInCorso()"
      [modal]="true"
      [style]="{ width: '34rem' }"
      data-testid="fir-detail-rentri-destinatario-dialog"
    >
      <div class="accettazione-form">
        <p class="text-tertiary">
          Il rifiuto è stato respinto o accettato solo in parte: indica a quale altro destinatario
          va consegnato. Il destinatario di partenza resta registrato; il nuovo si aggiunge al
          formulario solo dopo l'esito positivo dell'ente e i suoi dati vanno firmati.
        </p>
        <div class="form-field">
          <label for="nd-destinatario">Nuovo destinatario *</label>
          <p-dropdown
            inputId="nd-destinatario"
            [options]="destinatarioOpzioni()"
            optionLabel="ragioneSociale"
            optionValue="id"
            placeholder="Seleziona un destinatario"
            [filter]="true"
            filterBy="ragioneSociale"
            [(ngModel)]="ndDestinatarioId"
            data-testid="fir-detail-rentri-destinatario-scelta"
          ></p-dropdown>
          @if (destinatarioOpzioniTotale() > destinatarioOpzioni().length) {
            <small class="text-tertiary" data-testid="fir-detail-rentri-destinatario-troncato">
              Mostrati i primi {{ destinatarioOpzioni().length }} destinatari su
              {{ destinatarioOpzioniTotale() }}.
            </small>
          }
          <small class="text-tertiary"
            >Dati e indirizzo (sede predefinita) si leggono dall'anagrafica.</small
          >
        </div>
        @if (destinatarioErrore()) {
          <small
            class="form-error"
            role="alert"
            data-testid="fir-detail-rentri-destinatario-errore"
            >{{ destinatarioErrore() }}</small
          >
        }
      </div>
      <ng-template pTemplate="footer">
        <p-button
          label="Annulla"
          severity="secondary"
          [text]="true"
          [disabled]="destinatarioInCorso()"
          (onClick)="destinatarioDialogVisible.set(false)"
          data-testid="fir-detail-rentri-destinatario-cancel"
        />
        <p-button
          label="Invia a RENTRI"
          [disabled]="!nuovoDestinatarioValido()"
          [loading]="destinatarioInCorso()"
          (onClick)="confermaNuovoDestinatario()"
          data-testid="fir-detail-rentri-destinatario-confirm"
        />
      </ng-template>
    </p-dialog>

    <!-- Trasbordo parziale (FIR in viaggio, P7) -->
    <p-dialog
      header="Trasbordo parziale a un altro trasportatore"
      [visible]="parzialeDialogVisible()"
      (visibleChange)="cambiaVisibilita(parzialeDialogVisible, $event, parzialeInCorso())"
      [closable]="!parzialeInCorso()"
      [modal]="true"
      [style]="{ width: '34rem' }"
      data-testid="fir-detail-rentri-parziale-dialog"
    >
      <div class="accettazione-form">
        <p class="text-tertiary">
          Passi una parte del rifiuto a un altro trasportatore. WasteFlow crea un nuovo formulario
          (figlio) con un numero vidimato dalla tua scorta, lo trasmette all'ente e solo dopo
          dichiara il trasbordo su questo formulario. Se l'ente rifiuta, il figlio resta e si porta
          a termine con «Riprova».
        </p>
        <div class="form-field">
          <label for="tp-trasportatore">Trasportatore della parte trasbordata *</label>
          <p-dropdown
            inputId="tp-trasportatore"
            [options]="parzialeTrasportatori()"
            optionLabel="ragioneSociale"
            optionValue="id"
            placeholder="Seleziona un trasportatore"
            [filter]="true"
            filterBy="ragioneSociale"
            [(ngModel)]="tpTrasportatoreId"
            data-testid="fir-detail-rentri-parziale-trasportatore"
          ></p-dropdown>
          @if (parzialeTrasportatoriTotale() > parzialeTrasportatori().length) {
            <small class="text-tertiary" data-testid="fir-detail-rentri-parziale-troncato">
              Mostrati i primi {{ parzialeTrasportatori().length }} trasportatori su
              {{ parzialeTrasportatoriTotale() }}: se non trovi quello che cerchi, completane
              l'anagrafica dalla scheda Trasportatori.
            </small>
          }
        </div>
        <div class="form-field">
          <label for="tp-quantita">Quantità trasbordata ({{ unitaFirCorrente() }}) *</label>
          <p-inputNumber
            appNumeroIt
            locale="it-IT"
            [useGrouping]="false"
            mode="decimal"
            inputId="tp-quantita"
            [(ngModel)]="tpQuantita"
            [min]="0"
            [maxFractionDigits]="2"
            data-testid="fir-detail-rentri-parziale-quantita"
          ></p-inputNumber>
          <small class="text-tertiary" data-testid="fir-detail-rentri-parziale-residua">
            Sul formulario d'origine resta: {{ quantitaResidua() ?? '—' }} {{ unitaFirCorrente() }}.
          </small>
        </div>
        <div class="form-field">
          <label for="tp-causale">Causale *</label>
          <textarea
            id="tp-causale"
            pInputTextarea
            rows="2"
            maxlength="1000"
            [(ngModel)]="tpCausale"
            data-testid="fir-detail-rentri-parziale-causale"
          ></textarea>
        </div>
        <label class="check-row" for="tp-rinfusa">
          <p-checkbox
            inputId="tp-rinfusa"
            [binary]="true"
            [(ngModel)]="tpRinfusa"
            data-testid="fir-detail-rentri-parziale-rinfusa"
          ></p-checkbox>
          <span>Alla rinfusa (senza colli)</span>
        </label>
        @if (!tpRinfusa) {
          <div class="form-field">
            <label for="tp-colli">Numero di colli</label>
            <p-inputNumber
              appNumeroIt
              locale="it-IT"
              soloIntero
              [useGrouping]="false"
              inputId="tp-colli"
              [(ngModel)]="tpColli"
              [min]="1"
              [maxFractionDigits]="0"
              data-testid="fir-detail-rentri-parziale-colli"
            ></p-inputNumber>
          </div>
        }
        <div class="form-field">
          <label for="tp-nome">Nome del conducente</label>
          <input
            id="tp-nome"
            pInputText
            maxlength="50"
            [(ngModel)]="tpNome"
            data-testid="fir-detail-rentri-parziale-nome"
          />
        </div>
        <div class="form-field">
          <label for="tp-cognome">Cognome del conducente</label>
          <input
            id="tp-cognome"
            pInputText
            maxlength="50"
            [(ngModel)]="tpCognome"
            data-testid="fir-detail-rentri-parziale-cognome"
          />
        </div>
        <div class="form-field">
          <label for="tp-targa">Targa automezzo</label>
          <input
            id="tp-targa"
            pInputText
            maxlength="10"
            [(ngModel)]="tpTargaAutomezzo"
            data-testid="fir-detail-rentri-parziale-targa"
          />
          <small class="text-tertiary"
            >Con conducente e targa il figlio nasce pronto per la firma; altrimenti li indichi dal
            suo dettaglio.</small
          >
        </div>
        @if (parzialeErrore()) {
          <small class="form-error" role="alert" data-testid="fir-detail-rentri-parziale-errore">{{
            parzialeErrore()
          }}</small>
        }
      </div>
      <ng-template pTemplate="footer">
        <p-button
          label="Annulla"
          severity="secondary"
          [text]="true"
          [disabled]="parzialeInCorso()"
          (onClick)="parzialeDialogVisible.set(false)"
          data-testid="fir-detail-rentri-parziale-cancel"
        />
        <p-button
          label="Crea il figlio e dichiara"
          [disabled]="!trasbordoParzialeValido()"
          [loading]="parzialeInCorso()"
          (onClick)="confermaTrasbordoParziale()"
          data-testid="fir-detail-rentri-parziale-confirm"
        />
      </ng-template>
    </p-dialog>

    <!-- Dati del trasporto (FIR in viaggio, P2) -->
    <p-dialog
      [header]="etichettaTrasporto()"
      [(visible)]="trasportoDialogVisible"
      [modal]="true"
      [style]="{ width: '32rem' }"
      data-testid="fir-detail-rentri-trasporto-dialog"
    >
      <div class="accettazione-form">
        <div class="form-field">
          <label for="trp-nome">Nome del conducente *</label>
          <input
            id="trp-nome"
            pInputText
            maxlength="50"
            [(ngModel)]="trpNome"
            data-testid="fir-detail-rentri-trasporto-nome"
          />
        </div>
        <div class="form-field">
          <label for="trp-cognome">Cognome del conducente *</label>
          <input
            id="trp-cognome"
            pInputText
            maxlength="50"
            [(ngModel)]="trpCognome"
            data-testid="fir-detail-rentri-trasporto-cognome"
          />
        </div>
        <div class="form-field">
          <label for="trp-targa">Targa automezzo</label>
          <input
            id="trp-targa"
            pInputText
            maxlength="10"
            [(ngModel)]="trpTargaAutomezzo"
            (blur)="precompilaTrasportoDaTarga()"
            data-testid="fir-detail-rentri-trasporto-targa"
          />
        </div>
        <div class="form-field">
          <label for="trp-rimorchio">Targa rimorchio</label>
          <input
            id="trp-rimorchio"
            pInputText
            maxlength="10"
            [(ngModel)]="trpTargaRimorchio"
            data-testid="fir-detail-rentri-trasporto-rimorchio"
          />
        </div>
        <div class="form-field">
          <label for="trp-percorso">Percorso (se diverso dal più breve)</label>
          <input
            id="trp-percorso"
            pInputText
            maxlength="250"
            [(ngModel)]="trpPercorso"
            data-testid="fir-detail-rentri-trasporto-percorso"
          />
        </div>
        <div class="form-field">
          <label for="trp-inizio">Inizio del trasporto</label>
          <input
            id="trp-inizio"
            pInputText
            type="datetime-local"
            [(ngModel)]="trpInizio"
            data-testid="fir-detail-rentri-trasporto-inizio"
          />
          <small class="text-tertiary">Se lo lasci vuoto vale la data indicata sul FIR.</small>
        </div>
        @if (trasportoErrore()) {
          <small class="form-error" role="alert" data-testid="fir-detail-rentri-trasporto-errore">{{
            trasportoErrore()
          }}</small>
        }
      </div>
      <ng-template pTemplate="footer">
        <p-button
          label="Annulla"
          severity="secondary"
          [text]="true"
          (onClick)="trasportoDialogVisible.set(false)"
          data-testid="fir-detail-rentri-trasporto-cancel"
        />
        <p-button
          label="Invia a RENTRI"
          [disabled]="!trasportoValido()"
          [loading]="trasportoInCorso()"
          (onClick)="confermaTrasporto()"
          data-testid="fir-detail-rentri-trasporto-confirm"
        />
      </ng-template>
    </p-dialog>

    <!-- Accettazione/respingimento del carico (R3 Task 4) -->
    <p-dialog
      header="Accetta o respingi il carico"
      [(visible)]="accettazioneDialogVisible"
      [modal]="true"
      [style]="{ width: '30rem' }"
      data-testid="fir-detail-rentri-accettazione-dialog"
    >
      <div class="accettazione-form">
        <div class="accettazione-opzioni" role="radiogroup" aria-label="Esito dell'accettazione">
          <label class="accettazione-opzione" data-testid="fir-detail-rentri-accettazione-completa">
            <p-radioButton
              name="accettazioneOpzione"
              value="A"
              [(ngModel)]="accettazioneOpzione"
            ></p-radioButton>
            <span>Accetta per intero</span>
          </label>
          <label class="accettazione-opzione" data-testid="fir-detail-rentri-accettazione-parziale">
            <p-radioButton
              name="accettazioneOpzione"
              value="P"
              [(ngModel)]="accettazioneOpzione"
            ></p-radioButton>
            <span>Accetta parzialmente</span>
          </label>
          <label class="accettazione-opzione" data-testid="fir-detail-rentri-accettazione-respingi">
            <p-radioButton
              name="accettazioneOpzione"
              value="R"
              [(ngModel)]="accettazioneOpzione"
            ></p-radioButton>
            <span>Respingi il carico</span>
          </label>
        </div>

        @if (accettazioneOpzione() === 'A' || accettazioneOpzione() === 'P') {
          <div class="form-field">
            <label for="accettazione-quantita">Quantità accettata (kg) *</label>
            <p-inputNumber
              appNumeroIt
              locale="it-IT"
              [useGrouping]="false"
              mode="decimal"
              inputId="accettazione-quantita"
              [(ngModel)]="accettazioneQuantitaKg"
              [min]="0"
              [maxFractionDigits]="2"
              data-testid="fir-detail-rentri-accettazione-quantita-input"
            ></p-inputNumber>
          </div>
        }

        @if (accettazioneOpzione() === 'P' || accettazioneOpzione() === 'R') {
          <div class="form-field">
            <label for="accettazione-causale">Causale del respingimento *</label>
            <p-dropdown
              inputId="accettazione-causale"
              [options]="causaliRespingimento"
              optionLabel="label"
              optionValue="value"
              placeholder="Seleziona una causale"
              [(ngModel)]="accettazioneCausale"
              data-testid="fir-detail-rentri-accettazione-causale-select"
            ></p-dropdown>
          </div>
          <div class="form-field">
            <label for="accettazione-motivo">Motivazione *</label>
            <textarea
              pInputTextarea
              id="accettazione-motivo"
              rows="4"
              [(ngModel)]="accettazioneMotivo"
              placeholder="Descrivi il motivo del respingimento (o della parzialità)"
              data-testid="fir-detail-rentri-accettazione-motivo-input"
            ></textarea>
          </div>
        }
      </div>

      <ng-template pTemplate="footer">
        <p-button
          label="Annulla"
          icon="pi pi-times"
          [outlined]="true"
          (onClick)="chiudiDialogAccettazione()"
          data-testid="fir-detail-rentri-accettazione-cancel-button"
        />
        <p-button
          label="Conferma"
          icon="pi pi-check"
          [disabled]="!accettazioneValida()"
          [loading]="accettazioneInCorso()"
          (onClick)="confermaAccettazione()"
          data-testid="fir-detail-rentri-accettazione-confirm-button"
        />
      </ng-template>
    </p-dialog>

    <!-- Annullamento del formulario, con nota (R3 Task 5) -->
    <p-dialog
      header="Annulla il formulario"
      [(visible)]="annullamentoDialogVisible"
      [modal]="true"
      [style]="{ width: '30rem' }"
      data-testid="fir-detail-rentri-annulla-dialog"
    >
      <div class="annullamento-form">
        <p class="annullamento-avviso">
          L'annullamento è irreversibile presso RENTRI: una volta confermato dall'ente, il
          formulario non può tornare in lavorazione. Sarà necessario emetterne uno nuovo per
          proseguire il trasporto.
        </p>
        <div class="form-field">
          <label for="annullamento-motivo">Motivo dell'annullamento *</label>
          <textarea
            pInputTextarea
            id="annullamento-motivo"
            rows="4"
            maxlength="1024"
            [(ngModel)]="annullamentoMotivo"
            placeholder="Descrivi il motivo dell'annullamento: verrà trasmesso a RENTRI come nota"
            data-testid="fir-detail-rentri-annulla-motivo-input"
          ></textarea>
        </div>
      </div>

      <ng-template pTemplate="footer">
        <p-button
          label="Chiudi"
          icon="pi pi-times"
          [outlined]="true"
          (onClick)="chiudiDialogAnnullamento()"
          data-testid="fir-detail-rentri-annulla-cancel-button"
        />
        <p-button
          label="Conferma annullamento"
          icon="pi pi-check"
          severity="danger"
          [disabled]="!annullamentoValido()"
          [loading]="annullamentoInCorso()"
          (onClick)="confermaAnnullamento()"
          data-testid="fir-detail-rentri-annulla-confirm-button"
        />
      </ng-template>
    </p-dialog>

    <!-- Collega una parte del FIR all'anagrafica: imposta solo il riferimento, lo snapshot firmato non cambia -->
    @if (collegaRuolo(); as ruoloCollega) {
      <p-dialog
        header="Collega all'anagrafica"
        [visible]="true"
        (visibleChange)="$event ? null : chiudiCollegaParte()"
        [modal]="true"
        [style]="{ width: '34rem' }"
        data-testid="fir-detail-collega-dialog"
      >
        <p class="collega-nota">
          Parte: {{ etichettaRuoloParte(ruoloCollega) }}. Il formulario resta com'è stato firmato:
          si collega soltanto la ditta in anagrafica, che deve avere la stessa partita IVA o lo
          stesso codice fiscale.
        </p>
        @if (collegaCaricamento()) {
          <p-progressSpinner styleClass="w-2rem h-2rem" />
        } @else if (collegaCandidate().length === 0 && !collegaErrore()) {
          <div data-testid="fir-detail-collega-nessuna">
            <p>Nessuna ditta in anagrafica corrisponde a questa parte.</p>
            <a
              [routerLink]="percorsoAnagrafica(ruoloCollega)"
              [state]="statoCensisci(ruoloCollega)"
              data-testid="fir-detail-collega-censisci"
            >
              Censisci la ditta in anagrafica
            </a>
            <span> e poi torna qui a collegarla.</span>
          </div>
        } @else {
          <ul class="collega-elenco">
            @for (c of collegaCandidate(); track c.id) {
              <li class="collega-riga" data-testid="fir-detail-collega-candidata">
                <span class="collega-nome">{{ c.ragioneSociale }}</span>
                <span class="parte-dettaglio">{{ identificativiCandidata(c) }}</span>
                <p-button
                  label="Collega"
                  icon="pi pi-check"
                  size="small"
                  [loading]="collegaInCorso()"
                  [disabled]="collegaInCorso()"
                  (onClick)="collegaParte(c)"
                  data-testid="fir-detail-collega-conferma"
                />
              </li>
            }
          </ul>
        }
        @if (collegaErrore(); as errore) {
          <p-message severity="error" [text]="errore" data-testid="fir-detail-collega-errore" />
        }
        <ng-template pTemplate="footer">
          <p-button
            label="Chiudi"
            icon="pi pi-times"
            [outlined]="true"
            (onClick)="chiudiCollegaParte()"
            data-testid="fir-detail-collega-chiudi"
          />
        </ng-template>
      </p-dialog>
    }

    <!-- Conferma consegna del destinatario: la firma e' l'effetto della conferma -->
    <p-dialog
      header="Conferma consegna"
      [(visible)]="consegnaDialogVisible"
      [modal]="true"
      [style]="{ width: '24rem' }"
      data-testid="fir-detail-consegna-dialog"
    >
      <div class="form-field">
        <label for="consegna-peso">Quantità verificata a destino</label>
        <p-inputNumber
          appNumeroIt
          locale="it-IT"
          [useGrouping]="false"
          mode="decimal"
          inputId="consegna-peso"
          [(ngModel)]="consegnaPeso"
          [minFractionDigits]="2"
          [maxFractionDigits]="2"
          [max]="99999999.99"
          styleClass="w-full"
          data-testid="fir-detail-consegna-peso"
        />
      </div>
      <ng-template pTemplate="footer">
        <p-button
          label="Annulla"
          [text]="true"
          (onClick)="consegnaDialogVisible = false"
          data-testid="fir-detail-consegna-annulla"
        />
        <p-button
          label="Conferma"
          icon="pi pi-check"
          [disabled]="!consegnaPeso || consegnaPeso <= 0"
          [loading]="consegnaInCorso()"
          (onClick)="confermaConsegna()"
          data-testid="fir-detail-consegna-conferma"
        />
      </ng-template>
    </p-dialog>

    <p-toast></p-toast>
  `,
  styles: [
    `
      .header-with-back {
        display: flex;
        align-items: flex-start;
        gap: var(--spacing-sm);
      }

      .loading-container {
        display: flex;
        flex-direction: column;
        align-items: center;
        justify-content: center;
        padding: var(--spacing-2xl);
        gap: var(--spacing-base);
        color: var(--text-secondary);
      }

      .fir-detail .detail-section {
        margin-bottom: var(--spacing-base);
      }

      .section-title {
        font-family: var(--font-display);
        font-size: var(--font-size-lg);
        margin: 0 0 var(--spacing-md);
      }

      .detail-grid {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
        gap: var(--spacing-base);
      }

      .detail-field {
        display: flex;
        flex-direction: column;
        gap: var(--spacing-xs);
      }
      .detail-field--full {
        margin-top: var(--spacing-base);
      }

      .detail-label {
        font-size: 0.8125rem;
        color: var(--text-tertiary);
        font-weight: var(--font-weight-medium);
      }

      .detail-value {
        font-size: var(--font-size-sm);
      }

      .continuita-nota {
        display: flex;
        gap: 0.5rem;
        align-items: flex-start;
        margin: 0 0 var(--spacing-sm, 0.75rem);
        padding: 0.5rem 0.75rem;
        border: 1px solid var(--stato-todo-edge, var(--surface-border));
        border-radius: var(--radius-sm, 6px);
        background: var(--stato-todo-bg, transparent);
        color: var(--stato-todo-ink, inherit);
        font-size: var(--font-size-sm);
      }

      .detail-hint {
        display: block;
        margin-top: 0.25rem;
        color: var(--text-tertiary);
      }

      .detail-scostamento--oltre {
        color: var(--stato-warn-ink);
        font-weight: var(--font-weight-medium);
      }

      .cell-mono {
        font-family: var(--font-family-mono);
      }

      .parti-grid {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(240px, 1fr));
        gap: var(--spacing-base);
      }

      .collega-nota {
        color: var(--text-color-secondary);
        margin-bottom: 0.75rem;
      }

      .collega-elenco {
        list-style: none;
        margin: 0;
        padding: 0;
        display: flex;
        flex-direction: column;
        gap: 0.5rem;
      }

      .collega-riga {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: space-between;
        gap: 0.75rem;
      }

      .collega-nome {
        font-weight: 600;
      }

      .parte-card {
        border: 1px solid var(--surface-border);
        border-radius: var(--radius-md);
        padding: var(--spacing-md) var(--spacing-base);
      }
      .parte-card h3 {
        margin: 0 0 var(--spacing-xs);
        font-size: var(--font-size-xs);
        font-weight: var(--font-weight-medium);
        color: var(--text-tertiary);
      }
      .parte-ragione {
        font-weight: var(--font-weight-semibold);
        margin: 0 0 var(--spacing-xs);
      }
      .parte-dettaglio {
        margin: 0;
        color: var(--text-secondary);
        font-size: var(--font-size-sm);
      }

      .firma-in-attesa {
        margin: 0 0 1rem;
        padding: 0.75rem 1rem;
        border: 1px solid var(--stato-warn-edge);
        border-radius: 8px;
        background: var(--stato-warn-bg);
      }
      .firma-in-attesa__testo {
        margin: 0 0 0.75rem;
        display: flex;
        gap: 0.5rem;
        align-items: flex-start;
      }
      .rentri-status {
        margin-bottom: var(--spacing-base);
      }

      .row-actions {
        display: flex;
        flex-wrap: wrap;
        gap: var(--spacing-sm);
      }

      .accettazione-form {
        display: flex;
        flex-direction: column;
        gap: var(--spacing-base);
      }

      .accettazione-opzioni {
        display: flex;
        flex-direction: column;
        gap: var(--spacing-sm);
      }

      .accettazione-opzione {
        display: flex;
        align-items: center;
        gap: var(--spacing-xs);
        cursor: pointer;
      }

      .form-field {
        display: flex;
        flex-direction: column;
        gap: var(--spacing-xs);
      }

      .check-row {
        display: flex;
        align-items: center;
        gap: var(--spacing-xs);
        cursor: pointer;
      }

      .form-error {
        color: var(--color-danger);
        font-weight: var(--font-weight-medium);
      }

      .storico-list {
        list-style: none;
        margin: 0;
        padding: 0;
        display: flex;
        flex-direction: column;
        gap: var(--spacing-xs);
      }

      .storico-row {
        display: flex;
        flex-wrap: wrap;
        gap: var(--spacing-sm);
        align-items: baseline;
      }

      .storico-quando {
        color: var(--text-secondary);
        font-variant-numeric: tabular-nums;
      }

      .storico-esito--ko {
        color: var(--color-danger);
        font-weight: var(--font-weight-medium);
      }

      .form-field label {
        font-weight: var(--font-weight-medium);
      }

      .form-field textarea,
      .form-field p-inputnumber,
      .form-field p-dropdown {
        width: 100%;
      }

      .allegati-list {
        list-style: none;
        margin: 0;
        padding: 0;
        display: flex;
        flex-direction: column;
        gap: var(--spacing-sm);
      }

      .allegati-row {
        display: flex;
        align-items: center;
        gap: var(--spacing-sm);
        padding: var(--spacing-sm);
        border: 1px solid var(--surface-border);
        border-radius: 6px;
      }

      .allegati-nome {
        flex: 1;
        font-weight: var(--font-weight-medium);
        word-break: break-all;
      }

      .allegati-dimensione {
        color: var(--text-color-secondary);
        font-size: 0.875rem;
      }

      .allegati-vuoto {
        color: var(--text-color-secondary);
        font-style: italic;
      }
    `,
  ],
})
export class FirDetailComponent implements OnInit {
  /** "P.IVA X · C.F. Y", "C.F. Y" per un privato (snapshot della parte nel FIR). */
  identificativi(parte: ParteFIR | null | undefined): string {
    return etichettaIdentificativiCompleta(parte?.partitaIva, parte?.codiceFiscale)
  }

  private readonly route = inject(ActivatedRoute)
  private readonly router = inject(Router)
  private readonly firService = inject(FirService)
  private readonly rentriSyncService = inject(RENTRISyncService)
  private readonly rentriFormulariService = inject(RentriFormulariService)
  private readonly rentriFirLifecycleService = inject(RentriFirLifecycleService)
  private readonly credenzialiPersona = inject(CredenzialiPersonaService)
  private readonly authService = inject(AuthService)
  private readonly registryService = inject(RegistryService)
  /** Moduli attivi: le chiamate RENTRI partono solo con il modulo `rentri` (altrimenti 403). */
  protected readonly ff = inject(FeatureFlagsService)
  private readonly confirmationService = inject(ConfirmationService)
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef)
  private readonly messageService = inject(MessageService)
  private readonly modelliStampa = inject(ModelliStampaService)

  protected readonly fir = signal<FIR | null>(null)
  /** Continuità RENTRI attiva adesso (`GET /rentri/continuita`): sospende le azioni digitali. */
  protected readonly inContinuita = signal(false)
  /** Perché le azioni digitali sono sospese per questo FIR, o null (pulsanti disabilitati con questo motivo). */
  protected readonly motivoDigitale = computed(() =>
    motivoAzioneDigitale(this.fir(), this.inContinuita())
  )
  protected readonly stampaCartaceaInCorso = signal(false)
  protected readonly loading = signal(true)
  protected readonly error = signal<string | null>(null)

  /** Etichette leggibili delle causali di respingimento, esposte al template. */
  protected readonly causaliRespingimento = CAUSALI_RESPINGIMENTO

  // --- Accettazione/respingimento del carico (R3 Task 4) ---
  protected readonly accettazioneDialogVisible = signal(false)
  protected readonly accettazioneOpzione = signal<OpzioneAccettazione>('A')
  protected readonly accettazioneInCorso = signal(false)
  protected accettazioneQuantitaKg: number | null = null
  protected accettazioneCausale: 'NC' | 'IR' | 'A' | null = null
  protected accettazioneMotivo = ''

  // --- Collega una parte all'anagrafica (G9): solo il riferimento, lo snapshot firmato non cambia ---
  protected readonly collegaRuolo = signal<RuoloParteFir | null>(null)
  protected readonly collegaCandidate = signal<CandidatoParteFir[]>([])
  protected readonly collegaCaricamento = signal(false)
  protected readonly collegaInCorso = signal(false)
  protected readonly collegaErrore = signal<string | null>(null)

  // --- Annullamento del formulario, con nota (R3 Task 5) ---
  protected readonly annullamentoDialogVisible = signal(false)

  // --- Annotazione (FIR in viaggio, P4) ---
  protected readonly annotazioneMax = ANNOTAZIONE_RENTRI_MAX
  protected readonly annotazioneDialogVisible = signal(false)
  protected readonly annotazioneInCorso = signal(false)
  protected readonly annotazioneErrore = signal<string | null>(null)
  protected annotazioneTesto = ''

  // --- Sosta tecnica (FIR in viaggio, P5) ---
  protected readonly sostaLuogoMax = LUOGO_SOSTA_RENTRI_MAX
  protected readonly sostaDialogVisible = signal(false)
  protected readonly sostaInCorso = signal(false)
  protected readonly sostaErrore = signal<string | null>(null)
  protected sostaLuogo = ''
  /** `datetime-local` (ora locale, senza fuso): all'ente parte l'istante in UTC. */
  protected sostaSospensione = ''
  protected sostaRipresa = ''

  // --- Trasbordo totale (FIR in viaggio, P6) ---
  protected readonly trasbordoDialogVisible = signal(false)
  protected readonly trasbordoInCorso = signal(false)
  protected readonly verificaTrasbordoInCorso = signal(false)
  protected readonly verificaSostaInCorso = signal(false)
  protected readonly trasbordoErrore = signal<string | null>(null)
  protected readonly trasbordoTrasportatori = signal<Trasportatore[]>([])
  /** Totale in anagrafica: se supera quelli caricati (100) il dialog lo dice. */
  protected readonly trasbordoTrasportatoriTotale = signal(0)
  protected tbTrasportatoreId: string | null = null
  protected tbNome = ''
  protected tbCognome = ''
  protected tbTargaAutomezzo = ''
  protected tbTargaRimorchio = ''
  protected tbPercorso = ''
  protected tbRimorchioPrecedente = false
  /** `datetime-local` (ora locale, senza fuso): all'ente parte l'istante in UTC. */
  protected tbInizio = ''

  // --- Nuovo destinatario (FIR in viaggio, P8) ---
  protected readonly destinatarioDialogVisible = signal(false)
  protected readonly destinatarioInCorso = signal(false)
  protected readonly verificaDestinatarioInCorso = signal(false)
  protected readonly destinatarioErrore = signal<string | null>(null)
  protected readonly destinatarioOpzioni = signal<Destinatario[]>([])
  protected readonly destinatarioOpzioniTotale = signal(0)
  /** Destinatari successivi del FIR (sola lettura, nessuna chiamata all'ente). */
  protected readonly destinatariSuccessivi = signal<DestinatarioSuccessivoFir[]>([])
  protected ndDestinatarioId: string | null = null

  // --- Trasbordo parziale (FIR in viaggio, P7) ---
  protected readonly parzialeDialogVisible = signal(false)
  protected readonly parzialeInCorso = signal(false)
  protected readonly parzialeErrore = signal<string | null>(null)
  protected readonly parzialeTrasportatori = signal<Trasportatore[]>([])
  protected readonly parzialeTrasportatoriTotale = signal(0)
  /** Origine e figli di trasbordo parziale del FIR (sola lettura, nessuna chiamata all'ente). */
  protected readonly legamiTrasbordo = signal<LegamiTrasbordoParziale | null>(null)
  protected tpTrasportatoreId: string | null = null
  protected tpQuantita: number | null = null
  protected tpCausale = ''
  protected tpRinfusa = false
  protected tpColli: number | null = null
  protected tpNome = ''
  protected tpCognome = ''
  protected tpTargaAutomezzo = ''

  // --- Quantita' e dati di trasporto (FIR in viaggio, P2) ---
  protected readonly unitaQuantita = [
    { label: 'kg', value: 'kg' },
    { label: 'litri', value: 'litri' },
    { label: 't', value: 't' },
  ]
  protected readonly quantitaDialogVisible = signal(false)
  protected readonly quantitaInCorso = signal(false)
  protected readonly quantitaErrore = signal<string | null>(null)
  protected qtaValore: number | null = null
  protected qtaUnita = 'kg'
  protected qtaColli: number | null = null
  protected qtaRinfusa = false
  protected qtaVerificato = false
  protected readonly trasportoDialogVisible = signal(false)
  protected readonly trasportoInCorso = signal(false)
  protected readonly trasportoErrore = signal<string | null>(null)
  protected trpNome = ''
  protected trpCognome = ''
  protected trpTargaAutomezzo = ''
  protected trpTargaRimorchio = ''
  protected trpPercorso = ''
  /** `datetime-local` (ora locale, senza fuso): vuoto = vale la data del FIR. */
  protected trpInizio = ''
  /** Storico delle operazioni inviate all'ente, dal piu' recente. */
  protected readonly eventi = signal<EventoFirRentri[]>([])
  /** Dialog «Conferma consegna» (destinatario): peso verificato a destino. */
  protected consegnaDialogVisible = false
  protected consegnaPeso: number | null = null
  protected readonly consegnaInCorso = signal(false)
  protected readonly annullamentoInCorso = signal(false)
  protected annullamentoMotivo = ''

  /**
   * «Ho confermato, controlla» (o «Richiedi di nuovo la firma» con `nuova`): riprende la stessa
   * richiesta di firma. Nessun nuovo tentativo parte da solo: dopo una scadenza serve questo gesto.
   */
  riprendiFirma(fir: FIR, sessione: SessioneFirmaInAttesa, nuova: boolean): void {
    this.firmaInCorso.set(true)
    this.rentriFirLifecycleService
      .riprendiFirma(fir.id, sessione.id, nuova ? { nuovaSessione: true } : {})
      .subscribe({
        next: esito => {
          this.firmaInCorso.set(false)
          this.mostraEsitoFirma(esito)
          this.reload()
        },
        error: err => {
          this.firmaInCorso.set(false)
          this.messageService.add({
            severity: 'error',
            summary: 'Errore',
            detail: this.extractError(err, 'Impossibile controllare la firma su RENTRI'),
          })
          this.reload()
        },
      })
  }

  /** Traduce l'esito della firma remota in un messaggio per l'utente. */
  private mostraEsitoFirma(esito: EsitoFirmaRemota): void {
    switch (esito.esito) {
      case 'COMPLETATA':
        this.messageService.add({
          severity: 'success',
          summary: 'Firma completata',
          detail: 'RENTRI ha registrato la tua firma.',
        })
        return
      case 'IN_ATTESA':
        this.messageService.add({
          severity: 'info',
          summary: 'Firma non ancora confermata',
          detail:
            "Apri l'app RENTRI FIR Digitale sul telefono e conferma la richiesta, poi premi «Ho confermato, controlla».",
        })
        return
      case 'SCADUTA':
        this.messageService.add({
          severity: 'warn',
          summary: 'Richiesta di firma scaduta',
          detail:
            'Non è stato firmato nulla. Puoi chiedere di nuovo la firma o annullare la richiesta.',
        })
        return
      case 'RIFIUTATA':
        this.messageService.add({
          severity: 'error',
          summary: 'Firma rifiutata',
          detail:
            esito.dettaglioEnte || "La firma non è stata concessa dall'app RENTRI FIR Digitale.",
        })
        return
    }
  }

  /**
   * «Annulla la richiesta»: cancella presso l'ente i dati inseriti e non ancora firmati (reset) e chiude
   * la richiesta di firma. Chiede conferma perche' i dati inseriti vanno reinseriti.
   */
  annullaRichiestaFirma(fir: FIR): void {
    this.confirmationService.confirm({
      header: 'Annulla la richiesta',
      message:
        'Annullando, i dati appena inviati a RENTRI e non ancora firmati vengono cancellati e dovrai inserirli di nuovo. Vuoi annullare la richiesta?',
      icon: 'pi pi-exclamation-triangle',
      acceptLabel: 'Annulla la richiesta',
      rejectLabel: 'Torna indietro',
      accept: () => {
        this.firmaInCorso.set(true)
        this.rentriFirLifecycleService.resetStato(fir.id).subscribe({
          next: () => {
            this.firmaInCorso.set(false)
            this.messageService.add({
              severity: 'success',
              summary: 'Richiesta annullata',
              detail: 'I dati non firmati sono stati cancellati su RENTRI.',
            })
            this.reload()
          },
          error: err => {
            this.firmaInCorso.set(false)
            this.messageService.add({
              severity: 'error',
              summary: 'Errore',
              detail: this.extractError(err, 'Impossibile annullare la richiesta su RENTRI'),
            })
          },
        })
      },
    })
  }

  /**
   * Messaggio dopo l'invio di un'operazione: se la firma e' ancora in attesa il banner (ricaricato da
   * `reload`) porta i pulsanti per riprendere o annullare; senza esito noto resta il testo generico.
   */
  private messaggioDopoInvio(summary: string, esitoFirma: EsitoFirmaRemota | undefined): void {
    if (esitoFirma && esitoFirma.esito !== 'IN_ATTESA') {
      this.mostraEsitoFirma(esitoFirma)
      return
    }
    this.messageService.add({
      severity: 'success',
      summary,
      detail:
        "La richiesta è stata inviata a RENTRI: conferma la firma sull'app RENTRI FIR Digitale, poi premi «Ho confermato, controlla».",
    })
  }

  // --- Allegati del formulario (R3 Task 6) ---
  protected readonly allegati = signal<AllegatoFirRentri[]>([])
  protected readonly allegatiCaricamentoInCorso = signal(false)
  /** `id` locale dell'allegato in eliminazione, o `null` se nessuna eliminazione in corso. */
  protected readonly allegatoEliminazioneInCorso = signal<string | null>(null)

  // --- Stampa PDF e aggiornamento dello stato (R3 Task 7) ---
  protected readonly pdfScaricamentoInCorso = signal(false)
  /** xFIR (P9): scaricamento e validazione in corso, e versioni archiviate. */
  protected readonly xfirScaricamentoInCorso = signal(false)
  protected readonly xfirValidazioneInCorso = signal(false)
  protected readonly xfirVersioni = signal<XfirVersione[]>([])
  /** Copie digitali (P10): stato per ruolo e azioni possibili; `copiaInCorso` dice quale azione e' in volo. */
  protected readonly copieFir = signal<CopieFir | null>(null)
  protected readonly copiaInCorso = signal<'restituisci' | 'aggiorna' | RuoloCopiaFir | null>(null)
  protected readonly aggiornamentoStatoInCorso = signal(false)

  // --- Azioni disponibili da RENTRI, pilotano i pulsanti del ciclo di vita (R3 Task 8) ---
  /** Ultima risposta nota di `/azioni`. Vuota finché non arriva (fail-closed). */
  protected readonly azioniRentri = signal<AzioneRentri[]>([])

  // --- Firma in attesa di conferma sul dispositivo (FIR in viaggio, P1) ---
  /** Sessione di firma aperta sul FIR (null se non c'e'). */
  protected readonly sessioneFirma = signal<SessioneFirmaInAttesa | null>(null)
  protected readonly firmaInCorso = signal(false)
  /** Con quale credenziale firmera' chi guarda (C1): silenzioso se la lettura fallisce. */
  protected readonly miaFirma = signal<MiaCredenzialeFirma | null>(null)
  /** Testo della riga «Firmerai con: …»; `null` se non si sa (nessuna credenziale o lettura fallita). */
  protected readonly firmaCon = computed(() => {
    const m = this.miaFirma()
    if (!m || !m.presente) return null
    return m.origine === 'PERSONA'
      ? 'la tua credenziale personale'
      : m.origine === 'AZIENDA'
        ? "la credenziale dell'azienda"
        : null
  })

  ngOnInit(): void {
    const id = this.route.snapshot.paramMap.get('id')
    if (!id) {
      this.error.set('Formulario non trovato.')
      this.loading.set(false)
      return
    }
    if (this.ff.has('rentri'))
      this.firService.inContinuita().subscribe(v => this.inContinuita.set(v))
    this.loadFIR(id)
  }

  /**
   * Stampa del FIR cartaceo (continuità): il PDF locale sul modello a 4 copie, con numero dell'ente e QR della
   * vidimazione. Senza un modello a 4 copie stampa col predefinito e lo dice (mai un PDF a copia singola in silenzio).
   */
  protected stampaCartaceo(fir: FIR): void {
    this.stampaCartaceaInCorso.set(true)
    this.modelliStampa.elenco().subscribe({
      next: modelli => this.scaricaCartaceo(fir, modelloPerStampaCartacea(modelli)),
      // Elenco non leggibile: si stampa comunque, col predefinito.
      error: () => this.scaricaCartaceo(fir, modelloPerStampaCartacea([])),
    })
  }

  private scaricaCartaceo(fir: FIR, scelta: ReturnType<typeof modelloPerStampaCartacea>): void {
    this.firService.scaricaPdfLocale(fir.id, scelta.modello?.id).subscribe({
      next: risposta => {
        this.stampaCartaceaInCorso.set(false)
        if (!risposta.body) {
          this.messageService.add({
            severity: 'error',
            summary: 'Stampa non riuscita',
            detail: 'Il PDF del formulario è vuoto. Riprova.',
          })
          return
        }
        if (scelta.avviso) {
          this.messageService.add({
            severity: 'warn',
            summary: 'Modello a 4 copie mancante',
            detail: scelta.avviso,
            life: 10000,
          })
        }
        const nomeFile = this.estraiNomeFileDaContentDisposition(
          risposta.headers.get('content-disposition')
        )
        this.avviaDownloadBlob(
          risposta.body,
          nomeFile ?? `FIR-${fir.numeroProgressivo || fir.id}.pdf`
        )
      },
      error: err => {
        this.stampaCartaceaInCorso.set(false)
        this.mostraErroreBlob(err, 'Errore nella stampa del formulario cartaceo')
      },
    })
  }

  private loadFIR(id: string): void {
    this.loading.set(true)
    this.error.set(null)
    this.firService.getFIRById(id).subscribe({
      next: fir => {
        this.fir.set(fir)
        this.loading.set(false)
        if (this.canGestireAllegati(fir)) {
          this.caricaElencoAllegati(fir.id)
        } else {
          this.allegati.set([])
        }
        // R3 Task 8: carica le azioni disponibili in background per pilotare
        // i pulsanti del ciclo di vita (`canAccettareCarico`/`canAnnullareRentri`).
        // Fail-closed: FIR non legato, ruolo non abilitato, o l'endpoint fallisce
        // (rete, 403, ecc.) → lista vuota, nessun pulsante governato da `/azioni`
        // compare. Diverso da «Aggiorna lo stato» (R3 Task 7): quello è un'azione
        // esplicita dell'utente e mostra il proprio errore; questo è un
        // caricamento silenzioso, nessun toast se fallisce.
        // Trasbordo parziale (P7): origine e figli, anche per un figlio non ancora legato all'ente (silenzioso se fallisce).
        if (this.canManageRENTRI()) {
          this.rentriFirLifecycleService.legamiTrasbordoParziale(fir.id).subscribe({
            next: l => this.legamiTrasbordo.set(l),
            error: () => this.legamiTrasbordo.set(null),
          })
        } else {
          this.legamiTrasbordo.set(null)
        }
        // Destinatari successivi (P8): il destinatario di partenza resta, il FIR li conserva tutti (silenzioso se fallisce).
        if (!!fir.rentriNumeroFir && this.canManageRENTRI()) {
          this.rentriFirLifecycleService.destinatariSuccessivi(fir.id).subscribe({
            next: r => this.destinatariSuccessivi.set(r.destinatari),
            error: () => this.destinatariSuccessivi.set([]),
          })
        } else {
          this.destinatariSuccessivi.set([])
        }
        // xFIR archiviato (P9): sola lettura locale, ammesso anche il VIEWER (silenzioso se fallisce).
        if (!!fir.rentriNumeroFir && this.canViewRENTRI()) {
          this.caricaXfirVersioni(fir.id)
          this.caricaCopie(fir.id)
        } else {
          this.xfirVersioni.set([])
          this.copieFir.set(null)
        }
        if (!!fir.rentriNumeroFir && this.canManageRENTRI()) {
          this.rentriFirLifecycleService.azioniDisponibili(fir.id).subscribe({
            next: risultato => this.azioniRentri.set(risultato.azioni),
            error: () => this.azioniRentri.set([]),
          })
          // Storico delle operazioni del viaggio (P2): silenzioso se fallisce.
          this.rentriFirLifecycleService.eventi(fir.id).subscribe({
            next: r => this.eventi.set(r.eventi),
            error: () => this.eventi.set([]),
          })
          // Con quale credenziale firmero' (C1): silenzioso se fallisce, la riga semplicemente non compare.
          this.credenzialiPersona.mia().subscribe({
            next: m => this.miaFirma.set(m),
            error: () => this.miaFirma.set(null),
          })
          // Banner della firma in attesa: stesso criterio fail-closed (silenzioso se fallisce).
          this.rentriFirLifecycleService.firmaInAttesa(fir.id).subscribe({
            next: r => this.sessioneFirma.set(r.sessione),
            error: () => this.sessioneFirma.set(null),
          })
        } else {
          this.azioniRentri.set([])
          this.sessioneFirma.set(null)
          this.miaFirma.set(null)
          this.eventi.set([])
        }
      },
      error: err => {
        // Il backend risponde 404 sia per FIR inesistente sia per FIR di un
        // altro tenant (nessuna fuga di esistenza): il messaggio resta
        // identico in entrambi i casi.
        this.error.set(
          err?.status === 404
            ? 'Formulario non trovato.'
            : this.extractError(err, 'Impossibile caricare il formulario. Riprova.')
        )
        this.loading.set(false)
      },
    })
  }

  private extractError(err: unknown, fallback: string): string {
    const message = (err as { error?: { message?: string | string[] } })?.error?.message
    if (Array.isArray(message)) return message.join(', ')
    return message || fallback
  }

  /**
   * Come {@link extractError}, ma per le chiamate con `responseType: 'blob'`: in caso di errore HTTP il corpo
   * (il JSON del backend con `message`) arriva come `Blob`, quindi va letto come testo prima.
   */
  private async extractErrorBlob(err: unknown, fallback: string): Promise<string> {
    const corpo = (err as { error?: unknown })?.error
    if (corpo instanceof Blob) {
      try {
        const json: unknown = JSON.parse(await corpo.text())
        return this.extractError({ error: json }, fallback)
      } catch {
        return fallback
      }
    }
    return this.extractError(err, fallback)
  }

  /** Mostra l'errore di una chiamata `blob` (messaggio vero del backend, non il generico). */
  private mostraErroreBlob(err: unknown, fallback: string): void {
    void this.extractErrorBlob(err, fallback).then(detail =>
      this.messageService.add({ severity: 'error', summary: 'Errore', detail })
    )
  }

  goBack(): void {
    this.router.navigate(['/fir'])
  }

  reload(): void {
    const id = this.route.snapshot.paramMap.get('id')
    if (id) this.loadFIR(id)
  }

  getStatoLabel(stato: FIRStato): string {
    const labels: Record<FIRStato, string> = {
      [FIRStato.BOZZA]: 'Bozza',
      [FIRStato.EMESSO]: 'Emesso',
      [FIRStato.IN_TRANSITO]: 'In transito',
      [FIRStato.CONSEGNATO]: 'Consegnato',
      [FIRStato.ANNULLATO]: 'Annullato',
    }
    return labels[stato] ?? stato
  }

  /** Tono della pillola di stato: gli stessi della Dashboard (`TONO_STATO_FIR`). */
  tonoStato(stato: FIRStato): TonoStato {
    return TONO_STATO_FIR[stato]
  }

  readonly FIRStato = FIRStato

  getOrigineLegameLabel(origine: string): string {
    return ORIGINE_LEGAME_LABELS[origine] ?? origine
  }

  /** V. fir-list.component.ts: lo stato RENTRI non ha senso prima dell'emissione o dopo l'annullo. */
  mostraStatoRentri(fir: FIR): boolean {
    return this.ff.has('rentri') && fir.stato !== FIRStato.BOZZA && fir.stato !== FIRStato.ANNULLATO
  }

  /**
   * Una BOZZA agganciata a un formulario dell'ente ha già il numero ufficiale: va letto, anche se la
   * sezione «Stato verso RENTRI» (sync, azioni verso l'ente) prima dell'emissione non ha senso.
   */
  mostraNumeroUfficiale(fir: FIR): boolean {
    return this.ff.has('rentri') && fir.stato === FIRStato.BOZZA && !!fir.rentriNumeroFir
  }

  /** Ruoli SUPER_ADMIN/ADMIN/OPERATOR: stessi ruoli richiesti dal backend su RENTRISyncController. */
  private canManageRENTRI(): boolean {
    // Senza il modulo rentri ogni chiamata /rentri/* risponde 403: nessuna azione, nessun caricamento.
    if (!this.ff.has('rentri')) return false
    const role = this.authService.currentUser()?.role
    return !!role && RENTRI_ROLES.includes(role)
  }

  /**
   * Sola lettura locale (versioni archiviate dell'xFIR, copie): ogni ruolo con il modulo rentri, VIEWER compreso.
   * Allowlist dei ruoli ammessi dal backend (l'AUTISTA no: 403): non si carica nemmeno l'elenco.
   */
  private canViewRENTRI(): boolean {
    const role = this.authService.currentUser()?.role
    return this.ff.has('rentri') && !!role && RENTRI_ROLES_LETTURA.includes(role)
  }

  canTrasmettereRentri(fir: FIR): boolean {
    return (
      !fir.bloccatoInvio &&
      !!fir.canSyncToRENTRI &&
      fir.rentriSyncStatus === 'PENDING' &&
      this.canManageRENTRI()
    )
  }

  /**
   * Mostra «Riprova» SOLO quando l'ultimo fallimento è di una famiglia per
   * cui ritentare ha senso (R1 Task 5, v. backend `traduciErroreRentri`).
   * Prima di questo controllo il pulsante compariva per qualunque FIR in
   * stato FAILED, anche dopo un 403 (credenziale non valida: ritentare non
   * cambia nulla) o un 429/423 (l'ente ha sospeso/bandito le richieste:
   * ritentare a mano peggiora la situazione) — esattamente il «tranello» che
   * il task vuole evitare. `rentriAzioneErrore` assente (FIR senza un
   * ultimo errore tradotto, es. dati di uno storico precedente a questo
   * cambiamento) ricade nel comportamento preesistente.
   */
  canRiprovareRentri(fir: FIR): boolean {
    if (!fir.canSyncToRENTRI || fir.rentriSyncStatus !== 'FAILED' || !this.canManageRENTRI()) {
      return false
    }
    return fir.rentriAzioneErrore === undefined || fir.rentriAzioneErrore === null
      ? true
      : fir.rentriAzioneErrore === 'RIPROVA'
  }

  /**
   * «Ritrasmetti» compare solo quando l'esito della trasmissione è incerto
   * (`VERIFICA_SU_RENTRI`) e il FIR è fermo: nessun nuovo tentativo parte da
   * solo e «Riprova» non è proposto. La ritrasmissione passa da una conferma.
   */
  mostraRitrasmettiDopoVerifica(fir: FIR): boolean {
    return (
      fir.rentriSyncStatus === 'PERMANENTLY_FAILED' &&
      fir.rentriAzioneErrore === 'VERIFICA_SU_RENTRI' &&
      !fir.rentriNumeroFir &&
      this.canManageRENTRI()
    )
  }

  /**
   * «Rileggi esito»: RENTRI ha la transazione ma l'esito non si è letto. Nessun
   * dialog: la riapertura riprende la stessa transazione, non crea un nuovo
   * formulario, quindi non c'è un doppione da scongiurare.
   */
  mostraRileggiEsito(fir: FIR): boolean {
    return (
      fir.rentriSyncStatus === 'PERMANENTLY_FAILED' &&
      fir.rentriAzioneErrore === 'RILEGGI_ESITO' &&
      !fir.rentriNumeroFir &&
      this.canManageRENTRI()
    )
  }

  /** «Vai al certificato»: unica azione utile quando il certificato manca o RENTRI l'ha rifiutato (403). Un codice non ritentabile produce sempre PERMANENTLY_FAILED; FAILED resta ammesso per prudenza. */
  mostraVaiAlCertificato(fir: FIR): boolean {
    return (
      (fir.rentriSyncStatus === 'FAILED' || fir.rentriSyncStatus === 'PERMANENTLY_FAILED') &&
      fir.rentriAzioneErrore === 'VEDI_CERTIFICATO' &&
      this.canManageRENTRI()
    )
  }

  canConfermareLegameRentri(fir: FIR): boolean {
    return (
      !!fir.rentriNumeroFirProposto &&
      !fir.rentriNumeroFir &&
      legameVistoDa(fir) !== null &&
      this.canManageRENTRI()
    )
  }

  /**
   * «Rilascia legame RENTRI» compare SOLO quando l'origine del legame è
   * ACQUISITO_DA_TERZI o AGGANCIO_MANUALE (R2 Task 3/8) — MAI su
   * TRASMESSO_DA_NOI: un formulario che abbiamo creato e trasmesso noi non si
   * "rilascia" da qui (si annullerebbe con gli endpoint del ciclo di vita,
   * R3). Un pulsante che appare e poi fallisce con un 400 di dominio è peggio
   * di un pulsante assente: il controllo qui rispecchia esattamente il
   * vincolo già imposto lato dominio (`FIR.rilasciaLegameRENTRI`).
   */
  canRilasciareLegameRentri(fir: FIR): boolean {
    return (
      !!fir.rentriNumeroFir &&
      !!fir.rentriOrigineLegame &&
      ORIGINI_RILASCIABILI.includes(fir.rentriOrigineLegame) &&
      this.canManageRENTRI()
    )
  }

  formattaQuantita(n: number): string {
    return formattaNumero(n)
  }

  /** "+25% · +30 kg" accanto alla quantità verificata; con dichiarata assente solo la differenza. */
  testoScostamento(s: ScostamentoPeso): string {
    const diff = `${s.differenza > 0 ? '+' : ''}${formattaNumero(s.differenza)} ${s.unita}`
    const base = s.percentuale === null ? diff : `${formattaPercentuale(s.percentuale)} · ${diff}`
    return s.oltreSoglia
      ? `scostamento ${base}: oltre la soglia del ${SOGLIA_AVVISO_SCOSTAMENTO_PESO_PERCENTO}%`
      : `scostamento ${base}`
  }

  /**
   * «Collega all'anagrafica» per una parte priva di riferimento al registro (FIR importato o con la
   * parte propria). Come il backend: non su una bozza ancora modificabile (si corregge con la
   * modifica), né su un FIR annullato (in locale o all'ente), e solo per chi può modificare i FIR.
   */
  puoCollegareParte(fir: FIR, ruolo: RuoloParteFir): boolean {
    if (fir.stato === FIRStato.ANNULLATO || fir.rentriStatoFormulario === 'Annullato') return false
    // Una bozza non modificabile (legata a RENTRI, firmata, in attesa di firma) non ha altra strada.
    if (fir.stato === FIRStato.BOZZA && fir.modificabile !== false) return false
    if (!puoModificareFir(this.authService.currentUser()?.role)) return false
    const [snapshot, riferimento] =
      ruolo === 'PRODUTTORE'
        ? [fir.produttore, fir.produttoreId]
        : ruolo === 'TRASPORTATORE'
          ? [fir.trasportatore, fir.trasportatoreId]
          : [fir.destinatario, fir.destinatarioId]
    return !!snapshot && !riferimento
  }

  etichettaRuoloParte(ruolo: RuoloParteFir): string {
    return ruolo === 'PRODUTTORE'
      ? 'il produttore'
      : ruolo === 'TRASPORTATORE'
        ? 'il trasportatore'
        : 'il destinatario'
  }

  /** Pagina dell'anagrafica dove censire la ditta mancante. */
  percorsoAnagrafica(ruolo: RuoloParteFir): string {
    return ruolo === 'PRODUTTORE'
      ? '/produttori'
      : ruolo === 'TRASPORTATORE'
        ? '/trasportatori'
        : '/destinatari'
  }

  /**
   * Stato del router per «Censisci»: i dati della parte del FIR precompilano il dialog della lista
   * (nello stato, mai in query: nessun codice fiscale nell'URL). Vedi `precompila-anagrafica.ts`.
   */
  statoCensisci(ruolo: RuoloParteFir): ReturnType<typeof statoPrecompila> | undefined {
    const fir = this.fir()
    if (!fir) return undefined
    const parte =
      ruolo === 'PRODUTTORE'
        ? fir.produttore
        : ruolo === 'TRASPORTATORE'
          ? fir.trasportatore
          : fir.destinatario
    return statoPrecompila(parte, fir.id)
  }

  identificativiCandidata(c: CandidatoParteFir): string {
    return etichettaIdentificativiCompleta(c.partitaIva ?? undefined, c.codiceFiscale ?? undefined)
  }

  apriCollegaParte(ruolo: RuoloParteFir): void {
    const fir = this.fir()
    if (!fir) return
    this.collegaRuolo.set(ruolo)
    this.collegaCandidate.set([])
    this.collegaErrore.set(null)
    this.collegaCaricamento.set(true)
    this.firService.candidatiParteFir(fir.id, ruolo).subscribe({
      next: candidate => {
        this.collegaCandidate.set(candidate)
        this.collegaCaricamento.set(false)
      },
      error: err => {
        this.collegaCaricamento.set(false)
        this.collegaErrore.set(this.extractError(err, 'Impossibile cercare le anagrafiche.'))
      },
    })
  }

  chiudiCollegaParte(): void {
    this.collegaRuolo.set(null)
    this.collegaCandidate.set([])
    this.collegaErrore.set(null)
  }

  collegaParte(candidata: CandidatoParteFir): void {
    const fir = this.fir()
    const ruolo = this.collegaRuolo()
    if (!fir || !ruolo || this.collegaInCorso()) return
    this.collegaInCorso.set(true)
    this.collegaErrore.set(null)
    this.firService.collegaParteFir(fir.id, ruolo, candidata.id).subscribe({
      next: aggiornato => {
        this.collegaInCorso.set(false)
        this.fir.set(aggiornato)
        this.chiudiCollegaParte()
        this.messageService.add({
          severity: 'success',
          summary: 'Parte collegata',
          detail: `${candidata.ragioneSociale} è ora collegata all'anagrafica.`,
        })
      },
      error: err => {
        // Il dialog resta aperto con il motivo del server (422 identificativi diversi, 409 gia' collegata...).
        this.collegaInCorso.set(false)
        this.collegaErrore.set(this.extractError(err, 'Impossibile collegare la parte.'))
      },
    })
  }

  /** «Conferma consegna» solo su un FIR in transito NON legato a RENTRI (lì comanda RENTRI). */
  puoConfermareConsegna(fir: FIR): boolean {
    return this.puoOperare() && fir.stato === FIRStato.IN_TRANSITO && !fir.rentriNumeroFir
  }

  /** Emissione, presa in carico, consegna: il backend le ammette ai soli ruoli operativi. */
  puoOperare(): boolean {
    return puoCreareFir(this.authService.currentUser()?.role)
  }

  /** «Modifica» solo su una bozza modificabile e per i ruoli che possono modificare. */
  puoModificare(fir: FIR): boolean {
    return (
      fir.stato === FIRStato.BOZZA &&
      !!fir.modificabile &&
      puoModificareFir(this.authService.currentUser()?.role)
    )
  }

  /** Perché una bozza non è modificabile (vuoto se lo è o se non è una bozza). */
  motivoNonModificabile(fir: FIR): string {
    if (fir.stato !== FIRStato.BOZZA || fir.modificabile !== false) return ''
    return testoMotivoNonModificabile(fir.motivoNonModificabile)
  }

  /** Apre la modifica nella lista (il dialog di «Nuovo FIR» è riusato). */
  modifica(fir: FIR): void {
    void this.router.navigate(['/fir'], { queryParams: { modifica: fir.id } })
  }

  haAzioni(fir: FIR): boolean {
    return (
      this.puoModificare(fir) ||
      fir.stato === FIRStato.BOZZA ||
      fir.stato === FIRStato.EMESSO ||
      this.puoConfermareConsegna(fir) ||
      this.canTrasmettereRentri(fir) ||
      this.canRiprovareRentri(fir) ||
      this.mostraRitrasmettiDopoVerifica(fir) ||
      this.mostraRileggiEsito(fir) ||
      this.mostraVaiAlCertificato(fir) ||
      this.canConfermareLegameRentri(fir) ||
      this.canRilasciareLegameRentri(fir) ||
      this.canAccettareCarico(fir) ||
      this.canFirmarePartenza(fir) ||
      this.canAggiungereAnnotazione(fir) ||
      this.canFirmareAnnotazione(fir) ||
      this.canDichiararSostaTecnica(fir) ||
      this.canFirmareSostaTecnica(fir) ||
      this.canDichiararTrasbordoTotale(fir) ||
      this.canFirmareTrasbordoTotale(fir) ||
      this.trasbordoInAttesaDelNuovo(fir) ||
      this.canVerificareTrasbordoTotale(fir) ||
      this.canVerificareSostaTecnica(fir) ||
      this.canIndicareNuovoDestinatario(fir) ||
      this.canFirmareDestinatarioSuccessivo(fir) ||
      this.canVerificareNuovoDestinatario(fir) ||
      this.canDichiararTrasbordoParziale(fir) ||
      this.canFirmareTrasbordoParziale(fir) ||
      this.canAnnullareRentri(fir) ||
      this.canScaricarePdfRentri(fir)
    )
  }

  /** Emissione o presa in carico in corso: la firma RENTRI puo' attendere fino a 20 s la conferma sul telefono. */
  protected readonly azioneInCorso = signal(false)

  emettiFIR(fir: FIR): void {
    this.azioneInCorso.set(true)
    // `firmaRentri`: se il FIR e' legato a RENTRI il backend propone anche la firma di partenza; un suo
    // fallimento non annulla l'emissione (arriva come avviso in `firmaRentri`).
    this.firService.emettiFIR(fir.id, { firmaRentri: true }).subscribe({
      next: updated => {
        this.azioneInCorso.set(false)
        this.fir.set(updated)
        this.messageService.add({
          severity: 'success',
          summary: 'FIR emesso',
          detail: 'Il formulario è stato emesso correttamente',
        })
        this.mostraFirmaRentriDopoAzione(updated.firmaRentri)
      },
      error: err => {
        this.azioneInCorso.set(false)
        this.messageService.add({
          severity: 'error',
          summary: 'Errore',
          detail: this.extractError(err, "Errore nell'emissione del FIR"),
        })
      },
    })
  }

  /**
   * Esito della firma di partenza proposta da «Emetti» / «Presa in carico». L'azione locale e' gia'
   * riuscita (ha il suo messaggio): qui si dice solo cosa resta da fare su RENTRI, e si ricarica per far
   * comparire il banner (firma in attesa o da completare).
   */
  private mostraFirmaRentriDopoAzione(esito: EsitoFirmaPartenzaDopoAzione | undefined): void {
    if (!esito || esito.stato === 'NON_APPLICABILE') return
    switch (esito.stato) {
      case 'NON_ANCORA_LEGATO':
        // Trasmissione in corso: nessun avviso di errore, e' il percorso normale.
        this.messageService.add({
          severity: 'info',
          summary: 'Firma RENTRI più tardi',
          detail: esito.avviso,
        })
        return
      case 'COMPLETATA':
        this.messageService.add({
          severity: 'success',
          summary: 'Partenza firmata su RENTRI',
          detail: 'RENTRI ha registrato la firma: il viaggio è avviato.',
        })
        break
      case 'IN_ATTESA':
        this.messageService.add({
          severity: 'info',
          summary: 'Conferma la firma sul telefono',
          detail:
            "Apri l'app RENTRI FIR Digitale e conferma la richiesta, poi premi «Ho confermato, controlla».",
        })
        break
      default:
        this.messageService.add({
          severity: 'warn',
          summary: 'Firma RENTRI da completare',
          detail: esito.avviso,
        })
    }
    this.reload()
  }

  /**
   * «Firma la partenza su RENTRI» compare solo per un FIR legato quando l'ente propone una firma di
   * partenza fra le azioni (mai dedotta dallo stato locale) e non c'e' gia' una richiesta in attesa
   * (che ha il suo banner con «Ho confermato, controlla»).
   */
  canFirmarePartenza(fir: FIR): boolean {
    return (
      !!fir.rentriNumeroFir &&
      this.canManageRENTRI() &&
      OPERAZIONI_FIRMA_PARTENZA.some(o => this.haOperazioneRentri(o)) &&
      !this.sessioneFirma()
    )
  }

  firmaPartenza(fir: FIR): void {
    this.firmaInCorso.set(true)
    this.rentriFirLifecycleService.firmaPartenza(fir.id).subscribe({
      next: r => {
        this.firmaInCorso.set(false)
        this.mostraEsitoFirma(r.firma)
        this.reload()
      },
      error: err => {
        this.firmaInCorso.set(false)
        this.messageService.add({
          severity: 'error',
          summary: 'Errore',
          detail: this.extractError(err, 'Impossibile firmare la partenza su RENTRI'),
        })
        this.reload()
      },
    })
  }

  // --- Annotazione (FIR in viaggio, P4) ---

  /** Il pulsante nasce SOLO da `/azioni` (`Annotazione`), per un FIR legato, un ruolo abilitato e senza una firma gia' in attesa. */
  canAggiungereAnnotazione(fir: FIR): boolean {
    return (
      !!fir.rentriNumeroFir &&
      this.canManageRENTRI() &&
      this.haOperazioneRentri('Annotazione') &&
      !this.sessioneFirma()
    )
  }

  /** Un'annotazione gia' registrata presso l'ente e non ancora firmata: lo dice `/azioni`, mai lo stato locale. */
  canFirmareAnnotazione(fir: FIR): boolean {
    return (
      !!fir.rentriNumeroFir &&
      this.canManageRENTRI() &&
      this.haOperazioneRentri('AcquisizioneFirmaAnnotazione') &&
      !this.sessioneFirma() &&
      this.annotazioneDaFirmare() !== null
    )
  }

  /**
   * Il testo dell'ultima annotazione della nostra azienda accettata dall'ente e non ancora firmata, dallo
   * storico (dal piu' recente). `null` se non c'e': un'annotazione in attesa inserita da un altro soggetto
   * non si firma da qui, perche' non ne conosciamo il testo.
   */
  protected annotazioneDaFirmare(): string | null {
    const evento = this.annotazioneInSospeso()
    const testo = (evento?.payload as { annotazione?: unknown } | null | undefined)?.annotazione
    return typeof testo === 'string' ? testo : null
  }

  /**
   * L'annotazione in sospeso ha un esito ignoto (INVIATA/INCERTA): il backend la riconcilia con l'ente prima
   * della firma (la firma parte solo se l'ente la mostra con il nostro soggetto e lo stesso testo).
   */
  protected annotazioneDaVerificare(): boolean {
    const esito = this.annotazioneInSospeso()?.esito
    return esito === 'INVIATA' || esito === 'INCERTA'
  }

  /**
   * Come il backend: l'ultimo invio dopo l'ultima firma accettata. ACCETTATA = nostra e accettata;
   * INVIATA/INCERTA = esito ignoto, da riconciliare; RIFIUTATA = chiuso (si guarda l'invio precedente).
   */
  private annotazioneInSospeso(): EventoFirRentri | null {
    // Come il backend: una firma chiude solo l'annotazione con il suo hash; una riga storica senza hash chiude tutto.
    const firmate = new Set<string>()
    const righe = this.senzaTentativiRifiutati('Annotazione', (p: unknown) =>
      String((p as { annotazione?: unknown } | null | undefined)?.annotazione ?? '')
    )
    for (const e of righe) {
      if (e.operazione === 'AcquisizioneFirmaAnnotazione' && e.esito === 'ACCETTATA') {
        const hash = (e.payload as { testoSha256?: unknown } | null | undefined)?.testoSha256
        if (typeof hash !== 'string') return null
        firmate.add(hash)
      }
      // Un reset o un rollback accettati cambiano cio' che c'e' presso l'ente (R4): lo storico precedente non vale.
      if (
        (e.operazione === 'Reset' || e.operazione === 'RollbackFirma') &&
        e.esito === 'ACCETTATA'
      ) {
        return null
      }
      if (e.operazione === 'Annotazione') {
        const testo = (e.payload as { annotazione?: unknown } | null | undefined)?.annotazione
        if (firmate.has(sha256Hex(String(testo ?? '')))) continue
        return e
      }
    }
    return null
  }

  apriDialogAnnotazione(): void {
    this.annotazioneTesto = ''
    this.annotazioneErrore.set(null)
    this.annotazioneDialogVisible.set(true)
  }

  /** Almeno un carattere che non sia spazio, al massimo 10.000 (limite del contratto). */
  annotazioneValida(): boolean {
    return (
      this.annotazioneTesto.trim().length > 0 && this.annotazioneTesto.length <= this.annotazioneMax
    )
  }

  confermaAnnotazione(): void {
    const fir = this.fir()
    if (!fir || !this.annotazioneValida() || this.annotazioneInCorso()) return
    this.inviaAnnotazione(fir.id, this.annotazioneTesto)
  }

  private inviaAnnotazione(firId: string, testo: string, conferma?: ConfermaReinvio): void {
    if (this.annotazioneInCorso()) return
    this.annotazioneInCorso.set(true)
    this.annotazioneErrore.set(null)
    const richiesta = conferma
      ? this.rentriFirLifecycleService.aggiungiAnnotazione(firId, testo, conferma)
      : this.rentriFirLifecycleService.aggiungiAnnotazione(firId, testo)
    richiesta.subscribe({
      next: esito => {
        this.annotazioneInCorso.set(false)
        this.annotazioneDialogVisible.set(false)
        this.messageService.add({
          severity: 'success',
          summary: 'Annotazione inviata a RENTRI',
          detail: "L'ente ha registrato l'annotazione.",
        })
        if (esito.firma.esito === 'DA_COMPLETARE') {
          this.messageService.add({
            severity: 'warn',
            summary: 'Firma RENTRI da completare',
            detail: esito.firma.avviso,
          })
        } else {
          this.mostraEsitoFirma(esito.firma)
        }
        this.reload()
      },
      error: err => {
        this.annotazioneInCorso.set(false)
        if (this.chiediConfermaReinvio(err, c => this.inviaAnnotazione(firId, testo, c))) return
        if (this.codiceErrore(err) === 'ANNOTAZIONE_ESITO_INCERTO') {
          // Esito ignoto: niente secondo invio a caldo. Si chiude il dialog e si ricarica; un nuovo tentativo
          // controlla prima con l'ente se l'annotazione e' gia' registrata.
          this.annotazioneDialogVisible.set(false)
          this.messageService.add({
            severity: 'warn',
            summary: 'Esito dell’annotazione da verificare',
            detail: this.extractError(err, 'L’esito dell’annotazione non è noto.'),
            life: 12000,
          })
          this.reload()
          return
        }
        // Il messaggio resta nel dialog: il testo scritto non si perde.
        this.annotazioneErrore.set(
          this.extractError(err, "Errore nell'invio dell'annotazione a RENTRI")
        )
        this.reload()
      },
    })
  }

  firmaAnnotazione(fir: FIR): void {
    this.firmaInCorso.set(true)
    this.rentriFirLifecycleService.firmaAnnotazione(fir.id).subscribe({
      next: esito => {
        this.firmaInCorso.set(false)
        this.mostraEsitoFirma(esito)
        this.reload()
      },
      error: err => {
        this.firmaInCorso.set(false)
        this.messageService.add({
          severity: 'error',
          summary: 'Errore',
          detail: this.extractError(err, "Impossibile firmare l'annotazione su RENTRI"),
        })
        this.reload()
      },
    })
  }

  // --- Invii senza esito («Verifica con l'ente») ---

  /**
   * Come `invioAperto` del backend (storico dal piu' recente): l'ultima riga dell'operazione se `INVIATA`/`INCERTA`.
   * Un nuovo invio confermato e poi rifiutato non chiude il tentativo che doveva sostituire: resta aperto quello.
   * `azzera` indica le righe dopo le quali (andando indietro) non c'e' piu' nulla da verificare.
   */
  private invioSenzaEsito(
    operazione: string,
    azzera: (riga: EventoFirRentri) => boolean = () => false
  ): EventoFirRentri | null {
    const storico = this.eventi()
    const aperta = (r: EventoFirRentri | undefined) =>
      r && (r.esito === 'INVIATA' || r.esito === 'INCERTA') ? r : null
    for (const riga of storico) {
      if (azzera(riga)) return null
      if (riga.operazione !== operazione) continue
      if (riga.esito !== 'RIFIUTATA') return aperta(riga)
      const sostituito = tentativoSostituito(riga)
      return aperta(storico.find(r => r.id === sostituito))
    }
    return null
  }

  /**
   * Lo storico senza i tentativi di `operazione` chiusi da una `RIFIUTATA`: la riga del rifiuto e le
   * `INVIATA`/`INCERTA` dello stesso contenuto. Dopo un reinvio confermato e poi rifiutato resta il tentativo
   * che doveva sostituire. Le `ACCETTATA` restano sempre; un contenuto illeggibile (`null`) non si accoppia.
   */
  private senzaTentativiRifiutati(
    operazione: string,
    identita: (payload: unknown) => string | null
  ): EventoFirRentri[] {
    const storico = this.eventi()
    const chiusi = new Set<string>()
    const attesi = new Map<string, string>()
    return storico.filter(riga => {
      if (riga.operazione !== operazione || riga.esito === 'ACCETTATA') return true
      const id = identita(riga.payload)
      if (id === null) return riga.esito !== 'RIFIUTATA'
      const atteso = attesi.get(id)
      if (atteso !== undefined) {
        if (atteso !== riga.id) return false
        attesi.delete(id)
      }
      if (riga.esito !== 'RIFIUTATA') return !chiusi.has(id)
      const sostituito = storico.find(r => r.id === tentativoSostituito(riga))
      if (sostituito && identita(sostituito.payload) === id) attesi.set(id, sostituito.id)
      else chiusi.add(id)
      return false
    })
  }

  private accettata(riga: EventoFirRentri, operazione: string): boolean {
    return riga.operazione === operazione && riga.esito === 'ACCETTATA'
  }

  /** Un reset o un rollback accettati cambiano cio' che c'e' presso l'ente. */
  private azzeraStorico(riga: EventoFirRentri): boolean {
    return this.accettata(riga, 'Reset') || this.accettata(riga, 'RollbackFirma')
  }

  // --- Sosta tecnica (FIR in viaggio, P5) ---

  /** Il pulsante nasce SOLO da `/azioni` (`SostaTecnica`), per un FIR legato, un ruolo abilitato e senza una firma gia' in attesa. */
  canDichiararSostaTecnica(fir: FIR): boolean {
    return (
      !!fir.rentriNumeroFir &&
      this.canManageRENTRI() &&
      this.haOperazioneRentri('SostaTecnica') &&
      !this.sessioneFirma()
    )
  }

  /** Una sosta gia' registrata presso l'ente e non ancora firmata: lo dice `/azioni`, mai lo stato locale. */
  canFirmareSostaTecnica(fir: FIR): boolean {
    return (
      !!fir.rentriNumeroFir &&
      this.canManageRENTRI() &&
      this.haOperazioneRentri('AcquisizioneFirmaSostaTecnica') &&
      !this.sessioneFirma() &&
      this.sostaDaFirmare() !== null
    )
  }

  /**
   * Luogo e date (UTC) dell'ultima sosta della nostra azienda accettata dall'ente e non ancora firmata, dallo
   * storico. `null` se non c'e': una sosta in attesa dichiarata da un altro soggetto non si firma da qui,
   * perche' non ne conosciamo il contenuto.
   */
  protected sostaDaFirmare(): string | null {
    const evento = this.sostaInSospeso()
    const p = evento?.payload as
      | {
          luogo_stazionamento?: unknown
          data_ora_sospensione?: unknown
          data_ora_ripresa?: unknown
        }
      | null
      | undefined
    if (
      typeof p?.luogo_stazionamento !== 'string' ||
      typeof p.data_ora_sospensione !== 'string' ||
      typeof p.data_ora_ripresa !== 'string'
    ) {
      return null
    }
    return `${p.luogo_stazionamento} (dal ${formattaIstante(p.data_ora_sospensione)} al ${formattaIstante(p.data_ora_ripresa)})`
  }

  /** L'invio della sosta ha un esito ignoto (INVIATA/INCERTA): il backend lo riconcilia con l'ente prima della firma. */
  protected sostaDaVerificare(): boolean {
    const esito = this.sostaInSospeso()?.esito
    return esito === 'INVIATA' || esito === 'INCERTA'
  }

  /**
   * Come il backend: l'ultimo invio dopo l'ultima firma accettata. ACCETTATA = nostra e accettata;
   * INVIATA/INCERTA = esito ignoto, da riconciliare; RIFIUTATA = chiuso (si guarda l'invio precedente).
   */
  private sostaInSospeso(): EventoFirRentri | null {
    const firmate = new Set<string>()
    for (const e of this.senzaTentativiRifiutati('SostaTecnica', hashSosta)) {
      if (e.operazione === 'AcquisizioneFirmaSostaTecnica' && e.esito === 'ACCETTATA') {
        const hash = (e.payload as { sostaSha256?: unknown } | null | undefined)?.sostaSha256
        if (typeof hash !== 'string') return null
        firmate.add(hash)
      }
      if (
        (e.operazione === 'Reset' || e.operazione === 'RollbackFirma') &&
        e.esito === 'ACCETTATA'
      ) {
        return null
      }
      if (e.operazione === 'SostaTecnica') {
        const hash = hashSosta(e.payload)
        if (hash === null || !firmate.has(hash)) return e
      }
    }
    return null
  }

  apriDialogSostaTecnica(): void {
    this.sostaLuogo = ''
    this.sostaSospensione = ''
    this.sostaRipresa = ''
    this.sostaErrore.set(null)
    this.sostaDialogVisible.set(true)
  }

  /** Istanti (ms) delle due date del dialog, oppure `null` se mancano o non sono date valide. */
  private sostaIstanti(): { sospensione: number; ripresa: number } | null {
    if (!this.sostaSospensione || !this.sostaRipresa) return null
    const sospensione = new Date(this.sostaSospensione).getTime()
    const ripresa = new Date(this.sostaRipresa).getTime()
    return Number.isNaN(sospensione) || Number.isNaN(ripresa) ? null : { sospensione, ripresa }
  }

  /** Il motivo per cui le date non vanno (solo se entrambe sono valide: gli altri casi li copre il pulsante disabilitato). */
  sostaMessaggioDate(): string | null {
    const istanti = this.sostaIstanti()
    return istanti && istanti.sospensione >= istanti.ripresa
      ? 'La ripresa deve essere successiva alla sospensione.'
      : null
  }

  /** Luogo da 1 a 1000 caratteri (non solo spazi), due date valide e sospensione < ripresa. */
  sostaValida(): boolean {
    const luogo = this.sostaLuogo.trim()
    const istanti = this.sostaIstanti()
    return (
      luogo.length > 0 &&
      luogo.length <= this.sostaLuogoMax &&
      istanti !== null &&
      istanti.sospensione < istanti.ripresa
    )
  }

  confermaSostaTecnica(): void {
    const fir = this.fir()
    if (!fir || !this.sostaValida() || this.sostaInCorso()) return
    this.inviaSostaTecnica(fir.id, {
      luogoStazionamento: this.sostaLuogo.trim(),
      // `datetime-local` e' ora locale: all'ente va l'istante in UTC.
      dataOraSospensione: new Date(this.sostaSospensione).toISOString(),
      dataOraRipresa: new Date(this.sostaRipresa).toISOString(),
    })
  }

  private inviaSostaTecnica(firId: string, dati: DatiSostaTecnica): void {
    if (this.sostaInCorso()) return
    this.sostaInCorso.set(true)
    this.sostaErrore.set(null)
    this.rentriFirLifecycleService.dichiaraSostaTecnica(firId, dati).subscribe({
      next: esito => {
        this.sostaInCorso.set(false)
        this.sostaDialogVisible.set(false)
        this.messageService.add({
          severity: 'success',
          summary: 'Sosta tecnica inviata a RENTRI',
          detail: "L'ente ha registrato la sosta tecnica.",
        })
        if (esito.firma.esito === 'DA_COMPLETARE') {
          this.messageService.add({
            severity: 'warn',
            summary: 'Firma RENTRI da completare',
            detail: esito.firma.avviso,
          })
        } else {
          this.mostraEsitoFirma(esito.firma)
        }
        this.reload()
      },
      error: err => {
        this.sostaInCorso.set(false)
        const ripeti = (reinvioConfermato: ConfermaReinvio) =>
          this.inviaSostaTecnica(firId, { ...dati, reinvioConfermato })
        if (this.chiediConfermaReinvio(err, ripeti)) return
        if (this.codiceErrore(err) === 'SOSTA_TECNICA_ESITO_INCERTO') {
          // Esito ignoto: niente secondo invio a caldo (v. annotazione). Il dialog si chiude e si ricarica.
          this.sostaDialogVisible.set(false)
          this.messageService.add({
            severity: 'warn',
            summary: 'Esito della sosta tecnica da verificare',
            detail: this.extractError(err, 'L’esito della sosta tecnica non è noto.'),
            life: 12000,
          })
          this.reload()
          return
        }
        // Il messaggio resta nel dialog: i dati scritti non si perdono.
        this.sostaErrore.set(
          this.extractError(err, "Errore nell'invio della sosta tecnica a RENTRI")
        )
        this.reload()
      },
    })
  }

  /** «Verifica con l'ente» c'e' finche' l'ultimo invio nostro di sosta e' senza esito, qualunque cosa proponga `/azioni`. */
  canVerificareSostaTecnica(fir: FIR): boolean {
    return (
      !!fir.rentriNumeroFir &&
      this.canManageRENTRI() &&
      this.invioSenzaEsito(
        'SostaTecnica',
        e => this.azzeraStorico(e) || this.accettata(e, 'AcquisizioneFirmaSostaTecnica')
      ) !== null
    )
  }

  verificaSostaTecnica(fir: FIR): void {
    if (this.verificaSostaInCorso()) return
    this.verificaSostaInCorso.set(true)
    this.rentriFirLifecycleService.verificaSostaTecnica(fir.id).subscribe({
      next: esito => {
        this.verificaSostaInCorso.set(false)
        const messaggi = {
          PRESENTE: {
            severity: 'success',
            detail: "L'ente ha registrato la sosta tecnica.",
          },
          ASSENTE:
            esito.richiedeConferma === false
              ? {
                  severity: 'warn',
                  detail:
                    "L'ente ha rifiutato l’invio della sosta tecnica: puoi dichiararla di nuovo.",
                }
              : {
                  severity: 'warn',
                  detail:
                    "L'ente non mostra nessuna sosta tecnica. Puoi dichiararla di nuovo: se lo ripeti ti chiediamo conferma.",
                },
          NIENTE_DA_VERIFICARE: {
            severity: 'info',
            detail: 'Non c’è nessun invio da verificare.',
          },
        } as const
        this.messageService.add({
          summary: 'Verifica con l’ente',
          // Ogni altro esito (`ALTRO…`): l'ente mostra solo soste diverse dalla nostra.
          ...(esito.esito === 'ALTRA_SOSTA' || !messaggi[esito.esito]
            ? {
                severity: 'warn',
                detail:
                  "L'ente non mostra la sosta inviata dalla tua azienda. Controlla il formulario sul portale RENTRI prima di dichiararla di nuovo: se lo ripeti ti chiediamo conferma.",
              }
            : messaggi[esito.esito as keyof typeof messaggi]),
        })
        this.reload()
      },
      error: err => {
        this.verificaSostaInCorso.set(false)
        this.messageService.add({
          severity: 'warn',
          summary: 'Verifica con l’ente non conclusa',
          detail: this.extractError(err, 'Impossibile verificare la sosta tecnica con l’ente'),
          life: 10000,
        })
        this.reload()
      },
    })
  }

  firmaSostaTecnica(fir: FIR): void {
    this.firmaInCorso.set(true)
    this.rentriFirLifecycleService.firmaSostaTecnica(fir.id).subscribe({
      next: esito => {
        this.firmaInCorso.set(false)
        this.mostraEsitoFirma(esito)
        this.reload()
      },
      error: err => {
        this.firmaInCorso.set(false)
        this.messageService.add({
          severity: 'error',
          summary: 'Errore',
          detail: this.extractError(err, 'Impossibile firmare la sosta tecnica su RENTRI'),
        })
        this.reload()
      },
    })
  }

  // --- Trasbordo totale (FIR in viaggio, P6) ---

  /** Il pulsante nasce SOLO da `/azioni` (`TrasbordoTotale`), per un FIR legato, un ruolo abilitato e senza una firma gia' in attesa. */
  canDichiararTrasbordoTotale(fir: FIR): boolean {
    return (
      !!fir.rentriNumeroFir &&
      this.canManageRENTRI() &&
      this.haOperazioneRentri('TrasbordoTotale') &&
      !this.sessioneFirma()
    )
  }

  /**
   * La firma e' del NUOVO trasportatore: il banner compare solo se l'ente la propone e NOI non abbiamo dichiarato
   * quel trasbordo (chi lo ha dichiarato attende, non firma). Il backend ricontrolla che l'azienda sia davvero il
   * nuovo trasportatore mostrato dall'ente.
   */
  canFirmareTrasbordoTotale(fir: FIR): boolean {
    return (
      !!fir.rentriNumeroFir &&
      this.canManageRENTRI() &&
      this.haOperazioneRentri('AcquisizioneFirmaTrasbordoTotale') &&
      !this.sessioneFirma() &&
      this.trasbordoInSospeso() === null
    )
  }

  /** Abbiamo dichiarato noi un trasbordo che aspetta ancora la firma del nuovo trasportatore. */
  trasbordoInAttesaDelNuovo(fir: FIR): boolean {
    return (
      !!fir.rentriNumeroFir &&
      this.canManageRENTRI() &&
      this.haOperazioneRentri('AcquisizioneFirmaTrasbordoTotale') &&
      this.trasbordoInSospeso() !== null
    )
  }

  /** Nuovo trasportatore e inizio del trasbordo dichiarato da noi, dal payload dello storico. */
  protected trasbordoDichiarato(): string {
    const p = this.trasbordoInSospeso()?.payload as
      | {
          trasportatore?: { denominazione?: unknown }
          presa_in_carico?: { data_ora_inizio_trasporto?: unknown }
        }
      | null
      | undefined
    const nome =
      typeof p?.trasportatore?.denominazione === 'string' ? p.trasportatore.denominazione : null
    const inizio =
      typeof p?.presa_in_carico?.data_ora_inizio_trasporto === 'string'
        ? p.presa_in_carico.data_ora_inizio_trasporto
        : null
    return nome
      ? `a ${nome}${inizio ? ` dal ${formattaIstante(inizio)}` : ''}`
      : 'a un nuovo trasportatore'
  }

  /**
   * Il pulsante «Verifica con l'ente» c'e' finche' l'ultimo invio nostro e' senza esito, qualunque cosa proponga
   * `/azioni` (il nuovo trasportatore puo' avere gia' firmato). Ruolo abilitato e FIR legato, come le altre azioni.
   */
  canVerificareTrasbordoTotale(fir: FIR): boolean {
    return (
      !!fir.rentriNumeroFir &&
      this.canManageRENTRI() &&
      this.invioSenzaEsito(
        'TrasbordoTotale',
        e => this.azzeraStorico(e) || this.accettata(e, 'AcquisizioneFirmaTrasbordoTotale')
      ) !== null
    )
  }

  /**
   * Come il backend: l'ultimo invio NOSTRO dopo l'ultima firma, reset o rollback accettati. ACCETTATA = nostro e
   * accettato; INVIATA/INCERTA = esito ignoto; RIFIUTATA = chiuso (si guarda l'invio precedente).
   */
  private trasbordoInSospeso(): EventoFirRentri | null {
    // Le righe di uno stesso invio portano lo stesso corpo.
    const righe = this.senzaTentativiRifiutati('TrasbordoTotale', p => JSON.stringify(p ?? null))
    for (const e of righe) {
      if (e.operazione === 'AcquisizioneFirmaTrasbordoTotale' && e.esito === 'ACCETTATA')
        return null
      if (
        (e.operazione === 'Reset' || e.operazione === 'RollbackFirma') &&
        e.esito === 'ACCETTATA'
      ) {
        return null
      }
      if (e.operazione === 'TrasbordoTotale') return e
    }
    return null
  }

  apriDialogTrasbordoTotale(_fir: FIR): void {
    this.tbTrasportatoreId = null
    this.tbNome = ''
    this.tbCognome = ''
    this.tbTargaAutomezzo = ''
    this.tbTargaRimorchio = ''
    this.tbPercorso = ''
    this.tbRimorchioPrecedente = false
    this.tbInizio = this.adessoPerDatetimeLocal()
    this.trasbordoErrore.set(null)
    this.trasbordoTrasportatori.set([])
    this.trasbordoTrasportatoriTotale.set(0)
    this.trasbordoDialogVisible.set(true)
    // Il nuovo trasportatore si sceglie dall'anagrafica dell'azienda (snapshot letto dal backend).
    this.registryService.getTrasportatori(1, 100).subscribe({
      next: r => {
        this.trasbordoTrasportatori.set(r.items)
        this.trasbordoTrasportatoriTotale.set(r.total ?? r.items.length)
      },
      error: () =>
        this.trasbordoErrore.set(
          "Impossibile caricare l'elenco dei trasportatori dall'anagrafica: chiudi e riprova."
        ),
    })
  }

  /** Adesso, in ora locale, nel formato di `datetime-local` (`2026-11-18T13:00`). */
  private adessoPerDatetimeLocal(): string {
    const d = new Date()
    const due = (n: number): string => String(n).padStart(2, '0')
    return `${d.getFullYear()}-${due(d.getMonth() + 1)}-${due(d.getDate())}T${due(d.getHours())}:${due(d.getMinutes())}`
  }

  /** Nuovo trasportatore, conducente (nome e cognome), almeno una targa e un inizio valido: quanto chiede l'ente. */
  trasbordoValido(): boolean {
    return (
      !!this.tbTrasportatoreId &&
      this.trasbordoTrasportatori().some(t => t.id === this.tbTrasportatoreId) &&
      this.tbNome.trim() !== '' &&
      this.tbCognome.trim() !== '' &&
      (this.tbTargaAutomezzo.trim() !== '' || this.tbTargaRimorchio.trim() !== '') &&
      this.tbInizio !== '' &&
      !Number.isNaN(new Date(this.tbInizio).getTime())
    )
  }

  confermaTrasbordoTotale(): void {
    const fir = this.fir()
    if (!fir || !this.trasbordoValido() || this.trasbordoInCorso()) return
    this.inviaTrasbordoTotale(fir.id, {
      trasportatoreId: this.tbTrasportatoreId as string,
      conducenteNome: this.tbNome.trim(),
      conducenteCognome: this.tbCognome.trim(),
      targaAutomezzo: this.tbTargaAutomezzo.trim().toUpperCase() || undefined,
      targaRimorchio: this.tbTargaRimorchio.trim() || undefined,
      percorso: this.tbPercorso.trim() || undefined,
      // `datetime-local` e' ora locale: all'ente va l'istante in UTC.
      dataOraInizioTrasporto: new Date(this.tbInizio).toISOString(),
      ...(this.tbRimorchioPrecedente ? { presaInCaricoRimorchioPrecedente: true } : {}),
    })
  }

  private inviaTrasbordoTotale(firId: string, dati: DatiTrasbordoTotale): void {
    if (this.trasbordoInCorso()) return
    this.trasbordoInCorso.set(true)
    this.trasbordoErrore.set(null)
    this.rentriFirLifecycleService.dichiaraTrasbordoTotale(firId, dati).subscribe({
      next: esito => {
        this.trasbordoInCorso.set(false)
        this.trasbordoDialogVisible.set(false)
        this.messageService.add({
          severity: esito.trattaLocaleCreata ? 'success' : 'warn',
          summary: 'Trasbordo totale inviato a RENTRI',
          detail: esito.trattaLocaleCreata
            ? "L'ente ha registrato il trasbordo totale."
            : "L'ente ha registrato il trasbordo, ma qui il nuovo trasportatore non è stato aggiunto al formulario: il formulario presso l'ente è corretto, la copia locale va completata.",
        })
        this.messageService.add({
          severity: 'info',
          summary: 'Firma del nuovo trasportatore',
          detail: esito.firma.avviso,
        })
        this.reload()
      },
      error: err => {
        this.trasbordoInCorso.set(false)
        const ripeti = (reinvioConfermato: ConfermaReinvio) =>
          this.inviaTrasbordoTotale(firId, { ...dati, reinvioConfermato })
        if (this.chiediConfermaReinvio(err, ripeti)) return
        if (this.codiceErrore(err) === 'TRASBORDO_TOTALE_ESITO_INCERTO') {
          // Esito ignoto: niente secondo invio a caldo. Si chiude il dialog e si ricarica; la verifica con
          // l'ente si chiede dal pulsante «Verifica con l'ente».
          this.trasbordoDialogVisible.set(false)
          this.messageService.add({
            severity: 'warn',
            summary: 'Esito del trasbordo da verificare',
            detail: this.extractError(err, "L'esito del trasbordo totale non è noto."),
            life: 12000,
          })
          this.reload()
          return
        }
        // Il messaggio resta nel dialog: i dati scritti non si perdono.
        this.trasbordoErrore.set(
          this.extractError(err, "Errore nell'invio del trasbordo totale a RENTRI")
        )
        this.reload()
      },
    })
  }

  /** Codice stabile dell'errore HTTP (es. `ANNOTAZIONE_ESITO_INCERTO`): il filtro globale lo espone in `error`. */
  private codiceErrore(err: unknown): string | undefined {
    return (err as { error?: { error?: string } })?.error?.error
  }

  /** Chiusa la domanda il focus finirebbe su `body`, fuori dal dialog modale ancora aperto. */
  private riportaFocusNelDialog(): void {
    // Dopo il giro corrente: la domanda si sta ancora chiudendo.
    setTimeout(() =>
      this.host.nativeElement
        .querySelector<HTMLElement>(
          '.p-dialog:not(.p-confirm-dialog) .p-dialog-content :is(textarea, input, [tabindex="0"])'
        )
        ?.focus()
    )
  }

  /** La domanda sul reinvio e' aperta sopra un dialog. */
  private readonly confermaReinvioAperta = signal(false)

  /**
   * Chiusura chiesta da un dialog (X o Esc). Il listener Esc del `p-dialog` non controlla lo zIndex: senza questo
   * filtro l'Esc dato alla domanda chiuderebbe anche il dialog sotto, perdendo i dati.
   */
  protected cambiaVisibilita(
    dialog: WritableSignal<boolean>,
    visibile: boolean,
    invioInCorso: boolean
  ): void {
    // A invio in corso nemmeno Esc: si riscriverebbe il dialog e la domanda rimanderebbe i dati vecchi.
    if (!this.confermaReinvioAperta() && !invioInCorso) dialog.set(visibile)
  }

  /**
   * Un invio precedente e' rimasto senza esito e l'ente non lo mostra: ripeterlo puo' registrarlo due volte, quindi
   * lo decide l'utente. `ripeti` rimanda la richiesta gia' catturata con la conferma ricevuta; senza il si' non parte
   * nulla e il dialog resta con i dati. Il 409 non cambia nulla sul server: nessuna ricarica.
   */
  private chiediConfermaReinvio(
    err: unknown,
    ripeti: (conferma: ConfermaReinvio) => void
  ): boolean {
    const conferma = (err as { error?: { details?: { conferma?: ConfermaReinvio } } })?.error
      ?.details?.conferma
    if (!conferma || !this.codiceErrore(err)?.endsWith('_REINVIO_DA_CONFERMARE')) return false
    this.confermaReinvioAperta.set(true)
    this.confirmationService.confirm({
      header: 'L’operazione può risultare due volte',
      // `p-confirmDialog` mette il messaggio in `innerHTML` e dentro c'e' testo scritto dall'utente (luogo,
      // ragione sociale): va letto com'e', non interpretato.
      message: this.extractError(err, 'Un invio precedente è rimasto senza esito.')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;'),
      icon: 'pi pi-exclamation-triangle',
      acceptLabel: 'Invia lo stesso',
      rejectLabel: 'Non inviare',
      defaultFocus: 'reject',
      accept: () => {
        this.confermaReinvioAperta.set(false)
        ripeti(conferma)
      },
      // Anche Esc e la X della domanda passano di qui.
      reject: () => {
        this.confermaReinvioAperta.set(false)
        this.riportaFocusNelDialog()
      },
    })
    return true
  }

  verificaTrasbordoTotale(fir: FIR): void {
    if (this.verificaTrasbordoInCorso()) return
    this.verificaTrasbordoInCorso.set(true)
    this.rentriFirLifecycleService.verificaTrasbordoTotale(fir.id).subscribe({
      next: esito => {
        this.verificaTrasbordoInCorso.set(false)
        const messaggi = {
          PRESENTE:
            esito.trattaLocaleCreata === false
              ? {
                  severity: 'warn',
                  detail:
                    "L'ente ha registrato il trasbordo totale, ma qui il nuovo trasportatore non è stato aggiunto al formulario: il formulario presso l'ente è corretto, la copia locale va completata.",
                }
              : {
                  severity: 'success',
                  detail:
                    "L'ente ha registrato il trasbordo totale: il nuovo trasportatore è stato aggiunto al formulario.",
                },
          ASSENTE: {
            severity: 'warn',
            detail:
              esito.richiedeConferma === false
                ? "L'ente ha rifiutato l’invio del trasbordo totale: puoi dichiararlo di nuovo."
                : "L'ente non mostra nessun trasbordo totale. Puoi dichiararlo di nuovo: se lo ripeti ti chiediamo conferma.",
          },
          ALTRO_TRASBORDO: {
            severity: 'warn',
            detail:
              "L'ente non mostra il trasbordo inviato dalla tua azienda. Controlla il formulario sul portale RENTRI prima di dichiararlo di nuovo: se lo ripeti ti chiediamo conferma.",
          },
          NIENTE_DA_VERIFICARE: {
            severity: 'info',
            detail: 'Non c’è nessun invio da verificare.',
          },
        } as const
        this.messageService.add({
          summary: 'Verifica con l’ente',
          ...messaggi[esito.esito],
        })
        this.reload()
      },
      error: err => {
        this.verificaTrasbordoInCorso.set(false)
        this.messageService.add({
          severity: 'warn',
          summary: 'Verifica con l’ente non conclusa',
          detail: this.extractError(err, 'Impossibile verificare il trasbordo totale con l’ente'),
          life: 10000,
        })
        this.reload()
      },
    })
  }

  firmaTrasbordoTotale(fir: FIR): void {
    this.firmaInCorso.set(true)
    this.rentriFirLifecycleService.firmaTrasbordoTotale(fir.id).subscribe({
      next: esito => {
        this.firmaInCorso.set(false)
        this.mostraEsitoFirma(esito)
        this.reload()
      },
      error: err => {
        this.firmaInCorso.set(false)
        this.messageService.add({
          severity: 'error',
          summary: 'Errore',
          detail: this.extractError(err, 'Impossibile firmare il trasbordo totale su RENTRI'),
        })
        this.reload()
      },
    })
  }

  // --- Nuovo destinatario (FIR in viaggio, P8) ---

  /** Il pulsante nasce SOLO da `/azioni` (`NuovoDestinatario`), per un FIR legato, un ruolo abilitato e senza una firma gia' in attesa. */
  canIndicareNuovoDestinatario(fir: FIR): boolean {
    return (
      !!fir.rentriNumeroFir &&
      this.canManageRENTRI() &&
      this.haOperazioneRentri('NuovoDestinatario') &&
      !this.sessioneFirma()
    )
  }

  /** La firma la propone l'ente per il CF dell'azienda (`/azioni`): chi puo' firmare lo decide lui, non la UI. */
  canFirmareDestinatarioSuccessivo(fir: FIR): boolean {
    return (
      !!fir.rentriNumeroFir &&
      this.canManageRENTRI() &&
      this.haOperazioneRentri('AcquisizioneFirmaDestinatarioSuccessivo') &&
      !this.sessioneFirma()
    )
  }

  /** Il destinatario in attesa di firma (l'ultimo non annullato), per il testo del banner. */
  protected destinatarioDaFirmare(): string {
    const d = [...this.destinatariSuccessivi()].reverse().find(x => !x.annullato)
    return d ? `«${d.denominazione}»` : ''
  }

  /** «Verifica con l'ente» c'e' finche' l'ultimo invio nostro e' senza esito, qualunque cosa proponga `/azioni`. */
  canVerificareNuovoDestinatario(fir: FIR): boolean {
    return (
      !!fir.rentriNumeroFir &&
      this.canManageRENTRI() &&
      this.invioSenzaEsito('NuovoDestinatario') !== null
    )
  }

  apriDialogNuovoDestinatario(_fir: FIR): void {
    this.ndDestinatarioId = null
    this.destinatarioErrore.set(null)
    this.destinatarioOpzioni.set([])
    this.destinatarioOpzioniTotale.set(0)
    this.destinatarioDialogVisible.set(true)
    // Il nuovo destinatario si sceglie dal registro dell'azienda (dati e indirizzo letti dal backend).
    this.registryService.getDestinatari(1, 100).subscribe({
      next: r => {
        this.destinatarioOpzioni.set(r.items)
        this.destinatarioOpzioniTotale.set(r.total ?? r.items.length)
      },
      error: () =>
        this.destinatarioErrore.set(
          "Impossibile caricare l'elenco dei destinatari dall'anagrafica: chiudi e riprova."
        ),
    })
  }

  nuovoDestinatarioValido(): boolean {
    return (
      !!this.ndDestinatarioId &&
      this.destinatarioOpzioni().some(d => d.id === this.ndDestinatarioId)
    )
  }

  confermaNuovoDestinatario(): void {
    const fir = this.fir()
    if (!fir || !this.nuovoDestinatarioValido() || this.destinatarioInCorso()) return
    this.inviaNuovoDestinatario(fir.id, { destinatarioId: this.ndDestinatarioId as string })
  }

  private inviaNuovoDestinatario(firId: string, dati: DatiNuovoDestinatario): void {
    if (this.destinatarioInCorso()) return
    this.destinatarioInCorso.set(true)
    this.destinatarioErrore.set(null)
    this.rentriFirLifecycleService.indicaNuovoDestinatario(firId, dati).subscribe({
      next: esito => {
        this.destinatarioInCorso.set(false)
        this.destinatarioDialogVisible.set(false)
        this.messageService.add({
          severity: esito.destinatarioLocaleCreato ? 'success' : 'warn',
          summary: 'Nuovo destinatario inviato a RENTRI',
          detail: esito.destinatarioLocaleCreato
            ? `L'ente ha registrato «${esito.destinatario.denominazione}»: ora vanno firmati i suoi dati.`
            : "L'ente ha registrato il nuovo destinatario, ma qui non è stato aggiunto al formulario: il formulario presso l'ente è corretto, la copia locale va completata.",
        })
        this.reload()
      },
      error: err => {
        this.destinatarioInCorso.set(false)
        const ripeti = (reinvioConfermato: ConfermaReinvio) =>
          this.inviaNuovoDestinatario(firId, { ...dati, reinvioConfermato })
        if (this.chiediConfermaReinvio(err, ripeti)) return
        if (this.codiceErrore(err) === 'NUOVO_DESTINATARIO_ESITO_INCERTO') {
          // Esito ignoto: niente secondo invio a caldo; la verifica con l'ente si chiede dal pulsante.
          this.destinatarioDialogVisible.set(false)
          this.messageService.add({
            severity: 'warn',
            summary: 'Esito del nuovo destinatario da verificare',
            detail: this.extractError(err, "L'esito del nuovo destinatario non è noto."),
            life: 12000,
          })
          this.reload()
          return
        }
        // Il messaggio resta nel dialog: la scelta fatta non si perde.
        this.destinatarioErrore.set(
          this.extractError(err, "Errore nell'invio del nuovo destinatario a RENTRI")
        )
        this.reload()
      },
    })
  }

  verificaNuovoDestinatario(fir: FIR): void {
    if (this.verificaDestinatarioInCorso()) return
    this.verificaDestinatarioInCorso.set(true)
    this.rentriFirLifecycleService.verificaNuovoDestinatario(fir.id).subscribe({
      next: esito => {
        this.verificaDestinatarioInCorso.set(false)
        const messaggi = {
          PRESENTE:
            esito.destinatarioLocaleCreato === false
              ? {
                  severity: 'warn',
                  detail:
                    "L'ente ha registrato il nuovo destinatario, ma qui non è stato aggiunto al formulario: il formulario presso l'ente è corretto, la copia locale va completata.",
                }
              : {
                  severity: 'success',
                  detail:
                    "L'ente ha registrato il nuovo destinatario: è stato aggiunto al formulario.",
                },
          ASSENTE: {
            severity: 'warn',
            detail:
              esito.richiedeConferma === false
                ? "L'ente ha rifiutato l’invio del nuovo destinatario: puoi indicarlo di nuovo."
                : "L'ente non mostra nessun nuovo destinatario. Puoi indicarlo di nuovo: se lo ripeti ti chiediamo conferma.",
          },
          ALTRO_DESTINATARIO: {
            severity: 'warn',
            detail:
              "L'ente non mostra il destinatario inviato dalla tua azienda. Controlla il formulario sul portale RENTRI prima di indicarlo di nuovo: se lo ripeti ti chiediamo conferma.",
          },
          NIENTE_DA_VERIFICARE: {
            severity: 'info',
            detail: 'Non c’è nessun invio da verificare.',
          },
        } as const
        this.messageService.add({ summary: 'Verifica con l’ente', ...messaggi[esito.esito] })
        this.reload()
      },
      error: err => {
        this.verificaDestinatarioInCorso.set(false)
        this.messageService.add({
          severity: 'warn',
          summary: 'Verifica con l’ente non conclusa',
          detail: this.extractError(err, 'Impossibile verificare il nuovo destinatario con l’ente'),
          life: 10000,
        })
        this.reload()
      },
    })
  }

  firmaNuovoDestinatario(fir: FIR): void {
    this.firmaInCorso.set(true)
    this.rentriFirLifecycleService.firmaNuovoDestinatario(fir.id).subscribe({
      next: esito => {
        this.firmaInCorso.set(false)
        this.mostraEsitoFirma(esito)
        this.reload()
      },
      error: err => {
        this.firmaInCorso.set(false)
        this.messageService.add({
          severity: 'error',
          summary: 'Errore',
          detail: this.extractError(err, 'Impossibile firmare il nuovo destinatario su RENTRI'),
        })
        this.reload()
      },
    })
  }

  // --- Trasbordo parziale (FIR in viaggio, P7) ---

  /** Il pulsante nasce SOLO da `/azioni` (`TrasbordoParziale`), per un FIR legato, un ruolo abilitato e senza una firma gia' in attesa. */
  canDichiararTrasbordoParziale(fir: FIR): boolean {
    return (
      !!fir.rentriNumeroFir &&
      this.canManageRENTRI() &&
      this.haOperazioneRentri('TrasbordoParziale') &&
      !this.sessioneFirma()
    )
  }

  /**
   * La firma e' del trasportatore che ha dichiarato il trasbordo (a differenza del trasbordo totale): il banner c'e'
   * solo se l'ente la propone E il trasbordo in attesa e' uno nostro (storico). Il backend ricontrolla che sia
   * davvero il nostro prima di chiedere la firma.
   */
  canFirmareTrasbordoParziale(fir: FIR): boolean {
    return (
      !!fir.rentriNumeroFir &&
      this.canManageRENTRI() &&
      this.haOperazioneRentri('AcquisizioneFirmaTrasbordoParziale') &&
      !this.sessioneFirma() &&
      this.trasbordoParzialeInSospeso() !== null
    )
  }

  /** «Riprova» sul figlio: con un ruolo abilitato e senza una firma gia' in attesa. */
  canRiprovareTrasbordoParziale(fir: FIR): boolean {
    return !!fir.rentriNumeroFir && this.canManageRENTRI() && !this.sessioneFirma()
  }

  /** L'ultimo trasbordo NOSTRO accettato e non ancora firmato (come il backend), dallo storico. */
  private trasbordoParzialeInSospeso(): EventoFirRentri | null {
    for (const e of this.eventi()) {
      if (e.operazione === 'AcquisizioneFirmaTrasbordoParziale' && e.esito === 'ACCETTATA')
        return null
      if (
        (e.operazione === 'Reset' || e.operazione === 'RollbackFirma') &&
        e.esito === 'ACCETTATA'
      ) {
        return null
      }
      if (e.operazione === 'TrasbordoParziale' && e.esito === 'ACCETTATA') return e
    }
    return null
  }

  /** Quantita' residua e causale del trasbordo in attesa di firma, dal payload dello storico. */
  protected trasbordoParzialeDichiarato(): string {
    const p = this.trasbordoParzialeInSospeso()?.payload as
      | { quantita_residua?: { valore?: unknown; unita_misura?: unknown }; causale?: unknown }
      | null
      | undefined
    const residua = p?.quantita_residua
    const parti: string[] = []
    if (typeof residua?.valore === 'number') {
      parti.push(
        `residuo sul formulario: ${residua.valore} ${String(residua.unita_misura ?? '')}`.trim()
      )
    }
    if (typeof p?.causale === 'string') parti.push(`causale «${p.causale}»`)
    return parti.length > 0 ? parti.join(', ') : 'dati nello storico'
  }

  /** Unita' del FIR d'origine: la quantita' trasbordata si indica nella stessa. */
  protected unitaFirCorrente(): string {
    return this.fir()?.rifiuto.unitaMisura ?? ''
  }

  /** Quanto resta sul FIR d'origine se si trasborda la quantita' indicata (dopo gli eventuali trasbordi gia' fatti). */
  protected quantitaResidua(): number | null {
    const fir = this.fir()
    if (!fir || this.tpQuantita === null) return null
    const gia = (this.legamiTrasbordo()?.figli ?? []).reduce((somma, f) => somma + f.quantita, 0)
    return Math.round((fir.rifiuto.quantita - gia - this.tpQuantita) * 100) / 100
  }

  apriDialogTrasbordoParziale(_fir: FIR): void {
    this.tpTrasportatoreId = null
    this.tpQuantita = null
    this.tpCausale = ''
    this.tpRinfusa = false
    this.tpColli = null
    this.tpNome = ''
    this.tpCognome = ''
    this.tpTargaAutomezzo = ''
    this.parzialeErrore.set(null)
    this.parzialeTrasportatori.set([])
    this.parzialeTrasportatoriTotale.set(0)
    this.parzialeDialogVisible.set(true)
    // Il trasportatore si sceglie dall'anagrafica dell'azienda (snapshot letto dal backend).
    this.registryService.getTrasportatori(1, 100).subscribe({
      next: r => {
        this.parzialeTrasportatori.set(r.items)
        this.parzialeTrasportatoriTotale.set(r.total ?? r.items.length)
      },
      error: () =>
        this.parzialeErrore.set(
          "Impossibile caricare l'elenco dei trasportatori dall'anagrafica: chiudi e riprova."
        ),
    })
  }

  /** Trasportatore, quantita' positiva che lascia qualcosa sull'origine (al massimo 2 decimali) e causale: il minimo che chiede il backend. */
  trasbordoParzialeValido(): boolean {
    const residuo = this.quantitaResidua()
    return (
      !!this.tpTrasportatoreId &&
      this.parzialeTrasportatori().some(t => t.id === this.tpTrasportatoreId) &&
      this.tpQuantita !== null &&
      this.tpQuantita > 0 &&
      Math.round(this.tpQuantita * 100) / 100 === this.tpQuantita &&
      residuo !== null &&
      residuo > 0 &&
      this.tpCausale.trim() !== ''
    )
  }

  confermaTrasbordoParziale(): void {
    const fir = this.fir()
    if (!fir || !this.trasbordoParzialeValido() || this.parzialeInCorso()) return
    this.inviaTrasbordoParziale(fir.id, {
      trasportatoreId: this.tpTrasportatoreId as string,
      quantitaTrasbordata: this.tpQuantita as number,
      causale: this.tpCausale.trim(),
      ...(this.tpRinfusa ? { rinfusa: true } : {}),
      ...(!this.tpRinfusa && this.tpColli ? { numeroColli: this.tpColli } : {}),
      ...(this.tpNome.trim() ? { conducenteNome: this.tpNome.trim() } : {}),
      ...(this.tpCognome.trim() ? { conducenteCognome: this.tpCognome.trim() } : {}),
      ...(this.tpTargaAutomezzo.trim()
        ? { targaAutomezzo: this.tpTargaAutomezzo.trim().toUpperCase() }
        : {}),
    })
  }

  private inviaTrasbordoParziale(firId: string, dati: DatiTrasbordoParziale): void {
    if (this.parzialeInCorso()) return
    this.parzialeInCorso.set(true)
    this.parzialeErrore.set(null)
    this.rentriFirLifecycleService.dichiaraTrasbordoParziale(firId, dati).subscribe({
      next: esito => {
        this.parzialeInCorso.set(false)
        this.parzialeDialogVisible.set(false)
        this.mostraEsitoTrasbordoParziale(esito.figlio.numeroFir, esito.firma)
        this.reload()
      },
      error: err => {
        this.parzialeInCorso.set(false)
        const ripeti = (reinvioConfermato: ConfermaReinvio) =>
          this.inviaTrasbordoParziale(firId, { ...dati, reinvioConfermato })
        if (this.chiediConfermaReinvio(err, ripeti)) return
        const codice = this.codiceErrore(err)
        // Il figlio e' nato (o l'esito e' ignoto): niente secondo invio a caldo, si chiude il dialog e si ricarica:
        // la sezione «Trasbordo parziale» mostra il figlio con «Riprova».
        if (
          codice === 'TRASBORDO_PARZIALE_ESITO_INCERTO' ||
          codice === 'TRASBORDO_PARZIALE_RENTRI_RIFIUTATO' ||
          codice === 'TRASBORDO_PARZIALE_FIGLIO_NON_EMESSO' ||
          codice === 'TRASBORDO_PARZIALE_FIGLIO_NON_TRASMESSO'
        ) {
          this.parzialeDialogVisible.set(false)
          this.messageService.add({
            severity: 'warn',
            summary: 'Trasbordo non dichiarato',
            detail: this.extractError(err, 'Il trasbordo parziale non è stato dichiarato.'),
            life: 14000,
          })
          this.reload()
          return
        }
        // Il messaggio resta nel dialog: i dati scritti non si perdono.
        this.parzialeErrore.set(this.extractError(err, 'Errore nel trasbordo parziale su RENTRI'))
        this.reload()
      },
    })
  }

  riprovaTrasbordoParziale(fir: FIR, figlioId: string, conferma?: ConfermaReinvio): void {
    if (this.parzialeInCorso()) return
    this.parzialeInCorso.set(true)
    const richiesta = conferma
      ? this.rentriFirLifecycleService.riprendiTrasbordoParziale(fir.id, figlioId, {
          reinvioConfermato: conferma,
        })
      : this.rentriFirLifecycleService.riprendiTrasbordoParziale(fir.id, figlioId)
    richiesta.subscribe({
      next: esito => {
        this.parzialeInCorso.set(false)
        this.mostraEsitoTrasbordoParziale(esito.figlio.numeroFir, esito.firma)
        this.reload()
      },
      error: err => {
        this.parzialeInCorso.set(false)
        const ripeti = (c: ConfermaReinvio) => this.riprovaTrasbordoParziale(fir, figlioId, c)
        if (this.chiediConfermaReinvio(err, ripeti)) return
        this.messageService.add({
          severity: 'warn',
          summary: 'Trasbordo ancora da completare',
          detail: this.extractError(err, 'Impossibile portare a termine il trasbordo parziale.'),
          life: 14000,
        })
        this.reload()
      },
    })
  }

  private mostraEsitoTrasbordoParziale(
    numeroFiglio: string,
    firma: EsitoFirmaRemota | { esito: 'DA_COMPLETARE'; avviso: string }
  ): void {
    this.messageService.add({
      severity: 'success',
      summary: 'Trasbordo parziale inviato a RENTRI',
      detail: `L'ente ha registrato il trasbordo: il nuovo formulario è ${numeroFiglio}.`,
    })
    if (firma.esito === 'DA_COMPLETARE') {
      this.messageService.add({
        severity: 'warn',
        summary: 'Firma RENTRI da completare',
        detail: (firma as { avviso: string }).avviso,
      })
    } else {
      this.mostraEsitoFirma(firma as EsitoFirmaRemota)
    }
  }

  firmaTrasbordoParziale(fir: FIR): void {
    this.firmaInCorso.set(true)
    this.rentriFirLifecycleService.firmaTrasbordoParziale(fir.id).subscribe({
      next: esito => {
        this.firmaInCorso.set(false)
        this.mostraEsitoFirma(esito)
        this.reload()
      },
      error: err => {
        this.firmaInCorso.set(false)
        this.messageService.add({
          severity: 'error',
          summary: 'Errore',
          detail: this.extractError(err, 'Impossibile firmare il trasbordo parziale su RENTRI'),
        })
        this.reload()
      },
    })
  }

  apriConsegna(): void {
    this.consegnaPeso = null
    this.consegnaDialogVisible = true
  }

  /** Conferma consegna (IN_TRANSITO → CONSEGNATO): firma del destinatario sul FIR. */
  confermaConsegna(): void {
    const fir = this.fir()
    if (!fir || !this.consegnaPeso || this.consegnaPeso <= 0) return
    this.consegnaInCorso.set(true)
    this.firService.confermaConsegna(fir.id, { pesoEffettivo: this.consegnaPeso }).subscribe({
      next: updated => {
        this.consegnaInCorso.set(false)
        this.consegnaDialogVisible = false
        this.fir.set(updated)
        this.messageService.add({
          severity: 'success',
          summary: 'Consegna confermata',
          detail: 'Il formulario è stato consegnato e firmato dal destinatario',
        })
      },
      error: err => {
        this.consegnaInCorso.set(false)
        this.messageService.add({
          severity: 'error',
          summary: 'Errore',
          detail: this.extractError(err, 'Errore nella conferma della consegna'),
        })
      },
    })
  }

  presaInCarico(fir: FIR): void {
    this.azioneInCorso.set(true)
    this.firService.presaInCarico(fir.id).subscribe({
      next: updated => {
        this.azioneInCorso.set(false)
        this.fir.set(updated)
        // FIR legato a RENTRI: la presa in carico e' la firma di partenza del trasportatore (`firmaRentri`).
        if (updated.firmaRentri) {
          this.mostraFirmaRentriDopoAzione(updated.firmaRentri)
          return
        }
        this.messageService.add({
          severity: 'success',
          summary: 'Presa in carico registrata',
          detail: 'Il formulario è ora in transito',
        })
      },
      error: err => {
        this.azioneInCorso.set(false)
        this.messageService.add({
          severity: 'error',
          summary: 'Errore',
          detail: this.extractError(err, 'Errore nella presa in carico'),
        })
      },
    })
  }

  /** Trasmette (o ritrasmette) il FIR a RENTRI: verbo del mestiere, non del protocollo. */
  trasmettiRENTRI(fir: FIR): void {
    this.rentriSyncService.syncFIR(fir.id).subscribe({
      next: () => {
        this.messageService.add({
          severity: 'success',
          summary: 'Trasmissione avviata',
          detail: 'Il FIR è stato messo in coda per la trasmissione a RENTRI',
        })
        this.reload()
      },
      error: err => {
        this.messageService.add({
          severity: 'error',
          summary: 'Errore',
          detail: this.extractError(err, 'Errore nella trasmissione a RENTRI'),
        })
      },
    })
  }

  /**
   * Ritrasmette il FIR dopo un esito incerto, ma solo dopo una conferma
   * esplicita: se il formulario esiste già su RENTRI, ritrasmettere crea un doppione.
   */
  ritrasmettiDopoVerifica(fir: FIR): void {
    this.confirmationService.confirm({
      header: 'Ritrasmetti a RENTRI',
      message:
        'Hai controllato sul portale RENTRI che il formulario non esiste? Se esiste, ritrasmettere crea un doppione.',
      icon: 'pi pi-exclamation-triangle',
      acceptLabel: 'Ritrasmetti',
      rejectLabel: 'Annulla',
      accept: () => {
        this.rentriSyncService.syncFIR(fir.id, { confermaNuovaTrasmissione: true }).subscribe({
          next: () => {
            this.messageService.add({
              severity: 'success',
              summary: 'Trasmissione avviata',
              detail: 'Il FIR è stato messo in coda per la trasmissione a RENTRI',
            })
            this.reload()
          },
          error: err => {
            this.messageService.add({
              severity: 'error',
              summary: 'Errore',
              detail: this.extractError(err, 'Errore nella trasmissione a RENTRI'),
            })
          },
        })
      },
    })
  }

  /** Riapre la trasmissione per rileggere l'esito della transazione già accettata da RENTRI. */
  rileggiEsito(fir: FIR): void {
    this.rentriSyncService.syncFIR(fir.id, { confermaNuovaTrasmissione: true }).subscribe({
      next: () => {
        this.messageService.add({
          severity: 'success',
          summary: 'Rilettura avviata',
          detail: "L'esito della trasmissione a RENTRI verrà riletto a breve",
        })
        this.reload()
      },
      error: err => {
        this.messageService.add({
          severity: 'error',
          summary: 'Errore',
          detail: this.extractError(err, "Errore nella rilettura dell'esito RENTRI"),
        })
      },
    })
  }

  /** Conferma il legame RENTRI proposto in modalità ibrida, promuovendolo a legame ufficiale. */
  confermaLegameRENTRI(fir: FIR): void {
    // La conferma e' legata a numero e versione visti: senza, nessuna chiamata.
    const visto = legameVistoDa(fir)
    if (!visto) return
    this.confirmationService.confirm({
      header: 'Conferma legame RENTRI',
      message: `Confermi il legame con il numero FIR RENTRI ${fir.rentriNumeroFirProposto}?`,
      icon: 'pi pi-check-circle',
      acceptLabel: 'Conferma',
      rejectLabel: 'Annulla',
      accept: () => {
        this.rentriSyncService.confermaLegame(fir.id, visto).subscribe({
          next: () => {
            this.messageService.add({
              severity: 'success',
              summary: 'Legame confermato',
              detail: 'Il numero FIR RENTRI è ora il legame ufficiale',
            })
            this.reload()
          },
          error: err => {
            if (eFirModificatoNelFrattempo(err)) {
              this.messageService.add({ ...AVVISO_FIR_CAMBIATO })
              this.reload()
              return
            }
            this.messageService.add({
              severity: 'error',
              summary: 'Errore',
              detail: this.extractError(err, 'Errore nella conferma del legame RENTRI'),
            })
          },
        })
      },
    })
  }

  /**
   * Rilascia il legame RENTRI di questo FIR: il formulario resta su RENTRI,
   * smette solo di essere collegato a questo FIR nel gestionale (R2 Task 8,
   * `RilasciaFormularioRENTRIUseCase`). Il FIR locale NON viene cancellato.
   */
  rilasciaLegameRENTRI(fir: FIR): void {
    this.confirmationService.confirm({
      key: 'rentri-rilascia-legame',
      header: 'Rilascia legame RENTRI',
      message:
        'Il formulario resterà su RENTRI, ma non sarà più collegato a questo FIR nel gestionale. ' +
        'Confermi il rilascio del legame con il numero FIR RENTRI ' +
        `${fir.rentriNumeroFir}?`,
      icon: 'pi pi-exclamation-triangle',
      acceptLabel: 'Rilascia',
      rejectLabel: 'Annulla',
      accept: () => {
        this.rentriFormulariService.rilasciaLegame(fir.id).subscribe({
          next: () => {
            this.messageService.add({
              severity: 'success',
              summary: 'Legame rilasciato',
              detail: 'Il legame RENTRI è stato rilasciato: il formulario resta su RENTRI',
            })
            this.reload()
          },
          error: err => {
            this.messageService.add({
              severity: 'error',
              summary: 'Errore',
              detail: this.extractError(err, 'Errore nel rilascio del legame RENTRI'),
            })
          },
        })
      },
    })
  }

  /** Vero se `operazione` compare nell'ultima risposta nota di `/azioni`.
   * Fail-closed: lista vuota (non ancora caricata, o l'ente l'ha rifiutata)
   * → nessuna operazione è "disponibile". */
  protected haOperazioneRentri(operazione: string): boolean {
    return this.azioniRentri().some(a => a.operazione === operazione)
  }

  /**
   * «Accetta il carico» compare solo per un FIR già legato a RENTRI (R3
   * Task 4) E quando l'ente dichiara `'Accettazione'` fra le azioni
   * disponibili ORA per il formulario (R3 Task 8, `/azioni`). Prima di
   * questo cambiamento il criterio era provvisorio (qualunque FIR legato,
   * lasciando al backend l'ultima parola): ora è la stessa `/azioni`
   * caricata in `loadFIR` a pilotare il pulsante. Se il caricamento in
   * background non è ancora arrivato (o è fallito), `azioniRentri` è vuota
   * e il pulsante resta temporaneamente assente — non è un bug, è la stessa
   * cautela fail-closed del resto del piano. Il backend resta comunque
   * l'autorità finale (`AccettaORespingiFIRUseCase` verifica di nuovo
   * `/azioni` prima di scrivere, lato server).
   */
  canAccettareCarico(fir: FIR): boolean {
    return (
      !!fir.rentriNumeroFir && this.canManageRENTRI() && this.haOperazioneRentri('Accettazione')
    )
  }

  // --- Quantita' e dati di trasporto (FIR in viaggio, P2) ---

  /** `DatiQuantita` (prima indicazione) o `DatiQuantitaUpdate` (correzione): lo dice l'ente da `/azioni`. */
  private operazioneQuantita(): 'DatiQuantita' | 'DatiQuantitaUpdate' | null {
    if (this.haOperazioneRentri('DatiQuantita')) return 'DatiQuantita'
    if (this.haOperazioneRentri('DatiQuantitaUpdate')) return 'DatiQuantitaUpdate'
    return null
  }

  private operazioneTrasporto(): 'Trasporto' | 'TrasportoUpdate' | null {
    if (this.haOperazioneRentri('Trasporto')) return 'Trasporto'
    if (this.haOperazioneRentri('TrasportoUpdate')) return 'TrasportoUpdate'
    return null
  }

  /** I pulsanti nascono SOLO dalle azioni dell'ente (`/azioni`), per un FIR legato e un ruolo abilitato. */
  canIndicareQuantita(fir: FIR): boolean {
    return !!fir.rentriNumeroFir && this.canManageRENTRI() && this.operazioneQuantita() !== null
  }

  canIndicareTrasporto(fir: FIR): boolean {
    return (
      !!fir.rentriNumeroFir &&
      this.canManageRENTRI() &&
      fir.tipoTrattaPrincipale === 'TERRESTRE' &&
      this.operazioneTrasporto() !== null
    )
  }

  etichettaQuantita(): string {
    return this.operazioneQuantita() === 'DatiQuantitaUpdate'
      ? 'Correggi la quantità'
      : 'Indica la quantità'
  }

  etichettaTrasporto(): string {
    return this.operazioneTrasporto() === 'TrasportoUpdate'
      ? 'Correggi i dati del trasporto'
      : 'Indica i dati del trasporto'
  }

  mostraStoricoViaggio(fir: FIR): boolean {
    return !!fir.rentriNumeroFir && this.ff.has('rentri') && this.canManageRENTRI()
  }

  etichettaEvento(operazione: string): string {
    switch (operazione) {
      case 'DatiQuantita':
        return 'Quantità indicata'
      case 'DatiQuantitaUpdate':
        return 'Quantità corretta'
      case 'Trasporto':
        return 'Dati di trasporto indicati'
      case 'TrasportoUpdate':
        return 'Dati di trasporto corretti'
      case 'Reset':
        return 'Richiesta annullata'
      case 'RollbackFirma':
        return 'Firma annullata'
      case 'Annotazione':
        return 'Annotazione aggiunta'
      case 'AcquisizioneFirmaAnnotazione':
        return 'Annotazione firmata'
      case 'TrasbordoParziale':
        return 'Trasbordo parziale dichiarato'
      case 'AcquisizioneFirmaTrasbordoParziale':
        return 'Trasbordo parziale firmato'
      case 'SostaTecnica':
        return 'Sosta tecnica dichiarata'
      case 'AcquisizioneFirmaSostaTecnica':
        return 'Sosta tecnica firmata'
      case 'TrasbordoTotale':
        return 'Trasbordo totale dichiarato'
      case 'AcquisizioneFirmaTrasbordoTotale':
        return 'Trasbordo totale firmato'
      case 'NuovoDestinatario':
        return 'Nuovo destinatario indicato'
      case 'AcquisizioneFirmaDestinatarioSuccessivo':
        return 'Nuovo destinatario firmato'
      default:
        return operazione
    }
  }

  etichettaEsitoEvento(esito: EventoFirRentri['esito']): string {
    switch (esito) {
      case 'ACCETTATA':
        return "Accettata dall'ente"
      case 'RIFIUTATA':
        return "Rifiutata dall'ente"
      case 'INCERTA':
        return 'Esito incerto: controlla lo stato'
      default:
        return 'Inviata'
    }
  }

  apriDialogQuantita(fir: FIR): void {
    // Se l'ente ha gia' una quantita' dichiarata si parte da quella; il firmato resta quello emesso.
    const dq = fir.datiViaggio?.dichiarato?.quantita
    this.qtaValore = dq?.valore ?? fir.rifiuto?.quantita ?? null
    this.qtaUnita = dq?.unitaMisura ?? fir.rifiuto?.unitaMisura ?? 'kg'
    this.qtaColli = dq ? dq.numeroColli : (fir.rifiuto?.numeroColli ?? null)
    this.qtaRinfusa = fir.datiViaggio?.rinfusa === true
    this.qtaVerificato = fir.datiViaggio?.verificatoInPartenza === true
    this.quantitaErrore.set(null)
    this.quantitaDialogVisible.set(true)
  }

  /** Quantita' maggiore di zero e, se non e' alla rinfusa, almeno un collo (il contratto vuole l'uno o l'altra). */
  quantitaValida(): boolean {
    if (this.qtaValore === null || this.qtaValore === undefined || this.qtaValore <= 0) return false
    return this.qtaRinfusa || (this.qtaColli !== null && this.qtaColli >= 1)
  }

  confermaQuantita(): void {
    const fir = this.fir()
    if (!fir || !this.quantitaValida()) return
    this.quantitaInCorso.set(true)
    this.quantitaErrore.set(null)
    this.rentriFirLifecycleService
      .inviaQuantita(fir.id, {
        quantita: this.qtaValore as number,
        unitaMisura: this.qtaUnita,
        numeroColli: this.qtaRinfusa ? undefined : (this.qtaColli ?? undefined),
        rinfusa: this.qtaRinfusa,
        verificatoInPartenza: this.qtaVerificato,
      })
      .subscribe({
        next: esito => {
          this.quantitaInCorso.set(false)
          this.quantitaDialogVisible.set(false)
          this.messageService.add({
            severity: esito?.copiaLocaleAggiornata === false ? 'warn' : 'success',
            summary: 'Quantità inviata a RENTRI',
            detail:
              esito?.copiaLocaleAggiornata === false
                ? "L'ente ha accettato, ma qui il dato dichiarato non è stato salvato: ripeti l'invio per vederlo nel dettaglio."
                : "L'ente ha accettato la quantità del formulario.",
          })
          this.reload()
        },
        error: err => {
          this.quantitaInCorso.set(false)
          // Il messaggio resta nel dialog: l'utente corregge senza perdere cio' che ha scritto.
          this.quantitaErrore.set(
            this.extractError(err, "Errore nell'invio della quantità a RENTRI")
          )
          this.reload()
        },
      })
  }

  apriDialogTrasporto(fir: FIR): void {
    const v = fir.datiViaggio
    this.trpNome = v?.conducenteNome ?? ''
    this.trpCognome = v?.conducenteCognome ?? ''
    this.trpTargaAutomezzo =
      fir.datiViaggio?.dichiarato?.trasporto?.targaAutomezzo ??
      fir.trasportatore?.targaVeicolo ??
      ''
    this.trpTargaRimorchio = v?.targaRimorchio ?? ''
    this.trpPercorso = v?.percorso ?? ''
    this.trpInizio = ''
    this.trasportoErrore.set(null)
    this.trasportoDialogVisible.set(true)
  }

  /** Conducente (nome e cognome) e almeno una targa: lo stesso che chiede l'ente, impossibile da aggirare dal pulsante. */
  trasportoValido(): boolean {
    return (
      this.trpNome.trim() !== '' &&
      this.trpCognome.trim() !== '' &&
      (this.trpTargaAutomezzo.trim() !== '' || this.trpTargaRimorchio.trim() !== '')
    )
  }

  /** Precompila conducente e rimorchio dall'ultimo trasporto con quella targa, solo a campi vuoti (D3). */
  precompilaTrasportoDaTarga(): void {
    const targa = this.trpTargaAutomezzo.trim()
    if (!targa || this.trpNome.trim() || this.trpCognome.trim()) return
    this.rentriFirLifecycleService.ultimoTrasporto(targa).subscribe({
      next: r => {
        const u = r.trasporto
        if (!u || this.trpNome.trim() || this.trpCognome.trim()) return
        this.trpNome = u.conducenteNome
        this.trpCognome = u.conducenteCognome
        if (!this.trpTargaRimorchio.trim() && u.targaRimorchio) {
          this.trpTargaRimorchio = u.targaRimorchio
        }
      },
      error: () => undefined,
    })
  }

  confermaTrasporto(): void {
    const fir = this.fir()
    if (!fir || !this.trasportoValido()) return
    this.trasportoInCorso.set(true)
    this.trasportoErrore.set(null)
    this.rentriFirLifecycleService
      .inviaTrasporto(fir.id, {
        conducenteNome: this.trpNome.trim(),
        conducenteCognome: this.trpCognome.trim(),
        targaAutomezzo: this.trpTargaAutomezzo.trim() || undefined,
        targaRimorchio: this.trpTargaRimorchio.trim() || undefined,
        percorso: this.trpPercorso.trim() || undefined,
        dataOraInizioTrasporto: this.trpInizio ? new Date(this.trpInizio).toISOString() : undefined,
      })
      .subscribe({
        next: esito => {
          this.trasportoInCorso.set(false)
          this.trasportoDialogVisible.set(false)
          this.messageService.add({
            severity: esito?.copiaLocaleAggiornata === false ? 'warn' : 'success',
            summary: 'Dati di trasporto inviati a RENTRI',
            detail:
              esito?.copiaLocaleAggiornata === false
                ? "L'ente ha accettato, ma qui il dato dichiarato non è stato salvato: ripeti l'invio per vederlo nel dettaglio."
                : "L'ente ha accettato i dati del trasporto.",
          })
          this.reload()
        },
        error: err => {
          this.trasportoInCorso.set(false)
          this.trasportoErrore.set(
            this.extractError(err, "Errore nell'invio dei dati di trasporto a RENTRI")
          )
          this.reload()
        },
      })
  }

  apriDialogAccettazione(fir: FIR): void {
    this.accettazioneOpzione.set('A')
    this.accettazioneQuantitaKg = fir.rifiuto?.quantita ?? null
    this.accettazioneCausale = null
    this.accettazioneMotivo = ''
    this.accettazioneDialogVisible.set(true)
  }

  chiudiDialogAccettazione(): void {
    this.accettazioneDialogVisible.set(false)
  }

  /**
   * Validazione lato UI, indipendente da quella del backend (che resta
   * comunque l'autorità fail-closed): niente invio con motivazione vuota per
   * un respingimento/parziale, niente invio senza quantità per
   * intero/parziale — DEVE essere impossibile, non solo scoraggiato.
   */
  accettazioneValida(): boolean {
    const opzione = this.accettazioneOpzione()
    if (
      (opzione === 'A' || opzione === 'P') &&
      (this.accettazioneQuantitaKg === null || this.accettazioneQuantitaKg === undefined)
    ) {
      return false
    }
    if (
      (opzione === 'P' || opzione === 'R') &&
      (!this.accettazioneCausale || this.accettazioneMotivo.trim() === '')
    ) {
      return false
    }
    return true
  }

  /** Accetta o respinge (anche parzialmente) il carico: verbo del mestiere, mai gergo del protocollo RENTRI. */
  confermaAccettazione(): void {
    const fir = this.fir()
    if (!fir || !this.accettazioneValida()) {
      return
    }

    const opzione = this.accettazioneOpzione()
    this.accettazioneInCorso.set(true)

    this.rentriFirLifecycleService
      .accettaORespingi(fir.id, {
        tipoAccettazione: opzione,
        quantitaAccettataKg:
          opzione === 'A' || opzione === 'P'
            ? (this.accettazioneQuantitaKg ?? undefined)
            : undefined,
        causaleRespingimento:
          opzione === 'P' || opzione === 'R' ? (this.accettazioneCausale ?? undefined) : undefined,
        motivoRespingimento:
          opzione === 'P' || opzione === 'R' ? this.accettazioneMotivo : undefined,
      })
      .subscribe({
        next: risultato => {
          this.accettazioneInCorso.set(false)
          this.accettazioneDialogVisible.set(false)
          this.messaggioDopoInvio(
            opzione === 'R' ? 'Carico respinto' : 'Carico accettato',
            risultato?.esitoFirma
          )
          this.reload()
        },
        error: err => {
          this.accettazioneInCorso.set(false)
          this.messageService.add({
            severity: 'error',
            summary: 'Errore',
            detail: this.extractError(err, "Errore nell'invio dell'accettazione a RENTRI"),
          })
        },
      })
  }

  /**
   * Stesso criterio di `canAccettareCarico`, ora pilotato da `/azioni` (R3
   * Task 8): un FIR legato a RENTRI mostra «Annulla il formulario» solo
   * quando l'ente dichiara `'Annulla'` fra le azioni disponibili ORA. Lista
   * `azioniRentri` vuota (caricamento in background non ancora arrivato, o
   * fallito) → pulsante temporaneamente assente, fail-closed, non un bug. Il
   * backend resta comunque l'autorità fail-closed (`AnnullaFIRRentriUseCase`
   * verifica `/azioni` prima di scrivere, due volte).
   */
  canAnnullareRentri(fir: FIR): boolean {
    return !!fir.rentriNumeroFir && this.canManageRENTRI() && this.haOperazioneRentri('Annulla')
  }

  /**
   * Nessun parametro di proposito: `confermaAnnullamento()` risolve il
   * formulario da `this.fir()`, non da un argomento. Accettarne uno qui e poi
   * ignorarlo suggerirebbe che il dialog sia legato a QUEL FIR mentre l'azione
   * ne usa un'altra fonte — un'incoerenza che prima o poi qualcuno segue.
   */
  apriDialogAnnullamento(): void {
    this.annullamentoMotivo = ''
    this.annullamentoDialogVisible.set(true)
  }

  chiudiDialogAnnullamento(): void {
    this.annullamentoDialogVisible.set(false)
  }

  annullamentoValido(): boolean {
    return this.annullamentoMotivo.trim() !== '' && this.annullamentoMotivo.length <= 1024
  }

  /** Annulla il formulario: verbo del mestiere, mai gergo del protocollo RENTRI. */
  confermaAnnullamento(): void {
    const fir = this.fir()
    if (!fir || !this.annullamentoValido()) {
      return
    }

    this.annullamentoInCorso.set(true)

    this.rentriFirLifecycleService
      .annullaFIR(fir.id, { motivo: this.annullamentoMotivo })
      .subscribe({
        next: risultato => {
          this.annullamentoInCorso.set(false)
          this.annullamentoDialogVisible.set(false)
          this.messaggioDopoInvio('Formulario annullato', risultato?.esitoFirma)
          this.reload()
        },
        error: err => {
          this.annullamentoInCorso.set(false)
          this.messageService.add({
            severity: 'error',
            summary: 'Errore',
            detail: this.extractError(err, "Errore nell'annullamento del formulario su RENTRI"),
          })
        },
      })
  }

  // --- Allegati del formulario (R3 Task 6) ---

  /**
   * A differenza di `canAccettareCarico`/`canAnnullareRentri`, QUESTO metodo
   * NON è stato convertito a `/azioni` dal Task 8 — resta debito NON chiuso.
   * Esiste una `Operazione: 'Allegato'` nel catalogo RENTRI, quindi in
   * teoria si potrebbe gatare anche questa sezione, ma la sezione mostra
   * insieme l'upload di un NUOVO allegato e l'elenco/eliminazione di quelli
   * GIÀ caricati: se si gatasse l'intera sezione su
   * `haOperazioneRentri('Allegato')`, un utente perderebbe la visibilità/
   * possibilità di eliminare allegati già presenti in uno stato in cui
   * l'ente non accetta più NUOVI allegati (probabilmente l'ente separa le
   * due permission, il piano non lo chiarisce). Convertirlo richiederebbe
   * una decisione di design (separare "posso aggiungere" da "posso vedere/
   * eliminare") che il piano non specifica — non la si inventa qui. Resta
   * quindi governato dal solo legame RENTRI + ruolo, come prima del Task 8.
   */
  canGestireAllegati(fir: FIR): boolean {
    return !!fir.rentriNumeroFir && this.canManageRENTRI()
  }

  private caricaElencoAllegati(firId: string): void {
    this.allegatiCaricamentoInCorso.set(true)
    this.rentriFirLifecycleService.elencaAllegati(firId).subscribe({
      next: allegati => {
        this.allegati.set(allegati)
        this.allegatiCaricamentoInCorso.set(false)
      },
      error: err => {
        this.allegatiCaricamentoInCorso.set(false)
        this.messageService.add({
          severity: 'error',
          summary: 'Errore',
          detail: this.extractError(err, 'Impossibile caricare gli allegati'),
        })
      },
    })
  }

  /**
   * Legge il file scelto dall'utente e lo invia a RENTRI. Formato e
   * dimensione sono verificati QUI, lato UI, PRIMA di leggere il file — pura
   * difesa in profondità: l'autorità resta il backend
   * (`GestisciAllegatiFIRUseCase`), che rifiuterebbe comunque un file non
   * ammesso senza mai chiamare l'ente.
   */
  onFileSelezionatoAllegato(event: Event, fir: FIR): void {
    const input = event.target as HTMLInputElement
    const file = input.files?.[0]
    if (!file) return

    if (file.type !== 'application/pdf') {
      this.messageService.add({
        severity: 'error',
        summary: 'Formato non ammesso',
        detail: "Solo file PDF sono ammessi come allegato ('application/pdf').",
      })
      input.value = ''
      return
    }
    if (file.size > LIMITE_ALLEGATO_BYTES) {
      this.messageService.add({
        severity: 'error',
        summary: 'File troppo grande',
        detail: 'Il file supera 1 MB: non verrà inviato a RENTRI.',
      })
      input.value = ''
      return
    }

    const reader = new FileReader()
    reader.onload = () => {
      // result è "data:...;base64,XXXX": teniamo solo la parte base64.
      const result = reader.result as string
      const contenutoBase64 = result.includes(',') ? result.split(',')[1] : result
      this.caricaAllegato(fir, file.name, file.type, contenutoBase64)
      input.value = ''
    }
    reader.readAsDataURL(file)
  }

  private caricaAllegato(
    fir: FIR,
    nomeFile: string,
    contentType: string,
    contenutoBase64: string
  ): void {
    this.allegatiCaricamentoInCorso.set(true)
    this.rentriFirLifecycleService
      .caricaAllegato(fir.id, { nomeFile, contentType, contenutoBase64 })
      .subscribe({
        next: allegato => {
          this.allegati.update(elenco => [allegato, ...elenco])
          this.allegatiCaricamentoInCorso.set(false)
          this.messageService.add({
            severity: 'success',
            summary: 'Allegato caricato',
            detail: `'${nomeFile}' è stato aggiunto al formulario RENTRI.`,
          })
        },
        error: err => {
          this.allegatiCaricamentoInCorso.set(false)
          this.messageService.add({
            severity: 'error',
            summary: 'Errore',
            detail: this.extractError(err, "Errore nel caricamento dell'allegato su RENTRI"),
          })
        },
      })
  }

  /** Elimina un allegato: verbo del mestiere, con conferma (azione distruttiva su RENTRI). */
  eliminaAllegatoFir(fir: FIR, allegato: AllegatoFirRentri): void {
    this.confirmationService.confirm({
      header: 'Elimina allegato',
      message: `Eliminare l'allegato '${allegato.filename}' dal formulario RENTRI?`,
      icon: 'pi pi-trash',
      acceptLabel: 'Elimina',
      rejectLabel: 'Annulla',
      accept: () => {
        this.allegatoEliminazioneInCorso.set(allegato.id)
        this.rentriFirLifecycleService.eliminaAllegato(fir.id, allegato.id).subscribe({
          next: () => {
            this.allegati.update(elenco => elenco.filter(a => a.id !== allegato.id))
            this.allegatoEliminazioneInCorso.set(null)
            this.messageService.add({
              severity: 'success',
              summary: 'Allegato eliminato',
              detail: `'${allegato.filename}' è stato rimosso dal formulario RENTRI.`,
            })
          },
          error: err => {
            this.allegatoEliminazioneInCorso.set(null)
            this.messageService.add({
              severity: 'error',
              summary: 'Errore',
              detail: this.extractError(err, "Errore nell'eliminazione dell'allegato su RENTRI"),
            })
          },
        })
      },
    })
  }

  // --- Stampa PDF e aggiornamento dello stato (R3 Task 7) ---

  /**
   * NON convertito a `/azioni` dal Task 8, e non per debito ma per
   * costruzione: governa "Scarica il PDF" e "Aggiorna lo stato", nessuna
   * delle due un'operazione di SCRITTURA del ciclo di vita del formulario.
   * Non esiste una `Operazione` nel catalogo RENTRI (`Trasporto`,
   * `Accettazione`, `Annulla`, `Allegato`, ecc. — v.
   * `apps/backend/src/infrastructure/rentri/rentri-api.client.ts`, tipo
   * `Operazione`) che corrisponda a "stampa" o "consultazione stato": sono
   * azioni di LETTURA sempre disponibili per un FIR legato, non governate
   * dalla macchina a stati che `/azioni` descrive. Restano quindi locali per
   * costruzione, non per debito residuo come `canGestireAllegati`.
   */
  canScaricarePdfRentri(fir: FIR): boolean {
    return !!fir.rentriNumeroFir && this.canManageRENTRI()
  }

  /**
   * Scarica il PDF del formulario: il backend fa da TRAMITE (proxy dello
   * stream, mai un redirect al portale RENTRI — v. `RentriFirLifecycleService.scaricaPdf`
   * e il backend `RentriFirLifecycleController.scaricaPdf`). Il file arriva
   * come `Blob` e viene aperto/scaricato interamente dentro WasteFlow:
   * l'utente non lascia mai la pagina.
   */
  scaricaPdfRentri(fir: FIR): void {
    this.pdfScaricamentoInCorso.set(true)
    this.rentriFirLifecycleService.scaricaPdf(fir.id).subscribe({
      next: risposta => {
        this.pdfScaricamentoInCorso.set(false)

        if (risposta.status === 204 || !risposta.body) {
          this.messageService.add({
            severity: 'info',
            summary: 'PDF non ancora disponibile',
            detail:
              "L'ente non ha ancora restituito un PDF per questo formulario. Riprova più tardi.",
          })
          return
        }

        const nomeFile = this.estraiNomeFileDaContentDisposition(
          risposta.headers.get('content-disposition')
        )
        this.avviaDownloadBlob(
          risposta.body,
          nomeFile ?? `FIR-${fir.numeroProgressivo || fir.id}.pdf`
        )
      },
      error: err => {
        this.pdfScaricamentoInCorso.set(false)
        this.mostraErroreBlob(err, 'Errore nello scaricamento del PDF da RENTRI')
      },
    })
  }

  /**
   * Scarica l'xFIR: il backend lo prende dall'ente, ne archivia la versione e fa da TRAMITE (mai un redirect al
   * portale RENTRI). Il file arriva come `Blob` e si scarica dentro WasteFlow.
   */
  scaricaXfirRentri(fir: FIR): void {
    this.xfirScaricamentoInCorso.set(true)
    this.rentriFirLifecycleService.scaricaXfir(fir.id).subscribe({
      next: risposta => {
        this.xfirScaricamentoInCorso.set(false)
        if (!risposta.body) {
          this.messageService.add({
            severity: 'info',
            summary: 'xFIR non disponibile',
            detail: "L'ente non ha ancora restituito un xFIR per questo formulario.",
          })
          return
        }
        const nomeFile = this.estraiNomeFileDaContentDisposition(
          risposta.headers.get('content-disposition')
        )
        this.avviaDownloadBlob(
          risposta.body,
          nomeFile ?? `xFIR-${fir.numeroProgressivo || fir.id}.zip`
        )
        this.caricaXfirVersioni(fir.id)
      },
      error: err => {
        this.xfirScaricamentoInCorso.set(false)
        this.mostraErroreBlob(err, "Errore nello scaricamento dell'xFIR da RENTRI")
      },
    })
  }

  /** Riscarica dall'archivio locale una versione gia' salvata: nessuna chiamata all'ente. */
  scaricaXfirArchiviato(fir: FIR, versione: XfirVersione): void {
    this.rentriFirLifecycleService.scaricaXfirArchiviato(fir.id, versione.id).subscribe({
      next: risposta => {
        if (!risposta.body) return
        const nomeFile = this.estraiNomeFileDaContentDisposition(
          risposta.headers.get('content-disposition')
        )
        this.avviaDownloadBlob(
          risposta.body,
          nomeFile ?? versione.nomeFile ?? `xFIR-${fir.numeroProgressivo || fir.id}.zip`
        )
      },
      error: err => {
        this.mostraErroreBlob(err, "Errore nello scaricamento dell'xFIR archiviato")
      },
    })
  }

  /** Fa validare all'ente l'ultimo xFIR archiviato e mostra l'esito (e i messaggi dell'ente se lo rifiuta). */
  validaXfirRentri(fir: FIR): void {
    this.xfirValidazioneInCorso.set(true)
    this.rentriFirLifecycleService.validaXfir(fir.id).subscribe({
      next: esito => {
        this.xfirValidazioneInCorso.set(false)
        this.caricaXfirVersioni(fir.id)
        if (esito.valido) {
          this.messageService.add({
            severity: 'success',
            summary: 'xFIR valido',
            detail: "L'ente ha validato l'xFIR del formulario.",
          })
        } else {
          const motivi = esito.messaggi
            .map(m => m.codice_messaggio || m.campo)
            .filter((m): m is string => !!m)
            .join('; ')
          this.messageService.add({
            severity: 'warn',
            summary: 'xFIR non valido',
            detail: `L'ente ha rifiutato l'xFIR in validazione${motivi ? `: ${motivi}` : '.'}`,
          })
        }
      },
      error: err => {
        this.xfirValidazioneInCorso.set(false)
        this.messageService.add({
          severity: 'error',
          summary: 'Errore',
          detail: this.extractError(err, "Errore nella validazione dell'xFIR"),
        })
      },
    })
  }

  /** Copie digitali del FIR (P10): lettura locale, silenziosa se fallisce (i pulsanti semplicemente non compaiono). */
  private caricaCopie(firId: string): void {
    this.rentriFirLifecycleService.copieFir(firId).subscribe({
      next: c => this.copieFir.set(c),
      error: () => this.copieFir.set(null),
    })
  }

  protected nomeRuoloCopia(ruolo: RuoloCopiaFir): string {
    switch (ruolo) {
      case 'DESTINATARIO':
        return 'Destinatario'
      case 'PRODUTTORE':
        return 'Produttore'
      case 'TRASPORTATORE':
        return 'Trasportatore'
      default:
        return 'Intermediario'
    }
  }

  /** «Conferma la copia ricevuta»; con piu' ruoli da confermare si indica quale. */
  protected etichettaConfermaCopia(ruolo: RuoloCopiaFir): string {
    return (this.copieFir()?.ruoliDaConfermare.length ?? 0) > 1
      ? `Conferma la copia ricevuta (${this.nomeRuoloCopia(ruolo).toLowerCase()})`
      : 'Conferma la copia ricevuta'
  }

  /** «Restituisci la copia»: il backend carica l'ultimo xFIR presso l'ente e registra la copia. */
  restituisciCopiaRentri(fir: FIR, conferme?: ConfermeCopia): void {
    this.copiaInCorso.set('restituisci')
    const richiesta = conferme
      ? this.rentriFirLifecycleService.restituisciCopia(fir.id, undefined, conferme)
      : this.rentriFirLifecycleService.restituisciCopia(fir.id)
    richiesta.subscribe({
      next: esito => {
        this.copiaInCorso.set(null)
        this.messageService.add({
          severity: 'success',
          summary: esito.giaPresente ? 'Copia già restituita' : 'Copia restituita',
          detail: esito.giaPresente
            ? "L'ente ha già la copia di questo formulario: l'abbiamo registrata."
            : "La copia digitale del formulario è stata restituita all'ente.",
        })
        this.caricaCopie(fir.id)
      },
      error: err => {
        this.copiaInCorso.set(null)
        const messaggio = this.extractError(err, 'Impossibile restituire la copia del formulario')
        // La copia puo' risultare doppia: se inviare lo decide l'utente, anche di nuovo se lo stato cambia.
        const conferma = err?.error?.details?.conferma
        const risposta: ConfermeCopia | null =
          err?.error?.error === 'COPIA_SEDE_DA_CONFERMARE'
            ? { sedeConfermata: conferma }
            : err?.error?.error === 'COPIA_INVIO_PRECEDENTE_DA_CONFERMARE'
              ? { tentativoConfermato: conferma?.tentativo }
              : null
        if (risposta) {
          this.confirmationService.confirm({
            header: 'La copia può risultare doppia',
            message: messaggio,
            icon: 'pi pi-exclamation-triangle',
            acceptLabel: 'Restituisci lo stesso',
            rejectLabel: 'Non restituire',
            accept: () => this.restituisciCopiaRentri(fir, { ...conferme, ...risposta }),
          })
          return
        }
        this.messageService.add({ severity: 'error', summary: 'Errore', detail: messaggio })
      },
    })
  }

  /** «Conferma la copia ricevuta» per UN ruolo: la presa visione e' sempre un gesto dell'utente. */
  confermaCopiaRentri(fir: FIR, ruolo: RuoloCopiaFir): void {
    if (ruolo === 'DESTINATARIO') return
    this.copiaInCorso.set(ruolo)
    this.rentriFirLifecycleService.confermaCopia(fir.id, ruolo).subscribe({
      next: () => {
        this.copiaInCorso.set(null)
        this.messageService.add({
          severity: 'success',
          summary: 'Copia confermata',
          detail: `Hai confermato la presa visione della copia come ${this.nomeRuoloCopia(ruolo).toLowerCase()}.`,
        })
        this.caricaCopie(fir.id)
      },
      error: err => {
        this.copiaInCorso.set(null)
        this.messageService.add({
          severity: 'error',
          summary: 'Errore',
          detail: this.extractError(err, 'Impossibile confermare la copia ricevuta'),
        })
      },
    })
  }

  /** Rilegge dall'ente le copie rese disponibili all'azienda per questo FIR. */
  aggiornaCopieRentri(fir: FIR): void {
    this.copiaInCorso.set('aggiorna')
    this.rentriFirLifecycleService.aggiornaCopie(fir.id).subscribe({
      next: c => {
        this.copiaInCorso.set(null)
        this.copieFir.set(c)
        this.messageService.add({
          severity: 'info',
          summary: 'Copie controllate',
          detail:
            c.ruoliDaConfermare.length > 0
              ? 'C’è una copia da confermare.'
              : 'Nessuna copia da confermare in questo momento.',
        })
      },
      error: err => {
        this.copiaInCorso.set(null)
        this.messageService.add({
          severity: 'error',
          summary: 'Errore',
          detail: this.extractError(err, 'Impossibile controllare le copie presso l’ente'),
        })
      },
    })
  }

  private caricaXfirVersioni(firId: string): void {
    this.rentriFirLifecycleService.xfirVersioni(firId).subscribe({
      next: v => this.xfirVersioni.set(v),
      error: () => this.xfirVersioni.set([]),
    })
  }

  protected formattaDimensioneXfir(byte: number): string {
    return byte < 1024 ? `${byte} byte` : `${(byte / 1024).toFixed(1).replace('.', ',')} KB`
  }

  private estraiNomeFileDaContentDisposition(header: string | null): string | null {
    if (!header) return null
    const match = /filename="?([^";]+)"?/i.exec(header)
    return match ? match[1] : null
  }

  private avviaDownloadBlob(blob: Blob, nomeFile: string): void {
    const url = window.URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = nomeFile
    link.click()
    window.URL.revokeObjectURL(url)
  }

  /**
   * «Aggiorna lo stato»: azione ESPLICITA dell'utente, mai un timer/polling
   * automatico — per lo stesso motivo per cui la diagnostica RENTRI (R5) non
   * interroga l'ente a ogni caricamento di pagina: saremmo noi la causa del
   * "ban" (423) che vogliamo evitare. Richiama `/azioni` (Task 2), che
   * riconcilia `rentriStatoFormulario` lato backend, poi ricarica il FIR per
   * riflettere l'eventuale cambiamento.
   *
   * DEBITO NOTO (R3 Task 8, revisione): questo metodo chiama `azioniDisponibili`
   * e scarta il risultato, poi `this.reload()` → `loadFIR()` richiama la
   * STESSA `azioniDisponibili` una seconda volta — due chiamate all'ente per
   * un solo click utente. Un fix "banale" (usare qui il risultato della prima
   * chiamata per impostare `azioniRentri` prima di ricaricare) richiederebbe
   * di rendere `loadFIR`/`reload()` — condivisi da altri percorsi (apertura
   * pagina, altre azioni del ciclo di vita) — capaci di accettare un
   * risultato `/azioni` già disponibile, per evitare la ri-chiamata interna.
   * Non banale da fare in sicurezza in questo giro; non risolto per non
   * rischiare di rompere `loadFIR`/`reload()` o il test che verifica che
   * questo metodo chiami `/azioni` esplicitamente. Da riprendere se il doppio
   * giro di rete diventa un problema reale (rate limiting RENTRI).
   */
  aggiornaStatoRentri(fir: FIR): void {
    this.aggiornamentoStatoInCorso.set(true)
    this.rentriFirLifecycleService.azioniDisponibili(fir.id).subscribe({
      next: () => {
        this.aggiornamentoStatoInCorso.set(false)
        this.messageService.add({
          severity: 'success',
          summary: 'Stato aggiornato',
          detail: 'Lo stato del formulario è stato verificato presso RENTRI.',
        })
        this.reload()
      },
      error: err => {
        this.aggiornamentoStatoInCorso.set(false)
        this.messageService.add({
          severity: 'error',
          summary: 'Errore',
          detail: this.extractError(err, "Errore nell'aggiornamento dello stato da RENTRI"),
        })
      },
    })
  }
}
