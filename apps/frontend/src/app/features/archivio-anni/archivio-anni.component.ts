/**
 * «Archivio anni precedenti» (import I11): consultazione in SOLA LETTURA degli anni precedenti al
 * taglio del gestionale precedente. Per ogni anno: ricerca per CER, data, protocollo e controparte nelle
 * tabelle archiviate, dettaglio con tutti i campi originali, documenti forniti dal cliente (MUD
 * telematici, ricevute) e scarico del pacchetto d'archivio (CSV, PDF del registro, manifest con le
 * impronte), da consegnare al cliente o al suo conservatore.
 *
 * Nessuna azione di scrittura: i dati non entrano nel registro vigente, nelle giacenze o nei FIR.
 */
import { CommonModule } from '@angular/common'
import { Component, OnInit, inject, signal } from '@angular/core'
import { ButtonModule } from 'primeng/button'
import { TableModule } from 'primeng/table'
import {
  AnnoArchivio,
  ArchivioAnniService,
  DettaglioRigaArchivio,
  DocumentoArchivio,
  ETICHETTE_TABELLA,
  FiltriArchivio,
  RigaArchivio,
  TABELLE_ARCHIVIO,
  TabellaArchivio,
} from './archivio-anni.service'

const PER_PAGINA = 50

const ETICHETTE_DOCUMENTO: Record<DocumentoArchivio['tipo'], string> = {
  MUD_TELEMATICO: 'MUD telematico',
  RICEVUTA: 'Ricevuta',
  ALTRO: 'Altro documento',
}

interface FormFiltri {
  da: string
  a: string
  cer: string
  protocollo: string
  controparte: string
}
const FILTRI_VUOTI: FormFiltri = { da: '', a: '', cer: '', protocollo: '', controparte: '' }

@Component({
  selector: 'app-archivio-anni',
  standalone: true,
  imports: [CommonModule, ButtonModule, TableModule],
  template: `
    <div class="aa-pagina">
      <div>
        <h1 class="aa-titolo">Archivio anni precedenti</h1>
        <p class="aa-nota" data-testid="aa-avviso" data-guida="archivio.avviso">
          Copia in <strong>sola consultazione</strong> dei dati del gestionale precedente, per gli
          anni prima del passaggio. <strong>Non è il registro vigente</strong>: i dati non entrano
          nel registro, nelle giacenze né nei FIR e restano immutabili.
        </p>
      </div>

      <p *ngIf="caricamento()" role="status" class="aa-nota">Caricamento…</p>
      <p *ngIf="errore() as e" role="alert" class="field-error" data-testid="aa-errore">{{ e }}</p>

      <p
        *ngIf="!caricamento() && !errore() && anni().length === 0"
        class="aa-nota"
        data-testid="aa-vuoto"
      >
        Nessun anno archiviato per questa azienda.
      </p>

      <ng-container *ngIf="anni().length > 0">
        <div class="aa-anni" role="tablist" aria-label="Anni archiviati" data-guida="archivio.anni">
          <button
            *ngFor="let a of anni()"
            type="button"
            role="tab"
            class="aa-anno"
            [class.aa-attivo]="a.id === annoCorrente()?.id"
            [attr.aria-selected]="a.id === annoCorrente()?.id"
            (click)="apriAnno(a)"
            data-testid="aa-anno"
          >
            {{ a.anno }}
          </button>
        </div>

        <ng-container *ngIf="annoCorrente() as a">
          <div class="aa-azioni">
            <span class="aa-nota">
              Archivio {{ a.archivio }} · caricato il {{ a.caricatoIl | date: 'dd/MM/yyyy' }} ·
              impronta SHA-256 {{ a.hashPacchetto.slice(0, 12) }}…
            </span>
            <p-button
              label="Scarica il pacchetto d'archivio (ZIP)"
              icon="pi pi-download"
              [outlined]="true"
              (onClick)="scaricaPacchetto(a)"
              data-guida="archivio.pacchetto"
              data-testid="aa-pacchetto"
            ></p-button>
          </div>

          <div class="aa-schede" role="tablist" aria-label="Tabelle dell'archivio">
            <button
              *ngFor="let t of tabelleDi(a)"
              type="button"
              role="tab"
              class="aa-scheda"
              [class.aa-attivo]="t === tabella()"
              [attr.aria-selected]="t === tabella()"
              (click)="cambiaTabella(t)"
              data-testid="aa-scheda"
            >
              {{ etichetta(t) }} <span class="aa-conteggio">{{ a.righe[t] }}</span>
            </button>
          </div>

          <form
            class="aa-filtri"
            (submit)="$event.preventDefault(); cerca()"
            data-guida="archivio.filtri"
            data-testid="aa-filtri"
          >
            <label
              >Dal
              <input
                type="date"
                [value]="filtri().da"
                (input)="imposta('da', $event)"
                data-testid="aa-filtro-da"
              />
            </label>
            <label
              >Al
              <input
                type="date"
                [value]="filtri().a"
                (input)="imposta('a', $event)"
                data-testid="aa-filtro-a"
              />
            </label>
            <label
              >CER
              <input
                type="text"
                maxlength="12"
                [value]="filtri().cer"
                (input)="imposta('cer', $event)"
                data-testid="aa-filtro-cer"
              />
            </label>
            <label
              >Protocollo
              <input
                type="text"
                maxlength="40"
                [value]="filtri().protocollo"
                (input)="imposta('protocollo', $event)"
                data-testid="aa-filtro-protocollo"
              />
            </label>
            <label
              >Controparte
              <input
                type="text"
                maxlength="100"
                [value]="filtri().controparte"
                (input)="imposta('controparte', $event)"
                data-testid="aa-filtro-controparte"
              />
            </label>
            <p-button
              label="Cerca"
              icon="pi pi-search"
              (onClick)="cerca()"
              data-testid="aa-cerca"
            ></p-button>
            <p-button
              label="Azzera"
              [text]="true"
              (onClick)="azzera()"
              data-testid="aa-azzera"
            ></p-button>
          </form>

          <p-table
            [value]="righe()"
            styleClass="p-datatable-sm"
            data-testid="aa-tabella"
            data-guida="archivio.tabella"
          >
            <ng-template pTemplate="header">
              <tr>
                <th scope="col">Data</th>
                <th scope="col">Protocollo</th>
                <th scope="col">Registro</th>
                <th scope="col">Causale</th>
                <th scope="col">CER</th>
                <th scope="col" class="aa-num">Quantità (kg)</th>
                <th scope="col">Controparte</th>
                <th scope="col"><span class="aa-solo-lettore">Dettaglio</span></th>
              </tr>
            </ng-template>
            <ng-template pTemplate="body" let-r>
              <tr [attr.data-testid]="'aa-riga-' + r.id">
                <td>{{ r.data | date: 'dd/MM/yyyy' }}</td>
                <td>{{ r.protocollo }}</td>
                <td>{{ r.registro }}</td>
                <td>{{ r.causale }}</td>
                <td>{{ r.cer }}</td>
                <td class="aa-num">{{ r.quantitaKg | number: '1.0-3' }}</td>
                <td>{{ r.controparte }}</td>
                <td>
                  <p-button
                    label="Apri"
                    icon="pi pi-eye"
                    [text]="true"
                    (onClick)="apriRiga(r)"
                    [attr.data-testid]="'aa-apri-' + r.id"
                  ></p-button>
                </td>
              </tr>
            </ng-template>
            <ng-template pTemplate="emptymessage">
              <tr>
                <td colspan="8">
                  <span data-testid="aa-nessuna-riga">Nessuna riga trovata.</span>
                </td>
              </tr>
            </ng-template>
          </p-table>

          <div class="aa-paginazione" *ngIf="totale() > perPagina">
            <p-button
              label="Precedente"
              icon="pi pi-chevron-left"
              [text]="true"
              [disabled]="pagina() <= 1"
              (onClick)="vai(pagina() - 1)"
              data-testid="aa-precedente"
            ></p-button>
            <span class="aa-nota" data-testid="aa-pagina">
              Pagina {{ pagina() }} di {{ pagine() }} · {{ totale() }} righe
            </span>
            <p-button
              label="Successiva"
              icon="pi pi-chevron-right"
              iconPos="right"
              [text]="true"
              [disabled]="pagina() >= pagine()"
              (onClick)="vai(pagina() + 1)"
              data-testid="aa-successiva"
            ></p-button>
          </div>

          <section
            *ngIf="dettaglio() as d"
            class="aa-dettaglio"
            data-testid="aa-dettaglio"
            aria-live="polite"
          >
            <h2 class="aa-sottotitolo">Riga {{ d.cod }} · {{ etichetta(d.tabella) }}</h2>
            <p *ngIf="d.dati.scarto" class="aa-nota" data-testid="aa-scarto">
              Non decodificata dal gestionale: {{ d.dati.scarto }}. I valori originali restano qui
              sotto.
            </p>
            <dl class="aa-campi">
              <ng-container *ngFor="let c of campi(d)">
                <dt>{{ c[0] }}</dt>
                <dd>{{ c[1] }}</dd>
              </ng-container>
            </dl>
            <p-button label="Chiudi" [text]="true" (onClick)="dettaglio.set(null)"></p-button>
          </section>

          <section class="aa-documenti" data-guida="archivio.documenti">
            <h2 class="aa-sottotitolo">Documenti forniti dal cliente</h2>
            <p *ngIf="documenti().length === 0" class="aa-nota" data-testid="aa-nessun-documento">
              Nessun documento caricato per questo anno.
            </p>
            <ul class="aa-elenco">
              <li *ngFor="let d of documenti()" [attr.data-testid]="'aa-documento-' + d.id">
                <strong>{{ d.nomeFile }}</strong> · {{ etichettaDocumento(d) }} ·
                {{ kb(d.dimensione) }} kB
                <span class="aa-nota aa-impronta" [attr.title]="d.sha256">
                  SHA-256 {{ d.sha256.slice(0, 12) }}…
                </span>
                <p-button
                  label="Scarica"
                  icon="pi pi-download"
                  [text]="true"
                  (onClick)="scaricaDocumento(d)"
                  [attr.data-testid]="'aa-scarica-' + d.id"
                ></p-button>
              </li>
            </ul>
          </section>
        </ng-container>
      </ng-container>
    </div>
  `,
  styles: [
    `
      .aa-pagina {
        display: flex;
        flex-direction: column;
        gap: var(--spacing-base);
      }
      .aa-titolo,
      .aa-sottotitolo {
        margin: 0;
      }
      .aa-nota {
        margin: 0;
        color: var(--text-secondary, #555);
        font-size: 0.875rem;
      }
      .aa-impronta {
        font-family: monospace;
      }
      .aa-anni,
      .aa-schede {
        display: flex;
        flex-wrap: wrap;
        gap: 0.5rem;
      }
      .aa-anno,
      .aa-scheda {
        border: 1px solid var(--surface-border, #ccc);
        background: transparent;
        border-radius: 6px;
        padding: 0.35rem 0.9rem;
        cursor: pointer;
        font: inherit;
      }
      .aa-attivo {
        background: var(--primary-color, #14532d);
        color: var(--primary-color-text, #fff);
        border-color: transparent;
      }
      .aa-conteggio {
        margin-left: 0.4rem;
        font-weight: 600;
      }
      .aa-azioni {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: var(--spacing-base);
        flex-wrap: wrap;
      }
      .aa-filtri {
        display: flex;
        flex-wrap: wrap;
        align-items: flex-end;
        gap: 0.75rem;
      }
      .aa-filtri label {
        display: flex;
        flex-direction: column;
        font-size: 0.8rem;
        gap: 0.2rem;
      }
      .aa-num {
        text-align: right;
      }
      .aa-solo-lettore {
        position: absolute;
        width: 1px;
        height: 1px;
        overflow: hidden;
        clip: rect(0 0 0 0);
      }
      .aa-paginazione {
        display: flex;
        align-items: center;
        justify-content: center;
        gap: var(--spacing-base);
      }
      .aa-dettaglio {
        border: 1px solid var(--surface-border, #ccc);
        border-radius: 6px;
        padding: var(--spacing-base);
      }
      .aa-campi {
        display: grid;
        grid-template-columns: max-content 1fr;
        gap: 0.2rem 1rem;
        margin: 0.5rem 0;
        font-size: 0.875rem;
      }
      .aa-campi dt {
        font-weight: 600;
        font-family: monospace;
      }
      .aa-campi dd {
        margin: 0;
        overflow-wrap: anywhere;
      }
      .aa-elenco {
        list-style: none;
        padding: 0;
        margin: 0;
        display: flex;
        flex-direction: column;
        gap: 0.25rem;
      }
    `,
  ],
})
export class ArchivioAnniComponent implements OnInit {
  private readonly servizio = inject(ArchivioAnniService)

  readonly perPagina = PER_PAGINA
  readonly anni = signal<AnnoArchivio[]>([])
  readonly annoCorrente = signal<AnnoArchivio | null>(null)
  readonly tabella = signal<TabellaArchivio>('MOVIMENTI')
  readonly filtri = signal<FormFiltri>({ ...FILTRI_VUOTI })
  readonly righe = signal<RigaArchivio[]>([])
  readonly totale = signal(0)
  readonly pagina = signal(1)
  readonly dettaglio = signal<DettaglioRigaArchivio | null>(null)
  readonly documenti = signal<DocumentoArchivio[]>([])
  readonly caricamento = signal(false)
  readonly errore = signal<string | null>(null)
  /** Numero dell'ultima richiesta: una risposta in ritardo di una precedente si scarta. */
  private richiesta = 0

  ngOnInit(): void {
    this.caricamento.set(true)
    this.servizio.anni().subscribe({
      next: anni => {
        this.anni.set(anni)
        this.caricamento.set(false)
        if (anni.length > 0) this.apriAnno(anni[0])
      },
      error: () => {
        this.caricamento.set(false)
        this.errore.set('Impossibile leggere l’archivio degli anni precedenti.')
      },
    })
  }

  etichetta(t: TabellaArchivio): string {
    return ETICHETTE_TABELLA[t]
  }

  etichettaDocumento(d: DocumentoArchivio): string {
    return ETICHETTE_DOCUMENTO[d.tipo]
  }

  tabelleDi(a: AnnoArchivio): TabellaArchivio[] {
    return TABELLE_ARCHIVIO.filter(t => (a.righe[t] ?? 0) > 0)
  }

  pagine(): number {
    return Math.max(1, Math.ceil(this.totale() / PER_PAGINA))
  }

  kb(byte: number): string {
    return Math.max(1, Math.round(byte / 1024)).toString()
  }

  /** Coppie colonna-valore del gestionale precedente; per le tabelle senza colonne, il resto dei dati. */
  campi(d: DettaglioRigaArchivio): Array<[string, string]> {
    if (d.dati.campi) return Object.entries(d.dati.campi)
    return Object.entries(d.dati)
      .filter(([k]) => k !== 'scarto')
      .map(([k, v]) => [k, typeof v === 'string' ? v : JSON.stringify(v)])
  }

  apriAnno(a: AnnoArchivio): void {
    this.annoCorrente.set(a)
    this.errore.set(null)
    this.dettaglio.set(null)
    this.filtri.set({ ...FILTRI_VUOTI })
    const prima = this.tabelleDi(a)[0] ?? 'MOVIMENTI'
    this.tabella.set(prima)
    this.pagina.set(1)
    this.carica()
    this.servizio.documenti(a.id).subscribe({
      next: d => {
        if (this.annoCorrente()?.id === a.id) this.documenti.set(d)
      },
      error: () => this.documenti.set([]),
    })
  }

  cambiaTabella(t: TabellaArchivio): void {
    this.tabella.set(t)
    this.pagina.set(1)
    this.dettaglio.set(null)
    this.carica()
  }

  imposta(campo: keyof FormFiltri, e: Event): void {
    this.filtri.update(f => ({ ...f, [campo]: (e.target as HTMLInputElement).value }))
  }

  cerca(): void {
    this.pagina.set(1)
    this.carica()
  }

  azzera(): void {
    this.filtri.set({ ...FILTRI_VUOTI })
    this.pagina.set(1)
    this.carica()
  }

  vai(pagina: number): void {
    this.pagina.set(Math.min(Math.max(pagina, 1), this.pagine()))
    this.carica()
  }

  carica(): void {
    const a = this.annoCorrente()
    if (!a) return
    this.caricamento.set(true)
    this.errore.set(null)
    const f = this.filtri()
    const filtri: FiltriArchivio = {
      tabella: this.tabella(),
      da: f.da || undefined,
      a: f.a || undefined,
      cer: f.cer || undefined,
      protocollo: f.protocollo || undefined,
      controparte: f.controparte || undefined,
      pagina: this.pagina(),
      dimensione: PER_PAGINA,
    }
    const mia = ++this.richiesta
    this.servizio.cerca(a.id, filtri).subscribe({
      next: p => {
        if (mia !== this.richiesta) return
        this.righe.set(p.righe)
        this.totale.set(p.totale)
        this.caricamento.set(false)
      },
      error: () => {
        if (mia !== this.richiesta) return
        this.righe.set([])
        this.totale.set(0)
        this.caricamento.set(false)
        this.errore.set('Impossibile leggere l’archivio degli anni precedenti.')
      },
    })
  }

  apriRiga(r: RigaArchivio): void {
    this.servizio.dettaglio(r.id).subscribe({
      next: d => this.dettaglio.set(d),
      error: () => this.errore.set('Impossibile leggere la riga richiesta.'),
    })
  }

  scaricaDocumento(d: DocumentoArchivio): void {
    this.errore.set(null)
    this.servizio.scaricaDocumento(d.id).subscribe({
      next: f => this.salva(f.blob, f.nomeFile),
      error: () => this.erroreDownload(),
    })
  }

  scaricaPacchetto(a: AnnoArchivio): void {
    this.errore.set(null)
    this.servizio.scaricaPacchetto(a.id).subscribe({
      next: f => this.salva(f.blob, f.nomeFile),
      error: () => this.erroreDownload(),
    })
  }

  private erroreDownload(): void {
    this.errore.set('Download non riuscito: riprova o avvisa l’assistenza.')
  }

  /** Salva il blob; separato per poterlo sostituire nei test. */
  protected salva(blob: Blob, nome: string): void {
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = nome
    a.rel = 'noopener'
    a.click()
    setTimeout(() => URL.revokeObjectURL(url), 60_000)
  }
}
