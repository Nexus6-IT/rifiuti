import { Component, effect, inject, untracked } from '@angular/core';
import { Router, RouterOutlet } from '@angular/router';
import { CodaEventi } from './core/coda-eventi';
import { CodaRicevute } from './core/coda-ricevute';
import { GiroService, dataLocaleIso } from './core/giro.service';
import { PushService } from './core/push.service';
import { RevocheSospese } from './core/revoche-sospese';

@Component({
  imports: [RouterOutlet],
  selector: 'app-root',
  templateUrl: './app.html',
})
export class App {
  private readonly giro = inject(GiroService);
  private readonly router = inject(Router);
  private readonly coda = inject(CodaEventi);
  // Istanziato subito: registra la pulizia delle notifiche al logout e al cambio utente.
  private readonly push = inject(PushService);
  private readonly ricevute = inject(CodaRicevute);

  constructor() {
    // Uscite fatte senza rete: la sessione si revoca sul server appena si puo'.
    inject(RevocheSospese).avvia();
    // Fine giornata / telefono condiviso: la copia di ieri o di un altro utente non resta.
    void this.giro.pulisciObsoleto(dataLocaleIso());
    // Esiti rimasti in coda dall'ultima volta: si riprende l'invio.
    void this.coda.avvia();
    // Idem per le ricevute firmate non ancora arrivate.
    void this.ricevute.avvia();
    // Voci salvate senza azienda (versione precedente): se il ritiro e' nel giro appena scaricato dal
    // server l'azienda e' certa e partono. La copia sul telefono non e' una prova.
    effect(() => {
      this.coda.senzaAzienda();
      this.ricevute.senzaAzienda();
      const g = this.giro.corrente();
      if (!g || this.giro.daArchivio()) return;
      const ids = g.ritiri.map((r) => r.id);
      untracked(() => {
        void this.coda.riconosci(ids);
        void this.ricevute.riconosci(ids);
      });
    });
    // Una PWA ripresa dal background non ricostruisce App: si ricontrolla il giorno alla ripresa.
    document.addEventListener('visibilitychange', () => this.allaRipresa());
    window.addEventListener('pageshow', () => this.allaRipresa());
  }

  private ripresaInCorso = false;

  /**
   * `pageshow` e `visibilitychange` arrivano spesso insieme (e a volte piu' volte): un solo controllo
   * alla volta, altrimenti il giro verrebbe scartato e ricaricato due volte.
   */
  private allaRipresa(): void {
    if (this.ripresaInCorso) return;
    this.ripresaInCorso = true;
    void this.giro
      .controllaGiorno(dataLocaleIso())
      .then((cambiato) => {
        // Dal dettaglio di un ritiro di ieri si torna al giro, che si ricarica da se'.
        if (cambiato) void this.router.navigateByUrl('/');
      })
      .finally(() => (this.ripresaInCorso = false));
  }
}
