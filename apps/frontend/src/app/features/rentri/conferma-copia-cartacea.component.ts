import { Component, EventEmitter, Input, Output } from '@angular/core'
import { ButtonModule } from 'primeng/button'
import { DialogModule } from 'primeng/dialog'
import { codiceErrore, messaggioErroreContinuita } from './continuita/continuita.service'
import { ConfermaCaricamento } from './rentri-copie-cartacee.service'

/** La domanda da fare all'utente dopo un 409 del caricamento. */
export interface RichiestaConferma {
  tipo: 'DOPPIONE'
  /** Il testo del backend: dice perche' serve la conferma. */
  messaggio: string
  /** Cio' che si rimanda al backend se l'utente dice di si'. */
  risposta: ConfermaCaricamento
}

/** Il 409 chiede una conferma? `null` = e' un errore come gli altri. */
export function richiestaConfermaDa(errore: unknown): RichiestaConferma | null {
  const messaggio = messaggioErroreContinuita(errore, 'La copia non è stata inviata.')
  if (codiceErrore(errore) === 'COPIA_CARTACEA_POSSIBILE_DOPPIONE') {
    return { tipo: 'DOPPIONE', messaggio, risposta: { nuovoInvio: true } }
  }
  return null
}

/**
 * Dialog delle conferme di una copia cartacea, usato dal caricamento a mano, dalle scansioni salvate e dalla voce di
 * riallineamento. Non chiama il backend: riporta la risposta a chi lo mostra, che ripete la stessa richiesta.
 */
@Component({
  selector: 'app-conferma-copia-cartacea',
  standalone: true,
  imports: [ButtonModule, DialogModule],
  template: `
    <p-dialog
      header="La copia può risultare doppia"
      [visible]="!!richiesta"
      (visibleChange)="$event || annullata.emit()"
      [modal]="true"
      [style]="{ width: '32rem' }"
    >
      <p data-testid="conferma-copia-messaggio">{{ richiesta?.messaggio }}</p>
      <ng-template pTemplate="footer">
        <p-button
          label="Non caricare"
          [text]="true"
          (onClick)="annullata.emit()"
          data-testid="conferma-copia-annulla"
        ></p-button>
        <p-button
          label="Carica lo stesso"
          icon="pi pi-upload"
          severity="danger"
          (onClick)="richiesta && risposta.emit(richiesta.risposta)"
          data-testid="conferma-copia-invia"
        ></p-button>
      </ng-template>
    </p-dialog>
  `,
})
export class ConfermaCopiaCartaceaComponent {
  @Input() richiesta: RichiestaConferma | null = null
  @Output() readonly risposta = new EventEmitter<ConfermaCaricamento>()
  @Output() readonly annullata = new EventEmitter<void>()
}
