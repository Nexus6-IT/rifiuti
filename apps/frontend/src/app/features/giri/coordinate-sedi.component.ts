/**
 * Coordinate delle unità locali: elenco delle sedi col punto da sistemare (o tutte), punto sulla
 * mappa trascinabile oppure scritto nei due campi (virgola decimale), salvataggio manuale o
 * ricalcolo dall'indirizzo. Con `?sede=` (da «Zone e depositi») si apre su quella sede.
 */
import { CommonModule } from '@angular/common'
import {
  ChangeDetectorRef,
  Component,
  ElementRef,
  OnInit,
  computed,
  inject,
  signal,
} from '@angular/core'
import { ActivatedRoute } from '@angular/router'
import { ConfirmationService } from 'primeng/api'
import { ButtonModule } from 'primeng/button'
import { ConfirmDialogModule } from 'primeng/confirmdialog'
import { TableModule } from 'primeng/table'
import { Subscription } from 'rxjs'
import { AuthService } from '../../core/services/auth.service'
import { ToastService } from '../../core/services/toast.service'
import { formatNumero, leggiNumero } from '../../shared/utils/numero-modificabile'
import { chiediConferma } from '../clienti/tabelle/tabella-comune'
import { puoCreareFir } from '../fir/fir-permissions'
import { messaggioErroreRitiri } from '../ritiri/ritiri.model'
import { STILI_RITIRI } from '../ritiri/ritiri-stili'
import {
  FiltroCoordinate,
  ImpostazioniGiriService,
  SedeCoordinate,
} from './impostazioni-giri.service'
import { MappaGiriComponent } from './mappa-giri.component'
import { PuntoMappa } from './mappa-giri.tipi'

const CENTRO_ITALIA = { lat: 41.9, lon: 12.5 }
/** Gli stessi limiti del backend: fuori dall'Italia il punto è di sicuro sbagliato. */
const LIMITI_ITALIA = { Latitudine: [35.4, 47.1], Longitudine: [6.6, 18.6] } as const
const ETICHETTA_ORIGINE = {
  CENTRO_COMUNE: 'Centro del comune',
  GEOCODIFICA: 'Geocodificata',
  MANUALE: 'Manuale',
} as const

export function etichettaOrigine(s: SedeCoordinate): string {
  if (s.daConfermare) return 'Indirizzo cambiato: conferma il punto'
  if (s.latitudine === null || s.longitudine === null || !s.origine) return 'Mancante'
  return ETICHETTA_ORIGINE[s.origine]
}

const sei = (n: number): number => Math.round(n * 1e6) / 1e6
const testoCoordinata = (n: number | null): string =>
  n === null ? '' : formatNumero(sei(n).toFixed(6))

/** Il testo del campo → gradi con 6 decimali, o il motivo del rifiuto. */
function leggiCoordinata(
  testo: string,
  nome: 'Latitudine' | 'Longitudine'
): { valore: number | null; errore: string | null } {
  const { valore, errore } = leggiNumero(testo)
  if (errore) return { valore: null, errore: `${nome}: ${errore}` }
  if (valore === null) return { valore: null, errore: null }
  const n = Number(valore)
  const [minimo, massimo] = LIMITI_ITALIA[nome]
  if (n < minimo || n > massimo) {
    const intervallo = `${formatNumero(String(minimo))} e ${formatNumero(String(massimo))}`
    return {
      valore: null,
      errore: `La ${nome.toLowerCase()} deve essere un numero fra ${intervallo} (Italia).`,
    }
  }
  return { valore: sei(n), errore: null }
}

@Component({
  selector: 'app-coordinate-sedi',
  standalone: true,
  imports: [CommonModule, ButtonModule, ConfirmDialogModule, TableModule, MappaGiriComponent],
  providers: [ConfirmationService],
  template: `
    <section class="page pagina-lavoro">
      <h1>Coordinate unità locali</h1>

      <div class="field filtro" data-guida="coordinate.filtro">
        <label for="cs-filtro">Mostra</label>
        <select
          id="cs-filtro"
          class="p-inputtext"
          [value]="filtro()"
          (change)="cambiaFiltro($any($event.target))"
          data-testid="cs-filtro"
        >
          <option value="da-sistemare">Da sistemare</option>
          <option value="tutte">Tutte</option>
        </select>
      </div>

      <p *ngIf="errore() as e" class="field-error" role="alert" data-testid="cs-errore">{{ e }}</p>

      <p-table
        [value]="righe()"
        [loading]="caricamento()"
        [paginator]="true"
        [alwaysShowPaginator]="false"
        [rows]="perPagina"
        [(first)]="primo"
        styleClass="p-datatable-sm lista-telefono"
      >
        <ng-template pTemplate="header">
          <tr>
            <th scope="col">Ditta</th>
            <th scope="col">Indirizzo</th>
            <th scope="col">Punto</th>
            <th scope="col" class="azioni-col"><span class="solo-lettori">Azioni</span></th>
          </tr>
        </ng-template>
        <ng-template pTemplate="body" let-s>
          <tr [attr.data-testid]="'cs-riga-' + s.sedeId">
            <td class="chi">
              {{ s.ragioneSociale }}
              <span class="nota" *ngIf="s.denominazione">· {{ s.denominazione }}</span>
            </td>
            <td class="chi m2">{{ s.indirizzo }}, {{ s.comune }} ({{ s.provincia }})</td>
            <td class="m2" [attr.data-testid]="'cs-origine-' + s.sedeId">{{ origine(s) }}</td>
            <td class="azioni-col">
              <p-button
                label="Mappa"
                icon="pi pi-map-marker"
                [text]="true"
                (onClick)="scegli(s)"
                [ariaLabel]="'Mostra sulla mappa ' + s.ragioneSociale + ', ' + s.indirizzo"
                [attr.data-testid]="'cs-scegli-' + s.sedeId"
              ></p-button>
            </td>
          </tr>
        </ng-template>
        <ng-template pTemplate="emptymessage">
          <tr>
            <td colspan="4" data-testid="cs-vuota">
              {{ caricamento() ? 'Caricamento…' : 'Nessuna unità locale da mostrare.' }}
            </td>
          </tr>
        </ng-template>
      </p-table>

      <div class="pannello" *ngIf="scelta() as s" data-testid="cs-pannello">
        <h2 class="titolo-sezione" id="cs-titolo" tabindex="-1" data-testid="cs-titolo">
          {{ s.ragioneSociale }}: {{ s.indirizzo }}, {{ s.comune }}
        </h2>
        <p class="nota" *ngIf="s.personaFisica" data-testid="cs-persona-fisica">
          Persona fisica: l’indirizzo non viene mai inviato a servizi esterni
        </p>
        <p class="nota" *ngIf="puoScrivere()">
          Trascina il punto sulla mappa oppure scrivi le coordinate.
        </p>

        <app-mappa-giri
          [puntiSciolti]="punti()"
          [spostabile]="puoScrivere() && !inCorso()"
          altezza="360px"
          [zoomMassimo]="s.latitudine === null || s.longitudine === null ? 6 : undefined"
          (puntoSpostato)="spostato($event)"
        />

        <form class="coordinate" (submit)="$event.preventDefault(); salva()">
          <div class="field">
            <label for="cs-lat">Latitudine</label>
            <input
              id="cs-lat"
              class="p-inputtext"
              inputmode="decimal"
              [readOnly]="!puoScrivere()"
              [disabled]="inCorso()"
              [value]="lat()"
              (input)="scrivi($any($event.target).value, lon())"
              aria-describedby="cs-errore-punto"
              data-testid="cs-lat"
            />
          </div>
          <div class="field">
            <label for="cs-lon">Longitudine</label>
            <input
              id="cs-lon"
              class="p-inputtext"
              inputmode="decimal"
              [readOnly]="!puoScrivere()"
              [disabled]="inCorso()"
              [value]="lon()"
              (input)="scrivi(lat(), $any($event.target).value)"
              aria-describedby="cs-errore-punto"
              data-testid="cs-lon"
            />
          </div>
          <ng-container *ngIf="puoScrivere()">
            <p-button
              label="Salva punto"
              icon="pi pi-check"
              type="submit"
              [disabled]="inCorso()"
              data-testid="cs-salva"
            ></p-button>
            <p-button
              label="Ricalcola dall'indirizzo"
              icon="pi pi-refresh"
              type="button"
              [outlined]="true"
              [disabled]="inCorso()"
              (onClick)="ricalcola()"
              data-testid="cs-ricalcola"
            ></p-button>
          </ng-container>
        </form>
        <p
          id="cs-errore-punto"
          class="field-error"
          role="alert"
          *ngIf="errorePunto() as e"
          data-testid="cs-errore-punto"
        >
          {{ e }}
        </p>
      </div>
    </section>
    <p-confirmDialog />
  `,
  styles: [
    STILI_RITIRI,
    `
      .filtro {
        max-width: 14rem;
      }
      .chi {
        overflow-wrap: anywhere;
      }
      .coordinate {
        display: flex;
        gap: var(--spacing-base);
        flex-wrap: wrap;
        align-items: flex-end;
        margin-top: var(--spacing-base);
      }
      .coordinate .field {
        margin-bottom: 0;
      }
      .solo-lettori {
        position: absolute;
        width: 1px;
        height: 1px;
        overflow: hidden;
        clip: rect(0 0 0 0);
      }
    `,
  ],
})
export class CoordinateSediComponent implements OnInit {
  private readonly servizio = inject(ImpostazioniGiriService)
  private readonly auth = inject(AuthService)
  private readonly toast = inject(ToastService)
  private readonly conferma = inject(ConfirmationService)
  private readonly cdr = inject(ChangeDetectorRef)
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef)

  readonly filtro = signal<FiltroCoordinate>('da-sistemare')
  readonly righe = signal<SedeCoordinate[]>([])
  readonly caricamento = signal(false)
  readonly errore = signal<string | null>(null)
  readonly scelta = signal<SedeCoordinate | null>(null)
  /** Testo dei due campi: quello che verrà salvato. */
  readonly lat = signal('')
  readonly lon = signal('')
  readonly errorePunto = signal<string | null>(null)
  readonly inCorso = signal(false)
  /** Posizione del marker: l'ultima coppia valida, o il centro dell'Italia se la sede non ne ha. */
  private readonly posizione = signal(CENTRO_ITALIA)
  private lettura?: Subscription
  /** Prima riga mostrata dalla tabella. */
  primo = 0
  readonly perPagina = 25
  /** Testo dei campi com'era all'apertura (o all'ultimo invio): il confronto dice se chiedere. */
  private originale = { lat: '', lon: '' }
  /** Sede il cui pulsante «Mappa» riprende il focus alla prossima lettura. */
  private daFocalizzare: string | null = null
  /** Sede chiesta con `?sede=`, da aprire alla prima lettura. */
  private richiesta = inject(ActivatedRoute).snapshot.queryParamMap.get('sede')

  readonly puoScrivere = computed(() => puoCreareFir(this.auth.currentUser()?.role))
  /** Riferimento stabile: la mappa ridisegna solo quando il punto cambia davvero. */
  readonly punti = computed<PuntoMappa[]>(() => {
    const s = this.scelta()
    return s ? [{ id: s.sedeId, ...this.posizione(), etichetta: s.ragioneSociale }] : []
  })

  readonly origine = etichettaOrigine

  ngOnInit(): void {
    // «Da sistemare» potrebbe non contenerla.
    if (this.richiesta) this.filtro.set('tutte')
    this.carica()
  }

  cambiaFiltro(select: HTMLSelectElement): void {
    const filtro = select.value as FiltroCoordinate
    // il controllo torna indietro finché lo scarto non è confermato
    select.value = this.filtro()
    this.conScarto(() => {
      this.filtro.set(filtro)
      this.primo = 0
      this.scelta.set(null)
      this.carica()
    })
  }

  carica(): void {
    this.lettura?.unsubscribe()
    this.caricamento.set(true)
    this.errore.set(null)
    this.lettura = this.servizio.coordinate(this.filtro()).subscribe({
      next: e => {
        this.righe.set(e.sedi)
        this.caricamento.set(false)
        this.riportaFocus()
        this.apriRichiesta(e.sedi)
      },
      error: err => {
        this.righe.set([])
        this.caricamento.set(false)
        this.errore.set(messaggioErroreRitiri(err, 'Impossibile caricare le unità locali.'))
        this.riportaFocus()
      },
    })
  }

  private apriRichiesta(sedi: SedeCoordinate[]): void {
    const sedeId = this.richiesta
    if (!sedeId) return
    this.richiesta = null
    const i = sedi.findIndex(s => s.sedeId === sedeId)
    if (i < 0) {
      // «Tutte» comprende le sedi attive e i depositi in uso: resta fuori solo una sede disattivata.
      this.errore.set('L’unità locale del link è disattivata o non c’è più: cambiala nel ritiro.')
      return
    }
    this.primo = i - (i % this.perPagina)
    this.apri(sedi[i])
  }

  scegli(s: SedeCoordinate): void {
    if (this.scelta()?.sedeId === s.sedeId) this.focalizza('cs-titolo')
    else this.conScarto(() => this.apri(s))
  }

  private apri(s: SedeCoordinate): void {
    this.scelta.set(s)
    this.errorePunto.set(null)
    const mancante = s.latitudine === null || s.longitudine === null
    this.posizione.set(
      mancante ? CENTRO_ITALIA : { lat: s.latitudine as number, lon: s.longitudine as number }
    )
    this.lat.set(mancante ? '' : testoCoordinata(s.latitudine))
    this.lon.set(mancante ? '' : testoCoordinata(s.longitudine))
    this.originale = { lat: this.lat(), lon: this.lon() }
    this.focalizza('cs-titolo')
  }

  spostato(p: { lat: number; lon: number }): void {
    const posizione = { lat: sei(p.lat), lon: sei(p.lon) }
    this.posizione.set(posizione)
    this.lat.set(testoCoordinata(posizione.lat))
    this.lon.set(testoCoordinata(posizione.lon))
    this.errorePunto.set(null)
  }

  /** Il marker segue i campi solo quando entrambi sono validi. */
  scrivi(lat: string, lon: string): void {
    this.lat.set(lat)
    this.lon.set(lon)
    this.errorePunto.set(null)
    const a = leggiCoordinata(lat, 'Latitudine').valore
    const o = leggiCoordinata(lon, 'Longitudine').valore
    if (a !== null && o !== null) this.posizione.set({ lat: a, lon: o })
  }

  salva(): void {
    const s = this.scelta()
    if (!s || !this.puoScrivere() || this.inCorso()) return
    const a = leggiCoordinata(this.lat(), 'Latitudine')
    const o = leggiCoordinata(this.lon(), 'Longitudine')
    if (a.valore === null || o.valore === null) {
      this.errorePunto.set(
        a.errore ??
          o.errore ??
          'Indica latitudine e longitudine, oppure trascina il punto sulla mappa.'
      )
      return
    }
    this.invia(
      this.servizio.salvaPunto(s.sedeId, a.valore, o.valore),
      'Punto salvato.',
      'Impossibile salvare il punto.'
    )
  }

  ricalcola(): void {
    const s = this.scelta()
    if (!s || this.inCorso()) return
    const invia = (): void =>
      this.invia(
        this.servizio.ricalcola(s.sedeId),
        s.personaFisica
          ? 'Entro qualche minuto il punto sarà il centro del comune: l’indirizzo di una persona fisica non si geocodifica.'
          : 'Il punto verrà ricalcolato entro qualche minuto. Se l’indirizzo non si può geocodificare, sarà il centro del comune.',
        'Impossibile ricalcolare il punto.'
      )
    const manuale = s.origine === 'MANUALE'
    if (!manuale && !this.modificato()) {
      invia()
      return
    }
    const dove = s.personaFisica
      ? 'È una persona fisica: il suo indirizzo non si geocodifica e il punto tornerà al centro del comune.'
      : 'Se l’indirizzo non si può geocodificare, il punto torna al centro del comune.'
    const perso = manuale
      ? 'In ogni caso quello messo a mano si perde.'
      : 'Le coordinate non salvate andranno perse.'
    chiediConferma(this.conferma, `${dove} ${perso} Continuare?`, invia, {
      header: 'Ricalcola il punto',
      acceptLabel: 'Ricalcola',
      pericolosa: false,
    })
  }

  private modificato(): boolean {
    return (
      this.puoScrivere() &&
      this.scelta() !== null &&
      (this.lat() !== this.originale.lat || this.lon() !== this.originale.lon)
    )
  }

  /** Esegue `fai`, chiedendo prima se ci sono coordinate non salvate. */
  private conScarto(fai: () => void): void {
    if (!this.modificato()) {
      fai()
      return
    }
    chiediConferma(
      this.conferma,
      'Il punto ha modifiche non salvate, che andranno perse. Continuare?',
      fai,
      { header: 'Modifiche non salvate', acceptLabel: 'Scarta le modifiche', pericolosa: false }
    )
  }

  private riportaFocus(): void {
    const sedeId = this.daFocalizzare
    if (!sedeId) return
    this.daFocalizzare = null
    if (!this.focalizza(`cs-scegli-${sedeId}`)) this.focalizza('cs-filtro')
  }

  /** Porta focus e scorrimento sull'elemento (per un `p-button`, sul suo bottone). */
  private focalizza(testid: string): boolean {
    this.cdr.detectChanges()
    const e = this.host.nativeElement.querySelector<HTMLElement>(`[data-testid="${testid}"]`)
    const bersaglio = e?.querySelector('button') ?? e
    bersaglio?.focus()
    bersaglio?.scrollIntoView({ block: 'nearest' })
    return !!bersaglio
  }

  private invia(
    richiesta: ReturnType<ImpostazioniGiriService['ricalcola']>,
    fatto: string,
    ripiego: string
  ): void {
    const sedeId = this.scelta()?.sedeId
    const prima = this.originale
    const conFocus = document.activeElement
    // ciò che è in volo non conta più come «non salvato»
    this.originale = { lat: this.lat(), lon: this.lon() }
    this.inCorso.set(true)
    this.errorePunto.set(null)
    richiesta.subscribe({
      next: () => {
        this.inCorso.set(false)
        // se intanto è stata scelta un'altra sede, il suo pannello resta aperto
        if (this.scelta()?.sedeId === sedeId) {
          this.scelta.set(null)
          this.daFocalizzare = sedeId ?? null
        }
        this.toast.success(fatto)
        this.carica()
      },
      error: err => {
        this.inCorso.set(false)
        const messaggio = messaggioErroreRitiri(err, ripiego)
        if (this.scelta()?.sedeId === sedeId) {
          this.originale = prima
          this.errorePunto.set(messaggio)
          // Disabilitato durante l'invio, il controllo ha perso il focus.
          this.cdr.detectChanges()
          if (document.activeElement === document.body) (conFocus as HTMLElement | null)?.focus()
        } else this.toast.error(messaggio)
      },
    })
  }
}
