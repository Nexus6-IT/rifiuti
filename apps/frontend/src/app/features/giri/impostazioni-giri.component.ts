/**
 * Impostazioni dei giri: zone (nome, giorni, comuni, mezzi preferiti) e deposito di partenza di
 * ogni trasportatore. Le zone si salvano col lock ottimistico (`versione`).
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
import { FormsModule } from '@angular/forms'
import { RouterLink } from '@angular/router'
import { ConfirmationService } from 'primeng/api'
import { AutoCompleteModule } from 'primeng/autocomplete'
import { ButtonModule } from 'primeng/button'
import { ConfirmDialogModule } from 'primeng/confirmdialog'
import { DialogModule } from 'primeng/dialog'
import { Subscription } from 'rxjs'
import { AuthService } from '../../core/services/auth.service'
import { ToastService } from '../../core/services/toast.service'
import { chiediConferma } from '../clienti/tabelle/tabella-comune'
import { puoCreareFir } from '../fir/fir-permissions'
import { PeseService } from '../pese/pese.service'
import { messaggioErroreRitiri } from '../ritiri/ritiri.model'
import { STILI_RITIRI } from '../ritiri/ritiri-stili'
import {
  ComuneIstat,
  DatiZona,
  Deposito,
  ImpostazioniGiriService,
  Zona,
} from './impostazioni-giri.service'

export const GIORNI = [
  { n: 1, breve: 'Lun', nome: 'Lunedì' },
  { n: 2, breve: 'Mar', nome: 'Martedì' },
  { n: 3, breve: 'Mer', nome: 'Mercoledì' },
  { n: 4, breve: 'Gio', nome: 'Giovedì' },
  { n: 5, breve: 'Ven', nome: 'Venerdì' },
  { n: 6, breve: 'Sab', nome: 'Sabato' },
  { n: 7, breve: 'Dom', nome: 'Domenica' },
] as const

const ZONA_SUPERATA = 'La zona è stata modificata da un altro utente: ricarico.'
const ZONA_SPARITA = 'La zona non esiste più: ricarico l’elenco.'

interface ModuloZona {
  /** null = zona nuova. */
  id: string | null
  versione: number
  nome: string
  giorni: number[]
  comuni: Zona['comuni']
  automezzi: string[]
  /** Preferiti già salvati: restano scelti anche se l'elenco dei mezzi non li contiene. */
  preferiti: Zona['automezziPreferiti']
  /** `contenuto` all'apertura: se cambia, ci sono modifiche non salvate. */
  originale: string
}

const contenuto = (m: Omit<ModuloZona, 'originale'>): string =>
  JSON.stringify([
    m.nome.trim(),
    m.giorni,
    m.comuni.map(c => c.codiceIstat).sort(),
    [...m.automezzi].sort(),
  ])

interface SuggerimentoComune {
  etichetta: string
  comune: ComuneIstat
}

@Component({
  selector: 'app-impostazioni-giri',
  standalone: true,
  imports: [
    CommonModule,
    FormsModule,
    RouterLink,
    AutoCompleteModule,
    ButtonModule,
    ConfirmDialogModule,
    DialogModule,
  ],
  providers: [ConfirmationService],
  template: `
    <section class="page pagina-lavoro">
      <header class="intestazione">
        <h1>Zone e depositi</h1>
        <p-button
          *ngIf="puoScrivere() && !modulo()"
          data-guida="zone.nuova"
          label="Nuova zona"
          icon="pi pi-plus"
          styleClass="wf-primario"
          (onClick)="apri(null)"
          data-testid="ig-nuova"
        ></p-button>
      </header>

      <p *ngIf="errore() as e" class="field-error" role="alert" data-testid="ig-errore">{{ e }}</p>

      <form
        *ngIf="modulo() as m"
        class="modulo"
        (submit)="$event.preventDefault(); salva()"
        data-testid="ig-form"
      >
        <h2 class="titolo-sezione">{{ m.id ? 'Modifica la zona' : 'Nuova zona' }}</h2>
        <div class="field">
          <label for="ig-nome">Nome <span class="req" aria-hidden="true">*</span></label>
          <input
            id="ig-nome"
            class="p-inputtext"
            maxlength="100"
            [value]="m.nome"
            [disabled]="inCorso()"
            (input)="m.nome = $any($event.target).value"
            data-testid="ig-nome"
          />
        </div>
        <fieldset>
          <legend>Giorni di raccolta <span class="req" aria-hidden="true">*</span></legend>
          <label class="scelta" *ngFor="let g of giorni">
            <input
              type="checkbox"
              [checked]="m.giorni.includes(g.n)"
              [disabled]="inCorso()"
              (change)="spuntaGiorno(g.n, $any($event.target).checked)"
              [attr.data-testid]="'ig-giorno-' + g.n"
            />
            {{ g.nome }}
          </label>
        </fieldset>
        <div class="field">
          <label for="ig-comune">Comuni</label>
          <!-- Invio senza un comune a fuoco non deve salvare la zona. -->
          <div (keydown.enter)="$event.preventDefault()">
            <p-autoComplete
              inputId="ig-comune"
              [ngModel]="comuneDigitato"
              (ngModelChange)="comuneDigitato = $event"
              [ngModelOptions]="{ standalone: true }"
              [disabled]="inCorso()"
              [suggestions]="suggerimenti()"
              (completeMethod)="cercaComuni($event)"
              (onSelect)="aggiungiComune($event.value.comune)"
              field="etichetta"
              [minLength]="2"
              placeholder="Scrivi il nome del comune"
              styleClass="w-full"
            />
          </div>
          <p class="field-error" role="alert" *ngIf="erroreComuni()" data-testid="ig-errore-comuni">
            {{ erroreComuni() }}
          </p>
          <ul class="scelti" *ngIf="m.comuni.length">
            <li *ngFor="let c of m.comuni">
              {{ c.nome }} ({{ c.provincia }})
              <p-button
                icon="pi pi-times"
                [text]="true"
                [rounded]="true"
                type="button"
                [disabled]="inCorso()"
                (onClick)="togliComune(c.codiceIstat)"
                [ariaLabel]="'Togli ' + c.nome"
                [attr.data-testid]="'ig-togli-' + c.codiceIstat"
              ></p-button>
            </li>
          </ul>
        </div>
        <fieldset *ngIf="mezziScelta().length">
          <legend>Mezzi preferiti</legend>
          <label class="scelta" *ngFor="let a of mezziScelta()">
            <input
              type="checkbox"
              [checked]="m.automezzi.includes(a.id)"
              [disabled]="inCorso()"
              (change)="spuntaMezzo(a.id, $any($event.target).checked)"
              [attr.data-testid]="'ig-mezzo-' + a.id"
            />
            {{ a.targa }}
          </label>
        </fieldset>
        <p class="field-error" role="alert" *ngIf="erroreModulo()" data-testid="ig-errore-form">
          {{ erroreModulo() }}
        </p>
        <div class="azioni">
          <p-button
            label="Annulla"
            [text]="true"
            type="button"
            [disabled]="inCorso()"
            (onClick)="annulla()"
            data-testid="ig-annulla"
          ></p-button>
          <p-button
            label="Salva zona"
            type="submit"
            [loading]="inCorso()"
            [disabled]="inCorso()"
            data-testid="ig-salva"
          ></p-button>
        </div>
      </form>

      <h2 class="titolo-sezione">Zone</h2>
      <p
        class="nota"
        role="status"
        *ngIf="!zoneCaricate() && !erroreZone()"
        data-testid="ig-zone-caricamento"
      >
        Caricamento…
      </p>
      <p class="field-error" role="alert" *ngIf="erroreZone() as e" data-testid="ig-zone-errore">
        {{ e }}
      </p>
      <p
        class="nota"
        *ngIf="zoneCaricate() && !erroreZone() && !zone().length"
        data-testid="ig-zone-vuote"
      >
        Nessuna zona.
      </p>
      <ul class="elenco">
        <li *ngFor="let z of zone(); trackBy: perZona" [attr.data-testid]="'ig-zona-' + z.id">
          <div>
            <strong>{{ z.nome }}</strong>
            <span class="nota"> · {{ etichettaGiorni(z.giorni) }}</span>
          </div>
          <p class="nota">Comuni: {{ etichettaComuni(z) }}</p>
          <p class="nota">Mezzi preferiti: {{ etichettaMezzi(z) }}</p>
          <div class="comandi" *ngIf="puoScrivere()">
            <p-button
              label="Modifica"
              icon="pi pi-pencil"
              [text]="true"
              [disabled]="inCorso()"
              (onClick)="apri(z)"
              [ariaLabel]="'Modifica la zona ' + z.nome"
              [attr.data-testid]="'ig-modifica-' + z.id"
            ></p-button>
            <p-button
              label="Elimina"
              icon="pi pi-trash"
              severity="danger"
              [text]="true"
              [disabled]="inCorso()"
              (onClick)="daEliminare.set(z)"
              [ariaLabel]="'Elimina la zona ' + z.nome"
              [attr.data-testid]="'ig-elimina-' + z.id"
            ></p-button>
          </div>
        </li>
      </ul>

      <h2 class="titolo-sezione" data-guida="zone.depositi">Depositi</h2>
      <p
        class="nota"
        role="status"
        *ngIf="!depositiCaricati() && !erroreDepositi()"
        data-testid="ig-depositi-caricamento"
      >
        Caricamento…
      </p>
      <p
        class="field-error"
        role="alert"
        *ngIf="erroreDepositi() as e"
        data-testid="ig-depositi-errore"
      >
        {{ e }}
      </p>
      <p
        class="nota"
        *ngIf="depositiCaricati() && !erroreDepositi() && !depositi().length"
        data-testid="ig-depositi-vuoti"
      >
        Nessun trasportatore con mezzi.
      </p>
      <ul class="elenco">
        <li *ngFor="let d of depositi(); trackBy: perTrasportatore">
          <div class="field">
            <label [for]="'ig-dep-' + d.trasportatoreId">{{ d.ragioneSociale }}</label>
            <select
              class="p-inputtext"
              [id]="'ig-dep-' + d.trasportatoreId"
              [disabled]="!puoScrivere() || salvando().has(d.trasportatoreId)"
              [ngModel]="d.predefinito ? '' : d.sedeId"
              (ngModelChange)="cambiaDeposito(d, $event)"
              [attr.data-testid]="'ig-deposito-' + d.trasportatoreId"
            >
              <option value="">Sede principale</option>
              <option *ngFor="let s of d.sediDisponibili" [value]="s.id">{{ s.etichetta }}</option>
            </select>
            <span class="nota">{{ d.indirizzo }}</span>
            <a
              *ngIf="!salvando().has(d.trasportatoreId)"
              routerLink="/ritiri/coordinate"
              [queryParams]="{ sede: d.sedeId }"
              [attr.aria-label]="'Punto sulla mappa, deposito di ' + d.ragioneSociale"
              [attr.data-testid]="'ig-punto-' + d.trasportatoreId"
              >Punto sulla mappa</a
            >
          </div>
        </li>
      </ul>
    </section>

    <p-dialog
      *ngIf="daEliminare() as z"
      [visible]="true"
      (visibleChange)="!$event && chiudiElimina(z.id)"
      header="Elimina la zona"
      [modal]="true"
      [style]="{ width: '420px', maxWidth: '95vw' }"
      closeAriaLabel="Chiudi senza eliminare"
    >
      <p class="nota">La zona {{ z.nome }} verrà eliminata con i suoi comuni e mezzi preferiti.</p>
      <div class="azioni">
        <!-- Il fuoco parte su «Torna indietro»: Invio non elimina nulla per sbaglio. -->
        <p-button
          label="Torna indietro"
          [text]="true"
          [autofocus]="true"
          (onClick)="chiudiElimina(z.id)"
          data-testid="ig-elimina-indietro"
        ></p-button>
        <p-button
          label="Elimina"
          severity="danger"
          [disabled]="inCorso()"
          (onClick)="elimina(z)"
          data-testid="ig-elimina-conferma"
        ></p-button>
      </div>
    </p-dialog>

    <p-confirmDialog />
  `,
  styles: [
    STILI_RITIRI,
    `
      .intestazione {
        display: flex;
        justify-content: space-between;
        align-items: center;
        gap: var(--spacing-base);
        flex-wrap: wrap;
      }
      .modulo {
        max-width: 640px;
        margin-bottom: var(--spacing-base);
      }
      fieldset {
        border: 0;
        padding: 0;
        margin: 0 0 var(--spacing-base);
        display: flex;
        flex-wrap: wrap;
        gap: var(--spacing-base);
      }
      legend {
        font-size: var(--font-size-sm);
        font-weight: var(--font-weight-medium);
        color: var(--text-secondary);
      }
      .scelta {
        display: inline-flex;
        align-items: center;
        gap: var(--spacing-sm);
      }
      .scelta input {
        width: 1.25rem;
        height: 1.25rem;
      }
      .scelti,
      .elenco {
        list-style: none;
        padding: 0;
        margin: 0;
        display: flex;
        flex-direction: column;
        gap: var(--spacing-sm);
        overflow-wrap: anywhere;
      }
      .elenco .field {
        max-width: 420px;
      }
      .comandi {
        display: flex;
        gap: var(--spacing-sm);
        flex-wrap: wrap;
      }
    `,
  ],
})
export class ImpostazioniGiriComponent implements OnInit {
  private readonly servizio = inject(ImpostazioniGiriService)
  private readonly pese = inject(PeseService)
  private readonly auth = inject(AuthService)
  private readonly toast = inject(ToastService)
  private readonly conferma = inject(ConfirmationService)
  private readonly cdr = inject(ChangeDetectorRef)
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef)

  readonly giorni = GIORNI
  readonly zone = signal<Zona[]>([])
  readonly depositi = signal<Deposito[]>([])
  readonly mezzi = signal<{ id: string; targa: string }[]>([])
  readonly errore = signal<string | null>(null)
  readonly modulo = signal<ModuloZona | null>(null)
  readonly erroreModulo = signal<string | null>(null)
  readonly erroreComuni = signal<string | null>(null)
  readonly suggerimenti = signal<SuggerimentoComune[]>([])
  readonly daEliminare = signal<Zona | null>(null)
  readonly inCorso = signal(false)
  readonly zoneCaricate = signal(false)
  readonly erroreZone = signal<string | null>(null)
  readonly depositiCaricati = signal(false)
  readonly erroreDepositi = signal<string | null>(null)
  /** Trasportatori col PUT del deposito in volo. */
  readonly salvando = signal<ReadonlySet<string>>(new Set())
  comuneDigitato: unknown = null
  private ricerca?: Subscription

  readonly puoScrivere = computed(() => puoCreareFir(this.auth.currentUser()?.role))
  readonly mezziScelta = computed(() => {
    const elenco = this.mezzi()
    const noti = new Set(elenco.map(a => a.id))
    return [...elenco, ...(this.modulo()?.preferiti ?? []).filter(a => !noti.has(a.id))]
  })

  ngOnInit(): void {
    this.caricaZone()
    this.caricaDepositi()
    // Se l'elenco dei mezzi non si legge restano i preferiti già salvati.
    this.pese.elencaAutomezzi().subscribe({
      next: e =>
        this.mezzi.set(e.righe.filter(a => a.attivo).map(a => ({ id: a.id, targa: a.targa }))),
      error: () => this.mezzi.set([]),
    })
  }

  readonly perZona = (_: number, z: Zona): string => z.id
  readonly perTrasportatore = (_: number, d: Deposito): string => d.trasportatoreId

  etichettaGiorni(giorni: number[]): string {
    return GIORNI.filter(g => giorni.includes(g.n))
      .map(g => g.breve)
      .join(', ')
  }

  etichettaComuni(z: Zona): string {
    return z.comuni.map(c => `${c.nome} (${c.provincia})`).join(', ') || '—'
  }

  etichettaMezzi(z: Zona): string {
    return z.automezziPreferiti.map(a => a.targa).join(', ') || '—'
  }

  caricaZone(): void {
    this.erroreZone.set(null)
    this.servizio.zone().subscribe({
      next: e => {
        this.zone.set(e.zone)
        this.zoneCaricate.set(true)
      },
      error: err =>
        this.erroreZone.set(messaggioErroreRitiri(err, 'Impossibile caricare le zone.')),
    })
  }

  caricaDepositi(): void {
    this.erroreDepositi.set(null)
    this.servizio.depositi().subscribe({
      next: e => {
        this.depositi.set(e.depositi)
        this.depositiCaricati.set(true)
      },
      error: err =>
        this.erroreDepositi.set(messaggioErroreRitiri(err, 'Impossibile caricare i depositi.')),
    })
  }

  apri(z: Zona | null): void {
    if (this.inCorso()) return
    if (z && this.modulo()?.id === z.id) {
      this.focalizza('ig-nome')
      return
    }
    this.conScarto(() => this.mostra(z))
  }

  annulla(): void {
    if (!this.inCorso()) this.conScarto(() => this.chiudi())
  }

  private mostra(z: Zona | null): void {
    this.ricerca?.unsubscribe()
    this.errore.set(null)
    this.erroreModulo.set(null)
    this.erroreComuni.set(null)
    this.comuneDigitato = null
    const m = {
      id: z?.id ?? null,
      versione: z?.versione ?? 0,
      nome: z?.nome ?? '',
      giorni: [...(z?.giorni ?? [])],
      comuni: [...(z?.comuni ?? [])],
      automezzi: z?.automezziPreferiti.map(a => a.id) ?? [],
      preferiti: z?.automezziPreferiti ?? [],
    }
    this.modulo.set({ ...m, originale: contenuto(m) })
    this.focalizza('ig-nome')
  }

  /** Chiude il form e riporta il focus al pulsante che lo aveva aperto. */
  private chiudi(): void {
    const id = this.modulo()?.id
    this.ricerca?.unsubscribe()
    this.modulo.set(null)
    if (!id || !this.focalizza(`ig-modifica-${id}`)) this.focalizza('ig-nuova')
  }

  /** Esegue `fai`, chiedendo prima se il form aperto ha modifiche non salvate. */
  private conScarto(fai: () => void): void {
    const m = this.modulo()
    if (!m || contenuto(m) === m.originale) {
      fai()
      return
    }
    chiediConferma(
      this.conferma,
      'La zona ha modifiche non salvate, che andranno perse. Continuare?',
      fai,
      { header: 'Modifiche non salvate', acceptLabel: 'Scarta le modifiche', pericolosa: false }
    )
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

  spuntaGiorno(n: number, scelto: boolean): void {
    this.aggiorna(m => ({
      giorni: scelto ? [...m.giorni, n].sort((a, b) => a - b) : m.giorni.filter(g => g !== n),
    }))
  }

  spuntaMezzo(id: string, scelto: boolean): void {
    this.aggiorna(m => ({
      automezzi: scelto ? [...m.automezzi, id] : m.automezzi.filter(a => a !== id),
    }))
  }

  cercaComuni(ev: { query: string }): void {
    this.ricerca?.unsubscribe()
    const q = ev.query.trim()
    if (q.length < 2) {
      this.suggerimenti.set([])
      return
    }
    this.erroreComuni.set(null)
    this.ricerca = this.servizio.cercaComuni(q).subscribe({
      next: trovati => {
        const scelti = new Set(this.modulo()?.comuni.map(c => c.codiceIstat))
        this.suggerimenti.set(
          trovati
            .filter(c => !scelti.has(c.code))
            .map(c => ({ etichetta: `${c.name} (${c.provinciaSigla})`, comune: c }))
        )
      },
      error: () => {
        this.suggerimenti.set([])
        this.erroreComuni.set('Ricerca dei comuni non disponibile.')
      },
    })
  }

  aggiungiComune(c: ComuneIstat): void {
    this.comuneDigitato = null
    this.aggiorna(m =>
      m.comuni.some(x => x.codiceIstat === c.code)
        ? {}
        : {
            comuni: [
              ...m.comuni,
              { codiceIstat: c.code, nome: c.name, provincia: c.provinciaSigla },
            ],
          }
    )
  }

  togliComune(codiceIstat: string): void {
    this.aggiorna(m => ({ comuni: m.comuni.filter(c => c.codiceIstat !== codiceIstat) }))
  }

  salva(): void {
    const m = this.modulo()
    if (!m || this.inCorso()) return
    const nome = m.nome.trim()
    const mancante = !nome
      ? 'Indica il nome della zona.'
      : !m.giorni.length
        ? 'Scegli almeno un giorno.'
        : null
    this.erroreModulo.set(mancante)
    if (mancante) return
    const dati: DatiZona = {
      nome,
      giorni: m.giorni,
      codiciIstat: m.comuni.map(c => c.codiceIstat),
      automezziIds: m.automezzi,
    }
    const conFocus = document.activeElement
    this.inCorso.set(true)
    this.errore.set(null)
    const richiesta = m.id
      ? this.servizio.modificaZona(m.id, { ...dati, versione: m.versione })
      : this.servizio.creaZona(dati)
    richiesta.subscribe({
      next: () => {
        this.inCorso.set(false)
        this.chiudi()
        this.toast.success('Zona salvata.')
        this.caricaZone()
      },
      error: err => {
        this.inCorso.set(false)
        const e = err as { status?: number; error?: { error?: string; message?: unknown } }
        // un 409 può anche essere «comune già in un'altra zona»: lì il form resta aperto
        const superata =
          e.status === 409 && (e.error?.error === 'ZONA_MODIFICATA' || !e.error?.message)
        const sparita = !!m.id && e.status === 404
        if (superata || sparita) {
          this.chiudi()
          this.errore.set(superata ? ZONA_SUPERATA : ZONA_SPARITA)
          this.caricaZone()
          return
        }
        this.erroreModulo.set(messaggioErroreRitiri(err, 'Impossibile salvare la zona.'))
        // Disabilitato durante l'invio, il controllo ha perso il focus.
        this.cdr.detectChanges()
        if (document.activeElement === document.body) (conFocus as HTMLElement | null)?.focus()
      },
    })
  }

  /** Chiude il dialog: il focus torna a «Elimina», o a cio' che resta se la riga non c'e' piu'. */
  chiudiElimina(id: string): void {
    this.daEliminare.set(null)
    for (const testid of [`ig-elimina-${id}`, 'ig-nuova', 'ig-nome']) {
      if (this.focalizza(testid)) return
    }
  }

  elimina(z: Zona): void {
    if (this.inCorso()) return
    this.inCorso.set(true)
    this.errore.set(null)
    this.servizio.eliminaZona(z.id).subscribe({
      next: () => {
        this.inCorso.set(false)
        // Via subito dall'elenco: il focus non deve finire su una riga che sta per sparire.
        this.zone.update(tutte => tutte.filter(x => x.id !== z.id))
        if (this.modulo()?.id === z.id) this.chiudi()
        this.chiudiElimina(z.id)
        this.toast.success('Zona eliminata.')
        this.caricaZone()
      },
      error: err => {
        this.inCorso.set(false)
        this.chiudiElimina(z.id)
        this.errore.set(messaggioErroreRitiri(err, 'Impossibile eliminare la zona.'))
        this.caricaZone()
      },
    })
  }

  cambiaDeposito(prima: Deposito, scelta: string): void {
    const sostituisci = (d: Deposito): void =>
      this.depositi.update(tutti =>
        tutti.map(x => (x.trasportatoreId === d.trasportatoreId ? d : x))
      )
    // La scelta va subito nel modello: se il salvataggio fallisce il select può tornare indietro.
    sostituisci({ ...prima, predefinito: !scelta, sedeId: scelta || prima.sedeId })
    const id = prima.trasportatoreId
    const inVolo = (si: boolean): void =>
      this.salvando.update(s => {
        const nuovi = new Set(s)
        if (si) nuovi.add(id)
        else nuovi.delete(id)
        return nuovi
      })
    inVolo(true)
    this.servizio.salvaDeposito(id, scelta || null).subscribe({
      next: salvato => {
        inVolo(false)
        sostituisci(salvato)
        this.toast.success('Deposito salvato.')
      },
      error: err => {
        inVolo(false)
        sostituisci(prima)
        this.toast.error(messaggioErroreRitiri(err, 'Impossibile salvare il deposito.'))
      },
    })
  }

  private aggiorna(cambio: (m: ModuloZona) => Partial<ModuloZona>): void {
    this.modulo.update(m => (m ? { ...m, ...cambio(m) } : m))
  }
}
