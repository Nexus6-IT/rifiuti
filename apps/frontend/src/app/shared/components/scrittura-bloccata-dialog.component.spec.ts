import { TestBed, fakeAsync, tick } from '@angular/core/testing'
import { provideNoopAnimations } from '@angular/platform-browser/animations'
import { RICARICA_PAGINA } from '../../core/interceptors/tenant.interceptor'
import { ScritturaBloccataService } from '../../core/services/scrittura-bloccata.service'
import { ScritturaBloccataDialogComponent } from './scrittura-bloccata-dialog.component'

describe('ScritturaBloccataDialogComponent', () => {
  let ricarica: jasmine.Spy
  let avviso: ScritturaBloccataService

  const testo = (): string => document.body.querySelector('.p-dialog')?.textContent ?? ''
  const premi = (id: string): void =>
    (document.body.querySelector(`[data-testid="${id}"] button`) as HTMLButtonElement).click()

  function monta() {
    ricarica = jasmine.createSpy('ricarica')
    TestBed.configureTestingModule({
      imports: [ScritturaBloccataDialogComponent],
      providers: [provideNoopAnimations(), { provide: RICARICA_PAGINA, useValue: ricarica }],
    })
    avviso = TestBed.inject(ScritturaBloccataService)
    const f = TestBed.createComponent(ScritturaBloccataDialogComponent)
    const aggiorna = (): void => {
      f.detectChanges()
      tick(1000)
      f.detectChanges()
    }
    aggiorna()
    return { f, aggiorna }
  }

  it('un solo messaggio anche con più blocchi, e Ricarica chiede prima delle modifiche', fakeAsync(() => {
    const { f, aggiorna } = monta()
    expect(testo()).toBe('')
    avviso.mostra()
    avviso.mostra()
    aggiorna()
    expect(document.body.querySelectorAll('.p-dialog').length).toBe(1)
    expect(testo()).toContain("Azienda o utente sono cambiati in un'altra scheda")
    expect(testo()).toContain('Non è stato salvato nulla')

    premi('sb-ricarica')
    aggiorna()
    expect(ricarica).not.toHaveBeenCalled()
    expect(testo()).toContain('Le modifiche non salvate')

    premi('sb-annulla')
    aggiorna()
    expect(ricarica).not.toHaveBeenCalled()

    premi('sb-ricarica')
    aggiorna()
    premi('sb-conferma')
    expect(ricarica).toHaveBeenCalledTimes(1)
    f.destroy()
    tick(1000)
  }))

  it('si può restare sulla pagina: il messaggio torna alla scrittura dopo', fakeAsync(() => {
    const { f, aggiorna } = monta()
    avviso.mostra()
    aggiorna()
    premi('sb-resta')
    aggiorna()
    expect(avviso.visibile()).toBeFalse()
    expect(ricarica).not.toHaveBeenCalled()
    avviso.mostra()
    aggiorna()
    expect(testo()).toContain('Non è stato salvato nulla')
    f.destroy()
    tick(1000)
  }))
})
