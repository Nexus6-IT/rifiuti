import { ComponentFixture, TestBed } from '@angular/core/testing'
import { signal } from '@angular/core'
import { provideRouter } from '@angular/router'
import { NoopAnimationsModule } from '@angular/platform-browser/animations'
import { HttpErrorResponse } from '@angular/common/http'
import { of, throwError } from 'rxjs'
import { RentriTrasmissioniComponent } from './rentri-trasmissioni.component'
import {
  ElencoTrasmissioni,
  FirDaTrasmettereElenco,
  RentriTrasmissioniService,
  TrasmissionePericolosi,
} from './rentri-trasmissioni.service'
import { AuthService } from '../../core/services/auth.service'
import { ToastService } from '../../core/services/toast.service'

function trasmissione(over: Partial<TrasmissionePericolosi> = {}): TrasmissionePericolosi {
  return {
    id: 't1',
    firId: 'f1',
    numeroFir: 'BCDFG000001BC',
    numIscrSito: 'OP1234ABC000002-AB0002',
    numIscrSitoProduttore: null,
    identificativoEnte: 'ente-1',
    stato: 'TRASMESSA',
    codiceEer: '150110*',
    sostituitaDaId: null,
    errore: null,
    trasmessaIl: '2026-12-01T10:00:00.000Z',
    annullataIl: null,
    creataIl: '2026-12-01T09:59:00.000Z',
    interrotta: false,
    ...over,
  }
}

function elenco(righe: TrasmissionePericolosi[]): ElencoTrasmissioni {
  return { righe, totale: righe.length, pagina: 1, perPagina: 50 }
}

function daTrasmettere(over: Partial<FirDaTrasmettereElenco> = {}): FirDaTrasmettereElenco {
  return { giorniTermineIndicativo: 5, fir: [], ...over }
}

describe('RentriTrasmissioniComponent', () => {
  let fixture: ComponentFixture<RentriTrasmissioniComponent>
  let component: RentriTrasmissioniComponent
  let service: jasmine.SpyObj<RentriTrasmissioniService>
  let toast: jasmine.SpyObj<ToastService>

  function setup(role: string | undefined): void {
    const authStub = { currentUser: signal(role ? { id: 'u1', email: 'u@test.com', role } : null) }
    service = jasmine.createSpyObj<RentriTrasmissioniService>('RentriTrasmissioniService', [
      'elenco',
      'daTrasmettere',
      'trasmetti',
      'annulla',
    ])
    service.elenco.and.returnValue(of(elenco([])))
    service.daTrasmettere.and.returnValue(of(daTrasmettere()))
    toast = jasmine.createSpyObj<ToastService>('ToastService', ['success', 'error', 'warn'])
    TestBed.configureTestingModule({
      imports: [RentriTrasmissioniComponent, NoopAnimationsModule],
      providers: [
        provideRouter([]),
        { provide: RentriTrasmissioniService, useValue: service },
        { provide: AuthService, useValue: authStub },
        { provide: ToastService, useValue: toast },
      ],
    })
    fixture = TestBed.createComponent(RentriTrasmissioniComponent)
    component = fixture.componentInstance
  }

  const html = (): HTMLElement => fixture.nativeElement

  it('senza ruolo non carica nulla e mostra l accesso riservato', () => {
    setup(undefined)
    fixture.detectChanges()
    expect(service.elenco).not.toHaveBeenCalled()
    expect(html().querySelector('[data-testid="trasmissioni-non-autorizzato"]')).not.toBeNull()
  })

  it('con un errore di caricamento mostra solo il riquadro d errore, mai «nessuna trasmissione»', () => {
    setup('ADMIN')
    service.elenco.and.returnValue(throwError(() => new Error('500')))
    fixture.detectChanges()
    expect(html().querySelector('[data-testid="trasmissioni-errore"]')).not.toBeNull()
    expect(html().querySelector('[data-testid="trasmissioni-registro"]')).toBeNull()
    expect(html().textContent).not.toContain('Nessuna trasmissione registrata')

    service.elenco.and.returnValue(of(elenco([trasmissione()])))
    ;(html().querySelector('[data-testid="trasmissioni-riprova"] button') as HTMLElement).click()
    fixture.detectChanges()
    expect(html().querySelector('[data-testid="trasmissioni-errore"]')).toBeNull()
    expect(html().querySelector('[data-testid="trasmissioni-riga-t1"]')).not.toBeNull()
  })

  it('la nota dice che la trasmissione parte solo a richiesta e che il termine e indicativo, non di legge', () => {
    setup('ADMIN')
    fixture.detectChanges()
    const nota = html().querySelector('[data-testid="trasmissioni-nota"]')?.textContent ?? ''
    expect(nota).toContain('solo quando la chiedi tu')
    expect(nota).toContain('5 giorni')
    expect(nota).toContain('indicativo')
    expect(nota).toContain('non un termine di legge confermato')
  })

  it('mostra i FIR da trasmettere con il segnale «oltre il termine indicativo»', () => {
    setup('OPERATOR')
    service.daTrasmettere.and.returnValue(
      of(
        daTrasmettere({
          fir: [
            {
              firId: 'f1',
              numeroFir: 'BCDFG000001BC',
              accettatoIl: '2026-11-01T10:00:00.000Z',
              giorniDaAccettazione: 33,
              oltreTermine: true,
            },
            {
              firId: 'f2',
              numeroFir: 'BCDFG000002BC',
              accettatoIl: '2026-12-03T10:00:00.000Z',
              giorniDaAccettazione: 1,
              oltreTermine: false,
            },
          ],
        })
      )
    )
    fixture.detectChanges()
    const prima = html().querySelector('[data-testid="trasmissioni-da-BCDFG000001BC"]')
    const seconda = html().querySelector('[data-testid="trasmissioni-da-BCDFG000002BC"]')
    expect(prima?.textContent).toContain('33 giorni')
    expect(prima?.querySelector('[data-testid="trasmissioni-oltre-termine"]')).not.toBeNull()
    expect(seconda?.textContent).toContain('1 giorno')
    expect(seconda?.querySelector('[data-testid="trasmissioni-oltre-termine"]')).toBeNull()
  })

  it('un VIEWER legge ma non vede i pulsanti per trasmettere o annullare', () => {
    setup('VIEWER')
    service.elenco.and.returnValue(of(elenco([trasmissione()])))
    service.daTrasmettere.and.returnValue(
      of(
        daTrasmettere({
          fir: [
            {
              firId: 'f2',
              numeroFir: 'BCDFG000002BC',
              accettatoIl: '2026-12-03T10:00:00.000Z',
              giorniDaAccettazione: 1,
              oltreTermine: false,
            },
          ],
        })
      )
    )
    fixture.detectChanges()
    expect(html().querySelector('[data-testid="trasmissioni-riga-t1"]')).not.toBeNull()
    expect(html().querySelector('[data-testid="trasmissioni-trasmetti-BCDFG000002BC"]')).toBeNull()
    expect(html().querySelector('[data-testid="trasmissioni-annulla-t1"]')).toBeNull()
    expect(html().querySelector('[data-testid="trasmissioni-ritrasmetti-t1"]')).toBeNull()
  })

  it('«Annulla» e «Ritrasmetti» solo per le trasmissioni in vigore; stato in italiano e motivo dell errore visibile', () => {
    setup('ADMIN')
    service.elenco.and.returnValue(
      of(
        elenco([
          trasmissione(),
          trasmissione({
            id: 't2',
            stato: 'ANNULLATA',
            sostituitaDaId: 't1',
            annullataIl: '2026-12-02T10:00:00.000Z',
          }),
          trasmissione({
            id: 't3',
            stato: 'ERRORE',
            identificativoEnte: null,
            trasmessaIl: null,
            errore: 'destinatario mancante',
          }),
        ])
      )
    )
    fixture.detectChanges()
    expect(html().querySelector('[data-testid="trasmissioni-annulla-t1"]')).not.toBeNull()
    expect(html().querySelector('[data-testid="trasmissioni-annulla-t2"]')).toBeNull()
    expect(html().querySelector('[data-testid="trasmissioni-annulla-t3"]')).toBeNull()
    expect(html().querySelector('[data-testid="trasmissioni-stato-t2"]')?.textContent).toContain(
      'Annullata'
    )
    expect(html().querySelector('[data-testid="trasmissioni-riga-t2"]')?.textContent).toContain(
      'sostituita'
    )
    expect(html().querySelector('[data-testid="trasmissioni-riga-t3"]')?.textContent).toContain(
      'destinatario mancante'
    )
    expect(html().querySelector('[data-testid="trasmissioni-stato-t3"]')?.textContent).toContain(
      'Non riuscita'
    )
  })

  it('un OPERATOR trasmette e ritrasmette ma non vede «Annulla trasmissione» (solo ADMIN)', () => {
    setup('OPERATOR')
    service.elenco.and.returnValue(of(elenco([trasmissione()])))
    fixture.detectChanges()
    expect(html().querySelector('[data-testid="trasmissioni-ritrasmetti-t1"]')).not.toBeNull()
    expect(html().querySelector('[data-testid="trasmissioni-annulla-t1"]')).toBeNull()
  })

  it('una riga «Dati estratti» orfana si mostra «interrotta, ritrasmetti», non «avviata il»', () => {
    setup('OPERATOR')
    service.elenco.and.returnValue(
      of(
        elenco([
          trasmissione({
            id: 't9',
            stato: 'ESTRATTA',
            identificativoEnte: null,
            trasmessaIl: null,
            interrotta: true,
          }),
          trasmissione({
            id: 't8',
            stato: 'ESTRATTA',
            identificativoEnte: null,
            trasmessaIl: null,
            interrotta: false,
          }),
        ])
      )
    )
    fixture.detectChanges()
    const orfana = html().querySelector('[data-testid="trasmissioni-riga-t9"]')?.textContent ?? ''
    expect(orfana).toContain('interrotta')
    expect(orfana).toContain('ritrasmetti')
    expect(orfana).not.toContain('avviata il')
    expect(html().querySelector('[data-testid="trasmissioni-stato-t9"]')?.textContent).toContain(
      'Interrotta'
    )
    expect(html().querySelector('[data-testid="trasmissioni-ritrasmetti-t9"]')).not.toBeNull()
    expect(html().querySelector('[data-testid="trasmissioni-annulla-t9"]')).toBeNull()
    const recente = html().querySelector('[data-testid="trasmissioni-riga-t8"]')?.textContent ?? ''
    expect(recente).toContain('avviata il')
    expect(html().querySelector('[data-testid="trasmissioni-ritrasmetti-t8"]')).toBeNull()
  })

  it('i filtri vanno al servizio', () => {
    setup('ADMIN')
    fixture.detectChanges()
    component.filtroStato = 'ANNULLATA'
    component.filtroNumeroFir = ' BCDFG000001BC '
    component.applicaFiltri()
    expect(service.elenco).toHaveBeenCalledWith({
      stato: 'ANNULLATA',
      numeroFir: ' BCDFG000001BC ',
      perPagina: 50,
    })
  })

  describe('trasmissione', () => {
    it('invia la richiesta senza produttore, chiude il dialog e ricarica', () => {
      setup('ADMIN')
      fixture.detectChanges()
      service.trasmetti.and.returnValue(of({ trasmissione: trasmissione(), sostituita: null }))
      component.apriTrasmissione('f1', 'BCDFG000001BC', false)
      component.confermaTrasmissione()
      expect(service.trasmetti).toHaveBeenCalledWith('f1', {})
      expect(toast.success).toHaveBeenCalledWith('Dati trasmessi')
      expect(component.mostraTrasmissione).toBe(false)
      expect(service.elenco).toHaveBeenCalledTimes(2)
    })

    it('per conto del produttore: passa il numero; se non e nel formato dell ente blocca prima dell invio', () => {
      setup('ADMIN')
      fixture.detectChanges()
      service.trasmetti.and.returnValue(of({ trasmissione: trasmissione(), sostituita: null }))
      component.apriTrasmissione('f1', 'BCDFG000001BC', false)
      component.numIscrSitoProduttore = 'boh'
      expect(component.produttoreNonValido()).toBe(true)
      component.confermaTrasmissione()
      expect(service.trasmetti).not.toHaveBeenCalled()

      component.numIscrSitoProduttore = 'OP9999XYZ000009-ZZ9999'
      component.confermaTrasmissione()
      expect(service.trasmetti).toHaveBeenCalledWith('f1', {
        numIscrSitoProduttore: 'OP9999XYZ000009-ZZ9999',
      })
    })

    it('ritrasmettere una trasmissione per conto del produttore ne precompila il numero', () => {
      setup('ADMIN')
      fixture.detectChanges()
      component.apriTrasmissione('f1', 'BCDFG000001BC', true, 'OP9999XYZ000009-ZZ9999')
      expect(component.numIscrSitoProduttore).toBe('OP9999XYZ000009-ZZ9999')
      component.apriTrasmissione('f1', 'BCDFG000001BC', false)
      expect(component.numIscrSitoProduttore).toBe('')
    })

    it('un FIR gia trasmesso: la risposta 409 porta alla conferma della sostituzione senza chiudere il dialog', () => {
      setup('ADMIN')
      fixture.detectChanges()
      service.trasmetti.and.callFake(() => {
        // Una domanda sull'unità rimasta da un tentativo precedente.
        component.avvisoSede = 'Avviso di prima.'
        return throwError(
          () =>
            new HttpErrorResponse({
              status: 409,
              error: { error: 'TRASMISSIONE_GIA_PRESENTE', message: 'Gia trasmesso.' },
            })
        )
      })
      component.apriTrasmissione('f1', 'BCDFG000001BC', false)
      component.confermaTrasmissione()
      expect(component.sostituisci).toBe(true)
      expect(component.mostraTrasmissione).toBe(true)
      expect(toast.warn).toHaveBeenCalledWith('Gia trasmesso.')
      expect(component.avvisoSede).toBeNull()
      // La trasmissione ritrovata presso l'ente deve comparire in elenco.
      expect(service.elenco).toHaveBeenCalledTimes(2)

      service.trasmetti.and.returnValue(
        of({
          trasmissione: trasmissione({ id: 't2' }),
          sostituita: trasmissione({ stato: 'ANNULLATA' }),
        })
      )
      component.confermaTrasmissione()
      expect(service.trasmetti).toHaveBeenCalledWith('f1', { sostituisci: true })
      expect(toast.success).toHaveBeenCalledWith(
        'Dati trasmessi: la trasmissione precedente è stata sostituita'
      )
    })

    const mostrata = { principale: 'B', tentativi: ['t1'], nonVerificate: ['A'], presenti: [] }
    const rifiuto = (error: string, message: string, conferma?: object) =>
      throwError(
        () =>
          new HttpErrorResponse({
            status: 409,
            error: { error, message, ...(conferma ? { details: { conferma } } : {}) },
          })
      )

    it('una nuova domanda sostituisce la precedente; un altro errore azzera la conferma', () => {
      setup('ADMIN')
      fixture.detectChanges()
      const nuova = { ...mostrata, tentativi: ['t2'] }
      service.trasmetti.and.returnValue(
        rifiuto('TRASMISSIONE_SEDE_DA_CONFERMARE', 'Domanda uno.', mostrata)
      )
      component.apriTrasmissione('f1', 'BCDFG000001BC', false)
      component.confermaTrasmissione()
      service.trasmetti.and.returnValue(
        rifiuto('TRASMISSIONE_SEDE_DA_CONFERMARE', 'Domanda due.', nuova)
      )
      component.confermaTrasmissione()
      expect(component.avvisoSede).toBe('Domanda due.')

      service.trasmetti.and.returnValue(rifiuto('TRASMISSIONE_IN_CORSO', 'In corso.'))
      component.confermaTrasmissione()
      expect(service.trasmetti.calls.mostRecent().args[1]).toEqual({ sedeConfermata: nuova })
      expect(component.avvisoSede).toBeNull()

      component.confermaTrasmissione()
      expect(service.trasmetti.calls.mostRecent().args[1]).toEqual({})
    })

    it('unità locale del tentativo non più usabile: avviso col rischio, e solo la seconda conferma trasmette', () => {
      setup('ADMIN')
      fixture.detectChanges()
      service.trasmetti.and.returnValue(
        throwError(
          () =>
            new HttpErrorResponse({
              status: 409,
              error: {
                error: 'TRASMISSIONE_SEDE_DA_CONFERMARE',
                message: 'I dati possono risultare trasmessi due volte.',
                details: { conferma: mostrata },
              },
            })
        )
      )
      component.apriTrasmissione('f1', 'BCDFG000001BC', false)
      component.confermaTrasmissione()
      fixture.detectChanges()
      expect(component.mostraTrasmissione).toBe(true)
      expect(
        document.body.querySelector('[data-testid="trasmissioni-avviso-sede"]')?.textContent
      ).toContain('due volte')

      service.trasmetti.and.returnValue(of({ trasmissione: trasmissione(), sostituita: null }))
      component.confermaTrasmissione()
      expect(service.trasmetti.calls.mostRecent().args[1]).toEqual({ sedeConfermata: mostrata })

      // Riaprendo il dialog la conferma di prima non resta.
      component.apriTrasmissione('f2', 'BCDFG000002BC', false)
      component.confermaTrasmissione()
      expect(service.trasmetti.calls.mostRecent().args[1]).toEqual({})
    })

    it('un rifiuto dell ente mostra il motivo e lascia il dialog aperto', () => {
      setup('ADMIN')
      fixture.detectChanges()
      service.trasmetti.and.returnValue(
        throwError(
          () =>
            new HttpErrorResponse({
              status: 409,
              error: {
                codice: 'TRASMISSIONE_RIFIUTATA_DALL_ENTE',
                message: "L'ente non accetta la trasmissione.",
              },
            })
        )
      )
      component.apriTrasmissione('f1', 'BCDFG000001BC', true)
      component.confermaTrasmissione()
      expect(toast.error).toHaveBeenCalledWith("L'ente non accetta la trasmissione.")
      expect(component.mostraTrasmissione).toBe(true)
    })
  })

  describe('annullamento', () => {
    it('chiede conferma (non reversibile) e poi annulla', () => {
      setup('ADMIN')
      service.elenco.and.returnValue(of(elenco([trasmissione()])))
      fixture.detectChanges()
      service.annulla.and.returnValue(
        of({ trasmissione: trasmissione({ stato: 'ANNULLATA' }), giaAnnullataPressoEnte: false })
      )
      ;(
        html().querySelector('[data-testid="trasmissioni-annulla-t1"] button') as HTMLElement
      ).click()
      fixture.detectChanges()
      expect(component.mostraAnnullamento).toBe(true)
      expect(service.annulla).not.toHaveBeenCalled()
      expect(document.body.textContent).toContain('non si può disfare')

      component.confermaAnnullamento()
      expect(service.annulla).toHaveBeenCalledWith('t1')
      expect(toast.success).toHaveBeenCalledWith('Trasmissione annullata')
      expect(component.mostraAnnullamento).toBe(false)
    })

    it('se l ente la dava gia annullata lo dice', () => {
      setup('ADMIN')
      fixture.detectChanges()
      service.annulla.and.returnValue(
        of({ trasmissione: trasmissione({ stato: 'ANNULLATA' }), giaAnnullataPressoEnte: true })
      )
      component.apriAnnullamento(trasmissione())
      component.confermaAnnullamento()
      expect(toast.success).toHaveBeenCalledWith(
        "La trasmissione risultava già annullata presso l'ente: registro allineato"
      )
    })
  })
})
