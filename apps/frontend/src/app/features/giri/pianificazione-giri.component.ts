/**
 * «Pianifica giri»: propone i giri di un giorno, l'ufficio li corregge e li conferma. L'anteprima
 * non e' salvata: ogni correzione passa da `/giri/valuta` e la pagina segue la risposta del server
 * (un ritiro senza coordinate, per esempio, torna fra i non assegnati). Solo la conferma scrive.
 * Ogni correzione si fa anche da tastiera: menu «Sposta in…» e frecce al posto del trascinamento.
 */
import { CdkDrag, DragDropModule } from '@angular/cdk/drag-drop'
import { CommonModule } from '@angular/common'
import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  HostListener,
  OnDestroy,
  ViewChild,
  computed,
  inject,
  signal,
} from '@angular/core'
import { FormsModule } from '@angular/forms'
import { ActivatedRoute, Router, RouterLink } from '@angular/router'
import { MenuItem } from 'primeng/api'
import { ButtonModule } from 'primeng/button'
import { DialogModule } from 'primeng/dialog'
import { Menu, MenuModule } from 'primeng/menu'
import { Observable, Subscription } from 'rxjs'
import { AuthService } from '../../core/services/auth.service'
import { FeatureFlagsService } from '../../core/services/feature-flags.service'
import { RicaricaVoluta } from '../../core/services/ricarica-pagina'
import { ToastService } from '../../core/services/toast.service'
import { CampoDataComponent } from '../../shared/components/campo-data.component'
import { PillolaStatoComponent } from '../../shared/components/pillola-stato.component'
import { catturaFocus } from '../../shared/utils/ripristina-focus'
import { puoCreareFir } from '../fir/fir-permissions'
import {
  dataItaliana,
  ETICHETTA_FASCIA,
  messaggioErroreRitiri,
  oggiIso,
  quantitaItaliana,
} from '../ritiri/ritiri.model'
import { STILI_RITIRI } from '../ritiri/ritiri-stili'
import {
  AutistaDisponibile,
  GiroAssegnato,
  GiroVista,
  MezzoDisponibile,
  MotivoMostrato,
  NonAssegnatoVista,
  PropostaGiriVista,
  RIMEDI,
  Rimedio,
  RitiroVersionato,
  TappaVista,
  testoErrore,
  TESTO_AVVISO_GENERALE,
  TESTO_AVVISO_GIRO,
  TESTO_AVVISO_TAPPA,
  TESTO_MOTIVO,
  motivoMostrato,
} from './giri.model'
import { GiriService } from './giri.service'
import { COLORI_GIRI, MappaGiriComponent } from './mappa-giri.component'
import { LineaMappa, PuntoMappa } from './mappa-giri.tipi'

type RitiroInAnteprima = TappaVista | NonAssegnatoVista

/** Le scelte dell'ufficio sull'anteprima: tutto cio' che viaggia nelle richieste. */
interface Bozza {
  giri: GiroAssegnato[]
  sbloccati: string[]
  esclusi: Array<{ id: string; etichetta: string }>
  /** Ci sono correzioni a mano che una nuova proposta scarterebbe. */
  corretta: boolean
}

interface Colonna {
  mezzo: Pick<MezzoDisponibile, 'id' | 'targa' | 'portataKg'>
  colore: string
  trasportatoreId: string
  autistaId: string | null
  autisti: Array<{ id: string; testo: string }>
  tappe: RitiroInAnteprima[]
  /** Carico, km e avvisi dell'ultima risposta; null per un giro appena aperto. */
  calcolato: GiroVista | null
  errori: string[]
  conBloccate: boolean
  /** La scelta dell'autista si salva su almeno una tappa: libera, o assegnata a mano senza autista. */
  autistaModificabile: boolean
  /** Trascinamento: entrano solo i ritiri dello stesso trasportatore del mezzo. */
  accetta: (tappa: CdkDrag<string>) => boolean
}

/** Domanda prima di perdere le correzioni fatte a mano, o di confermare senza alcun giro. */
interface Scarto {
  /** Se manca, «Scartare le correzioni?». */
  titolo?: string
  testo: string
  etichetta: string
  azione: () => void
  annulla?: () => void
}

const BOZZA_VUOTA: Bozza = { giri: [], sbloccati: [], esclusi: [], corretta: false }

const domaniIso = (): string => {
  const d = new Date()
  d.setDate(d.getDate() + 1)
  return oggiIso(d)
}

/** Il giorno chiesto con `?data=AAAA-MM-GG` (dai Ritiri), se esiste nel calendario; se no domani. */
const giornoIniziale = (chiesto: string | null): string => {
  const d = new Date(`${chiesto}T00:00:00`)
  return chiesto && !Number.isNaN(d.getTime()) && oggiIso(d) === chiesto ? chiesto : domaniIso()
}

const giriDa = (p: PropostaGiriVista): GiroAssegnato[] =>
  p.giri.map(g => ({
    automezzoId: g.automezzo.id,
    autistaId: g.autista?.id ?? null,
    ritiroIds: g.tappe.map(t => t.ritiroId),
  }))

const versionato = ({ ritiroId, versione }: RitiroInAnteprima): RitiroVersionato => ({
  ritiroId,
  versione,
})

const aggiungi = (mappa: Map<string, string[]>, chiave: string, testo: string): void => {
  mappa.set(chiave, [...(mappa.get(chiave) ?? []), testo])
}

@Component({
  selector: 'app-pianificazione-giri',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    CommonModule,
    FormsModule,
    DragDropModule,
    ButtonModule,
    DialogModule,
    MenuModule,
    CampoDataComponent,
    PillolaStatoComponent,
    MappaGiriComponent,
    RouterLink,
  ],
  template: `
    <section class="page pagina-lavoro">
      <header class="page-header">
        <div class="page-header__titles">
          <h1 class="page-title">Pianifica giri</h1>
          <p class="page-subtitle">
            Proposta dei giri di un giorno, da correggere e confermare. Finché non confermi, i
            ritiri non cambiano. Le distanze sono in linea d’aria.
          </p>
        </div>
      </header>

      <div class="scelta" data-guida="giri.scelta">
        <div class="field">
          <label for="pg-data">Giorno</label>
          <app-campo-data
            inputId="pg-data"
            [ngModel]="data()"
            (ngModelChange)="cambiaData($event)"
            [disabled]="attesa() === 'CONFERMA'"
            name="data"
            data-testid="pg-data"
          />
        </div>
        @if (puoScrivere()) {
          <p-button
            label="Proponi giri"
            icon="pi pi-directions"
            [outlined]="!!proposta()"
            [loading]="attesa() === 'PROPOSTA'"
            [disabled]="!data() || ferma()"
            (onClick)="proponi()"
            data-testid="pg-proponi"
          ></p-button>
          @if (ciSonoRitiri()) {
            <p-button
              label="Conferma giri"
              icon="pi pi-check"
              [loading]="attesa() === 'CONFERMA'"
              [disabled]="!confermabile()"
              (onClick)="conferma()"
              data-testid="pg-conferma"
            ></p-button>
          }
        }
        @if (proposta(); as p) {
          <span class="totale" data-testid="pg-totale">
            {{ colonne().length === 1 ? '1 giro' : colonne().length + ' giri' }},
            {{ numero(p.kmTotali) }} km
          </span>
        }
        <span class="nota" role="status" data-testid="pg-stato">{{
          attesa() === 'VALUTA' ? 'Ricalcolo…' : ''
        }}</span>
      </div>

      @if (!puoScrivere()) {
        <p class="nota" data-testid="pg-sola-lettura">
          Non hai i permessi per pianificare i giri: servono quelli di modifica dei ritiri.
        </p>
      }
      <p
        class="messaggio"
        role="status"
        tabindex="-1"
        #messaggioRef
        [class.messaggio--pieno]="messaggio()"
        data-testid="pg-messaggio"
      >
        {{ messaggio() }}
      </p>
      @if (errore(); as e) {
        <p class="field-error" role="alert" data-testid="pg-errore">{{ e }}</p>
      }
      @if (errori().generali.length) {
        <ul class="elenco-errori" role="alert" data-testid="pg-errori-generali">
          @for (e of errori().generali; track e) {
            <li>{{ e }}</li>
          }
        </ul>
      }
      @if (proposta()?.avvisiGenerali?.length) {
        <ul class="elenco-avvisi" role="status" data-testid="pg-avvisi-generali">
          @for (a of proposta()?.avvisiGenerali; track a) {
            <li>
              {{ testoAvvisoGenerale[a] }}
              <ng-container *ngTemplateOutlet="collegamenti; context: { $implicit: a }" />
            </li>
          }
        </ul>
      }
      @if (proposta()?.errori?.length) {
        <p class="field-error" role="status" data-testid="pg-impedimento">
          Correggi gli errori segnalati in rosso prima di confermare.
        </p>
      }
      <p class="sr-only" role="status" data-testid="pg-annuncio">{{ annuncio() }}</p>

      @if (bozza().esclusi.length) {
        <div class="esclusi" data-testid="pg-esclusi">
          <span class="nota">Autisti esclusi:</span>
          @for (a of bozza().esclusi; track a.id) {
            <button
              type="button"
              pButton
              class="p-button-outlined p-button-sm"
              icon="pi pi-undo"
              [label]="a.etichetta"
              [attr.aria-label]="'Riammetti ' + a.etichetta"
              title="Riammetti"
              [disabled]="ferma()"
              (click)="riammettiAutista(a.id)"
              [attr.data-testid]="'pg-riammetti-' + a.id"
            ></button>
          }
        </div>
      }

      @if (proposta(); as p) {
        @if (!ciSonoRitiri()) {
          <p class="nota" data-testid="pg-vuota">
            {{
              p.ritiriTerzi.length
                ? 'Nessun ritiro da mettere nei giri per il '
                : 'Nessun ritiro da pianificare per il '
            }}{{ dataItaliana(p.data) }}.
          </p>
        } @else {
          <div class="corpo" [attr.aria-busy]="attesa() !== null">
            <div
              class="colonne"
              cdkDropListGroup
              [cdkDropListGroupDisabled]="ferma()"
              data-guida="giri.colonne"
            >
              @for (c of sezioni(); track c ? c.mezzo.id : null) {
                <section
                  class="colonna"
                  [class.colonna--fuori]="!c"
                  [style.border-top-color]="c ? c.colore : null"
                  [attr.aria-label]="c ? 'Giro ' + c.mezzo.targa : 'Non assegnati'"
                  [attr.data-testid]="c ? 'pg-giro-' + c.mezzo.id : 'pg-fuori'"
                >
                  @if (c) {
                    <h2 class="targa">{{ c.mezzo.targa }}</h2>
                    <p class="cifre">
                      <span> {{ carico(c) }} kg </span>
                      <span>{{ c.calcolato ? numero(c.calcolato.km) : '–' }} km</span>
                    </p>
                    <div class="autista">
                      <label [attr.for]="'pg-autista-' + c.mezzo.id">Autista</label>
                      <select
                        class="p-inputtext"
                        [id]="'pg-autista-' + c.mezzo.id"
                        [ngModel]="c.autistaId ?? ''"
                        (ngModelChange)="cambiaAutista(c.mezzo.id, $event || null)"
                        [disabled]="ferma() || !c.autistaModificabile"
                        [attr.aria-describedby]="c.conBloccate ? 'pg-nota-' + c.mezzo.id : null"
                        [attr.data-testid]="'pg-autista-' + c.mezzo.id"
                      >
                        <option value="">Nessun autista</option>
                        @for (a of c.autisti; track a.id) {
                          <option [value]="a.id">{{ a.testo }}</option>
                        }
                      </select>
                      @if (c.autistaId && c.autistaModificabile) {
                        <button
                          type="button"
                          pButton
                          class="p-button-text p-button-sm"
                          icon="pi pi-user-minus"
                          label="Escludi autista"
                          [attr.aria-label]="'Escludi autista dal giorno, giro ' + c.mezzo.targa"
                          [disabled]="ferma()"
                          (click)="escludiAutista(c.mezzo.id)"
                          [attr.data-testid]="'pg-escludi-' + c.mezzo.id"
                        ></button>
                      }
                    </div>
                    @if (c.conBloccate) {
                      <p class="nota nota--piccola" [id]="'pg-nota-' + c.mezzo.id">
                        {{
                          c.autistaModificabile
                            ? 'Le tappe bloccate tengono i dati già salvati. A quelle assegnate a mano la conferma aggiunge ordine e autista solo se mancano.'
                            : 'Tutte le tappe sono bloccate: l’autista non si può cambiare, restano i dati già salvati.'
                        }}
                      </p>
                    }
                    @for (e of c.errori; track e) {
                      <p class="field-error">{{ e }}</p>
                    }
                    @for (a of c.calcolato?.avvisi ?? []; track a) {
                      <p class="avviso">
                        {{ testoAvvisoGiro[a] }}
                        <ng-container *ngTemplateOutlet="collegamenti; context: { $implicit: a }" />
                      </p>
                    }
                  } @else {
                    <h2 class="targa">Non assegnati</h2>
                  }
                  <!-- Il cdkDrag sta qui, non in un ng-template a parte: da li' non vedrebbe la sua lista. -->
                  <ol
                    class="tappe"
                    cdkDropList
                    [cdkDropListEnterPredicate]="c ? c.accetta : accettaTutti"
                    (cdkDropListDropped)="rilascia($event, c ? c.mezzo.id : null)"
                  >
                    @for (t of c ? c.tappe : fuori(); track t.ritiroId; let i = $index) {
                      <li
                        class="tappa"
                        cdkDrag
                        [cdkDragData]="t.ritiroId"
                        [cdkDragDisabled]="t.bloccata"
                        [class.tappa--scelta]="selezionato() === t.ritiroId"
                        [attr.aria-current]="selezionato() === t.ritiroId ? 'true' : null"
                        [attr.data-ritiro]="t.ritiroId"
                        [attr.data-testid]="'pg-tappa-' + t.ritiroId"
                      >
                        <div class="riga">
                          @if (c) {
                            <span class="numero" [style.background-color]="c.colore">{{
                              i + 1
                            }}</span>
                          }
                          <strong class="nome">{{ t.produttore }}</strong>
                          @if (!t.bloccata) {
                            <span
                              class="maniglia pi pi-bars"
                              cdkDragHandle
                              aria-hidden="true"
                              title="Trascina in un altro giro"
                            ></span>
                          }
                        </div>
                        <p class="nota">{{ t.sede }}, {{ t.comune }}</p>
                        <p class="nota">
                          <span class="cer">{{ t.cerCode }}</span> · {{ numero(t.quantita) }}
                          {{ t.unita }}
                          @if (t.fascia) {
                            · {{ fascia[t.fascia] }}
                          }
                        </p>
                        @if (t.adr || t.bloccata) {
                          <div class="riga">
                            @if (t.adr) {
                              <app-pillola-stato tono="warn" testo="ADR" />
                            }
                            @if (t.bloccata) {
                              <app-pillola-stato
                                tono="none"
                                [testo]="
                                  t.motivoBlocco === 'FIR'
                                    ? 'Bloccato: FIR attivo'
                                    : 'Bloccato a mano'
                                "
                              />
                            }
                          </div>
                        }
                        @if (motivo(t); as m) {
                          <p class="avviso">
                            {{ testoMotivo[m] }}
                            <ng-container
                              *ngTemplateOutlet="
                                collegamenti;
                                context: { $implicit: m, sedeId: t.sedeId }
                              "
                            />
                          </p>
                        }
                        @for (e of errori().perRitiro.get(t.ritiroId) ?? []; track e) {
                          <p class="field-error">{{ e }}</p>
                        }
                        @for (a of t.avvisi; track a) {
                          <p class="avviso">
                            {{ testoAvvisoTappa[a] }}
                            <ng-container
                              *ngTemplateOutlet="collegamenti; context: { $implicit: a }"
                            />
                          </p>
                        }
                        <div class="riga riga--comandi">
                          @if (!t.bloccata) {
                            @if (c) {
                              <button
                                type="button"
                                pButton
                                class="p-button-text p-button-sm"
                                icon="pi pi-arrow-up"
                                [attr.aria-label]="'Anticipa ' + t.produttore"
                                [disabled]="i === 0 || ferma()"
                                (click)="muovi(t.ritiroId, c.mezzo.id, i - 1, 'su')"
                                [attr.data-testid]="'pg-su-' + t.ritiroId"
                              ></button>
                              <button
                                type="button"
                                pButton
                                class="p-button-text p-button-sm"
                                icon="pi pi-arrow-down"
                                [attr.aria-label]="'Posticipa ' + t.produttore"
                                [disabled]="$last || ferma()"
                                (click)="muovi(t.ritiroId, c.mezzo.id, i + 1, 'giu')"
                                [attr.data-testid]="'pg-giu-' + t.ritiroId"
                              ></button>
                            }
                            <button
                              type="button"
                              pButton
                              class="p-button-text p-button-sm"
                              label="Sposta in…"
                              aria-haspopup="menu"
                              [attr.aria-label]="'Sposta in… ' + t.produttore"
                              [disabled]="ferma()"
                              (click)="apriSposta($event, t.ritiroId)"
                              [attr.data-testid]="'pg-sposta-' + t.ritiroId"
                            ></button>
                          }
                          @if (t.motivoBlocco === 'MANUALE' && t.bloccata) {
                            <button
                              type="button"
                              pButton
                              class="p-button-text p-button-sm"
                              icon="pi pi-lock-open"
                              label="Sblocca"
                              [attr.aria-label]="'Sblocca ' + t.produttore + ' e riproponi i giri'"
                              [disabled]="ferma()"
                              (click)="sblocca(t.ritiroId)"
                              [attr.data-testid]="'pg-sblocca-' + t.ritiroId"
                            ></button>
                          }
                          <button
                            type="button"
                            pButton
                            class="p-button-text p-button-sm"
                            icon="pi pi-info-circle"
                            [attr.aria-label]="'Dettagli di ' + t.produttore"
                            (click)="mostraDettaglio(t.ritiroId)"
                            [attr.data-testid]="'pg-dettagli-' + t.ritiroId"
                          ></button>
                        </div>
                      </li>
                    } @empty {
                      <li class="nota">Tutti i ritiri sono in un giro.</li>
                    }
                  </ol>
                </section>
              }
            </div>

            <div class="lato">
              <div role="region" aria-label="Mappa dei giri" data-guida="giri.mappa">
                <app-mappa-giri
                  [linee]="linee()"
                  [puntiSciolti]="puntiSciolti()"
                  (puntoSelezionato)="mostraDettaglio($event)"
                />
              </div>
              @if (dettaglio(); as d) {
                <section
                  class="riquadro"
                  aria-labelledby="pg-dettaglio-titolo"
                  data-testid="pg-dettaglio"
                  (keydown.escape)="chiudiDettaglio()"
                >
                  <div class="riga">
                    <h2 id="pg-dettaglio-titolo" class="targa" tabindex="-1">{{ d.produttore }}</h2>
                    <button
                      type="button"
                      pButton
                      class="p-button-text p-button-sm"
                      icon="pi pi-times"
                      aria-label="Chiudi il dettaglio"
                      (click)="chiudiDettaglio()"
                      data-testid="pg-dettaglio-chiudi"
                    ></button>
                  </div>
                  <dl>
                    <dt>Unità locale</dt>
                    <dd>{{ d.sede }}, {{ d.comune }}</dd>
                    <dt>Rifiuto</dt>
                    <dd>
                      <span class="cer">{{ d.cerCode }}</span> {{ d.descrizione }}
                      {{ d.adr ? '(ADR)' : '' }}
                    </dd>
                    <dt>Quantità presunta</dt>
                    <dd>{{ numero(d.quantita) }} {{ d.unita }}</dd>
                    <dt>Fascia</dt>
                    <dd>{{ d.fascia ? fascia[d.fascia] : 'Nessuna' }}</dd>
                    @if (d.bloccata) {
                      <dt>Blocco</dt>
                      <dd>
                        {{ d.motivoBlocco === 'FIR' ? 'Ha un FIR attivo' : 'Assegnato a mano' }}
                      </dd>
                    }
                  </dl>
                </section>
              }
            </div>
          </div>
        }

        @if (p.ritiriTerzi.length) {
          <section class="riquadro" aria-labelledby="pg-terzi-titolo" data-testid="pg-terzi">
            <h2 id="pg-terzi-titolo" class="targa">Ritiri fuori dai giri</h2>
            <p class="nota">
              Il loro trasportatore non ha mezzi registrati qui: se è la tua azienda, aggiungi i
              mezzi in <a routerLink="/ritiri/mezzi">Mezzi</a>.
            </p>
            <ul>
              @for (r of p.ritiriTerzi; track r.ritiroId) {
                <li>{{ r.produttore }}, {{ r.comune }}: {{ r.trasportatore }}</li>
              }
            </ul>
          </section>
        }
      }
    </section>

    <ng-template #collegamenti let-codice let-sedeId="sedeId">
      @for (r of rimedi(codice); track r.rotta) {
        <a
          class="rimedio"
          [routerLink]="r.rotta"
          [queryParams]="r.perSede && sedeId ? { sede: sedeId } : null"
          >{{ r.testo }}</a
        >
      }
    </ng-template>

    <p-menu
      #menuSposta
      [popup]="true"
      appendTo="body"
      [model]="vociSposta()"
      (onHide)="menuChiuso()"
    />

    @if (daScartare(); as d) {
      <p-dialog
        [visible]="true"
        (visibleChange)="!$event && annullaScarto()"
        [header]="d.titolo ?? 'Scartare le correzioni?'"
        [modal]="true"
        [style]="{ width: '480px', maxWidth: '95vw' }"
        closeAriaLabel="Chiudi senza procedere"
      >
        <p class="nota">{{ d.testo }}</p>
        <div class="azioni">
          <p-button
            label="Torna indietro"
            [text]="true"
            [autofocus]="true"
            (onClick)="annullaScarto()"
            data-testid="pg-scarta-indietro"
          ></p-button>
          <p-button
            [label]="d.etichetta"
            (onClick)="confermaScarto()"
            data-testid="pg-scarta-conferma"
          ></p-button>
        </div>
      </p-dialog>
    }
  `,
  styles: [
    STILI_RITIRI,
    `
      .scelta {
        display: flex;
        flex-wrap: wrap;
        align-items: flex-end;
        gap: var(--spacing-sm) var(--spacing-base);
        margin-bottom: var(--spacing-base);
      }
      .scelta .field {
        margin-bottom: 0;
      }
      .totale {
        font-variant-numeric: tabular-nums;
        font-weight: var(--font-weight-medium);
      }
      .messaggio {
        margin: 0;
      }
      .messaggio--pieno {
        margin-bottom: var(--spacing-base);
        padding: var(--spacing-sm) var(--spacing-base);
        border: 1px solid var(--surface-border);
        border-radius: var(--radius-md);
        background: var(--color-info-bg);
      }
      .field-error,
      .avviso {
        margin: 0;
        font-size: var(--font-size-xs);
      }
      .avviso {
        color: var(--color-warning-text);
      }
      .rimedio {
        margin-left: 0.25rem;
        white-space: nowrap;
      }
      .elenco-errori,
      .elenco-avvisi {
        margin: 0 0 var(--spacing-sm);
        padding-left: 1.25rem;
        color: var(--color-danger);
        font-size: var(--font-size-sm);
      }
      .elenco-avvisi {
        color: var(--color-warning-text);
      }
      .esclusi {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--spacing-sm);
        margin: var(--spacing-sm) 0;
      }
      .corpo {
        display: grid;
        grid-template-columns: minmax(0, 3fr) minmax(320px, 2fr);
        gap: var(--spacing-base);
        align-items: start;
        margin-top: var(--spacing-sm);
      }
      /* Il guscio ha overflow-x: hidden, che lo rende il contenitore di scorrimento e ferma lo sticky
         della mappa. Solo con questa pagina aperta diventa clip: taglia allo stesso modo, ma non
         scorre. La classe ripetuta serve a vincere sulla regola del guscio. */
      ::ng-deep .main.main:has(app-pianificazione-giri) {
        overflow-x: clip;
      }
      .lato {
        position: sticky;
        top: var(--spacing-base);
        min-width: 0;
      }
      .colonne {
        display: grid;
        grid-template-columns: repeat(auto-fill, minmax(min(260px, 100%), 1fr));
        gap: var(--spacing-base);
        align-items: start;
      }
      .colonna,
      .riquadro {
        min-width: 0;
        padding: var(--spacing-base);
        border: 1px solid var(--surface-border);
        border-radius: var(--radius-lg);
        background: var(--surface-card);
      }
      .colonna {
        display: flex;
        flex-direction: column;
        gap: var(--spacing-sm);
        border-top-width: 4px;
      }
      .colonna--fuori {
        border-top-style: dashed;
      }
      .riquadro {
        margin-top: var(--spacing-base);
      }
      .riquadro ul {
        margin: var(--spacing-sm) 0 0;
        padding-left: 1.25rem;
        font-size: var(--font-size-sm);
      }
      .targa {
        margin: 0;
        font-size: var(--font-size-base);
        overflow-wrap: anywhere;
      }
      .cifre {
        display: flex;
        flex-wrap: wrap;
        justify-content: space-between;
        gap: 0 var(--spacing-sm);
        margin: 0;
        font-size: var(--font-size-sm);
        font-variant-numeric: tabular-nums;
      }
      .autista {
        display: flex;
        flex-direction: column;
        align-items: flex-start;
        gap: var(--spacing-xs);
      }
      .autista label {
        font-size: var(--font-size-xs);
        color: var(--text-secondary);
      }
      .autista select {
        width: 100%;
      }
      .nota--piccola {
        font-size: var(--font-size-xs);
      }
      .tappe {
        list-style: none;
        margin: 0;
        padding: 0;
        min-height: 4rem;
      }
      .tappa {
        display: flex;
        flex-direction: column;
        gap: var(--spacing-xs);
        padding: var(--spacing-sm);
        border-top: 1px solid var(--rule);
        background: var(--surface-card);
        overflow-wrap: anywhere;
      }
      .tappa--scelta {
        background: var(--selected);
        box-shadow: inset 2px 0 0 var(--selected-line);
      }
      .riga {
        display: flex;
        align-items: center;
        gap: var(--spacing-sm);
      }
      .riga--comandi {
        flex-wrap: wrap;
        gap: 0;
      }
      .nome {
        flex: 1;
        min-width: 0;
      }
      .numero {
        flex: none;
        display: inline-grid;
        place-items: center;
        min-width: 1.5rem;
        height: 1.5rem;
        border-radius: var(--radius-full);
        color: #ffffff;
        font-size: var(--font-size-xs);
        font-weight: var(--font-weight-semibold);
      }
      .maniglia {
        cursor: grab;
        padding: var(--spacing-xs);
        color: var(--text-tertiary);
        touch-action: none;
      }
      .cer {
        font-family: var(--font-family-mono);
      }
      dl {
        display: grid;
        grid-template-columns: auto minmax(0, 1fr);
        gap: var(--spacing-xs) var(--spacing-base);
        margin: var(--spacing-sm) 0 0;
        font-size: var(--font-size-sm);
      }
      dt {
        color: var(--text-secondary);
      }
      dd {
        margin: 0;
        overflow-wrap: anywhere;
      }
      .cdk-drag-preview {
        box-shadow: var(--shadow-md);
        list-style: none;
      }
      .cdk-drag-placeholder {
        opacity: 0.4;
      }
      @media (max-width: 1024px) {
        .corpo {
          grid-template-columns: minmax(0, 1fr);
        }
        .lato {
          position: static;
        }
      }
    `,
  ],
})
export class PianificazioneGiriComponent implements OnDestroy {
  private readonly servizio = inject(GiriService)
  private readonly toast = inject(ToastService)
  private readonly auth = inject(AuthService)
  private readonly moduli = inject(FeatureFlagsService)
  private readonly ricaricaVoluta = inject(RicaricaVoluta)
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef)

  @ViewChild('menuSposta') private menu?: Menu
  @ViewChild(CampoDataComponent) private campoData?: CampoDataComponent
  @ViewChild('messaggioRef') private messaggioRef?: ElementRef<HTMLElement>

  readonly puoScrivere = computed(() => puoCreareFir(this.auth.currentUser()?.role))
  private readonly router = inject(Router)
  private readonly rotta = inject(ActivatedRoute)
  readonly data = signal(giornoIniziale(this.rotta.snapshot.queryParamMap.get('data')))
  /** Ultima risposta del server: da qui vengono carico, km, avvisi ed errori. */
  readonly proposta = signal<PropostaGiriVista | null>(null)
  /** Giri mostrati: come `proposta`, piu' le correzioni ancora in attesa di risposta. */
  readonly bozza = signal<Bozza>(BOZZA_VUOTA)
  readonly attesa = signal<'PROPOSTA' | 'VALUTA' | 'CONFERMA' | null>(null)
  readonly errore = signal<string | null>(null)
  readonly messaggio = signal('')
  readonly annuncio = signal('')
  readonly selezionato = signal<string | null>(null)
  readonly vociSposta = signal<MenuItem[]>([])
  /** Azione in attesa del si' dell'utente. */
  readonly daScartare = signal<Scarto | null>(null)

  readonly testoMotivo = TESTO_MOTIVO
  readonly testoAvvisoGenerale = TESTO_AVVISO_GENERALE
  readonly accettaTutti = (): boolean => true
  readonly testoAvvisoGiro = TESTO_AVVISO_GIRO
  readonly testoAvvisoTappa = TESTO_AVVISO_TAPPA
  readonly fascia = ETICHETTA_FASCIA
  readonly dataItaliana = dataItaliana
  readonly numero = (n: number): string => quantitaItaliana(String(n))

  /** Proposta o conferma in corso: l'anteprima sta per essere sostituita, niente correzioni. */
  readonly ferma = computed(() => this.attesa() === 'PROPOSTA' || this.attesa() === 'CONFERMA')

  /** Pagine da aprire per sistemare: solo quelle in cui l'utente puo' entrare e modificare. */
  rimedi(codice: keyof typeof RIMEDI): Rimedio[] {
    if (!this.puoScrivere()) return []
    return (RIMEDI[codice] ?? []).filter(r => !r.modulo || this.moduli.has(r.modulo))
  }

  private readonly ritiri = computed(() => {
    const p = this.proposta()
    const tutti: RitiroInAnteprima[] = p ? [...p.giri.flatMap(g => g.tappe), ...p.nonAssegnati] : []
    return new Map(tutti.map(r => [r.ritiroId, r]))
  })
  readonly ciSonoRitiri = computed(() => this.ritiri().size > 0)

  /** Ogni errore sta accanto a cio' che lo causa; se non e' in pagina, in cima. */
  readonly errori = computed(() => {
    const perRitiro = new Map<string, string[]>()
    const perMezzo = new Map<string, string[]>()
    const generali = new Set<string>()
    const mezzi = new Set(this.bozza().giri.map(g => g.automezzoId))
    for (const e of this.proposta()?.errori ?? []) {
      const testo = testoErrore(e)
      if (e.ritiroId && this.ritiri().has(e.ritiroId)) aggiungi(perRitiro, e.ritiroId, testo)
      else if (!e.ritiroId && e.automezzoId && mezzi.has(e.automezzoId))
        aggiungi(perMezzo, e.automezzoId, testo)
      else generali.add(testo)
    }
    return { perRitiro, perMezzo, generali: [...generali] }
  })

  readonly colonne = computed<Colonna[]>(() => {
    const p = this.proposta()
    if (!p) return []
    const esclusi = new Set(this.bozza().esclusi.map(a => a.id))
    return this.bozza().giri.flatMap((g, i) => {
      const calcolato = p.giri.find(x => x.automezzo.id === g.automezzoId) ?? null
      const mezzo = calcolato?.automezzo ?? p.mezziDisponibili.find(m => m.id === g.automezzoId)
      const trasportatoreId = this.trasportatoreDi(g.automezzoId)
      if (!mezzo || !trasportatoreId) return []
      const tappe = g.ritiroIds.flatMap(id => this.ritiri().get(id) ?? [])
      return [
        {
          mezzo,
          colore: COLORI_GIRI[i % COLORI_GIRI.length],
          trasportatoreId,
          autistaId: g.autistaId,
          autisti: this.autistiPer(
            p.autistiDisponibili.filter(
              a => a.trasportatoreId === trasportatoreId && !esclusi.has(a.id)
            ),
            g.autistaId,
            calcolato
          ),
          tappe,
          calcolato,
          errori: this.errori().perMezzo.get(g.automezzoId) ?? [],
          conBloccate: tappe.some(t => t.bloccata),
          autistaModificabile: tappe.some(
            t => !t.bloccata || (t.motivoBlocco === 'MANUALE' && !t.autistaSalvato)
          ),
          accetta: t => this.ritiri().get(t.data)?.trasportatoreId === trasportatoreId,
        },
      ]
    })
  })

  /** Ogni ritiro che non e' in un giro sta qui: nessuno puo' sparire dalla pagina. */
  readonly fuori = computed(() => {
    const inGiro = new Set(this.bozza().giri.flatMap(g => g.ritiroIds))
    return [...this.ritiri().values()].filter(r => !inGiro.has(r.ritiroId))
  })

  /** Le colonne in pagina: i giri e, in fondo, i non assegnati (null). */
  readonly sezioni = computed<Array<Colonna | null>>(() => [...this.colonne(), null])

  readonly confermabile = computed(
    () => this.attesa() === null && this.ciSonoRitiri() && !this.proposta()?.errori.length
  )

  readonly dettaglio = computed(() => {
    const id = this.selezionato()
    return id ? (this.ritiri().get(id) ?? null) : null
  })

  readonly linee = computed<LineaMappa[]>(() => {
    const depositi = this.proposta()?.depositi ?? []
    return this.colonne().map(c => {
      const d = depositi.find(x => x.trasportatoreId === c.trasportatoreId)
      return {
        id: c.mezzo.id,
        colore: c.colore,
        punti: c.tappe.flatMap((t, i) => this.punto(t, i + 1, c.mezzo.targa)),
        deposito:
          d && d.latitudine !== null && d.longitudine !== null
            ? {
                id: d.trasportatoreId,
                lat: d.latitudine,
                lon: d.longitudine,
                etichetta: d.etichetta,
              }
            : null,
      }
    })
  })
  readonly puntiSciolti = computed(() => this.fuori().flatMap(r => this.punto(r)))

  /** Proposta o valutazione in volo: una richiesta nuova la annulla, cosi' vale solo l'ultima. */
  private inVolo?: Subscription
  private ultimaValida: Bozza = BOZZA_VUOTA
  private ritiroDelMenu: string | null = null
  private uscito = false
  private ripristinaFocus: () => void = () => undefined

  ngOnDestroy(): void {
    this.uscito = true
    this.inVolo?.unsubscribe()
  }

  /** Correzioni, sblocchi e autisti esclusi stanno solo in questa pagina: uscendo si perdono. */
  private nonSalvato(): boolean {
    const { corretta, sbloccati, esclusi } = this.bozza()
    return corretta || sbloccati.length > 0 || esclusi.length > 0
  }

  /** Usato dalla rotta (`canDeactivate`): le correzioni non confermate non sono salvate. */
  puoUscire(): boolean | Promise<boolean> {
    // Cambiando pagina una conferma partita prosegue da sola; senza sessione restare non servirebbe.
    if (!this.nonSalvato() || this.attesa() === 'CONFERMA' || !this.auth.isAuthenticated())
      return true
    return new Promise(rispondi => {
      const uscita: Scarto = {
        testo:
          'I giri non sono confermati: se esci perdi le correzioni, gli sblocchi e gli autisti esclusi.',
        etichetta: 'Esci senza confermare',
        azione: () => rispondi(true),
        annulla: () => rispondi(false),
      }
      const aperta = this.daScartare()
      if (!aperta) return this.seNonScarta(uscita, true)
      // Con un secondo «Indietro» il router ha gia' lasciato cadere la prima uscita: la domanda
      // aperta passa a questa, altrimenti «Esci senza confermare» non porterebbe da nessuna parte.
      aperta.annulla?.()
      this.daScartare.set(uscita)
    })
  }

  /**
   * Scheda chiusa o ricaricata dall'utente: qui l'avviso puo' darlo solo il browser. Vale anche con
   * una conferma in corso, di cui altrimenti non si vedrebbe l'esito. Tace se a ricaricare e' l'app.
   */
  @HostListener('window:beforeunload', ['$event'])
  primaDiChiudere(evento: Event): void {
    const daPerdere = this.nonSalvato() || this.attesa() === 'CONFERMA'
    if (daPerdere && !this.ricaricaVoluta.inCorso) evento.preventDefault()
  }

  cambiaData(d: string | null): void {
    const nuova = d ?? ''
    if (this.attesa() === 'CONFERMA' || nuova === this.data()) return
    const scarto: Scarto = {
      testo:
        'Se cambi giorno questa anteprima si chiude: perdi le correzioni, gli sblocchi e gli autisti esclusi.',
      etichetta: 'Scarta e cambia giorno',
      azione: () => {
        this.data.set(nuova)
        this.svuota()
        this.pulisciMessaggi()
        // Chi torna indietro da un'altra pagina ritrova questo giorno. Cambia solo la query: la
        // pagina resta la stessa e `canDeactivate` non viene chiamato.
        void this.router.navigate([], {
          relativeTo: this.rotta,
          queryParams: { data: nuova || null },
          replaceUrl: true,
        })
      },
      // `data` non e' cambiata, quindi ngModel non riscriverebbe il campo.
      annulla: () => this.campoData?.writeValue(this.data()),
    }
    // Un altro giorno riparte da zero, quindi si perdono anche sblocchi ed esclusioni.
    this.seNonScarta(scarto, this.nonSalvato())
    // Il campo ha gia' perso il focus, e ridarglielo aprirebbe il calendario: va al suo pulsante.
    if (this.daScartare()) this.ripristinaFocus = () => this.focus('pg-data')
  }

  proponi(): void {
    this.riproponi(() => {
      const { sbloccati, esclusi } = this.bozza()
      this.chiediProposta({ sbloccati, esclusi })
    })
  }

  sblocca(ritiroId: string): void {
    if (this.ferma()) return
    this.riproponi(() => {
      const { sbloccati, esclusi } = this.bozza()
      this.chiediProposta({ sbloccati: [...new Set([...sbloccati, ritiroId])], esclusi }, ritiroId)
    })
  }

  /**
   * Mette il ritiro nel giro del mezzo (null = non assegnati) alla posizione `indice`, contata senza
   * il ritiro stesso. Un mezzo ancora senza giro ne apre uno; un giro rimasto vuoto non esce.
   */
  sposta(ritiroId: string, automezzoId: string | null, indice: number): void {
    const ritiro = this.ritiri().get(ritiroId)
    // Alla conferma un ritiro bloccato tiene il suo mezzo: spostarlo qui sarebbe una correzione persa.
    if (this.ferma() || !ritiro || ritiro.bloccata) return
    if (automezzoId !== null && this.trasportatoreDi(automezzoId) !== ritiro.trasportatoreId) return
    const { giri } = this.bozza()
    const partenza = giri.find(g => g.ritiroIds.includes(ritiroId))
    if ((partenza?.automezzoId ?? null) === automezzoId) {
      if (!partenza || partenza.ritiroIds.indexOf(ritiroId) === indice) return
    }

    const nuovi = giri.map(g => ({ ...g, ritiroIds: g.ritiroIds.filter(id => id !== ritiroId) }))
    let posizione = 0
    if (automezzoId !== null) {
      let arrivo = nuovi.find(g => g.automezzoId === automezzoId)
      if (!arrivo) {
        arrivo = { automezzoId, autistaId: null, ritiroIds: [] }
        nuovi.push(arrivo)
      }
      arrivo.ritiroIds.splice(indice, 0, ritiroId)
      posizione = arrivo.ritiroIds.indexOf(ritiroId) + 1
    }
    this.correggi({ giri: nuovi.filter(g => g.ritiroIds.length > 0) }, ritiroId)
    this.annuncio.set(
      automezzoId === null
        ? `${ritiro.produttore}: fra i non assegnati`
        : `${ritiro.produttore}: tappa ${posizione} del giro ${this.targa(automezzoId)}`
    )
  }

  /** `sposta` dalla tastiera: il focus segue la tappa. */
  muovi(ritiroId: string, automezzoId: string, indice: number, freccia: 'su' | 'giu'): void {
    this.sposta(ritiroId, automezzoId, indice)
    this.focusTappa(ritiroId, freccia === 'su' ? ['su', 'giu'] : ['giu', 'su'])
  }

  rilascia(e: { item: { data: string }; currentIndex: number }, automezzoId: string | null): void {
    this.sposta(e.item.data, automezzoId, e.currentIndex)
  }

  cambiaAutista(automezzoId: string, autistaId: string | null): void {
    if (this.ferma()) return
    this.correggi({
      giri: this.bozza().giri.map(g => (g.automezzoId === automezzoId ? { ...g, autistaId } : g)),
    })
  }

  /**
   * L'autista non lavora in quel giorno: non viene piu' proposto ed esce da tutti i giri, anche da
   * quelli con tutte le tappe bloccate (il backend non riconosce piu' un autista escluso).
   */
  escludiAutista(automezzoId: string): void {
    const colonna = this.colonne().find(c => c.mezzo.id === automezzoId)
    const id = colonna?.autistaId
    if (this.ferma() || !colonna || !id) return
    const etichetta =
      this.proposta()?.autistiDisponibili.find(a => a.id === id)?.etichetta ??
      colonna.calcolato?.autista?.etichetta ??
      'Autista'
    const { giri, esclusi } = this.bozza()
    this.correggi({
      giri: giri.map(g => (g.autistaId === id ? { ...g, autistaId: null } : g)),
      esclusi: [...esclusi, { id, etichetta }],
    })
    this.focus(`pg-autista-${automezzoId}`)
  }

  riammettiAutista(id: string): void {
    if (this.ferma()) return
    const esclusi = this.bozza().esclusi.filter(a => a.id !== id)
    if (this.proposta()) this.correggi({ esclusi })
    else this.azzera({ sbloccati: this.bozza().sbloccati, esclusi })
    this.focus('pg-proponi')
  }

  conferma(): void {
    const p = this.proposta()
    if (!p || !this.confermabile() || this.daScartare()) return
    if (p.giri.some(g => g.tappe.length > 0)) {
      this.inviaConferma(p)
      return
    }
    const liberi = this.liberi(p)
    this.ripristinaFocus = catturaFocus()
    this.daScartare.set({
      titolo: 'Confermare senza giri?',
      testo: !liberi
        ? 'Nessun ritiro è in un giro, e i ritiri bloccati non cambiano.'
        : `Nessun ritiro è in un giro. Se confermi, ${
            liberi === 1 ? '1 ritiro resta' : `${liberi} ritiri restano`
          } senza mezzo, autista e ordine.`,
      etichetta: 'Conferma senza giri',
      azione: () => this.inviaConferma(p),
    })
  }

  /** I ritiri che, fuori dai giri, la conferma lascia senza mezzo: i bloccati tengono i loro dati. */
  private liberi(p: PropostaGiriVista): number {
    return p.nonAssegnati.filter(r => !r.bloccata).length
  }

  private esito(p: PropostaGiriVista, aggiornati: number): string {
    const giorno = dataItaliana(p.data)
    if (p.giri.some(g => g.tappe.length > 0)) {
      const ritiri = aggiornati === 1 ? '1 ritiro aggiornato' : `${aggiornati} ritiri aggiornati`
      return `Giri confermati per il ${giorno}: ${ritiri}.`
    }
    const liberi = this.liberi(p)
    if (!liberi) return `Nessun giro per il ${giorno}: i ritiri bloccati non cambiano.`
    const ritiri = liberi === 1 ? '1 ritiro lasciato' : `${liberi} ritiri lasciati`
    return `Nessun giro per il ${giorno}: ${ritiri} senza mezzo.`
  }

  private inviaConferma(p: PropostaGiriVista): void {
    this.pulisciMessaggi()
    this.attesa.set('CONFERMA')
    const { sbloccati, esclusi } = this.bozza()
    // Senza `inVolo`: una conferma partita non si annulla uscendo dalla pagina.
    this.servizio
      .conferma({
        data: p.data,
        ...(sbloccati.length ? { sbloccati } : {}),
        giri: p.giri
          .filter(g => g.tappe.length > 0)
          .map(g => ({
            automezzoId: g.automezzo.id,
            autistaId: g.autista?.id ?? null,
            tappe: g.tappe.map(versionato),
          })),
        nonAssegnati: p.nonAssegnati.map(versionato),
      })
      .subscribe({
        next: ({ aggiornati }) => {
          this.svuota()
          const testo = this.esito(p, aggiornati)
          this.messaggio.set(testo)
          this.toast.success(testo)
          // Il pulsante premuto non c'e' piu'.
          this.messaggioRef?.nativeElement.focus()
        },
        error: (err: { status?: number }) => {
          this.attesa.set(null)
          // Fuori dalla pagina l'esito si vede solo in un toast, e una nuova proposta non serve.
          if (this.uscito) {
            const perche =
              err.status === 409
                ? 'alcuni ritiri sono cambiati nel frattempo.'
                : messaggioErroreRitiri(err, 'riprova da «Pianifica giri».')
            this.toast.error(`Giri non confermati per il ${dataItaliana(p.data)}: ${perche}`)
            return
          }
          if (err.status === 409) {
            this.chiediProposta({ sbloccati, esclusi }, undefined, () => {
              // Le versioni in pagina sono superate: confermarle darebbe di nuovo 409.
              this.svuota()
              this.azzera({ sbloccati, esclusi })
              this.messaggio.set(
                'Alcuni ritiri sono cambiati nel frattempo: premi «Proponi giri» per riprovare.'
              )
            })
            this.messaggio.set('Alcuni ritiri sono cambiati nel frattempo: ripropongo i giri.')
            return
          }
          this.errore.set(messaggioErroreRitiri(err, 'Impossibile confermare i giri.'))
        },
      })
  }

  apriSposta(evento: Event, ritiroId: string): void {
    const p = this.proposta()
    const ritiro = this.ritiri().get(ritiroId)
    if (!p || !ritiro) return
    const { giri } = this.bozza()
    const suo = (mezzoId: string): boolean =>
      this.trasportatoreDi(mezzoId) === ritiro.trasportatoreId
    const attuale = giri.find(g => g.ritiroIds.includes(ritiroId))
    const voce = (label: string, mezzoId: string | null, indice: number): MenuItem => ({
      label,
      command: () => this.sposta(ritiroId, mezzoId, indice),
    })
    this.ritiroDelMenu = ritiroId
    const voci = [
      ...giri
        .filter(g => g !== attuale && suo(g.automezzoId))
        .map(g => voce(`Giro ${this.targa(g.automezzoId)}`, g.automezzoId, g.ritiroIds.length)),
      ...p.mezziDisponibili
        .filter(m => suo(m.id) && !giri.some(g => g.automezzoId === m.id))
        .map(m => voce(`Nuovo giro con ${m.targa}`, m.id, 0)),
      ...(attuale ? [voce('Non assegnati', null, 0)] : []),
    ]
    this.vociSposta.set(
      voci.length ? voci : [{ label: 'Nessun mezzo del suo trasportatore', disabled: true }]
    )
    this.menu?.toggle(evento)
  }

  /** Il focus torna alla tappa (che intanto puo' aver cambiato colonna), se non e' gia' altrove. */
  menuChiuso(): void {
    const attivo = document.activeElement
    if (this.ritiroDelMenu && (!attivo || attivo === document.body || attivo.closest('.p-menu'))) {
      this.focusTappa(this.ritiroDelMenu)
    }
    this.ritiroDelMenu = null
  }

  mostraDettaglio(ritiroId: string): void {
    this.selezionato.set(ritiroId)
    // Di fianco alle colonne si porta in vista la tappa; su una colonna sola il dettaglio sta sotto
    // la mappa e si scorre fino a li'. Mai tutti e due: l'ultimo scorrimento annullerebbe l'altro.
    const unaColonna = matchMedia('(max-width: 1024px)').matches
    setTimeout(() => {
      if (!unaColonna) this.trova(`pg-tappa-${ritiroId}`)?.scrollIntoView({ block: 'nearest' })
      this.host.nativeElement
        .querySelector<HTMLElement>('#pg-dettaglio-titolo')
        ?.focus({ preventScroll: !unaColonna })
    })
  }

  chiudiDettaglio(): void {
    const id = this.selezionato()
    this.selezionato.set(null)
    if (id) this.focus(`pg-dettagli-${id}`)
  }

  annullaScarto(): void {
    this.chiudiScarto()?.annulla?.()
  }

  confermaScarto(): void {
    this.chiudiScarto()?.azione()
  }

  /** «1.250 / 3.500», o il solo carico se la portata non e' registrata (c'e' gia' l'avviso). */
  carico({ calcolato, mezzo }: Colonna): string {
    const kg = calcolato ? this.numero(calcolato.caricoKg) : '–'
    return mezzo.portataKg === null ? kg : `${kg} / ${this.numero(mezzo.portataKg)}`
  }

  /** Perche' il ritiro non e' in un giro, secondo l'ultima risposta. */
  motivo(r: RitiroInAnteprima): MotivoMostrato | null {
    const inGiro = this.bozza().giri.some(g => g.ritiroIds.includes(r.ritiroId))
    return !inGiro && 'motivo' in r ? motivoMostrato(r) : null
  }

  private chiudiScarto(): Scarto | null {
    const scarto = this.daScartare()
    this.daScartare.set(null)
    if (scarto) this.ripristinaFocus()
    return scarto
  }

  private riproponi(azione: () => void): void {
    this.seNonScarta({
      testo:
        'I giri vengono calcolati di nuovo e le correzioni fatte in questa anteprima vanno perse.',
      etichetta: 'Scarta e riproponi',
      azione,
    })
  }

  private seNonScarta(scarto: Scarto, chiedi = this.bozza().corretta): void {
    // Una domanda alla volta: la seconda farebbe perdere l'annullamento della prima.
    if (this.daScartare()) return
    if (!chiedi) {
      scarto.azione()
      return
    }
    this.ripristinaFocus = catturaFocus()
    this.daScartare.set(scarto)
  }

  private chiediProposta(
    scelte: Pick<Bozza, 'sbloccati' | 'esclusi'>,
    ritiroDaSeguire?: string,
    seFallisce?: () => void
  ): void {
    if (!this.data()) return
    this.pulisciMessaggi()
    this.invia(
      'PROPOSTA',
      this.servizio.proponi({ data: this.data(), ...this.opzioni(scelte) }),
      { ...scelte, corretta: false },
      'Impossibile proporre i giri.',
      ritiroDaSeguire,
      seFallisce
    )
  }

  private correggi(modifica: Partial<Bozza>, ritiroDaSeguire?: string): void {
    const p = this.proposta()
    if (!p) return
    const bozza: Bozza = { ...this.bozza(), ...modifica, corretta: true }
    this.pulisciMessaggi()
    this.bozza.set(bozza)
    this.invia(
      'VALUTA',
      this.servizio.valuta({ data: p.data, ...this.opzioni(bozza), giri: bozza.giri }),
      bozza,
      'Impossibile ricalcolare i giri: le ultime correzioni non sono state applicate.',
      ritiroDaSeguire
    )
  }

  private invia(
    tipo: 'PROPOSTA' | 'VALUTA',
    richiesta: Observable<PropostaGiriVista>,
    scelte: Omit<Bozza, 'giri'> & { giri?: GiroAssegnato[] },
    ripiego: string,
    ritiroDaSeguire?: string,
    seFallisce?: () => void
  ): void {
    this.inVolo?.unsubscribe()
    // Una proposta che annulla una correzione in volo riparte dall'ultima situazione valida.
    if (tipo === 'PROPOSTA') this.bozza.set(this.ultimaValida)
    this.attesa.set(tipo)
    this.inVolo = richiesta.subscribe({
      next: p => {
        this.attesa.set(null)
        this.proposta.set(p)
        this.ultimaValida = {
          giri: giriDa(p),
          sbloccati: scelte.sbloccati,
          esclusi: scelte.esclusi,
          corretta: scelte.corretta,
        }
        this.bozza.set(this.ultimaValida)
        this.segnalaRespinti(scelte.giri ?? [], p)
        if (tipo === 'PROPOSTA') this.annuncio.set(this.riassunto(p))
        this.riprendiFocus(tipo, ritiroDaSeguire)
      },
      error: (err: unknown) => {
        this.attesa.set(null)
        this.bozza.set(this.ultimaValida)
        this.errore.set(messaggioErroreRitiri(err, ripiego))
        seFallisce?.()
        this.riprendiFocus(tipo, ritiroDaSeguire)
      },
    })
  }

  /**
   * Il focus va ripreso solo se si e' perso: la risposta ha ridisegnato la tappa altrove, o il
   * pulsante premuto si e' disabilitato durante l'attesa.
   */
  private riprendiFocus(tipo: 'PROPOSTA' | 'VALUTA', ritiroId?: string): void {
    setTimeout(() => {
      if (document.activeElement !== document.body) return
      if (ritiroId && this.trova(`pg-tappa-${ritiroId}`)) this.focusTappa(ritiroId)
      else if (tipo === 'PROPOSTA') this.focus('pg-proponi')
    })
  }

  private riassunto(p: PropostaGiriVista): string {
    if (!p.giri.length && !p.nonAssegnati.length) return ''
    const giri = p.giri.length === 1 ? '1 giro' : `${p.giri.length} giri`
    const fuori =
      p.nonAssegnati.length === 1
        ? '1 ritiro non assegnato'
        : `${p.nonAssegnati.length} ritiri non assegnati`
    return `Proposta pronta: ${giri}, ${fuori}.`
  }

  /** Ritiri messi in un giro dall'ufficio che il server tiene fra i non assegnati. */
  private segnalaRespinti(giri: GiroAssegnato[], p: PropostaGiriVista): void {
    const chiesti = new Set(giri.flatMap(g => g.ritiroIds))
    const respinti = p.nonAssegnati.filter(r => chiesti.has(r.ritiroId))
    if (!respinti.length) return
    this.messaggio.set(
      respinti
        .map(r => `${r.produttore} resta fra i non assegnati: ${TESTO_MOTIVO[motivoMostrato(r)]}.`)
        .join(' ')
    )
  }

  private opzioni({ sbloccati, esclusi }: Pick<Bozza, 'sbloccati' | 'esclusi'>) {
    return {
      ...(sbloccati.length ? { sbloccati } : {}),
      ...(esclusi.length ? { autistiEsclusi: esclusi.map(a => a.id) } : {}),
    }
  }

  private autistiPer(
    disponibili: AutistaDisponibile[],
    autistaId: string | null,
    calcolato: GiroVista | null
  ): Colonna['autisti'] {
    const voci = disponibili.map(a => ({
      id: a.id,
      testo: a.adrValido ? a.etichetta : `${a.etichetta} (senza ADR)`,
    }))
    // L'autista di un ritiro bloccato puo' non essere piu' disponibile: resta comunque visibile.
    if (autistaId && !voci.some(v => v.id === autistaId)) {
      const noto = calcolato?.autista?.id === autistaId ? calcolato.autista.etichetta : 'Autista'
      voci.push({ id: autistaId, testo: `${noto} (non disponibile)` })
    }
    return voci
  }

  private punto(r: RitiroInAnteprima, numero?: number, targa?: string): PuntoMappa[] {
    if (r.latitudine === null || r.longitudine === null) return []
    return [
      {
        id: r.ritiroId,
        lat: r.latitudine,
        lon: r.longitudine,
        etichetta: `${r.produttore}, ${r.comune}${targa ? `, mezzo ${targa}` : ''}`,
        numero,
      },
    ]
  }

  private targa(automezzoId: string): string {
    const p = this.proposta()
    return (
      p?.giri.find(g => g.automezzo.id === automezzoId)?.automezzo.targa ??
      p?.mezziDisponibili.find(m => m.id === automezzoId)?.targa ??
      ''
    )
  }

  private trasportatoreDi(automezzoId: string): string | undefined {
    const p = this.proposta()
    return (
      p?.giri.find(g => g.automezzo.id === automezzoId)?.trasportatoreId ??
      p?.mezziDisponibili.find(m => m.id === automezzoId)?.trasportatoreId
    )
  }

  private svuota(): void {
    this.inVolo?.unsubscribe()
    this.attesa.set(null)
    this.proposta.set(null)
    this.azzera(BOZZA_VUOTA)
    this.selezionato.set(null)
  }

  /** Nessun giro in pagina, con le scelte che valgono per la prossima proposta. */
  private azzera({ sbloccati, esclusi }: Pick<Bozza, 'sbloccati' | 'esclusi'>): void {
    this.ultimaValida = { ...BOZZA_VUOTA, sbloccati, esclusi }
    this.bozza.set(this.ultimaValida)
  }

  private pulisciMessaggi(): void {
    this.errore.set(null)
    this.messaggio.set('')
    this.annuncio.set('')
  }

  private trova(testid: string): HTMLElement | null {
    return this.host.nativeElement.querySelector<HTMLElement>(`[data-testid="${testid}"]`)
  }

  private focusTappa(ritiroId: string, comandi: string[] = []): void {
    this.focus(...[...comandi, 'sposta', 'dettagli'].map(c => `pg-${c}-${ritiroId}`))
  }

  /** Dopo il ridisegno, il primo dei comandi presente e attivo prende il focus. */
  private focus(...testid: string[]): void {
    setTimeout(() => {
      for (const id of testid) {
        const el = this.trova(id)
        const comando = el?.matches('p-button, app-campo-data') ? el.querySelector('button') : el
        if (!comando || comando.matches(':disabled')) continue
        comando.focus()
        return
      }
    })
  }
}
