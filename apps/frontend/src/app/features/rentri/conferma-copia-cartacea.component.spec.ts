import { ComponentFixture, TestBed } from '@angular/core/testing'
import { NoopAnimationsModule } from '@angular/platform-browser/animations'
import {
  ConfermaCopiaCartaceaComponent,
  RichiestaConferma,
  richiestaConfermaDa,
} from './conferma-copia-cartacea.component'

const err409 = (codice: string, details?: unknown) => ({
  status: 409,
  error: { error: codice, message: 'testo del backend', details },
})

describe('richiestaConfermaDa', () => {
  it('il possibile doppione chiede la conferma del nuovo invio', () => {
    expect(richiestaConfermaDa(err409('COPIA_CARTACEA_POSSIBILE_DOPPIONE'))).toEqual({
      tipo: 'DOPPIONE',
      messaggio: 'testo del backend',
      risposta: { nuovoInvio: true },
    })
  })

  it('gli altri errori non chiedono niente', () => {
    expect(richiestaConfermaDa(err409('COPIA_CARTACEA_ELABORAZIONE_NON_CONCLUSA'))).toBeNull()
    expect(richiestaConfermaDa(new Error('rete'))).toBeNull()
    expect(richiestaConfermaDa(null)).toBeNull()
  })
})

describe('ConfermaCopiaCartaceaComponent', () => {
  let fixture: ComponentFixture<ConfermaCopiaCartaceaComponent>
  let risposte: unknown[]
  let annullate: number

  function mostra(richiesta: RichiestaConferma | null): void {
    TestBed.configureTestingModule({
      imports: [ConfermaCopiaCartaceaComponent, NoopAnimationsModule],
    })
    fixture = TestBed.createComponent(ConfermaCopiaCartaceaComponent)
    risposte = []
    annullate = 0
    fixture.componentInstance.risposta.subscribe(r => risposte.push(r))
    fixture.componentInstance.annullata.subscribe(() => annullate++)
    fixture.componentRef.setInput('richiesta', richiesta)
    fixture.detectChanges()
  }
  // Il dialog di PrimeNG puo' stare fuori dal componente: si cerca nel documento.
  const q = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`)
  const premi = (id: string) => {
    const nodo = q(id)
    ;(nodo?.querySelector('button') ?? nodo)?.click()
    fixture.detectChanges()
  }

  afterEach(() => fixture.destroy())

  it('senza richiesta non mostra niente', () => {
    mostra(null)
    expect(q('conferma-copia-messaggio')).toBeNull()
  })

  it('doppione: mostra l avviso del backend; «Carica lo stesso» risponde, «Non caricare» annulla', () => {
    mostra({ tipo: 'DOPPIONE', messaggio: 'due volte', risposta: { nuovoInvio: true } })
    expect(q('conferma-copia-messaggio')?.textContent).toContain('due volte')
    expect(risposte).toEqual([])
    premi('conferma-copia-annulla')
    expect(annullate).toBe(1)
    expect(risposte).toEqual([])
    premi('conferma-copia-invia')
    expect(risposte).toEqual([{ nuovoInvio: true }])
  })
})
