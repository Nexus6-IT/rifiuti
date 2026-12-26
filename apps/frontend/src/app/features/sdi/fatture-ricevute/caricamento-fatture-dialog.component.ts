import { CommonModule } from '@angular/common'
import {
  Component,
  DestroyRef,
  EventEmitter,
  Input,
  OnChanges,
  Output,
  SimpleChanges,
  inject,
  signal,
} from '@angular/core'
import { takeUntilDestroyed } from '@angular/core/rxjs-interop'
import { ButtonModule } from 'primeng/button'
import { DialogModule } from 'primeng/dialog'
import { from, of } from 'rxjs'
import { catchError, concatMap, map, tap } from 'rxjs/operators'
import { RipristinaFocusDirective } from '../../../shared/directives/ripristina-focus.directive'
import { EsitoArchiviazioneFile, MotivoRifiuto } from './fatture-ricevute.model'
import { FattureRicevuteService } from './fatture-ricevute.service'

const MB = 1024 * 1024
export const DIMENSIONE_MASSIMA_FILE = 5 * MB
export const DIMENSIONE_MASSIMA_ZIP = 50 * MB

const MOTIVI_RIFIUTO: Readonly<Record<MotivoRifiuto, string>> = {
  FILE_NON_VALIDO: 'file non valido',
  CESSIONARIO_DIVERSO: 'la fattura è intestata a un’altra azienda',
  AZIENDA_SENZA_IDENTITA_FISCALE: 'all’azienda mancano partita IVA e codice fiscale',
}

interface Voce {
  file: File
  stato: 'ATTESA' | 'INVIO' | 'FATTO' | 'ERRORE'
  esiti: EsitoArchiviazioneFile[]
  errore: string | null
}

function testoEsito(e: EsitoArchiviazioneFile): string {
  if (e.esito === 'GIA_PRESENTE') return 'Già presente'
  if (e.esito === 'RIFIUTATO') {
    const motivi = e.motivi.length ? e.motivi.join('; ') : null
    return `Rifiutata: ${motivi ?? (e.motivo ? MOTIVI_RIFIUTO[e.motivo] : 'motivo non indicato')}`
  }
  const nuove = e.fatture.filter(f => f.esito === 'NUOVA').length
  return `Archiviata (${nuove} ${nuove === 1 ? 'nuova' : 'nuove'})`
}

/** Solo il 413 porta un testo scritto per l'utente: gli altri non si mostrano. */
function messaggioCaricamento(err: unknown): string {
  const e = err as { status?: number; error?: { message?: unknown } } | null
  if (e?.status === 413) {
    const m = e.error?.message
    return typeof m === 'string' && m ? m : 'il file è troppo grande'
  }
  if (e?.status === 403) return 'non hai i permessi per caricare le fatture'
  return 'caricamento non riuscito, riprova'
}

function troppoGrande(file: File): string | null {
  const zip = /\.zip$/i.test(file.name)
  const limite = zip ? DIMENSIONE_MASSIMA_ZIP : DIMENSIONE_MASSIMA_FILE
  return file.size > limite ? `il file supera ${limite / MB} MB` : null
}

/** Caricamento delle fatture ricevute (4.5p): un file per richiesta, uno alla volta. */
@Component({
  selector: 'app-caricamento-fatture-dialog',
  standalone: true,
  imports: [CommonModule, ButtonModule, DialogModule, RipristinaFocusDirective],
  template: `
    <p-dialog
      [appRipristinaFocus]="visible"
      [visible]="visible"
      (visibleChange)="$event ? null : chiudi()"
      header="Carica fatture"
      [modal]="true"
      [draggable]="false"
      [closable]="!inCorso()"
      [closeOnEscape]="!inCorso()"
      [style]="{ width: '36rem', maxWidth: '96vw' }"
    >
      <p>
        File XML o P7M fino a 5 MB ciascuno, oppure uno zip fino a 50 MB. Puoi scegliere più file
        insieme.
      </p>
      <label for="fr-file" class="sr-only">File da caricare</label>
      <input
        #campo
        id="fr-file"
        type="file"
        multiple
        accept=".xml,.p7m,.zip"
        [disabled]="inCorso()"
        (change)="daCampo(campo)"
        data-testid="fr-file"
      />

      <div aria-live="polite">
        <div
          *ngFor="let v of voci(); let i = index"
          class="fr-esito"
          [attr.data-testid]="'fr-esito-' + i"
        >
          <strong class="fr-nome">{{ v.file.name }}</strong>
          <span *ngIf="v.stato === 'ATTESA'">In attesa</span>
          <span *ngIf="v.stato === 'INVIO'">Invio in corso…</span>
          <span *ngIf="v.stato === 'ERRORE'" class="field-error">Non caricata: {{ v.errore }}</span>
          <ng-container *ngIf="v.stato === 'FATTO'">
            <span *ngIf="v.esiti.length === 0">Nessuna fattura trovata nel file.</span>
            <span *ngFor="let e of v.esiti" [class.field-error]="e.esito === 'RIFIUTATO'">
              <ng-container *ngIf="v.esiti.length > 1 || e.nomeFile !== v.file.name">
                {{ e.nomeFile }}:
              </ng-container>
              {{ testo(e) }}
            </span>
          </ng-container>
        </div>
      </div>

      <ng-template pTemplate="footer">
        <p-button
          label="Chiudi"
          [text]="true"
          [disabled]="inCorso()"
          (onClick)="chiudi()"
          data-testid="fr-chiudi"
        />
      </ng-template>
    </p-dialog>
  `,
  styles: [
    `
      .fr-esito {
        display: flex;
        flex-direction: column;
        gap: var(--spacing-xs);
        margin-top: var(--spacing-sm);
        padding: var(--spacing-sm) var(--spacing-md);
        border: 1px solid var(--surface-border);
        border-radius: var(--radius-md);
        overflow-wrap: anywhere;
      }
    `,
  ],
})
export class CaricamentoFattureDialogComponent implements OnChanges {
  private readonly servizio = inject(FattureRicevuteService)
  private readonly destroyRef = inject(DestroyRef)

  @Input() visible = false
  @Output() readonly chiuso = new EventEmitter<void>()
  /** Almeno un file è partito: l'elenco va riletto (anche se la risposta è andata persa). */
  @Output() readonly caricate = new EventEmitter<void>()

  readonly voci = signal<Voce[]>([])
  readonly inCorso = signal(false)
  readonly testo = testoEsito

  ngOnChanges(cambi: SimpleChanges): void {
    if (cambi['visible'] && this.visible && !this.inCorso()) this.voci.set([])
  }

  daCampo(campo: HTMLInputElement): void {
    this.scegli(Array.from(campo.files ?? []))
    // Così lo stesso file si può scegliere di nuovo.
    campo.value = ''
  }

  scegli(file: File[]): void {
    if (this.inCorso() || file.length === 0) return
    this.voci.set(
      file.map(f => {
        const errore = troppoGrande(f)
        return { file: f, stato: errore ? 'ERRORE' : 'ATTESA', esiti: [], errore }
      })
    )
    const daInviare = this.voci().flatMap((v, i) => (v.stato === 'ATTESA' ? [i] : []))
    if (daInviare.length === 0) return
    this.inCorso.set(true)
    from(daInviare)
      .pipe(
        concatMap(i => {
          this.aggiorna(i, { stato: 'INVIO' })
          return this.servizio.carica(this.voci()[i].file).pipe(
            map(r => ({ stato: 'FATTO' as const, esiti: r.esiti })),
            catchError(err => of({ stato: 'ERRORE' as const, errore: messaggioCaricamento(err) })),
            tap(esito => this.aggiorna(i, esito))
          )
        }),
        takeUntilDestroyed(this.destroyRef)
      )
      .subscribe({
        complete: () => {
          this.inCorso.set(false)
          this.caricate.emit()
        },
      })
  }

  chiudi(): void {
    if (!this.inCorso()) this.chiuso.emit()
  }

  private aggiorna(indice: number, cambi: Partial<Voce>): void {
    this.voci.update(voci => voci.map((v, i) => (i === indice ? { ...v, ...cambi } : v)))
  }
}
