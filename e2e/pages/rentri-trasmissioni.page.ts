import { type Page, type Locator } from '@playwright/test'

/**
 * Page Object per /rentri/trasmissioni (RentriTrasmissioniComponent —
 * features/rentri/rentri-trasmissioni.component.ts, FIR in viaggio P12). I selettori sono i `data-testid` del
 * componente: nessuno e' inventato.
 */
export class RentriTrasmissioniPage {
  readonly page: Page

  readonly nonAutorizzato: Locator
  readonly nota: Locator
  readonly errore: Locator
  readonly daTrasmettere: Locator
  readonly daVuoto: Locator
  readonly registro: Locator
  readonly registroVuoto: Locator
  readonly filtroNumero: Locator
  readonly cerca: Locator

  readonly dialogTrasmetti: Locator
  readonly avvisoSostituzione: Locator
  readonly confermaTrasmetti: Locator
  readonly dialogAnnulla: Locator
  readonly confermaAnnulla: Locator

  constructor(page: Page) {
    this.page = page
    this.nonAutorizzato = page.getByTestId('trasmissioni-non-autorizzato')
    this.nota = page.getByTestId('trasmissioni-nota')
    this.errore = page.getByTestId('trasmissioni-errore')
    this.daTrasmettere = page.getByTestId('trasmissioni-da-trasmettere')
    this.daVuoto = page.getByTestId('trasmissioni-da-vuoto')
    this.registro = page.getByTestId('trasmissioni-registro')
    this.registroVuoto = page.getByTestId('trasmissioni-vuoto')
    this.filtroNumero = page.getByTestId('trasmissioni-filtro-numero')
    this.cerca = page.getByTestId('trasmissioni-cerca').locator('button')

    this.dialogTrasmetti = page.getByTestId('trasmissioni-dialog-trasmetti').locator('.p-dialog')
    this.avvisoSostituzione = page.getByTestId('trasmissioni-avviso-sostituzione')
    this.confermaTrasmetti = page.getByTestId('trasmissioni-conferma-trasmetti').locator('button')
    this.dialogAnnulla = page.getByTestId('trasmissioni-dialog-annulla').locator('.p-dialog')
    this.confermaAnnulla = page.getByTestId('trasmissioni-conferma-annulla').locator('button')
  }

  async goto(): Promise<void> {
    await this.page.goto('/rentri/trasmissioni')
  }

  rigaDaTrasmettere(numeroFir: string): Locator {
    return this.page.getByTestId(`trasmissioni-da-${numeroFir}`)
  }

  pulsanteTrasmetti(numeroFir: string): Locator {
    return this.page.getByTestId(`trasmissioni-trasmetti-${numeroFir}`).locator('button')
  }

  /** Le righe del registro per numero FIR (piu' di una dopo una sostituzione). */
  righeRegistro(numeroFir: string): Locator {
    return this.registro.locator('[data-testid^="trasmissioni-riga-"]', { hasText: numeroFir })
  }

  pulsanteRitrasmetti(riga: Locator): Locator {
    return riga.locator('[data-testid^="trasmissioni-ritrasmetti-"] button')
  }

  pulsanteAnnulla(riga: Locator): Locator {
    return riga.locator('[data-testid^="trasmissioni-annulla-"] button')
  }
}
