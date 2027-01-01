import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { Injectable, computed, inject, signal } from '@angular/core';
import { ArchivioGiro } from './archivio-giro';
import { consumaNonceAccesso } from './nonce-accesso';
import { RevocheSospese } from './revoche-sospese';
import {
  Observable,
  TimeoutError,
  catchError,
  finalize,
  from,
  map,
  of,
  shareReplay,
  switchMap,
  tap,
  throwError,
  timeout,
} from 'rxjs';

/** Cosa e' successo alla sessione: `stessoUtente` = nuovo accesso dello stesso utente. */
export interface EventoChiusura {
  stessoUtente: boolean;
  /**
   * Il telefono e' gia' di un'altra sessione, aperta in un'altra scheda: si pulisce solo la memoria
   * di questa, non cio' che sul dispositivo e' condiviso (copia del giro, push, promemoria).
   */
  altraSessione?: boolean;
}

export const CHIAVE_SESSIONE = 'wasteflow.campo.sessione';
const API = '/api/v1';
/** Oltre questo tempo «Esci» chiude comunque il telefono; la revoca si ripete dopo. */
const ATTESA_USCITA_MS = 8_000;

interface Token {
  accessToken: string;
  refreshToken: string;
}

/**
 * Sessione dell'app campo. I token stanno in localStorage (il refresh dura 30 giorni, deve
 * sopravvivere alla chiusura dell'app). Il refresh token e' revocato dal server a ogni nuovo
 * accesso (sessione unica): un 401 sul rinnovo significa «sessione finita», non un errore da
 * ritentare. Senza rete (status 0) la sessione resta, per riprovare.
 */
@Injectable({ providedIn: 'root' })
export class SessioneService {
  private readonly http = inject(HttpClient);
  private readonly archivio = inject(ArchivioGiro);
  private readonly revoche = inject(RevocheSospese);
  private readonly token = signal<Token | null>(this.leggi());
  private readonly allaChiusuraCb: Array<(ev: EventoChiusura) => void> = [];
  private readonly primaDelLogoutCb: Array<() => Promise<void>> = [];
  private rinnovoInCorso: Observable<string> | null = null;

  readonly autenticato = computed(() => this.token() !== null);
  /** Identita (`sub`) letta dall'access token, senza verifica: serve solo ad abbinare lo snapshot. */
  readonly utenteId = computed(() => claimDaToken(this.token()?.accessToken, 'sub'));
  /** Azienda del token: abbina le voci in coda all'azienda in cui sono nate (il server ricontrolla). */
  readonly aziendaId = computed(() => claimDaToken(this.token()?.accessToken, 'tenantId'));

  /** Registra una pulizia da eseguire a fine sessione e a ogni nuovo accesso (cambio utente). */
  allaChiusura(fn: (ev: EventoChiusura) => void): void {
    this.allaChiusuraCb.push(fn);
  }

  /**
   * Registra un passo da eseguire PRIMA del logout sul server, quando il token vale ancora (ad
   * esempio togliere il dispositivo dalle notifiche). Un passo che fallisce non blocca l'uscita.
   */
  primaDelLogout(fn: () => Promise<void>): void {
    this.primaDelLogoutCb.push(fn);
  }

  accessToken(): string | null {
    return this.token()?.accessToken ?? null;
  }

  /** Utente della sessione salvata sul telefono, che puo' non essere quello di questa scheda. */
  utenteSalvato(): string | null {
    return claimDaToken(this.leggi()?.accessToken, 'sub');
  }

  /**
   * Lo storage e' condiviso fra le schede: `true` se contiene una sessione che non e' quella di
   * questa (anche quando questa non ne ha piu' una).
   */
  altraSessioneSalvata(): boolean {
    const salvata = this.leggi();
    return salvata !== null && salvata.refreshToken !== this.token()?.refreshToken;
  }

  /**
   * Ritorno SPID/CIE: accetta i token SOLO se il nonce del fragment coincide con quello ricordato
   * prima della partenza (monouso). Un link con i token di un altro utente non apre nessuna sessione.
   */
  accettaRitornoSpid(fragment: string): boolean {
    const nonce = new URLSearchParams(fragment.replace(/^#/, '')).get('nonce');
    if (!consumaNonceAccesso(nonce)) return false;
    return this.salvaDaFragment(fragment);
  }

  /** Salva i token dal fragment (`#accessToken=..&refreshToken=..`) del ritorno SPID/CIE. */
  salvaDaFragment(fragment: string): boolean {
    const p = new URLSearchParams(fragment.replace(/^#/, ''));
    const accessToken = p.get('accessToken');
    const refreshToken = p.get('refreshToken');
    if (!accessToken || !refreshToken) return false;
    // Nuovo accesso: la copia del giro del precedente non deve sopravvivere. `stessoUtente` dice
    // a chi ne ha bisogno (le notifiche) che il dispositivo resta dello stesso utente.
    const prima = this.utenteId();
    const dopo = claimDaToken(accessToken, 'sub');
    const stessoUtente = prima !== null && prima === dopo;
    this.allaChiusuraCb.forEach((f) => f({ stessoUtente }));
    void this.archivio.cancella().catch(() => undefined);
    this.imposta({ accessToken, refreshToken });
    return true;
  }

  /** Rinnova l'access token; piu' richieste concorrenti condividono una sola chiamata. */
  rinnova(): Observable<string> {
    const corrente = this.token();
    if (!corrente) return throwError(() => new Error('Nessuna sessione'));
    if (!this.rinnovoInCorso) {
      this.rinnovoInCorso = this.http
        .post<{ accessToken: string }>(`${API}/auth/refresh`, {
          refreshToken: corrente.refreshToken,
        })
        .pipe(
          map((r) => r.accessToken),
          tap((accessToken) => {
            // Arrivato dopo un «Esci» (o un altro accesso): non riapre la sessione.
            if (this.token()?.refreshToken !== corrente.refreshToken) return;
            // L'azienda dell'utente e' cambiata in ufficio: il giro scaricato prima e' dell'altra.
            if (claimDaToken(accessToken, 'tenantId') !== this.aziendaId()) {
              const altraSessione = this.altraSessioneSalvata();
              this.allaChiusuraCb.forEach((f) => f({ stessoUtente: true, altraSessione }));
              if (!altraSessione) void this.archivio.cancella().catch(() => undefined);
            }
            // Sullo storage si scrive solo sopra la propria sessione: non su quella di un altro
            // accesso, ne' dove un «Esci» di un'altra scheda l'ha tolta.
            const rinnovata = { ...corrente, accessToken };
            this.token.set(rinnovata);
            if (this.leggi()?.refreshToken === corrente.refreshToken) this.salva(rinnovata);
          }),
          catchError((e: unknown) => {
            if (e instanceof HttpErrorResponse && (e.status === 401 || e.status === 403)) {
              this.pulisci();
            }
            return throwError(() => e);
          }),
          finalize(() => (this.rinnovoInCorso = null)),
          shareReplay({ bufferSize: 1, refCount: false }),
        );
    }
    return this.rinnovoInCorso;
  }

  /** Chiude la sessione: logout lato server (best effort) e pulizia locale. */
  esci(): Observable<void> {
    // L'utente si legge adesso: un 401 nei passi preliminari puo' azzerare la memoria.
    const io = this.utenteId();
    // Scheda superata dallo stesso utente: esce la sessione che sta sul telefono, l'unica che il
    // server accetta ancora. Quella di un altro utente resta dov'e'.
    const salvata = this.leggi();
    if (salvata && io && claimDaToken(salvata.accessToken, 'sub') === io) this.token.set(salvata);
    const corrente = this.token();
    const logout$ = () =>
      this.http.post(`${API}/auth/logout`, { refreshToken: corrente?.refreshToken });
    // Senza passi preliminari il logout parte subito; con i passi, dopo averli attesi. Con la
    // sessione di un altro utente sul telefono non si fanno: le notifiche ora sono sue.
    const chiusura$ = !corrente
      ? of(null)
      : this.primaDelLogoutCb.length === 0 || this.altraSessioneSalvata()
        ? logout$()
        : from(Promise.allSettled(this.primaDelLogoutCb.map((f) => f()))).pipe(
            switchMap(() => logout$()),
          );
    return chiusura$.pipe(
      timeout(ATTESA_USCITA_MS),
      catchError((e: unknown) => {
        if (corrente && daRiprovare(e)) this.revoche.aggiungi(corrente.refreshToken);
        return of(null);
      }),
      tap(() => this.pulisci(io)),
      map(() => undefined),
    );
  }

  /** `uscito` = chi ha premuto «Esci»: la sessione salvata, se e' sua, va tolta dal telefono. */
  pulisci(uscito: string | null = null): void {
    const altraSessione =
      this.altraSessioneSalvata() && (uscito === null || this.utenteSalvato() !== uscito);
    this.token.set(null);
    this.allaChiusuraCb.forEach((f) => f({ stessoUtente: false, altraSessione }));
    if (altraSessione) return;
    void this.archivio.cancella().catch(() => undefined);
    try {
      localStorage.removeItem(CHIAVE_SESSIONE);
    } catch {
      /* archivio non disponibile: resta la sola memoria */
    }
  }

  private imposta(t: Token): void {
    this.token.set(t);
    if (this.salva(t)) return;
    // Accesso non scritto: sul telefono non deve restare la sessione di prima, forse di un altro.
    try {
      localStorage.removeItem(CHIAVE_SESSIONE);
    } catch {
      /* archivio non disponibile */
    }
  }

  private salva(t: Token): boolean {
    try {
      localStorage.setItem(CHIAVE_SESSIONE, JSON.stringify(t));
      return true;
    } catch {
      /* archivio non disponibile (navigazione privata): la sessione vale finche' l'app e' aperta */
      return false;
    }
  }

  private leggi(): Token | null {
    try {
      const grezzo = localStorage.getItem(CHIAVE_SESSIONE);
      if (!grezzo) return null;
      const t = JSON.parse(grezzo) as Partial<Token>;
      return typeof t.accessToken === 'string' && typeof t.refreshToken === 'string'
        ? { accessToken: t.accessToken, refreshToken: t.refreshToken }
        : null;
    } catch {
      return null;
    }
  }
}

/** Il server non ha risposto (o non poteva): la revoca non e' avvenuta e va ripetuta. */
function daRiprovare(e: unknown): boolean {
  if (e instanceof TimeoutError) return true;
  return (
    e instanceof HttpErrorResponse &&
    (e.status === 0 || e.status === 408 || e.status === 429 || e.status >= 500)
  );
}

/** Un dato dell'access token, letto senza verifica: la verifica la fa il server. */
function claimDaToken(token: string | undefined, nome: 'sub' | 'tenantId'): string | null {
  const corpo = token?.split('.')[1];
  if (!corpo) return null;
  try {
    const b64 = corpo.replace(/-/g, '+').replace(/_/g, '/');
    const json = atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4));
    const valore = (JSON.parse(json) as Record<string, unknown>)[nome];
    return typeof valore === 'string' && valore ? valore : null;
  } catch {
    return null;
  }
}
