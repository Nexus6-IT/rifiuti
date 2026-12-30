import { TestBed, fakeAsync, tick } from '@angular/core/testing'
import { ATTESA_RICARICA_MS, POSIZIONE, RICARICA_PAGINA, RicaricaVoluta } from './ricarica-pagina'

describe('RICARICA_PAGINA: la ricarica voluta finisce', () => {
  let voluta: RicaricaVoluta

  const ricarica = (): void => {
    const posizione = jasmine.createSpyObj<Location>('posizione', ['assign', 'reload'])
    TestBed.configureTestingModule({ providers: [{ provide: POSIZIONE, useValue: posizione }] })
    voluta = TestBed.inject(RicaricaVoluta)
    TestBed.inject(RICARICA_PAGINA)()
    expect(voluta.inCorso).toBeTrue()
  }

  it('fermata dall utente: dopo poco le pagine tornano ad avvisare', fakeAsync(() => {
    ricarica()
    tick(ATTESA_RICARICA_MS - 1)
    expect(voluta.inCorso).toBeTrue()
    tick(1)
    expect(voluta.inCorso).toBeFalse()
  }))

  it('una seconda ricarica riparte da capo', fakeAsync(() => {
    ricarica()
    tick(ATTESA_RICARICA_MS - 1)
    TestBed.inject(RICARICA_PAGINA)()
    tick(1)
    expect(voluta.inCorso).toBeTrue()
    tick(ATTESA_RICARICA_MS)
    expect(voluta.inCorso).toBeFalse()
  }))

  it('pagina tornata dalla cache del browser: subito; con un caricamento normale no', fakeAsync(() => {
    ricarica()
    window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: false }))
    expect(voluta.inCorso).toBeTrue()
    window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }))
    expect(voluta.inCorso).toBeFalse()
    tick(ATTESA_RICARICA_MS)
  }))
})
