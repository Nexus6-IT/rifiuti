import { ComponentFixture, TestBed } from '@angular/core/testing'
import { signal } from '@angular/core'
import { HttpHeaders, HttpResponse } from '@angular/common/http'
import { ActivatedRoute, convertToParamMap, provideRouter } from '@angular/router'
import { NoopAnimationsModule } from '@angular/platform-browser/animations'
import { Subject, of, throwError } from 'rxjs'
import { RentriCopieCartaceeComponent } from './rentri-copie-cartacee.component'
import {
  CopiaCartacea,
  RentriCopieCartaceeService,
  controllaFileCopiaCartacea,
  giornoLocale,
} from './rentri-copie-cartacee.service'
import { RentriCopieDaGestireService } from './rentri-copie-da-gestire.service'
import {
  ContinuitaService,
  ScansioneDifferita,
  StatoContinuita,
} from './continuita/continuita.service'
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

function scansione(over: Partial<ScansioneDifferita> = {}): ScansioneDifferita {
  return {
    id: 'sc1',
    firId: 'fir-1',
    numeroFir: 'XYZW123456BC',
    nomeFile: 'scan.pdf',
    mime: 'application/pdf',
    dimensioneByte: 1200,
    stato: 'DA_CARICARE',
    erroreCodice: null,
    salvataIl: '2026-12-10T09:00:00.000Z',
    caricataIl: null,
    avviso: null,
    ...over,
  }
}

describe('RentriCopieCartaceeComponent', () => {
  let fixture: ComponentFixture<RentriCopieCartaceeComponent>
  let component: RentriCopieCartaceeComponent
  let service: jasmine.SpyObj<RentriCopieCartaceeService>
  let toast: jasmine.SpyObj<ToastService>
  let continuita: jasmine.SpyObj<ContinuitaService>

  function setup(
    role: string | undefined,
    copie: CopiaCartacea[] = [],
    opzioni: { inContinuita?: boolean; scansioni?: ScansioneDifferita[] } = {}
  ): void {
    continuita = jasmine.createSpyObj<ContinuitaService>('ContinuitaService', [
      'continuita',
      'scansioniSalvate',
      'salvaScansione',
      'caricaScansione',
      'eliminaScansione',
    ])
    const stato: StatoContinuita = {
      periodoAperto: opzioni.inContinuita
        ? ({ id: 'p1', chiusoIl: null } as StatoContinuita['periodoAperto'])
        : null,
      ultimiPeriodi: [],
    }
    continuita.continuita.and.returnValue(of(stato))
    continuita.scansioniSalvate.and.returnValue(of(opzioni.scansioni ?? []))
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
        { provide: ContinuitaService, useValue: continuita },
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

  describe('continuita RENTRI: salva la scansione (pila 14, P3a)', () => {
    function inviaConFile(): void {
      compila()
      sceglieFile(new File(['%PDF-1.4 scansione'], 'scan.pdf', { type: 'application/pdf' }))
    }

    it('fuori dalla continuita il modulo carica come sempre e non legge nulla di nuovo oltre allo stato', () => {
      setup('OPERATOR')
      fixture.detectChanges()
      expect(q('copie-cartacee-titolo-modulo')?.textContent).toContain('Carica la copia cartacea')
      expect(q('copie-cartacee-nota-continuita')).toBeNull()
      expect(continuita.salvaScansione).not.toHaveBeenCalled()
    })

    it('in continuita il modulo diventa «Salva la scansione» e dice che la si carica al ritorno del servizio', () => {
      setup('OPERATOR', [], { inContinuita: true })
      fixture.detectChanges()
      expect(q('copie-cartacee-titolo-modulo')?.textContent).toContain('Salva la scansione')
      const nota = q('copie-cartacee-nota-continuita')?.textContent ?? ''
      expect(nota).toContain('la carichi all')
      expect(nota.toLowerCase()).not.toContain('termin')
      expect(q('copie-cartacee-invia')?.textContent).toContain('Salva la scansione')
      // Nessuna chiamata all'ente in continuita': «Controlla le copie» e disabilitato.
      expect(
        (q('copie-cartacee-controlla')?.querySelector('button') as HTMLButtonElement).disabled
      ).toBeTrue()
    })

    it('in continuita l invio salva (nessuna chiamata di caricamento all ente) e azzera il modulo', () => {
      setup('OPERATOR', [], { inContinuita: true })
      continuita.salvaScansione.and.returnValue(of({ scansione: scansione() }))
      fixture.detectChanges()
      inviaConFile()
      component.carica()
      expect(service.carica).not.toHaveBeenCalled()
      expect(continuita.salvaScansione).toHaveBeenCalledTimes(1)
      const [file, dati] = continuita.salvaScansione.calls.mostRecent().args
      expect(file.name).toBe('scan.pdf')
      expect(dati.numeroFir).toBe('BCDFG000001BC')
      expect(toast.success).toHaveBeenCalled()
      expect(component.form.getRawValue().numeroFir).toBe('')
      expect(continuita.scansioniSalvate).toHaveBeenCalledTimes(2)
    })

    it('un rifiuto del salvataggio mostra il messaggio e non azzera il modulo', () => {
      setup('OPERATOR', [], { inContinuita: true })
      continuita.salvaScansione.and.returnValue(
        throwError(() => ({
          status: 409,
          error: { message: 'Per questo FIR c’è già una scansione salvata' },
        }))
      )
      fixture.detectChanges()
      inviaConFile()
      component.carica()
      fixture.detectChanges()
      expect(q('copie-cartacee-errore-invio')?.textContent).toContain('già una scansione salvata')
      expect(component.form.getRawValue().numeroFir).toBe('BCDFG000001BC')
    })

    it('elenca le scansioni salvate (non le annullate) con «Elimina»; «Carica» e spento in continuita', () => {
      setup('OPERATOR', [], {
        inContinuita: true,
        scansioni: [scansione(), scansione({ id: 'sc2', stato: 'ANNULLATA' })],
      })
      fixture.detectChanges()
      expect(q('scansione-salvata-sc1')).not.toBeNull()
      expect(q('scansione-salvata-sc2')).toBeNull()
      expect(q('scansione-elimina-sc1')).not.toBeNull()
      expect(
        (q('scansione-carica-sc1')?.querySelector('button') as HTMLButtonElement).disabled
      ).toBeTrue()
    })

    it('«Elimina» chiede conferma in un dialogo e poi chiama il servizio', () => {
      setup('OPERATOR', [], { inContinuita: true, scansioni: [scansione()] })
      continuita.eliminaScansione.and.returnValue(of({ eliminata: true }))
      fixture.detectChanges()
      component.chiediEliminazione(scansione())
      expect(component.dialogEliminazione).toBeTrue()
      expect(continuita.eliminaScansione).not.toHaveBeenCalled()
      component.elimina()
      expect(continuita.eliminaScansione).toHaveBeenCalledWith('sc1')
      expect(component.dialogEliminazione).toBeFalse()
      expect(toast.success).toHaveBeenCalled()
    })

    it('un ultimo tentativo non riuscito dice il motivo in parole, anche dopo il ricaricamento', () => {
      setup('OPERATOR', [], {
        scansioni: [
          scansione({ stato: 'IN_ERRORE', erroreCodice: 'COPIA_CARTACEA_NON_CONSENTITA' }),
          scansione({ id: 'sc2', stato: 'IN_ERRORE', erroreCodice: 'CODICE_MAI_VISTO' }),
          scansione({ id: 'sc3', erroreCodice: null }),
        ],
      })
      fixture.detectChanges()
      expect(q('scansione-motivo-sc1')?.textContent).toContain(
        'l’ente non consente a questa unità locale di caricare la copia'
      )
      expect(q('scansione-motivo-sc2')?.textContent).toContain('ripete l’invio')
      expect(q('scansione-motivo-sc2')?.textContent).not.toContain('CODICE_MAI_VISTO')
      expect(q('scansione-motivo-sc3')).toBeNull()
    })

    it('un guasto passeggero si dice come tale, senza codice', () => {
      const codici = ['RENTRI_HTTP_503', 'RENTRI_HTTP_429', 'RENTRI_HTTP_423', 'ERRORE_IMPREVISTO']
      setup('OPERATOR', [], {
        scansioni: codici.map((erroreCodice, i) =>
          scansione({ id: `sc${i}`, stato: 'IN_ERRORE', erroreCodice })
        ),
      })
      fixture.detectChanges()
      codici.forEach((_, i) =>
        expect(q(`scansione-motivo-sc${i}`)?.textContent?.trim()).toBe(
          'l’ente non rispondeva o c’è stato un errore: riprova'
        )
      )
    })

    it('a continuita chiusa «Carica all ente» invia la scansione salvata e ricarica gli elenchi', () => {
      setup('OPERATOR', [], { scansioni: [scansione({ stato: 'IN_ERRORE' })] })
      continuita.caricaScansione.and.returnValue(of({ scansione: null, giaPresente: false }))
      fixture.detectChanges()
      expect(q('scansione-stato-sc1')).not.toBeNull()
      component.caricaScansione(scansione())
      expect(continuita.caricaScansione).toHaveBeenCalledWith('sc1', undefined)
      expect(service.elenco).toHaveBeenCalledTimes(2)
    })

    describe('conferma del possibile doppione', () => {
      const doppione = () =>
        throwError(() => ({
          status: 409,
          error: {
            error: 'COPIA_CARTACEA_POSSIBILE_DOPPIONE',
            message: 'puo essere doppia',
            details: { conferma: { nonVerificate: [], principale: 'B' } },
          },
        }))

      it('caricamento a mano: chiede, non perde i dati e rimanda lo stesso file solo dopo la conferma', () => {
        setup('OPERATOR')
        service.carica.and.returnValue(doppione())
        fixture.detectChanges()
        inviaConFile()
        component.carica()
        fixture.detectChanges()
        expect(service.carica).toHaveBeenCalledTimes(1)
        expect(component.daConfermare()?.richiesta.tipo).toBe('DOPPIONE')
        expect(component.form.getRawValue().numeroFir).toBe('BCDFG000001BC')

        service.carica.and.returnValue(of({ copia: copia(), giaPresente: false }))
        component.rispondi({ doppioneConfermato: { nonVerificate: [], principale: 'B' } })
        expect(service.carica).toHaveBeenCalledTimes(2)
        const [primo, secondo] = service.carica.calls.allArgs()
        expect(secondo[0]).toBe(primo[0])
        expect(secondo[1]).toEqual(primo[1])
        expect(secondo[2]).toEqual({ doppioneConfermato: { nonVerificate: [], principale: 'B' } })
        expect(component.daConfermare()).toBeNull()
        expect(toast.success).toHaveBeenCalled()
      })

      it('caricamento a mano con una copia gia registrata: il dialog lo dice, «Carica lo stesso» lo conferma', () => {
        setup('OPERATOR')
        service.carica.and.returnValue(
          throwError(() => ({
            status: 409,
            error: {
              error: 'COPIA_DIFFERITA_COPIA_GIA_REGISTRATA',
              message: 'copia gia registrata con un altro file',
            },
          }))
        )
        fixture.detectChanges()
        inviaConFile()
        component.carica()
        fixture.detectChanges()
        const nel = (id: string) => document.querySelector(`[data-testid="${id}"]`)
        expect(nel('conferma-copia-messaggio')?.textContent).toContain('gia registrata')
        service.carica.and.returnValue(of({ copia: copia(), giaPresente: false }))
        nel('conferma-copia-invia')!.querySelector('button')!.click()
        expect(service.carica.calls.mostRecent().args[2]).toEqual({ ancheSeRegistrata: true })
      })

      it('annullare non invia niente e lascia il messaggio nel modulo', () => {
        setup('OPERATOR')
        service.carica.and.returnValue(doppione())
        fixture.detectChanges()
        inviaConFile()
        component.carica()
        component.daConfermare.set(null)
        fixture.detectChanges()
        expect(service.carica).toHaveBeenCalledTimes(1)
        expect(q('copie-cartacee-errore-invio')?.textContent).toContain('puo essere doppia')
      })

      it('scansione che non serve piu: lo spiega, resta eliminabile; «Carica» manca solo per un FIR annullato', () => {
        setup('OPERATOR', [], {
          scansioni: [
            scansione(),
            scansione({ id: 'sc2', avviso: 'COPIA_GIA_CARICATA', stato: 'IN_ERRORE' }),
            scansione({ id: 'sc3', avviso: 'NON_DOVUTA' }),
            scansione({ id: 'sc4', avviso: 'FIR_ANNULLATO' }),
          ],
        })
        fixture.detectChanges()
        expect(q('scansione-avviso-sc1')).toBeNull()
        expect(q('scansione-avviso-sc2')?.textContent).toContain('già registrata')
        expect(q('scansione-avviso-sc3')?.textContent).toContain('non dovuta')
        expect(q('scansione-avviso-sc4')?.textContent).toContain('annullato')
        for (const id of ['sc2', 'sc3', 'sc4']) {
          expect(q(`scansione-stato-${id}`)?.textContent).toContain('Non serve più')
          expect(q(`scansione-elimina-${id}`)).not.toBeNull()
        }
        expect(q('scansione-carica-sc2')).not.toBeNull()
        expect(q('scansione-carica-sc3')).not.toBeNull()
        expect(q('scansione-carica-sc4')).toBeNull()
      })

      it('piu domande di fila: ogni risposta si aggiunge a quelle gia date', () => {
        const no = (codice: string, details?: unknown) =>
          throwError(() => ({ status: 409, error: { error: codice, message: 'm', details } }))
        setup('OPERATOR', [], { scansioni: [scansione()] })
        fixture.detectChanges()
        continuita.caricaScansione.and.returnValue(no('COPIA_DIFFERITA_COPIA_GIA_REGISTRATA'))
        component.caricaScansione(scansione())
        continuita.caricaScansione.and.returnValue(
          no('COPIA_CARTACEA_DA_VERIFICARE', { copie: [{ identificativo: 'w' }] })
        )
        component.rispondi(component.daConfermare()!.richiesta.risposta)
        expect(component.daConfermare()?.richiesta).toEqual(
          jasmine.objectContaining({
            tipo: 'DA_RICONOSCERE',
            risposta: { ancheSeRegistrata: true },
          })
        )
        continuita.caricaScansione.and.returnValue(of({ scansione: null, giaPresente: true }))
        component.rispondi({ ancheSeRegistrata: true, copiaRiconosciuta: 'w' })
        expect(continuita.caricaScansione).toHaveBeenCalledWith('sc1', {
          ancheSeRegistrata: true,
          copiaRiconosciuta: 'w',
        })
        expect(toast.success.calls.mostRecent().args[1]).toBe('Copia riconosciuta')
      })

      it('scansione salvata: stessa domanda, stesso id', () => {
        setup('OPERATOR', [], { scansioni: [scansione()] })
        continuita.caricaScansione.and.returnValue(doppione())
        fixture.detectChanges()
        component.caricaScansione(scansione())
        expect(component.daConfermare()?.richiesta.tipo).toBe('DOPPIONE')
        expect(toast.error).not.toHaveBeenCalled()
        continuita.caricaScansione.and.returnValue(of({ scansione: null, giaPresente: false }))
        component.rispondi({ doppioneConfermato: { nonVerificate: [], principale: 'B' } })
        expect(continuita.caricaScansione).toHaveBeenCalledWith('sc1', {
          doppioneConfermato: { nonVerificate: [], principale: 'B' },
        })
      })
    })

    describe('un caricamento alla volta', () => {
      const due = [
        scansione(),
        scansione({ id: 'sc2', numeroFir: 'XYZW000002BC', nomeFile: 'due.pdf' }),
      ]
      const no = (codice = 'COPIA_CARTACEA_POSSIBILE_DOPPIONE') =>
        throwError(() => ({
          status: 409,
          error: {
            error: codice,
            message: 'domanda',
            details: { conferma: { nonVerificate: [], principale: 'B' } },
          },
        }))
      const bottone = (id: string) =>
        document.querySelector<HTMLButtonElement>(`[data-testid="${id}"] button`)!

      it('seconda riga premuta con la prima in volo: una sola chiamata, pulsante spento e motivo leggibile', () => {
        setup('OPERATOR', [], { scansioni: due })
        const inVolo = new Subject<never>()
        continuita.caricaScansione.and.returnValue(inVolo)
        fixture.detectChanges()
        bottone('scansione-carica-sc1').click()
        // Un'altra azione della pagina (per esempio uno scarico) non libera il blocco.
        component.inCorso.set(null)
        fixture.detectChanges()
        expect(bottone('scansione-carica-sc2').disabled).toBeTrue()
        expect(q('copie-cartacee-salvate')?.textContent).toContain('caricamento in corso')
        component.caricaScansione(due[1])
        expect(continuita.caricaScansione).toHaveBeenCalledTimes(1)
        inVolo.error({ status: 500 })
        fixture.detectChanges()
        expect(bottone('scansione-carica-sc2').disabled).toBeFalse()
      })

      it('scansione in volo: il motivo si annuncia una volta sola', () => {
        setup('OPERATOR', [], { scansioni: due })
        continuita.caricaScansione.and.returnValue(new Subject<never>())
        fixture.detectChanges()
        bottone('scansione-carica-sc1').click()
        fixture.detectChanges()
        const annunci = Array.from(
          (fixture.nativeElement as HTMLElement).querySelectorAll('[role="status"]')
        ).filter(e => e.textContent?.includes('caricamento in corso'))
        expect(annunci.length).toBe(1)
      })

      it('la riga del motivo c e sempre, vuota, e cambia testo con la scansione in volo', () => {
        setup('OPERATOR', [], { scansioni: due })
        continuita.caricaScansione.and.returnValue(new Subject<never>())
        fixture.detectChanges()
        const righe = () =>
          q('copie-cartacee-salvate')!.querySelectorAll<HTMLElement>('[role="status"]')
        expect(righe().length).toBe(1)
        const riga = righe()[0]
        expect(riga.textContent!.trim()).toBe('')
        bottone('scansione-carica-sc1').click()
        fixture.detectChanges()
        expect(righe()[0]).toBe(riga)
        expect(riga.textContent).toContain('caricamento in corso')
      })

      it('scansione e caricamento a mano insieme: parte solo il primo, nei due sensi', () => {
        setup('OPERATOR', [], { scansioni: due })
        const inVolo = new Subject<never>()
        continuita.caricaScansione.and.returnValue(inVolo)
        service.carica.and.returnValue(new Subject<never>())
        fixture.detectChanges()
        inviaConFile()
        component.caricaScansione(due[0])
        fixture.detectChanges()
        expect(bottone('copie-cartacee-invia').disabled).toBeTrue()
        expect(q('copie-cartacee-carica')?.textContent).toContain('caricamento in corso')
        component.carica()
        expect(service.carica).not.toHaveBeenCalled()
        inVolo.error({ status: 500 })
        component.carica()
        component.caricaScansione(due[0])
        expect(service.carica).toHaveBeenCalledTimes(1)
        expect(continuita.caricaScansione).toHaveBeenCalledTimes(1)
      })

      it('con una domanda aperta non parte altro; il dialog dice FIR e file e la risposta va a quelli', () => {
        setup('OPERATOR', [], { scansioni: due })
        continuita.caricaScansione.and.returnValue(no())
        fixture.detectChanges()
        inviaConFile()
        component.caricaScansione(due[0])
        fixture.detectChanges()
        const oggetto = document.querySelector('[data-testid="conferma-copia-oggetto"]')
        expect(oggetto?.textContent).toContain('XYZW123456BC')
        expect(oggetto?.textContent).toContain('scan.pdf')
        component.caricaScansione(due[1])
        component.carica()
        expect(continuita.caricaScansione).toHaveBeenCalledTimes(1)
        expect(service.carica).not.toHaveBeenCalled()
        continuita.caricaScansione.and.returnValue(of({ scansione: null, giaPresente: false }))
        bottone('conferma-copia-invia').click()
        expect(continuita.caricaScansione.calls.mostRecent().args).toEqual([
          'sc1',
          { doppioneConfermato: { nonVerificate: [], principale: 'B' } },
        ])
      })

      it('caricamento a mano: il dialog dice il FIR e il file inviati', () => {
        setup('OPERATOR')
        service.carica.and.returnValue(no())
        fixture.detectChanges()
        inviaConFile()
        component.carica()
        fixture.detectChanges()
        const testo = document.querySelector('[data-testid="conferma-copia-oggetto"]')?.textContent
        expect(testo).toContain('BCDFG000001BC')
        expect(testo).toContain('scan.pdf')
      })

      it('«Non caricare»: il focus torna al pulsante della riga', async () => {
        setup('OPERATOR', [], { scansioni: due })
        continuita.caricaScansione.and.returnValue(no())
        fixture.detectChanges()
        bottone('scansione-carica-sc2').click()
        fixture.detectChanges()
        bottone('conferma-copia-annulla').click()
        fixture.detectChanges()
        await new Promise(r => setTimeout(r, 150))
        expect(document.activeElement).toBe(bottone('scansione-carica-sc2'))
      })
    })

    it('una risposta malformata delle scansioni non rompe la pagina', () => {
      setup('OPERATOR')
      continuita.scansioniSalvate.and.returnValue(of(null as unknown as ScansioneDifferita[]))
      expect(() => fixture.detectChanges()).not.toThrow()
      expect(q('copie-cartacee-salvate')).toBeNull()
    })

    it('se lo stato della continuita non si legge resta il caricamento di sempre', () => {
      setup('OPERATOR')
      continuita.continuita.and.returnValue(throwError(() => new Error('500')))
      fixture.detectChanges()
      expect(q('copie-cartacee-titolo-modulo')?.textContent).toContain('Carica la copia cartacea')
    })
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
    const continuita = jasmine.createSpyObj<ContinuitaService>('ContinuitaService', [
      'continuita',
      'scansioniSalvate',
    ])
    continuita.continuita.and.returnValue(of({ periodoAperto: null, ultimiPeriodi: [] }))
    continuita.scansioniSalvate.and.returnValue(of([]))
    TestBed.configureTestingModule({
      imports: [RentriCopieCartaceeComponent, NoopAnimationsModule],
      providers: [
        provideRouter([]),
        { provide: ContinuitaService, useValue: continuita },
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
