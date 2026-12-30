import { Component, computed, inject, signal } from '@angular/core'
import { CommonModule } from '@angular/common'
import { FormsModule } from '@angular/forms'
import { HttpErrorResponse } from '@angular/common/http'
import { ButtonModule } from 'primeng/button'

import { AuthService } from '../../../core/services/auth.service'
import { ToastService } from '../../../core/services/toast.service'
import {
  AnteprimaAnnullamento,
  AnteprimaSblocco,
  CampioneRiga,
  ConfrontoRiconciliazione,
  EsitoCampione,
  LottoDelRapporto,
  LottoFallito,
  RapportoRiconciliazione,
  RiconciliazioneImportService,
  RiepilogoRapporto,
  VoceConfronto,
} from './riconciliazione-import.service'

/** La pagina governa l'import di tutte le aziende: stesso ruolo che il backend pretende. */
const RUOLI_AMMESSI = ['SUPER_ADMIN']
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const MOTIVO_MINIMO = 5
/** Il motivo dell'annullamento di un lotto finisce nella traccia: da 10 a 500 caratteri. */
const MOTIVO_ANNULLAMENTO_MINIMO = 10
const MOTIVO_ANNULLAMENTO_MASSIMO = 500
/** Gli ambiti che portano movimenti o FIR: solo per questi lotti c'e' un invio da sbloccare. */
/**
 * Scaglioni del D.M. 59/2023 come SUGGERIMENTO per la data d'inizio dell'obbligo: da confermare col consulente
 * dell'azienda (conta la data d'iscrizione effettiva). Non c'e' un default: la data la sceglie il SUPER_ADMIN.
 */
export const SCAGLIONI_OBBLIGO: ReadonlyArray<{ etichetta: string; data: string }> = [
  { etichetta: '1° scaglione (oltre 50 dipendenti, gestori): 13/02/2025', data: '2025-02-13' },
  { etichetta: '2° scaglione (11-50 dipendenti): 14/08/2025', data: '2025-08-14' },
  { etichetta: '3° scaglione (fino a 10 dipendenti): 13/02/2026', data: '2026-02-13' },
]
const AMBITI_SBLOCCABILI: ReadonlyArray<LottoDelRapporto['ambito']> = ['REGISTRO', 'FIR']

const ETICHETTA_CONFRONTO: Record<ConfrontoRiconciliazione['esito'], string> = {
  OK: 'Coincide',
  DIFFERENZE: 'Differenze',
  NON_APPLICABILE: 'Non applicabile',
  NON_VERIFICATO: 'Non verificato',
}

/**
 * Pagina «Riconciliazione import» (SUPER_ADMIN): rapporto versionato con i confronti 1-5, il campione a
 * mano (confronto 6), il verbale firmato e la chiusura.
 *
 * TRE REGOLE VISIBILI QUI:
 * 1. Il pulsante «Chiudi» e' sempre mostrato, mai nascosto: e' DISABILITATO con la ragione scritta
 *    accanto (differenze aperte, campioni senza esito o non corrispondenti).
 * 2. La chiusura chiede una conferma in due passaggi e invia la versione letta: se nel frattempo il
 *    rapporto e' cambiato il backend risponde 409 e la pagina lo rilegge.
 * 3. Una differenza si accetta solo con un motivo (minimo 5 caratteri) e crea una versione nuova.
 *
 * SBLOCCO DELL'INVIO (I9): a rapporto chiuso, per ogni lotto di registro o FIR. «Sblocca l'invio» e'
 * sempre mostrato e disabilitato con la ragione scritta se manca il verbale firmato. Due passaggi: il
 * primo mostra l'anteprima (conteggi per esito), il secondo, con la conferma esplicita, sblocca. Lo
 * sblocco non invia nulla: i movimenti in coda partono solo col giro di trasmissione del registro.
 *
 * ANNULLAMENTO DEL LOTTO (I10): per ogni lotto `COMPLETATO` non sbloccato. Due passaggi: il primo chiede il
 * motivo e mostra l'anteprima (righe che cancellerebbe, o le dipendenze che lo impediscono), il secondo, con
 * la conferma esplicita, annulla. Un lotto sbloccato non si annulla (lo sblocco non si disfa).
 */
@Component({
  selector: 'app-riconciliazione-import',
  standalone: true,
  imports: [CommonModule, FormsModule, ButtonModule],
  template: `
    <div class="page">
      <header class="page-header">
        <div class="page-header__titles">
          <h1 class="page-title">Riconciliazione import</h1>
          <p class="page-subtitle">
            Confronto fra l'archivio del gestionale precedente e quanto caricato in WasteFlow. Il
            rapporto si genera con
            <code>migrazione:riconcilia</code>; qui si controllano i confronti, si accettano le
            differenze con un motivo, si da l'esito al campione, si carica il verbale firmato e si
            chiude.
          </p>
        </div>
      </header>

      <section
        *ngIf="!autorizzato()"
        class="surface-card"
        data-testid="riconciliazione-non-autorizzato"
      >
        <div class="empty-state">
          <i class="pi pi-lock empty-state__icon" aria-hidden="true"></i>
          <span class="empty-state__title">Accesso riservato</span>
          <p>Questa pagina governa l'import di tutte le aziende: e riservata al SUPER_ADMIN.</p>
        </div>
      </section>

      <ng-container *ngIf="autorizzato()">
        <section class="surface-card">
          <label for="tenant-id"><strong>Azienda (identificativo)</strong></label>
          <div class="flex align-items-center gap-2 mt-2">
            <input
              id="tenant-id"
              data-guida="riconciliazione.azienda"
              type="text"
              class="p-inputtext"
              style="min-width: 24rem"
              placeholder="00000000-0000-0000-0000-000000000000"
              [ngModel]="tenantId()"
              (ngModelChange)="tenantId.set($event.trim())"
              data-testid="riconciliazione-tenant"
            />
            <p-button
              label="Cerca rapporti"
              icon="pi pi-search"
              [disabled]="!tenantValido()"
              (onClick)="caricaElenco()"
              data-guida="riconciliazione.cerca"
              data-testid="riconciliazione-cerca"
            ></p-button>
          </div>
          <p *ngIf="tenantId() && !tenantValido()" class="text-secondary mt-2">
            L'identificativo dell'azienda non e valido.
          </p>
        </section>

        <p *ngIf="errore()" class="mt-3" role="alert" data-testid="riconciliazione-errore">
          {{ errore() }}
        </p>

        <ng-template #boxAnnulla let-l>
          <ng-container *ngIf="annullamentoInCorso()?.lotto?.id === l.id">
            <div *ngIf="annullamentoInCorso() as c" data-testid="annulla-box">
              <label for="annulla-motivo"><strong>Motivo dell'annullamento</strong></label>
              <textarea
                id="annulla-motivo"
                class="p-inputtext w-full"
                rows="2"
                maxlength="500"
                [ngModel]="c.motivo"
                (ngModelChange)="impostaMotivoAnnullamento($event)"
                data-testid="annulla-motivo"
              ></textarea>
              <p class="text-secondary">
                Da {{ motivoAnnullamentoMinimo }} a {{ motivoAnnullamentoMassimo }} caratteri:
                finisce nella traccia.
              </p>
              <p-button
                label="Controlla cosa cancella"
                icon="pi pi-search"
                [disabled]="!motivoAnnullamentoValido()"
                (onClick)="controllaAnnullamento()"
                data-testid="annulla-controlla"
              ></p-button>
              <p-button
                label="Chiudi"
                [text]="true"
                (onClick)="chiudiAnnullamento()"
                data-testid="annulla-chiudi"
              ></p-button>
              <div *ngIf="c.dipendenze as dip" data-testid="annulla-dipendenze">
                <p>
                  Il lotto non si puo annullare: qualcosa dipende dalle sue righe. Eliminare prima
                  le dipendenze, oppure lasciare il lotto cosi.
                </p>
                <ul>
                  <li *ngFor="let d of dipendenzeElenco(dip)">
                    {{ etichettaCategoria(d.categoria) }}: {{ d.n }}
                  </li>
                </ul>
              </div>
              <div *ngIf="c.anteprima as a" data-testid="annulla-conferma-box">
                <p
                  *ngIf="verbaleDecade(c.lotto)"
                  class="font-bold"
                  role="alert"
                  data-testid="annulla-avviso-verbale"
                >
                  Il rapporto di riconciliazione di questo lotto e chiuso con un verbale firmato:
                  annullando il lotto il verbale decade e servira un nuovo rapporto sul lotto
                  ricaricato, con un nuovo verbale.
                </p>
                <p>L'annullamento cancella le righe importate di questo lotto e non si annulla:</p>
                <ul>
                  <li *ngFor="let d of dipendenzeElenco(a.cancellate)">
                    {{ etichettaCategoria(d.categoria) }}: {{ d.n }}
                  </li>
                </ul>
                <p-button
                  label="Conferma l'annullamento"
                  icon="pi pi-check"
                  severity="danger"
                  [disabled]="annullamentoInviato()"
                  (onClick)="confermaAnnullamento()"
                  data-testid="annulla-conferma"
                ></p-button>
              </div>
            </div>
          </ng-container>
        </ng-template>

        <section
          *ngIf="falliti() as lf"
          [hidden]="lf.length === 0"
          class="surface-card mt-4"
          data-testid="falliti-sezione"
        >
          <h2>Lotti falliti</h2>
          <p class="text-secondary">
            Un lotto fallito lascia righe parziali (bloccate all'invio) e non sta in nessun
            rapporto: si annulla da qui, con gli stessi due passaggi, e poi si ricarica il
            pacchetto.
          </p>
          <ul class="list-none p-0">
            <li *ngFor="let l of lf" class="py-2" [attr.data-testid]="'falliti-riga-' + l.id">
              <span>Lotto {{ etichettaAmbito(l.ambito) }} {{ l.archivio }} — {{ l.stato }}</span>
              <span *ngIf="l.errore" class="text-secondary"> ({{ l.errore }})</span>
              <p-button
                *ngIf="annullabile(l.ambito) && annullamentoInCorso()?.lotto?.id !== l.id"
                label="Annulla il lotto"
                icon="pi pi-trash"
                severity="danger"
                [outlined]="true"
                (onClick)="apriAnnullamento(l)"
                [attr.data-testid]="'annulla-avvia-' + l.id"
              ></p-button>
              <ng-container
                *ngTemplateOutlet="boxAnnulla; context: { $implicit: l }"
              ></ng-container>
            </li>
          </ul>
        </section>

        <section
          *ngIf="elenco() as righe"
          class="surface-card mt-4"
          data-guida="riconciliazione.rapporti"
          data-testid="riconciliazione-elenco"
        >
          <h2>Rapporti</h2>
          <p *ngIf="righe.length === 0">Nessun rapporto per questa azienda.</p>
          <ul class="list-none p-0">
            <li *ngFor="let r of righe" class="flex align-items-center gap-3 py-2">
              <span>
                <strong>{{ r.archivio }}</strong> — versione {{ r.versione }} — {{ r.stato }} —
                {{ r.differenzeAperte }} differenze aperte, {{ r.campioniSenzaEsito }} campioni
                senza esito, {{ r.verbali }} verbali
              </span>
              <p-button
                label="Apri"
                icon="pi pi-folder-open"
                [text]="true"
                (onClick)="apri(r)"
                [attr.data-testid]="'riconciliazione-apri-' + r.radiceId"
              ></p-button>
            </li>
          </ul>
        </section>

        <ng-container *ngIf="rapporto() as r">
          <section class="surface-card mt-4" data-testid="riconciliazione-rapporto">
            <h2>Rapporto {{ r.esiti.archivioSorgente }} — versione {{ r.versione }}</h2>
            <p>
              Stato: <strong data-testid="riconciliazione-stato">{{ r.stato }}</strong> — impronta
              <code>{{ r.hashRapporto }}</code>
            </p>
          </section>

          <section
            *ngFor="let c of r.esiti.confronti"
            class="surface-card mt-4"
            [attr.data-testid]="'riconciliazione-confronto-' + c.numero"
          >
            <h3>
              Confronto {{ c.numero }}: {{ c.titolo }} —
              <span [attr.data-testid]="'riconciliazione-esito-' + c.numero">{{
                etichettaConfronto(c.esito)
              }}</span>
            </h3>
            <p *ngIf="c.nota" class="text-secondary">{{ c.nota }}</p>
            <table *ngIf="c.voci.length > 0" class="w-full">
              <thead>
                <tr>
                  <th>Voce</th>
                  <th>gestionale precedente</th>
                  <th>WasteFlow</th>
                  <th>Esito</th>
                </tr>
              </thead>
              <tbody>
                <tr *ngFor="let v of c.voci">
                  <td>{{ v.descrizione }}</td>
                  <td>{{ v.sorgente ?? '-' }}</td>
                  <td>{{ v.destinazione ?? '-' }}</td>
                  <td>
                    <ng-container *ngIf="v.esito === 'OK'">Coincide</ng-container>
                    <ng-container *ngIf="v.esito === 'DIFFERENZA'">
                      <ng-container *ngIf="accettazione(c, v) as a; else daAccettare">
                        Accettata: {{ a.motivo }}
                      </ng-container>
                      <ng-template #daAccettare>
                        <input
                          type="text"
                          class="p-inputtext"
                          placeholder="Motivo (almeno 5 caratteri)"
                          [ngModel]="motivo(c, v)"
                          (ngModelChange)="impostaMotivo(c, v, $event)"
                          [attr.data-testid]="'riconciliazione-motivo-' + c.numero + '-' + v.chiave"
                          [disabled]="r.stato === 'CHIUSO'"
                        />
                        <p-button
                          label="Accetta"
                          [text]="true"
                          [disabled]="r.stato === 'CHIUSO' || !motivoValido(c, v)"
                          (onClick)="accetta(c, v)"
                          [attr.data-testid]="
                            'riconciliazione-accetta-' + c.numero + '-' + v.chiave
                          "
                        ></p-button>
                      </ng-template>
                    </ng-container>
                  </td>
                </tr>
              </tbody>
            </table>
          </section>

          <section class="surface-card mt-4" data-testid="riconciliazione-campione">
            <h3>Confronto 6: campione a mano</h3>
            <p class="text-secondary">
              Seme <code>{{ r.esiti.campione.seme }}</code
              >: la scelta si puo rifare. Confronta le righe stampate dai due lati e dai l'esito.
            </p>
            <p *ngIf="r.campioni.length === 0">Nessuna riga nel campione.</p>
            <ul class="list-none p-0">
              <li *ngFor="let k of r.campioni" class="flex align-items-center gap-2 py-1">
                <span
                  >{{ k.tipo === 'MOVIMENTO' ? 'Movimento' : 'FIR' }}
                  <code>{{ k.legacyKey ?? k.riferimentoId }}</code> —
                  {{ k.esito ?? 'senza esito' }}</span
                >
                <p-button
                  label="Corrisponde"
                  [text]="true"
                  [disabled]="r.stato === 'CHIUSO'"
                  (onClick)="esito(k, 'CORRISPONDE')"
                  [attr.data-testid]="'riconciliazione-corrisponde-' + k.id"
                ></p-button>
                <p-button
                  label="Non corrisponde"
                  severity="danger"
                  [text]="true"
                  [disabled]="r.stato === 'CHIUSO'"
                  (onClick)="esito(k, 'NON_CORRISPONDE')"
                  [attr.data-testid]="'riconciliazione-non-corrisponde-' + k.id"
                ></p-button>
              </li>
            </ul>
          </section>

          <section class="surface-card mt-4" data-testid="riconciliazione-verbale">
            <h3>Verbale firmato</h3>
            <ul class="list-none p-0">
              <li *ngFor="let v of r.verbali">
                {{ v.nomeFile }} — {{ v.dimensione }} byte — versione {{ v.versioneRapporto }} —
                <code>{{ v.sha256 }}</code>
              </li>
            </ul>
            <p *ngIf="r.verbali.length === 0">Nessun verbale caricato.</p>
            <input
              *ngIf="r.stato === 'APERTO'"
              type="file"
              accept="application/pdf"
              (change)="caricaVerbale($event)"
              data-testid="riconciliazione-verbale-file"
            />
          </section>

          <section class="surface-card mt-4" data-testid="riconciliazione-chiusura">
            <h3>Chiusura</h3>
            <p *ngIf="motivoBlocco() as m" data-testid="riconciliazione-motivo-blocco">{{ m }}</p>
            <div class="flex align-items-center gap-2">
              <p-button
                *ngIf="!confermaChiusura()"
                label="Chiudi rapporto"
                icon="pi pi-lock"
                [disabled]="!!motivoBlocco()"
                (onClick)="confermaChiusura.set(true)"
                data-testid="riconciliazione-chiudi"
              ></p-button>
              <ng-container *ngIf="confermaChiusura()">
                <span>Il rapporto alla versione {{ r.versione }} non si potra piu modificare.</span>
                <p-button
                  label="Conferma chiusura"
                  icon="pi pi-check"
                  severity="danger"
                  (onClick)="chiudi()"
                  data-testid="riconciliazione-conferma-chiusura"
                ></p-button>
                <p-button
                  label="Annulla"
                  [text]="true"
                  (onClick)="confermaChiusura.set(false)"
                ></p-button>
              </ng-container>
            </div>
          </section>

          <section
            *ngIf="r.stato === 'CHIUSO'"
            class="surface-card mt-4"
            data-testid="sblocco-sezione"
          >
            <h3>Sblocco dell'invio a RENTRI</h3>
            <p class="text-secondary">
              Lo sblocco decide cosa fare di ogni riga importata: gia presente su RENTRI (non parte
              mai), in coda se la data e dall'inizio dell'obbligo dell'azienda, oppure fuori
              obbligo. Non invia nulla: le righe in coda nascono ferme, il giro periodico non le
              prende, e partono solo quando le scegli con «Trasmetti ora» nel registro (una per una,
              oppure tutte con «Trasmetti gli importati fermi») e con l'interruttore degli invii
              acceso. Finché restano ferme contano nel termine di trasmissione e il registro non si
              chiude.
            </p>
            <div class="flex align-items-center gap-2 flex-wrap" data-testid="sblocco-obbligo">
              <label for="obbligo-dal"><strong>Obbligo RENTRI dal</strong></label>
              <input
                id="obbligo-dal"
                type="date"
                class="p-inputtext"
                [ngModel]="obbligoDaImpostare() ?? r.obbligoRegistroRentriDal ?? ''"
                (ngModelChange)="obbligoDaImpostare.set($event || null)"
                data-testid="sblocco-obbligo-data"
              />
              <select
                class="p-inputtext"
                (change)="scegliScaglione($any($event.target).value)"
                data-testid="sblocco-obbligo-scaglione"
              >
                <option value="">Scaglione suggerito...</option>
                <option *ngFor="let sc of scaglioni" [value]="sc.data">{{ sc.etichetta }}</option>
              </select>
              <p-button
                label="Salva data"
                [text]="true"
                [disabled]="!obbligoDaImpostare()"
                (onClick)="salvaObbligo()"
                data-testid="sblocco-obbligo-salva"
              ></p-button>
            </div>
            <p *ngIf="motivoBloccoSblocco(r) as m" data-testid="sblocco-motivo-blocco">{{ m }}</p>
            <p *ngIf="lottiSbloccabili(r).length === 0">
              Nessun lotto di registro o FIR in questo rapporto.
            </p>
            <ul class="list-none p-0">
              <li *ngFor="let l of lottiSbloccabili(r)" class="py-2">
                <span
                  >Lotto {{ l.ambito === 'FIR' ? 'FIR' : 'registro' }} {{ l.archivio }} —
                  {{ l.stato }}</span
                >
                <p *ngIf="l.sblocco as s" class="mt-1" [attr.data-testid]="'sblocco-fatto-' + l.id">
                  Invio sbloccato il {{ s.sbloccatoIl | date: 'dd/MM/yyyy HH:mm' }}
                  <ng-container *ngIf="s.sbloccatoDaNome">da {{ s.sbloccatoDaNome }}</ng-container
                  >: {{ s.giaSuRentri }} gia su RENTRI, {{ s.daTrasmettere }} in coda,
                  {{ s.nonTrasmissibili }} fuori obbligo, {{ s.firSbloccati }} FIR sbloccati.
                </p>
                <ng-container *ngIf="!l.sblocco">
                  <p-button
                    *ngIf="sbloccoInCorso()?.lotto?.id !== l.id"
                    label="Sblocca l'invio"
                    icon="pi pi-lock-open"
                    [disabled]="!!motivoBloccoSblocco(r) || l.stato !== 'COMPLETATO'"
                    (onClick)="avviaSblocco(l)"
                    [attr.data-testid]="'sblocco-avvia-' + l.id"
                  ></p-button>
                  <div
                    *ngIf="sbloccoInCorso() as c"
                    [hidden]="c.lotto.id !== l.id"
                    data-testid="sblocco-conferma-box"
                  >
                    <p>
                      Lo sblocco di questo lotto non si annulla. Obbligo RENTRI dal
                      {{ c.anteprima.obbligoDal }} (impostazione dell'azienda):
                      {{ c.anteprima.giaSuRentri }} righe gia su RENTRI (restano bloccate e non
                      partono mai), <strong>{{ c.anteprima.daTrasmettere }}</strong> in coda ma
                      ferme finche non le scegli con «Trasmetti ora» nel registro,
                      {{ c.anteprima.nonTrasmissibili }} fuori obbligo (data precedente),
                      {{ c.anteprima.firSbloccati }} FIR sbloccati. Nessun invio parte ora.
                    </p>
                    <div class="flex align-items-center gap-2">
                      <p-button
                        label="Conferma lo sblocco"
                        icon="pi pi-check"
                        severity="danger"
                        [disabled]="sbloccoInviato()"
                        (onClick)="confermaSblocco()"
                        data-testid="sblocco-conferma"
                      ></p-button>
                      <p-button
                        label="Annulla"
                        [text]="true"
                        (onClick)="annullaSblocco()"
                        data-testid="sblocco-annulla"
                      ></p-button>
                    </div>
                  </div>
                </ng-container>
              </li>
            </ul>
          </section>

          <section
            *ngIf="r.lotti.length > 0"
            class="surface-card mt-4"
            data-testid="annulla-sezione"
          >
            <h3>Annullamento di un lotto</h3>
            <p *ngIf="haLottoAnnullato(r)" role="alert" data-testid="lotto-annullato-avviso">
              Lotto annullato: genera un nuovo rapporto sul lotto ricaricato. Questo rapporto non si
              puo piu ricalcolare.
            </p>
            <p class="text-secondary">
              Se un lotto e sbagliato si puo annullare prima dello sblocco dell'invio: le righe
              importate si cancellano e il lotto resta «Annullato». Si annulla solo se nulla dipende
              dal lotto (correzioni, legami, abbinamenti, ricopie, FIR usati altrove). Poi si
              ricarica il pacchetto: nasce un lotto nuovo con le stesse chiavi.
            </p>
            <ul class="list-none p-0">
              <li
                *ngFor="let l of r.lotti"
                class="py-2"
                [attr.data-testid]="'annulla-riga-' + l.id"
              >
                <span>Lotto {{ etichettaAmbito(l.ambito) }} {{ l.archivio }} — {{ l.stato }}</span>
                <p *ngIf="l.stato === 'ANNULLATO'" class="mt-1">
                  Annullato: le righe importate sono state cancellate.
                </p>
                <p *ngIf="l.sblocco" class="mt-1">Invio sbloccato: il lotto non si annulla.</p>
                <ng-container *ngIf="l.stato === 'COMPLETATO' && !l.sblocco">
                  <p-button
                    *ngIf="annullabile(l.ambito) && annullamentoInCorso()?.lotto?.id !== l.id"
                    label="Annulla il lotto"
                    icon="pi pi-trash"
                    severity="danger"
                    [outlined]="true"
                    (onClick)="apriAnnullamento(l)"
                    [attr.data-testid]="'annulla-avvia-' + l.id"
                  ></p-button>
                  <ng-container
                    *ngTemplateOutlet="boxAnnulla; context: { $implicit: l }"
                  ></ng-container>
                </ng-container>
              </li>
            </ul>
          </section>
        </ng-container>
      </ng-container>
    </div>
  `,
})
export class RiconciliazioneImportComponent {
  private readonly servizio = inject(RiconciliazioneImportService)
  private readonly auth = inject(AuthService)
  private readonly toast = inject(ToastService)

  readonly tenantId = signal('')
  readonly elenco = signal<RiepilogoRapporto[] | null>(null)
  readonly rapporto = signal<RapportoRiconciliazione | null>(null)
  readonly errore = signal<string | null>(null)
  /** Lotti FALLITO dell'azienda (I10): fuori dai rapporti, si annullano da una sezione propria. */
  readonly falliti = signal<LottoFallito[] | null>(null)
  readonly confermaChiusura = signal(false)
  /** Secondo passaggio dello sblocco: il lotto e l'anteprima che l'operatore sta guardando. */
  /** Doppio clic: dopo il primo POST di sblocco il pulsante resta disabilitato fino alla risposta. */
  readonly sbloccoInviato = signal(false)
  /** Data d'inizio dell'obbligo digitata e non ancora salvata. */
  readonly obbligoDaImpostare = signal<string | null>(null)
  readonly scaglioni = SCAGLIONI_OBBLIGO
  readonly sbloccoInCorso = signal<{ lotto: LottoDelRapporto; anteprima: AnteprimaSblocco } | null>(
    null
  )
  readonly motivoAnnullamentoMinimo = MOTIVO_ANNULLAMENTO_MINIMO
  readonly motivoAnnullamentoMassimo = MOTIVO_ANNULLAMENTO_MASSIMO
  /** Doppio clic: dopo il primo POST di annullamento il pulsante resta disabilitato fino alla risposta. */
  readonly annullamentoInviato = signal(false)
  /**
   * Annullamento di un lotto in corso: il lotto, il motivo digitato, e dopo il controllo o l'anteprima
   * (righe che cancellerebbe) o le dipendenze che lo impediscono. Se il motivo cambia dopo l'anteprima,
   * l'anteprima decade: si ricontrolla prima di confermare.
   */
  readonly annullamentoInCorso = signal<{
    lotto: LottoDelRapporto | LottoFallito
    motivo: string
    anteprima: AnteprimaAnnullamento | null
    dipendenze: Record<string, number> | null
  } | null>(null)
  private readonly motivi = signal<Record<string, string>>({})

  readonly autorizzato = computed(() => {
    const ruolo = this.auth.currentUser()?.role
    return !!ruolo && RUOLI_AMMESSI.includes(ruolo)
  })
  readonly tenantValido = computed(() => UUID.test(this.tenantId()))

  /** Perche' la chiusura e' disabilitata, o `null` se si puo' chiudere. */
  readonly motivoBlocco = computed<string | null>(() => {
    const r = this.rapporto()
    if (!r) return null
    if (r.stato === 'CHIUSO') return 'Il rapporto e gia chiuso.'
    const v = r.valutazione
    const ragioni: string[] = []
    if (v.differenzeAperte.length > 0)
      ragioni.push(`${v.differenzeAperte.length} differenze da accettare con un motivo`)
    if (v.campioniSenzaEsito > 0) ragioni.push(`${v.campioniSenzaEsito} campioni senza esito`)
    if (v.campioniNonCorrispondono > 0)
      ragioni.push(`${v.campioniNonCorrispondono} campioni non corrispondenti (da correggere)`)
    return ragioni.length > 0 ? `Non si puo chiudere: ${ragioni.join(', ')}.` : null
  })

  /** I lotti del rapporto che portano movimenti o FIR (gli altri non hanno un invio da sbloccare). */
  lottiSbloccabili(r: RapportoRiconciliazione): LottoDelRapporto[] {
    return r.lotti.filter(l => AMBITI_SBLOCCABILI.includes(l.ambito))
  }

  /** Perche' lo sblocco e' disabilitato, o `null` se si puo' sbloccare (rapporto chiuso e verbale della versione). */
  motivoBloccoSblocco(r: RapportoRiconciliazione): string | null {
    if (r.stato !== 'CHIUSO') return 'Il rapporto non e chiuso.'
    if (!r.verbali.some(v => v.versioneRapporto === r.versione))
      return 'Manca il verbale firmato dal cliente: caricalo sul rapporto prima di sbloccare.'
    if (this.haLottoAnnullato(r)) return 'Verbale decaduto: genera un nuovo rapporto.'
    if (!r.obbligoRegistroRentriDal)
      return "Manca la data d'inizio dell'obbligo RENTRI dell'azienda: impostala qui sopra prima di sbloccare."
    return null
  }

  etichettaAmbito(a: LottoDelRapporto['ambito']): string {
    switch (a) {
      case 'FIR':
        return 'FIR'
      case 'REGISTRO':
        return 'registro'
      case 'GIACENZE':
        return 'giacenze'
      case 'ADDEBITI':
        return 'addebiti'
      case 'CONTRATTI':
        return 'contratti'
      case 'ARCHIVIO':
        return 'archivio'
      default:
        return 'anagrafiche'
    }
  }

  /** Almeno un lotto del rapporto e stato annullato: il rapporto non si ricalcola, ne serve uno nuovo. */
  haLottoAnnullato(r: RapportoRiconciliazione): boolean {
    return r.lotti.some(l => l.stato === 'ANNULLATO')
  }

  /**
   * Un rapporto CHIUSO con verbale firmato che contiene il lotto: annullarlo e ammesso, ma il verbale
   * decade (D7) e serve un nuovo rapporto. Per i lotti FALLITO (fuori da ogni rapporto) non vale.
   */
  verbaleDecade(lotto: { id: string }): boolean {
    const r = this.rapporto()
    return (
      !!r && r.stato === 'CHIUSO' && r.verbali.length > 0 && r.lotti.some(l => l.id === lotto.id)
    )
  }

  /** I lotti ADDEBITI, CONTRATTI e ARCHIVIO non hanno ancora un annullamento: la funzione del database li rifiuta. */
  annullabile(a: LottoDelRapporto['ambito']): boolean {
    return a !== 'ADDEBITI' && a !== 'CONTRATTI' && a !== 'ARCHIVIO'
  }

  /** Categoria -> conteggio, in ordine alfabetico, solo i conteggi positivi. */
  dipendenzeElenco(m: Record<string, number>): Array<{ categoria: string; n: number }> {
    return Object.entries(m)
      .filter(([, n]) => n > 0)
      .map(([categoria, n]) => ({ categoria, n }))
      .sort((a, b) => a.categoria.localeCompare(b.categoria))
  }

  /** Categorie delle dipendenze in italiano; una categoria sconosciuta si mostra com'e'. */
  etichettaCategoria(chiave: string): string {
    const fisse: Record<string, string> = {
      correzioni: 'correzioni (rettifiche e annullamenti dei movimenti)',
      legami: 'legami commerciali',
      abbinamenti: 'abbinamenti carico-scarico',
      ricopie: 'ricopie di FIR nel registro',
      fir_collegati: 'movimenti di altri lotti collegati a FIR del lotto',
      altri_lotti: 'righe di altri lotti che puntano a questo lotto',
      giacenze_usate: 'giacenze iniziali gia consumate da scarichi',
      waste_movements: 'movimenti',
      firs: 'FIR',
      ditte: 'ditte',
      sedi_ditte: 'sedi',
      produttori: 'produttori',
      trasportatori: 'trasportatori',
      destinatari: 'destinatari',
      automezzi: 'automezzi',
      giacenze_iniziali: 'giacenze iniziali',
      movimenti_trasmissione_rentri: 'righe di trasmissione RENTRI',
      righe_documento_fattura: 'righe di fattura',
      activity_logs: 'registro delle attivita (audit)',
      fir_transporters: 'tratte dei FIR',
      rentri_numeri_vidimati: 'numeri FIR vidimati',
      clienti: 'clienti',
      zone_giro_automezzi: 'mezzi assegnati a una zona di raccolta (toglierli dalla zona)',
    }
    const [base, tabella] = chiave.split(':')
    if (base === 'non_importati' && tabella)
      return `record non importati: ${fisse[tabella] ?? tabella}`
    return fisse[chiave] ?? chiave
  }

  motivoAnnullamentoValido(): boolean {
    const m = (this.annullamentoInCorso()?.motivo ?? '').trim()
    return m.length >= MOTIVO_ANNULLAMENTO_MINIMO && m.length <= MOTIVO_ANNULLAMENTO_MASSIMO
  }

  etichettaConfronto(e: ConfrontoRiconciliazione['esito']): string {
    return ETICHETTA_CONFRONTO[e]
  }

  private chiave(c: ConfrontoRiconciliazione, v: VoceConfronto): string {
    return `${c.numero}:${v.chiave}`
  }

  accettazione(c: ConfrontoRiconciliazione, v: VoceConfronto) {
    return this.rapporto()?.esiti.accettazioni[this.chiave(c, v)] ?? null
  }

  motivo(c: ConfrontoRiconciliazione, v: VoceConfronto): string {
    return this.motivi()[this.chiave(c, v)] ?? ''
  }

  impostaMotivo(c: ConfrontoRiconciliazione, v: VoceConfronto, testo: string): void {
    this.motivi.update(m => ({ ...m, [this.chiave(c, v)]: testo }))
  }

  motivoValido(c: ConfrontoRiconciliazione, v: VoceConfronto): boolean {
    return this.motivo(c, v).trim().length >= MOTIVO_MINIMO
  }

  caricaElenco(): void {
    this.errore.set(null)
    this.rapporto.set(null)
    this.caricaFalliti()
    this.servizio.elenca(this.tenantId()).subscribe({
      next: righe => this.elenco.set(righe),
      error: e => this.errore.set(this.messaggio(e)),
    })
  }

  private caricaFalliti(): void {
    this.servizio.lottiFalliti(this.tenantId()).subscribe({
      next: lotti => this.falliti.set(lotti),
      error: () => this.falliti.set(null),
    })
  }

  apri(r: RiepilogoRapporto): void {
    this.rileggi(r.radiceId)
  }

  private rileggi(radiceId: string): void {
    this.errore.set(null)
    this.confermaChiusura.set(false)
    this.sbloccoInCorso.set(null)
    this.annullamentoInCorso.set(null)
    this.servizio.leggi(this.tenantId(), radiceId).subscribe({
      next: r => {
        this.rapporto.set(r)
        this.motivi.set({})
      },
      error: e => this.errore.set(this.messaggio(e)),
    })
  }

  accetta(c: ConfrontoRiconciliazione, v: VoceConfronto): void {
    const r = this.rapporto()
    if (!r || !this.motivoValido(c, v)) return
    this.servizio
      .accetta(this.tenantId(), r.radiceId, r.versione, this.chiave(c, v), this.motivo(c, v).trim())
      .subscribe({
        next: nuovo =>
          this.dopoModifica(nuovo, 'Differenza accettata: nuova versione del rapporto'),
        error: e => this.gestisciErrore(e, r.radiceId),
      })
  }

  esito(k: CampioneRiga, esito: EsitoCampione): void {
    const r = this.rapporto()
    if (!r) return
    this.servizio.esitoCampione(this.tenantId(), r.radiceId, k.id, esito).subscribe({
      next: () => this.rileggi(r.radiceId),
      error: e => this.gestisciErrore(e, r.radiceId),
    })
  }

  caricaVerbale(evento: Event): void {
    const r = this.rapporto()
    const file = (evento.target as HTMLInputElement).files?.[0]
    if (!r || !file) return
    this.servizio.caricaVerbale(this.tenantId(), r.radiceId, r.versione, file).subscribe({
      next: nuovo => this.dopoModifica(nuovo, 'Verbale caricato'),
      error: e => this.gestisciErrore(e, r.radiceId),
    })
  }

  chiudi(): void {
    const r = this.rapporto()
    if (!r || this.motivoBlocco()) return
    this.servizio.chiudi(this.tenantId(), r.radiceId, r.versione).subscribe({
      next: nuovo => this.dopoModifica(nuovo, 'Rapporto chiuso'),
      error: e => this.gestisciErrore(e, r.radiceId),
    })
  }

  /** Primo passaggio: i conteggi che lo sblocco produrrebbe. Non cambia nulla. */
  avviaSblocco(lotto: LottoDelRapporto): void {
    const r = this.rapporto()
    if (!r || this.motivoBloccoSblocco(r)) return
    this.errore.set(null)
    this.servizio.anteprimaSblocco(this.tenantId(), lotto.id, r.radiceId, r.versione).subscribe({
      next: anteprima => this.sbloccoInCorso.set({ lotto, anteprima }),
      error: e => this.gestisciErrore(e, r.radiceId),
    })
  }

  scegliScaglione(data: string): void {
    if (data) this.obbligoDaImpostare.set(data)
  }

  salvaObbligo(): void {
    const r = this.rapporto()
    const data = this.obbligoDaImpostare()
    if (!r || !data) return
    this.servizio.impostaObbligo(this.tenantId(), data).subscribe({
      next: () => {
        this.obbligoDaImpostare.set(null)
        this.toast.success("Data d'inizio dell'obbligo salvata")
        this.rileggi(r.radiceId)
      },
      error: e => this.errore.set(this.messaggio(e)),
    })
  }

  apriAnnullamento(lotto: LottoDelRapporto | LottoFallito): void {
    this.errore.set(null)
    this.annullamentoInCorso.set({ lotto, motivo: '', anteprima: null, dipendenze: null })
  }

  impostaMotivoAnnullamento(testo: string): void {
    this.annullamentoInCorso.update(c =>
      c ? { ...c, motivo: testo, anteprima: null, dipendenze: null } : c
    )
  }

  chiudiAnnullamento(): void {
    this.annullamentoInCorso.set(null)
  }

  /** Primo passaggio: le righe che l'annullamento cancellerebbe, o le dipendenze. Non cambia nulla. */
  controllaAnnullamento(): void {
    const c = this.annullamentoInCorso()
    if (!c || !this.motivoAnnullamentoValido()) return
    this.errore.set(null)
    const motivo = c.motivo.trim()
    this.servizio.anteprimaAnnullamento(this.tenantId(), c.lotto.id, motivo).subscribe({
      next: anteprima =>
        this.annullamentoInCorso.update(x =>
          x && x.lotto.id === c.lotto.id ? { ...x, anteprima, dipendenze: null } : x
        ),
      error: e => this.gestisciErroreAnnullamento(e, c.lotto),
    })
  }

  /** Secondo passaggio: la conferma esplicita parte solo da qui, e solo dopo un'anteprima per QUEL motivo. */
  confermaAnnullamento(): void {
    const c = this.annullamentoInCorso()
    const r = this.rapporto()
    if (!c || !c.anteprima || !this.motivoAnnullamentoValido() || this.annullamentoInviato()) return
    this.annullamentoInviato.set(true)
    this.servizio.annullaLotto(this.tenantId(), c.lotto.id, c.motivo.trim(), true).subscribe({
      next: () => {
        this.annullamentoInviato.set(false)
        this.annullamentoInCorso.set(null)
        this.toast.success(
          'Lotto annullato: le righe importate sono state cancellate. Puoi ricaricare il pacchetto'
        )
        this.caricaFalliti()
        if (r) this.rileggi(r.radiceId)
      },
      error: e => {
        this.annullamentoInviato.set(false)
        this.gestisciErroreAnnullamento(e, c.lotto)
      },
    })
  }

  /** 409 con dipendenze: si elencano. 409 di lotto sbloccato o gia annullato: si rilegge. Il resto: il messaggio. */
  private gestisciErroreAnnullamento(e: unknown, lotto: LottoDelRapporto | LottoFallito): void {
    const r = this.rapporto()
    if (e instanceof HttpErrorResponse && e.status === 409) {
      const corpo = (e.error ?? {}) as {
        error?: string
        message?: string
        details?: { dipendenze?: Record<string, number> }
      }
      if (corpo.error === 'LOTTO_CON_DIPENDENZE') {
        this.annullamentoInCorso.update(x =>
          x && x.lotto.id === lotto.id
            ? { ...x, anteprima: null, dipendenze: corpo.details?.dipendenze ?? {} }
            : x
        )
        return
      }
      this.caricaFalliti()
      if (r) this.rileggi(r.radiceId)
      this.errore.set(corpo.message ?? 'Il lotto e cambiato: ricaricato, ricontrolla.')
      return
    }
    this.errore.set(this.messaggio(e))
  }

  annullaSblocco(): void {
    this.sbloccoInCorso.set(null)
  }

  /** Secondo passaggio: la conferma esplicita parte solo da qui, mai dal primo clic. */
  confermaSblocco(): void {
    const r = this.rapporto()
    const corso = this.sbloccoInCorso()
    if (!r || !corso || this.motivoBloccoSblocco(r) || this.sbloccoInviato()) return
    this.sbloccoInviato.set(true)
    this.servizio.sblocca(this.tenantId(), corso.lotto.id, r.radiceId, r.versione, true).subscribe({
      next: () => {
        this.sbloccoInviato.set(false)
        this.sbloccoInCorso.set(null)
        this.toast.success(
          "Invio sbloccato: le righe in coda restano ferme finche' non le scegli con «Trasmetti ora» nel registro"
        )
        this.rileggi(r.radiceId)
      },
      error: e => {
        this.sbloccoInviato.set(false)
        this.gestisciErrore(e, r.radiceId)
      },
    })
  }

  private dopoModifica(nuovo: RapportoRiconciliazione, messaggio: string): void {
    this.rapporto.set(nuovo)
    this.motivi.set({})
    this.confermaChiusura.set(false)
    this.sbloccoInCorso.set(null)
    this.toast.success(messaggio)
  }

  /** 409: il rapporto e' cambiato mentre lo guardavi, si rilegge invece di sovrascrivere. */
  private gestisciErrore(e: unknown, radiceId: string): void {
    if (e instanceof HttpErrorResponse && e.status === 409) {
      // `rileggi` azzera l'errore all'avvio (in modo sincrono): il messaggio va impostato dopo.
      this.rileggi(radiceId)
      this.errore.set('Il rapporto e cambiato: ricaricato, ricontrolla prima di procedere.')
      return
    }
    this.errore.set(this.messaggio(e))
  }

  private messaggio(e: unknown): string {
    if (e instanceof HttpErrorResponse) {
      const m = (e.error as { message?: unknown } | null)?.message
      if (typeof m === 'string') return m
      if (e.status === 403) return 'Accesso negato.'
    }
    return 'Operazione non riuscita.'
  }
}
