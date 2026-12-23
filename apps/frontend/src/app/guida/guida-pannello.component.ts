import { NgTemplateOutlet } from '@angular/common'
import {
  ChangeDetectionStrategy,
  Component,
  Pipe,
  PipeTransform,
  effect,
  inject,
  signal,
  untracked,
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
      [closeOnEscape]="true"
      ariaCloseLabel="Chiudi la guida"
      styleClass="guida-drawer"
    >
      <ng-template pTemplate="header">
        <span class="guida-titolo-pannello">Aiuto</span>
      </ng-template>
      <div class="guida" data-testid="guida-pannello">
        <input
          type="search"
          class="guida-cerca"
          data-testid="guida-cerca"
          aria-label="Cerca nella guida"
          placeholder="Cerca nella guida"
          [value]="testo()"
          (input)="cambiaTesto($any($event.target).value)"
        />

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
          @if (scheda(); as s) {
            <h2 data-testid="guida-titolo">{{ s.titolo }}</h2>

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
                  [open]="procedura() === i"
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
                      (click)="vaiA(c.rotta)"
                    >
                      {{ c.titolo }}
                    </button>
                  </li>
                }
              </ul>
            }

            @if (s.tour?.length) {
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
      <button
        type="button"
        class="guida-link"
        data-testid="guida-risultato"
        [disabled]="!navigabile(r.rotta)"
        (click)="scegli(r)"
      >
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

  protected readonly scheda = signal<GuidaPagina | null>(null)
  protected readonly caricata = signal(false)
  protected readonly elenco = signal<RisultatoRicerca[]>([])
  protected readonly collegate = signal<{ rotta: string; titolo: string }[]>([])
  protected readonly testo = signal('')
  protected readonly risultati = signal<RisultatoRicerca[]>([])
  protected readonly procedura = signal<number | null>(null)
  protected readonly errore = signal<string | null>(null)

  private readonly url = toSignal(
    this.router.events.pipe(
      filter((e): e is NavigationEnd => e instanceof NavigationEnd),
      map(e => e.urlAfterRedirects)
    ),
    { initialValue: this.router.url }
  )
  private contaCaricamenti = 0
  private contaRicerche = 0

  constructor() {
    // A ogni apertura e a ogni cambio di URL mentre e' aperto.
    effect(
      () => {
        const aperta = this.guida.aperta()
        const url = this.url()
        untracked(() => {
          if (aperta) {
            void this.carica(url)
            return
          }
          this.guida.proceduraRichiesta.set(null)
          this.scheda.set(null)
          this.caricata.set(false)
          this.azzeraRicerca()
        })
      },
      { allowSignalWrites: true }
    )

    // La procedura richiesta si apre quando la scheda e' pronta o cambia la richiesta.
    effect(
      () => {
        this.scheda()
        this.procedura.set(this.guida.proceduraRichiesta())
      },
      { allowSignalWrites: true }
    )
  }

  /** Le rotte con un parametro e il guscio non si possono aprire da un elenco. */
  protected navigabile(rotta: string): boolean {
    return rotta.startsWith('/') && !rotta.includes(':')
  }

  protected async cambiaTesto(valore: string): Promise<void> {
    this.testo.set(valore)
    const mia = ++this.contaRicerche
    if (!valore.trim()) {
      this.risultati.set([])
      return
    }
    try {
      const trovati = await this.guida.cerca(valore)
      if (mia !== this.contaRicerche) return
      this.errore.set(null)
      this.risultati.set(trovati)
    } catch {
      if (mia === this.contaRicerche) this.errore.set(MESSAGGIO_ERRORE)
    }
  }

  protected async scegli(r: RisultatoRicerca): Promise<void> {
    if (!this.navigabile(r.rotta)) return
    this.azzeraRicerca()
    this.guida.proceduraRichiesta.set(null)
    if (this.url().split(/[?#]/)[0] !== r.rotta) await this.router.navigateByUrl(r.rotta)
    this.guida.apriSu(r.procedura?.indice)
  }

  protected async vaiA(rotta: string): Promise<void> {
    this.guida.proceduraRichiesta.set(null)
    await this.router.navigateByUrl(rotta)
  }

  protected async mostrami(s: GuidaPagina): Promise<void> {
    if (!s.tour?.length) return
    this.guida.aperta.set(false)
    await this.tour.avvia(s.tour)
  }

  private azzeraRicerca(): void {
    this.contaRicerche++
    this.testo.set('')
    this.risultati.set([])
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
      this.errore.set(MESSAGGIO_ERRORE)
      return
    }
    if (mia !== this.contaCaricamenti) return
    this.errore.set(null)
    this.elenco.set(elenco)
    this.scheda.set(scheda)
    // `elenco` e' gia' filtrato: si collegano solo le schede che l'utente puo' vedere.
    this.collegate.set(
      (scheda?.collegate ?? []).flatMap(rotta => {
        const titolo = elenco.find(e => e.rotta === rotta)?.titolo
        return titolo && this.navigabile(rotta) ? [{ rotta, titolo }] : []
      })
    )
    this.caricata.set(true)
    if (scheda) this.guida.stato().segnaVista(scheda.rotta, scheda.versione)
  }
}
