import { Component, ElementRef, Input, OnChanges, computed, inject, signal } from '@angular/core'
import { FormsModule } from '@angular/forms'
import { RouterLink } from '@angular/router'
import { ToastService } from '../../../core/services/toast.service'
import {
  CaricamentoDaConfermare,
  ConfermaCopiaCartaceaComponent,
  MOTIVO_CARICAMENTO_IN_CORSO,
  MESSAGGIO_SCANSIONE_RICONOSCIUTA,
  RichiestaConferma,
  richiestaConfermaDa,
} from '../conferma-copia-cartacea.component'
import { ConfermaCaricamento } from '../rentri-copie-cartacee.service'
import {
  ContinuitaService,
  ElencoRiallineamento,
  StatoVoce,
  TipoVoce,
  VoceRiallineamento,
  messaggioErroreContinuita,
  scansioneInAttesa,
  motivoErroreScansione,
  testoAvvisoScansione,
} from './continuita.service'

export const ETICHETTA_TIPO: Readonly<Record<TipoVoce, string>> = {
  TRASMISSIONE_PERICOLOSO: 'Trasmissione dei dati del FIR con rifiuti pericolosi',
  COPIA_CARTACEA: 'Copia cartacea del FIR da caricare',
  TRASMISSIONE_REGISTRO: 'Trasmissione del registro di carico e scarico',
  OPERAZIONE_SOSPESA: 'Operazione sospesa su un FIR digitale',
  NUMERO_DA_ANNULLARE: 'Numero del FIR annullato da annullare presso l’ente',
  FIR_DIGITALE_DA_VERIFICARE: 'FIR digitale da verificare presso l’ente',
}

export const ETICHETTA_STATO: Readonly<Record<StatoVoce, string>> = {
  DA_FARE: 'Da fare',
  IN_CORSO: 'In corso',
  FATTA: 'Fatta',
  IN_ERRORE: 'In errore',
  NON_DOVUTA: 'Non dovuta',
  FATTA_ALTROVE: 'Fatta altrove',
}

const TONO_STATO: Readonly<Record<StatoVoce, 'ok' | 'warn' | 'err' | 'none'>> = {
  DA_FARE: 'warn',
  IN_CORSO: 'warn',
  FATTA: 'ok',
  IN_ERRORE: 'err',
  NON_DOVUTA: 'none',
  FATTA_ALTROVE: 'ok',
}

const TERMINALI: readonly StatoVoce[] = ['FATTA', 'NON_DOVUTA', 'FATTA_ALTROVE']

/** Cosa deve fare l'utente per una voce a gesto (testi veritieri: niente promesse sull'ente). */
export function azioneUtente(voce: VoceRiallineamento): string | null {
  if (TERMINALI.includes(voce.stato)) return null
  switch (voce.tipo) {
    case 'COPIA_CARTACEA':
      // Che cosa fare lo dice l'avviso della scansione.
      if (voce.scansioneSalvata?.avviso) return null
      if (scansioneInAttesa(voce.scansioneSalvata)) {
        return voce.esecuzione === 'AUTOMATICA'
          ? 'Hai salvato la scansione durante la continuità: WasteFlow la carica da solo; puoi anche caricarla subito.'
          : 'Hai salvato la scansione durante la continuità: caricala all’ente con «Carica la scansione salvata».'
      }
      return 'Carica la scansione della copia cartacea dal dettaglio del FIR: la voce si chiude quando la copia risulta registrata.'
    case 'TRASMISSIONE_PERICOLOSO':
      return 'Trasmetti i dati del FIR dalla pagina «Trasmissioni pericolosi» o dal dettaglio del FIR.'
    case 'NUMERO_DA_ANNULLARE':
      return 'Il numero del FIR annullato resta da annullare presso l’ente: lo conferma un amministratore, non avviene da solo.'
    case 'OPERAZIONE_SOSPESA':
      return 'Ripeti l’operazione dal dettaglio del FIR.'
    default:
      return null
  }
}

/** Voci in ordine di lavorazione: il backend le ordina gia' (§5.3), qui si tengono le aperte prima delle chiuse. */
export function ordinaPerLavorazione(voci: VoceRiallineamento[]): VoceRiallineamento[] {
  const aperta = (v: VoceRiallineamento): number => (TERMINALI.includes(v.stato) ? 1 : 0)
  return voci
    .map((v, i) => ({ v, i }))
    .sort((a, b) => aperta(a.v) - aperta(b.v) || a.i - b.i)
    .map(x => x.v)
}

function dataIt(iso: string): string {
  const [a, m, g] = iso.slice(0, 10).split('-')
  return `${g}/${m}/${a}`
}

/**
 * Elenco di riallineamento di un periodo di continuita' (K8a). Le scadenze sono sempre «indicative». Con
 * `firEvidenziato` (query `?fir=`) la voce di quel FIR e' evidenziata e portata in vista.
 */
@Component({
  selector: 'app-riallineamento',
  standalone: true,
  imports: [FormsModule, RouterLink, ConfermaCopiaCartaceaComponent],
  template: `
    <section
      id="riallineamento"
      class="ria"
      aria-labelledby="ria-titolo"
      data-testid="riallineamento"
    >
      <h2 id="ria-titolo" class="ria__titolo">Riallineamento dopo la continuità</h2>
      @if (errore()) {
        <p class="ria__errore" role="alert" data-testid="ria-errore">{{ errore() }}</p>
      }
      @if (elenco(); as e) {
        @if (e.tipiNonGenerati.includes('OPERAZIONE_SOSPESA')) {
          <p class="ria__nota" data-testid="ria-nota-sospese">
            Le operazioni rifiutate durante la continuità vanno ripetute dal dettaglio del FIR:
            l’elenco non le registra.
          </p>
        }
        @if (e.terminiIndicativi) {
          <p class="ria__nota">
            Le scadenze sono indicative: i termini dopo un disservizio dell’ente non sono ancora
            confermati.
          </p>
        }
        @if (!e.periodo) {
          <p data-testid="ria-nessun-periodo">
            Nessun periodo di continuità: non c’è nulla da riallineare.
          </p>
        } @else if (e.voci.length === 0) {
          <p data-testid="ria-vuoto">Nessuna voce di riallineamento per questo periodo.</p>
        } @else {
          <!-- Sempre presente, così il lettore di schermo ne annuncia il cambio; uno solo per l'elenco. -->
          <p class="ria__nota" role="status">{{ caricamento() ? motivoOccupato : '' }}</p>
          <ul class="ria__lista" role="list">
            @for (v of voci(); track v.id) {
              <li
                class="ria__voce"
                [class.ria__voce--evidenza]="v.oggettoId === firEvidenziato"
                [attr.data-voce]="v.id"
                [attr.id]="'voce-' + v.id"
                data-testid="ria-voce"
              >
                <div class="ria__riga">
                  <strong>{{ etichetta(v.tipo) }}</strong>
                  <span
                    class="ria__stato"
                    [class]="'ria__stato ria__stato--' + tono(v.stato)"
                    data-testid="ria-stato"
                    >{{ etichettaStato(v.stato) }}</span
                  >
                  @if (v.esecuzione === 'GESTO') {
                    <span class="ria__gesto" data-testid="ria-gesto">Serve un tuo gesto</span>
                  } @else {
                    <span class="ria__auto">Automatica</span>
                  }
                  @if (v.daPeriodoPrecedente) {
                    <span class="ria__auto">Periodo precedente</span>
                  }
                </div>
                @if (v.scadenza) {
                  <div class="ria__scadenza" data-testid="ria-scadenza">
                    Scadenza indicativa: {{ data(v.scadenza) }}
                  </div>
                }
                @if (azione(v); as a) {
                  <div class="ria__azione" data-testid="ria-azione">{{ a }}</div>
                }
                @if (v.scansioneSalvata; as sc) {
                  <div class="ria__scansione" data-testid="ria-scansione">
                    Scansione salvata: {{ sc.nomeFile }}, il {{ data(sc.salvataIl) }}
                    @if (sc.stato === 'IN_ERRORE' && sc.erroreCodice) {
                      (ultimo tentativo non riuscito: {{ motivoErrore(sc.erroreCodice) }})
                    }
                    @if (avvisoScansione(sc); as avviso) {
                      <div data-testid="ria-scansione-avviso">
                        {{ avviso }} Resta salvata finché non la elimini dalla pagina «Copie
                        cartacee dei FIR».
                      </div>
                    }
                  </div>
                }
                @if (puoRiprovare && !terminale(v) && inAttesa(v)) {
                  <span [attr.data-testid]="'ria-carica-scansione-' + v.id">
                    <button
                      type="button"
                      class="ria__btn"
                      data-testid="ria-carica-scansione"
                      [disabled]="!!caricamento() || !!daConfermare()"
                      (click)="caricaScansione(v)"
                    >
                      Carica la scansione salvata
                    </button>
                  </span>
                }
                @if (v.oggettoTipo === 'FIR') {
                  <a class="ria__link" [routerLink]="['/fir', v.oggettoId]">Apri il FIR</a>
                }
                @if (v.stato === 'IN_ERRORE') {
                  <div class="ria__errore-voce" data-testid="ria-errore-voce">
                    {{ v.ultimoErrore || 'Errore durante l’esecuzione' }}
                    @if (v.ultimoErroreCodice) {
                      ({{ v.ultimoErroreCodice }})
                    }
                  </div>
                }
                @if (v.motivoChiusura) {
                  <div class="ria__motivo">Motivo: {{ v.motivoChiusura }}</div>
                }
                @if (puoRiprovare && v.stato === 'IN_ERRORE') {
                  <button
                    type="button"
                    class="ria__btn"
                    data-testid="ria-riprova"
                    (click)="riprova(v)"
                  >
                    Riprova
                  </button>
                }
                @if (isAdmin && !terminale(v)) {
                  <button
                    type="button"
                    class="ria__btn"
                    data-testid="ria-non-dovuta"
                    (click)="apriNonDovuta(v)"
                  >
                    Segna come non dovuta
                  </button>
                }
                @if (inCorso() === v.id) {
                  <form class="ria__form" (ngSubmit)="confermaNonDovuta(v)" data-testid="ria-form">
                    <label [for]="'ria-m-' + v.id">Motivo (obbligatorio)</label>
                    <textarea
                      [id]="'ria-m-' + v.id"
                      name="motivo"
                      rows="2"
                      maxlength="500"
                      required
                      [(ngModel)]="motivo"
                      data-testid="ria-motivo"
                    ></textarea>
                    <button
                      type="submit"
                      class="ria__btn"
                      [disabled]="!motivo.trim() || invio()"
                      data-testid="ria-conferma"
                    >
                      Conferma
                    </button>
                    <button type="button" class="ria__btn" (click)="inCorso.set(null)">
                      Annulla
                    </button>
                  </form>
                }
              </li>
            }
          </ul>
        }
      }
    </section>
    <app-conferma-copia-cartacea
      [richiesta]="daConfermare()?.richiesta ?? null"
      [caricamento]="daConfermare()?.caricamento ?? null"
      (risposta)="rispondi($event)"
      (annullata)="daConfermare.set(null)"
    />
  `,
  styles: [
    `
      .ria__titolo {
        margin: 0 0 0.5rem;
      }
      .ria__nota {
        margin: 0.25rem 0;
        font-size: var(--font-size-sm, 0.875rem);
      }
      .ria__lista {
        list-style: none;
        padding: 0;
        margin: 0.75rem 0 0;
        display: flex;
        flex-direction: column;
        gap: 0.5rem;
      }
      .ria__voce {
        border: 1px solid var(--surface-border-strong, #8a8780);
        border-radius: 4px;
        padding: 0.625rem 0.75rem;
        display: flex;
        flex-direction: column;
        gap: 0.25rem;
      }
      .ria__voce--evidenza {
        outline: 3px solid var(--focus-ring-color, #b9440f);
        outline-offset: 1px;
      }
      .ria__riga {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 0.5rem;
      }
      .ria__stato {
        padding: 0 0.5rem;
        border-radius: 999px;
        font-size: 0.8125rem;
        font-weight: 600;
      }
      .ria__stato--ok {
        background: var(--stato-ok-bg, #dcefe2);
        color: var(--stato-ok-ink, #1d5a35);
      }
      .ria__stato--warn {
        background: var(--stato-warn-bg, #fff0c2);
        color: var(--stato-warn-ink, #6b4b00);
      }
      .ria__stato--err {
        background: var(--stato-err-bg, #fde4e1);
        color: var(--stato-err-ink, #8f1d1d);
      }
      .ria__stato--none {
        background: var(--stato-none-bg, #eeece8);
        color: var(--stato-none-ink, #504e4a);
      }
      .ria__gesto {
        font-weight: 600;
      }
      .ria__errore,
      .ria__errore-voce {
        font-weight: 600;
        color: var(--stato-err-ink, #8f1d1d);
      }
      .ria__btn {
        align-self: flex-start;
        font: inherit;
        cursor: pointer;
      }
      .ria__scansione {
        font-size: var(--font-size-sm, 0.875rem);
      }
      .ria__form {
        display: flex;
        flex-direction: column;
        gap: 0.25rem;
        max-width: 32rem;
      }
    `,
  ],
})
export class RiallineamentoComponent implements OnChanges {
  private readonly service = inject(ContinuitaService)
  private readonly toast = inject(ToastService)
  private readonly host = inject(ElementRef<HTMLElement>)

  /** Periodo da mostrare; assente = il piu' recente. */
  @Input() periodoId: string | null = null
  /** FIR da evidenziare (`?fir=`). */
  @Input() firEvidenziato: string | null = null
  /** Evidenzia e porta in vista la voce (ancora `#riallineamento`). */
  @Input() portaInVista = false
  /** Solo ADMIN: «non dovuta». */
  @Input() isAdmin = false
  /** ADMIN e OPERATOR: «riprova». */
  @Input() puoRiprovare = false

  readonly elenco = signal<ElencoRiallineamento | null>(null)
  readonly errore = signal<string | null>(null)
  readonly inCorso = signal<string | null>(null)
  readonly invio = signal(false)
  /** Voce di cui si sta caricando la scansione salvata. */
  readonly caricamento = signal<string | null>(null)
  /** La conferma chiesta dal backend per la scansione di una voce. */
  readonly daConfermare = signal<{
    voce: VoceRiallineamento
    richiesta: RichiestaConferma
    caricamento: CaricamentoDaConfermare
  } | null>(null)
  readonly motivoOccupato = MOTIVO_CARICAMENTO_IN_CORSO
  motivo = ''

  readonly voci = computed(() => ordinaPerLavorazione(this.elenco()?.voci ?? []))

  ngOnChanges(): void {
    this.carica()
  }

  carica(): void {
    this.service.elenco(this.periodoId ?? undefined).subscribe({
      next: e => {
        this.errore.set(null)
        this.elenco.set(e)
        if (this.portaInVista && this.firEvidenziato) {
          setTimeout(() => {
            const voce = e.voci.find(v => v.oggettoId === this.firEvidenziato)
            if (!voce) return
            const nodo = (this.host.nativeElement as HTMLElement).querySelector(`#voce-${voce.id}`)
            nodo?.scrollIntoView?.({ block: 'center' })
          })
        }
      },
      error: err =>
        this.errore.set(
          messaggioErroreContinuita(err, 'Impossibile leggere l’elenco di riallineamento.')
        ),
    })
  }

  etichetta(t: TipoVoce): string {
    return ETICHETTA_TIPO[t]
  }
  etichettaStato(s: StatoVoce): string {
    return ETICHETTA_STATO[s]
  }
  tono(s: StatoVoce): string {
    return TONO_STATO[s]
  }
  terminale(v: VoceRiallineamento): boolean {
    return TERMINALI.includes(v.stato)
  }
  azione(v: VoceRiallineamento): string | null {
    return v.esecuzione === 'GESTO' || this.inAttesa(v) ? azioneUtente(v) : null
  }
  data(iso: string): string {
    return dataIt(iso)
  }
  /** La voce ha una scansione salvata ancora da caricare. */
  inAttesa(v: VoceRiallineamento): boolean {
    return (
      v.tipo === 'COPIA_CARTACEA' &&
      scansioneInAttesa(v.scansioneSalvata) &&
      v.scansioneSalvata?.avviso !== 'FIR_ANNULLATO'
    )
  }
  readonly motivoErrore = motivoErroreScansione

  /** Perche' la scansione salvata non serve piu', o `null`. */
  readonly avvisoScansione = testoAvvisoScansione

  /** L'utente ha risposto alla domanda del backend: si ripete la stessa richiesta con la conferma. */
  rispondi(conferma: ConfermaCaricamento): void {
    const attesa = this.daConfermare()
    this.daConfermare.set(null)
    if (attesa) this.caricaScansione(attesa.voce, conferma)
  }

  /** «Carica la scansione salvata»: la manda all'ente (solo a continuita' chiusa) e chiude la voce. */
  caricaScansione(v: VoceRiallineamento, conferma?: ConfermaCaricamento): void {
    const scansione = v.scansioneSalvata
    // Uno alla volta: la domanda di una voce non deve sostituire quella di un'altra.
    if (!scansione || this.caricamento() || this.daConfermare()) return
    this.caricamento.set(v.id)
    this.service.caricaScansione(scansione.id, conferma).subscribe({
      next: esito => {
        this.caricamento.set(null)
        this.toast.success(
          conferma?.copiaRiconosciuta
            ? MESSAGGIO_SCANSIONE_RICONOSCIUTA
            : esito.giaPresente
              ? 'La copia risultava già caricata: non è stata inviata di nuovo.'
              : 'La scansione è stata caricata presso l’ente.'
        )
        this.carica()
      },
      error: err => {
        this.caricamento.set(null)
        const richiesta = richiestaConfermaDa(err, conferma)
        if (richiesta) {
          this.daConfermare.set({
            voce: v,
            richiesta,
            caricamento: {
              numeroFir: scansione.numeroFir ?? null,
              nomeFile: scansione.nomeFile,
              origine: `ria-carica-scansione-${v.id}`,
            },
          })
        } else {
          this.toast.error(
            messaggioErroreContinuita(err, 'Impossibile caricare la scansione salvata.')
          )
        }
        this.carica()
      },
    })
  }

  riprova(v: VoceRiallineamento): void {
    this.service.riprova(v.id).subscribe({
      next: () => {
        this.toast.success('Voce rimessa in coda.')
        this.carica()
      },
      error: err =>
        this.toast.error(messaggioErroreContinuita(err, 'Impossibile riprovare la voce.')),
    })
  }

  apriNonDovuta(v: VoceRiallineamento): void {
    this.motivo = ''
    this.inCorso.set(v.id)
  }

  confermaNonDovuta(v: VoceRiallineamento): void {
    const m = this.motivo.trim()
    if (!m || this.invio()) return
    this.invio.set(true)
    this.service.nonDovuta(v.id, m).subscribe({
      next: () => {
        this.invio.set(false)
        this.inCorso.set(null)
        this.toast.success('Voce segnata come non dovuta.')
        this.carica()
      },
      error: err => {
        this.invio.set(false)
        this.toast.error(
          messaggioErroreContinuita(err, 'Impossibile segnare la voce come non dovuta.')
        )
      },
    })
  }
}
