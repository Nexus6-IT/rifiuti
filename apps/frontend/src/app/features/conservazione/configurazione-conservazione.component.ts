import { CommonModule } from '@angular/common'
import { Component, DestroyRef, OnInit, inject, signal } from '@angular/core'
import { takeUntilDestroyed } from '@angular/core/rxjs-interop'
import { FormsModule } from '@angular/forms'
import { SharedModule } from 'primeng/api'
import { ButtonModule } from 'primeng/button'
import { InputSwitchModule } from 'primeng/inputswitch'
import { Observable } from 'rxjs'
import { AuthService } from '../../core/services/auth.service'
import { ToastService } from '../../core/services/toast.service'
import { codiceErrore, leggiErroriAzione } from '../listino/errori-azione'
import { ConfigurazioneConservazioneService } from './configurazione-conservazione.service'
import {
  AMBIENTI_ETICHETTE,
  AmbienteConservazione,
  CONSERVATORI_ETICHETTE,
  IN_PRODUZIONE,
  conservatoriOfferti,
  CodiceConservatore,
  ConfigurazioneConservazione,
  PASSI_ONBOARDING_ETICHETTE,
  TIPI_DOCUMENTO,
  TIPI_DOCUMENTO_ETICHETTE,
  TipoDocumentoConservazione,
  puoAmministrareConservazione,
  testoErroreConservazione,
} from './conservazione.model'

const MESSAGGIO_VERSIONE =
  'La configurazione è stata modificata da un altro utente: i dati sono stati ricaricati.'

/** Configurazione ancora inesistente (404): il modulo si compila da zero, versione 0. */
const VUOTA: ConfigurazioneConservazione = {
  conservatore: 'aruba',
  ambiente: 'TEST',
  credenzialiImpostate: false,
  idArchivio: '',
  classiDocumentali: {},
  tipiAttivi: [],
  responsabileNome: null,
  responsabileRuolo: null,
  onboarding: {},
  passiOnboarding: Object.keys(PASSI_ONBOARDING_ETICHETTE),
  versamentoAttivo: false,
  dataInizio: null,
  verificataIl: null,
  ultimoEsitoVerifica: null,
  versione: 0,
  modificatoIl: '',
  conservatoriDisponibili: ['fake', 'aruba'],
}

/**
 * Scheda «Conservazione» (C10): collegamento col conservatore scelto dall'azienda, credenziali (mai
 * mostrate: si possono solo sostituire), archivio, classi documentali, tipi di documento, responsabile,
 * checklist di onboarding, verifica della connessione e interruttore «Versamento attivo». WasteFlow
 * prepara e invia i pacchetti; la conservazione vera la fa il conservatore. Solo ADMIN modifica.
 */
@Component({
  selector: 'app-configurazione-conservazione',
  standalone: true,
  imports: [CommonModule, FormsModule, ButtonModule, InputSwitchModule, SharedModule],
  template: `
    <div class="page pagina-lavoro">
      <header class="page-header">
        <div class="page-header__titles">
          <h1 class="page-title">Conservazione: configurazione</h1>
          <p class="page-subtitle" data-testid="cons-testo-fisso">
            WasteFlow prepara e invia i pacchetti al tuo conservatore. La conservazione a norma la
            fa il conservatore con cui hai il contratto.
          </p>
        </div>
      </header>

      <p class="avviso-riquadro" role="note" data-testid="cons-nota-fir-cartacei">
        I FIR cartacei (senza xFIR) restano fuori: l’obbligo resta sull’originale cartaceo e la
        scansione non lo sostituisce.
      </p>

      <p *ngIf="errore() as e" role="alert" class="field-error" data-testid="cons-errore">
        {{ e }}
      </p>

      <section *ngIf="!cfg() && !errore()" class="surface-card" data-testid="cons-caricamento">
        <p role="status">Caricamento in corso...</p>
      </section>
      <p-button
        *ngIf="!cfg() && errore()"
        label="Riprova"
        icon="pi pi-refresh"
        [outlined]="true"
        (onClick)="carica()"
        data-testid="cons-riprova"
      />

      <ng-container *ngIf="cfg() as c">
        <p
          *ngIf="!esiste()"
          class="avviso-riquadro"
          role="status"
          data-testid="cons-non-configurata"
        >
          Nessuna configurazione: scegli il conservatore, indica l’archivio e le credenziali, poi
          salva.
        </p>

        <section
          class="surface-card"
          aria-label="Collegamento con il conservatore"
          data-guida="cons-conf.collegamento"
        >
          <div class="campo">
            <label for="cons-conservatore">Conservatore</label>
            <select
              id="cons-conservatore"
              name="conservatore"
              [(ngModel)]="conservatore"
              [disabled]="!puoModificare()"
              data-testid="cons-conservatore"
            >
              <option *ngFor="let k of c.conservatoriDisponibili" [value]="k">
                {{ etichettaConservatore(k) }}
              </option>
            </select>
          </div>
          <div class="campo">
            <label for="cons-ambiente">Ambiente</label>
            <select
              id="cons-ambiente"
              name="ambiente"
              [(ngModel)]="ambiente"
              [disabled]="!puoModificare()"
              data-testid="cons-ambiente"
            >
              <option value="TEST">{{ ambienti.TEST }} (prova)</option>
              <option value="PRODUZIONE">{{ ambienti.PRODUZIONE }}</option>
            </select>
          </div>
          <div class="campo">
            <label for="cons-archivio">Archivio presso il conservatore</label>
            <input
              id="cons-archivio"
              name="archivio"
              type="text"
              [(ngModel)]="idArchivio"
              [disabled]="!puoModificare()"
              data-testid="cons-archivio"
            />
          </div>

          <p
            *ngIf="c.credenzialiImpostate"
            class="nota-pagina"
            data-testid="cons-credenziali-impostate"
          >
            Credenziali impostate ✓. Per sostituirle compila i due campi qui sotto.
          </p>
          <div class="campo">
            <label for="cons-utente">Utente del conservatore</label>
            <input
              id="cons-utente"
              name="utente"
              type="text"
              autocomplete="off"
              [(ngModel)]="utente"
              [disabled]="!puoModificare()"
              [placeholder]="c.credenzialiImpostate ? 'Salvato: scrivi per sostituirlo' : ''"
              data-testid="cons-utente"
            />
          </div>
          <div class="campo">
            <label for="cons-password">Password del conservatore</label>
            <input
              id="cons-password"
              name="password"
              type="password"
              autocomplete="new-password"
              [(ngModel)]="password"
              [disabled]="!puoModificare()"
              [placeholder]="c.credenzialiImpostate ? 'Salvata: scrivi per sostituirla' : ''"
              data-testid="cons-password"
            />
          </div>

          <fieldset class="campo" [disabled]="!puoModificare()">
            <legend>Tipi di documento da versare</legend>
            <div *ngFor="let t of tipi" class="campo campo--riga">
              <label>
                <input
                  type="checkbox"
                  [checked]="tipiAttivi.has(t)"
                  (change)="attiva(t, $any($event.target).checked)"
                  [attr.data-testid]="'cons-tipo-' + t"
                />
                {{ etichettaTipo(t) }}
              </label>
              <input
                type="text"
                [attr.aria-label]="'Classe documentale ' + etichettaTipo(t)"
                placeholder="Classe documentale"
                [ngModel]="classi[t] ?? ''"
                (ngModelChange)="classi[t] = $event"
                [ngModelOptions]="{ standalone: true }"
                [attr.data-testid]="'cons-classe-' + t"
              />
            </div>
          </fieldset>

          <div class="campo">
            <label for="cons-resp-nome">Responsabile della conservazione</label>
            <input
              id="cons-resp-nome"
              name="respNome"
              type="text"
              [(ngModel)]="responsabileNome"
              [disabled]="!puoModificare()"
              data-testid="cons-resp-nome"
            />
          </div>
          <div class="campo">
            <label for="cons-resp-ruolo">Ruolo del responsabile</label>
            <input
              id="cons-resp-ruolo"
              name="respRuolo"
              type="text"
              [(ngModel)]="responsabileRuolo"
              [disabled]="!puoModificare()"
              data-testid="cons-resp-ruolo"
            />
          </div>
          <div class="campo">
            <label for="cons-data-inizio">Versa i documenti prodotti dal</label>
            <input
              id="cons-data-inizio"
              name="dataInizio"
              type="date"
              [(ngModel)]="dataInizio"
              [disabled]="!puoModificare()"
              data-testid="cons-data-inizio"
            />
          </div>
          <p-button
            label="Salva"
            icon="pi pi-check"
            styleClass="wf-primario"
            [disabled]="!puoModificare() || inCorso()"
            [loading]="inCorso()"
            (onClick)="salva()"
            data-testid="cons-salva"
          />
        </section>

        <section
          *ngIf="esiste()"
          class="surface-card"
          aria-label="Verifica e versamento"
          data-guida="cons-conf.versamento"
        >
          <div class="riga-azioni">
            <p-button
              label="Verifica connessione"
              icon="pi pi-bolt"
              [outlined]="true"
              [disabled]="!puoModificare() || inCorso()"
              (onClick)="verifica()"
              data-testid="cons-verifica"
            />
          </div>
          <p
            *ngIf="c.verificataIl"
            class="avviso-riquadro"
            role="status"
            data-testid="cons-verificata"
          >
            Connessione verificata il {{ c.verificataIl | date: 'dd/MM/yyyy HH:mm' }}.
          </p>
          <p
            *ngIf="!c.verificataIl && c.ultimoEsitoVerifica"
            class="field-error"
            role="status"
            data-testid="cons-esito-ko"
          >
            Verifica non riuscita: {{ c.ultimoEsitoVerifica }}
          </p>
          <div class="campo campo--riga">
            <label for="cons-versamento-sw">Versamento attivo</label>
            <p-inputSwitch
              inputId="cons-versamento-sw"
              [ngModel]="c.versamentoAttivo"
              (ngModelChange)="cambiaVersamento($event)"
              [disabled]="
                !puoModificare() || inCorso() || (!c.versamentoAttivo && !prontoAllAccensione(c))
              "
              data-testid="cons-versamento"
            />
          </div>
          <p class="nota-pagina" data-testid="cons-nota-versamento">
            L’interruttore si abilita solo dopo una verifica riuscita e con la checklist completa;
            si spegne da solo se cambi conservatore, ambiente, archivio o credenziali.
          </p>
        </section>

        <section
          *ngIf="esiste()"
          class="surface-card"
          aria-label="Checklist di onboarding"
          data-guida="cons-conf.checklist"
        >
          <h2>Checklist di onboarding</h2>
          <ul class="elenco-passi">
            <li *ngFor="let p of c.passiOnboarding">
              <label>
                <input
                  type="checkbox"
                  [checked]="!!c.onboarding[p]"
                  [disabled]="!puoModificare() || inCorso()"
                  (change)="passo(p, $any($event.target).checked)"
                  [attr.data-testid]="'cons-passo-' + p"
                />
                {{ etichettaPasso(p) }}
              </label>
              <span *ngIf="c.onboarding[p] as s" class="nota-pagina">
                — {{ s.il | date: 'dd/MM/yyyy' }}
              </span>
            </li>
          </ul>
        </section>
      </ng-container>
    </div>
  `,
})
export class ConfigurazioneConservazioneComponent implements OnInit {
  private readonly servizio = inject(ConfigurazioneConservazioneService)
  private readonly auth = inject(AuthService)
  private readonly toast = inject(ToastService)
  private readonly destroyRef = inject(DestroyRef)
  private readonly inProduzione = inject(IN_PRODUZIONE)

  readonly cfg = signal<ConfigurazioneConservazione | null>(null)
  readonly esiste = signal(false)
  readonly errore = signal<string | null>(null)
  readonly inCorso = signal(false)

  readonly tipi = TIPI_DOCUMENTO
  readonly ambienti = AMBIENTI_ETICHETTE

  conservatore: CodiceConservatore = 'fake'
  ambiente: AmbienteConservazione = 'TEST'
  idArchivio = ''
  utente = ''
  password = ''
  classi: Record<string, string> = {}
  tipiAttivi = new Set<TipoDocumentoConservazione>()
  responsabileNome = ''
  responsabileRuolo = ''
  dataInizio = ''

  readonly puoModificare = () => puoAmministrareConservazione(this.auth.currentUser()?.role)
  readonly etichettaConservatore = (k: string) =>
    CONSERVATORI_ETICHETTE[k as CodiceConservatore] ?? k
  readonly etichettaTipo = (t: TipoDocumentoConservazione) => TIPI_DOCUMENTO_ETICHETTE[t]
  readonly etichettaPasso = (p: string) => PASSI_ONBOARDING_ETICHETTE[p] ?? p

  /** Verifica riuscita e ogni passo della checklist spuntato. */
  readonly prontoAllAccensione = (c: ConfigurazioneConservazione): boolean =>
    !!c.verificataIl && c.passiOnboarding.every(p => !!c.onboarding[p])

  ngOnInit(): void {
    this.carica()
  }

  carica(messaggio: string | null = null): void {
    this.servizio
      .leggi()
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: c => {
          this.esiste.set(true)
          this.applica(c)
          this.errore.set(messaggio)
        },
        error: err => {
          if ((err as { status?: number } | null)?.status === 404) {
            this.esiste.set(false)
            this.applica({
              ...VUOTA,
              conservatoriDisponibili: conservatoriOfferti(this.inProduzione),
              conservatore: conservatoriOfferti(this.inProduzione)[0],
            })
            this.errore.set(null)
            return
          }
          this.errore.set(testoErroreConservazione(err, 'Impossibile caricare la configurazione.'))
        },
      })
  }

  private applica(c: ConfigurazioneConservazione): void {
    this.cfg.set(c)
    this.conservatore = c.conservatore
    this.ambiente = c.ambiente
    this.idArchivio = c.idArchivio
    this.classi = { ...c.classiDocumentali }
    this.tipiAttivi = new Set(c.tipiAttivi)
    this.responsabileNome = c.responsabileNome ?? ''
    this.responsabileRuolo = c.responsabileRuolo ?? ''
    this.dataInizio = c.dataInizio ?? ''
    // Le credenziali non tornano mai dal server: i campi si svuotano dopo ogni risposta.
    this.utente = ''
    this.password = ''
  }

  attiva(t: TipoDocumentoConservazione, attivo: boolean): void {
    if (attivo) this.tipiAttivi.add(t)
    else this.tipiAttivi.delete(t)
  }

  salva(): void {
    const corrente = this.cfg()
    if (!corrente || this.inCorso()) return
    const utente = this.utente.trim()
    const password = this.password.trim()
    if (!this.idArchivio.trim()) {
      this.errore.set('Indica l’archivio presso il conservatore.')
      return
    }
    if (!this.esiste() && (!utente || !password)) {
      this.errore.set('Inserisci le credenziali del conservatore (utente e password).')
      return
    }
    if (!!utente !== !!password) {
      this.errore.set('Per sostituire le credenziali compila sia l’utente sia la password.')
      return
    }
    const classi: Record<string, string> = {}
    for (const t of this.tipiAttivi) if (this.classi[t]?.trim()) classi[t] = this.classi[t].trim()
    this.esegui(
      this.servizio.salva({
        conservatore: this.conservatore,
        ambiente: this.ambiente,
        idArchivio: this.idArchivio.trim(),
        ...(utente && password ? { credenziali: { utente, password } } : {}),
        classiDocumentali: classi,
        tipiAttivi: TIPI_DOCUMENTO.filter(t => this.tipiAttivi.has(t)),
        responsabileNome: this.responsabileNome.trim() || null,
        responsabileRuolo: this.responsabileRuolo.trim() || null,
        dataInizio: this.dataInizio || null,
        versione: corrente.versione,
      }),
      'Configurazione salvata.'
    )
  }

  verifica(): void {
    if (this.inCorso()) return
    this.inCorso.set(true)
    this.errore.set(null)
    this.servizio
      .verifica()
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: r => {
          this.inCorso.set(false)
          this.applica(r.configurazione)
          if (r.esito.ok) this.toast.success('Connessione verificata.', 'Conservazione')
          else this.toast.warn(r.esito.dettaglio, 'Verifica non riuscita')
        },
        error: err => this.fallita(err, 'Impossibile verificare la connessione.'),
      })
  }

  cambiaVersamento(attivo: boolean): void {
    const corrente = this.cfg()
    if (!corrente) return
    this.esegui(
      this.servizio.impostaVersamentoAttivo(attivo, corrente.versione),
      attivo ? 'Versamento attivato.' : 'Versamento spento.'
    )
  }

  /** Spunta o toglie un passo: salva i valori già salvati dal server, non quelli ancora in modifica. */
  passo(passo: string, fatto: boolean): void {
    const corrente = this.cfg()
    if (!corrente) return
    this.esegui(
      this.servizio.salva({
        conservatore: corrente.conservatore,
        ambiente: corrente.ambiente,
        idArchivio: corrente.idArchivio,
        onboarding: { [passo]: fatto },
        versione: corrente.versione,
      }),
      'Checklist aggiornata.'
    )
  }

  private esegui(chiamata: Observable<ConfigurazioneConservazione>, messaggio: string): void {
    this.inCorso.set(true)
    this.errore.set(null)
    chiamata.pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: c => {
        this.inCorso.set(false)
        this.esiste.set(true)
        this.applica(c)
        const annullati = c.pacchettiAnnullati ?? 0
        this.toast.success(
          annullati > 0 ? `${messaggio} ${annullati} pacchetti in attesa annullati.` : messaggio,
          'Conservazione'
        )
      },
      error: err => this.fallita(err, 'Impossibile salvare la configurazione.'),
    })
  }

  private fallita(err: unknown, ripiego: string): void {
    this.inCorso.set(false)
    const e = leggiErroriAzione(err, ripiego)
    if (e.conflitto && e.rilettura && codiceErrore(err) === 'VERSIONE_SUPERATA') {
      this.carica(MESSAGGIO_VERSIONE)
      return
    }
    this.errore.set(testoErroreConservazione(err, ripiego))
    // L'interruttore e' legato a `cfg`: dopo un rifiuto torna al valore del server.
    const c = this.cfg()
    this.cfg.set(c ? { ...c } : null)
  }
}
