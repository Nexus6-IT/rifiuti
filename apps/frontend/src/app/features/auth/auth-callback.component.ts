import { Component, OnInit, inject } from '@angular/core'
import { CommonModule } from '@angular/common'
import { Router } from '@angular/router'
import { MessageService } from 'primeng/api'
import { ProgressSpinnerModule } from 'primeng/progressspinner'
import { AuthService } from '../../core/services/auth.service'
import { percorsoInterno } from '../../core/percorso-interno'
import { consumaNonceLogin } from '../../core/nonce-login'

/**
 * Riceve i token dopo il login SAML/Keycloak.
 * Il backend reindirizza qui con i token nel fragment:
 *   /auth/callback#accessToken=...&refreshToken=...&expiresIn=...&nonce=...
 * Accetta i token SOLO se `nonce` coincide con quello che questo browser ha salvato prima di partire
 * (login CSRF: un link con i token di un altro utente non ha il nonce giusto). Se coincide li salva,
 * carica la sessione e porta alla pagina richiesta prima del login, altrimenti alla dashboard.
 * Se il backend rifiuta l'accesso riporta `errore=<codice>` (es. `utente_disabilitato`) al posto dei
 * token: la SPA mostra un messaggio e torna a /login.
 */
@Component({
  selector: 'app-auth-callback',
  standalone: true,
  imports: [CommonModule, ProgressSpinnerModule],
  template: `
    <main class="callback" role="status" aria-live="polite">
      <div class="callback__card">
        <div class="callback__brand">
          <span class="callback__glyph"><i class="pi pi-sync" aria-hidden="true"></i></span>
          <span class="callback__name">WasteFlow</span>
        </div>

        <p-progressSpinner
          strokeWidth="4"
          [style]="{ width: '56px', height: '56px' }"
          ariaLabel="Accesso in corso"
        ></p-progressSpinner>

        <h1 class="callback__title">{{ message }}</h1>
        <p class="callback__hint">
          Stiamo verificando la tua identità digitale, attendi qualche istante.
        </p>
      </div>
    </main>
  `,
  styles: [
    `
      :host {
        display: block;
      }
      .callback {
        min-height: 100vh;
        display: flex;
        align-items: center;
        justify-content: center;
        padding: var(--spacing-lg);
        background: var(--surface-ground);
      }
      .callback__card {
        display: flex;
        flex-direction: column;
        align-items: center;
        text-align: center;
        gap: var(--spacing-base);
        width: 100%;
        max-width: 400px;
        padding: clamp(2rem, 5vw, 3rem);
        background: var(--surface-card);
        border: 1px solid var(--surface-border);
        border-radius: var(--radius-xl);
        box-shadow: var(--shadow-md);
      }
      .callback__brand {
        display: flex;
        align-items: center;
        gap: 0.55rem;
        margin-bottom: var(--spacing-sm);
      }
      .callback__glyph {
        width: 38px;
        height: 38px;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        background: var(--brand-primary-50);
        border: 1px solid var(--brand-primary-100);
        border-radius: var(--radius-md);
      }
      .callback__glyph i {
        font-size: 1.15rem;
        color: var(--brand-primary-dark);
      }
      .callback__name {
        font-family: var(--font-display);
        font-weight: var(--font-weight-bold);
        font-size: var(--font-size-lg);
        color: var(--text-primary);
      }
      .callback__title {
        font-family: var(--font-display);
        font-size: var(--font-size-xl);
        font-weight: var(--font-weight-semibold);
        margin: var(--spacing-sm) 0 0;
        color: var(--text-primary);
      }
      .callback__hint {
        margin: 0;
        font-size: var(--font-size-sm);
        color: var(--text-secondary);
        line-height: var(--line-height-normal);
      }
    `,
  ],
})
export class AuthCallbackComponent implements OnInit {
  private readonly authService = inject(AuthService)
  private readonly router = inject(Router)
  private readonly messageService = inject(MessageService)
  message = 'Accesso in corso…'

  ngOnInit(): void {
    const raw = window.location.hash || ''
    const hash = raw.startsWith('#') ? raw.substring(1) : raw
    const params = new URLSearchParams(hash)
    const accessToken = params.get('accessToken')
    const refreshToken = params.get('refreshToken')
    // Pagina richiesta prima del login: il backend la rimanda gia' validata, qui si rivalida.
    const destinazione = percorsoInterno(params.get('returnUrl')) ?? '/dashboard'

    // Errore del backend: elenco chiuso, i token (se ci fossero) si ignorano.
    const errore = params.get('errore')
    if (errore !== null) {
      // Il messaggio specifico solo se il nonce e' quello di questo browser: un link forgiato
      // riceve l'avviso generico di accesso non verificato.
      const nonceValido = consumaNonceLogin(params.get('nonce'))
      history.replaceState(null, '', window.location.pathname)
      this.messageService.add({
        severity: 'warn',
        summary: 'Accesso non completato',
        detail: !nonceValido
          ? 'Accesso non verificato: riprova a entrare dalla pagina di login.'
          : errore === 'utente_disabilitato'
            ? "Il tuo utente è disabilitato: rivolgiti all'amministratore della tua azienda."
            : 'Accesso non riuscito: riprova a entrare dalla pagina di login.',
      })
      this.router.navigate(['/login'])
      return
    }

    if (!accessToken || !refreshToken) {
      // Il nonce salvato non serve piu': un'altra scheda non deve poterlo riusare.
      consumaNonceLogin(null)
      this.router.navigate(['/login'])
      return
    }

    // Nessun token in storage se il nonce manca o non e' quello di questo browser.
    if (!consumaNonceLogin(params.get('nonce'))) {
      history.replaceState(null, '', window.location.pathname)
      this.messageService.add({
        severity: 'warn',
        summary: 'Accesso non completato',
        detail: 'Accesso non verificato: riprova a entrare dalla pagina di login.',
      })
      this.router.navigate(['/login'])
      return
    }

    this.authService.completeSpidLogin(accessToken, refreshToken).subscribe({
      next: () => {
        // Pulisce il fragment (token) dall'URL e va alla pagina richiesta (o alla dashboard)
        history.replaceState(null, '', window.location.pathname)
        // navigateByUrl: con navigate([...]) «?» e «#» finirebbero codificati nel segmento.
        this.router.navigateByUrl(destinazione)
      },
      error: () => {
        this.message = 'Accesso non riuscito. Reindirizzamento…'
        this.router.navigate(['/login'])
      },
    })
  }
}
