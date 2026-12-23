/**
 * Credenziali CA-RENTRI per persona (app campo, C1): a ogni persona (autista con utente, operatore
 * d'ufficio) si collega la SUA credenziale di firma, che le firme del FIR usano al posto di quella
 * dell'azienda. Il codice si legge sull'app RENTRI FIR Digitale dopo il boarding sul portale; qui non
 * si chiede mai un PIN. Il backend verifica il codice presso l'ente prima di salvarlo e lo mostra
 * sempre mascherato. `puoOperare` arriva dal backend: nessuna regola di ruolo qui.
 */
import { CommonModule } from '@angular/common'
import { Component, OnInit, inject, signal } from '@angular/core'
import { FormControl, FormGroup, ReactiveFormsModule } from '@angular/forms'
import { ButtonModule } from 'primeng/button'
import { DialogModule } from 'primeng/dialog'
import { TableModule } from 'primeng/table'
import { ToastService } from '../../core/services/toast.service'
import { AdminUser, UserAdminService } from '../admin/users/user-admin.service'
import { messaggioErroreRitiri } from '../ritiri/ritiri.model'
import { CredenzialePersona, CredenzialiPersonaService } from './credenziali-persona.service'

type Finestra =
  | { tipo: 'collega' }
  | { tipo: 'sostituisci'; credenziale: CredenzialePersona }
  | { tipo: 'revoca'; credenziale: CredenzialePersona }

const CODICE = /^[A-Za-z0-9]{9}$/

@Component({
  selector: 'app-credenziali-persona',
  standalone: true,
  imports: [CommonModule, ReactiveFormsModule, ButtonModule, DialogModule, TableModule],
  template: `
    <div class="cp-pagina">
      <div class="cp-barra">
        <div>
          <h1 class="cp-titolo">Credenziali di firma personali</h1>
          <p class="cp-nota">
            Chi ha una credenziale propria firma i FIR con quella; gli altri firmano con la
            credenziale dell'azienda. Il PIN non passa mai da qui: resta sull'app RENTRI FIR
            Digitale della persona.
          </p>
        </div>
        <p-button
          data-guida="rentri-credenziali.collega"
          *ngIf="puoOperare()"
          label="Collega credenziale"
          icon="pi pi-plus"
          (onClick)="apri({ tipo: 'collega' })"
          data-testid="cp-collega"
          ariaLabel="Collega la credenziale di firma di una persona"
        ></p-button>
      </div>

      <p *ngIf="caricamento()" role="status" class="cp-nota">Caricamento…</p>
      <p
        *ngIf="erroreElenco() as e"
        role="alert"
        class="field-error"
        data-testid="cp-errore-elenco"
      >
        {{ e }}
      </p>

      <p-table
        data-guida="rentri-credenziali.tabella"
        [value]="righe()"
        styleClass="p-datatable-sm"
        data-testid="cp-tabella"
      >
        <ng-template pTemplate="header">
          <tr>
            <th scope="col">Persona</th>
            <th scope="col">Credenziale</th>
            <th scope="col">Stato</th>
            <th scope="col">Verificata il</th>
            <th scope="col" *ngIf="puoOperare()">Azioni</th>
          </tr>
        </ng-template>
        <ng-template pTemplate="body" let-c>
          <tr [attr.data-testid]="'cp-riga-' + c.id" [class.cp-storico]="c.stato === 'REVOCATA'">
            <td>
              <strong>{{ c.nome }}</strong>
            </td>
            <td>
              <code>{{ c.credentialsIdMascherato }}</code>
              <div class="cp-nota" *ngFor="let a of c.avvisi">{{ a }}</div>
            </td>
            <td [attr.data-testid]="'cp-stato-' + c.id">
              {{ c.stato === 'ATTIVA' ? 'Attiva' : 'Revocata' }}
              <div class="cp-nota" *ngIf="c.stato === 'REVOCATA' && c.motivoRevoca">
                {{ c.motivoRevoca }}
              </div>
            </td>
            <td>{{ dataOra(c.verificataIl) }}</td>
            <td *ngIf="puoOperare()">
              <div class="cp-azioni" *ngIf="c.stato === 'ATTIVA'">
                <p-button
                  label="Verifica ora"
                  icon="pi pi-refresh"
                  [text]="true"
                  size="small"
                  [disabled]="inCorso()"
                  (onClick)="verifica(c)"
                  [attr.data-testid]="'cp-verifica-' + c.id"
                  [ariaLabel]="'Verifica presso l\\'ente la credenziale di ' + c.nome"
                ></p-button>
                <p-button
                  label="Sostituisci"
                  icon="pi pi-sync"
                  [text]="true"
                  size="small"
                  (onClick)="apri({ tipo: 'sostituisci', credenziale: c })"
                  [attr.data-testid]="'cp-sostituisci-' + c.id"
                  [ariaLabel]="'Sostituisci la credenziale di ' + c.nome"
                ></p-button>
                <p-button
                  label="Revoca"
                  icon="pi pi-ban"
                  severity="danger"
                  [text]="true"
                  size="small"
                  (onClick)="apri({ tipo: 'revoca', credenziale: c })"
                  [attr.data-testid]="'cp-revoca-' + c.id"
                  [ariaLabel]="'Revoca la credenziale di ' + c.nome"
                ></p-button>
              </div>
            </td>
          </tr>
        </ng-template>
        <ng-template pTemplate="emptymessage">
          <tr>
            <td [attr.colspan]="puoOperare() ? 5 : 4">
              <span data-testid="cp-vuota"
                >Nessuna credenziale personale: tutti firmano con quella dell'azienda.</span
              >
            </td>
          </tr>
        </ng-template>
      </p-table>
    </div>

    <p-dialog
      [visible]="finestra() !== null"
      (visibleChange)="!$event && chiudi()"
      [header]="titolo()"
      [modal]="true"
      [style]="{ width: '480px', maxWidth: '95vw' }"
      closeAriaLabel="Chiudi la finestra"
    >
      <form [formGroup]="form" (ngSubmit)="conferma()" novalidate data-testid="cp-form">
        <div class="field" *ngIf="finestra()?.tipo === 'collega'">
          <label for="cp-utente">Persona <span class="req" aria-hidden="true">*</span></label>
          <select id="cp-utente" class="p-inputtext w-full" formControlName="utenteId">
            <option value="">Scegli una persona</option>
            <option *ngFor="let u of utentiLiberi()" [value]="u.id">{{ etichetta(u) }}</option>
          </select>
        </div>
        <div class="field" *ngIf="finestra()?.tipo !== 'revoca'">
          <label for="cp-codice"
            >Codice della credenziale <span class="req" aria-hidden="true">*</span></label
          >
          <input
            id="cp-codice"
            type="text"
            class="p-inputtext w-full"
            formControlName="credentialsId"
            maxlength="9"
            autocomplete="off"
            autocapitalize="characters"
            aria-describedby="cp-aiuto-codice"
          />
          <small id="cp-aiuto-codice" class="cp-nota"
            >Il codice si legge sull'app RENTRI FIR Digitale della persona, dopo il boarding sul
            portale. Sono 9 tra lettere e cifre.</small
          >
        </div>
        <div class="field" *ngIf="finestra()?.tipo === 'revoca'">
          <p class="cp-nota">
            La persona tornerà a firmare con la credenziale dell'azienda. La credenziale resta
            valida presso l'ente: qui si scollega soltanto.
          </p>
          <label for="cp-motivo">Motivo (facoltativo)</label>
          <input
            id="cp-motivo"
            type="text"
            class="p-inputtext w-full"
            formControlName="motivo"
            maxlength="200"
            autocomplete="off"
          />
        </div>
        <p *ngIf="errore() as e" role="alert" class="field-error" data-testid="cp-errore">
          {{ e }}
        </p>
        <div class="cp-azioni-dialog">
          <p-button
            label="Annulla"
            [text]="true"
            type="button"
            (onClick)="chiudi()"
            data-testid="cp-annulla"
          ></p-button>
          <p-button
            [label]="etichettaConferma()"
            type="submit"
            [severity]="finestra()?.tipo === 'revoca' ? 'danger' : 'primary'"
            [disabled]="salvataggio()"
            data-testid="cp-conferma"
          ></p-button>
        </div>
      </form>
    </p-dialog>
  `,
  styles: [
    `
      .cp-pagina {
        display: flex;
        flex-direction: column;
        gap: var(--spacing-base);
      }
      .cp-barra {
        display: flex;
        justify-content: space-between;
        align-items: flex-start;
        gap: var(--spacing-base);
        flex-wrap: wrap;
      }
      .cp-titolo {
        margin: 0;
      }
      .cp-nota {
        margin: 0;
        color: var(--text-secondary, #555);
        font-size: 0.875rem;
      }
      .cp-storico {
        opacity: 0.65;
      }
      .cp-azioni,
      .cp-azioni-dialog {
        display: flex;
        gap: var(--spacing-sm);
        flex-wrap: wrap;
      }
      .cp-azioni-dialog {
        justify-content: flex-end;
        margin-top: var(--spacing-base);
      }
    `,
  ],
})
export class CredenzialiPersonaComponent implements OnInit {
  private readonly servizio = inject(CredenzialiPersonaService)
  private readonly utenti = inject(UserAdminService)
  private readonly toast = inject(ToastService)

  readonly righe = signal<CredenzialePersona[]>([])
  readonly puoOperare = signal(false)
  readonly caricamento = signal(false)
  readonly inCorso = signal(false)
  readonly erroreElenco = signal<string | null>(null)
  readonly utentiTutti = signal<AdminUser[]>([])
  readonly finestra = signal<Finestra | null>(null)
  readonly salvataggio = signal(false)
  readonly errore = signal<string | null>(null)

  readonly form = new FormGroup({
    utenteId: new FormControl('', { nonNullable: true }),
    credentialsId: new FormControl('', { nonNullable: true }),
    motivo: new FormControl('', { nonNullable: true }),
  })

  ngOnInit(): void {
    this.carica()
    this.utenti.list().subscribe({
      next: tutti => this.utentiTutti.set(tutti),
      error: () => this.utentiTutti.set([]),
    })
  }

  carica(): void {
    this.caricamento.set(true)
    this.erroreElenco.set(null)
    this.servizio.elenca().subscribe({
      next: e => {
        this.righe.set(e.righe)
        this.puoOperare.set(e.puoOperare)
        this.caricamento.set(false)
      },
      error: err => {
        this.caricamento.set(false)
        this.erroreElenco.set(messaggioErroreRitiri(err, 'Impossibile leggere le credenziali.'))
      },
    })
  }

  /** Persone che non hanno gia' una credenziale attiva (una sola per persona). */
  utentiLiberi(): AdminUser[] {
    const occupati = new Set(
      this.righe()
        .filter(r => r.stato === 'ATTIVA')
        .map(r => r.utenteId)
    )
    return this.utentiTutti().filter(u => !occupati.has(u.id))
  }

  etichetta(u: AdminUser): string {
    return `${u.lastName} ${u.firstName} (${u.email})`
  }

  dataOra(iso: string): string {
    const d = new Date(iso)
    return Number.isNaN(d.getTime())
      ? '—'
      : d.toLocaleString('it-IT', { dateStyle: 'short', timeStyle: 'short' })
  }

  titolo(): string {
    const f = this.finestra()
    if (f?.tipo === 'sostituisci') return `Sostituisci la credenziale di ${f.credenziale.nome}`
    if (f?.tipo === 'revoca') return `Revoca la credenziale di ${f.credenziale.nome}`
    return 'Collega credenziale'
  }

  etichettaConferma(): string {
    const f = this.finestra()
    if (f?.tipo === 'revoca') return 'Revoca'
    return this.salvataggio()
      ? 'Verifica presso l’ente…'
      : f?.tipo === 'sostituisci'
        ? 'Sostituisci'
        : 'Collega'
  }

  apri(f: Finestra): void {
    this.errore.set(null)
    this.form.reset({ utenteId: '', credentialsId: '', motivo: '' })
    this.finestra.set(f)
  }

  chiudi(): void {
    this.finestra.set(null)
  }

  conferma(): void {
    const f = this.finestra()
    if (!f || this.salvataggio()) return
    const v = this.form.getRawValue()
    const codice = v.credentialsId.trim()
    if (f.tipo !== 'revoca' && !CODICE.test(codice)) {
      this.errore.set('Il codice della credenziale deve essere di 9 caratteri, lettere e cifre.')
      return
    }
    if (f.tipo === 'collega' && !v.utenteId) {
      this.errore.set('Scegli la persona a cui collegare la credenziale.')
      return
    }
    this.errore.set(null)
    this.salvataggio.set(true)
    const richiesta =
      f.tipo === 'collega'
        ? this.servizio.collega(v.utenteId, codice)
        : f.tipo === 'sostituisci'
          ? this.servizio.sostituisci(f.credenziale.id, codice)
          : this.servizio.revoca(f.credenziale.id, v.motivo.trim() || undefined)
    richiesta.subscribe({
      next: () => {
        this.salvataggio.set(false)
        this.chiudi()
        this.toast.success(
          f.tipo === 'revoca'
            ? 'Credenziale revocata.'
            : f.tipo === 'sostituisci'
              ? 'Credenziale sostituita.'
              : 'Credenziale collegata.'
        )
        this.carica()
      },
      error: err => {
        this.salvataggio.set(false)
        this.errore.set(messaggioErroreRitiri(err, 'Operazione non riuscita.'))
      },
    })
  }

  verifica(c: CredenzialePersona): void {
    if (this.inCorso()) return
    this.inCorso.set(true)
    this.servizio.verifica(c.id).subscribe({
      next: aggiornata => {
        this.inCorso.set(false)
        this.toast.success(
          aggiornata.stato === 'REVOCATA'
            ? 'La credenziale non risulta più attiva presso l’ente: è stata revocata.'
            : 'Credenziale verificata presso l’ente.'
        )
        this.carica()
      },
      error: err => {
        this.inCorso.set(false)
        this.toast.error(messaggioErroreRitiri(err, 'Verifica non riuscita.'))
      },
    })
  }
}
