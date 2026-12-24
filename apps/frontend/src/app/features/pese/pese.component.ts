/**
 * Pagina delle pese: accessi, automezzi, strumenti di pesa e agenti in quattro schede. Le schede si
 * montano solo quando servono. Lo stato della scheda attiva e' annunciato con aria-selected.
 */
import { CommonModule } from '@angular/common'
import { Component, signal } from '@angular/core'
import { AgentiPesaComponent } from './agenti-pesa.component'
import { AccessiComponent } from './accessi.component'
import { AutomezziComponent } from './automezzi.component'
import { StrumentiPesaComponent } from './strumenti-pesa.component'

type Scheda = 'accessi' | 'automezzi' | 'strumenti' | 'agenti'

@Component({
  selector: 'app-pese',
  standalone: true,
  imports: [
    CommonModule,
    AccessiComponent,
    AutomezziComponent,
    StrumentiPesaComponent,
    AgentiPesaComponent,
  ],
  template: `
    <div class="page">
      <h1 class="titolo">Pese</h1>
      <div data-guida="pese.schede" role="tablist" aria-label="Sezioni delle pese" class="schede">
        <button
          *ngFor="let s of schede"
          type="button"
          role="tab"
          class="scheda"
          [id]="'pese-scheda-' + s.id"
          [attr.aria-selected]="attiva() === s.id"
          [attr.aria-controls]="'pese-pannello'"
          [attr.tabindex]="attiva() === s.id ? 0 : -1"
          [class.attiva]="attiva() === s.id"
          (click)="attiva.set(s.id)"
          (keydown)="tasto($event)"
          [attr.data-testid]="'pese-scheda-' + s.id"
        >
          {{ s.etichetta }}
        </button>
      </div>
      <div id="pese-pannello" role="tabpanel" [attr.aria-labelledby]="'pese-scheda-' + attiva()">
        <app-pese-accessi *ngIf="attiva() === 'accessi'"></app-pese-accessi>
        <app-pese-automezzi *ngIf="attiva() === 'automezzi'"></app-pese-automezzi>
        <app-pese-strumenti *ngIf="attiva() === 'strumenti'"></app-pese-strumenti>
        <app-pese-agenti *ngIf="attiva() === 'agenti'"></app-pese-agenti>
      </div>
    </div>
  `,
  styles: [
    `
      .titolo {
        font-size: var(--font-size-2xl);
        font-weight: var(--font-weight-semibold);
        line-height: 1.2;
        margin: 0 0 var(--spacing-base);
      }
      .schede {
        display: flex;
        flex-wrap: wrap;
        gap: 0 var(--spacing-sm);
        border-bottom: 1px solid var(--surface-border);
        margin-bottom: var(--spacing-base);
      }
      .scheda {
        background: none;
        border: 0;
        border-bottom: 2px solid transparent;
        padding: var(--spacing-sm) var(--spacing-base);
        cursor: pointer;
        font: inherit;
        color: var(--text-secondary);
      }
      .scheda.attiva {
        border-bottom-color: var(--tab-line);
        color: var(--text-primary);
        font-weight: var(--font-weight-medium);
      }
    `,
  ],
})
export class PeseComponent {
  readonly schede: { id: Scheda; etichetta: string }[] = [
    { id: 'accessi', etichetta: 'Accessi' },
    { id: 'automezzi', etichetta: 'Automezzi' },
    { id: 'strumenti', etichetta: 'Strumenti di pesa' },
    { id: 'agenti', etichetta: 'Agenti' },
  ]
  readonly attiva = signal<Scheda>('accessi')

  /** Frecce sinistra/destra: sposta la scheda come nel pattern WAI-ARIA dei tab. */
  tasto(ev: KeyboardEvent): void {
    const passo = ev.key === 'ArrowRight' ? 1 : ev.key === 'ArrowLeft' ? -1 : 0
    if (!passo) return
    const i = this.schede.findIndex(s => s.id === this.attiva())
    const prossima = this.schede[(i + passo + this.schede.length) % this.schede.length]
    this.attiva.set(prossima.id)
    ev.preventDefault()
    setTimeout(() => document.getElementById('pese-scheda-' + prossima.id)?.focus())
  }
}
