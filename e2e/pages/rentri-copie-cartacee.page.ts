import { type Page, type Locator } from '@playwright/test'

/**
 * Page Object per /rentri/copie-cartacee (RentriCopieCartaceeComponent —
 * features/rentri/rentri-copie-cartacee.component.ts, FIR in viaggio P11).
 *
 * Tutti i selettori sono `data-testid` letti dal componente: nessuno e' inventato. La pagina sta nell'area RENTRI e
 * non nel dettaglio del FIR: una copia cartacea puo' riguardare un formulario che in WasteFlow non c'e'.
 */
export class RentriCopieCartaceePage {
  readonly page: Page

  readonly nonAutorizzato: Locator
  readonly file: Locator
  readonly erroreFile: Locator
  readonly numeroFir: Locator
  readonly dataEmissione: Locator
  readonly produttoreCf: Locator
  readonly produttoreDenominazione: Locator
  readonly trasportatoreCf: Locator
  readonly trasportatoreDenominazione: Locator
  readonly invia: Locator
  readonly erroreInvio: Locator

  readonly elenco: Locator
  readonly tabella: Locator
  readonly vuoto: Locator
  readonly controlla: Locator
  readonly dialogRespingi: Locator
  readonly respingiConferma: Locator

  constructor(page: Page) {
    this.page = page
    this.nonAutorizzato = page.getByTestId('copie-cartacee-non-autorizzato')
    this.file = page.getByTestId('copie-cartacee-file')
    this.erroreFile = page.getByTestId('copie-cartacee-errore-file')
    this.numeroFir = page.getByTestId('copie-cartacee-numero-fir')
    this.dataEmissione = page.getByTestId('copie-cartacee-data-emissione')
    this.produttoreCf = page.getByTestId('copie-cartacee-produttore-cf')
    this.produttoreDenominazione = page.getByTestId('copie-cartacee-produttore-denominazione')
    this.trasportatoreCf = page.getByTestId('copie-cartacee-trasportatore-cf-0')
    this.trasportatoreDenominazione = page.getByTestId(
      'copie-cartacee-trasportatore-denominazione-0'
    )
    // Host `<p-button>`: lo stato disabilitato sta sul `<button>` nativo (sull'host c'e' solo la classe).
    this.invia = page.getByTestId('copie-cartacee-invia').locator('button')
    this.erroreInvio = page.getByTestId('copie-cartacee-errore-invio')
    this.elenco = page.getByTestId('copie-cartacee-elenco')
    this.tabella = page.getByTestId('copie-cartacee-tabella')
    this.vuoto = page.getByTestId('copie-cartacee-vuoto')
    this.controlla = page.getByTestId('copie-cartacee-controlla')
    this.dialogRespingi = page.getByTestId('copie-cartacee-dialog-respingi').locator('.p-dialog')
    this.respingiConferma = page.getByTestId('copie-cartacee-respingi-conferma')
  }

  async goto(): Promise<void> {
    await this.page.goto('/rentri/copie-cartacee')
    await this.elenco.or(this.nonAutorizzato).waitFor({ state: 'visible' })
  }

  /** La riga di una copia per numero FIR (la prima). */
  riga(numeroFir: string): Locator {
    return this.tabella.locator('tr', { hasText: numeroFir }).first()
  }
}
