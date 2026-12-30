import { DatePipe } from '@angular/common'
import { Component, EventEmitter, Input, Output, inject, signal } from '@angular/core'
import { ButtonModule } from 'primeng/button'
import { DialogModule } from 'primeng/dialog'
import { RipristinaFocusDirective } from '../../shared/directives/ripristina-focus.directive'
import { ToastService } from '../../core/services/toast.service'
import { codiceErrore, messaggioErroreContinuita } from './continuita/continuita.service'
import { ConfermaCaricamento, RentriCopieCartaceeService } from './rentri-copie-cartacee.service'

/** Una copia presso l'ente che WasteFlow non sa attribuire, con i dati che l'ente ne da'. */
export interface CopiaDaRiconoscere {
  identificativo: string
  dataEmissione: string | null
  caricataIl: string | null
  caricataDa: string | null
  unitaLocale: string | null
  produttore: string | null
  note: string | null
}

/** Dopo «È questa» su una scansione salvata: il file non è provato uguale, quindi lo elimina l'utente. */
export const MESSAGGIO_SCANSIONE_RICONOSCIUTA =
  "La copia presso l'ente è registrata per il FIR. Non è stato inviato niente: la scansione salvata resta finché non la elimini."

/** La domanda da fare all'utente dopo un 409 del caricamento. */
export interface RichiestaConferma {
  /** `DOPPIONE` e `GIA_REGISTRATA` = inviare lo stesso?; `DA_RICONOSCERE` = e' una di queste la copia giusta? */
  tipo: 'DOPPIONE' | 'GIA_REGISTRATA' | 'DA_RICONOSCERE'
  /** Il testo del backend: dice perche' serve la risposta. */
  messaggio: string
  /** Cio' che si rimanda al backend; per `DA_RICONOSCERE` e' cio' che l'utente ha gia' risposto. */
  risposta: ConfermaCaricamento
  /** Solo per `DA_RICONOSCERE`. */
  copie?: CopiaDaRiconoscere[]
}

/** Di quale caricamento si parla: due domande su FIR diversi non si devono confondere. */
export interface CaricamentoDaConfermare {
  numeroFir: string | null
  nomeFile: string | null
  /** `data-testid` del pulsante che l'ha avviato: alla chiusura il focus torna li'. */
  origine: string
}

/** Perche' i pulsanti di caricamento sono spenti: se ne fa uno alla volta, una domanda non ne sostituisce un'altra. */
export const MOTIVO_CARICAMENTO_IN_CORSO =
  "C'è un caricamento in corso: aspetta che finisca prima di avviarne un altro."

/** Il 409 chiede una risposta? `null` = e' un errore come gli altri. `giaDato`: le risposte alle domande di prima. */
export function richiestaConfermaDa(
  errore: unknown,
  giaDato: ConfermaCaricamento = {}
): RichiestaConferma | null {
  const messaggio = messaggioErroreContinuita(errore, 'La copia non è stata inviata.')
  switch (codiceErrore(errore)) {
    case 'COPIA_CARTACEA_POSSIBILE_DOPPIONE': {
      const conferma = (
        errore as {
          error?: { details?: { conferma?: ConfermaCaricamento['doppioneConfermato'] } }
        }
      ).error?.details?.conferma
      if (!conferma) return null
      return {
        tipo: 'DOPPIONE',
        messaggio,
        risposta: { ...giaDato, doppioneConfermato: conferma },
      }
    }
    case 'COPIA_DIFFERITA_COPIA_GIA_REGISTRATA':
    case 'COPIA_DIFFERITA_DA_CONFERMARE':
      return {
        tipo: 'GIA_REGISTRATA',
        messaggio,
        risposta: { ...giaDato, ancheSeRegistrata: true },
      }
    case 'COPIA_CARTACEA_DA_VERIFICARE': {
      const copie = (errore as { error?: { details?: { copie?: CopiaDaRiconoscere[] } } }).error
        ?.details?.copie
      if (!Array.isArray(copie) || copie.length === 0) return null
      // Con una copia nuova il quadro e' cambiato: la conferma di un nuovo invio si richiede.
      const { doppioneConfermato: _doppione, ...risposta } = giaDato
      return { tipo: 'DA_RICONOSCERE', messaggio, risposta, copie }
    }
    default:
      return null
  }
}

/**
 * Dialog delle conferme di una copia cartacea, usato dal caricamento a mano, dalle scansioni salvate e dalla voce di
 * riallineamento. Non invia nulla: riporta la risposta a chi lo mostra, che ripete la stessa richiesta.
 *
 * Il dialog si crea e si distrugge con la domanda (`@if`): cambiando solo `visible`, PrimeNG perde una domanda che
 * arriva mentre quella di prima si sta ancora chiudendo.
 */
@Component({
  selector: 'app-conferma-copia-cartacea',
  standalone: true,
  imports: [ButtonModule, DatePipe, DialogModule, RipristinaFocusDirective],
  template: `
    <span
      hidden
      [appRipristinaFocus]="!!richiesta"
      [appRipristinaFocusOrigine]="caricamento?.origine"
    ></span>
    @if (richiesta) {
      <p-dialog
        [header]="
          richiesta.tipo === 'DA_RICONOSCERE'
            ? 'È questa la tua copia?'
            : 'La copia può risultare doppia'
        "
        [visible]="true"
        (visibleChange)="$event || annullata.emit()"
        [modal]="true"
        [style]="{ width: '34rem' }"
      >
        @if (caricamento?.numeroFir || caricamento?.nomeFile) {
          <p class="oggetto" data-testid="conferma-copia-oggetto">
            @if (caricamento?.numeroFir) {
              <span
                >FIR <strong>{{ caricamento?.numeroFir }}</strong></span
              >
            }
            @if (caricamento?.nomeFile) {
              <span>File: {{ caricamento?.nomeFile }}</span>
            }
          </p>
        }
        <p data-testid="conferma-copia-messaggio">{{ richiesta.messaggio }}</p>
        @for (c of richiesta.copie ?? []; track c.identificativo) {
          <section
            class="copia-ente"
            [attr.data-testid]="'conferma-copia-voce-' + c.identificativo"
            [attr.aria-label]="'Copia ' + ($index + 1) + ' presso l’ente'"
          >
            <dl>
              <dt>Caricata il</dt>
              <dd>
                {{ c.caricataIl ? (c.caricataIl | date: 'dd/MM/yyyy HH:mm') : 'non indicato' }}
              </dd>
              <dt>Caricata da</dt>
              <dd>
                {{ c.caricataDa || 'non indicato'
                }}{{ c.unitaLocale ? ' (' + c.unitaLocale + ')' : '' }}
              </dd>
              <dt>Emissione del FIR</dt>
              <dd>
                {{ c.dataEmissione ? (c.dataEmissione | date: 'dd/MM/yyyy') : 'non indicata' }}
              </dd>
              <dt>Produttore</dt>
              <dd>{{ c.produttore || 'non indicato' }}</dd>
              @if (c.note) {
                <dt>Note</dt>
                <dd>{{ c.note }}</dd>
              }
            </dl>
            <p-button
              label="Scarica"
              icon="pi pi-download"
              [text]="true"
              size="small"
              [loading]="scaricamento() === c.identificativo"
              (onClick)="scarica(c)"
              [attr.data-testid]="'conferma-copia-scarica-' + c.identificativo"
            ></p-button>
            <p-button
              label="È questa"
              icon="pi pi-check"
              size="small"
              (onClick)="riconosci(c)"
              [attr.data-testid]="'conferma-copia-riconosci-' + c.identificativo"
            ></p-button>
          </section>
        }
        <ng-template pTemplate="footer">
          <p-button
            label="Non caricare"
            [text]="true"
            (onClick)="annullata.emit()"
            data-testid="conferma-copia-annulla"
          ></p-button>
          @if (richiesta.tipo === 'DA_RICONOSCERE') {
            <p-button
              label="Nessuna di queste"
              severity="secondary"
              (onClick)="nessuna()"
              data-testid="conferma-copia-nessuna"
            ></p-button>
          } @else {
            <p-button
              label="Carica lo stesso"
              icon="pi pi-upload"
              severity="danger"
              (onClick)="risposta.emit(richiesta.risposta)"
              data-testid="conferma-copia-invia"
            ></p-button>
          }
        </ng-template>
      </p-dialog>
    }
  `,
  styles: [
    `
      .oggetto {
        display: flex;
        flex-direction: column;
        gap: 0.25rem;
        overflow-wrap: anywhere;
      }
      .copia-ente {
        margin-top: 1rem;
        padding-top: 0.75rem;
        border-top: 1px solid var(--surface-border);
      }
      dl {
        display: grid;
        grid-template-columns: max-content 1fr;
        gap: 0.25rem 1rem;
        margin: 0 0 0.5rem;
      }
      dt {
        color: var(--text-color-secondary);
      }
      dd {
        margin: 0;
        overflow-wrap: anywhere;
      }
    `,
  ],
})
export class ConfermaCopiaCartaceaComponent {
  private readonly service = inject(RentriCopieCartaceeService)
  private readonly toast = inject(ToastService)

  @Input() richiesta: RichiestaConferma | null = null
  @Input() caricamento: CaricamentoDaConfermare | null = null
  @Output() readonly risposta = new EventEmitter<ConfermaCaricamento>()
  @Output() readonly annullata = new EventEmitter<void>()

  readonly scaricamento = signal<string | null>(null)

  riconosci(c: CopiaDaRiconoscere): void {
    this.risposta.emit({ ...this.richiesta?.risposta, copiaRiconosciuta: c.identificativo })
  }

  nessuna(): void {
    const { risposta, copie } = this.richiesta ?? {}
    this.risposta.emit({
      ...risposta,
      copieEscluse: [
        ...(risposta?.copieEscluse ?? []),
        ...(copie ?? []).map(c => c.identificativo),
      ],
    })
  }

  scarica(c: CopiaDaRiconoscere): void {
    this.scaricamento.set(c.identificativo)
    this.service.scaricaDaRiconoscere(c.identificativo).subscribe({
      next: r => {
        this.scaricamento.set(null)
        if (!r.body) {
          this.toast.error('L’ente non ha restituito il documento di questa copia.')
          return
        }
        const url = window.URL.createObjectURL(r.body)
        const link = document.createElement('a')
        link.href = url
        link.download =
          r.headers.get('content-disposition')?.match(/filename="([^"]+)"/)?.[1] ??
          'copia-cartacea-presso-ente'
        link.click()
        // Revoca differita: in alcuni browser una revoca immediata interrompe il download.
        setTimeout(() => window.URL.revokeObjectURL(url), 1000)
      },
      error: () => {
        this.scaricamento.set(null)
        // Con responseType blob il messaggio del backend non e' leggibile.
        this.toast.error('Il documento non è disponibile adesso: riprova fra qualche minuto.')
      },
    })
  }
}
