import { Component, Injector, OnInit, computed, inject, signal } from '@angular/core'
import { CommonModule } from '@angular/common'
import { ActivatedRoute, RouterLink } from '@angular/router'
import { FormArray, FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms'
import { ButtonModule } from 'primeng/button'
import { TagModule } from 'primeng/tag'
import { DialogModule } from 'primeng/dialog'
import { TableModule } from 'primeng/table'
import { quandoConsentito } from '../../core/quando-consentito'
import { AuthService } from '../../core/services/auth.service'
import { ToastService } from '../../core/services/toast.service'
import {
  CaricamentoDaConfermare,
  ConfermaCopiaCartaceaComponent,
  MOTIVO_CARICAMENTO_IN_CORSO,
  MESSAGGIO_SCANSIONE_RICONOSCIUTA,
  RichiestaConferma,
  richiestaConfermaDa,
} from './conferma-copia-cartacea.component'
import { RentriCopieDaGestireComponent } from './rentri-copie-da-gestire.component'
import {
  ContinuitaService,
  ScansioneDifferita,
  inContinuita,
  messaggioErroreContinuita,
  scansioneInAttesa,
  motivoErroreScansione,
  testoAvvisoScansione,
} from './continuita/continuita.service'
import {
  ConfermaCaricamento,
  CopiaCartacea,
  DatiCopiaCartacea,
  RentriCopieCartaceeService,
  controllaFileCopiaCartacea,
  giornoLocale,
} from './rentri-copie-cartacee.service'

/** Ruoli con visibilità sulla pagina (stessi di blocchi, formulari e diagnostica RENTRI). */
const RENTRI_ROLES = ['SUPER_ADMIN', 'ADMIN', 'OPERATOR']

const NOMI_RUOLO: Record<CopiaCartacea['ruolo'], string> = {
  PRODUTTORE: 'Produttore',
  TRASPORTATORE: 'Trasportatore',
  INTERMEDIARIO: 'Intermediario',
}

const NOMI_STATO: Record<CopiaCartacea['stato'], string> = {
  CARICATA: 'Caricata',
  DA_CONFERMARE: 'Da confermare',
  CONFERMATA: 'Confermata',
  RESPINTA: 'Conferma annullata',
}

/**
 * Pagina «Copie cartacee dei FIR» (FIR in viaggio, P11). Sta nell'area RENTRI e non nel dettaglio FIR: una copia
 * cartacea può riguardare un formulario che in WasteFlow non c'è.
 *
 * Il trasportatore carica la scansione del formulario cartaceo; gli altri soggetti vedono l'elenco, confermano o
 * respingono e scaricano il documento. L'elenco è locale: l'ente si interroga solo con «Controlla le copie», mai
 * all'apertura della pagina, e confermare o respingere è sempre un gesto dell'utente.
 */
@Component({
  selector: 'app-rentri-copie-cartacee',
  standalone: true,
  imports: [
    CommonModule,
    RouterLink,
    ReactiveFormsModule,
    ButtonModule,
    TagModule,
    DialogModule,
    TableModule,
    ConfermaCopiaCartaceaComponent,
    RentriCopieDaGestireComponent,
  ],
  template: `
    <div class="page">
      <header class="page-header">
        <div class="page-header__titles">
          <h1 class="page-title">Copie cartacee dei FIR</h1>
          <p class="page-subtitle">
            Carica la scansione del formulario cartaceo e gestisci le copie che ti rende disponibili
            l'ente
          </p>
        </div>
      </header>

      <section
        *ngIf="!isAutorizzato()"
        class="surface-card"
        data-testid="copie-cartacee-non-autorizzato"
      >
        <div class="empty-state">
          <i class="pi pi-lock empty-state__icon" aria-hidden="true"></i>
          <span class="empty-state__title">Accesso riservato</span>
          <p>Il tuo ruolo non ha visibilità sulle copie cartacee RENTRI.</p>
        </div>
      </section>

      <nav
        data-guida="rentri-copie.schede"
        *ngIf="isAutorizzato()"
        class="cc-schede"
        role="tablist"
        aria-label="Sezioni delle copie RENTRI"
        data-testid="copie-schede"
      >
        <button
          type="button"
          role="tab"
          class="p-button p-button-text"
          [attr.aria-selected]="scheda() === 'cartacee'"
          (click)="scheda.set('cartacee')"
          data-testid="scheda-cartacee"
        >
          Copie cartacee
        </button>
        <button
          type="button"
          role="tab"
          class="p-button p-button-text"
          [attr.aria-selected]="scheda() === 'da-gestire'"
          (click)="scheda.set('da-gestire')"
          data-testid="scheda-da-gestire"
        >
          Da gestire
        </button>
      </nav>

      <app-rentri-copie-da-gestire *ngIf="isAutorizzato() && scheda() === 'da-gestire'" />

      <ng-container *ngIf="isAutorizzato() && scheda() === 'cartacee'">
        <section
          data-guida="rentri-copie.modulo"
          class="surface-card mb-4"
          data-testid="copie-cartacee-carica"
        >
          <h2 class="cc-titolo" data-testid="copie-cartacee-titolo-modulo">
            {{ continuitaAttiva() ? 'Salva la scansione' : 'Carica la copia cartacea' }}
          </h2>
          @if (continuitaAttiva()) {
            <p class="text-secondary" data-testid="copie-cartacee-nota-continuita">
              Il RENTRI è in continuità: salva la scansione, la carichi all'ente quando il servizio
              torna disponibile. Nessuna chiamata all'ente adesso; il file resta in WasteFlow solo
              fino al caricamento o all'eliminazione.
            </p>
          }
          <p class="text-secondary">
            La carica il trasportatore. File PDF, JPG o PNG, al massimo 5 MB: il tipo si controlla
            sul contenuto del file, non sul nome.
          </p>
          <form [formGroup]="form" (ngSubmit)="carica()" class="cc-form" novalidate>
            <div class="field">
              <label for="cc-file">Scansione del formulario</label>
              <input
                id="cc-file"
                type="file"
                class="p-inputtext w-full"
                accept=".pdf,.jpg,.jpeg,.png,application/pdf,image/jpeg,image/png"
                (change)="scegliFile($event)"
                data-testid="copie-cartacee-file"
              />
              <small
                *ngIf="erroreFile()"
                class="field-error"
                role="alert"
                data-testid="copie-cartacee-errore-file"
                >{{ erroreFile() }}</small
              >
            </div>
            <div class="cc-griglia">
              <div class="field">
                <label for="cc-numero">Numero del FIR</label>
                <input
                  id="cc-numero"
                  type="text"
                  class="p-inputtext w-full"
                  formControlName="numeroFir"
                  maxlength="50"
                  autocomplete="off"
                  data-testid="copie-cartacee-numero-fir"
                />
              </div>
              <div class="field">
                <label for="cc-data">Data di emissione</label>
                <input
                  id="cc-data"
                  type="date"
                  class="p-inputtext w-full"
                  formControlName="dataEmissione"
                  [max]="oggi"
                  data-testid="copie-cartacee-data-emissione"
                />
              </div>
            </div>
            <fieldset class="cc-soggetto">
              <legend>Produttore</legend>
              <div class="cc-griglia" formGroupName="produttore">
                <div class="field">
                  <label for="cc-prod-cf">Codice fiscale o partita IVA</label>
                  <input
                    id="cc-prod-cf"
                    type="text"
                    class="p-inputtext w-full"
                    formControlName="codiceFiscale"
                    maxlength="20"
                    autocomplete="off"
                    data-testid="copie-cartacee-produttore-cf"
                  />
                </div>
                <div class="field">
                  <label for="cc-prod-den">Denominazione</label>
                  <input
                    id="cc-prod-den"
                    type="text"
                    class="p-inputtext w-full"
                    formControlName="denominazione"
                    maxlength="255"
                    autocomplete="off"
                    data-testid="copie-cartacee-produttore-denominazione"
                  />
                </div>
              </div>
            </fieldset>
            <fieldset class="cc-soggetto">
              <legend>Trasportatori a cui rendere disponibile la copia</legend>
              <div
                *ngFor="let t of trasportatori.controls; let i = index"
                class="cc-griglia"
                [formGroup]="$any(t)"
              >
                <div class="field">
                  <label [for]="'cc-tr-cf-' + i">Codice fiscale o partita IVA</label>
                  <input
                    [id]="'cc-tr-cf-' + i"
                    type="text"
                    class="p-inputtext w-full"
                    formControlName="codiceFiscale"
                    maxlength="20"
                    autocomplete="off"
                    [attr.data-testid]="'copie-cartacee-trasportatore-cf-' + i"
                  />
                </div>
                <div class="field">
                  <label [for]="'cc-tr-den-' + i">Denominazione</label>
                  <input
                    [id]="'cc-tr-den-' + i"
                    type="text"
                    class="p-inputtext w-full"
                    formControlName="denominazione"
                    maxlength="255"
                    autocomplete="off"
                    [attr.data-testid]="'copie-cartacee-trasportatore-denominazione-' + i"
                  />
                </div>
                <p-button
                  icon="pi pi-trash"
                  [text]="true"
                  severity="danger"
                  (onClick)="rimuoviTrasportatore(i)"
                  [attr.aria-label]="'Rimuovi il trasportatore ' + (i + 1)"
                ></p-button>
              </div>
              <p-button
                label="Aggiungi un trasportatore"
                icon="pi pi-plus"
                [text]="true"
                (onClick)="aggiungiTrasportatore()"
                data-testid="copie-cartacee-aggiungi-trasportatore"
              ></p-button>
            </fieldset>
            <div class="field">
              <label for="cc-note">Note (facoltative)</label>
              <textarea
                id="cc-note"
                class="p-inputtext w-full"
                rows="2"
                maxlength="500"
                formControlName="note"
              ></textarea>
            </div>
            <small
              *ngIf="erroreInvio()"
              class="field-error"
              role="alert"
              data-testid="copie-cartacee-errore-invio"
              >{{ erroreInvio() }}</small
            >
            <div>
              <p-button
                type="submit"
                [label]="continuitaAttiva() ? 'Salva la scansione' : 'Carica la copia'"
                [icon]="continuitaAttiva() ? 'pi pi-save' : 'pi pi-upload'"
                [loading]="invioInCorso()"
                [disabled]="!puoInviare()"
                data-testid="copie-cartacee-invia"
              ></p-button>
              @if (scansioneInCaricamento()) {
                <!-- Senza role: lo annuncia gia' la tabella delle scansioni salvate. -->
                <small class="text-secondary block mt-2">{{ motivoOccupato }}</small>
              }
            </div>
          </form>
        </section>

        @if (scansioniVisibili().length > 0) {
          <section class="surface-card mb-4" data-testid="copie-cartacee-salvate">
            <h2 class="cc-titolo">Scansioni salvate in continuità</h2>
            <p class="text-secondary">
              Salvate mentre l'ente non era disponibile. Si caricano all'ente a continuità chiusa
              (anche dalla voce di riallineamento); «Elimina» cancella il file.
            </p>
            <!-- Sempre presente, così il lettore di schermo ne annuncia il cambio. -->
            <p class="text-secondary" role="status">{{ occupato() ? motivoOccupato : '' }}</p>
            <p-table [value]="scansioniVisibili()" dataKey="id">
              <ng-template pTemplate="header">
                <tr>
                  <th>Numero FIR</th>
                  <th>File</th>
                  <th>Salvata il</th>
                  <th>Stato</th>
                  <th><span class="sr-only">Azioni</span></th>
                </tr>
              </ng-template>
              <ng-template pTemplate="body" let-s>
                <tr [attr.data-testid]="'scansione-salvata-' + s.id">
                  <td>
                    <a [routerLink]="['/fir', s.firId]">{{ s.numeroFir }}</a>
                  </td>
                  <td>{{ s.nomeFile }}</td>
                  <td>{{ s.salvataIl | date: 'dd/MM/yyyy HH:mm' }}</td>
                  <td>
                    <p-tag
                      [value]="avvisoScansione(s) ? 'Non serve più' : nomeStatoScansione(s)"
                      [severity]="
                        avvisoScansione(s)
                          ? 'info'
                          : s.stato === 'IN_ERRORE'
                            ? 'danger'
                            : s.stato === 'CARICATA'
                              ? 'success'
                              : 'warning'
                      "
                      [attr.data-testid]="'scansione-stato-' + s.id"
                    ></p-tag>
                    @if (!avvisoScansione(s) && s.stato === 'IN_ERRORE' && s.erroreCodice) {
                      <div class="text-secondary" [attr.data-testid]="'scansione-motivo-' + s.id">
                        {{ motivoErrore(s.erroreCodice) }}
                      </div>
                    }
                    @if (avvisoScansione(s); as avviso) {
                      <div class="text-secondary" [attr.data-testid]="'scansione-avviso-' + s.id">
                        {{ avviso }} Resta salvata finché non premi «Elimina».
                      </div>
                    }
                  </td>
                  <td class="cc-azioni">
                    @if (inAttesa(s) && s.avviso !== 'FIR_ANNULLATO') {
                      <p-button
                        label="Carica all'ente"
                        icon="pi pi-upload"
                        [text]="true"
                        size="small"
                        [disabled]="continuitaAttiva() || occupato()"
                        [loading]="scansioneInCaricamento() === s.id"
                        (onClick)="caricaScansione(s)"
                        [attr.data-testid]="'scansione-carica-' + s.id"
                        [attr.aria-label]="'Carica all’ente la scansione del FIR ' + s.numeroFir"
                      ></p-button>
                    }
                    @if (inAttesa(s)) {
                      <p-button
                        label="Elimina"
                        icon="pi pi-trash"
                        [text]="true"
                        severity="danger"
                        size="small"
                        (onClick)="chiediEliminazione(s)"
                        [attr.data-testid]="'scansione-elimina-' + s.id"
                        [attr.aria-label]="'Elimina la scansione salvata del FIR ' + s.numeroFir"
                      ></p-button>
                    }
                  </td>
                </tr>
              </ng-template>
            </p-table>
          </section>
        }

        <section
          data-guida="rentri-copie.elenco"
          class="surface-card"
          data-testid="copie-cartacee-elenco"
        >
          <div class="cc-intestazione">
            <h2 class="cc-titolo">Copie caricate e ricevute</h2>
            <p-button
              data-guida="rentri-copie.controlla"
              label="Controlla le copie"
              icon="pi pi-refresh"
              [outlined]="true"
              [loading]="controlloInCorso()"
              [disabled]="continuitaAttiva()"
              (onClick)="controlla()"
              data-testid="copie-cartacee-controlla"
            ></p-button>
          </div>
          <p class="text-secondary">
            L'elenco mostra ciò che WasteFlow ha già registrato. «Controlla le copie» chiede
            all'ente quelle nuove.
          </p>

          <div *ngIf="loading()" class="flex align-items-center gap-2 text-secondary">
            <i class="pi pi-spin pi-spinner" aria-hidden="true"></i>
            <span>Caricamento…</span>
          </div>

          <div
            *ngIf="!loading() && errore()"
            class="empty-state"
            role="alert"
            data-testid="copie-cartacee-errore"
          >
            <i class="pi pi-exclamation-triangle empty-state__icon" aria-hidden="true"></i>
            <span class="empty-state__title">Impossibile caricare le copie</span>
            <p-button label="Riprova" icon="pi pi-refresh" (onClick)="load()"></p-button>
          </div>

          <div
            *ngIf="!loading() && !errore() && copie().length === 0"
            class="empty-state"
            data-testid="copie-cartacee-vuoto"
          >
            <i class="pi pi-inbox empty-state__icon" aria-hidden="true"></i>
            <span class="empty-state__title">Nessuna copia cartacea</span>
            <p>Carica una scansione o usa «Controlla le copie» per leggere quelle dell'ente.</p>
          </div>

          <p-table
            *ngIf="!loading() && !errore() && copie().length > 0"
            [value]="copie()"
            dataKey="id"
            data-testid="copie-cartacee-tabella"
          >
            <ng-template pTemplate="header">
              <tr>
                <th>Numero FIR</th>
                <th>Verso</th>
                <th>Ruolo</th>
                <th>Produttore</th>
                <th>Emissione</th>
                <th>Stato</th>
                <th><span class="sr-only">Azioni</span></th>
              </tr>
            </ng-template>
            <ng-template pTemplate="body" let-c>
              <tr [attr.data-testid]="'copia-cartacea-' + c.id">
                <td>
                  <a *ngIf="c.firId" [routerLink]="['/fir', c.firId]">{{ c.numeroFir }}</a>
                  <span *ngIf="!c.firId">{{ c.numeroFir }}</span>
                </td>
                <td>{{ c.verso === 'CARICATA' ? 'Caricata da te' : 'Ricevuta' }}</td>
                <td>{{ nomeRuolo(c.ruolo) }}</td>
                <td>{{ c.produttoreDenominazione || '—' }}</td>
                <td>{{ c.dataEmissione ? (c.dataEmissione | date: 'dd/MM/yyyy') : '—' }}</td>
                <td>
                  <p-tag
                    [value]="nomeStato(c.stato)"
                    [severity]="severita(c.stato)"
                    [attr.data-testid]="'copia-cartacea-stato-' + c.id"
                  ></p-tag>
                </td>
                <td class="cc-azioni">
                  <p-button
                    label="Scarica"
                    icon="pi pi-download"
                    [text]="true"
                    size="small"
                    [loading]="inCorso() === 'scarica-' + c.id"
                    (onClick)="scarica(c)"
                    [attr.data-testid]="'copia-cartacea-scarica-' + c.id"
                    [attr.aria-label]="'Scarica la copia cartacea del FIR ' + c.numeroFir"
                  ></p-button>
                  <ng-container *ngIf="c.verso === 'RICEVUTA'">
                    <p-button
                      *ngIf="c.stato !== 'CONFERMATA'"
                      label="Conferma"
                      icon="pi pi-check"
                      [text]="true"
                      size="small"
                      [loading]="inCorso() === 'conferma-' + c.id"
                      (onClick)="conferma(c)"
                      [attr.data-testid]="'copia-cartacea-conferma-' + c.id"
                      [attr.aria-label]="'Conferma la copia cartacea del FIR ' + c.numeroFir"
                    ></p-button>
                    <p-button
                      *ngIf="c.stato === 'CONFERMATA'"
                      label="Annulla la conferma"
                      icon="pi pi-times"
                      [text]="true"
                      severity="danger"
                      size="small"
                      (onClick)="chiediRespingimento(c)"
                      [attr.data-testid]="'copia-cartacea-respingi-' + c.id"
                      [attr.aria-label]="
                        'Annulla la conferma della copia cartacea del FIR ' + c.numeroFir
                      "
                    ></p-button>
                  </ng-container>
                </td>
              </tr>
            </ng-template>
          </p-table>
        </section>
      </ng-container>

      <app-conferma-copia-cartacea
        [richiesta]="daConfermare()?.richiesta ?? null"
        [caricamento]="daConfermare()?.caricamento ?? null"
        (risposta)="rispondi($event)"
        (annullata)="daConfermare.set(null)"
      />

      <p-dialog
        header="Eliminare la scansione salvata?"
        [(visible)]="dialogEliminazione"
        [modal]="true"
        [style]="{ width: '28rem' }"
        data-testid="copie-cartacee-dialog-elimina"
      >
        <p>
          Elimini la scansione salvata del FIR <strong>{{ daEliminare()?.numeroFir }}</strong
          >: il file viene cancellato da WasteFlow e dovrai caricarlo di nuovo.
        </p>
        <ng-template pTemplate="footer">
          <p-button label="Annulla" [text]="true" (onClick)="dialogEliminazione = false"></p-button>
          <p-button
            label="Elimina la scansione"
            icon="pi pi-trash"
            severity="danger"
            [loading]="inCorso() === 'elimina-scansione'"
            (onClick)="elimina()"
            data-testid="copie-cartacee-elimina-conferma"
          ></p-button>
        </ng-template>
      </p-dialog>

      <p-dialog
        header="Annullare la conferma?"
        [(visible)]="dialogRespingimento"
        [modal]="true"
        [style]="{ width: '28rem' }"
        data-testid="copie-cartacee-dialog-respingi"
      >
        <p>
          Annulli la conferma della copia del FIR <strong>{{ daRespingere()?.numeroFir }}</strong
          >: l'ente non la considererà più confermata da te.
        </p>
        <ng-template pTemplate="footer">
          <p-button
            label="Annulla"
            [text]="true"
            (onClick)="dialogRespingimento = false"
          ></p-button>
          <p-button
            label="Annulla la conferma"
            icon="pi pi-times"
            severity="danger"
            [loading]="inCorso() === 'respingi'"
            (onClick)="respingi()"
            data-testid="copie-cartacee-respingi-conferma"
          ></p-button>
        </ng-template>
      </p-dialog>
    </div>
  `,
  styles: [
    `
      .cc-titolo {
        font-family: var(--font-display);
        font-size: var(--font-size-lg);
        margin: 0 0 var(--space-2, 0.5rem);
      }
      .cc-intestazione {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: var(--space-3, 1rem);
        flex-wrap: wrap;
      }
      .cc-form {
        display: flex;
        flex-direction: column;
        gap: var(--space-3, 1rem);
      }
      .cc-griglia {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(14rem, 1fr));
        gap: var(--space-3, 1rem);
        align-items: end;
      }
      .cc-soggetto {
        border: 1px solid var(--border-color, #d9d9d9);
        border-radius: var(--radius-md, 0.5rem);
        padding: var(--space-3, 1rem);
      }
      .cc-azioni {
        white-space: nowrap;
        text-align: right;
      }
      .sr-only {
        position: absolute;
        width: 1px;
        height: 1px;
        overflow: hidden;
        clip: rect(0, 0, 0, 0);
      }
    `,
  ],
})
export class RentriCopieCartaceeComponent implements OnInit {
  private readonly service = inject(RentriCopieCartaceeService)
  private readonly auth = inject(AuthService)
  private readonly injector = inject(Injector)
  private readonly toast = inject(ToastService)
  private readonly fb = inject(FormBuilder)
  private readonly route = inject(ActivatedRoute)
  private readonly continuita = inject(ContinuitaService)

  /** `?scheda=da-gestire` arriva dalla notifica delle copie da gestire. */
  readonly scheda = signal<'cartacee' | 'da-gestire'>(
    this.route.snapshot.queryParamMap.get('scheda') === 'da-gestire' ? 'da-gestire' : 'cartacee'
  )

  readonly copie = signal<CopiaCartacea[]>([])
  readonly loading = signal(false)
  readonly errore = signal(false)
  readonly controlloInCorso = signal(false)
  readonly invioInCorso = signal(false)
  readonly erroreInvio = signal<string | null>(null)
  readonly erroreFile = signal<string | null>(null)
  /** Azione in corso su una riga: `scarica-<id>`, `conferma-<id>`, `respingi`. */
  readonly inCorso = signal<string | null>(null)
  readonly daRespingere = signal<CopiaCartacea | null>(null)
  dialogRespingimento = false

  /** Il RENTRI e' in continuita': il modulo salva la scansione invece di caricarla (nessuna chiamata all'ente). */
  readonly continuitaAttiva = signal(false)
  readonly scansioni = signal<ScansioneDifferita[]>([])
  readonly daEliminare = signal<ScansioneDifferita | null>(null)
  dialogEliminazione = false
  /** Le scansioni in attesa e quelle caricate: le annullate non si mostrano. Tollera risposte malformate. */
  readonly scansioniVisibili = computed(() =>
    (Array.isArray(this.scansioni()) ? this.scansioni() : []).filter(s => s?.stato !== 'ANNULLATA')
  )

  /** La conferma che il backend chiede prima di inviare, e come ripetere la stessa richiesta con la risposta. */
  readonly daConfermare = signal<{
    richiesta: RichiestaConferma
    caricamento: CaricamentoDaConfermare
    ripeti: (conferma: ConfermaCaricamento) => void
  } | null>(null)

  /** La scansione salvata che si sta caricando. Non sta in `inCorso`, che le altre azioni della pagina riscrivono. */
  readonly scansioneInCaricamento = signal<string | null>(null)
  /**
   * Un caricamento alla volta: con due insieme la domanda del secondo sostituirebbe quella del primo, e si potrebbe
   * confermare il FIR sbagliato (una copia doppia non si annulla).
   */
  readonly occupato = computed(
    () => this.invioInCorso() || !!this.scansioneInCaricamento() || !!this.daConfermare()
  )
  readonly motivoOccupato = MOTIVO_CARICAMENTO_IN_CORSO

  private file: File | null = null
  private readonly fileScelto = signal(false)

  /** Ultimo giorno ammesso per la data di emissione (non puo' essere futura). */
  readonly oggi = giornoLocale(new Date())

  readonly form = this.fb.nonNullable.group({
    numeroFir: ['', [Validators.required, Validators.maxLength(50)]],
    dataEmissione: ['', Validators.required],
    produttore: this.fb.nonNullable.group({
      codiceFiscale: ['', [Validators.required, Validators.minLength(5), Validators.maxLength(20)]],
      denominazione: ['', [Validators.required, Validators.maxLength(255)]],
    }),
    trasportatori: this.fb.nonNullable.array([this.nuovoSoggetto()]),
    note: ['', Validators.maxLength(500)],
  })

  readonly isAutorizzato = computed(() => {
    const role = this.auth.currentUser()?.role
    return !!role && RENTRI_ROLES.includes(role)
  })

  get trasportatori(): FormArray {
    return this.form.controls.trasportatori
  }

  ngOnInit(): void {
    quandoConsentito(
      this.isAutorizzato,
      () => {
        this.load()
        this.caricaContinuita()
        this.caricaScansioni()
      },
      this.injector
    )
  }

  /** Lo stato della continuita' decide cosa fa il modulo; se non si legge, resta il caricamento di sempre. */
  private caricaContinuita(): void {
    this.continuita.continuita().subscribe({
      next: stato => this.continuitaAttiva.set(inContinuita(stato)),
      error: () => this.continuitaAttiva.set(false),
    })
  }

  caricaScansioni(): void {
    this.continuita.scansioniSalvate().subscribe({
      next: s => this.scansioni.set(Array.isArray(s) ? s : []),
      error: () => this.scansioni.set([]),
    })
  }

  inAttesa(s: ScansioneDifferita): boolean {
    return scansioneInAttesa(s)
  }

  readonly motivoErrore = motivoErroreScansione

  /** Perche' la scansione non serve piu', o `null`. */
  avvisoScansione(s: ScansioneDifferita): string | null {
    return testoAvvisoScansione(s)
  }

  nomeStatoScansione(s: ScansioneDifferita): string {
    switch (s.stato) {
      case 'DA_CARICARE':
        return 'Da caricare'
      case 'IN_CORSO':
        return 'In caricamento'
      case 'IN_ERRORE':
        return 'Ultimo tentativo non riuscito'
      case 'CARICATA':
        return 'Caricata'
      default:
        return 'Eliminata'
    }
  }

  private nuovoSoggetto() {
    return this.fb.nonNullable.group({
      codiceFiscale: ['', [Validators.minLength(5), Validators.maxLength(20)]],
      denominazione: ['', Validators.maxLength(255)],
    })
  }

  aggiungiTrasportatore(): void {
    this.trasportatori.push(this.nuovoSoggetto())
  }

  rimuoviTrasportatore(i: number): void {
    this.trasportatori.removeAt(i)
  }

  /** Elenco locale: nessuna chiamata all'ente. */
  load(): void {
    this.loading.set(true)
    this.errore.set(false)
    this.service.elenco().subscribe({
      next: copie => {
        this.copie.set(copie)
        this.loading.set(false)
      },
      error: () => {
        this.errore.set(true)
        this.loading.set(false)
      },
    })
  }

  scegliFile(evento: Event): void {
    const file = (evento.target as HTMLInputElement).files?.[0] ?? null
    this.file = file
    this.fileScelto.set(!!file)
    this.erroreFile.set(file ? controllaFileCopiaCartacea(file) : null)
  }

  puoInviare(): boolean {
    return this.fileScelto() && !this.erroreFile() && this.form.valid && !this.occupato()
  }

  carica(): void {
    if (!this.file || !this.puoInviare()) return
    const v = this.form.getRawValue()
    const soggetti = (v.trasportatori as { codiceFiscale: string; denominazione: string }[])
      .map(t => ({ codiceFiscale: t.codiceFiscale.trim(), denominazione: t.denominazione.trim() }))
      .filter(t => t.codiceFiscale !== '' || t.denominazione !== '')
    if (soggetti.some(t => t.codiceFiscale === '' || t.denominazione === '')) {
      this.erroreInvio.set(
        'Di ogni trasportatore servono sia il codice fiscale sia la denominazione.'
      )
      return
    }
    const dati: DatiCopiaCartacea = {
      numeroFir: v.numeroFir.trim(),
      dataEmissione: new Date(`${v.dataEmissione}T00:00:00`).toISOString(),
      produttore: {
        codiceFiscale: v.produttore.codiceFiscale.trim(),
        denominazione: v.produttore.denominazione.trim(),
      },
      ...(soggetti.length > 0 ? { trasportatori: soggetti } : {}),
      ...(v.note.trim() ? { note: v.note.trim() } : {}),
    }
    this.erroreInvio.set(null)
    this.invioInCorso.set(true)
    if (this.continuitaAttiva()) {
      this.salva(this.file, dati)
      return
    }
    this.invia(this.file, dati)
  }

  rispondi(conferma: ConfermaCaricamento): void {
    const attesa = this.daConfermare()
    this.daConfermare.set(null)
    attesa?.ripeti(conferma)
  }

  /** Prima chiamata da `carica`, le successive da `rispondi`: il controllo di `occupato` e' gia' passato. */
  private invia(file: File, dati: DatiCopiaCartacea, conferma?: ConfermaCaricamento): void {
    this.erroreInvio.set(null)
    this.invioInCorso.set(true)
    this.service.carica(file, dati, conferma).subscribe({
      next: esito => {
        this.invioInCorso.set(false)
        if (conferma?.copiaRiconosciuta) {
          this.toast.success(
            "La copia presso l'ente è registrata per il FIR. Non è stato inviato niente.",
            'Copia riconosciuta'
          )
        } else {
          this.toast.success(
            esito.giaPresente
              ? 'Questa scansione era già stata caricata per il FIR: non è stata inviata di nuovo.'
              : "La copia cartacea è stata caricata presso l'ente.",
            esito.giaPresente ? 'Copia già caricata' : 'Copia caricata'
          )
        }
        this.file = null
        this.fileScelto.set(false)
        this.form.reset()
        this.trasportatori.clear()
        this.trasportatori.push(this.nuovoSoggetto())
        this.load()
      },
      error: err => {
        this.invioInCorso.set(false)
        this.erroreInvio.set(this.messaggio(err, 'Impossibile caricare la copia cartacea'))
        const richiesta = richiestaConfermaDa(err, conferma)
        if (richiesta) {
          this.daConfermare.set({
            richiesta,
            caricamento: {
              numeroFir: dati.numeroFir,
              nomeFile: file.name,
              origine: 'copie-cartacee-invia',
            },
            ripeti: c => this.invia(file, dati, c),
          })
        }
      },
    })
  }

  /** In continuita' la scansione si salva in locale: l'ente non si chiama. */
  private salva(file: File, dati: DatiCopiaCartacea): void {
    this.continuita.salvaScansione(file, dati).subscribe({
      next: () => {
        this.invioInCorso.set(false)
        this.toast.success(
          "La scansione è salvata: la carichi all'ente quando il servizio torna disponibile.",
          'Scansione salvata'
        )
        this.file = null
        this.fileScelto.set(false)
        this.form.reset()
        this.trasportatori.clear()
        this.trasportatori.push(this.nuovoSoggetto())
        this.caricaScansioni()
      },
      error: err => {
        this.invioInCorso.set(false)
        this.erroreInvio.set(messaggioErroreContinuita(err, 'Impossibile salvare la scansione'))
      },
    })
  }

  caricaScansione(s: ScansioneDifferita, conferma?: ConfermaCaricamento): void {
    if (this.occupato()) return
    this.scansioneInCaricamento.set(s.id)
    this.continuita.caricaScansione(s.id, conferma).subscribe({
      next: esito => {
        this.scansioneInCaricamento.set(null)
        if (conferma?.copiaRiconosciuta) {
          this.toast.success(MESSAGGIO_SCANSIONE_RICONOSCIUTA, 'Copia riconosciuta')
        } else {
          this.toast.success(
            esito.giaPresente
              ? 'La copia risultava già caricata: non è stata inviata di nuovo.'
              : "La scansione è stata caricata presso l'ente.",
            'Scansione caricata'
          )
        }
        this.caricaScansioni()
        this.load()
      },
      error: err => {
        this.scansioneInCaricamento.set(null)
        const richiesta = richiestaConfermaDa(err, conferma)
        if (richiesta) {
          this.daConfermare.set({
            richiesta,
            caricamento: {
              numeroFir: s.numeroFir,
              nomeFile: s.nomeFile,
              origine: `scansione-carica-${s.id}`,
            },
            ripeti: c => this.caricaScansione(s, c),
          })
        } else {
          this.toast.error(messaggioErroreContinuita(err, 'Impossibile caricare la scansione'))
        }
        this.caricaScansioni()
      },
    })
  }

  chiediEliminazione(s: ScansioneDifferita): void {
    this.daEliminare.set(s)
    this.dialogEliminazione = true
  }

  elimina(): void {
    const s = this.daEliminare()
    if (!s) return
    this.inCorso.set('elimina-scansione')
    this.continuita.eliminaScansione(s.id).subscribe({
      next: () => {
        this.inCorso.set(null)
        this.dialogEliminazione = false
        this.daEliminare.set(null)
        this.toast.success('La scansione è stata eliminata.', 'Scansione eliminata')
        this.caricaScansioni()
      },
      error: err => {
        this.inCorso.set(null)
        this.toast.error(messaggioErroreContinuita(err, 'Impossibile eliminare la scansione'))
        this.caricaScansioni()
      },
    })
  }

  /** «Controlla le copie»: azione ESPLICITA dell'utente, mai un timer. */
  controlla(): void {
    this.controlloInCorso.set(true)
    this.service.aggiorna().subscribe({
      next: esito => {
        this.controlloInCorso.set(false)
        this.copie.set(esito.copie)
        this.toast.info(
          esito.daConfermare > 0
            ? `C'è ${esito.daConfermare === 1 ? 'una copia' : esito.daConfermare + ' copie'} da confermare.`
            : 'Nessuna copia da confermare in questo momento.',
          'Copie controllate'
        )
      },
      error: err => {
        this.controlloInCorso.set(false)
        this.toast.error(this.messaggio(err, "Impossibile controllare le copie presso l'ente"))
      },
    })
  }

  conferma(c: CopiaCartacea): void {
    this.inCorso.set(`conferma-${c.id}`)
    this.service.decidi(c.id, false).subscribe({
      next: () => {
        this.inCorso.set(null)
        this.toast.success('Hai confermato la presa visione della copia.', 'Copia confermata')
        this.load()
      },
      error: err => {
        this.inCorso.set(null)
        this.toast.error(this.messaggio(err, 'Impossibile confermare la copia'))
      },
    })
  }

  chiediRespingimento(c: CopiaCartacea): void {
    this.daRespingere.set(c)
    this.dialogRespingimento = true
  }

  respingi(): void {
    const c = this.daRespingere()
    if (!c) return
    this.inCorso.set('respingi')
    this.service.decidi(c.id, true).subscribe({
      next: () => {
        this.inCorso.set(null)
        this.dialogRespingimento = false
        this.daRespingere.set(null)
        this.toast.success('La conferma è stata annullata.', 'Conferma annullata')
        this.load()
      },
      error: err => {
        this.inCorso.set(null)
        this.toast.error(this.messaggio(err, 'Impossibile annullare la conferma'))
      },
    })
  }

  scarica(c: CopiaCartacea): void {
    this.inCorso.set(`scarica-${c.id}`)
    this.service.scarica(c.id).subscribe({
      next: risposta => {
        this.inCorso.set(null)
        if (!risposta.body) {
          this.toast.info("L'ente non ha restituito il documento di questa copia.")
          return
        }
        const nome =
          c.nomeFile || this.nomeDaIntestazione(risposta.headers.get('content-disposition'))
        const url = window.URL.createObjectURL(risposta.body)
        const link = document.createElement('a')
        link.href = url
        link.download = nome || `copia-cartacea-${c.numeroFir}`
        link.click()
        // Revoca differita: in alcuni browser una revoca immediata interrompe il download.
        setTimeout(() => window.URL.revokeObjectURL(url), 1000)
      },
      error: err => {
        this.inCorso.set(null)
        // Con responseType blob il corpo dell'errore e' un Blob: il messaggio preciso non e' leggibile qui.
        this.toast.error(
          err?.status === 409
            ? 'Il documento non è disponibile presso l’ente.'
            : this.messaggio(err, 'Impossibile scaricare il documento')
        )
      },
    })
  }

  nomeRuolo(r: CopiaCartacea['ruolo']): string {
    return NOMI_RUOLO[r] ?? r
  }

  nomeStato(s: CopiaCartacea['stato']): string {
    return NOMI_STATO[s] ?? s
  }

  severita(s: CopiaCartacea['stato']): 'success' | 'warning' | 'danger' | 'info' {
    switch (s) {
      case 'CONFERMATA':
        return 'success'
      case 'DA_CONFERMARE':
        return 'warning'
      case 'RESPINTA':
        return 'danger'
      default:
        return 'info'
    }
  }

  private nomeDaIntestazione(header: string | null): string | null {
    const m = header?.match(/filename="([^"]+)"/)
    return m ? m[1] : null
  }

  private messaggio(err: unknown, ripiego: string): string {
    const message = (err as { error?: { message?: string | string[] } })?.error?.message
    if (Array.isArray(message)) return message.join(', ')
    return message || ripiego
  }
}
