import { ComponentFixture, TestBed } from '@angular/core/testing'
import { signal } from '@angular/core'
import { HttpHeaders, HttpResponse } from '@angular/common/http'
import { ActivatedRoute, convertToParamMap, provideRouter } from '@angular/router'
import { NoopAnimationsModule } from '@angular/platform-browser/animations'
import { of, throwError } from 'rxjs'
import { RentriCopieCartaceeComponent } from './rentri-copie-cartacee.component'
import {
  CopiaCartacea,
  RentriCopieCartaceeService,
  controllaFileCopiaCartacea,
  giornoLocale,
} from './rentri-copie-cartacee.service'
import { RentriCopieDaGestireService } from './rentri-copie-da-gestire.service'
import { AuthService } from '../../core/services/auth.service'
import { ToastService } from '../../core/services/toast.service'

function copia(over: Partial<CopiaCartacea> = {}): CopiaCartacea {
  return {
    id: 'c1',
    firId: null,
    numeroFir: 'BCDFG000001BC',
    verso: 'RICEVUTA',
    ruolo: 'PRODUTTORE',
    stato: 'DA_CONFERMARE',
    nomeFile: null,
    mime: null,
    dimensioneByte: null,
    dataEmissione: '2026-11-20T00:00:00.000Z',
    produttoreDenominazione: 'Noi SRL',
    caricataIl: null,
    confermataIl: null,
    rilevataIl: '2026-11-21T08:00:00.000Z',
    ...over,
  }
}

describe('controllaFileCopiaCartacea', () => {
  it('accetta PDF, JPG e PNG entro 5 MB', () => {
    for (const type of ['application/pdf', 'image/jpeg', 'image/png']) {
      expect(controllaFileCopiaCartacea({ size: 5 * 1024 * 1024, type })).toBeNull()
    }
  })
  it('rifiuta vuoto, oltre 5 MB e altri tipi', () => {
    expect(controllaFileCopiaCartacea({ size: 0, type: 'application/pdf' })).toMatch(/vuoto/)
    expect(controllaFileCopiaCartacea({ size: 5 * 1024 * 1024 + 1, type: 'image/png' })).toMatch(
      /5 MB/
    )
    expect(controllaFileCopiaCartacea({ size: 10, type: 'application/zip' })).toMatch(/PDF, JPG/)
  })
})

describe('giornoLocale', () => {
  it('«oggi» subito dopo mezzanotte e il giorno locale, non quello UTC', () => {
    // 00:30 locali del 21/11: in un fuso a est di UTC l'istante UTC e' ancora il 20.
    // Karma gira con TZ=Europe/Rome: 23:30Z del 20/11 sono le 00:30 del 21/11 a Roma.
    expect(giornoLocale(new Date('2026-11-20T23:30:00Z'))).toBe('2026-11-21')
    expect(giornoLocale(new Date(2026, 10, 21, 0, 30))).toBe('2026-11-21')
    expect(giornoLocale(new Date(2026, 0, 5, 23, 59))).toBe('2026-01-05')
  })
})

describe('RentriCopieCartaceeComponent', () => {
  let fixture: ComponentFixture<RentriCopieCartaceeComponent>
  let component: RentriCopieCartaceeComponent
  let service: jasmine.SpyObj<RentriCopieCartaceeService>
  let toast: jasmine.SpyObj<ToastService>

  function setup(role: string | undefined, copie: CopiaCartacea[] = []): void {
    service = jasmine.createSpyObj<RentriCopieCartaceeService>('RentriCopieCartaceeService', [
      'elenco',
      'aggiorna',
      'carica',
      'decidi',
      'scarica',
    ])
    service.elenco.and.returnValue(of(copie))
    toast = jasmine.createSpyObj<ToastService>('ToastService', ['success', 'error', 'info'])
    TestBed.configureTestingModule({
      imports: [RentriCopieCartaceeComponent, NoopAnimationsModule],
      providers: [
        provideRouter([]),
        { provide: RentriCopieCartaceeService, useValue: service },
        {
          provide: AuthService,
          useValue: {
            currentUser: signal(role ? { id: 'u1', email: 'u@test.com', role } : null),
          },
        },
        { provide: ToastService, useValue: toast },
      ],
    })
    fixture = TestBed.createComponent(RentriCopieCartaceeComponent)
    component = fixture.componentInstance
  }

  function el(): HTMLElement {
    return fixture.nativeElement as HTMLElement
  }
  function q(id: string): HTMLElement | null {
    return el().querySelector(`[data-testid="${id}"]`)
  }

  function compila(): void {
    component.form.patchValue({
      numeroFir: 'BCDFG000001BC',
      dataEmissione: '2026-11-20',
      produttore: { codiceFiscale: '12345678903', denominazione: 'Produttore SRL' },
    })
    component.trasportatori.at(0).patchValue({
      codiceFiscale: '01234567897',
      denominazione: 'Trasporti SRL',
    })
  }

  function sceglieFile(file: File): void {
    const input = el().querySelector('#cc-file') as HTMLInputElement
    const dt = new DataTransfer()
    dt.items.add(file)
    input.files = dt.files
    input.dispatchEvent(new Event('change'))
    fixture.detectChanges()
  }

  it('un ruolo senza visibilità vede il gate e non chiama il backend', () => {
    setup('VIEWER')
    fixture.detectChanges()
    expect(q('copie-cartacee-non-autorizzato')).not.toBeNull()
    expect(service.elenco).not.toHaveBeenCalled()
  })

  it("all'apertura legge solo l'elenco locale: nessuna chiamata di controllo all'ente", () => {
    setup('OPERATOR', [copia()])
    fixture.detectChanges()
    expect(service.elenco).toHaveBeenCalledTimes(1)
    expect(service.aggiorna).not.toHaveBeenCalled()
    expect(q('copia-cartacea-c1')).not.toBeNull()
    expect(q('copia-cartacea-conferma-c1')).not.toBeNull()
    // Non c'e' nulla da annullare su una copia non confermata.
    expect(q('copia-cartacea-respingi-c1')).toBeNull()
  })

  it('una copia caricata da noi si scarica ma non si conferma né si respinge', () => {
    setup('OPERATOR', [copia({ id: 'm1', verso: 'CARICATA', stato: 'CARICATA' })])
    fixture.detectChanges()
    expect(q('copia-cartacea-scarica-m1')).not.toBeNull()
    expect(q('copia-cartacea-conferma-m1')).toBeNull()
    expect(q('copia-cartacea-respingi-m1')).toBeNull()
  })

  it('una copia già confermata non ripropone «Conferma», ma si può annullare la conferma', () => {
    setup('ADMIN', [copia({ stato: 'CONFERMATA' })])
    fixture.detectChanges()
    expect(q('copia-cartacea-conferma-c1')).toBeNull()
    expect(q('copia-cartacea-respingi-c1')).not.toBeNull()
  })

  it('uno stato vuoto spiega cosa fare', () => {
    setup('ADMIN', [])
    fixture.detectChanges()
    expect(q('copie-cartacee-vuoto')).not.toBeNull()
  })

  it('con un errore di caricamento mostra solo il riquadro d’errore', () => {
    setup('ADMIN')
    service.elenco.and.returnValue(throwError(() => new Error('500')))
    fixture.detectChanges()
    expect(q('copie-cartacee-errore')).not.toBeNull()
    expect(q('copie-cartacee-vuoto')).toBeNull()
  })

  it('«Controlla le copie» chiede all’ente e aggiorna l’elenco', () => {
    setup('OPERATOR')
    service.aggiorna.and.returnValue(of({ lette: 1, daConfermare: 1, copie: [copia()] }))
    fixture.detectChanges()
    ;(q('copie-cartacee-controlla')?.querySelector('button') as HTMLButtonElement).click()
    expect(service.aggiorna).toHaveBeenCalledTimes(1)
    expect(component.copie().length).toBe(1)
    expect(toast.info).toHaveBeenCalled()
  })

  it('conferma: chiama il servizio senza respingere e ricarica', () => {
    setup('OPERATOR', [copia()])
    service.decidi.and.returnValue(of({ copia: copia({ stato: 'CONFERMATA' }), giaDecisa: false }))
    fixture.detectChanges()
    component.conferma(copia())
    expect(service.decidi).toHaveBeenCalledWith('c1', false)
    expect(toast.success).toHaveBeenCalled()
    expect(service.elenco).toHaveBeenCalledTimes(2)
  })

  it('annullare la conferma chiede prima conferma in un dialogo, poi chiama il servizio con respingi', () => {
    setup('OPERATOR', [copia()])
    service.decidi.and.returnValue(of({ copia: copia({ stato: 'RESPINTA' }), giaDecisa: false }))
    fixture.detectChanges()
    component.chiediRespingimento(copia())
    expect(component.dialogRespingimento).toBe(true)
    expect(service.decidi).not.toHaveBeenCalled()
    component.respingi()
    expect(service.decidi).toHaveBeenCalledWith('c1', true)
    expect(component.dialogRespingimento).toBe(false)
  })

  describe('caricamento', () => {
    it('non si può inviare senza file o con dati mancanti', () => {
      setup('OPERATOR')
      fixture.detectChanges()
      expect(component.puoInviare()).toBe(false)
      compila()
      expect(component.puoInviare()).toBe(false) // manca il file
    })

    it('un file troppo grande o di tipo non ammesso mostra l’errore e blocca l’invio', () => {
      setup('OPERATOR')
      fixture.detectChanges()
      compila()
      sceglieFile(new File(['x'], 'a.zip', { type: 'application/zip' }))
      expect(q('copie-cartacee-errore-file')?.textContent).toMatch(/PDF, JPG o PNG/)
      expect(component.puoInviare()).toBe(false)
    })

    it('con file e dati validi invia multipart e poi azzera il modulo', () => {
      setup('OPERATOR')
      service.carica.and.returnValue(
        of({ copia: copia({ verso: 'CARICATA' }), giaPresente: false })
      )
      fixture.detectChanges()
      compila()
      const file = new File(['%PDF-1.4'], 'scansione.pdf', { type: 'application/pdf' })
      sceglieFile(file)
      expect(component.puoInviare()).toBe(true)
      component.carica()
      expect(service.carica).toHaveBeenCalledTimes(1)
      const [fileInviato, dati] = service.carica.calls.mostRecent().args
      expect(fileInviato).toBe(file)
      expect(dati).toEqual(
        jasmine.objectContaining({
          numeroFir: 'BCDFG000001BC',
          produttore: { codiceFiscale: '12345678903', denominazione: 'Produttore SRL' },
          trasportatori: [{ codiceFiscale: '01234567897', denominazione: 'Trasporti SRL' }],
        })
      )
      expect(toast.success).toHaveBeenCalled()
      expect(component.form.getRawValue().numeroFir).toBe('')
      expect(component.puoInviare()).toBe(false)
    })

    it('un trasportatore a metà non si invia: serve il suo codice fiscale e la denominazione', () => {
      setup('OPERATOR')
      fixture.detectChanges()
      compila()
      component.trasportatori.at(0).patchValue({ denominazione: '' })
      sceglieFile(new File(['%PDF-1.4'], 'a.pdf', { type: 'application/pdf' }))
      component.carica()
      expect(service.carica).not.toHaveBeenCalled()
      expect(component.erroreInvio()).toMatch(/trasportatore/)
    })

    it('mostra il motivo del rifiuto dell’ente e non azzera il modulo', () => {
      setup('OPERATOR')
      service.carica.and.returnValue(
        throwError(() => ({
          error: { message: "L'ente non accetta la copia: vidimazione annullata." },
        }))
      )
      fixture.detectChanges()
      compila()
      sceglieFile(new File(['%PDF-1.4'], 'a.pdf', { type: 'application/pdf' }))
      component.carica()
      fixture.detectChanges()
      expect(q('copie-cartacee-errore-invio')?.textContent).toMatch(/vidimazione annullata/)
      expect(component.form.getRawValue().numeroFir).toBe('BCDFG000001BC')
    })

    it('una scansione già caricata lo dice', () => {
      setup('OPERATOR')
      service.carica.and.returnValue(of({ copia: copia({ verso: 'CARICATA' }), giaPresente: true }))
      fixture.detectChanges()
      compila()
      sceglieFile(new File(['%PDF-1.4'], 'a.pdf', { type: 'application/pdf' }))
      component.carica()
      expect(toast.success.calls.mostRecent().args[1]).toBe('Copia già caricata')
    })
  })

  it('il download crea il file con il nome registrato', () => {
    setup('OPERATOR', [copia({ nomeFile: 'fir.pdf' })])
    const blob = new Blob(['%PDF-'], { type: 'application/pdf' })
    service.scarica.and.returnValue(
      of(new HttpResponse({ body: blob, headers: new HttpHeaders(), status: 200 }))
    )
    const url = spyOn(window.URL, 'createObjectURL').and.returnValue('blob:x')
    spyOn(window.URL, 'revokeObjectURL')
    const click = spyOn(HTMLAnchorElement.prototype, 'click')
    fixture.detectChanges()
    component.scarica(copia({ nomeFile: 'fir.pdf' }))
    expect(service.scarica).toHaveBeenCalledWith('c1')
    expect(url).toHaveBeenCalledWith(blob)
    expect(click).toHaveBeenCalled()
  })
})

describe('RentriCopieCartaceeComponent: scheda «Da gestire»', () => {
  function monta(query: Record<string, string>) {
    const service = jasmine.createSpyObj<RentriCopieCartaceeService>('RentriCopieCartaceeService', [
      'elenco',
    ])
    service.elenco.and.returnValue(of([]))
    const dettaglio = jasmine.createSpyObj<RentriCopieDaGestireService>(
      'RentriCopieDaGestireService',
      ['carica']
    )
    dettaglio.carica.and.returnValue(
      of({ digitaliDaConfermare: [], cartaceeDaConfermare: [], senzaFirLocale: [] })
    )
    TestBed.configureTestingModule({
      imports: [RentriCopieCartaceeComponent, NoopAnimationsModule],
      providers: [
        provideRouter([]),
        {
          provide: ActivatedRoute,
          useValue: { snapshot: { queryParamMap: convertToParamMap(query) } },
        },
        { provide: RentriCopieCartaceeService, useValue: service },
        { provide: RentriCopieDaGestireService, useValue: dettaglio },
        {
          provide: AuthService,
          useValue: { currentUser: signal({ id: 'u1', email: 'u@test.com', role: 'ADMIN' }) },
        },
        { provide: ToastService, useValue: jasmine.createSpyObj('ToastService', ['success']) },
      ],
    })
    const fixture = TestBed.createComponent(RentriCopieCartaceeComponent)
    fixture.detectChanges()
    return { fixture, dettaglio }
  }
  const q = (f: ComponentFixture<unknown>, id: string): HTMLElement | null =>
    (f.nativeElement as HTMLElement).querySelector(`[data-testid="${id}"]`)

  it('di default mostra le copie cartacee e non legge «Da gestire»', () => {
    const { fixture, dettaglio } = monta({})
    expect(q(fixture, 'copie-cartacee-carica')).not.toBeNull()
    expect(dettaglio.carica).not.toHaveBeenCalled()
  })

  it('con ?scheda=da-gestire (dalla notifica) apre «Da gestire»', () => {
    const { fixture, dettaglio } = monta({ scheda: 'da-gestire' })
    expect(dettaglio.carica).toHaveBeenCalled()
    expect(q(fixture, 'copie-cartacee-carica')).toBeNull()
    expect(q(fixture, 'da-gestire-vuoto')).not.toBeNull()
  })

  it('il pulsante della scheda passa da una all altra', () => {
    const { fixture, dettaglio } = monta({})
    ;(q(fixture, 'scheda-da-gestire') as HTMLButtonElement).click()
    fixture.detectChanges()
    expect(dettaglio.carica).toHaveBeenCalled()
    ;(q(fixture, 'scheda-cartacee') as HTMLButtonElement).click()
    fixture.detectChanges()
    expect(q(fixture, 'copie-cartacee-carica')).not.toBeNull()
  })
})
