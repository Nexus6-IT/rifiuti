/**
 * Coordinate delle unità locali: elenco delle sedi col punto da sistemare (o tutte), punto sulla
 * mappa trascinabile oppure scritto nei due campi (virgola decimale), salvataggio manuale o
 * ricalcolo dall'indirizzo.
 */
import { CommonModule } from '@angular/common'
import { Component, OnInit, computed, inject, signal } from '@angular/core'
import { FormsModule } from '@angular/forms'
import { ButtonModule } from 'primeng/button'
import { TableModule } from 'primeng/table'
import { Subscription } from 'rxjs'
import { AuthService } from '../../core/services/auth.service'
import { ToastService } from '../../core/services/toast.service'
import { formatNumero, leggiNumero } from '../../shared/utils/numero-modificabile'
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
  nome: string,
  limite: number
): { valore: number | null; errore: string | null } {
  const { valore, errore } = leggiNumero(testo)
  if (errore) return { valore: null, errore: `${nome}: ${errore}` }
  if (valore === null) return { valore: null, errore: null }
  const n = Number(valore)
  if (Math.abs(n) > limite) {
    return { valore: null, errore: `La ${nome.toLowerCase()} va da -${limite} a ${limite}.` }
  }
  return { valore: sei(n), errore: null }
}

@Component({
  selector: 'app-coordinate-sedi',
  standalone: true,
  imports: [CommonModule, FormsModule, ButtonModule, TableModule, MappaGiriComponent],
  template: `
    <section class="page pagina-lavoro">
      <h1>Coordinate unità locali</h1>

      <div class="field filtro">
        <label for="cs-filtro">Mostra</label>
        <select
          id="cs-filtro"
          class="p-inputtext"
          [ngModel]="filtro()"
          (ngModelChange)="cambiaFiltro($event)"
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
        [rows]="25"
        styleClass="p-datatable-sm lista-telefono"
      >
        <ng-template pTemplate="header">
          <tr>
            <th scope="col">Ditta</th>
            <th scope="col">Indirizzo</th>
            <th scope="col">Punto</th>
            <th scope="col"><span class="solo-lettori">Azioni</span></th>
          </tr>
        </ng-template>
        <ng-template pTemplate="body" let-s>
          <tr [attr.data-testid]="'cs-riga-' + s.sedeId">
            <td class="chi">
              {{ s.ragioneSociale }}
              <span class="nota" *ngIf="s.denominazione">· {{ s.denominazione }}</span>
            </td>
            <td class="chi">{{ s.indirizzo }}, {{ s.comune }} ({{ s.provincia }})</td>
            <td [attr.data-testid]="'cs-origine-' + s.sedeId">{{ origine(s) }}</td>
            <td>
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
        <h2 class="titolo-sezione">{{ s.ragioneSociale }}: {{ s.indirizzo }}, {{ s.comune }}</h2>
        <p class="nota" *ngIf="s.personaFisica" data-testid="cs-persona-fisica">
          Persona fisica: l’indirizzo non viene mai inviato a servizi esterni
        </p>
        <p class="nota" *ngIf="puoScrivere()">
          Trascina il punto sulla mappa oppure scrivi le coordinate.
        </p>

        <app-mappa-giri
          [puntiSciolti]="punti()"
          [spostabile]="puoScrivere()"
          altezza="360px"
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

  readonly puoScrivere = computed(() => puoCreareFir(this.auth.currentUser()?.role))
  /** Riferimento stabile: la mappa ridisegna solo quando il punto cambia davvero. */
  readonly punti = computed<PuntoMappa[]>(() => {
    const s = this.scelta()
    return s ? [{ id: s.sedeId, ...this.posizione(), etichetta: s.ragioneSociale }] : []
  })

  readonly origine = etichettaOrigine

  ngOnInit(): void {
    this.carica()
  }

  cambiaFiltro(f: FiltroCoordinate): void {
    this.filtro.set(f)
    this.scelta.set(null)
    this.carica()
  }

  carica(): void {
    this.lettura?.unsubscribe()
    this.caricamento.set(true)
    this.errore.set(null)
    this.lettura = this.servizio.coordinate(this.filtro()).subscribe({
      next: e => {
        this.righe.set(e.sedi)
        this.caricamento.set(false)
      },
      error: err => {
        this.righe.set([])
        this.caricamento.set(false)
        this.errore.set(messaggioErroreRitiri(err, 'Impossibile caricare le unità locali.'))
      },
    })
  }

  scegli(s: SedeCoordinate): void {
    this.scelta.set(s)
    this.errorePunto.set(null)
    const mancante = s.latitudine === null || s.longitudine === null
    this.posizione.set(
      mancante ? CENTRO_ITALIA : { lat: s.latitudine as number, lon: s.longitudine as number }
    )
    this.lat.set(mancante ? '' : testoCoordinata(s.latitudine))
    this.lon.set(mancante ? '' : testoCoordinata(s.longitudine))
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
    const a = leggiCoordinata(lat, 'Latitudine', 90).valore
    const o = leggiCoordinata(lon, 'Longitudine', 180).valore
    if (a !== null && o !== null) this.posizione.set({ lat: a, lon: o })
  }

  salva(): void {
    const s = this.scelta()
    if (!s || !this.puoScrivere() || this.inCorso()) return
    const a = leggiCoordinata(this.lat(), 'Latitudine', 90)
    const o = leggiCoordinata(this.lon(), 'Longitudine', 180)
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
    this.invia(
      this.servizio.ricalcola(s.sedeId),
      'Il punto verrà ricalcolato dall’indirizzo entro qualche minuto.',
      'Impossibile ricalcolare il punto.'
    )
  }

  private invia(
    richiesta: ReturnType<ImpostazioniGiriService['ricalcola']>,
    fatto: string,
    ripiego: string
  ): void {
    const sedeId = this.scelta()?.sedeId
    this.inCorso.set(true)
    this.errorePunto.set(null)
    richiesta.subscribe({
      next: () => {
        this.inCorso.set(false)
        // se intanto è stata scelta un'altra sede, il suo pannello resta aperto
        if (this.scelta()?.sedeId === sedeId) this.scelta.set(null)
        this.toast.success(fatto)
        this.carica()
      },
      error: err => {
        this.inCorso.set(false)
        const messaggio = messaggioErroreRitiri(err, ripiego)
        if (this.scelta()?.sedeId === sedeId) this.errorePunto.set(messaggio)
        else this.toast.error(messaggio)
      },
    })
  }
}
