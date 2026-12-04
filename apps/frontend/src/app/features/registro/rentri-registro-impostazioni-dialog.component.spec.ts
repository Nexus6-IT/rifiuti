import { ComponentFixture, TestBed } from '@angular/core/testing'
import { HttpClientTestingModule } from '@angular/common/http/testing'
import { provideNoopAnimations } from '@angular/platform-browser/animations'
import { of, throwError } from 'rxjs'
import { RentriRegistroImpostazioniDialogComponent } from './rentri-registro-impostazioni-dialog.component'
import { ImpostazioniRegistroRentri, RentriRegistroService } from './rentri-registro.service'
import { By } from '@angular/platform-browser'
import { RentriRegistroCollegamentoComponent } from './rentri-registro-collegamento.component'
import { ToastService } from '../../core/services/toast.service'

function registro(p: Partial<ImpostazioniRegistroRentri> = {}): ImpostazioniRegistroRentri {
  return {
    registroId: 'r1',
    descrizione: 'Sede',
    identificativoRentri: null,
    invioAutomatico: false,
    invioAutomaticoDal: null,
    perStato: {},
    nonTrasmessi: 0,
    escluse: 0,
    importatiFermi: 0,
    haCertificato: true,
    scadenzaTrasmissione: null,
    numIscrSito: 'OP0001XX000001-MI0001',
    rentriAttivita: [],
    rentriAttivitaRecSmalt: [],
    aperturaInCorso: false,
    rentriChiusoIl: null,
    chiusuraInCorso: false,
    ...p,
  }
}

const q = <T extends HTMLElement = HTMLElement>(testid: string): T | null =>
  document.body.querySelector<T>(`[data-testid="${testid}"]`)

function scrivi(testid: string, valore: string): void {
  const host = q<HTMLElement>(testid)!
  const el = host.querySelector('input') ?? (host as HTMLInputElement)
  el.value = valore
  el.dispatchEvent(new Event('input', { bubbles: true }))
  // p-inputNumber aggiorna il modello all'uscita dal campo
  el.dispatchEvent(new Event('blur'))
}

describe('RentriRegistroImpostazioniDialogComponent', () => {
  let servizio: jasmine.SpyObj<RentriRegistroService>
  let toast: jasmine.SpyObj<ToastService>
  let fixture: ComponentFixture<RentriRegistroImpostazioniDialogComponent>

  function apri(r: ImpostazioniRegistroRentri): void {
    fixture = TestBed.createComponent(RentriRegistroImpostazioniDialogComponent)
    fixture.componentRef.setInput('registro', r)
    fixture.componentRef.setInput('annoCorrente', 2026)
    fixture.componentRef.setInput('visible', true)
    fixture.detectChanges()
  }

  beforeEach(() => {
    servizio = jasmine.createSpyObj<RentriRegistroService>('RentriRegistroService', [
      'imposta',
      'dichiaraGiaSuRentri',
    ])
    toast = jasmine.createSpyObj<ToastService>('ToastService', ['error', 'success', 'info', 'warn'])
    TestBed.configureTestingModule({
      imports: [RentriRegistroImpostazioniDialogComponent, HttpClientTestingModule],
      providers: [
        provideNoopAnimations(),
        { provide: RentriRegistroService, useValue: servizio },
        { provide: ToastService, useValue: toast },
      ],
    })
  })
  afterEach(() => fixture?.destroy())

  it('rifiuta un identificativo nel formato sbagliato senza chiamare il backend', () => {
    apri(registro())
    scrivi('rentri-imp-identificativo', 'abc')
    q<HTMLButtonElement>('rentri-imp-salva')!.querySelector('button')!.click()
    fixture.detectChanges()
    expect(servizio.imposta).not.toHaveBeenCalled()
    expect(q('rentri-imp-identificativo-err')?.textContent).toContain('R seguita da 10')
    expect(q('rentri-imp-identificativo')!.getAttribute('aria-describedby')).toContain(
      'rentri-imp-identificativo-err'
    )
  })

  it("salva identificativo e invio automatico; il testo dell'interruttore dice che lo storico non parte", () => {
    servizio.imposta.and.returnValue(of(registro()))
    apri(registro())
    expect(q('rentri-imp-auto-nota')?.textContent).toContain('storico')
    scrivi('rentri-imp-identificativo', ' rabcde12345 ')
    q<HTMLInputElement>('rentri-imp-auto')!.click()
    fixture.detectChanges()
    q<HTMLButtonElement>('rentri-imp-salva')!.querySelector('button')!.click()
    expect(servizio.imposta).toHaveBeenCalledWith('r1', {
      identificativoRentri: 'RABCDE12345',
      invioAutomatico: true,
    })
  })

  describe("dopo il collegamento o l'apertura del registro", () => {
    const figlio = () =>
      fixture.debugElement.query(By.directive(RentriRegistroCollegamentoComponent))
        .componentInstance as RentriRegistroCollegamentoComponent

    it("collegato: il dialog si chiude e la pagina rilegge (Salva non puo' scollegare)", () => {
      apri(registro())
      const chiuso = jasmine.createSpy('visibleChange')
      const agg = jasmine.createSpy('aggiornato')
      fixture.componentInstance.visibleChange.subscribe(chiuso)
      fixture.componentInstance.aggiornato.subscribe(agg)
      figlio().aggiornato.emit(true)
      expect(agg).toHaveBeenCalledTimes(1)
      expect(chiuso).toHaveBeenCalledOnceWith(false)
    })

    it('esito incerto: il dialog resta aperto ma la pagina rilegge', () => {
      apri(registro())
      const chiuso = jasmine.createSpy('visibleChange')
      const agg = jasmine.createSpy('aggiornato')
      fixture.componentInstance.visibleChange.subscribe(chiuso)
      fixture.componentInstance.aggiornato.subscribe(agg)
      figlio().aggiornato.emit(false)
      expect(agg).toHaveBeenCalledTimes(1)
      expect(chiuso).not.toHaveBeenCalled()
    })

    it('se il registro cambia sotto il dialog aperto, il campo identificativo segue', () => {
      apri(registro())
      expect(q<HTMLInputElement>('rentri-imp-identificativo')!.value).toBe('')
      fixture.componentRef.setInput('registro', registro({ identificativoRentri: 'RNUOVO00001' }))
      fixture.detectChanges()
      expect(q<HTMLInputElement>('rentri-imp-identificativo')!.value).toBe('RNUOVO00001')
    })
  })

  it("l'invio automatico non si attiva senza identificativo", () => {
    apri(registro())
    expect(q<HTMLInputElement>('rentri-imp-auto')!.disabled).toBeTrue()
  })

  it('mostra verbatim il 409 del backend come messaggio nel dialog', () => {
    const msg = 'Il registro ha già annotazioni trasmesse con questo identificativo.'
    servizio.imposta.and.returnValue(throwError(() => ({ status: 409, error: { message: msg } })))
    apri(registro({ identificativoRentri: 'RABCDE12345' }))
    scrivi('rentri-imp-identificativo', 'RZZZZZ99999')
    q<HTMLButtonElement>('rentri-imp-salva')!.querySelector('button')!.click()
    fixture.detectChanges()
    const e = q('rentri-imp-errore')
    expect(e?.textContent).toContain(msg)
    expect(e?.getAttribute('role')).toBe('alert')
  })

  it('Dal numero / Al numero: "1.000" rifiutato (non diventa 1), aria-describedby sull\'input vero', () => {
    apri(registro({ identificativoRentri: 'RABCDE12345' }))
    for (const id of ['rentri-dic-da', 'rentri-dic-a']) {
      const input = q(id)!.querySelector('input')!
      expect(input.getAttribute('aria-describedby')).toContain('rentri-dic-nota')
      input.focus()
      const dt = new DataTransfer()
      dt.setData('text', '1.000')
      const e = new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true })
      input.dispatchEvent(e)
      fixture.detectChanges()
      expect(e.defaultPrevented).toBeTrue()
      expect(input.value).toBe('')
      const err = document.body.querySelector('[data-testid="numero-errore"]')!
      expect(err.textContent).toBe('Numero non valido')
      expect(input.getAttribute('aria-describedby')).toBe(`rentri-dic-nota ${err.id}`)
      input.dispatchEvent(new FocusEvent('focusout', { bubbles: true }))
      fixture.detectChanges()
      expect(document.body.querySelector('[data-testid="numero-errore"]')).toBeNull()
      expect(input.getAttribute('aria-describedby')).toBe('rentri-dic-nota')
    }
  })

  it('dichiara già su RENTRI solo dopo conferma che dice quante annotazioni', () => {
    servizio.dichiaraGiaSuRentri.and.returnValue(
      of({ dichiarate: 5, saltate: 0, saltatePerStato: {}, movimentiNellIntervallo: 5 })
    )
    apri(registro({ identificativoRentri: 'RABCDE12345' }))
    scrivi('rentri-dic-da', '1')
    scrivi('rentri-dic-a', '5')
    scrivi('rentri-dic-motivo', 'Già trasmessi dal programma precedente')
    fixture.detectChanges()
    q('rentri-dic-avvia')!.querySelector('button')!.click()
    fixture.detectChanges()
    expect(servizio.dichiaraGiaSuRentri).not.toHaveBeenCalled()
    expect(q('rentri-dic-conferma')?.textContent).toContain('5 annotazioni')
    q('rentri-dic-conferma-si')!.querySelector('button')!.click()
    expect(servizio.dichiaraGiaSuRentri).toHaveBeenCalledWith({
      registroId: 'r1',
      anno: 2026,
      daProgressivo: 1,
      aProgressivo: 5,
      motivo: 'Già trasmessi dal programma precedente',
    })
  })

  it('Esc chiude il dialog', async () => {
    apri(registro())
    await fixture.whenStable()
    fixture.detectChanges()
    let chiuso = false
    fixture.componentInstance.visibleChange.subscribe((v: boolean) => (chiuso = !v))
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    expect(chiuso).toBeTrue()
  })
})
