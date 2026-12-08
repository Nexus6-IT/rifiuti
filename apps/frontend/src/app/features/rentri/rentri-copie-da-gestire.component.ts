import { Component, OnInit, computed, inject, signal } from '@angular/core'
import { CommonModule } from '@angular/common'
import { RouterLink } from '@angular/router'
import { TableModule } from 'primeng/table'
import {
  CopiaDaConfermare,
  DaGestire,
  RentriCopieDaGestireService,
} from './rentri-copie-da-gestire.service'

const NOMI_RUOLO: Record<string, string> = {
  PRODUTTORE: 'Produttore',
  TRASPORTATORE: 'Trasportatore',
  INTERMEDIARIO: 'Intermediario',
}

interface RigaDaConfermare extends CopiaDaConfermare {
  tipo: 'Digitale' | 'Cartacea'
}

/**
 * Scheda «Da gestire» della pagina delle copie RENTRI (FIR in viaggio, P10/P11): le copie ancora da confermare e
 * quelle che l'ente mostra ma di cui non c'e' un FIR in WasteFlow. Solo dati locali dell'ultimo giro: confermare o
 * respingere resta un gesto dell'utente, dal FIR (digitali) o dalla pagina delle copie cartacee.
 */
@Component({
  selector: 'app-rentri-copie-da-gestire',
  standalone: true,
  imports: [CommonModule, RouterLink, TableModule],
  template: `
    <p *ngIf="caricamento()" class="text-secondary" data-testid="da-gestire-caricamento">
      Caricamento…
    </p>
    <p *ngIf="errore()" class="field-error" role="alert" data-testid="da-gestire-errore">
      Non è stato possibile leggere le copie da gestire. Riprova fra poco.
    </p>

    <section *ngIf="dati() as d" class="surface-card">
      <div *ngIf="vuoto()" class="empty-state" data-testid="da-gestire-vuoto">
        <i class="pi pi-check-circle empty-state__icon" aria-hidden="true"></i>
        <span class="empty-state__title">Niente da gestire</span>
        <p>Non ci sono copie da confermare né copie senza FIR in WasteFlow.</p>
      </div>

      <div *ngIf="righeDaConfermare().length > 0" data-testid="da-gestire-da-confermare">
        <h2 class="cc-titolo">Da confermare</h2>
        <p class="text-secondary">
          Copie rese disponibili dall'ente: la presa visione si dà dal FIR (digitali) o dalla pagina
          delle copie cartacee.
        </p>
        <p-table [value]="righeDaConfermare()" styleClass="p-datatable-sm">
          <ng-template pTemplate="header">
            <tr>
              <th>FIR</th>
              <th>Copia</th>
              <th>Ruolo</th>
              <th>Rilevata il</th>
            </tr>
          </ng-template>
          <ng-template pTemplate="body" let-c>
            <tr>
              <td>
                <a [routerLink]="['/fir', c.firId]">{{ c.numeroFir }}</a>
              </td>
              <td>{{ c.tipo }}</td>
              <td>{{ nomeRuolo(c.ruolo) }}</td>
              <td>{{ c.rilevataIl | date: 'dd/MM/yyyy' }}</td>
            </tr>
          </ng-template>
        </p-table>
      </div>

      <div *ngIf="d.senzaFirLocale.length > 0" data-testid="da-gestire-senza-fir">
        <h2 class="cc-titolo">Senza FIR in WasteFlow</h2>
        <p class="text-secondary">
          Copie che l'ente mostra all'azienda per formulari che WasteFlow non conosce.
        </p>
        <p-table [value]="d.senzaFirLocale" styleClass="p-datatable-sm">
          <ng-template pTemplate="header">
            <tr>
              <th>Numero FIR</th>
              <th>Copia</th>
              <th>Ruolo</th>
            </tr>
          </ng-template>
          <ng-template pTemplate="body" let-c>
            <tr>
              <td>{{ c.numeroFir }}</td>
              <td>{{ c.tipo === 'DIGITALE' ? 'Digitale' : 'Cartacea' }}</td>
              <td>{{ nomeRuolo(c.ruolo) }}</td>
            </tr>
          </ng-template>
        </p-table>
      </div>
    </section>
  `,
  // Gli stili del componente padre non arrivano qui (incapsulamento): il titolo di sezione lo stilizziamo noi.
  styles: [
    `
      .cc-titolo {
        font-family: var(--font-display);
        font-size: var(--font-size-lg);
        margin: 0 0 var(--space-2, 0.5rem);
      }
    `,
  ],
})
export class RentriCopieDaGestireComponent implements OnInit {
  private readonly service = inject(RentriCopieDaGestireService)

  readonly dati = signal<DaGestire | null>(null)
  readonly caricamento = signal(true)
  readonly errore = signal(false)

  readonly righeDaConfermare = computed<RigaDaConfermare[]>(() => {
    const d = this.dati()
    if (!d) return []
    return [
      ...d.digitaliDaConfermare.map(c => ({ ...c, tipo: 'Digitale' as const })),
      ...d.cartaceeDaConfermare.map(c => ({ ...c, tipo: 'Cartacea' as const })),
    ]
  })

  readonly vuoto = computed(() => {
    const d = this.dati()
    return !!d && this.righeDaConfermare().length === 0 && d.senzaFirLocale.length === 0
  })

  ngOnInit(): void {
    this.service.carica().subscribe({
      next: d => {
        this.dati.set(d)
        this.caricamento.set(false)
      },
      error: () => {
        this.errore.set(true)
        this.caricamento.set(false)
      },
    })
  }

  nomeRuolo(ruolo: string): string {
    return NOMI_RUOLO[ruolo] ?? ruolo
  }
}
