import { CommonModule } from '@angular/common'
import { Component, DestroyRef, computed, inject, signal } from '@angular/core'
import { takeUntilDestroyed } from '@angular/core/rxjs-interop'
import { DomSanitizer, SafeHtml } from '@angular/platform-browser'
import { ActivatedRoute, RouterLink } from '@angular/router'
import { ButtonModule } from 'primeng/button'
import { TagModule } from 'primeng/tag'
import { Observable, Subject, merge, of } from 'rxjs'
import { catchError, finalize, map, switchMap, takeUntil, tap } from 'rxjs/operators'
import { erroreDaBlob, salvaFile } from '../../fatturazione/download-fatturazione'
import { FileScaricato } from '../../fatturazione/fatturazione.service'
import { formattaGiorno } from '../../giacenze/giorno'
import { codiceErrore } from '../../listino/errori-azione'
import {
  AllegatoLetto,
  FatturaRicevutaDettaglio,
  formattaImportoRicevuto,
  TESTO_CONSERVAZIONE,
  tipoDocumentoRicevuto,
} from './fatture-ricevute.model'
import { FattureRicevuteService } from './fatture-ricevute.service'

export const MSG_NON_TROVATA = 'Fattura non trovata.'
export const MSG_DETTAGLIO_NON_CARICATO = 'Impossibile caricare la fattura.'
export const MSG_DOCUMENTO_NON_CARICATO = 'Impossibile mostrare il documento leggibile.'
export const MSG_SCARICO_FALLITO = 'Impossibile scaricare il file.'
export const MSG_ALLEGATO_NON_TROVATO = 'Allegato non trovato.'

/**
 * Dettaglio di una fattura ricevuta (4.5p). L'HTML del backend va in un iframe con
 * `sandbox=""` (nessuno script, origine opaca): per questo si salta la sanificazione di Angular,
 * che toglierebbe gli stili.
 */
@Component({
  selector: 'app-fattura-ricevuta-dettaglio',
  standalone: true,
  imports: [CommonModule, RouterLink, ButtonModule, TagModule],
  template: `
    <div class="page pagina-lavoro">
      <a routerLink="/sdi/fatture-ricevute">Torna alle fatture ricevute</a>
      <header class="page-header">
        <div class="page-header__titles">
          <h1 class="page-title">Fattura ricevuta</h1>
          <p class="page-subtitle" *ngIf="dettaglio() as d" data-testid="fr-testata">
            {{ tipo(d.tipoDocumento) }} {{ d.numero }} del {{ giorno(d.data) }} · {{ d.cedente }} ·
            {{ importo(d.totale, d.divisa) }}
          </p>
          <p-tag
            *ngIf="dettaglio()?.prova"
            value="Prova: arrivata dall’ambiente di prova del provider, non è una fattura vera"
            severity="warning"
            icon="pi pi-exclamation-triangle"
            data-testid="fr-prova"
          />
          <span *ngIf="dettaglio()?.firmato" class="avviso-nota fr-firma" data-testid="fr-firma">
            File firmato: firma non verificata
          </span>
        </div>
        <div class="page-actions" *ngIf="dettaglio() as d">
          <p-button
            label="Scarica originale"
            icon="pi pi-download"
            [disabled]="scaricoInCorso()"
            (onClick)="scaricaOriginale(d)"
            data-testid="fr-originale"
            data-guida="fatt-ric.originale"
          />
        </div>
      </header>

      <p *ngIf="errore() as e" role="alert" class="field-error" data-testid="fr-errore">{{ e }}</p>
      <p *ngIf="caricamento()" role="status" class="text-secondary" data-testid="fr-caricamento">
        Caricamento in corso…
      </p>
      <p
        *ngIf="erroreScarico() as e"
        role="alert"
        class="field-error"
        data-testid="fr-errore-scarico"
      >
        {{ e }}
      </p>

      <section *ngIf="dettaglio()?.allegati?.length" aria-label="Allegati">
        <h2>Allegati</h2>
        <div class="fr-allegati">
          <p-button
            *ngFor="let a of dettaglio()!.allegati"
            [label]="a.nome"
            icon="pi pi-paperclip"
            [outlined]="true"
            size="small"
            [disabled]="scaricoInCorso()"
            (onClick)="scaricaAllegato(a)"
            [attr.data-testid]="'fr-allegato-' + a.indice"
          />
        </div>
      </section>

      <p
        *ngIf="dettaglio() && erroreHtml()"
        role="alert"
        class="field-error"
        data-testid="fr-errore-html"
      >
        {{ erroreHtml() }}
      </p>
      <div data-guida="fatt-ric.documento">
        <iframe
          *ngIf="documento() as html"
          sandbox=""
          class="fr-documento"
          title="Documento della fattura"
          [srcdoc]="html"
        ></iframe>
      </div>

      <p class="text-secondary">{{ testoConservazione }}</p>
    </div>
  `,
  styles: [
    `
      .fr-documento {
        width: 100%;
        height: 70vh;
        border: 1px solid var(--surface-border);
        border-radius: var(--radius-md);
        background: #fff;
      }
      .fr-firma {
        display: inline-block;
      }
      .fr-allegati {
        display: flex;
        flex-wrap: wrap;
        gap: var(--spacing-sm);
        margin-bottom: var(--spacing-md);
      }
    `,
  ],
})
export class FatturaRicevutaDettaglioComponent {
  private readonly servizio = inject(FattureRicevuteService)
  private readonly route = inject(ActivatedRoute)
  private readonly sanitizer = inject(DomSanitizer)
  private readonly destroyRef = inject(DestroyRef)

  readonly dettaglio = signal<FatturaRicevutaDettaglio | null>(null)
  readonly documento = signal<SafeHtml | null>(null)
  readonly errore = signal<string | null>(null)
  readonly erroreHtml = signal<string | null>(null)
  readonly erroreScarico = signal<string | null>(null)
  readonly scaricoInCorso = signal(false)
  readonly caricamento = computed(
    () => !this.errore() && (!this.dettaglio() || (!this.documento() && !this.erroreHtml()))
  )

  readonly testoConservazione = TESTO_CONSERVAZIONE
  readonly giorno = formattaGiorno
  readonly tipo = tipoDocumentoRicevuto
  readonly importo = formattaImportoRicevuto
  /** Salvataggio del file: sostituibile nei test. */
  salva: (file: FileScaricato, nomePredefinito: string) => void = salvaFile

  private id = ''
  /** Cambiando fattura, gli scarichi della precedente si lasciano cadere. */
  private readonly cambio$ = new Subject<void>()

  constructor() {
    this.route.paramMap
      .pipe(
        map(p => p.get('id') ?? ''),
        tap(id => {
          this.id = id
          this.cambio$.next()
          this.dettaglio.set(null)
          this.documento.set(null)
          this.errore.set(null)
          this.erroreHtml.set(null)
          this.erroreScarico.set(null)
          this.scaricoInCorso.set(false)
        }),
        switchMap(id => merge(this.leggiDettaglio(id), this.leggiHtml(id))),
        takeUntilDestroyed()
      )
      .subscribe()
  }

  scaricaOriginale(d: FatturaRicevutaDettaglio): void {
    this.scarica(this.servizio.originale(this.id), d.nomeFile)
  }

  scaricaAllegato(a: AllegatoLetto): void {
    this.scarica(this.servizio.allegato(this.id, a.indice), a.nome)
  }

  private leggiDettaglio(id: string): Observable<unknown> {
    return this.servizio.dettaglio(id).pipe(
      tap(d => this.dettaglio.set(d)),
      catchError(err => {
        const nonTrovata = (err as { status?: number } | null)?.status === 404
        this.errore.set(nonTrovata ? MSG_NON_TROVATA : MSG_DETTAGLIO_NON_CARICATO)
        return of(null)
      })
    )
  }

  private leggiHtml(id: string): Observable<unknown> {
    return this.servizio.html(id).pipe(
      tap(html => this.documento.set(this.sanitizer.bypassSecurityTrustHtml(html))),
      catchError(() => {
        // Si mostra solo se il dettaglio c'è: altrimenti basta il suo errore.
        this.erroreHtml.set(MSG_DOCUMENTO_NON_CARICATO)
        return of(null)
      })
    )
  }

  private scarica(richiesta: Observable<FileScaricato>, nome: string): void {
    if (this.scaricoInCorso()) return
    this.erroreScarico.set(null)
    this.scaricoInCorso.set(true)
    const unaSola = richiesta.pipe(
      finalize(() => this.scaricoInCorso.set(false)),
      takeUntil(this.cambio$),
      takeUntilDestroyed(this.destroyRef)
    )
    unaSola.subscribe({
      next: file => this.salva(file, nome),
      error: async (err: unknown) => {
        const codice = codiceErrore(await erroreDaBlob(err))
        this.erroreScarico.set(
          codice === 'ALLEGATO_NON_TROVATO' ? MSG_ALLEGATO_NON_TROVATO : MSG_SCARICO_FALLITO
        )
      },
    })
  }
}
