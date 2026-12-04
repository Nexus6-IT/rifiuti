import { Component, inject } from '@angular/core';
import { CredenzialeFirmaService } from './credenziale-firma.service';

/** «21/12/2026» dalla data ISO (fuso del telefono). */
function dataIt(iso: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString('it-IT', { day: '2-digit', month: '2-digit', year: 'numeric' });
}

/**
 * Scheda «Firma RENTRI» (C1), solo lettura: dice con quale credenziale si firma. Nessun pulsante di
 * firma, nessun codice, nessun PIN. Offline o senza risposta: «non disponibile».
 */
@Component({
  selector: 'app-scheda-firma',
  template: `
    <section class="notifiche" data-testid="scheda-firma">
      <h2>Firma RENTRI</h2>
      @switch (servizio.scheda().stato) {
        @case ('ok') {
          @if (origine() === 'PERSONA') {
            <p class="sotto" data-testid="firma-persona">
              Hai una credenziale personale, verificata il {{ verificata() }}.
            </p>
          } @else if (origine() === 'AZIENDA') {
            <p class="sotto" data-testid="firma-azienda">Firmi con la credenziale dell'azienda.</p>
          } @else {
            <p class="sotto" data-testid="firma-nessuna">
              Nessuna credenziale: chiedi all'ufficio.
            </p>
          }
        }
        @case ('non-disponibile') {
          <p class="sotto" data-testid="firma-non-disponibile">
            Non disponibile senza rete.
          </p>
        }
        @default {
          <p class="sotto" role="status">Caricamento…</p>
        }
      }
    </section>
  `,
})
export class SchedaFirma {
  protected readonly servizio = inject(CredenzialeFirmaService);

  constructor() {
    void this.servizio.carica();
  }

  protected origine(): string | null {
    const s = this.servizio.scheda();
    return s.stato === 'ok' ? s.origine : null;
  }

  protected verificata(): string {
    const s = this.servizio.scheda();
    return s.stato === 'ok' ? dataIt(s.verificataIl) : '';
  }
}
