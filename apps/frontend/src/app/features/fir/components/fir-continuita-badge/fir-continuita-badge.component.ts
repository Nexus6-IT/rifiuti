import { ChangeDetectionStrategy, Component, Input } from '@angular/core'
import { TooltipModule } from 'primeng/tooltip'
import { PillolaStatoComponent } from '../../../../shared/components/pillola-stato.component'
import { FIR } from '../../../../shared/models/fir.model'
import { badgeContinuita, etichettaNumeroVidimato } from '../../continuita-fir'

/**
 * Badge «Cartaceo, continuità del GG/MM» (K10): compare solo se il FIR è nato in un periodo di continuità
 * RENTRI. Con `conNumeroVidimato` mostra anche «Cartaceo vidimato n. X» quando il FIR ha consumato un numero
 * della scorta (anche fuori continuità). La descrizione estesa è nel tooltip e, per chi non usa il mouse,
 * in un testo per i lettori di schermo.
 */
@Component({
  selector: 'app-fir-continuita-badge',
  standalone: true,
  imports: [PillolaStatoComponent, TooltipModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (badge(); as b) {
      <span
        class="continuita"
        tabindex="0"
        [pTooltip]="b.descrizione"
        tooltipPosition="top"
        data-testid="fir-continuita-badge"
      >
        <app-pillola-stato tono="todo" [testo]="b.testo" />
        <span class="sr-only">{{ b.descrizione }}</span>
      </span>
    }
    @if (conNumeroVidimato && numeroVidimato(); as n) {
      <span class="numero-vidimato" data-testid="fir-numero-vidimato">{{ n }}</span>
    }
  `,
  styles: [
    `
      :host {
        display: inline-flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 6px;
      }
      .numero-vidimato {
        font-size: 12px;
        color: var(--text-secondary, var(--text-color-secondary));
      }
      .sr-only {
        position: absolute;
        width: 1px;
        height: 1px;
        overflow: hidden;
        clip: rect(0, 0, 0, 0);
        white-space: nowrap;
      }
    `,
  ],
})
export class FirContinuitaBadgeComponent {
  @Input({ required: true }) fir!: Pick<FIR, 'continuita' | 'numeroVidimatoConsumato'>
  /** Mostra anche il numero vidimato consumato (dettaglio); nella lista basta il badge. */
  @Input() conNumeroVidimato = false

  protected badge() {
    return badgeContinuita(this.fir)
  }

  protected numeroVidimato(): string | null {
    return etichettaNumeroVidimato(this.fir)
  }
}
