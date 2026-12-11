import { DOCUMENT } from '@angular/common';
import { Component, inject, signal } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { CodaEventi } from '../core/coda-eventi';
import { CodaRicevute } from '../core/coda-ricevute';
import { consumaNonceAccesso } from '../core/nonce-accesso';
import { SessioneService } from '../core/sessione.service';

/**
 * Destinazione del ritorno SPID/CIE (`/campo/accesso#accessToken=...`). Legge i token dal
 * fragment, li salva, cancella il fragment dalla cronologia e va al giro.
 */
@Component({
  selector: 'app-accesso',
  imports: [RouterLink],
  template: `
    @if (errore()) {
      <main class="pagina centro">
        <p class="errore" role="alert" data-testid="accesso-errore">{{ errore() }}</p>
        <a class="bottone" routerLink="/login">Torna all'accesso</a>
      </main>
    } @else {
      <p class="stato" role="status">Accesso in corso…</p>
    }
  `,
})
export class AccessoPagina {
  /** Messaggio quando il backend rifiuta l'accesso (`#errore=...`); vuoto altrimenti. */
  protected readonly errore = signal('');

  constructor() {
    const doc = inject(DOCUMENT);
    const router = inject(Router);
    const codice = new URLSearchParams(doc.location.hash.replace(/^#/, '')).get('errore');
    if (codice !== null) {
      // Nessun token salvato: il nonce si butta e il fragment sparisce dalla cronologia.
      // Messaggio specifico solo con il nonce di questo browser; un link forgiato riceve l'avviso generico.
      const nonceValido = consumaNonceAccesso(
        new URLSearchParams(doc.location.hash.replace(/^#/, '')).get('nonce'),
      );
      doc.defaultView?.history.replaceState(null, '', doc.location.pathname + doc.location.search);
      this.errore.set(
        nonceValido && codice === 'utente_disabilitato'
          ? "Il tuo utente è disabilitato: rivolgiti all'amministratore della tua azienda."
          : 'Accesso non riuscito: riprova a entrare.',
      );
      return;
    }
    const ok = inject(SessioneService).accettaRitornoSpid(doc.location.hash);
    doc.defaultView?.history.replaceState(null, '', doc.location.pathname + doc.location.search);
    // Un nuovo accesso riprende l'invio degli esiti rimasti in coda per questo utente.
    if (ok) {
      void inject(CodaEventi).avvia();
      void inject(CodaRicevute).avvia();
    }
    void router.navigateByUrl(ok ? '/' : '/login', { replaceUrl: true });
  }
}
