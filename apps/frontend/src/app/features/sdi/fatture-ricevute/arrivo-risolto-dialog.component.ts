import { Component, EventEmitter, Input, OnChanges, Output, SimpleChanges } from '@angular/core'
import { CommonModule } from '@angular/common'
import { FormsModule } from '@angular/forms'
import { ButtonModule } from 'primeng/button'
import { DialogModule } from 'primeng/dialog'
import { InputTextareaModule } from 'primeng/inputtextarea'
import { RipristinaFocusDirective } from '../../../shared/directives/ripristina-focus.directive'

/** Come il backend. */
export const MAX_MOTIVO_RISOLTO = 200

/** «Segna come risolto» su un arrivo scartato: il motivo è obbligatorio. */
@Component({
  selector: 'app-arrivo-risolto-dialog',
  standalone: true,
  imports: [
    CommonModule,
    FormsModule,
    ButtonModule,
    DialogModule,
    InputTextareaModule,
    RipristinaFocusDirective,
  ],
  template: `
    <p-dialog
      [appRipristinaFocus]="visible"
      [visible]="visible"
      (visibleChange)="$event ? null : chiudi()"
      header="Segna come risolto"
      [modal]="true"
      [draggable]="false"
      [closable]="!inCorso"
      [closeOnEscape]="!inCorso"
      [style]="{ width: '34rem', maxWidth: '96vw' }"
      data-testid="fr-risolto-dialog"
    >
      <p>
        {{ nomeFile ?? 'File senza nome' }}: l’arrivo passa fra i risolti, col tuo nome e il motivo.
        Non viene cancellato e la fattura non viene archiviata.
      </p>
      <label for="fr-risolto-motivo">Motivo (obbligatorio)</label>
      <textarea
        id="fr-risolto-motivo"
        pInputTextarea
        class="w-full"
        rows="3"
        placeholder="Per esempio: caricata a mano"
        [maxlength]="maxMotivo"
        [(ngModel)]="motivo"
        [disabled]="inCorso"
        data-testid="fr-risolto-motivo"
      ></textarea>
      <p *ngIf="errore" role="alert" class="field-error" data-testid="fr-risolto-errore">
        {{ errore }}
      </p>
      <ng-template pTemplate="footer">
        <p-button label="Annulla" [text]="true" [disabled]="inCorso" (onClick)="chiudi()" />
        <p-button
          label="Segna come risolto"
          icon="pi pi-check"
          [disabled]="inCorso || !motivo.trim()"
          [loading]="inCorso"
          (onClick)="conferma()"
          data-testid="fr-risolto-conferma"
        />
      </ng-template>
    </p-dialog>
  `,
})
export class ArrivoRisoltoDialogComponent implements OnChanges {
  @Input() visible = false
  @Input() nomeFile: string | null = null
  @Input() inCorso = false
  @Input() errore: string | null = null
  @Output() readonly confermato = new EventEmitter<string>()
  @Output() readonly chiuso = new EventEmitter<void>()

  motivo = ''
  readonly maxMotivo = MAX_MOTIVO_RISOLTO

  ngOnChanges(c: SimpleChanges): void {
    if (c['visible']) this.motivo = ''
  }

  conferma(): void {
    const motivo = this.motivo.trim()
    if (!this.inCorso && motivo) this.confermato.emit(motivo)
  }

  chiudi(): void {
    if (!this.inCorso) this.chiuso.emit()
  }
}
