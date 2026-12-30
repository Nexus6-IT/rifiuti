import { CommonModule } from '@angular/common'
import {
  Component,
  EventEmitter,
  HostListener,
  Input,
  OnChanges,
  OnDestroy,
  Output,
  SimpleChanges,
  inject,
  signal,
} from '@angular/core'
import { ButtonModule } from 'primeng/button'
import { DialogModule } from 'primeng/dialog'
import { EMPTY, Observable, Subject, Subscription, defer, from, of, throwError, timer } from 'rxjs'
import { catchError, concatMap, map, retry, takeUntil, tap } from 'rxjs/operators'
import { aziendaCambiata } from '../../../core/interceptors/scrittura-bloccata.interceptor'
import { codiceErrore } from '../../listino/errori-azione'
import { AuthService } from '../../../core/services/auth.service'
import { RicaricaVoluta } from '../../../core/services/ricarica-pagina'
import { RipristinaFocusDirective } from '../../../shared/directives/ripristina-focus.directive'
import { EsitoArchiviazioneFile, testoMotivoScarto } from './fatture-ricevute.model'
import { FattureRicevuteService } from './fatture-ricevute.service'

const MB = 1024 * 1024
export const DIMENSIONE_MASSIMA_FILE = 5 * MB
export const DIMENSIONE_MASSIMA_ZIP = 50 * MB

/**
 * Il limite di frequenza dell'API (10/s, 100/min, 1000 ogni 15 minuti) si supera caricando molti
 * file: sul 429 lo stesso file si ritenta, per al massimo questo numero di volte.
 */
export const MAX_NUOVI_TENTATIVI = 5
/** Attesa quando `Retry-After-*` non c'è o non è leggibile (CORS in sviluppo). */
export const ATTESA_PREDEFINITA_MS = 15_000
/** 503 `CARICAMENTO_OCCUPATO`: il backend ne elabora uno alla volta, si aspetta il proprio turno. */
export const ATTESA_OCCUPATO_MS = 5_000
export const TETTO_OCCUPATO_MS = 5 * 60_000
export const MSG_OCCUPATO = 'Un altro caricamento è in corso: attendo…'
const INTESTAZIONI_ATTESA = [
  'Retry-After',
  'Retry-After-short',
  'Retry-After-medium',
  'Retry-After-long',
]

interface Voce {
  file: File
  stato: 'ATTESA' | 'INVIO' | 'FATTO' | 'ERRORE' | 'NON_INVIATA'
  esiti: EsitoArchiviazioneFile[]
  /** File che non sono fatture (nello zip, o il file stesso). */
  ignorati: number
  /** Nomi dei file ignorati che non sono metadati. */
  nomiIgnorati: string[]
  errore: string | null
  /** Perché si sta aspettando (429). */
  nota: string | null
}

/** Tentativi già spesi sul file in corso. */
interface Attese {
  troppeRichieste: number
  occupatoDal: number | null
}

function testoEsito(e: EsitoArchiviazioneFile): string {
  if (e.esito === 'GIA_PRESENTE') return 'Già presente'
  if (e.esito === 'RIFIUTATO') {
    const motivi = e.motivi.length ? e.motivi.join('; ') : null
    return `Rifiutata: ${motivi ?? (e.motivo ? testoMotivoScarto(e.motivo) : 'motivo non indicato')}`
  }
  if (e.esito === 'DA_CONFERMARE') {
    const quali = e.fatture.map(f => `${f.numero} del ${f.data.split('-').reverse().join('/')}`)
    return `Non caricata: già in archivio come prova (${quali.join(', ')})`
  }
  const nuove = e.fatture.filter(f => f.esito === 'NUOVA').length
  return `Archiviata (${nuove} ${nuove === 1 ? 'nuova' : 'nuove'})`
}

/** Nomi dei file ignorati mostrati: oltre si dice quanti altri. */
const NOMI_IGNORATI_MOSTRATI = 20

/** `: a.pdf, b.txt e altri 3 e 2 di metadati`; vuoto se sono tutti metadati. */
function elencoIgnorati(v: Voce): string {
  const nomi = v.nomiIgnorati
  if (nomi.length === 0) return ''
  const altri = nomi.length - NOMI_IGNORATI_MOSTRATI
  const metadati = v.ignorati - nomi.length
  return (
    `: ${nomi.slice(0, NOMI_IGNORATI_MOSTRATI).join(', ')}` +
    (altri > 0 ? ` e altri ${altri}` : '') +
    (metadati > 0 ? ` e ${metadati} di metadati` : '')
  )
}

/** Solo il 413 porta un testo scritto per l'utente: gli altri non si mostrano. */
function messaggioCaricamento(err: unknown): string {
  const e = err as { status?: number; error?: { message?: unknown } } | null
  if (e?.status === 413) {
    const m = e.error?.message
    return typeof m === 'string' && m ? m : 'il file è troppo grande'
  }
  if (occupato(err)) return 'un altro caricamento è ancora in corso, riprova più tardi'
  if (e?.status === 429) return 'troppe richieste, riprova fra qualche minuto'
  if (aziendaCambiata(err)) return "azienda o utente cambiati in un'altra scheda"
  if (e?.status === 403) return 'non hai i permessi per caricare le fatture'
  return 'caricamento non riuscito, riprova'
}

const occupato = (err: unknown): boolean =>
  (err as { status?: number } | null)?.status === 503 &&
  codiceErrore(err) === 'CARICAMENTO_OCCUPATO'

/** Senza una risposta del nostro server la fattura potrebbe essere stata archiviata. */
const esitoIgnoto = (err: unknown): boolean => {
  const status = (err as { status?: number } | null)?.status ?? 0
  return (status < 400 || status >= 500) && !occupato(err)
}

/** Millisecondi da attendere: il più lungo dei `Retry-After[-*]` (in secondi). */
function attesaDa(err: unknown, predefinita: number): number {
  const intestazioni = (err as { headers?: { get(nome: string): string | null } }).headers
  const secondi = INTESTAZIONI_ATTESA.map(n => Number(intestazioni?.get(n))).filter(
    s => Number.isFinite(s) && s > 0
  )
  return secondi.length ? Math.max(...secondi) * 1000 : predefinita
}

const eZip = (file: File): boolean => /\.zip$/i.test(file.name)

const inAttesa = (v: Voce): number => v.esiti.filter(e => e.esito === 'DA_CONFERMARE').length

/** Anche una già presente: può aggiungere «Caricata a mano» a quella arrivata dal provider. */
const inArchivio = (e: EsitoArchiviazioneFile): boolean =>
  e.esito === 'ARCHIVIATO' || e.esito === 'GIA_PRESENTE'

/** Dopo la conferma lo zip torna intero: chi era già in archivio tiene il primo esito. */
const unisci = (
  prima: EsitoArchiviazioneFile[],
  dopo: EsitoArchiviazioneFile[]
): EsitoArchiviazioneFile[] =>
  prima.length === dopo.length ? dopo.map((e, k) => (inArchivio(prima[k]) ? prima[k] : e)) : dopo

function troppoGrande(file: File): string | null {
  const limite = eZip(file) ? DIMENSIONE_MASSIMA_ZIP : DIMENSIONE_MASSIMA_FILE
  return file.size > limite ? `il file supera ${limite / MB} MB` : null
}

/** Caricamento delle fatture ricevute (4.5p): un file per richiesta, uno alla volta. */
@Component({
  selector: 'app-caricamento-fatture-dialog',
  standalone: true,
  imports: [CommonModule, ButtonModule, DialogModule, RipristinaFocusDirective],
  template: `
    <p-dialog
      [appRipristinaFocus]="visible"
      [visible]="visible"
      (visibleChange)="$event ? null : chiudi()"
      header="Carica fatture"
      [modal]="true"
      [draggable]="false"
      [closable]="!inCorso()"
      [closeOnEscape]="!inCorso()"
      [style]="{ width: '36rem', maxWidth: '96vw' }"
    >
      <p>
        File XML o P7M fino a 5 MB ciascuno, oppure uno zip fino a 50 MB. Puoi scegliere più file
        insieme.
      </p>
      <label for="fr-file" class="sr-only">File da caricare</label>
      <input
        #campo
        id="fr-file"
        type="file"
        multiple
        accept=".xml,.p7m,.zip"
        [disabled]="inCorso()"
        (change)="daCampo(campo)"
        data-testid="fr-file"
      />

      <div aria-live="polite">
        <div
          *ngFor="let v of voci(); let i = index"
          class="fr-esito"
          [attr.data-testid]="'fr-esito-' + i"
        >
          <strong class="fr-nome">{{ v.file.name }}</strong>
          <span *ngIf="v.stato === 'ATTESA'">In attesa</span>
          <span *ngIf="v.stato === 'ATTESA' && v.nota">{{ v.nota }}</span>
          <span *ngIf="v.stato === 'NON_INVIATA'">Non inviata</span>
          <span *ngIf="v.stato === 'INVIO'">Invio in corso…</span>
          <span *ngIf="v.stato === 'ERRORE'" class="field-error">Non caricata: {{ v.errore }}</span>
          <ng-container *ngIf="v.stato === 'FATTO'">
            <ng-container *ngIf="v.esiti.length === 0">
              <span *ngIf="v.ignorati === 0">Nessuna fattura trovata nel file.</span>
              <ng-container *ngIf="v.ignorati > 0">
                <span *ngIf="eZip(v.file); else singolo">
                  Lo zip contiene solo file ignorati ({{ v.ignorati }}): nessuna fattura da
                  caricare.
                  <ng-container *ngIf="v.nomiIgnorati.length > 0">
                    File ignorati{{ elencoIgnorati(v) }}.
                  </ng-container>
                </span>
                <ng-template #singolo>
                  <span class="text-secondary" [attr.data-testid]="'fr-ignorati-' + i">
                    File ignorato: non è una fattura.
                  </span>
                </ng-template>
              </ng-container>
            </ng-container>
            <span *ngFor="let e of v.esiti" [class.field-error]="e.esito === 'RIFIUTATO'">
              <ng-container *ngIf="v.esiti.length > 1 || e.nomeFile !== v.file.name">
                {{ e.nomeFile }}:
              </ng-container>
              {{ testo(e) }}
            </span>
            <ng-container *ngIf="inAttesa(v) as n">
              <span *ngIf="n === 1">
                Se è una fattura vera puoi archiviarla: non si potrà più togliere.
              </span>
              <span *ngIf="n > 1">
                Se sono fatture vere puoi archiviarle: non si potranno più togliere. Per sceglierne
                solo alcune, caricale con file separati.
              </span>
              <p-button
                [label]="n === 1 ? 'Archivia come vera' : 'Archivia come vere tutte e ' + n"
                severity="secondary"
                [outlined]="true"
                [disabled]="inCorso()"
                (onClick)="confermaProva(i)"
                [attr.data-testid]="'fr-conferma-prova-' + i"
              />
            </ng-container>
            <span
              *ngIf="v.esiti.length > 0 && v.ignorati > 0"
              class="text-secondary"
              [attr.data-testid]="'fr-ignorati-' + i"
            >
              {{ v.ignorati }} {{ v.ignorati === 1 ? 'file ignorato' : 'file ignorati'
              }}{{ elencoIgnorati(v) }}
            </span>
          </ng-container>
        </div>
      </div>

      <ng-template pTemplate="footer">
        <p-button
          *ngIf="inCorso() && !interrotto()"
          label="Interrompi"
          severity="secondary"
          [outlined]="true"
          (onClick)="interrompi()"
          data-testid="fr-interrompi"
        />
        <p-button
          label="Chiudi"
          [text]="true"
          [disabled]="inCorso()"
          (onClick)="chiudi()"
          data-testid="fr-chiudi"
        />
      </ng-template>
    </p-dialog>
  `,
  styles: [
    `
      .fr-esito {
        display: flex;
        flex-direction: column;
        gap: var(--spacing-xs);
        margin-top: var(--spacing-sm);
        padding: var(--spacing-sm) var(--spacing-md);
        border: 1px solid var(--surface-border);
        border-radius: var(--radius-md);
        overflow-wrap: anywhere;
      }
    `,
  ],
})
export class CaricamentoFattureDialogComponent implements OnChanges, OnDestroy {
  private readonly servizio = inject(FattureRicevuteService)
  private readonly ricaricaVoluta = inject(RicaricaVoluta)
  private readonly auth = inject(AuthService)

  @Input() visible = false
  @Output() readonly chiuso = new EventEmitter<void>()
  /** L'archivio è cambiato, o potrebbe (risposta andata persa): l'elenco va riletto. */
  @Output() readonly caricate = new EventEmitter<void>()

  readonly voci = signal<Voce[]>([])
  readonly inCorso = signal(false)
  readonly interrotto = signal(false)
  readonly testo = testoEsito
  readonly eZip = eZip
  readonly inAttesa = inAttesa
  readonly elencoIgnorati = elencoIgnorati
  private readonly stop$ = new Subject<void>()
  private coda?: Subscription
  private daRileggere = false

  ngOnChanges(cambi: SimpleChanges): void {
    if (cambi['visible'] && this.visible && !this.inCorso()) this.voci.set([])
  }

  /** `unsubscribe` e non `takeUntil`: distruggendo non deve partire `complete` (e `caricate`). */
  ngOnDestroy(): void {
    this.coda?.unsubscribe()
  }

  @HostListener('window:beforeunload', ['$event'])
  avvisaUscita(evento: BeforeUnloadEvent): void {
    if (!this.inCorso() || this.ricaricaVoluta.inCorso) return
    evento.preventDefault()
    evento.returnValue = ''
  }

  daCampo(campo: HTMLInputElement): void {
    this.scegli(Array.from(campo.files ?? []))
    // Così lo stesso file si può scegliere di nuovo.
    campo.value = ''
  }

  scegli(file: File[]): void {
    if (this.inCorso() || file.length === 0) return
    this.voci.set(
      file.map(f => {
        const errore = troppoGrande(f)
        const stato = errore ? 'ERRORE' : 'ATTESA'
        return { file: f, stato, esiti: [], ignorati: 0, nomiIgnorati: [], errore, nota: null }
      })
    )
    const daInviare = this.voci().flatMap((v, i) => (v.stato === 'ATTESA' ? [i] : []))
    if (daInviare.length > 0) this.avvia(daInviare)
  }

  /** Rimanda il file: le sue fatture già in archivio come prova entrano come vere. */
  confermaProva(i: number): void {
    if (!this.inCorso()) this.avvia([i], true)
  }

  private avvia(daInviare: number[], confermaProva = false): void {
    this.interrotto.set(false)
    this.inCorso.set(true)
    this.daRileggere = false
    this.coda = from(daInviare)
      .pipe(concatMap(i => (this.interrotto() ? EMPTY : this.invia(i, confermaProva))))
      .subscribe({
        complete: () => {
          this.inCorso.set(false)
          // Con un token di un'altra azienda si leggerebbe il suo elenco sotto questa pagina.
          if (this.daRileggere && this.auth.eDellaScheda(this.auth.getAccessToken())) {
            this.caricate.emit()
          }
        },
      })
  }

  /** Ferma la coda: il file in volo finisce (il server può averlo già archiviato). */
  interrompi(): void {
    this.interrotto.set(true)
    this.voci.update(voci =>
      voci.map(v => (v.stato === 'ATTESA' ? { ...v, stato: 'NON_INVIATA', nota: null } : v))
    )
    this.stop$.next()
  }

  private invia(i: number, confermaProva: boolean): Observable<unknown> {
    const { file, esiti: prima } = this.voci()[i]
    const attese: Attese = { troppeRichieste: 0, occupatoDal: null }
    return defer(() => {
      this.aggiorna(i, { stato: 'INVIO', nota: null })
      return confermaProva ? this.servizio.carica(file, true) : this.servizio.carica(file)
    }).pipe(
      retry({ delay: err => this.attendi(i, err, attese) }),
      tap({
        next: r => (this.daRileggere ||= r.esiti.some(inArchivio)),
        error: err => (this.daRileggere ||= esitoIgnoto(err)),
      }),
      map(r => ({
        stato: 'FATTO' as const,
        esiti: confermaProva ? unisci(prima, r.esiti) : r.esiti,
        ignorati: r.ignorati,
        nomiIgnorati: r.nomiIgnorati ?? [],
      })),
      catchError(err => {
        // Anche i file dopo verrebbero fermati: restano da inviare.
        if (aziendaCambiata(err)) this.interrompi()
        return of({ stato: 'ERRORE' as const, errore: messaggioCaricamento(err) })
      }),
      tap(esito => this.aggiorna(i, esito))
    )
  }

  /**
   * Si ritentano solo il 429 (a numero) e il 503 di caricamento occupato (a tempo). Interrompendo,
   * l'attesa finisce senza altri invii.
   */
  private attendi(i: number, err: unknown, attese: Attese): Observable<unknown> {
    const inCoda = occupato(err)
    if (!inCoda && (err as { status?: number } | null)?.status !== 429) {
      return throwError(() => err)
    }
    if (this.interrotto()) {
      this.aggiorna(i, { stato: 'NON_INVIATA' })
      return EMPTY
    }
    const ms = attesaDa(err, inCoda ? ATTESA_OCCUPATO_MS : ATTESA_PREDEFINITA_MS)
    if (inCoda) {
      attese.occupatoDal ??= Date.now()
      if (Date.now() + ms - attese.occupatoDal > TETTO_OCCUPATO_MS) return throwError(() => err)
    } else if (++attese.troppeRichieste > MAX_NUOVI_TENTATIVI) {
      return throwError(() => err)
    }
    this.aggiorna(i, {
      stato: 'ATTESA',
      nota: inCoda
        ? MSG_OCCUPATO
        : `Troppe richieste: nuovo tentativo fra ${Math.ceil(ms / 1000)} secondi.`,
    })
    return timer(ms).pipe(takeUntil(this.stop$))
  }

  chiudi(): void {
    if (!this.inCorso()) this.chiuso.emit()
  }

  private aggiorna(indice: number, cambi: Partial<Voce>): void {
    this.voci.update(voci => voci.map((v, i) => (i === indice ? { ...v, ...cambi } : v)))
  }
}
