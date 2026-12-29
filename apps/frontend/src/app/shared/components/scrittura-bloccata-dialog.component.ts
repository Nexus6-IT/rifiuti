import { Component, effect, inject, signal } from '@angular/core'
import { ButtonModule } from 'primeng/button'
import { DialogModule } from 'primeng/dialog'
import { RICARICA_PAGINA } from '../../core/interceptors/tenant.interceptor'
import { ScritturaBloccataService } from '../../core/services/scrittura-bloccata.service'

/** Avviso unico per le scritture fermate perche' azienda o utente sono cambiati in un'altra scheda. */
@Component({
  selector: 'app-scrittura-bloccata-dialog',
  standalone: true,
  imports: [ButtonModule, DialogModule],
  template: `
    <p-dialog
      header="Dati non salvati"
      [visible]="avviso.visibile()"
      (visibleChange)="$event || avviso.chiudi()"
      [modal]="true"
      [draggable]="false"
      [resizable]="false"
      [style]="{ width: '30rem', maxWidth: '95vw' }"
    >
      <div aria-live="polite">
        @if (conferma()) {
          <p>
            Le modifiche non salvate di questa pagina andranno perse. Se ti servono, copiale prima
            di ricaricare.
          </p>
        } @else {
          <p>
            Azienda o utente sono cambiati in un'altra scheda dopo l'apertura di questa. Non è stato
            salvato nulla.
          </p>
          <p>Per lavorare con l'azienda attuale, ricarica la pagina.</p>
        }
      </div>
      <ng-template pTemplate="footer">
        @if (conferma()) {
          <p-button
            label="Annulla"
            [text]="true"
            (onClick)="conferma.set(false)"
            data-testid="sb-annulla"
          />
          <p-button
            label="Ricarica e perdi le modifiche"
            severity="danger"
            (onClick)="ricarica()"
            data-testid="sb-conferma"
          />
        } @else {
          <p-button
            label="Resta sulla pagina"
            [text]="true"
            (onClick)="avviso.chiudi()"
            data-testid="sb-resta"
          />
          <p-button label="Ricarica" (onClick)="conferma.set(true)" data-testid="sb-ricarica" />
        }
      </ng-template>
    </p-dialog>
  `,
})
export class ScritturaBloccataDialogComponent {
  protected readonly avviso = inject(ScritturaBloccataService)
  protected readonly ricarica = inject(RICARICA_PAGINA)
  protected readonly conferma = signal(false)

  constructor() {
    // Ogni apertura riparte dal messaggio, non dalla domanda.
    effect(() => this.avviso.visibile() || this.conferma.set(false), { allowSignalWrites: true })
  }
}
