import { type Page, type Locator, expect } from '@playwright/test'

/**
 * Page Object per /fir/:id (FirDetailComponent — R1 Task 4/6,
 * features/fir/fir-detail.component.ts). Tutti i selettori sono
 * `data-testid` — la pagina è nata già con testabilità come requisito, a
 * differenza di FirListPage (v. e2e/SELECTORS-DEBT.md).
 *
 * NOTA: `fir-list.component.ts` non ha (ancora) un link/routerLink verso
 * questa pagina — non è raggiungibile cliccando una riga della lista. La
 * navigazione qui avviene per URL diretto (`goto(id)`), con l'id ottenuto
 * fuori banda (tipicamente da una chiamata API nel test). Segnalato anche
 * in e2e/SELECTORS-DEBT.md come gap di UX/testabilità non coperto da R1.
 */
export class FirDetailPage {
  readonly page: Page

  readonly root: Locator
  readonly back: Locator
  readonly loading: Locator
  readonly error: Locator

  readonly numero: Locator
  readonly stato: Locator
  readonly produttore: Locator
  readonly trasportatore: Locator
  readonly destinatario: Locator

  readonly rentriStatus: Locator
  readonly rentriMessaggioErrore: Locator
  readonly rentriNumeroUfficiale: Locator
  readonly rentriNumeroProposto: Locator
  readonly rentriOrigine: Locator

  readonly actions: Locator
  readonly emetti: Locator
  readonly presaInCarico: Locator
  readonly rentriTrasmetti: Locator
  readonly rentriRiprova: Locator
  readonly rentriVediCertificato: Locator
  readonly rentriConfermaLegame: Locator
  /** R2 Task 8 — rilascio del legame con un formulario agganciato (aggancio manuale/da terzi). */
  readonly rentriRilasciaLegame: Locator
  readonly rentriRilasciaLegameConfirmDialog: Locator

  readonly syncLogs: Locator
  readonly syncLogsTable: Locator
  readonly syncLogsRefresh: Locator
  readonly syncLogsEmpty: Locator

  /** R3 Task 4 — accettazione/respingimento (anche parziale) del carico. */
  readonly rentriAccettaCarico: Locator
  readonly rentriAccettazioneDialog: Locator
  readonly rentriAccettazioneCompleta: Locator
  readonly rentriAccettazioneParziale: Locator
  readonly rentriAccettazioneRespingi: Locator
  readonly rentriAccettazioneQuantitaInput: Locator
  readonly rentriAccettazioneCausaleSelect: Locator
  readonly rentriAccettazioneMotivoInput: Locator
  readonly rentriAccettazioneCancelButton: Locator
  readonly rentriAccettazioneConfirmButton: Locator

  /** R3 Task 5 — annullamento del formulario, con nota. */
  readonly rentriAnnullaFormulario: Locator
  readonly firmaInAttesa: Locator
  readonly firmaScaduta: Locator
  readonly firmaRiprendi: Locator
  readonly firmaRichiediDiNuovo: Locator
  readonly firmaAnnullaRichiesta: Locator
  readonly firmaPartenzaBanner: Locator
  readonly firmaPartenza: Locator
  readonly aggiungiAnnotazione: Locator
  readonly annotazioneDialog: Locator
  readonly annotazioneTesto: Locator
  readonly annotazioneContatore: Locator
  readonly annotazioneConferma: Locator
  readonly annotazioneErrore: Locator
  readonly firmaAnnotazioneBanner: Locator
  readonly dichiaraSostaTecnica: Locator
  readonly sostaDialog: Locator
  readonly sostaLuogo: Locator
  readonly sostaContatore: Locator
  readonly sostaSospensione: Locator
  readonly sostaRipresa: Locator
  readonly sostaConferma: Locator
  readonly sostaErrore: Locator
  readonly sostaDateErrore: Locator
  readonly firmaSostaTecnicaBanner: Locator
  readonly dichiaraTrasbordoTotale: Locator
  readonly trasbordoDialog: Locator
  readonly trasbordoTrasportatore: Locator
  readonly trasbordoNome: Locator
  readonly trasbordoCognome: Locator
  readonly trasbordoTarga: Locator
  readonly trasbordoInizio: Locator
  readonly trasbordoConferma: Locator
  readonly trasbordoErrore: Locator
  readonly trasbordoInAttesa: Locator
  readonly firmaTrasbordoTotaleBanner: Locator
  readonly indicaNuovoDestinatario: Locator
  readonly destinatarioDialog: Locator
  readonly destinatarioScelta: Locator
  readonly destinatarioConferma: Locator
  readonly destinatarioErrore: Locator
  readonly firmaDestinatarioSuccessivoBanner: Locator
  readonly destinatariSuccessivi: Locator
  /** Quarta copia digitale (FIR in viaggio, P10). */
  readonly restituisciCopia: Locator
  readonly confermaCopiaProduttore: Locator
  readonly confermaCopiaTrasportatore: Locator
  readonly controllaCopie: Locator
  readonly copieDigitali: Locator
  readonly scaricaXfir: Locator
  readonly validaXfir: Locator
  readonly xfirArchiviato: Locator
  readonly dichiaraTrasbordoParziale: Locator
  readonly parzialeDialog: Locator
  readonly parzialeTrasportatore: Locator
  readonly parzialeQuantita: Locator
  readonly parzialeCausale: Locator
  readonly parzialeRinfusa: Locator
  readonly parzialeConferma: Locator
  readonly parzialeErrore: Locator
  readonly parzialeLegami: Locator
  readonly parzialeNonDichiarato: Locator
  readonly parzialeRiprova: Locator
  readonly firmaTrasbordoParzialeBanner: Locator
  readonly indicaQuantita: Locator
  readonly indicaTrasporto: Locator
  readonly quantitaDialog: Locator
  readonly quantitaValore: Locator
  readonly quantitaColli: Locator
  readonly quantitaRinfusa: Locator
  readonly quantitaConferma: Locator
  readonly trasportoDialog: Locator
  readonly trasportoNome: Locator
  readonly trasportoCognome: Locator
  readonly trasportoTarga: Locator
  readonly trasportoConferma: Locator
  readonly storicoViaggio: Locator
  readonly rentriAnnullaDialog: Locator
  readonly rentriAnnullaMotivoInput: Locator
  readonly rentriAnnullaCancelButton: Locator
  readonly rentriAnnullaConfirmButton: Locator

  /** R3 Task 6 — allegati del formulario. */
  readonly allegatiUploadInput: Locator
  readonly allegatiList: Locator

  /** R3 Task 7 — stampa PDF e aggiornamento esplicito dello stato. */
  readonly rentriScaricaPdf: Locator
  readonly rentriAggiornaStato: Locator

  constructor(page: Page) {
    this.page = page

    this.root = page.getByTestId('fir-detail-page')
    this.back = page.getByTestId('fir-detail-back')
    this.loading = page.getByTestId('fir-detail-loading')
    this.error = page.getByTestId('fir-detail-error')

    this.numero = page.getByTestId('fir-detail-numero')
    this.stato = page.getByTestId('fir-detail-stato')
    this.produttore = page.getByTestId('fir-detail-produttore')
    this.trasportatore = page.getByTestId('fir-detail-trasportatore')
    this.destinatario = page.getByTestId('fir-detail-destinatario')

    this.rentriStatus = page.getByTestId('fir-detail-rentri-status')
    this.rentriMessaggioErrore = page.getByTestId('fir-detail-rentri-messaggio-errore')
    this.rentriNumeroUfficiale = page.getByTestId('fir-detail-rentri-numero-ufficiale')
    this.rentriNumeroProposto = page.getByTestId('fir-detail-rentri-numero-proposto')
    this.rentriOrigine = page.getByTestId('fir-detail-rentri-origine')

    this.actions = page.getByTestId('fir-detail-actions')
    this.emetti = page.getByTestId('fir-detail-emetti')
    this.presaInCarico = page.getByTestId('fir-detail-presa-in-carico')
    this.rentriTrasmetti = page.getByTestId('fir-detail-rentri-trasmetti')
    this.rentriRiprova = page.getByTestId('fir-detail-rentri-riprova')
    this.rentriVediCertificato = page.getByTestId('fir-detail-rentri-vedi-certificato')
    this.rentriConfermaLegame = page.getByTestId('fir-detail-rentri-conferma-legame')
    this.rentriRilasciaLegame = page.getByTestId('fir-detail-rentri-rilascia-legame')
    // Il data-testid sta sull'host `<p-confirmDialog>`/`<p-dialog>`, che non ha una propria
    // scatola (la maschera e' `position: fixed`): per Playwright e' sempre «hidden». Si guarda il
    // dialog vero, che PrimeNG toglie dal DOM alla chiusura (quindi `toBeHidden` resta valido).
    this.rentriRilasciaLegameConfirmDialog = page
      .getByTestId('fir-detail-rentri-rilascia-legame-confirm-dialog')
      .locator('.p-dialog')

    this.syncLogs = page.getByTestId('rentri-sync-logs')
    this.syncLogsTable = page.getByTestId('rentri-sync-logs-table')
    this.syncLogsRefresh = page.getByTestId('rentri-sync-logs-refresh')
    this.syncLogsEmpty = page.getByTestId('rentri-sync-logs-empty')

    this.rentriAccettaCarico = page.getByTestId('fir-detail-rentri-accetta-carico')
    this.rentriAccettazioneDialog = page
      .getByTestId('fir-detail-rentri-accettazione-dialog')
      .locator('.p-dialog')
    this.rentriAccettazioneCompleta = page.getByTestId('fir-detail-rentri-accettazione-completa')
    this.rentriAccettazioneParziale = page.getByTestId('fir-detail-rentri-accettazione-parziale')
    this.rentriAccettazioneRespingi = page.getByTestId('fir-detail-rentri-accettazione-respingi')
    this.rentriAccettazioneQuantitaInput = page.getByTestId(
      'fir-detail-rentri-accettazione-quantita-input'
    )
    this.rentriAccettazioneCausaleSelect = page.getByTestId(
      'fir-detail-rentri-accettazione-causale-select'
    )
    this.rentriAccettazioneMotivoInput = page.getByTestId(
      'fir-detail-rentri-accettazione-motivo-input'
    )
    this.rentriAccettazioneCancelButton = page.getByTestId(
      'fir-detail-rentri-accettazione-cancel-button'
    )
    // `data-testid` sull'host `<p-button>` (v. fir-detail.component.ts:606-612):
    // `rentri-ciclo-formulario.spec.ts` fa `toBeEnabled()` su questo
    // locator per verificare che si sblocchi dopo aver compilato il form —
    // su un host non nativo quell'asserzione è sempre vera, a prescindere
    // dal vero `[disabled]="!accettazioneValida()"` applicato da PrimeNG
    // solo al `<button>` interno (stessa classe di difetto corretta in
    // `rentri-blocchi.page.ts` per `vidimaConferma`). `.locator('button')`
    // scende all'elemento nativo per entrambi i casi d'uso (`.click()`
    // continua a funzionare, `toBeEnabled()`/`toBeDisabled()` diventano
    // affidabili).
    this.rentriAccettazioneConfirmButton = page
      .getByTestId('fir-detail-rentri-accettazione-confirm-button')
      .locator('button')

    this.rentriAnnullaFormulario = page.getByTestId('fir-detail-rentri-annulla-formulario')
    this.firmaInAttesa = page.getByTestId('fir-detail-firma-in-attesa')
    this.firmaScaduta = page.getByTestId('fir-detail-firma-scaduta')
    this.firmaRiprendi = page.getByTestId('fir-detail-firma-riprendi')
    this.firmaRichiediDiNuovo = page.getByTestId('fir-detail-firma-richiedi-di-nuovo')
    this.firmaAnnullaRichiesta = page.getByTestId('fir-detail-firma-annulla-richiesta')
    this.firmaPartenzaBanner = page.getByTestId('fir-detail-firma-partenza-banner')
    this.firmaPartenza = page.getByTestId('fir-detail-firma-partenza')
    this.aggiungiAnnotazione = page.getByTestId('fir-detail-rentri-aggiungi-annotazione')
    this.annotazioneDialog = page
      .getByTestId('fir-detail-rentri-annotazione-dialog')
      .locator('.p-dialog')
    this.annotazioneTesto = page.getByTestId('fir-detail-rentri-annotazione-testo')
    this.annotazioneContatore = page.getByTestId('fir-detail-rentri-annotazione-contatore')
    this.annotazioneConferma = page
      .getByTestId('fir-detail-rentri-annotazione-confirm')
      .locator('button')
    this.annotazioneErrore = page.getByTestId('fir-detail-rentri-annotazione-errore')
    this.firmaAnnotazioneBanner = page.getByTestId('fir-detail-firma-annotazione-banner')
    this.dichiaraSostaTecnica = page.getByTestId('fir-detail-rentri-dichiara-sosta-tecnica')
    this.sostaDialog = page.getByTestId('fir-detail-rentri-sosta-dialog').locator('.p-dialog')
    this.sostaLuogo = page.getByTestId('fir-detail-rentri-sosta-luogo')
    this.sostaContatore = page.getByTestId('fir-detail-rentri-sosta-contatore')
    this.sostaSospensione = page.getByTestId('fir-detail-rentri-sosta-sospensione')
    this.sostaRipresa = page.getByTestId('fir-detail-rentri-sosta-ripresa')
    this.sostaConferma = page.getByTestId('fir-detail-rentri-sosta-confirm').locator('button')
    this.sostaErrore = page.getByTestId('fir-detail-rentri-sosta-errore')
    this.sostaDateErrore = page.getByTestId('fir-detail-rentri-sosta-date-errore')
    this.firmaSostaTecnicaBanner = page.getByTestId('fir-detail-firma-sosta-tecnica-banner')
    this.dichiaraTrasbordoTotale = page.getByTestId('fir-detail-rentri-dichiara-trasbordo-totale')
    this.trasbordoDialog = page
      .getByTestId('fir-detail-rentri-trasbordo-dialog')
      .locator('.p-dialog')
    this.trasbordoTrasportatore = page.getByTestId('fir-detail-rentri-trasbordo-trasportatore')
    this.trasbordoNome = page.getByTestId('fir-detail-rentri-trasbordo-nome')
    this.trasbordoCognome = page.getByTestId('fir-detail-rentri-trasbordo-cognome')
    this.trasbordoTarga = page.getByTestId('fir-detail-rentri-trasbordo-targa')
    this.trasbordoInizio = page.getByTestId('fir-detail-rentri-trasbordo-inizio')
    this.trasbordoConferma = page
      .getByTestId('fir-detail-rentri-trasbordo-confirm')
      .locator('button')
    this.trasbordoErrore = page.getByTestId('fir-detail-rentri-trasbordo-errore')
    this.trasbordoInAttesa = page.getByTestId('fir-detail-trasbordo-totale-in-attesa')
    this.firmaTrasbordoTotaleBanner = page.getByTestId('fir-detail-firma-trasbordo-totale-banner')
    this.indicaNuovoDestinatario = page.getByTestId('fir-detail-rentri-indica-nuovo-destinatario')
    this.destinatarioDialog = page
      .getByTestId('fir-detail-rentri-destinatario-dialog')
      .locator('.p-dialog')
    this.destinatarioScelta = page.getByTestId('fir-detail-rentri-destinatario-scelta')
    this.destinatarioConferma = page
      .getByTestId('fir-detail-rentri-destinatario-confirm')
      .locator('button')
    this.destinatarioErrore = page.getByTestId('fir-detail-rentri-destinatario-errore')
    this.firmaDestinatarioSuccessivoBanner = page.getByTestId(
      'fir-detail-firma-destinatario-successivo-banner'
    )
    this.destinatariSuccessivi = page.getByTestId('fir-detail-destinatari-successivi')
    this.restituisciCopia = page.getByTestId('fir-detail-rentri-restituisci-copia')
    this.confermaCopiaProduttore = page.getByTestId('fir-detail-rentri-conferma-copia-produttore')
    this.confermaCopiaTrasportatore = page.getByTestId(
      'fir-detail-rentri-conferma-copia-trasportatore'
    )
    this.controllaCopie = page.getByTestId('fir-detail-rentri-aggiorna-copie')
    this.copieDigitali = page.getByTestId('fir-detail-copie')
    this.scaricaXfir = page.getByTestId('fir-detail-rentri-scarica-xfir')
    this.validaXfir = page.getByTestId('fir-detail-rentri-valida-xfir')
    this.xfirArchiviato = page.getByTestId('fir-detail-xfir')
    this.dichiaraTrasbordoParziale = page.getByTestId(
      'fir-detail-rentri-dichiara-trasbordo-parziale'
    )
    this.parzialeDialog = page.getByTestId('fir-detail-rentri-parziale-dialog').locator('.p-dialog')
    this.parzialeTrasportatore = page.getByTestId('fir-detail-rentri-parziale-trasportatore')
    this.parzialeQuantita = page.getByTestId('fir-detail-rentri-parziale-quantita')
    this.parzialeCausale = page.getByTestId('fir-detail-rentri-parziale-causale')
    this.parzialeRinfusa = page.getByTestId('fir-detail-rentri-parziale-rinfusa')
    this.parzialeConferma = page.getByTestId('fir-detail-rentri-parziale-confirm').locator('button')
    this.parzialeErrore = page.getByTestId('fir-detail-rentri-parziale-errore')
    this.parzialeLegami = page.getByTestId('fir-detail-trasbordo-parziale-legami')
    this.parzialeNonDichiarato = page.getByTestId('fir-detail-trasbordo-parziale-non-dichiarato')
    this.parzialeRiprova = page.getByTestId('fir-detail-trasbordo-parziale-riprova')
    this.firmaTrasbordoParzialeBanner = page.getByTestId(
      'fir-detail-firma-trasbordo-parziale-banner'
    )
    this.indicaQuantita = page.getByTestId('fir-detail-rentri-indica-quantita')
    this.indicaTrasporto = page.getByTestId('fir-detail-rentri-indica-trasporto')
    this.quantitaDialog = page.getByTestId('fir-detail-rentri-quantita-dialog').locator('.p-dialog')
    this.quantitaValore = page.getByTestId('fir-detail-rentri-quantita-valore').locator('input')
    this.quantitaColli = page.getByTestId('fir-detail-rentri-quantita-colli').locator('input')
    this.quantitaRinfusa = page.getByTestId('fir-detail-rentri-quantita-rinfusa')
    this.quantitaConferma = page.getByTestId('fir-detail-rentri-quantita-confirm').locator('button')
    this.trasportoDialog = page
      .getByTestId('fir-detail-rentri-trasporto-dialog')
      .locator('.p-dialog')
    this.trasportoNome = page.getByTestId('fir-detail-rentri-trasporto-nome')
    this.trasportoCognome = page.getByTestId('fir-detail-rentri-trasporto-cognome')
    this.trasportoTarga = page.getByTestId('fir-detail-rentri-trasporto-targa')
    this.trasportoConferma = page
      .getByTestId('fir-detail-rentri-trasporto-confirm')
      .locator('button')
    this.storicoViaggio = page.getByTestId('fir-detail-storico-viaggio')
    this.rentriAnnullaDialog = page
      .getByTestId('fir-detail-rentri-annulla-dialog')
      .locator('.p-dialog')
    this.rentriAnnullaMotivoInput = page.getByTestId('fir-detail-rentri-annulla-motivo-input')
    this.rentriAnnullaCancelButton = page.getByTestId('fir-detail-rentri-annulla-cancel-button')
    // Stesso principio del blocco sopra: host `<p-button>`
    // (fir-detail.component.ts:654-660), `toBeEnabled()` in
    // rentri-ciclo-formulario.spec.ts va scoped al bottone nativo.
    this.rentriAnnullaConfirmButton = page
      .getByTestId('fir-detail-rentri-annulla-confirm-button')
      .locator('button')

    this.allegatiUploadInput = page.getByTestId('fir-detail-allegati-upload-input')
    this.allegatiList = page.getByTestId('fir-detail-allegati-list')

    this.rentriScaricaPdf = page.getByTestId('fir-detail-rentri-scarica-pdf')
    this.rentriAggiornaStato = page.getByTestId('fir-detail-rentri-aggiorna-stato')
  }

  async goto(id: string) {
    await this.page.goto(`/fir/${id}`)
  }

  async expectLoaded() {
    await expect(this.loading).toBeHidden()
    await expect(this.root).toBeVisible()
  }

  /** Badge di sincronizzazione RENTRI dentro la sezione "Stato verso RENTRI" (stesso componente riusato dalla lista). */
  rentriBadge(numeroFir: string): Locator {
    return this.rentriStatus.locator(`[data-testid="rentri-sync-badge-${numeroFir}"]`)
  }

  syncLogRow(logId: string): Locator {
    return this.page.getByTestId(`rentri-sync-logs-row-${logId}`)
  }

  /** Riga dell'allegato locale (R3 Task 6) — `{id}` è la chiave primaria LOCALE, non l'`allegato_id` dell'ente. */
  allegatoRow(id: string): Locator {
    return this.page.getByTestId(`fir-detail-allegati-row-${id}`)
  }

  /** Pulsante di eliminazione dell'allegato locale (R3 Task 6), stesso `{id}` di {@link allegatoRow}. */
  allegatoEliminaButton(id: string): Locator {
    return this.page.getByTestId(`fir-detail-allegati-elimina-${id}`)
  }
}
