import { Injectable, InjectionToken, inject, signal } from '@angular/core'
import { HttpClient, HttpErrorResponse } from '@angular/common/http'
import { Observable, catchError, firstValueFrom, of } from 'rxjs'
import { environment } from '../../../environments/environment'

/** Percorso e ambito del service worker d'ufficio (solo push, nessuna cache). */
export const SW_UFFICIO = '/sw-ufficio.js'

/** Dove ricordare l'endpoint di questo dispositivo, per toglierlo dal server prima del logout. */
export const CHIAVE_ENDPOINT_UFFICIO = 'wasteflow.push.ufficio.endpoint'

export type PermessoNotifiche = 'default' | 'granted' | 'denied'

/**
 * Cio' che serve dal browser per le notifiche, dietro un'interfaccia: i test non toccano il
 * service worker vero (stessa idea di `PortaPush` dell'app campo).
 */
export interface PortaPushUfficio {
  supportato(): boolean
  /** iPhone/iPad con l'app aperta nel browser: le notifiche richiedono l'installazione sulla Home. */
  richiedeInstallazione(): boolean
  permesso(): PermessoNotifiche
  /** Deve partire da un tocco dell'utente. */
  chiediPermesso(): Promise<PermessoNotifiche>
  /** Registra il worker d'ufficio (idempotente). */
  registra(): Promise<void>
  endpointAttuale(): Promise<string | null>
  sottoscrivi(chiavePubblica: string): Promise<string>
  annullaLocale(): Promise<void>
}

function daBase64Url(valore: string): Uint8Array {
  const b64 =
    valore.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (valore.length % 4)) % 4)
  const bin = atob(b64)
  const out = new Uint8Array(new ArrayBuffer(bin.length))
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

/**
 * Ambito DEDICATO del worker d'ufficio: non coincide con nessuna pagina (il worker non intercetta
 * nulla, serve solo al push) e quindi non e' mai quello che `navigator.serviceWorker.ready` da' alla
 * pagina, ne' a `/` ne' all'app campo sotto `/campo/` (il worker campo ha il suo ambito).
 */
export const SCOPE_SW_UFFICIO = '/sw-ufficio/'

async function registrazione(): Promise<ServiceWorkerRegistration> {
  const reg =
    (await navigator.serviceWorker.getRegistration(SCOPE_SW_UFFICIO)) ??
    (await navigator.serviceWorker.register(SW_UFFICIO, { scope: SCOPE_SW_UFFICIO }))
  if (reg.active) return reg
  const lavoratore = reg.installing ?? reg.waiting
  if (!lavoratore) return reg
  await new Promise<void>(resolve => {
    lavoratore.addEventListener('statechange', () => {
      if (lavoratore.state === 'activated') resolve()
    })
    if (lavoratore.state === 'activated') resolve()
  })
  return reg
}

export const portaPushUfficioBrowser: PortaPushUfficio = {
  supportato() {
    return (
      typeof window !== 'undefined' &&
      'serviceWorker' in navigator &&
      'PushManager' in window &&
      'Notification' in window
    )
  },
  richiedeInstallazione() {
    const ios = /iPad|iPhone|iPod/.test(navigator.userAgent)
    const installata =
      (navigator as unknown as { standalone?: boolean }).standalone === true ||
      window.matchMedia?.('(display-mode: standalone)').matches === true
    return ios && !installata
  },
  permesso() {
    return 'Notification' in window ? Notification.permission : 'denied'
  },
  chiediPermesso() {
    return Notification.requestPermission()
  },
  async registra() {
    await registrazione()
  },
  async endpointAttuale() {
    const reg = await registrazione()
    return (await reg.pushManager.getSubscription())?.endpoint ?? null
  },
  async sottoscrivi(chiavePubblica) {
    const reg = await registrazione()
    const esistente = await reg.pushManager.getSubscription()
    if (esistente) return esistente.endpoint
    const nuova = await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: daBase64Url(chiavePubblica),
    })
    return nuova.endpoint
  },
  async annullaLocale() {
    const reg = await navigator.serviceWorker.getRegistration(SCOPE_SW_UFFICIO)
    await (await reg?.pushManager.getSubscription())?.unsubscribe()
  },
}

export const PORTA_PUSH_UFFICIO = new InjectionToken<PortaPushUfficio>('PORTA_PUSH_UFFICIO', {
  providedIn: 'root',
  factory: () => portaPushUfficioBrowser,
})

/**
 * Stato degli avvisi sul telefono dell'amministratore:
 *  - `non-supportato`: il browser non ha service worker/push;
 *  - `installare`: iPhone con l'app nel browser (serve «Aggiungi a Home»);
 *  - `non-disponibile`: il server non ha le chiavi VAPID o l'azienda non ha il modulo campo;
 *  - `negato`: l'utente ha rifiutato il permesso nel browser;
 *  - `spento` / `acceso`: permesso e sottoscrizione.
 */
export type StatoAvvisiTelefono =
  | 'sconosciuto'
  | 'non-supportato'
  | 'installare'
  | 'non-disponibile'
  | 'negato'
  | 'spento'
  | 'acceso'

export interface PreferenzeAvvisi {
  giroModificato: boolean
  avvisiUfficio: boolean
}

interface ConfigurazionePush {
  disponibile: boolean
  chiavePubblica: string | null
}

/**
 * Avvisi push dell'amministratore sul telefono (P8). Riusa le rotte `/push/*` di P7 col canale
 * `ufficio`: il server avvisa solo gli ADMIN con l'avviso acceso e il push non porta dati.
 */
@Injectable({ providedIn: 'root' })
export class PushUfficioService {
  private readonly http = inject(HttpClient)
  private readonly porta = inject(PORTA_PUSH_UFFICIO)
  private readonly base = `${environment.apiUrl}/push`

  readonly stato = signal<StatoAvvisiTelefono>('sconosciuto')
  readonly occupato = signal(false)

  /** Rilegge lo stato del dispositivo e del server. */
  async aggiorna(): Promise<StatoAvvisiTelefono> {
    const stato = await this.calcolaStato()
    this.stato.set(stato)
    return stato
  }

  private async calcolaStato(): Promise<StatoAvvisiTelefono> {
    if (!this.porta.supportato()) {
      return this.porta.richiedeInstallazione() ? 'installare' : 'non-supportato'
    }
    if (this.porta.permesso() === 'denied') return 'negato'
    try {
      const cfg = await firstValueFrom(
        this.http.get<ConfigurazionePush>(`${this.base}/configurazione`)
      )
      if (!cfg.disponibile) return 'non-disponibile'
    } catch {
      return 'non-disponibile'
    }
    if (this.porta.permesso() !== 'granted') return 'spento'
    return (await this.porta.endpointAttuale().catch(() => null)) ? 'acceso' : 'spento'
  }

  /** Da un tocco dell'utente: permesso, sottoscrizione, registrazione sul server. */
  async attiva(): Promise<StatoAvvisiTelefono> {
    this.occupato.set(true)
    try {
      if (!this.porta.supportato()) return this.imposta(await this.calcolaStato())
      const cfg = await firstValueFrom(
        this.http.get<ConfigurazionePush>(`${this.base}/configurazione`)
      )
      if (!cfg.disponibile || !cfg.chiavePubblica) return this.imposta('non-disponibile')
      const permesso = await this.porta.chiediPermesso()
      if (permesso !== 'granted') return this.imposta(permesso === 'denied' ? 'negato' : 'spento')
      await this.porta.registra()
      const endpoint = await this.porta.sottoscrivi(cfg.chiavePubblica)
      await firstValueFrom(
        this.http.put<void>(`${this.base}/sottoscrizione`, { endpoint, canale: 'ufficio' })
      )
      this.ricordaEndpoint(endpoint)
      return this.imposta('acceso')
    } catch (err) {
      // 409: il telefono e' gia' legato a un altro utente; 503: push spento sul server.
      const status = err instanceof HttpErrorResponse ? err.status : 0
      if (status === 503) return this.imposta('non-disponibile')
      throw err
    } finally {
      this.occupato.set(false)
    }
  }

  /** Toglie il dispositivo dagli avvisi (server e browser). */
  async disattiva(): Promise<StatoAvvisiTelefono> {
    this.occupato.set(true)
    try {
      const endpoint =
        (await this.porta.endpointAttuale().catch(() => null)) ?? this.endpointRicordato()
      if (endpoint) {
        await firstValueFrom(
          this.http.post<void>(`${this.base}/sottoscrizione/annulla`, { endpoint })
        )
      }
      await this.porta.annullaLocale().catch(() => undefined)
      this.dimenticaEndpoint()
      return this.imposta('spento')
    } finally {
      this.occupato.set(false)
    }
  }

  preferenze(): Observable<PreferenzeAvvisi> {
    return this.http.get<PreferenzeAvvisi>(`${this.base}/preferenze`)
  }

  impostaAvvisiUfficio(valore: boolean): Observable<PreferenzeAvvisi> {
    return this.http.put<PreferenzeAvvisi>(`${this.base}/preferenze`, { avvisiUfficio: valore })
  }

  /**
   * Da chiamare PRIMA della chiusura della sessione (serve ancora il token): toglie questo telefono
   * dal server, cosi' il collega che accede dallo stesso telefono non trova un 409. Sincrono quando
   * il dispositivo non e' sottoscritto; non fallisce mai.
   */
  rimuoviPrimaDelLogout(): Observable<unknown> {
    const endpoint = this.endpointRicordato()
    if (!endpoint) return of(null)
    this.dimenticaEndpoint()
    void this.porta.annullaLocale().catch(() => undefined)
    return this.http
      .post<void>(`${this.base}/sottoscrizione/annulla`, { endpoint })
      .pipe(catchError(() => of(null)))
  }

  private imposta(stato: StatoAvvisiTelefono): StatoAvvisiTelefono {
    this.stato.set(stato)
    return stato
  }

  private ricordaEndpoint(endpoint: string): void {
    try {
      localStorage.setItem(CHIAVE_ENDPOINT_UFFICIO, endpoint)
    } catch {
      /* archivio non disponibile: il logout non potra' togliere il telefono dal server */
    }
  }

  private endpointRicordato(): string | null {
    try {
      return localStorage.getItem(CHIAVE_ENDPOINT_UFFICIO)
    } catch {
      return null
    }
  }

  private dimenticaEndpoint(): void {
    try {
      localStorage.removeItem(CHIAVE_ENDPOINT_UFFICIO)
    } catch {
      /* niente da fare */
    }
  }
}
