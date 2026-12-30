import { Component, computed, inject } from '@angular/core'
import { ButtonModule } from 'primeng/button'
import { DialogModule } from 'primeng/dialog'
import { RICARICA_PAGINA } from '../../core/services/ricarica-pagina'
import { PaginaNonCaricataService } from '../../core/services/pagina-non-caricata'
import { ScrittureInVolo } from '../../core/services/scritture-in-volo'

/** Avviso unico quando una parte dell'app non si scarica e non si puo' ricaricare da soli. */
@Component({
  selector: 'app-pagina-non-caricata-dialog',
  standalone: true,
  imports: [ButtonModule, DialogModule],
  template: `
    <p-dialog
      header="Pagina da ricaricare"
      [visible]="!!avviso.richiesta()"
      (visibleChange)="$event || avviso.richiesta.set(null)"
      [modal]="true"
      [closable]="puoRestare()"
      [closeOnEscape]="puoRestare()"
      [draggable]="false"
      [resizable]="false"
      [style]="{ width: '30rem', maxWidth: '95vw' }"
    >
      <p>
        Non è stato possibile caricare questa parte di WasteFlow: la connessione si è interrotta,
        oppure è uscita una nuova versione. Ricarica la pagina per continuare.
      </p>
      @if (scritture.quante > 0) {
        <p role="alert">Un salvataggio è in corso: attendi che finisca prima di ricaricare.</p>
      } @else if (puoRestare()) {
        <p>Le modifiche non salvate andranno perse: se ti servono, copiale prima.</p>
      }
      <ng-template pTemplate="footer">
        @if (puoRestare()) {
          <p-button
            label="Resta sulla pagina"
            [text]="true"
            (onClick)="avviso.richiesta.set(null)"
            data-testid="pnc-resta"
          />
        }
        <p-button label="Ricarica" (onClick)="ricarica()" data-testid="pnc-ricarica" />
      </ng-template>
    </p-dialog>
  `,
})
export class PaginaNonCaricataDialogComponent {
  protected readonly avviso = inject(PaginaNonCaricataService)
  protected readonly scritture = inject(ScrittureInVolo)
  private readonly ricaricaSu = inject(RICARICA_PAGINA)
  // In chiusura la richiesta e' gia' vuota: i pulsanti non devono cambiare durante l'animazione.
  protected readonly puoRestare = computed(() => this.avviso.richiesta()?.puoRestare ?? true)

  protected ricarica(): void {
    this.ricaricaSu(this.avviso.richiesta()?.indirizzo)
  }
}
