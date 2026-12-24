import { CommonModule } from '@angular/common'
import { Component, EventEmitter, Input, Output } from '@angular/core'
import { FormsModule } from '@angular/forms'
import { ButtonModule } from 'primeng/button'
import { CheckboxModule } from 'primeng/checkbox'
import { DialogModule } from 'primeng/dialog'
import { RipristinaFocusDirective } from '../../../shared/directives/ripristina-focus.directive'
import {
  EsitoAccodamentoSdi,
  MOTIVI_SALTO_SDI_ETICHETTE,
  MotivoSaltoSdi,
} from '../../sdi/sdi.model'

export const MSG_INVIO_SDI =
  'I documenti scelti verranno accodati e inviati allo SDI. Dopo l’invio diventano emessi e non si potranno più annullare.'
export const MSG_GIA_EMESSI =
  'Sono stati emessi dall’invio allo SDI ma non risultano arrivati o sono stati scartati: confermando li accodi di nuovo.'
export const MSG_SANDBOX_SDI =
  'L’azienda è collegata all’ambiente di prova. Le fatture non arriveranno allo SDI, ma qui risulteranno emesse e non si potranno più annullare. Prosegui solo con fatture di prova.'
export const MSG_FUORI_SDI =
  'Un documento emesso fuori dallo SDI (XML scaricato, esportato al gestionale contabile o segnato come emesso) non si può più inviare da qui. Se l’hai già trasmesso da un altro canale non serve altro. Se non è mai passato dallo SDI, emetti una nota di credito che lo storna e una nuova fattura, e invia quella.'

/**
 * Conferma di «Invia allo SDI» (4.5b). Mostra quanti documenti si accodano e, se fra i selezionati
 * ce ne sono di già emessi dall'invio SDI, chiede una conferma esplicita in piu'; quelli emessi
 * fuori SDI (XML scaricato, esportato, «segnato come emesso») non si inviano: li dichiara esclusi con
 * la strada da seguire, e se sono tutti i selezionati il bottone resta spento. Dopo la risposta (202) mostra quanti sono stati accodati e, per ogni documento saltato,
 * il motivo. Chiusura e conferma sono bloccate mentre la richiesta e' in corso.
 */
@Component({
  selector: 'app-invio-sdi-dialog',
  standalone: true,
  imports: [
    CommonModule,
    FormsModule,
    ButtonModule,
    CheckboxModule,
    DialogModule,
    RipristinaFocusDirective,
  ],
  template: `
    <p-dialog
      [appRipristinaFocus]="visible"
      [visible]="visible"
      (visibleChange)="$event ? null : chiudi()"
      header="Invia allo SDI"
      [modal]="true"
      [draggable]="false"
      [closable]="!inCorso"
      [closeOnEscape]="!inCorso"
      [style]="{ width: '36rem', maxWidth: '96vw' }"
      data-testid="invio-sdi-dialog"
    >
      <ng-container *ngIf="esito === null">
        <p data-testid="invio-sdi-conteggio">
          {{ quanti === 1 ? '1 documento selezionato.' : quanti + ' documenti selezionati.' }}
        </p>
        <p data-testid="invio-sdi-testo">{{ msgInvio }}</p>
        <div *ngIf="fuoriSdi > 0" class="avviso-nota" role="note" data-testid="invio-sdi-fuori-sdi">
          <p>
            {{
              fuoriSdi === 1
                ? '1 documento è già stato emesso fuori dallo SDI e non sarà inviato.'
                : fuoriSdi +
                  ' documenti sono già stati emessi fuori dallo SDI e non saranno inviati.'
            }}
            {{ msgFuoriSdi }}
          </p>
        </div>
        <div *ngIf="sandbox" class="avviso-nota" role="alert" data-testid="invio-sdi-sandbox">
          <p>{{ msgSandbox }}</p>
          <label class="invio-sdi-conferma">
            <p-checkbox
              [binary]="true"
              [(ngModel)]="confermaSandbox"
              inputId="invio-sdi-conferma-sandbox"
              data-testid="invio-sdi-conferma-sandbox"
            />
            <span>Confermo: sono fatture di prova</span>
          </label>
        </div>
        <div
          *ngIf="giaEmessi > 0"
          class="avviso-nota"
          role="note"
          data-testid="invio-sdi-gia-emessi"
        >
          <p>
            {{
              giaEmessi === 1
                ? '1 documento risulta già emesso.'
                : giaEmessi + ' documenti risultano già emessi.'
            }}
            {{ msgGiaEmessi }}
          </p>
          <label class="invio-sdi-conferma">
            <p-checkbox
              [binary]="true"
              [(ngModel)]="confermaGiaEmesso"
              inputId="invio-sdi-conferma-gia-emesso"
              data-testid="invio-sdi-conferma-gia-emesso"
            />
            <span>Confermo l’invio dei documenti già emessi</span>
          </label>
        </div>
      </ng-container>

      <ng-container *ngIf="esito as e">
        <p role="status" data-testid="invio-sdi-esito">
          {{
            e.accodate.length === 1
              ? '1 documento accodato per l’invio.'
              : e.accodate.length + ' documenti accodati per l’invio.'
          }}
        </p>
        <div *ngIf="e.saltate.length > 0" data-testid="invio-sdi-saltate">
          <p>
            {{
              e.saltate.length === 1
                ? '1 documento non è stato accodato:'
                : e.saltate.length + ' documenti non sono stati accodati:'
            }}
          </p>
          <ul>
            <li *ngFor="let s of e.saltate" data-testid="invio-sdi-saltato">
              {{ nome(s.documentoId) }}: {{ motivo(s.motivo) }}
            </li>
          </ul>
        </div>
      </ng-container>

      <p *ngIf="errore" role="alert" class="field-error" data-testid="invio-sdi-errore">
        {{ errore }}
      </p>
      <ng-template pTemplate="footer">
        <ng-container *ngIf="esito === null; else chiusura">
          <p-button
            label="Annulla"
            [text]="true"
            [disabled]="inCorso"
            (onClick)="chiudi()"
            data-testid="invio-sdi-annulla"
          />
          <p-button
            label="Invia allo SDI"
            icon="pi pi-send"
            [disabled]="nonInviabile"
            [loading]="inCorso"
            (onClick)="conferma()"
            data-testid="invio-sdi-ok"
          />
        </ng-container>
        <ng-template #chiusura>
          <p-button label="Chiudi" (onClick)="chiudi()" data-testid="invio-sdi-chiudi" />
        </ng-template>
      </ng-template>
    </p-dialog>
  `,
  styles: [
    `
      .invio-sdi-conferma {
        display: flex;
        align-items: center;
        gap: var(--spacing-sm);
      }
    `,
  ],
})
export class InvioSdiDialogComponent {
  @Input() visible = false
  /** Documenti selezionati. */
  @Input() quanti = 0
  /** Fra i selezionati, quelli gia' emessi. */
  @Input() giaEmessi = 0
  /** Fra i selezionati, quelli emessi fuori SDI: esclusi dall'invio, non superabili con la conferma. */
  @Input() fuoriSdi = 0
  /** Il server ha risposto che l'azienda e' nell'ambiente di prova: serve la conferma. */
  @Input() sandbox = false
  @Input() inCorso = false
  @Input() errore: string | null = null
  /** Risposta del backend, dopo la conferma. */
  @Input() esito: EsitoAccodamentoSdi | null = null
  /** Numero leggibile di un documento dal suo id (per l'elenco dei saltati). */
  @Input() nomi: Readonly<Record<string, string>> = {}
  @Output() readonly confermato = new EventEmitter<{
    confermaGiaEmesso: boolean
    confermaSandbox: boolean
  }>()
  @Output() readonly chiuso = new EventEmitter<void>()

  confermaGiaEmesso = false
  confermaSandbox = false
  readonly msgSandbox = MSG_SANDBOX_SDI
  readonly msgInvio = MSG_INVIO_SDI
  readonly msgGiaEmessi = MSG_GIA_EMESSI
  readonly msgFuoriSdi = MSG_FUORI_SDI

  /** Niente da inviare (tutti fuori SDI), richiesta in corso o conferma mancante. */
  get nonInviabile(): boolean {
    return (
      this.inCorso ||
      (this.quanti > 0 && this.fuoriSdi >= this.quanti) ||
      (this.giaEmessi > 0 && !this.confermaGiaEmesso) ||
      (this.sandbox && !this.confermaSandbox)
    )
  }

  nome(id: string): string {
    return this.nomi[id] ?? 'Documento'
  }

  motivo(m: MotivoSaltoSdi): string {
    return MOTIVI_SALTO_SDI_ETICHETTE[m] ?? m
  }

  conferma(): void {
    if (this.nonInviabile) return
    this.confermato.emit({
      confermaGiaEmesso: this.giaEmessi > 0 && this.confermaGiaEmesso,
      confermaSandbox: this.sandbox && this.confermaSandbox,
    })
  }

  chiudi(): void {
    if (this.inCorso) return
    this.confermaGiaEmesso = false
    this.confermaSandbox = false
    this.chiuso.emit()
  }
}
