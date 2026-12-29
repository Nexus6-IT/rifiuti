import { Component, Injector, OnInit, computed, inject, signal } from '@angular/core'
import { CommonModule } from '@angular/common'
import { RouterModule } from '@angular/router'
import { FormsModule } from '@angular/forms'
import { ButtonModule } from 'primeng/button'
import { InputTextModule } from 'primeng/inputtext'
import { InputTextareaModule } from 'primeng/inputtextarea'
import { DropdownModule } from 'primeng/dropdown'
import { TagModule } from 'primeng/tag'
import { SelectButtonModule } from 'primeng/selectbutton'
import { ConfirmDialogModule } from 'primeng/confirmdialog'
import { ConfirmationService } from 'primeng/api'
import { quandoConsentito } from '../../core/quando-consentito'
import { AuthService } from '../../core/services/auth.service'
import { ToastService } from '../../core/services/toast.service'
import { RentriCredentialService, RentriCredentialStatus } from './rentri-credential.service'

const ADMIN_ROLES = ['ADMIN', 'SUPER_ADMIN']

/**
 * Pagina admin per la gestione del certificato di interoperabilità RENTRI del
 * tenant: stato, caricamento (PKCS#12 .p12/.pfx oppure PEM), rimozione.
 * La chiave privata non viene mai mostrata né rinviata dal backend.
 */
@Component({
  selector: 'app-rentri-credential',
  standalone: true,
  imports: [
    CommonModule,
    RouterModule,
    FormsModule,
    ButtonModule,
    InputTextModule,
    InputTextareaModule,
    DropdownModule,
    TagModule,
    SelectButtonModule,
    ConfirmDialogModule,
  ],
  providers: [ConfirmationService],
  template: `
    <div class="page">
      <p-confirmDialog></p-confirmDialog>

      <header class="page-header">
        <div class="page-header__titles">
          <h1 class="page-title">Certificato RENTRI</h1>
          <p class="page-subtitle">
            Certificato di interoperabilità per la trasmissione RENTRI del tenant
          </p>
        </div>
        <div data-guida="rentri-certificato.collegamenti" class="rentri-cross-links">
          <a
            routerLink="/rentri/sedi"
            class="rentri-cross-link"
            data-testid="rentri-credential-sedi-link"
            >Sedi RENTRI</a
          >
          <a
            routerLink="/rentri/credenziali-persona"
            class="rentri-cross-link"
            data-testid="rentri-credential-credenziali-persona-link"
            >Credenziali di firma personali</a
          >
          <a
            routerLink="/rentri/modalita-legame"
            class="rentri-cross-link"
            data-testid="rentri-credential-modalita-legame-link"
            >Modalità di legame RENTRI</a
          >
          <a
            routerLink="/rentri/formulari"
            class="rentri-cross-link"
            data-testid="rentri-credential-formulari-link"
            >Formulari da agganciare</a
          >
        </div>
      </header>

      <!-- Non-admin -->
      <section *ngIf="!isAdmin()" class="surface-card">
        <div class="empty-state">
          <i class="pi pi-lock empty-state__icon" aria-hidden="true"></i>
          <span class="empty-state__title">Accesso riservato agli amministratori</span>
          <p>Solo gli amministratori del tenant possono gestire il certificato RENTRI.</p>
        </div>
      </section>

      <ng-container *ngIf="isAdmin()">
        <!-- Stato attuale -->
        <section
          data-guida="rentri-certificato.stato"
          class="surface-card mb-4"
          aria-label="Stato del certificato"
        >
          <h2 class="rentri-section-title mb-3">Stato</h2>

          <div *ngIf="loading()" class="flex align-items-center gap-2 text-secondary">
            <i class="pi pi-spin pi-spinner" aria-hidden="true"></i>
            <span>Caricamento…</span>
          </div>

          <div *ngIf="!loading() && status() as s">
            <p-tag
              [severity]="s.configured ? 'success' : 'danger'"
              [value]="s.configured ? 'Configurato' : 'Non configurato'"
              [icon]="s.configured ? 'pi pi-check-circle' : 'pi pi-times-circle'"
            ></p-tag>

            <dl *ngIf="s.configured" class="rentri-meta mt-3">
              <div class="rentri-meta__row">
                <dt>Client ID</dt>
                <dd>{{ s.clientId }}</dd>
              </div>
              <div class="rentri-meta__row">
                <dt>Ambiente</dt>
                <dd>{{ s.environment }}</dd>
              </div>
              <div class="rentri-meta__row" *ngIf="s.numIscrOperatore">
                <dt>Numero operatore</dt>
                <dd>{{ s.numIscrOperatore }}</dd>
              </div>
              <div
                class="rentri-meta__row"
                *ngIf="s.algorithm"
                data-testid="rentri-credential-algoritmo"
              >
                <dt>Algoritmo di firma</dt>
                <dd>{{ s.algorithm }} (ricavato dalla chiave del certificato)</dd>
              </div>
            </dl>
            <p class="rentri-sedi-note" data-testid="rentri-credential-sedi-note">
              <i class="pi pi-info-circle" aria-hidden="true"></i>
              Le unità locali (sedi) RENTRI del tenant si gestiscono a parte:
              <a routerLink="/rentri/sedi" data-testid="rentri-credential-sedi-note-link"
                >vai alla pagina Sedi RENTRI</a
              >.
            </p>

            <p-button
              *ngIf="s.configured"
              label="Rimuovi certificato"
              icon="pi pi-trash"
              severity="danger"
              [outlined]="true"
              styleClass="mt-3"
              (onClick)="confirmRemove()"
              ariaLabel="Rimuovi il certificato RENTRI del tenant"
            ></p-button>
          </div>
        </section>

        <!-- Caricamento -->
        <section
          data-guida="rentri-certificato.modulo"
          class="surface-card rentri-modulo"
          aria-label="Caricamento certificato"
        >
          <h2 class="rentri-section-title mb-2">
            {{ status()?.configured ? 'Sostituisci' : 'Carica' }} certificato
          </h2>
          <p class="rentri-security-note mb-4">
            <i class="pi pi-shield" aria-hidden="true"></i>
            La chiave privata è cifrata e conservata in modo sicuro: non viene mai mostrata né
            restituita dal sistema.
          </p>

          <div class="field mb-3">
            <label for="r-client-id" class="block mb-2"
              >Client ID (identificativo operatore) *</label
            >
            <input
              id="r-client-id"
              pInputText
              [(ngModel)]="clientId"
              class="w-full"
              placeholder="es. codice operatore RENTRI"
              autocomplete="off"
            />
          </div>

          <div class="grid formgrid mb-3">
            <div class="field col-12 md:col-6">
              <label for="r-env" class="block mb-2">Ambiente</label>
              <p-dropdown
                inputId="r-env"
                [options]="envOptions"
                [ngModel]="environment"
                (ngModelChange)="cambiaAmbiente($event)"
                styleClass="w-full"
                ariaLabel="Ambiente RENTRI"
              ></p-dropdown>
            </div>
          </div>

          <div class="field mb-3">
            <label for="r-num-operatore" class="block mb-2"
              >Numero di iscrizione dell'operatore</label
            >
            <input
              id="r-num-operatore"
              pInputText
              [(ngModel)]="numIscrOperatore"
              class="w-full"
              maxlength="30"
              autocomplete="off"
              aria-describedby="r-num-operatore-hint"
            />
            <small id="r-num-operatore-hint" class="block mt-1 text-tertiary">
              Facoltativo. Serve a leggere le unità locali da RENTRI. Se lo lasci vuoto resta quello
              già salvato per questo ambiente.
            </small>
          </div>

          <div class="field mb-4">
            <label id="r-mode-label" class="block mb-2">Modalità</label>
            <p-selectButton
              [options]="modeOptions"
              [(ngModel)]="mode"
              optionLabel="label"
              optionValue="value"
              ariaLabelledBy="r-mode-label"
            ></p-selectButton>
          </div>

          <!-- PKCS#12 -->
          <div *ngIf="mode === 'pkcs12'">
            <div class="field mb-3">
              <label for="r-p12-file" class="block mb-2">File certificato (.p12 / .pfx) *</label>
              <input
                id="r-p12-file"
                type="file"
                accept=".p12,.pfx"
                (change)="onFileSelected($event)"
                class="rentri-file"
                aria-describedby="r-p12-hint"
              />
              <small id="r-p12-hint" class="block mt-1 text-tertiary">
                {{
                  pkcs12FileName()
                    ? 'Selezionato: ' + pkcs12FileName()
                    : 'Seleziona il file PKCS#12 che contiene certificato e chiave privata.'
                }}
              </small>
            </div>
            <div class="field mb-3">
              <label for="r-p12-pass" class="block mb-2">Passphrase *</label>
              <input
                id="r-p12-pass"
                pInputText
                type="password"
                [(ngModel)]="pkcs12Passphrase"
                class="w-full"
                autocomplete="new-password"
              />
            </div>
          </div>

          <!-- PEM -->
          <div *ngIf="mode === 'pem'">
            <div class="field mb-3">
              <label for="r-pem-cert" class="block mb-2">Certificato (PEM) *</label>
              <textarea
                id="r-pem-cert"
                pInputTextarea
                [(ngModel)]="certificatePem"
                class="w-full"
                rows="4"
                placeholder="-----BEGIN CERTIFICATE-----"
              ></textarea>
            </div>
            <div class="field mb-3">
              <label for="r-pem-key" class="block mb-2">Chiave privata (PEM) *</label>
              <textarea
                id="r-pem-key"
                pInputTextarea
                [(ngModel)]="privateKeyPem"
                class="w-full"
                rows="4"
                placeholder="-----BEGIN PRIVATE KEY-----"
                autocomplete="off"
              ></textarea>
            </div>
          </div>

          <p-button
            data-guida="rentri-certificato.salva"
            label="Salva certificato"
            styleClass="wf-primario"
            icon="pi pi-save"
            [loading]="saving()"
            [disabled]="!canSubmit()"
            (onClick)="save()"
            ariaLabel="Salva il certificato RENTRI"
          ></p-button>
        </section>
      </ng-container>
    </div>
  `,
  styles: [
    `
      .rentri-cross-links {
        display: flex;
        gap: var(--spacing-base);
        align-self: center;
      }
      .rentri-cross-link {
        align-self: center;
        font-size: var(--font-size-sm);
      }
      .rentri-sedi-note {
        display: flex;
        align-items: flex-start;
        gap: var(--spacing-sm);
        font-size: var(--font-size-sm);
        color: var(--text-secondary);
        margin: var(--spacing-sm) 0 0 0;
      }
      .rentri-section-title {
        font-family: var(--font-display);
        font-size: var(--font-size-lg);
        margin: 0;
      }
      .rentri-security-note {
        display: flex;
        align-items: flex-start;
        gap: var(--spacing-sm);
        font-size: var(--font-size-sm);
        color: var(--color-info);
        background: var(--color-info-bg);
        border-radius: var(--radius-md);
        padding: var(--spacing-md);
        margin: 0;
      }
      .rentri-security-note .pi {
        margin-top: 2px;
      }
      .rentri-meta {
        margin: 0;
        display: grid;
        gap: var(--spacing-xs);
      }
      .rentri-meta__row {
        display: flex;
        gap: var(--spacing-sm);
      }
      .rentri-meta dt {
        font-weight: var(--font-weight-semibold);
        color: var(--text-secondary);
        min-width: 96px;
      }
      .rentri-meta dd {
        margin: 0;
        color: var(--text-primary);
      }
      .rentri-modulo .field {
        max-width: 40rem;
      }
      .rentri-modulo textarea {
        max-width: 72ch;
      }
      .rentri-file {
        display: block;
        width: 100%;
        padding: var(--spacing-sm);
        border: 1px dashed var(--surface-border-strong);
        border-radius: var(--radius-md);
        background: var(--surface-section);
        font-size: var(--font-size-sm);
      }
      .rentri-file:focus-visible {
        outline: var(--focus-ring-width) solid var(--focus-ring-color);
        outline-offset: var(--focus-ring-offset);
      }
      .text-secondary {
        color: var(--text-secondary);
      }
      .text-tertiary {
        color: var(--text-tertiary);
      }
      .mb-4 {
        margin-bottom: var(--spacing-xl);
      }
      .mb-3 {
        margin-bottom: var(--spacing-base);
      }
      .mb-2 {
        margin-bottom: var(--spacing-sm);
      }
      .mt-3 {
        margin-top: var(--spacing-base);
      }
      .mt-1 {
        margin-top: var(--spacing-xs);
      }
      .field {
        margin-bottom: 0;
      }
    `,
  ],
})
export class RentriCredentialComponent implements OnInit {
  private readonly credentialService = inject(RentriCredentialService)
  private readonly auth = inject(AuthService)
  private readonly injector = inject(Injector)
  private readonly toast = inject(ToastService)
  private readonly confirm = inject(ConfirmationService)

  readonly status = signal<RentriCredentialStatus | null>(null)
  readonly loading = signal(false)
  readonly saving = signal(false)
  readonly pkcs12FileName = signal<string | null>(null)

  readonly isAdmin = computed(() => {
    const role = this.auth.currentUser()?.role
    return !!role && ADMIN_ROLES.includes(role)
  })

  // Form state
  clientId = ''
  environment = 'demo'
  numIscrOperatore = ''
  mode: 'pkcs12' | 'pem' = 'pkcs12'
  pkcs12Base64 = ''
  pkcs12Passphrase = ''
  certificatePem = ''
  privateKeyPem = ''

  readonly envOptions = [
    { label: 'Demo', value: 'demo' },
    { label: 'Produzione', value: 'live' },
  ]
  readonly modeOptions = [
    { label: 'File PKCS#12 (.p12/.pfx)', value: 'pkcs12' },
    { label: 'PEM (incolla)', value: 'pem' },
  ]

  ngOnInit(): void {
    quandoConsentito(this.isAdmin, () => this.loadStatus(), this.injector)
  }

  private loadStatus(): void {
    this.loading.set(true)
    this.credentialService.getStatus().subscribe({
      next: s => {
        this.status.set(s)
        if (s.clientId) this.clientId = s.clientId
        if (s.environment) this.environment = s.environment
        this.numIscrOperatore = s.numIscrOperatore ?? ''
        this.loading.set(false)
      },
      error: () => {
        this.loading.set(false)
        this.toast.error('Impossibile caricare lo stato del certificato')
      },
    })
  }

  onFileSelected(event: Event): void {
    const input = event.target as HTMLInputElement
    const file = input.files?.[0]
    if (!file) return
    this.pkcs12FileName.set(file.name)
    const reader = new FileReader()
    reader.onload = () => {
      // result è "data:...;base64,XXXX": teniamo solo la parte base64.
      const result = reader.result as string
      this.pkcs12Base64 = result.includes(',') ? result.split(',')[1] : result
    }
    reader.readAsDataURL(file)
  }

  /** Demo e produzione hanno numeri diversi: quello salvato vale solo per il suo ambiente. */
  cambiaAmbiente(ambiente: string): void {
    this.environment = ambiente
    const s = this.status()
    this.numIscrOperatore =
      s?.configured && s.environment === ambiente ? (s.numIscrOperatore ?? '') : ''
  }

  canSubmit(): boolean {
    if (!this.clientId.trim()) return false
    if (this.mode === 'pkcs12') return !!this.pkcs12Base64 && !!this.pkcs12Passphrase
    return !!this.certificatePem.trim() && !!this.privateKeyPem.trim()
  }

  save(): void {
    if (!this.canSubmit()) return
    const s = this.status()
    if (s && (!s.configured || s.environment === this.environment)) {
      this.invia()
      return
    }
    const nuovo = this.nomeAmbiente(this.environment)
    this.confirm.confirm({
      header: 'Cambio di ambiente',
      message: s
        ? `Il certificato salvato è per l'ambiente ${this.nomeAmbiente(s.environment)}, quello nuovo è per ${nuovo}. ` +
          "I numeri di iscrizione e la credenziale di firma remota dell'altro ambiente saranno cancellati. Continuare?"
        : `Non è stato possibile leggere il certificato già salvato. Quello nuovo sarà salvato per l'ambiente ${nuovo}: ` +
          "se l'ambiente cambia, i numeri di iscrizione e la credenziale di firma remota saranno cancellati. Continuare?",
      icon: 'pi pi-exclamation-triangle',
      acceptLabel: 'Salva certificato',
      rejectLabel: 'Annulla',
      defaultFocus: 'reject',
      accept: () => this.invia(),
    })
  }

  private nomeAmbiente(valore: string | undefined): string {
    return this.envOptions.find(o => o.value === valore)?.label ?? valore ?? 'non indicato'
  }

  private invia(): void {
    this.saving.set(true)

    const numIscrOperatore = this.numIscrOperatore.trim()
    const base = {
      clientId: this.clientId.trim(),
      environment: this.environment,
      ...(numIscrOperatore ? { numIscrOperatore } : {}),
    }
    const payload =
      this.mode === 'pkcs12'
        ? { ...base, pkcs12Base64: this.pkcs12Base64, pkcs12Passphrase: this.pkcs12Passphrase }
        : {
            ...base,
            certificatePem: this.certificatePem.trim(),
            privateKeyPem: this.privateKeyPem.trim(),
          }

    this.credentialService.setCredential(payload).subscribe({
      next: () => {
        this.saving.set(false)
        // L'algoritmo lo ricava il backend dalla chiave e sta già nella card «Stato».
        this.toast.success('Certificato RENTRI salvato')
        this.resetSecrets()
        this.loadStatus()
      },
      error: err => {
        this.saving.set(false)
        this.toast.error(err?.error?.message || 'Errore nel salvataggio del certificato')
      },
    })
  }

  confirmRemove(): void {
    this.confirm.confirm({
      message:
        'Rimuovere il certificato RENTRI del tenant? Le trasmissioni live non funzioneranno finché non ne carichi uno nuovo.',
      header: 'Conferma rimozione',
      icon: 'pi pi-exclamation-triangle',
      accept: () => this.remove(),
    })
  }

  private remove(): void {
    this.credentialService.remove().subscribe({
      next: () => {
        this.toast.success('Certificato rimosso')
        this.resetSecrets()
        this.loadStatus()
      },
      error: () => this.toast.error('Errore nella rimozione del certificato'),
    })
  }

  private resetSecrets(): void {
    this.pkcs12Base64 = ''
    this.pkcs12Passphrase = ''
    this.certificatePem = ''
    this.privateKeyPem = ''
    this.pkcs12FileName.set(null)
  }
}
