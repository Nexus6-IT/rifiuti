import { Injectable, InjectionToken, NgZone, inject, signal } from '@angular/core'
import {
  ActivatedRouteSnapshot,
  GuardsCheckEnd,
  NavigationError,
  NavigationStart,
  Router,
} from '@angular/router'
import { RICARICA_PAGINA } from './ricarica-pagina'
import { ScrittureInVolo } from './scritture-in-volo'

/**
 * Dopo un tentativo automatico, per quanto tempo lo stesso indirizzo non si ricarica piu' da solo.
 * Deve restare ben oltre i 120 s dopo cui webpack rinuncia a un file appeso (`chunkLoadTimeout`):
 * altrimenti ogni errore troverebbe la finestra scaduta e la pagina si ricaricherebbe senza fine.
 */
export const FINESTRA_TENTATIVO_MS = 10 * 60_000

const CHIAVE_TENTATIVI = 'wasteflow.pagina-non-caricata'

/** Il server serve la pagina adesso? Senza, ricaricare porterebbe sulla pagina d'errore del browser. */
export const SERVER_RAGGIUNGIBILE = new InjectionToken<() => Promise<boolean>>(
  'SERVER_RAGGIUNGIBILE',
  {
    providedIn: 'root',
    factory: () => () =>
      fetch('/', { method: 'HEAD', cache: 'no-store', signal: AbortSignal.timeout(5000) }).then(
        r => r.ok,
        () => false
      ),
  }
)

/** L'errore originale: zone.js avvolge quelli delle promesse non gestite. */
const originale = (errore: unknown): unknown =>
  (errore as { rejection?: unknown } | null)?.rejection ?? errore

/** Un pezzo del programma non scaricato: tolto da un deploy, o rete caduta. Webpack e import() nativo. */
export function pezzoNonCaricato(errore: unknown): boolean {
  const e = originale(errore) as { name?: string; message?: string } | null
  return (
    e?.name === 'ChunkLoadError' ||
    /Loading (CSS )?chunk .+ failed|dynamically imported module|Importing a module script failed/i.test(
      e?.message ?? ''
    )
  )
}

/** Cosa ricaricare quando l'utente lo chiede: `indirizzo`, o la pagina attuale se manca. */
export interface RichiestaRicarica {
  indirizzo?: string
  /** Falso se sotto non c'e' ancora nessuna pagina: non c'e' dove restare. */
  puoRestare: boolean
}

@Injectable({ providedIn: 'root' })
export class PaginaNonCaricataService {
  private readonly zona = inject(NgZone)
  readonly richiesta = signal<RichiestaRicarica | null>(null)
  private readonly dellaNavigazione = new WeakSet<object>()

  /** Il router ha gia' preso in carico l'errore, che arrivera' anche al gestore globale. */
  prendiInCarico(errore: unknown): void {
    this.dellaNavigazione.add(errore as object)
  }

  /** Dal gestore globale: un pezzo chiesto fuori dalla navigazione. Mai una ricarica da soli. */
  segnala(errore: unknown): void {
    if (!this.dellaNavigazione.has(originale(errore) as object)) this.mostra({ puoRestare: true })
  }

  mostra(richiesta: RichiestaRicarica): void {
    // Il gestore globale degli errori gira fuori dalla zona: il messaggio non si vedrebbe.
    this.zona.run(() => this.richiesta.set(richiesta))
  }
}

/**
 * Falso se per l'indirizzo c'e' gia' stato un tentativo da poco, o se non si puo' leggere o segnare.
 * Con `segna` il tentativo si registra: solo quando si ricarica davvero.
 */
function primoTentativo(indirizzo: string, segna = false): boolean {
  // Il frammento puo' portare i token del login: non si salva.
  const chiave = indirizzo.split('#')[0]
  const adesso = Date.now()
  try {
    const salvati: Record<string, number> = JSON.parse(
      sessionStorage.getItem(CHIAVE_TENTATIVI) ?? '{}'
    )
    const recenti = Object.fromEntries(
      Object.entries(salvati).filter(([, quando]) => adesso - quando < FINESTRA_TENTATIVO_MS)
    )
    if (chiave in recenti) return false
    if (segna) {
      sessionStorage.setItem(CHIAVE_TENTATIVI, JSON.stringify({ ...recenti, [chiave]: adesso }))
    }
    return true
  } catch {
    return false
  }
}

const chiedeConferma = (rotta: ActivatedRouteSnapshot): boolean =>
  !!rotta.routeConfig?.canDeactivate?.length || rotta.children.some(chiedeConferma)

/**
 * Dopo un deploy i pezzi vecchi non ci sono piu': la pagina di arrivo si apre con un caricamento
 * completo, che prende la versione nuova. Una volta per indirizzo, poi decide l'utente. Va chiamata
 * all'avvio, prima della prima navigazione.
 *
 * Il router scarica le pagine dopo i guard, ma i gruppi di rotte (`loadChildren`) prima: in quel caso,
 * se la pagina attuale ha una conferma di uscita, l'utente non ha ancora risposto e si chiede.
 */
export function seguiPagineNonCaricate(): void {
  const router = inject(Router)
  const avviso = inject(PaginaNonCaricataService)
  const ricarica = inject(RICARICA_PAGINA)
  const raggiungibile = inject(SERVER_RAGGIUNGIBILE)
  const scritture = inject(ScrittureInVolo)
  let corrente = 0
  let uscitaConfermata = false

  router.events.subscribe(evento => {
    if (evento instanceof NavigationStart) {
      corrente = evento.id
      uscitaConfermata = false
    } else if (evento instanceof GuardsCheckEnd) {
      uscitaConfermata = evento.shouldActivate
    } else if (evento instanceof NavigationError && pezzoNonCaricato(evento.error)) {
      avviso.prendiInCarico(evento.error)
      void apri(evento)
    }
  })

  async function apri({ id, url }: NavigationError): Promise<void> {
    const richiesta = { indirizzo: url, puoRestare: router.navigated }
    // Anche i dati passati alla pagina di arrivo (precompilati) si perdono con un caricamento.
    const daChiedere =
      !!router.getCurrentNavigation()?.extras.state ||
      (!uscitaConfermata && chiedeConferma(router.routerState.snapshot.root))
    if (daChiedere || !primoTentativo(url)) return avviso.mostra(richiesta)
    let risponde = false
    try {
      risponde = await raggiungibile()
    } catch {
      // Safari prima della 16 non ha `AbortSignal.timeout`: non si sa, quindi decide l'utente.
    }
    if (corrente !== id) return // Intanto l'utente e' andato altrove.
    // Una scrittura non conclusa andrebbe persa ricaricando: decide l'utente.
    if (!risponde || scritture.quante > 0 || !primoTentativo(url, true)) {
      return avviso.mostra(richiesta)
    }
    // Il router ha gia' riportato la barra all'indirizzo di prima, quindi si va davvero altrove.
    ricarica(url)
  }
}
