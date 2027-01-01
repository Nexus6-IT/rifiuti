import { HttpClient, HttpContext, HttpContextToken, HttpErrorResponse } from '@angular/common/http';
import { DestroyRef, Injectable, inject } from '@angular/core';
import { firstValueFrom, timeout } from 'rxjs';

export const CHIAVE_REVOCHE = 'wasteflow.campo.revoche';
const API = '/api/v1';
const TIMEOUT_MS = 15_000;
const ATTESA_MINIMA_MS = 1_000;
const PRIMA_ATTESA_MS = 30_000;
const ATTESA_MASSIMA_MS = 15 * 60_000;

/** La richiesta porta da se' le sue credenziali: la sessione aperta non va aggiunta ne' chiusa. */
export const SENZA_SESSIONE = new HttpContextToken<boolean>(() => false);

/**
 * «Esci» senza rete: il telefono chiude subito la sessione, la revoca sul server si ripete dopo.
 * Si conserva il solo refresh token uscito (porta con se' la scadenza) finche' non e' revocato o
 * scaduto. Ogni richiesta riguarda quel token e nessun altro: il server revoca solo quello, quindi
 * un accesso successivo, dello stesso autista o di un collega, non e' toccato. Mai mostrarlo o
 * scriverlo nei log.
 */
@Injectable({ providedIn: 'root' })
export class RevocheSospese {
  private readonly http = inject(HttpClient);
  private inCorso: Promise<void> | null = null;
  private inAscolto = false;

  private tentativi = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;

  private readonly alRitornoRete = () => void this.riprova();
  private readonly allaRipresa = () => {
    if (document.visibilityState === 'visible') void this.riprova();
  };

  constructor() {
    inject(DestroyRef).onDestroy(() => {
      this.inAscolto = false;
      clearTimeout(this.timer);
      window.removeEventListener('online', this.alRitornoRete);
      document.removeEventListener('visibilitychange', this.allaRipresa);
    });
  }

  /**
   * All'avvio dell'app: riprova subito, poi a ogni ritorno della rete o dell'app in primo piano.
   * Finche' resta qualcosa riprova anche da se', con attesa crescente, fino alla scadenza del token:
   * un timeout, un 429 o un 5xx arrivano col telefono «online», e nessun evento li seguirebbe.
   */
  avvia(): void {
    if (!this.inAscolto) {
      this.inAscolto = true;
      window.addEventListener('online', this.alRitornoRete);
      document.addEventListener('visibilitychange', this.allaRipresa);
    }
    void this.riprova();
  }

  aggiungi(refreshToken: string): void {
    this.scrivi([...this.leggi().filter((t) => t !== refreshToken), refreshToken]);
    this.tentativi = 0;
    this.programma();
  }

  private riprova(): Promise<void> {
    this.inCorso ??= this.daSoli().finally(() => {
      this.inCorso = null;
      this.programma();
    });
    return this.inCorso;
  }

  /** Una sola scheda per volta (Web Locks; dove mancano, due revoche uguali sono innocue). */
  private async daSoli(): Promise<void> {
    if (!navigator.locks) return this.ciclo();
    await navigator.locks.request(CHIAVE_REVOCHE, { ifAvailable: true }, async (lucchetto) => {
      if (lucchetto) await this.ciclo();
    });
  }

  private programma(): void {
    clearTimeout(this.timer);
    if (!this.inAscolto) return;
    const scadenze = this.leggi().map(scadenzaMs);
    if (scadenze.length === 0) {
      this.tentativi = 0;
      return;
    }
    // Mai oltre la prima scadenza: li' il token si cancella. Mai sotto il minimo: un token scaduto
    // resta in elenco finche' un'altra scheda tiene il lucchetto.
    const attesa = Math.max(
      ATTESA_MINIMA_MS,
      Math.min(
        PRIMA_ATTESA_MS * 2 ** this.tentativi,
        ATTESA_MASSIMA_MS,
        Math.min(...scadenze) - Date.now() + 1,
      ),
    );
    this.timer = setTimeout(() => {
      this.tentativi++;
      void this.riprova();
    }, attesa);
  }

  private async ciclo(): Promise<void> {
    const tutti = this.leggi();
    const validi = tutti.filter((t) => scadenzaMs(t) > Date.now());
    if (validi.length < tutti.length) this.scrivi(validi);
    for (const token of validi) await this.revoca(token);
  }

  /** Il logout vuole un access token vivo: lo si chiede con il refresh token da revocare. */
  private async revoca(refreshToken: string): Promise<void> {
    const context = new HttpContext().set(SENZA_SESSIONE, true);
    let accessToken: string;
    try {
      ({ accessToken } = await firstValueFrom(
        this.http
          .post<{ accessToken: string }>(`${API}/auth/refresh`, { refreshToken }, { context })
          .pipe(timeout(TIMEOUT_MS)),
      ));
    } catch (e) {
      // 401: il server non lo riconosce piu', non c'e' nulla da revocare. Un 403 (azienda non piu'
      // accessibile) invece non lo revoca: resta e si riprova.
      if (e instanceof HttpErrorResponse && e.status === 401) this.togli(refreshToken);
      return;
    }
    try {
      await firstValueFrom(
        this.http
          .post(
            `${API}/auth/logout`,
            { refreshToken },
            { context, headers: { Authorization: `Bearer ${accessToken}` } },
          )
          .pipe(timeout(TIMEOUT_MS)),
      );
      this.togli(refreshToken);
    } catch {
      /* resta per il prossimo tentativo */
    }
  }

  private togli(refreshToken: string): void {
    this.scrivi(this.leggi().filter((t) => t !== refreshToken));
  }

  private leggi(): string[] {
    try {
      const valore: unknown = JSON.parse(localStorage.getItem(CHIAVE_REVOCHE) ?? '[]');
      return Array.isArray(valore) ? valore.filter((t) => typeof t === 'string') : [];
    } catch {
      return [];
    }
  }

  private scrivi(token: string[]): void {
    try {
      if (token.length === 0) localStorage.removeItem(CHIAVE_REVOCHE);
      else localStorage.setItem(CHIAVE_REVOCHE, JSON.stringify(token));
    } catch {
      /* archivio non disponibile: nulla da conservare */
    }
  }
}

/** `exp` del refresh token in millisecondi; 0 se illeggibile (non si conserva). */
function scadenzaMs(token: string): number {
  try {
    const b64 = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    const { exp } = JSON.parse(atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4)));
    return typeof exp === 'number' ? exp * 1000 : 0;
  } catch {
    return 0;
  }
}
