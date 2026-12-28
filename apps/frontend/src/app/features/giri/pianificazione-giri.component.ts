/**
 * «Pianifica giri»: propone i giri di un giorno, l'ufficio li corregge e li conferma. L'anteprima
 * non e' salvata: ogni correzione passa da `/giri/valuta` e la pagina segue la risposta del server
 * (un ritiro senza coordinate, per esempio, torna fra i non assegnati). Solo la conferma scrive.
 * Ogni correzione si fa anche da tastiera: menu «Sposta in…» e frecce al posto del trascinamento.
 */
import { DragDropModule } from '@angular/cdk/drag-drop'
import { CommonModule } from '@angular/common'
import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  OnDestroy,
  ViewChild,
  computed,
  inject,
  signal,
} from '@angular/core'
import { FormsModule } from '@angular/forms'
import { MenuItem } from 'primeng/api'
import { ButtonModule } from 'primeng/button'
import { DialogModule } from 'primeng/dialog'
import { Menu, MenuModule } from 'primeng/menu'
import { Observable, Subscription } from 'rxjs'
import { AuthService } from '../../core/services/auth.service'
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
  NonAssegnatoVista,
  PropostaGiriVista,
  RitiroVersionato,
  TappaVista,
  testoErrore,
  TESTO_AVVISO_GIRO,
  TESTO_AVVISO_TAPPA,
  TESTO_MOTIVO,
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
  bloccate: 'NESSUNA' | 'ALCUNE' | 'TUTTE'
}

const BOZZA_VUOTA: Bozza = { giri: [], sbloccati: [], esclusi: [], corretta: false }

const domaniIso = (): string => {
  const d = new Date()
  d.setDate(d.getDate() + 1)
  return oggiIso(d)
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
            Nessun ritiro da pianificare per il {{ dataItaliana(p.data) }}.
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
                        [disabled]="ferma() || c.bloccate === 'TUTTE'"
                        [attr.aria-describedby]="
                          c.bloccate === 'NESSUNA' ? null : 'pg-nota-' + c.mezzo.id
                        "
                        [attr.data-testid]="'pg-autista-' + c.mezzo.id"
                      >
                        <option value="">Nessun autista</option>
                        @for (a of c.autisti; track a.id) {
                          <option [value]="a.id">{{ a.testo }}</option>
                        }
                      </select>
                      @if (c.autistaId && c.bloccate !== 'TUTTE') {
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
                    @if (c.bloccate !== 'NESSUNA') {
                      <p class="nota nota--piccola" [id]="'pg-nota-' + c.mezzo.id">
                        {{
                          c.bloccate === 'TUTTE'
                            ? 'Tutte le tappe sono bloccate: mezzo e autista restano quelli salvati.'
                            : 'Le tappe bloccate tengono mezzo e autista salvati.'
                        }}
                      </p>
                    }
                    @for (e of c.errori; track e) {
                      <p class="field-error">{{ e }}</p>
                    }
                    @for (a of c.calcolato?.avvisi ?? []; track a) {
                      <p class="avviso">{{ testoAvvisoGiro[a] }}</p>
                    }
                  } @else {
                    <h2 class="targa">Non assegnati</h2>
                  }
                  <!-- Il cdkDrag sta qui, non in un ng-template a parte: da li' non vedrebbe la sua lista. -->
                  <ol
                    class="tappe"
                    cdkDropList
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
                          <p class="avviso">{{ m }}</p>
                        }
                        @for (e of errori().perRitiro.get(t.ritiroId) ?? []; track e) {
                          <p class="field-error">{{ e }}</p>
                        }
                        @for (a of t.avvisi; track a) {
                          <p class="avviso">{{ testoAvvisoTappa[a] }}</p>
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
            <h2 id="pg-terzi-titolo" class="targa">Ritiri di altri trasportatori</h2>
            <p class="nota">Non entrano nei giri: li esegue un trasportatore esterno.</p>
            <ul>
              @for (r of p.ritiriTerzi; track r.ritiroId) {
                <li>{{ r.produttore }}, {{ r.comune }}: {{ r.trasportatore }}</li>
              }
            </ul>
          </section>
        }
      }
    </section>

    <p-menu
      #menuSposta
      [popup]="true"
      appendTo="body"
      [model]="vociSposta()"
      (onHide)="menuChiuso()"
    />

    @if (daScartare(); as azione) {
      <p-dialog
        [visible]="true"
        (visibleChange)="!$event && chiudiScarto()"
        header="Scartare le correzioni?"
        [modal]="true"
        [style]="{ width: '480px', maxWidth: '95vw' }"
        closeAriaLabel="Chiudi senza procedere"
      >
        <p class="nota">
          I giri vengono calcolati di nuovo e le correzioni fatte in questa anteprima vanno perse.
        </p>
        <div class="azioni">
          <p-button
            label="Torna indietro"
            [text]="true"
            [autofocus]="true"
            (onClick)="chiudiScarto()"
            data-testid="pg-scarta-indietro"
          ></p-button>
          <p-button
            label="Scarta e riproponi"
            (onClick)="chiudiScarto(); azione()"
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
      .elenco-errori {
        margin: 0 0 var(--spacing-sm);
        padding-left: 1.25rem;
        color: var(--color-danger);
        font-size: var(--font-size-sm);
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
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef)

  @ViewChild('menuSposta') private menu?: Menu
  @ViewChild('messaggioRef') private messaggioRef?: ElementRef<HTMLElement>

  readonly puoScrivere = computed(() => puoCreareFir(this.auth.currentUser()?.role))
  readonly data = signal(domaniIso())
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
  /** Azione che scarterebbe le correzioni, in attesa del si' dell'utente. */
  readonly daScartare = signal<(() => void) | null>(null)

  readonly testoAvvisoGiro = TESTO_AVVISO_GIRO
  readonly testoAvvisoTappa = TESTO_AVVISO_TAPPA
  readonly fascia = ETICHETTA_FASCIA
  readonly dataItaliana = dataItaliana
  readonly numero = (n: number): string => quantitaItaliana(String(n))

  /** Proposta o conferma in corso: l'anteprima sta per essere sostituita, niente correzioni. */
  readonly ferma = computed(() => this.attesa() === 'PROPOSTA' || this.attesa() === 'CONFERMA')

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
      const trasportatoreId =
        calcolato?.trasportatoreId ??
        p.mezziDisponibili.find(m => m.id === g.automezzoId)?.trasportatoreId
      if (!mezzo || !trasportatoreId) return []
      const tappe = g.ritiroIds.flatMap(id => this.ritiri().get(id) ?? [])
      const bloccate = tappe.filter(t => t.bloccata).length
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
          bloccate: bloccate === 0 ? 'NESSUNA' : bloccate === tappe.length ? 'TUTTE' : 'ALCUNE',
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
        punti: c.tappe.flatMap((t, i) => this.punto(t, i + 1)),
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
  private ripristinaFocus: () => void = () => undefined

  ngOnDestroy(): void {
    this.inVolo?.unsubscribe()
  }

  cambiaData(d: string | null): void {
    if (this.attesa() === 'CONFERMA' || (d ?? '') === this.data()) return
    this.data.set(d ?? '')
    this.svuota()
    this.pulisciMessaggi()
  }

  proponi(): void {
    this.seNonScarta(() => {
      const { sbloccati, esclusi } = this.bozza()
      this.chiediProposta({ sbloccati, esclusi })
    })
  }

  sblocca(ritiroId: string): void {
    if (this.ferma()) return
    this.seNonScarta(() => {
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
    // La conferma non riscrive i ritiri bloccati: spostarli qui sarebbe una correzione persa.
    if (this.ferma() || !ritiro || ritiro.bloccata) return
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

  /** L'autista non lavora in quel giorno: esce da ogni giro e non viene piu' proposto. */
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
    this.correggi({ esclusi: this.bozza().esclusi.filter(a => a.id !== id) })
    this.focus('pg-proponi')
  }

  conferma(): void {
    const p = this.proposta()
    if (!p || !this.confermabile()) return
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
          const testo = `Giri confermati per il ${dataItaliana(p.data)}: ${
            aggiornati === 1 ? '1 ritiro aggiornato' : `${aggiornati} ritiri aggiornati`
          }.`
          this.messaggio.set(testo)
          this.toast.success(testo)
          // Il pulsante premuto non c'e' piu'.
          this.messaggioRef?.nativeElement.focus()
        },
        error: (err: { status?: number }) => {
          this.attesa.set(null)
          if (err.status === 409) {
            this.chiediProposta({ sbloccati, esclusi })
            this.messaggio.set('Alcuni ritiri sono cambiati nel frattempo: ripropongo i giri.')
            return
          }
          this.errore.set(messaggioErroreRitiri(err, 'Impossibile confermare i giri.'))
        },
      })
  }

  apriSposta(evento: Event, ritiroId: string): void {
    const p = this.proposta()
    if (!p) return
    const { giri } = this.bozza()
    const attuale = giri.find(g => g.ritiroIds.includes(ritiroId))
    const voce = (label: string, mezzoId: string | null, indice: number): MenuItem => ({
      label,
      command: () => this.sposta(ritiroId, mezzoId, indice),
    })
    this.ritiroDelMenu = ritiroId
    this.vociSposta.set([
      ...giri
        .filter(g => g !== attuale)
        .map(g => voce(`Giro ${this.targa(g.automezzoId)}`, g.automezzoId, g.ritiroIds.length)),
      ...p.mezziDisponibili
        .filter(m => !giri.some(g => g.automezzoId === m.id))
        .map(m => voce(`Nuovo giro con ${m.targa}`, m.id, 0)),
      ...(attuale ? [voce('Non assegnati', null, 0)] : []),
    ])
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
    setTimeout(() => {
      this.trova(`pg-tappa-${ritiroId}`)?.scrollIntoView({ block: 'nearest' })
      this.host.nativeElement.querySelector<HTMLElement>('#pg-dettaglio-titolo')?.focus()
    })
  }

  chiudiDettaglio(): void {
    const id = this.selezionato()
    this.selezionato.set(null)
    if (id) this.focus(`pg-dettagli-${id}`)
  }

  chiudiScarto(): void {
    this.daScartare.set(null)
    this.ripristinaFocus()
  }

  /** «1.250 / 3.500», o il solo carico se la portata non e' registrata (c'e' gia' l'avviso). */
  carico({ calcolato, mezzo }: Colonna): string {
    const kg = calcolato ? this.numero(calcolato.caricoKg) : '–'
    return mezzo.portataKg === null ? kg : `${kg} / ${this.numero(mezzo.portataKg)}`
  }

  /** Perche' il ritiro non e' in un giro, secondo l'ultima risposta. */
  motivo(r: RitiroInAnteprima): string | null {
    const inGiro = this.bozza().giri.some(g => g.ritiroIds.includes(r.ritiroId))
    return !inGiro && 'motivo' in r ? TESTO_MOTIVO[r.motivo] : null
  }

  private seNonScarta(azione: () => void): void {
    if (!this.bozza().corretta) {
      azione()
      return
    }
    this.ripristinaFocus = catturaFocus()
    this.daScartare.set(azione)
  }

  private chiediProposta(
    scelte: Pick<Bozza, 'sbloccati' | 'esclusi'>,
    ritiroDaSeguire?: string
  ): void {
    if (!this.data()) return
    this.pulisciMessaggi()
    this.invia(
      'PROPOSTA',
      this.servizio.proponi({ data: this.data(), ...this.opzioni(scelte) }),
      { ...scelte, corretta: false },
      'Impossibile proporre i giri.',
      ritiroDaSeguire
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
    ritiroDaSeguire?: string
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
        // Se la risposta ha ridisegnato la tappa altrove, il focus la segue; altrimenti resta dov'e'.
        setTimeout(() => {
          if (ritiroDaSeguire && document.activeElement === document.body) {
            this.focusTappa(ritiroDaSeguire)
          }
        })
      },
      error: (err: unknown) => {
        this.attesa.set(null)
        this.bozza.set(this.ultimaValida)
        this.errore.set(messaggioErroreRitiri(err, ripiego))
      },
    })
  }

  /** Ritiri messi in un giro dall'ufficio che il server tiene fra i non assegnati. */
  private segnalaRespinti(giri: GiroAssegnato[], p: PropostaGiriVista): void {
    const chiesti = new Set(giri.flatMap(g => g.ritiroIds))
    const respinti = p.nonAssegnati.filter(r => chiesti.has(r.ritiroId))
    if (!respinti.length) return
    this.messaggio.set(
      respinti
        .map(r => `${r.produttore} resta fra i non assegnati: ${TESTO_MOTIVO[r.motivo]}.`)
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

  private punto(r: RitiroInAnteprima, numero?: number): PuntoMappa[] {
    if (r.latitudine === null || r.longitudine === null) return []
    return [
      {
        id: r.ritiroId,
        lat: r.latitudine,
        lon: r.longitudine,
        etichetta: `${r.produttore}, ${r.comune}`,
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

  private svuota(): void {
    this.inVolo?.unsubscribe()
    this.attesa.set(null)
    this.proposta.set(null)
    this.ultimaValida = BOZZA_VUOTA
    this.bozza.set(BOZZA_VUOTA)
    this.selezionato.set(null)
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
        const comando = el?.matches('p-button') ? el.querySelector('button') : el
        if (!comando || comando.matches(':disabled')) continue
        comando.focus()
        return
      }
    })
  }
}
