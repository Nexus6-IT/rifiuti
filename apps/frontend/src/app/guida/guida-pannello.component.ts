import { NgTemplateOutlet } from '@angular/common'
import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  NgZone,
  Pipe,
  PipeTransform,
  computed,
  effect,
  inject,
  signal,
  untracked,
  viewChild,
} from '@angular/core'
import { toSignal } from '@angular/core/rxjs-interop'
import { NavigationEnd, Router } from '@angular/router'
import { SidebarModule } from 'primeng/sidebar'
import { filter, map } from 'rxjs'
import { GuidaService } from './guida.service'
import { GuidaPagina } from './modello'
import { RisultatoRicerca } from './ricerca'
import { Frammento, spezzaGrassetto } from './testo'
import { TourService } from './tour.service'

@Pipe({ name: 'grassetto', standalone: true })
export class GrassettoPipe implements PipeTransform {
  transform(testo: string): Frammento[] {
    return spezzaGrassetto(testo ?? '')
  }
}

const MESSAGGIO_ERRORE = 'La guida non è disponibile ora. Ricarica la pagina e riprova.'
const MESSAGGIO_TOUR_VUOTO = 'Gli elementi da mostrare non sono visibili ora in questa schermata.'
const DIALOGO_MODALE = '.p-dialog-mask.p-component-overlay'

/** Una scheda diversa da quella della pagina, letta nel pannello senza cambiare schermata. */
interface Scelta {
  scheda: GuidaPagina
  procedura: number | null
}

/** Pannello Aiuto: la scheda della schermata corrente, la ricerca e «Mostrami dove». */
@Component({
  selector: 'app-guida-pannello',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [SidebarModule, NgTemplateOutlet, GrassettoPipe],
  template: `
    <p-sidebar
      [visible]="guida.aperta()"
      (visibleChange)="guida.aperta.set($event)"
      position="right"
      [modal]="false"
      [dismissible]="false"
      [closeOnEscape]="false"
      (onShow)="aFuoco()"
      ariaCloseLabel="Chiudi la guida"
      styleClass="guida-drawer"
    >
      <ng-template pTemplate="header">
        <span class="guida-titolo-pannello">Aiuto</span>
      </ng-template>
      <div class="guida" data-testid="guida-pannello">
        <input
          #cerca
          type="search"
          class="guida-cerca"
          data-testid="guida-cerca"
          aria-label="Cerca nella guida"
          placeholder="Cerca nella guida"
          [value]="testo()"
          (input)="cambiaTesto($any($event.target).value)"
        />

        <p class="guida-solo-lettori" role="status" aria-live="polite" data-testid="guida-annuncio">
          {{ annuncio() }}
        </p>
        @if (avviso()) {
          <p role="alert" data-testid="guida-avviso">{{ avviso() }}</p>
        }

        @if (errore()) {
          <p role="alert" data-testid="guida-errore">{{ errore() }}</p>
        } @else if (testo().trim()) {
          <ul class="guida-risultati">
            @for (r of risultati(); track $index) {
              <li>
                <ng-container *ngTemplateOutlet="voce; context: { $implicit: r }" />
              </li>
            } @empty {
              <li>Nessun risultato.</li>
            }
          </ul>
        } @else {
          @if (scelta()) {
            <button type="button" class="guida-link" data-testid="guida-torna" (click)="torna()">
              Torna alla scheda di questa schermata
            </button>
          }
          @if (mostrata(); as s) {
            <h2 #titolo tabindex="-1" data-testid="guida-titolo">{{ s.titolo }}</h2>

            <h3>A cosa serve</h3>
            <p><ng-container *ngTemplateOutlet="forte; context: { $implicit: s.aCosaServe }" /></p>

            @if (s.comeSiArriva) {
              <h3>Come si arriva qui</h3>
              <p>
                <ng-container *ngTemplateOutlet="forte; context: { $implicit: s.comeSiArriva }" />
              </p>
            }

            <h3>Cosa vedi</h3>
            <dl>
              @for (c of s.cosaVedi; track $index) {
                <dt>{{ c.nome }}</dt>
                <dd><ng-container *ngTemplateOutlet="forte; context: { $implicit: c.testo }" /></dd>
              }
            </dl>

            @if (s.comeSiFa.length) {
              <h3>Come si fa</h3>
              @for (p of s.comeSiFa; track p.titolo; let i = $index) {
                <details
                  class="guida-procedura"
                  data-testid="guida-procedura"
                  [open]="proceduraAperta() === i"
                >
                  <summary>{{ p.titolo }}</summary>
                  <ol>
                    @for (passo of p.passi; track $index) {
                      <li>
                        <ng-container *ngTemplateOutlet="forte; context: { $implicit: passo }" />
                      </li>
                    }
                  </ol>
                  @if (p.risultato) {
                    <p>
                      <ng-container
                        *ngTemplateOutlet="forte; context: { $implicit: p.risultato }"
                      />
                    </p>
                  }
                </details>
              }
            }

            @if (s.parole?.length) {
              <h3>Parole usate</h3>
              <dl>
                @for (w of s.parole; track w.termine) {
                  <dt>{{ w.termine }}</dt>
                  <dd>
                    <ng-container
                      *ngTemplateOutlet="forte; context: { $implicit: w.significato }"
                    />
                  </dd>
                }
              </dl>
            }

            @if (s.attenzione?.length) {
              <h3>Attenzione</h3>
              <ul>
                @for (a of s.attenzione; track $index) {
                  <li><ng-container *ngTemplateOutlet="forte; context: { $implicit: a }" /></li>
                }
              </ul>
            }

            @if (collegate().length) {
              <h3>Schede collegate</h3>
              <ul class="guida-risultati">
                @for (c of collegate(); track c.rotta) {
                  <li>
                    <button
                      type="button"
                      class="guida-link"
                      data-testid="guida-collegata"
                      (click)="mostra(c.rotta)"
                    >
                      {{ c.titolo }}
                    </button>
                  </li>
                }
              </ul>
            }

            @if (scelta()) {
              @if (navigabile(s.rotta)) {
                <button
                  type="button"
                  class="guida-mostrami"
                  data-testid="guida-vai"
                  [disabled]="dialogoAperto()"
                  (click)="vaiAllaSchermata()"
                >
                  Vai alla schermata
                </button>
                @if (dialogoAperto()) {
                  <p data-testid="guida-dialogo-nota">
                    Chiudi prima la finestra aperta, per non perdere quello che hai scritto.
                  </p>
                }
              }
            } @else if (s.tour?.length) {
              <button
                type="button"
                class="guida-mostrami"
                data-testid="guida-mostrami"
                (click)="mostrami(s)"
              >
                Mostrami dove
              </button>
            }
          } @else if (caricata()) {
            <p data-testid="guida-senza-scheda">Questa schermata non ha ancora una scheda.</p>
            <ul class="guida-risultati">
              @for (e of elenco(); track e.rotta) {
                <li><ng-container *ngTemplateOutlet="voce; context: { $implicit: e }" /></li>
              }
            </ul>
          }
        }
      </div>
    </p-sidebar>

    <ng-template #voce let-r>
      <button type="button" class="guida-link" data-testid="guida-risultato" (click)="scegli(r)">
        {{ r.titolo }}
        @if (r.procedura) {
          <span>: {{ r.procedura.titolo }}</span>
        }
      </button>
    </ng-template>

    <!-- **x** diventa <strong>, senza markup grezzo. -->
    <ng-template #forte let-testo>
      @for (f of testo | grassetto; track $index) {
        @if (f.forte) {
          <strong>{{ f.testo }}</strong>
        } @else {
          {{ f.testo }}
        }
      }
    </ng-template>
  `,
})
export class GuidaPannelloComponent {
  protected readonly guida = inject(GuidaService)
  private readonly tour = inject(TourService)
  private readonly router = inject(Router)
  private readonly zona = inject(NgZone)

  /** La scheda della schermata corrente. */
  protected readonly scheda = signal<GuidaPagina | null>(null)
  protected readonly scelta = signal<Scelta | null>(null)
  protected readonly mostrata = computed(() => this.scelta()?.scheda ?? this.scheda())
  protected readonly proceduraAperta = computed(() => {
    const scelta = this.scelta()
    return scelta ? scelta.procedura : this.guida.proceduraRichiesta()
  })
  protected readonly caricata = signal(false)
  protected readonly elenco = signal<RisultatoRicerca[]>([])
  protected readonly collegate = computed(() =>
    // `elenco` e' gia' filtrato: si collegano solo le schede che l'utente puo' vedere.
    (this.mostrata()?.collegate ?? []).flatMap(rotta => {
      const titolo = this.elenco().find(e => e.rotta === rotta)?.titolo
      return titolo ? [{ rotta, titolo }] : []
    })
  )
  protected readonly testo = signal('')
  protected readonly risultati = signal<RisultatoRicerca[]>([])
  private readonly cercato = signal(false)
  protected readonly annuncio = computed(() => {
    if (!this.cercato()) return ''
    const n = this.risultati().length
    if (!n) return 'Nessun risultato.'
    return n === 1 ? '1 risultato.' : `${n} risultati.`
  })
  protected readonly errore = signal<string | null>(null)
  protected readonly avviso = signal<string | null>(null)
  protected readonly dialogoAperto = signal(false)

  private readonly url = toSignal(
    this.router.events.pipe(
      filter((e): e is NavigationEnd => e instanceof NavigationEnd),
      map(e => e.urlAfterRedirects)
    ),
    { initialValue: this.router.url }
  )
  private readonly campo = viewChild<ElementRef<HTMLInputElement>>('cerca')
  private readonly titolo = viewChild<ElementRef<HTMLElement>>('titolo')
  private contaCaricamenti = 0
  private contaRicerche = 0
  private partenza: HTMLElement | null = null
  private osservatore: MutationObserver | null = null

  /**
   * In cattura su `document`, solo a pannello aperto: Esc chiude la guida e non arriva ai
   * dialog sottostanti (che altrimenti perderebbero il modulo compilato).
   */
  private readonly esc = (e: KeyboardEvent) => {
    if (e.key !== 'Escape') return
    e.preventDefault()
    e.stopImmediatePropagation()
    this.guida.chiudi()
  }

  constructor() {
    inject(DestroyRef).onDestroy(() => this.sgancia())

    effect(
      () => {
        const aperta = this.guida.aperta()
        untracked(() => (aperta ? this.aggancia() : this.rilascia()))
      },
      { allowSignalWrites: true }
    )

    // A ogni apertura e a ogni cambio di URL mentre e' aperto.
    effect(
      () => {
        const aperta = this.guida.aperta()
        const url = this.url()
        this.guida.moduli()
        untracked(() => {
          this.scelta.set(null)
          if (aperta) {
            void this.carica(url)
            return
          }
          this.scheda.set(null)
          this.caricata.set(false)
          this.avviso.set(null)
          this.guida.proceduraRichiesta.set(null)
          this.azzeraRicerca()
        })
      },
      { allowSignalWrites: true }
    )

    // La procedura chiesta per la pagina («Vai alla schermata») si porta in vista a scheda pronta.
    effect(() => {
      const procedura = this.guida.proceduraRichiesta()
      if (procedura === null || !this.scheda()) return
      untracked(() => {
        if (!this.scelta()) this.dallInizio(procedura)
      })
    })
  }

  /** Le rotte con un parametro e il guscio non sono una destinazione. */
  protected navigabile(rotta: string): boolean {
    return rotta.startsWith('/') && !rotta.includes(':')
  }

  protected aFuoco(): void {
    // Il contenuto del pannello esiste dal giro successivo.
    setTimeout(() => this.campo()?.nativeElement.focus())
  }

  protected async cambiaTesto(valore: string): Promise<void> {
    this.testo.set(valore)
    this.avviso.set(null)
    const mia = ++this.contaRicerche
    if (!valore.trim()) {
      this.risultati.set([])
      this.cercato.set(false)
      // A scheda non caricata sotto non c'e' niente da mostrare: si riprova a caricarla.
      if (this.caricata()) this.errore.set(null)
      else void this.carica(this.url())
      return
    }
    try {
      const trovati = await this.guida.cerca(valore)
      if (mia !== this.contaRicerche) return
      this.errore.set(null)
      this.risultati.set(trovati)
      this.cercato.set(true)
    } catch {
      if (mia === this.contaRicerche) this.errore.set(MESSAGGIO_ERRORE)
    }
  }

  protected async scegli(r: RisultatoRicerca): Promise<void> {
    await this.mostra(r.rotta, r.procedura?.indice)
  }

  protected async mostra(rotta: string, procedura?: number): Promise<void> {
    let scheda: GuidaPagina | null
    try {
      scheda = await this.guida.schedaDiRotta(rotta)
    } catch {
      this.errore.set(MESSAGGIO_ERRORE)
      return
    }
    if (!scheda || !this.guida.aperta()) return
    this.azzeraRicerca()
    this.avviso.set(null)
    if (scheda.rotta === this.scheda()?.rotta) {
      this.scelta.set(null)
      this.guida.proceduraRichiesta.set(procedura ?? null)
    } else {
      this.scelta.set({ scheda, procedura: procedura ?? null })
    }
    this.dallInizio(procedura)
  }

  protected torna(): void {
    this.scelta.set(null)
    this.dallInizio()
  }

  /**
   * Il pulsante premuto sparisce con la scheda vecchia: si riparte dal titolo di quella nuova, o
   * dalla procedura scelta, portata in vista.
   */
  private dallInizio(procedura?: number): void {
    setTimeout(() => {
      const titolo = this.titolo()?.nativeElement
      const contenuto = titolo?.closest('.p-sidebar-content')
      const scelta =
        procedura === undefined
          ? undefined
          : contenuto?.querySelectorAll<HTMLElement>('.guida-procedura')[procedura]
      if (scelta) {
        scelta.querySelector('summary')?.focus({ preventScroll: true })
        scelta.scrollIntoView({ block: 'start' })
        return
      }
      contenuto?.scrollTo({ top: 0 })
      titolo?.focus({ preventScroll: true })
    })
  }

  protected async vaiAllaSchermata(): Promise<void> {
    const scelta = this.scelta()
    if (!scelta || document.querySelector(DIALOGO_MODALE)) return
    const { rotta } = scelta.scheda
    const riuscita = await this.router.navigateByUrl(rotta)
    // Un guard puo' fermare o reindirizzare: la procedura vale solo sulla pagina chiesta.
    if (riuscita && this.router.url.split(/[?#]/)[0] === rotta && scelta.procedura !== null) {
      this.guida.apriSu(scelta.procedura)
    }
  }

  protected async mostrami(s: GuidaPagina): Promise<void> {
    if (!s.tour?.length) return
    this.avviso.set(null)
    this.guida.aperta.set(false)
    let messaggio: string
    try {
      if ((await this.tour.avvia(s.tour)) !== 'vuoto') return
      messaggio = MESSAGGIO_TOUR_VUOTO
    } catch {
      messaggio = MESSAGGIO_ERRORE
    }
    this.guida.aperta.set(true)
    this.avviso.set(messaggio)
  }

  private azzeraRicerca(): void {
    this.contaRicerche++
    this.testo.set('')
    this.risultati.set([])
    this.cercato.set(false)
  }

  private aggancia(): void {
    if (this.osservatore) return
    const attivo = document.activeElement
    this.partenza = attivo instanceof HTMLElement ? attivo : null
    document.addEventListener('keydown', this.esc, true)
    const controlla = () => {
      const aperto = !!document.querySelector(DIALOGO_MODALE)
      if (aperto !== this.dialogoAperto()) this.zona.run(() => this.dialogoAperto.set(aperto))
    }
    // Fuori dalla zona: dentro, ogni mutazione farebbe ripartire Angular, e una pagina che ricrea
    // nodi a ogni giro (registro, archivio anni) andrebbe in ciclo fino a bloccare il browser.
    this.osservatore = this.zona.runOutsideAngular(() => {
      const osservatore = new MutationObserver(controlla)
      osservatore.observe(document.body, {
        subtree: true,
        childList: true,
        attributes: true,
        attributeFilter: ['class'],
      })
      return osservatore
    })
    controlla()
  }

  /** Alla chiusura il cursore torna dov'era, se non e' gia' andato altrove. */
  private rilascia(): void {
    if (!this.osservatore) return
    const attivo = document.activeElement
    const nelPannello = !attivo || attivo === document.body || !!attivo.closest('.guida-drawer')
    if (nelPannello && this.partenza?.isConnected) this.partenza.focus()
    this.sgancia()
  }

  private sgancia(): void {
    document.removeEventListener('keydown', this.esc, true)
    this.osservatore?.disconnect()
    this.osservatore = null
    this.partenza = null
  }

  private async carica(url: string): Promise<void> {
    const mia = ++this.contaCaricamenti
    let scheda: GuidaPagina | null
    let elenco: RisultatoRicerca[]
    try {
      ;[scheda, elenco] = await Promise.all([this.guida.schedaPer(url), this.guida.cerca('')])
    } catch {
      if (mia !== this.contaCaricamenti) return
      this.scheda.set(null)
      this.caricata.set(false)
      this.errore.set(MESSAGGIO_ERRORE)
      return
    }
    if (mia !== this.contaCaricamenti) return
    this.errore.set(null)
    this.elenco.set(elenco)
    this.scheda.set(scheda)
    this.caricata.set(true)
    if (scheda) this.guida.segnaVista(scheda)
  }
}
