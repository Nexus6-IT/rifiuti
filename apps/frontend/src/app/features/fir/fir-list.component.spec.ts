import { Signal, signal } from '@angular/core'
import { ComponentFixture, TestBed, fakeAsync, tick } from '@angular/core/testing'
import { HttpClientTestingModule } from '@angular/common/http/testing'
import { NoopAnimationsModule } from '@angular/platform-browser/animations'
import { provideRouter, ActivatedRoute, Router, convertToParamMap } from '@angular/router'
import { Subject, of, throwError } from 'rxjs'
import { FirListComponent } from './fir-list.component'
import { FirService } from './fir.service'
import { FIR, FIRStato } from '../../shared/models/fir.model'
import { RegistryService } from '../registry/registry.service'
import { ExportService } from '../../core/services/export.service'
import { RENTRISyncService } from './services/rentri-sync.service'
import { AuthService } from '../../core/services/auth.service'
import { MessageService, ConfirmationService } from 'primeng/api'
import { FeatureFlagsService } from '../../core/services/feature-flags.service'
import { AccessoRiepilogo, PeseService } from '../pese/pese.service'
import { RentriBlocchiService, RentriEmissionePossibile } from '../rentri/rentri-blocchi.service'

/** Spia di FirService con `inContinuita` (K10) gia' risolto a «no»: la lista lo chiede se il modulo rentri e' attivo. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function firServiceSpia(metodi: string[]): any {
  const spia = jasmine.createSpyObj('FirService', [...metodi, 'inContinuita'])
  spia.inContinuita.and.returnValue(of(false))
  return spia
}

/**
 * TDD per i due nuovi campi obbligatori RENTRI nel form "Nuovo FIR":
 * provenienza del rifiuto (URBANO/SPECIALE) e modalità di trasporto
 * della tratta principale (TERRESTRE/FERROVIARIA/MARITTIMA). Senza
 * questi due dati il contratto RENTRI rifiuta la trasmissione, quindi
 * devono bloccare la creazione lato form, non solo lato backend.
 */
describe('FirListComponent — campi RENTRI obbligatori (provenienza, tratta principale)', () => {
  let fixture: ComponentFixture<FirListComponent>
  let component: FirListComponent
  let firService: jasmine.SpyObj<FirService>
  let registryService: jasmine.SpyObj<RegistryService>

  beforeEach(() => {
    firService = firServiceSpia([
      'getFIRList',
      'createFIR',
      'emettiFIR',
      'presaInCarico',
      'confermaConsegna',
      'annullaFIR',
    ])
    firService.getFIRList.and.returnValue(of({ items: [], total: 0 }) as any)
    firService.createFIR.and.returnValue(of({}) as any)

    registryService = jasmine.createSpyObj('RegistryService', [
      'getProduttori',
      'getTrasportatori',
      'getDestinatari',
    ])
    registryService.getProduttori.and.returnValue(of({ items: [], total: 0 }) as any)
    registryService.getTrasportatori.and.returnValue(of({ items: [], total: 0 }) as any)
    registryService.getDestinatari.and.returnValue(of({ items: [], total: 0 }) as any)

    const authServiceStub = {
      currentUser: () => ({ id: 'u1', email: 'u@example.com', role: 'ADMIN' }),
    }

    TestBed.configureTestingModule({
      imports: [FirListComponent, NoopAnimationsModule, HttpClientTestingModule],
      providers: [
        { provide: FirService, useValue: firService },
        { provide: RegistryService, useValue: registryService },
        { provide: AuthService, useValue: authServiceStub },
        {
          provide: RENTRISyncService,
          useValue: jasmine.createSpyObj('RENTRISyncService', ['syncFIR', 'confermaLegame']),
        },
        provideRouter([]),
        MessageService,
        ConfirmationService,
        ExportService,
      ],
    })

    fixture = TestBed.createComponent(FirListComponent)
    component = fixture.componentInstance
    fixture.detectChanges()
  })

  function compilaCampiBaseObbligatori(): void {
    component.newFIR.produttoreId = 'p1'
    component.newFIR.trasportatoreId = 't1'
    component.newFIR.destinatarioId = 'd1'
    component.newFIR.rifiuto.cerCode = '150101'
    component.newFIR.rifiuto.quantita = 10
  }

  describe('esportazione dell elenco', () => {
    const fir = (n: number) => ({ id: `f${n}` }) as unknown as FIR
    const pagina = (items: FIR[], total: number, nonLeggibili = 0) =>
      of({ items, total, page: 1, limit: 100000, totalPages: 1, nonLeggibili }) as never
    let esporta: ExportService
    let messaggi: jasmine.Spy

    beforeEach(() => {
      esporta = TestBed.inject(ExportService)
      spyOn(esporta, 'exportFIRListToPDF')
      spyOn(esporta, 'exportFIRListToExcel')
      messaggi = spyOn((component as any).messageService, 'add')
      // A schermo c'e' solo la prima pagina.
      component.firList = [fir(1)]
      component.totalRecords = 3
    })

    it('chiede tutto l elenco col filtro di stato e lo esporta, non solo la pagina visibile', () => {
      component.selectedStato = 'EMESSO' as FIRStato
      firService.getFIRList.and.returnValue(pagina([fir(1), fir(2), fir(3)], 3))
      component.onFilterChange()
      component.firList = [fir(1)]
      component.exportToExcel()
      expect(firService.getFIRList.calls.mostRecent().args).toEqual([
        1,
        100000,
        'EMESSO' as FIRStato,
        undefined,
      ])
      expect(esporta.exportFIRListToExcel).toHaveBeenCalledWith([fir(1), fir(2), fir(3)])
      component.exportToPDF()
      expect(esporta.exportFIRListToPDF).toHaveBeenCalledWith([fir(1), fir(2), fir(3)])
      expect(component.firList).toEqual([fir(1)])
      expect(component.esportazioneInCorso).toBeFalse()
    })

    it('il testo di Cerca arriva al server, nell elenco a schermo e nell export', fakeAsync(() => {
      firService.getFIRList.and.returnValue(pagina([fir(1)], 1))
      component.searchText = '  000777 '

      component.onSearch()
      tick(300)
      expect(firService.getFIRList.calls.mostRecent().args[3]).toBe('000777')

      component.exportToExcel()
      expect(firService.getFIRList.calls.mostRecent().args[3]).toBe('000777')
    }))

    it('elenco non caricato: le righe di prima non si esportano, neanche dal menu già aperto', () => {
      const pulsante = () =>
        fixture.nativeElement.querySelector(
          '[data-guida="fir.esporta"] button'
        ) as HTMLButtonElement
      const riga = {
        ...fir(1),
        stato: 'BOZZA',
        rifiuto: { cerCode: '150101', quantita: 1, unitaMisura: 'kg' },
      } as FIR
      firService.getFIRList.and.returnValue(pagina([riga], 1))
      component.onFilterChange()
      fixture.detectChanges()
      expect(pulsante().disabled).toBeFalse()

      firService.getFIRList.and.returnValue(throwError(() => ({ status: 502 })))
      component.selectedStato = 'EMESSO' as FIRStato
      component.onFilterChange()
      fixture.detectChanges()
      expect(component.error).toBeTrue()
      expect(pulsante().disabled).toBeTrue()

      const richieste = firService.getFIRList.calls.count()
      component.exportToExcel()
      component.exportToPDF()
      component.error = false
      component.loading = true
      component.exportToExcel()
      expect(firService.getFIRList.calls.count()).toBe(richieste)
      expect(esporta.exportFIRListToExcel).not.toHaveBeenCalled()
    })

    it('testo ancora in digitazione: esporta l elenco che si vede, non quello che verra', fakeAsync(() => {
      firService.getFIRList.and.returnValue(pagina([fir(1)], 1))
      component.searchText = 'alfa'
      component.onSearch()
      tick(300)
      component.searchText = 'alfa be'
      component.onSearch()
      component.exportToExcel()
      expect(firService.getFIRList.calls.mostRecent().args[3]).toBe('alfa')
      tick(300)
      component.exportToExcel()
      expect(firService.getFIRList.calls.mostRecent().args[3]).toBe('alfa be')
    }))

    it('export con una ricerca: dei non leggibili dice che potrebbero non farne parte', fakeAsync(() => {
      firService.getFIRList.and.returnValue(pagina([fir(1)], 1, 2))
      component.searchText = 'alfa'
      component.onSearch()
      tick(300)
      component.exportToExcel()
      expect(messaggi.calls.mostRecent().args[0].detail).toContain(
        'non si sa se corrispondono alla ricerca'
      )
    }))

    it('la risposta di un testo superato non sovrascrive quella nuova', fakeAsync(() => {
      const vecchia = new Subject<never>()
      const nuova = new Subject<never>()
      firService.getFIRList.and.returnValues(vecchia, nuova)
      component.onSearch()
      tick(300)
      component.onSearch()
      tick(300)

      nuova.next({ items: [], total: 1 } as never)
      vecchia.next({ items: [], total: 9 } as never)

      expect(component.totalRecords).toBe(1)
    }))

    it('risposta incompleta: nessun file parziale, errore', () => {
      firService.getFIRList.and.returnValue(pagina([fir(1), fir(2)], 3))
      component.exportToExcel()
      expect(esporta.exportFIRListToExcel).not.toHaveBeenCalled()
      expect(messaggi.calls.mostRecent().args[0].severity).toBe('error')
    })

    it('formulari non leggibili: il file esce ma l avviso dice quanti mancano', () => {
      firService.getFIRList.and.returnValue(pagina([fir(1)], 1, 2))
      component.exportToPDF()
      expect(esporta.exportFIRListToPDF).toHaveBeenCalled()
      expect(messaggi.calls.mostRecent().args[0]).toEqual(
        jasmine.objectContaining({ severity: 'warn', detail: jasmine.stringContaining('2') })
      )
    })

    it('errore del server: nessun file, messaggio e pulsante di nuovo attivo', () => {
      firService.getFIRList.and.returnValue(throwError(() => new Error('giu')))
      component.exportToExcel()
      expect(esporta.exportFIRListToExcel).not.toHaveBeenCalled()
      expect(messaggi.calls.mostRecent().args[0].severity).toBe('error')
      expect(component.esportazioneInCorso).toBeFalse()
    })

    it('un secondo clic durante la richiesta non ne avvia un altra', () => {
      const risposta = new Subject<never>()
      firService.getFIRList.and.returnValue(risposta)
      firService.getFIRList.calls.reset()
      component.exportToExcel()
      component.exportToPDF()
      expect(firService.getFIRList).toHaveBeenCalledTimes(1)
    })
  })

  describe('elenco: apertura, ricerca ed esportazione', () => {
    // Il menu «Esporta» e' appeso al body: lasciato aperto, le sue voci finiscono negli altri spec.
    afterEach(() => document.body.querySelectorAll('.p-menu-overlay').forEach(e => e.remove()))

    const riga = {
      id: 'f9',
      numeroProgressivo: 'FIR-2026-000009',
      stato: 'EMESSO',
      rentriNumeroFir: 'MI-0001-000042',
      rifiuto: { cerCode: '150101', quantita: 1, unitaMisura: 'kg' },
    } as unknown as FIR
    const el = () => fixture.nativeElement as HTMLElement

    it('il numero del formulario apre il suo dettaglio', () => {
      component.firList = [riga]
      fixture.detectChanges()
      const link = el().querySelector<HTMLAnchorElement>('[data-testid="fir-apri-f9"]')!
      expect(link.getAttribute('href')).toBe('/fir/f9')
      expect(link.textContent!.trim()).toBe('FIR-2026-000009')
    })

    it('il testo cercato arriva al backend, anche nell esportazione', fakeAsync(() => {
      const campo = el().querySelector<HTMLInputElement>('#fir-search')!
      campo.value = ' 000009 '
      campo.dispatchEvent(new Event('input'))
      tick(300)
      expect(firService.getFIRList.calls.mostRecent().args).toEqual([1, 10, undefined, '000009'])
      component.exportToExcel()
      expect(firService.getFIRList.calls.mostRecent().args).toEqual([
        1,
        100000,
        undefined,
        '000009',
      ])
    }))

    it('una risposta in ritardo di una ricerca superata non sovrascrive l elenco', fakeAsync(() => {
      const lenta = new Subject<never>()
      firService.getFIRList.and.returnValue(lenta)
      component.onSearch()
      tick(300)
      firService.getFIRList.and.returnValue(of({ items: [riga], total: 1 }) as never)
      component.onSearch()
      tick(300)
      lenta.next({ items: [], total: 0 } as never)
      expect(component.firList).toEqual([riga])
    }))

    it('il pulsante «Esporta» apre il menu con i due formati', () => {
      component.firList = [riga]
      fixture.detectChanges()
      el().querySelector<HTMLButtonElement>('[data-guida="fir.esporta"] button')!.click()
      fixture.detectChanges()
      expect(document.body.querySelector('[role="menu"]')?.textContent).toContain('Esporta PDF')
      expect(document.body.querySelector('[role="menu"]')?.textContent).toContain('Esporta Excel')
    })
  })

  describe('ricerca e pagina corrente', () => {
    const riga = (n: number) => ({
      id: `f${n}`,
      stato: 'BOZZA',
      rifiuto: { cerCode: '150101', quantita: 1, unitaMisura: 'kg' },
    })
    const paginaAttiva = () =>
      (fixture.nativeElement as HTMLElement)
        .querySelector('.p-paginator-page.p-highlight')
        ?.textContent?.trim()

    function vaiAPagina3(): void {
      firService.getFIRList.and.returnValue(
        of({ items: Array.from({ length: 10 }, (_, i) => riga(i)), total: 40 }) as never
      )
      component.reload()
      fixture.detectChanges()
      const pagine = (fixture.nativeElement as HTMLElement).querySelectorAll<HTMLButtonElement>(
        '.p-paginator-page'
      )
      pagine[2].click()
      fixture.detectChanges()
      expect(paginaAttiva()).toBe('3')
    }

    it('una ricerca dalla pagina 3 riporta il paginatore alla prima', fakeAsync(() => {
      vaiAPagina3()

      component.searchText = 'alfa'
      component.onSearch()
      tick(300)
      fixture.detectChanges()

      expect(firService.getFIRList.calls.mostRecent().args[0]).toBe(1)
      expect(paginaAttiva()).toBe('1')
    }))

    it('anche il filtro di stato riporta il paginatore alla prima', fakeAsync(() => {
      vaiAPagina3()

      component.selectedStato = 'BOZZA' as FIRStato
      component.onFilterChange()
      fixture.detectChanges()

      expect(paginaAttiva()).toBe('1')
    }))

    it('piu’ tasti ravvicinati fanno una sola richiesta', fakeAsync(() => {
      firService.getFIRList.calls.reset()
      for (const testo of ['a', 'al', 'alf']) {
        component.searchText = testo
        component.onSearch()
        tick(100)
      }
      tick(300)

      expect(firService.getFIRList).toHaveBeenCalledTimes(1)
      expect(firService.getFIRList.calls.mostRecent().args[3]).toBe('alf')
    }))
  })

  it('non crea il FIR se manca la provenienza del rifiuto', () => {
    compilaCampiBaseObbligatori()
    component.newFIR.tipoTrattaPrincipale = 'TERRESTRE'
    // provenienza non impostata

    component.createFIR()

    expect(firService.createFIR).not.toHaveBeenCalled()
    expect(component.firErrors['provenienza']).toBeTruthy()
  })

  it('non crea il FIR se manca la modalità di trasporto della tratta principale', () => {
    compilaCampiBaseObbligatori()
    component.newFIR.provenienza = 'URBANO'
    // tipoTrattaPrincipale non impostato

    component.createFIR()

    expect(firService.createFIR).not.toHaveBeenCalled()
    expect(component.firErrors['tipoTrattaPrincipale']).toBeTruthy()
  })

  it('crea il FIR quando anche provenienza e tratta principale sono valorizzate', () => {
    compilaCampiBaseObbligatori()
    component.newFIR.provenienza = 'SPECIALE'
    component.newFIR.tipoTrattaPrincipale = 'FERROVIARIA'

    component.createFIR()

    expect(firService.createFIR).toHaveBeenCalled()
    const dto = firService.createFIR.calls.mostRecent().args[0]
    expect(dto.provenienza).toBe('SPECIALE')
    expect(dto.tipoTrattaPrincipale).toBe('FERROVIARIA')
  })

  describe('dati di viaggio (FIR in viaggio P2)', () => {
    function pronto(): void {
      compilaCampiBaseObbligatori()
      component.newFIR.provenienza = 'SPECIALE'
      component.newFIR.tipoTrattaPrincipale = 'TERRESTRE'
    }

    it('terrestre con conducente e targa: datiTrasporto ripulito nel DTO', () => {
      pronto()
      component.newFIR.datiTrasporto = {
        targaAutomezzo: ' AB123CD ',
        conducenteNome: ' Mario ',
        conducenteCognome: 'De Rossi',
        targaRimorchio: '',
        percorso: '',
      }

      component.createFIR()

      const dto = firService.createFIR.calls.mostRecent().args[0]
      expect(dto.datiTrasporto).toEqual({
        targaAutomezzo: 'AB123CD',
        conducenteNome: 'Mario',
        conducenteCognome: 'De Rossi',
        targaRimorchio: '',
        percorso: '',
      })
    })

    it('terrestre senza nessun dato di trasporto: il DTO non lo porta (creazione senza trasporto)', () => {
      pronto()
      component.createFIR()
      expect(firService.createFIR).toHaveBeenCalled()
      expect('datiTrasporto' in firService.createFIR.calls.mostRecent().args[0]).toBeFalse()
    })

    it('conducente senza cognome: non crea, errore leggibile sulla sezione trasporto', () => {
      pronto()
      component.newFIR.datiTrasporto = { targaAutomezzo: 'AB123CD', conducenteNome: 'Mario' }
      component.createFIR()
      expect(firService.createFIR).not.toHaveBeenCalled()
      expect(component.firErrors['datiTrasporto']).toContain('nome e cognome')
    })

    it('conducente completo ma senza nessuna targa: non crea', () => {
      pronto()
      component.newFIR.datiTrasporto = { conducenteNome: 'Mario', conducenteCognome: 'Rossi' }
      component.createFIR()
      expect(firService.createFIR).not.toHaveBeenCalled()
      expect(component.firErrors['datiTrasporto']).toContain('targa')
    })

    it('modalità non terrestre: i dati di trasporto non partono e non sono validati', () => {
      pronto()
      component.newFIR.tipoTrattaPrincipale = 'FERROVIARIA'
      component.newFIR.datiTrasporto = { conducenteNome: 'Mario' }
      component.createFIR()
      expect(firService.createFIR).toHaveBeenCalled()
      expect('datiTrasporto' in firService.createFIR.calls.mostRecent().args[0]).toBeFalse()
    })

    it('rinfusa: i colli non partono, nemmeno se compilati prima', () => {
      pronto()
      component.newFIR.rifiuto.numeroColli = 5
      component.newFIR.rifiuto.rinfusa = true
      component.onRinfusaCambiata()
      component.createFIR()
      const dto = firService.createFIR.calls.mostRecent().args[0]
      expect(dto.rifiuto.rinfusa).toBeTrue()
      expect(dto.rifiuto.numeroColli).toBeUndefined()
    })
  })

  it('non propone più "Gassoso" e "Misto" fra le opzioni di stato fisico', () => {
    const valori = component.statoFisicoOptions.map(o => o.value)
    expect(valori).not.toContain('Gassoso')
    expect(valori).not.toContain('Misto')
    expect(valori).toEqual(['Solido', 'Liquido', 'Fangoso', 'Polvere'])
  })
})

/**
 * Avviso PRIMA della compilazione (piano scorta -> emissione, Task 3): all'apertura del dialogo
 * "Nuovo FIR" si interroga `GET /rentri/emissione-possibile` e, se l'emissione consumera' un
 * numero vidimato e la scorta e' vuota o in esaurimento, lo si dice subito, non al salvataggio.
 * Il banner non compare quando l'emissione non consuma scorta (MANUALE, senza certificato), e la
 * chiamata non parte nemmeno senza il modulo `rentri` (403 per l'azienda TRIAL).
 */
describe('FirListComponent — avviso scorta vidimata nel dialogo "Nuovo FIR"', () => {
  let fixture: ComponentFixture<FirListComponent>
  let component: FirListComponent
  let rentriBlocchiService: jasmine.SpyObj<RentriBlocchiService>
  let moduloRentri: boolean

  const esito = (o: Partial<RentriEmissionePossibile> = {}): RentriEmissionePossibile => ({
    possibile: true,
    numeriDisponibili: 20,
    scortaRichiesta: true,
    inEsaurimento: false,
    soglia: null,
    ...o,
  })

  function avvio(): void {
    const firService = firServiceSpia([
      'getFIRList',
      'createFIR',
      'emettiFIR',
      'presaInCarico',
      'confermaConsegna',
      'annullaFIR',
    ])
    firService.getFIRList.and.returnValue(of({ items: [], total: 0 }))
    firService.createFIR.and.returnValue(of({}))

    const registryService = jasmine.createSpyObj('RegistryService', [
      'getProduttori',
      'getTrasportatori',
      'getDestinatari',
    ])
    registryService.getProduttori.and.returnValue(of({ items: [], total: 0 }))
    registryService.getTrasportatori.and.returnValue(of({ items: [], total: 0 }))
    registryService.getDestinatari.and.returnValue(of({ items: [], total: 0 }))

    const authServiceStub = {
      currentUser: () => ({ id: 'u1', email: 'u@example.com', role: 'ADMIN' }),
    }

    TestBed.configureTestingModule({
      imports: [FirListComponent, NoopAnimationsModule, HttpClientTestingModule],
      providers: [
        { provide: FirService, useValue: firService },
        { provide: RegistryService, useValue: registryService },
        { provide: AuthService, useValue: authServiceStub },
        { provide: RentriBlocchiService, useValue: rentriBlocchiService },
        { provide: FeatureFlagsService, useValue: { has: () => moduloRentri } },
        {
          provide: RENTRISyncService,
          useValue: jasmine.createSpyObj('RENTRISyncService', ['syncFIR', 'confermaLegame']),
        },
        provideRouter([]),
        MessageService,
        ConfirmationService,
        ExportService,
      ],
    })

    fixture = TestBed.createComponent(FirListComponent)
    component = fixture.componentInstance
    fixture.detectChanges()
  }

  const banner = (): HTMLElement | null =>
    (fixture.nativeElement as HTMLElement).querySelector('[data-testid="fir-create-avviso-scorta"]')

  beforeEach(() => {
    moduloRentri = true
    rentriBlocchiService = jasmine.createSpyObj<RentriBlocchiService>('RentriBlocchiService', [
      'emissionePossibile',
    ])
    rentriBlocchiService.emissionePossibile.and.returnValue(of(esito()))
  })

  it('interroga emissione-possibile all apertura del dialogo, non prima', () => {
    avvio()
    expect(rentriBlocchiService.emissionePossibile).not.toHaveBeenCalled()

    component.showCreateDialog()

    expect(rentriBlocchiService.emissionePossibile).toHaveBeenCalledTimes(1)
  })

  it('scorta vuota: il banner compare all apertura con il motivo del backend', () => {
    rentriBlocchiService.emissionePossibile.and.returnValue(
      of(esito({ possibile: false, numeriDisponibili: 0, motivo: 'Nessun numero FIR vidimato.' }))
    )
    avvio()

    component.showCreateDialog()
    fixture.detectChanges()

    expect(banner()?.textContent).toContain('Nessun numero FIR vidimato.')
  })

  it('scorta in esaurimento: il banner compare con quanti numeri restano', () => {
    rentriBlocchiService.emissionePossibile.and.returnValue(
      of(esito({ numeriDisponibili: 3, inEsaurimento: true, soglia: 10 }))
    )
    avvio()

    component.showCreateDialog()
    fixture.detectChanges()

    expect(banner()?.textContent).toContain('3')
    expect(banner()?.textContent).toContain('10')
  })

  it('scorta abbondante: nessun banner', () => {
    avvio()

    component.showCreateDialog()
    fixture.detectChanges()

    expect(banner()).toBeNull()
  })

  it('l emissione non consuma scorta (MANUALE): nessun banner anche con la scorta vuota', () => {
    rentriBlocchiService.emissionePossibile.and.returnValue(
      of(
        esito({
          scortaRichiesta: false,
          possibile: false,
          numeriDisponibili: 0,
          motivo: 'Nessuna unità locale RENTRI configurata.',
        })
      )
    )
    avvio()

    component.showCreateDialog()
    fixture.detectChanges()

    expect(banner()).toBeNull()
  })

  it('senza il modulo rentri la chiamata non parte (403 per l azienda TRIAL)', () => {
    moduloRentri = false
    avvio()

    component.showCreateDialog()

    expect(rentriBlocchiService.emissionePossibile).not.toHaveBeenCalled()
    expect(banner()).toBeNull()
  })

  it('errore del controllo: il form resta utilizzabile, nessun banner', () => {
    rentriBlocchiService.emissionePossibile.and.returnValue(throwError(() => new Error('rete')))
    avvio()

    component.showCreateDialog()
    fixture.detectChanges()

    expect(component.displayCreateDialog).toBeTrue()
    expect(banner()).toBeNull()
  })

  it('aprendo una bozza in modifica dopo "Nuovo" il banner precedente non resta', () => {
    rentriBlocchiService.emissionePossibile.and.returnValue(
      of(esito({ possibile: false, numeriDisponibili: 0, motivo: 'Scorta vuota.' }))
    )
    avvio()
    component.showCreateDialog()
    fixture.detectChanges()
    expect(banner()).not.toBeNull()

    const aperto = component.showEditDialog({
      id: 'f1',
      numeroProgressivo: null,
      anno: 2026,
      stato: FIRStato.BOZZA,
      versione: 3,
      modificabile: true,
      motivoNonModificabile: null,
      produttoreId: 'p',
      trasportatoreId: 't',
      destinatarioId: 'd',
      provenienza: 'SPECIALE',
      tipoTrattaPrincipale: 'TERRESTRE',
      rifiuto: { cerCode: '150101', quantita: 10, unitaMisura: 't' },
      createdAt: '2026-07-01T10:00:00.000Z',
    } as FIR)
    fixture.detectChanges()

    expect(aperto).toBeTrue()
    expect(banner()).toBeNull()
  })

  it('riaprendo il dialogo un avviso vecchio non resta: si riparte da zero', () => {
    rentriBlocchiService.emissionePossibile.and.returnValue(
      of(esito({ possibile: false, numeriDisponibili: 0, motivo: 'Scorta vuota.' }))
    )
    avvio()
    component.showCreateDialog()
    fixture.detectChanges()
    expect(banner()).not.toBeNull()

    rentriBlocchiService.emissionePossibile.and.returnValue(of(esito()))
    component.showCreateDialog()
    fixture.detectChanges()

    expect(banner()).toBeNull()
  })
})

/**
 * TDD Task 4 dello scadenzario: avvisare SUBITO quando l'operatore SCEGLIE
 * un trasportatore/destinatario con iscrizione/autorizzazione scaduta — non
 * scoprirlo al salvataggio del formulario già compilato come i concorrenti.
 *
 * Regola del piano da rispettare alla lettera: si AVVISA, non si IMPEDISCE.
 * La scadenza potrebbe essere un dato nostro non aggiornato: bloccare
 * l'emissione per un dato nostro sbagliato sarebbe peggio del problema che
 * si vuole risolvere.
 */
describe('FirListComponent — avviso di scadenza alla scelta della controparte', () => {
  let fixture: ComponentFixture<FirListComponent>
  let component: FirListComponent
  let firService: jasmine.SpyObj<FirService>

  const trasportatoreScaduto = {
    id: 't-scaduto',
    ragioneSociale: 'Trasporti Scaduti SRL',
    partitaIVA: '12345678903',
    sedeLegale: { via: 'Via Roma', civico: '1', cap: '00100', comune: 'Roma', provincia: 'RM' },
    numeroIscrizione: 'AL999',
    scadenzaIscrizione: '2020-01-01',
    iscrizioneScaduta: true,
    giorniAllaScadenza: -400,
    createdAt: '2020-01-01',
    updatedAt: '2020-01-01',
  }

  const destinatarioScaduto = {
    id: 'd-scaduto',
    ragioneSociale: 'Impianto Scaduto SRL',
    partitaIVA: '98765432103',
    sede: { via: 'Via Milano', civico: '2', cap: '20100', comune: 'Milano', provincia: 'MI' },
    numeroAutorizzazione: 'AUT-1',
    scadenzaAutorizzazione: '2020-01-01',
    autorizzazioneScaduta: true,
    giorniAllaScadenza: -400,
    createdAt: '2020-01-01',
    updatedAt: '2020-01-01',
  }

  const destinatarioOk = {
    id: 'd-ok',
    ragioneSociale: 'Impianto Regolare SRL',
    partitaIVA: '11122233346',
    sede: { via: 'Via Napoli', civico: '3', cap: '80100', comune: 'Napoli', provincia: 'NA' },
    numeroAutorizzazione: 'AUT-2',
    scadenzaAutorizzazione: '2099-01-01',
    autorizzazioneScaduta: false,
    giorniAllaScadenza: 9000,
    createdAt: '2020-01-01',
    updatedAt: '2020-01-01',
  }

  const destinatarioSenzaScadenza = {
    id: 'd-senza-dato',
    ragioneSociale: 'Impianto Senza Dato SRL',
    partitaIVA: '55566677781',
    sede: { via: 'Via Torino', civico: '4', cap: '10100', comune: 'Torino', provincia: 'TO' },
    numeroAutorizzazione: 'AUT-3',
    // scadenzaAutorizzazione assente: anagrafica non aggiornata, non va
    // trattata come scaduta né come "non scade mai".
    autorizzazioneScaduta: false,
    giorniAllaScadenza: null,
    createdAt: '2020-01-01',
    updatedAt: '2020-01-01',
  }

  beforeEach(() => {
    firService = firServiceSpia([
      'getFIRList',
      'createFIR',
      'emettiFIR',
      'presaInCarico',
      'confermaConsegna',
      'annullaFIR',
    ])
    firService.getFIRList.and.returnValue(of({ items: [], total: 0 }) as any)
    firService.createFIR.and.returnValue(of({}) as any)

    const registryService = jasmine.createSpyObj('RegistryService', [
      'getProduttori',
      'getTrasportatori',
      'getDestinatari',
    ])
    registryService.getProduttori.and.returnValue(of({ items: [], total: 0 }))
    registryService.getTrasportatori.and.returnValue(
      of({ items: [trasportatoreScaduto], total: 1 })
    )
    registryService.getDestinatari.and.returnValue(
      of({
        items: [destinatarioScaduto, destinatarioOk, destinatarioSenzaScadenza],
        total: 3,
      })
    )

    const authServiceStub = {
      currentUser: () => ({ id: 'u1', email: 'u@example.com', role: 'ADMIN' }),
    }

    TestBed.configureTestingModule({
      imports: [FirListComponent, NoopAnimationsModule, HttpClientTestingModule],
      providers: [
        { provide: FirService, useValue: firService },
        { provide: RegistryService, useValue: registryService },
        { provide: AuthService, useValue: authServiceStub },
        {
          provide: RENTRISyncService,
          useValue: jasmine.createSpyObj('RENTRISyncService', ['syncFIR', 'confermaLegame']),
        },
        provideRouter([]),
        MessageService,
        ConfirmationService,
        ExportService,
      ],
    })

    fixture = TestBed.createComponent(FirListComponent)
    component = fixture.componentInstance
    fixture.detectChanges()
  })

  it('mostra un avviso inline scegliendo un trasportatore con iscrizione scaduta', () => {
    component.showCreateDialog()
    component.newFIR.trasportatoreId = trasportatoreScaduto.id
    fixture.detectChanges()

    const html: HTMLElement = fixture.nativeElement
    const avviso = html.querySelector('[data-testid="fir-trasportatore-iscrizione-scaduta"]')
    expect(avviso).not.toBeNull()
  })

  it('mostra un avviso inline scegliendo un destinatario con autorizzazione scaduta', () => {
    component.showCreateDialog()
    component.newFIR.destinatarioId = destinatarioScaduto.id
    fixture.detectChanges()

    const html: HTMLElement = fixture.nativeElement
    const avviso = html.querySelector('[data-testid="fir-destinatario-autorizzazione-scaduta"]')
    expect(avviso).not.toBeNull()
  })

  it('non mostra alcun avviso per un destinatario con autorizzazione in regola', () => {
    component.showCreateDialog()
    component.newFIR.destinatarioId = destinatarioOk.id
    fixture.detectChanges()

    const html: HTMLElement = fixture.nativeElement
    expect(html.querySelector('[data-testid="fir-destinatario-autorizzazione-scaduta"]')).toBeNull()
  })

  it('non mostra alcun avviso quando la scadenza non è nota (dato assente, non va inventato uno stato)', () => {
    component.showCreateDialog()
    component.newFIR.destinatarioId = destinatarioSenzaScadenza.id
    fixture.detectChanges()

    const html: HTMLElement = fixture.nativeElement
    expect(html.querySelector('[data-testid="fir-destinatario-autorizzazione-scaduta"]')).toBeNull()
  })

  it('NON blocca la creazione del FIR: si avvisa, non si impedisce', () => {
    component.newFIR.produttoreId = 'p1'
    component.newFIR.trasportatoreId = trasportatoreScaduto.id
    component.newFIR.destinatarioId = destinatarioScaduto.id
    component.newFIR.rifiuto.cerCode = '150101'
    component.newFIR.rifiuto.quantita = 10
    component.newFIR.provenienza = 'URBANO'
    component.newFIR.tipoTrattaPrincipale = 'TERRESTRE'
    fixture.detectChanges()

    component.createFIR()

    expect(firService.createFIR).toHaveBeenCalled()
  })
})

/**
 * F2-7: la quantità verificata a destino non è più bloccata dalla tolleranza ±10%. Oltre soglia il
 * dialog avvisa (role="status") ma Conferma resta attivo; dopo il successo, se il backend
 * restituisce uno scostamento oltre soglia, il toast è di tipo "warn".
 */
describe('FirListComponent — dialog di consegna, quantità verificata e scostamento (F2-7)', () => {
  let fixture: ComponentFixture<FirListComponent>
  let component: FirListComponent
  let firService: jasmine.SpyObj<FirService>
  let messageService: MessageService

  const firInTransito = {
    id: 'fir-1',
    stato: 'IN_TRANSITO',
    rifiuto: { cerCode: '150101', quantita: 100, unitaMisura: 'kg' },
  } as any

  beforeEach(() => {
    firService = firServiceSpia(['getFIRList', 'confermaConsegna'])
    firService.getFIRList.and.returnValue(of({ items: [], total: 0 }) as any)
    const registry = jasmine.createSpyObj('RegistryService', [
      'getProduttori',
      'getTrasportatori',
      'getDestinatari',
    ])
    for (const m of ['getProduttori', 'getTrasportatori', 'getDestinatari']) {
      registry[m].and.returnValue(of({ items: [], total: 0 }))
    }

    TestBed.configureTestingModule({
      imports: [FirListComponent, NoopAnimationsModule, HttpClientTestingModule],
      providers: [
        { provide: FirService, useValue: firService },
        { provide: RegistryService, useValue: registry },
        {
          provide: AuthService,
          useValue: { currentUser: () => ({ id: 'u1', email: 'u@example.com', role: 'ADMIN' }) },
        },
        {
          provide: RENTRISyncService,
          useValue: jasmine.createSpyObj('RENTRISyncService', ['syncFIR', 'confermaLegame']),
        },
        provideRouter([]),
        MessageService,
        ConfirmationService,
        ExportService,
      ],
    })
    fixture = TestBed.createComponent(FirListComponent)
    component = fixture.componentInstance
    messageService = fixture.debugElement.injector.get(MessageService)
    fixture.detectChanges()
  })

  function apriDialog(peso: number): HTMLElement {
    component.showConsegnaDialog(firInTransito)
    component.pesoEffettivo = peso
    fixture.detectChanges()
    return document.body
  }

  it("etichetta il campo con l'unità del FIR e non con kg fisso", () => {
    component.showConsegnaDialog({
      ...firInTransito,
      rifiuto: { ...firInTransito.rifiuto, unitaMisura: 'litri' },
    })
    fixture.detectChanges()

    const label = document.body.querySelector('label[for="peso-effettivo"]')
    expect(label?.textContent).toContain('Quantità verificata a destino (litri)')
  })

  it('a +10% esatto non mostra alcun avviso', () => {
    const root = apriDialog(110)
    expect(root.querySelector('[data-testid="avviso-scostamento"]')).toBeNull()
  })

  it('oltre soglia mostra l\'avviso con role="status" e il testo previsto', () => {
    const root = apriDialog(110.01)
    const avviso = root.querySelector('[data-testid="avviso-scostamento"]')
    expect(avviso).toBeTruthy()
    expect(avviso?.getAttribute('role')).toBe('status')
    expect(avviso?.textContent).toContain('La quantità verificata differisce del +10')
    expect(avviso?.textContent).toContain('da quella dichiarata (100 kg)')
    expect(avviso?.textContent).toContain(
      'puoi confermare, lo scostamento resta registrato sul FIR.'
    )
  })

  it("l'avviso non blocca: consegnaFIR invia comunque la quantità", () => {
    firService.confermaConsegna.and.returnValue(of({ ...firInTransito, scostamentoPeso: null }))
    apriDialog(300)
    expect(component.avvisoScostamento).toBeTruthy()

    component.consegnaFIR()

    expect(firService.confermaConsegna).toHaveBeenCalledWith('fir-1', { pesoEffettivo: 300 })
  })

  it('toast "warn" se la risposta ha uno scostamento oltre soglia', () => {
    const add = spyOn(messageService, 'add').and.callThrough()
    firService.confermaConsegna.and.returnValue(
      of({
        ...firInTransito,
        scostamentoPeso: { differenza: 50, percentuale: 50, unita: 'kg', oltreSoglia: true },
      })
    )
    apriDialog(150)

    component.consegnaFIR()

    const toast = add.calls
      .allArgs()
      .map(a => a[0])
      .find(m => m.severity === 'warn')
    expect(toast).toBeTruthy()
    expect(toast?.detail).toContain('+50%')
    expect(add.calls.allArgs().some(a => a[0].severity === 'success')).toBeFalse()
  })

  it('toast "success" se lo scostamento è entro soglia', () => {
    const add = spyOn(messageService, 'add').and.callThrough()
    firService.confermaConsegna.and.returnValue(
      of({
        ...firInTransito,
        scostamentoPeso: { differenza: 5, percentuale: 5, unita: 'kg', oltreSoglia: false },
      })
    )
    apriDialog(105)

    component.consegnaFIR()

    expect(add.calls.allArgs().some(a => a[0].severity === 'success')).toBeTrue()
    expect(add.calls.allArgs().some(a => a[0].severity === 'warn')).toBeFalse()
  })
})

/** Conferma di consegna dal netto di un accesso di pesa (feature `pese`, Fase 4.8a). */
describe('FirListComponent — consegna dal netto di un accesso di pesa', () => {
  let fixture: ComponentFixture<FirListComponent>
  let component: FirListComponent
  let firService: jasmine.SpyObj<FirService>
  let pese: jasmine.SpyObj<PeseService>
  let messageService: MessageService
  let featurePese = true

  const firInTransito = {
    id: 'fir-1',
    stato: 'IN_TRANSITO',
    rifiuto: { cerCode: '150101', quantita: 15, unitaMisura: 'T' },
  } as any

  const riga = (id: string): AccessoRiepilogo => ({
    id,
    numero: 'ACC-' + id,
    stato: 'CHIUSO',
    verso: 'CARICO',
    modo: 'DOPPIA',
    targa: 'AB123CD',
    cerCode: '15 01 01',
    apertoIl: '2026-10-30T08:00:00.000Z',
    nettoKg: 16000,
    qualita: 'DUE_PESATE',
    manuale: false,
    rettificato: false,
    collegato: false,
  })

  const qd = (id: string) => document.body.querySelector<HTMLElement>(`[data-testid="${id}"]`)

  it('puoConfermareConsegna: solo in transito e non legato a RENTRI', () => {
    expect(component.puoConfermareConsegna(firInTransito)).toBeTrue()
    expect(
      component.puoConfermareConsegna({ ...firInTransito, rentriNumeroFir: 'FIR-RENTRI-1' })
    ).toBeFalse()
    expect(component.puoConfermareConsegna({ ...firInTransito, stato: 'EMESSO' })).toBeFalse()
  })

  function apri(fir = firInTransito) {
    component.showConsegnaDialog(fir)
    fixture.detectChanges()
  }
  function scegliAccesso() {
    qd('cda-interruttore')!.click()
    fixture.detectChanges()
    qd('cda-radio-a1')!.click()
    fixture.detectChanges()
  }
  const conferma = () => {
    const tutti = Array.from(
      document.body.querySelectorAll<HTMLButtonElement>('p-dialog button')
    ).filter(b => b.textContent?.includes('Conferma'))
    return tutti[tutti.length - 1]
  }

  beforeEach(() => {
    featurePese = true
    firService = firServiceSpia(['getFIRList', 'confermaConsegna'])
    firService.getFIRList.and.returnValue(of({ items: [], total: 0 }) as any)
    pese = jasmine.createSpyObj('PeseService', ['elencaAccessi', 'dettaglioAccesso'])
    pese.elencaAccessi.and.returnValue(
      of({
        righe: [riga('a1')],
        totale: 1,
        pagina: 1,
        puoOperare: true,
        puoRettificare: false,
      })
    )
    const registry = jasmine.createSpyObj('RegistryService', [
      'getProduttori',
      'getTrasportatori',
      'getDestinatari',
    ])
    for (const m of ['getProduttori', 'getTrasportatori', 'getDestinatari']) {
      registry[m].and.returnValue(of({ items: [], total: 0 }))
    }
    TestBed.configureTestingModule({
      imports: [FirListComponent, NoopAnimationsModule, HttpClientTestingModule],
      providers: [
        { provide: FirService, useValue: firService },
        { provide: PeseService, useValue: pese },
        {
          provide: FeatureFlagsService,
          useValue: { has: (k: string) => k === 'rentri' || (featurePese && k === 'pese') },
        },
        { provide: RegistryService, useValue: registry },
        {
          provide: AuthService,
          useValue: { currentUser: () => ({ id: 'u1', email: 'u@example.com', role: 'ADMIN' }) },
        },
        {
          provide: RENTRISyncService,
          useValue: jasmine.createSpyObj('RENTRISyncService', ['syncFIR', 'confermaLegame']),
        },
        provideRouter([]),
        MessageService,
        ConfirmationService,
        ExportService,
      ],
    })
    fixture = TestBed.createComponent(FirListComponent)
    component = fixture.componentInstance
    messageService = fixture.debugElement.injector.get(MessageService)
    fixture.detectChanges()
  })
  afterEach(() => fixture?.destroy())

  it('senza la feature pese il dialog resta quello di prima', () => {
    featurePese = false
    apri()
    expect(qd('cda-interruttore')).toBeNull()
    expect(document.body.querySelector('label[for="peso-effettivo"]')).not.toBeNull()
  })

  it('con la feature pese compare l interruttore e il campo del peso resta finché è spento', () => {
    apri()
    expect(qd('cda-interruttore')).not.toBeNull()
    expect(document.body.querySelector('label[for="peso-effettivo"]')).not.toBeNull()
  })

  it('con accesso: invia accessoId e non pesoEffettivo', () => {
    firService.confermaConsegna.and.returnValue(of({ ...firInTransito, scostamentoPeso: null }))
    apri()
    scegliAccesso()
    expect(document.body.querySelector('label[for="peso-effettivo"]')).toBeNull()
    conferma().click()
    expect(firService.confermaConsegna).toHaveBeenCalledOnceWith('fir-1', { accessoId: 'a1' })
  })

  it('con l interruttore acceso ma senza accesso scelto, Conferma è disabilitato', () => {
    apri()
    qd('cda-interruttore')!.click()
    fixture.detectChanges()
    expect(conferma().disabled).toBeTrue()
    conferma().click()
    expect(firService.confermaConsegna).not.toHaveBeenCalled()
  })

  it('FIR in M3: interruttore disabilitato con spiegazione', () => {
    apri({ ...firInTransito, rifiuto: { ...firInTransito.rifiuto, unitaMisura: 'M3' } })
    expect((qd('cda-interruttore') as HTMLInputElement).disabled).toBeTrue()
    expect(qd('cda-spiegazione')!.textContent).toContain('Il FIR è in M3')
  })

  const annulla = () =>
    Array.from(document.body.querySelectorAll<HTMLButtonElement>('p-dialog button')).find(b =>
      b.textContent?.includes('Annulla')
    )!
  const firM3 = () => ({
    ...firInTransito,
    id: 'fir-2',
    rifiuto: { ...firInTransito.rifiuto, unitaMisura: 'M3' },
  })

  it('riaperture consecutive (T, M3, T dopo Annulla): il figlio riparte vuoto e si invia ciò che si vede', () => {
    firService.confermaConsegna.and.returnValue(of({ ...firInTransito, scostamentoPeso: null }))
    apri()
    scegliAccesso()
    annulla().click()
    fixture.detectChanges()
    expect(qd('cda-interruttore')).toBeNull()

    apri(firM3())
    expect((qd('cda-interruttore') as HTMLInputElement).checked).toBeFalse()
    expect((qd('cda-interruttore') as HTMLInputElement).disabled).toBeTrue()
    expect(document.body.querySelector('label[for="peso-effettivo"]')).not.toBeNull()
    annulla().click()
    fixture.detectChanges()

    apri({ ...firInTransito, id: 'fir-3' })
    expect((qd('cda-interruttore') as HTMLInputElement).checked).toBeFalse()
    expect(document.body.querySelector('label[for="peso-effettivo"]')).not.toBeNull()
    conferma().click()
    expect(firService.confermaConsegna).toHaveBeenCalledOnceWith('fir-3', { pesoEffettivo: 15 })
  })

  it('dopo una consegna riuscita con accesso, la riapertura su un altro FIR parte da zero', () => {
    firService.confermaConsegna.and.returnValue(of({ ...firInTransito, scostamentoPeso: null }))
    apri()
    scegliAccesso()
    conferma().click()
    fixture.detectChanges()
    expect(firService.confermaConsegna).toHaveBeenCalledWith('fir-1', { accessoId: 'a1' })

    apri({ ...firInTransito, id: 'fir-4' })
    expect((qd('cda-interruttore') as HTMLInputElement).checked).toBeFalse()
    conferma().click()
    expect(firService.confermaConsegna.calls.mostRecent().args).toEqual([
      'fir-4',
      { pesoEffettivo: 15 },
    ])
  })

  it('campo manuale svuotato, interruttore acceso e accesso scelto: invia comunque l accessoId', () => {
    firService.confermaConsegna.and.returnValue(of({ ...firInTransito, scostamentoPeso: null }))
    apri()
    component.pesoEffettivo = 0
    scegliAccesso()
    conferma().click()
    expect(firService.confermaConsegna).toHaveBeenCalledOnceWith('fir-1', { accessoId: 'a1' })
  })

  it('un rifiuto del backend si mostra testuale e non chiude il dialog', () => {
    const add = spyOn(messageService, 'add').and.callThrough()
    firService.confermaConsegna.and.returnValue(
      throwError(() => ({
        status: 409,
        error: { message: "L'accesso è già collegato a un altro FIR." },
      }))
    )
    apri()
    scegliAccesso()
    conferma().click()
    const errore = add.calls
      .allArgs()
      .map(a => a[0])
      .find(m => m.severity === 'error')
    expect(errore?.detail).toBe("L'accesso è già collegato a un altro FIR.")
    expect(component.displayConsegnaDialog).toBeTrue()
  })
})

/**
 * Modifica delle bozze: pulsante per riga, dialog riusato e precompilato, invio con la versione,
 * gestione dei due 409 e apertura da `?modifica=<id>`.
 */
describe('FirListComponent — modifica delle bozze', () => {
  let fixture: ComponentFixture<FirListComponent>
  let component: FirListComponent
  let firService: jasmine.SpyObj<FirService>
  let messageService: MessageService
  let router: Router

  const bozza = (extra: Partial<FIR> = {}): FIR => ({
    id: 'f1',
    numeroProgressivo: null,
    anno: 2026,
    stato: FIRStato.BOZZA,
    versione: 3,
    modificabile: true,
    motivoNonModificabile: null,
    produttoreId: 'p1',
    trasportatoreId: 't1',
    destinatarioId: 'd1',
    provenienza: 'SPECIALE',
    tipoTrattaPrincipale: 'TERRESTRE',
    rifiuto: {
      cerCode: '150101',
      quantita: 10,
      unitaMisura: 't',
      descrizione: 'Imballaggi',
      categoria: 'URBANI',
      tipoOperazione: 'RECOVERY',
    },
    createdAt: '2026-07-01T10:00:00.000Z',
    ...extra,
  })

  function setup(
    opts: {
      role?: string
      modifica?: string
      nuovo?: string
      righe?: FIR[]
      auth?: { ruolo: Signal<string | undefined>; ignoto: Signal<boolean> }
    } = {}
  ) {
    firService = firServiceSpia([
      'getFIRList',
      'getFIRById',
      'createFIR',
      'modificaFIR',
      'emettiFIR',
      'presaInCarico',
      'confermaConsegna',
      'annullaFIR',
    ])
    const righe = opts.righe ?? [bozza()]
    firService.getFIRList.and.returnValue(
      of({ items: righe, total: righe.length, page: 1, limit: 10, totalPages: 1 }) as any
    )
    firService.getFIRById.and.callFake(id => of(righe.find(r => r.id === id) ?? bozza()))
    firService.modificaFIR.and.returnValue(of(bozza()))

    const registryService = jasmine.createSpyObj('RegistryService', [
      'getProduttori',
      'getTrasportatori',
      'getDestinatari',
    ])
    registryService.getProduttori.and.returnValue(of({ items: [], total: 0 }))
    registryService.getTrasportatori.and.returnValue(of({ items: [], total: 0 }))
    registryService.getDestinatari.and.returnValue(of({ items: [], total: 0 }))

    TestBed.configureTestingModule({
      imports: [FirListComponent, NoopAnimationsModule, HttpClientTestingModule],
      providers: [
        provideRouter([]),
        {
          provide: ActivatedRoute,
          useValue: {
            snapshot: {
              queryParamMap: convertToParamMap({
                ...(opts.modifica ? { modifica: opts.modifica } : {}),
                ...(opts.nuovo ? { nuovo: opts.nuovo } : {}),
              }),
            },
          },
        },
        { provide: FirService, useValue: firService },
        { provide: RegistryService, useValue: registryService },
        {
          provide: AuthService,
          useValue: {
            currentUser: () => ({
              id: 'u1',
              email: 'u@x.it',
              role: opts.auth ? opts.auth.ruolo() : (opts.role ?? 'ADMIN'),
            }),
            ruoloIgnoto: () => opts.auth?.ignoto() ?? false,
          },
        },
        {
          provide: RENTRISyncService,
          useValue: jasmine.createSpyObj('RENTRISyncService', ['syncFIR', 'confermaLegame']),
        },
        MessageService,
        ConfirmationService,
        ExportService,
      ],
    })
    messageService = TestBed.inject(MessageService)
    router = TestBed.inject(Router)
    spyOn(router, 'navigate').and.resolveTo(true)
    fixture = TestBed.createComponent(FirListComponent)
    component = fixture.componentInstance
    fixture.detectChanges()
  }

  const el = () => fixture.nativeElement as HTMLElement

  it('mostra «Modifica» solo sulle bozze modificabili e il motivo sul badge delle altre', () => {
    setup({
      righe: [
        bozza(),
        bozza({ id: 'f2', modificabile: false, motivoNonModificabile: 'LEGATO_RENTRI' }),
        bozza({
          id: 'f3',
          stato: FIRStato.EMESSO,
          modificabile: false,
          motivoNonModificabile: 'NON_BOZZA',
        }),
      ],
    })
    expect(el().querySelector('[data-testid="fir-modifica-f1"]')).toBeTruthy()
    expect(el().querySelector('[data-testid="fir-modifica-f2"]')).toBeNull()
    expect(el().querySelector('[data-testid="fir-modifica-f3"]')).toBeNull()
    expect(component.motivoNonModificabileRiga(component.firList[1])).toContain('RENTRI')
    expect(component.motivoNonModificabileRiga(component.firList[0])).toBeUndefined()
    expect(component.motivoNonModificabileRiga(component.firList[2])).toBeUndefined()
  })

  it('un VIEWER non vede le azioni sul ciclo di vita, che il server rifiuterebbe', () => {
    const riga = (id: string, stato: FIRStato) =>
      bozza({ id, stato, numeroProgressivo: id, modificabile: false, rentriNumeroFir: undefined })
    setup({
      role: 'VIEWER',
      righe: [
        riga('b', FIRStato.BOZZA),
        riga('e', FIRStato.EMESSO),
        riga('t', FIRStato.IN_TRANSITO),
      ],
    })
    const azioni = Array.from(el().querySelectorAll('.row-actions'))
    expect(azioni.length).toBe(3)
    for (const a of azioni) {
      expect(a.querySelector('button')).toBeNull()
      expect(a.textContent!.trim()).toBe('—')
    }
  })

  it('un VIEWER non vede «Modifica»', () => {
    setup({ role: 'VIEWER' })
    expect(el().querySelector('[data-testid="fir-modifica-f1"]')).toBeNull()
  })

  it('click su Modifica, cambio quantità, Salva: PUT con la versione e senza i campi esclusi', () => {
    setup()
    ;(el().querySelector('[data-testid="fir-modifica-f1"] button') as HTMLButtonElement).click()
    fixture.detectChanges()

    expect(firService.getFIRById).toHaveBeenCalledWith('f1')
    expect(component.displayCreateDialog).toBeTrue()
    expect(document.body.textContent).toContain('Modifica bozza FIR')
    expect(component.newFIR.rifiuto.cerCode).toBe('150101')
    expect(component.newFIR.rifiuto.unitaMisura).toBe('t')

    const qta = document.querySelector('#new-qta') as HTMLInputElement
    expect(qta).toBeTruthy()
    qta.focus()
    qta.value = '20'
    qta.dispatchEvent(new Event('input', { bubbles: true }))
    qta.dispatchEvent(new Event('blur', { bubbles: true }))
    fixture.detectChanges()

    const salva = document.querySelector(
      '[data-testid="fir-dialog-salva"] button'
    ) as HTMLButtonElement
    expect(salva.textContent).toContain('Salva modifiche')
    salva.click()
    fixture.detectChanges()

    expect(firService.createFIR).not.toHaveBeenCalled()
    expect(firService.modificaFIR).toHaveBeenCalledTimes(1)
    const [id, dto] = firService.modificaFIR.calls.mostRecent().args
    expect(id).toBe('f1')
    expect(dto.versione).toBe(3)
    expect(dto.rifiuto.quantita).toBe(20)
    expect(dto.rifiuto.unitaMisura).toBe('t')
    const rifiuto = dto.rifiuto as Record<string, unknown>
    expect('descrizione' in rifiuto).toBeFalse()
    expect('categoria' in rifiuto).toBeFalse()
    expect('tipoOperazione' in rifiuto).toBeFalse()
    expect(component.displayCreateDialog).toBeFalse()
    expect(component.firInModifica).toBeNull()
  })

  it('409 FIR_MODIFICATO_NEL_FRATTEMPO: avviso, rilettura e form aggiornato con la versione nuova', () => {
    setup()
    const add = spyOn(messageService, 'add')
    component.apriModifica(component.firList[0])
    firService.modificaFIR.and.returnValue(
      throwError(() => ({
        status: 409,
        error: { error: 'FIR_MODIFICATO_NEL_FRATTEMPO', message: 'Il FIR è cambiato.' },
      }))
    )
    firService.getFIRById.and.returnValue(
      of(bozza({ versione: 4, rifiuto: { cerCode: '150101', quantita: 99, unitaMisura: 't' } }))
    )

    component.salvaFIR()

    expect(firService.getFIRById).toHaveBeenCalledTimes(2)
    expect(component.firInModifica).toEqual({ id: 'f1', versione: 4 })
    expect(component.newFIR.rifiuto.quantita).toBe(99)
    expect(component.displayCreateDialog).toBeTrue()
    expect(component.saving).toBeFalse()
    expect(add).toHaveBeenCalledWith(
      jasmine.objectContaining({
        severity: 'warn',
        detail: jasmine.stringContaining('ripeti la modifica'),
      })
    )
  })

  it('409 FIR_NON_MODIFICABILE: messaggio, dialog chiuso e lista ricaricata', () => {
    setup()
    const add = spyOn(messageService, 'add')
    component.apriModifica(component.firList[0])
    firService.getFIRList.calls.reset()
    firService.modificaFIR.and.returnValue(
      throwError(() => ({
        status: 409,
        error: { error: 'FIR_NON_MODIFICABILE', message: 'Il FIR porta già una firma.' },
      }))
    )

    component.salvaFIR()

    expect(component.displayCreateDialog).toBeFalse()
    expect(component.firInModifica).toBeNull()
    expect(firService.getFIRList).toHaveBeenCalled()
    expect(add).toHaveBeenCalledWith(
      jasmine.objectContaining({ severity: 'error', detail: 'Il FIR porta già una firma.' })
    )
  })

  it('apre la modifica dal parametro ?modifica= (FIR letto dal backend) e lo toglie dall’URL', () => {
    setup({ modifica: 'f1', righe: [bozza()] })

    expect(firService.getFIRById).toHaveBeenCalledWith('f1')
    expect(component.displayCreateDialog).toBeTrue()
    expect(component.firInModifica).toEqual({ id: 'f1', versione: 3 })
    expect(router.navigate).toHaveBeenCalledWith([], {
      queryParams: { modifica: null },
      queryParamsHandling: 'merge',
      replaceUrl: true,
    })
  })

  describe('?modifica= col ruolo in ritardo', () => {
    const ruolo = signal<string | undefined>(undefined)
    const ignoto = signal(true)
    const apri = (): jasmine.Spy => {
      ruolo.set(undefined)
      ignoto.set(true)
      setup({ modifica: 'f1', auth: { ruolo, ignoto } })
      return spyOn(messageService, 'add')
    }
    const arriva = (r: string | undefined): void => {
      ruolo.set(r)
      ignoto.set(false)
      fixture.detectChanges()
    }

    it('finché non si conosce non dice «non consentita» e tiene il parametro; poi apre', () => {
      const add = apri()
      expect(add).not.toHaveBeenCalled()
      expect(component.displayCreateDialog).toBeFalse()
      expect(router.navigate).not.toHaveBeenCalled()

      arriva('OPERATOR')
      expect(component.firInModifica).toEqual({ id: 'f1', versione: 3 })
      expect(add).not.toHaveBeenCalled()
      expect(router.navigate).toHaveBeenCalledTimes(1)
    })

    for (const r of ['VIEWER', undefined]) {
      it(`arrivato ${r ?? 'senza ruolo in questa azienda'}: lo dice una volta`, () => {
        const add = apri()
        arriva(r)
        expect(add).toHaveBeenCalledOnceWith(
          jasmine.objectContaining({ summary: 'Modifica non consentita' })
        )
        expect(component.displayCreateDialog).toBeFalse()
      })
    }
  })

  it('con ?nuovo=1 apre il dialog «Nuovo FIR» e toglie il parametro dall’URL', () => {
    setup({ nuovo: '1' })

    expect(component.displayCreateDialog).toBeTrue()
    expect(component.firInModifica).toBeNull()
    expect(router.navigate).toHaveBeenCalledWith([], {
      queryParams: { nuovo: null },
      queryParamsHandling: 'merge',
      replaceUrl: true,
    })
  })

  it('con ?nuovo=1 un VIEWER non apre il dialog, ma il parametro sparisce comunque', () => {
    setup({ nuovo: '1', role: 'VIEWER' })

    expect(component.displayCreateDialog).toBeFalse()
    expect(router.navigate).toHaveBeenCalledWith([], {
      queryParams: { nuovo: null },
      queryParamsHandling: 'merge',
      replaceUrl: true,
    })
  })

  it('senza ?nuovo il dialog resta chiuso e l’URL non si tocca', () => {
    setup()

    expect(component.displayCreateDialog).toBeFalse()
    expect(router.navigate).not.toHaveBeenCalled()
  })

  it('dal parametro ?modifica= su una bozza non modificabile avvisa e non apre il dialog', () => {
    setup({
      modifica: 'f1',
      righe: [bozza({ modificabile: false, motivoNonModificabile: 'FIRMATO' })],
    })
    expect(component.displayCreateDialog).toBeFalse()
  })

  it('non apre la modifica se il FIR ha tratte senza trasportatore mappabile', () => {
    setup()
    const add = spyOn(messageService, 'add')
    const aperto = component.showEditDialog(
      bozza({ trasportatoriAggiuntivi: [{ tipoTratta: 'MARITTIMA', ordine: 1 }] })
    )
    expect(aperto).toBeFalse()
    expect(component.displayCreateDialog).toBeFalse()
    expect(component.firInModifica).toBeNull()
    expect(add).toHaveBeenCalledWith(
      jasmine.objectContaining({ severity: 'error', detail: jasmine.stringContaining('tratte') })
    )
  })

  it('non apre la modifica se la versione non è un numero', () => {
    setup()
    const add = spyOn(messageService, 'add')
    const aperto = component.showEditDialog(bozza({ versione: undefined }))
    expect(aperto).toBeFalse()
    expect(component.displayCreateDialog).toBeFalse()
    expect(component.firInModifica).toBeNull()
    expect(add).toHaveBeenCalledWith(
      jasmine.objectContaining({ severity: 'error', detail: jasmine.stringContaining('Versione') })
    )
  })

  it('la creazione resta com’era: Nuovo FIR chiama createFIR', () => {
    setup()
    component.showCreateDialog()
    component.newFIR.produttoreId = 'p1'
    component.newFIR.trasportatoreId = 't1'
    component.newFIR.destinatarioId = 'd1'
    component.newFIR.rifiuto.cerCode = '150101'
    component.newFIR.rifiuto.quantita = 1
    component.newFIR.provenienza = 'URBANO'
    component.newFIR.tipoTrattaPrincipale = 'TERRESTRE'
    firService.createFIR.and.returnValue(of({} as FIR))
    component.salvaFIR()
    expect(firService.createFIR).toHaveBeenCalled()
    expect(firService.modificaFIR).not.toHaveBeenCalled()
  })
})

/**
 * F2-10: scelta della sede delle parti nel dialog del FIR e identificativo fiscale nelle tendine.
 * La tendina della sede compare solo se la ditta ha più sedi; il DTO porta la sede solo se
 * l'utente l'ha cambiata rispetto al valore iniziale (I4).
 */
describe('FirListComponent — sede delle parti e codice fiscale (F2-10)', () => {
  let fixture: ComponentFixture<FirListComponent>
  let component: FirListComponent
  let firService: jasmine.SpyObj<FirService>
  let registryService: jasmine.SpyObj<RegistryService>

  const sede = (id: string, via: string, extra: Record<string, unknown> = {}) => ({
    id,
    denominazione: null,
    via,
    civico: '1',
    cap: '20100',
    citta: 'Milano',
    provincia: 'MI',
    referente: null,
    email: null,
    telefono: null,
    pec: null,
    principale: false,
    attiva: true,
    ...extra,
  })
  const dittaMulti = {
    id: 'ditta-multi',
    ragioneSociale: 'Acme SRL',
    partitaIva: '12345678903',
    codiceFiscale: null,
    partitaIvaDaVerificare: false,
    privato: false,
    sedi: [
      sede('s1', 'Via Uno', { principale: true }),
      sede('s2', 'Via Due'),
      sede('s3', 'Via Tre', { attiva: false }),
    ],
    ruoli: {},
  }
  const dittaSingola = { ...dittaMulti, id: 'ditta-singola', sedi: [sede('u1', 'Via Sola')] }

  const prodMulti = {
    id: 'p-multi',
    ragioneSociale: 'Acme SRL',
    partitaIVA: '12345678903',
    dittaId: 'ditta-multi',
    sedeId: 's1',
    numeroSedi: 3,
  }
  const prodSingolo = {
    id: 'p-singolo',
    ragioneSociale: 'Beta SRL',
    partitaIVA: '09876543217',
    dittaId: 'ditta-singola',
    sedeId: 'u1',
    numeroSedi: 1,
  }
  const prodPrivato = {
    id: 'p-privato',
    ragioneSociale: 'Rossi Mario',
    partitaIVA: null,
    codiceFiscale: 'RSSMRA80A01H501U',
  }
  const destMulti = {
    id: 'd-multi',
    ragioneSociale: 'Impianto SRL',
    partitaIVA: '12345678903',
    dittaId: 'ditta-multi',
    sedeId: 's2',
    numeroSedi: 3,
  }

  const bozza = (extra: Partial<FIR> = {}): FIR => ({
    id: 'f1',
    numeroProgressivo: null,
    anno: 2026,
    stato: FIRStato.BOZZA,
    versione: 3,
    modificabile: true,
    motivoNonModificabile: null,
    produttoreId: 'p-multi',
    trasportatoreId: 't1',
    destinatarioId: 'd-multi',
    provenienza: 'SPECIALE',
    tipoTrattaPrincipale: 'TERRESTRE',
    rifiuto: { cerCode: '150101', quantita: 10, unitaMisura: 't' },
    createdAt: '2026-07-01T10:00:00.000Z',
    ...extra,
  })

  function setup(fir?: FIR) {
    firService = firServiceSpia(['getFIRList', 'getFIRById', 'createFIR', 'modificaFIR'])
    firService.getFIRList.and.returnValue(
      of({ items: [], total: 0, page: 1, limit: 10, totalPages: 1 }) as any
    )
    firService.createFIR.and.returnValue(of({}) as any)
    firService.modificaFIR.and.returnValue(of(bozza()))
    registryService = jasmine.createSpyObj('RegistryService', [
      'getProduttori',
      'getTrasportatori',
      'getDestinatari',
      'getDitta',
    ])
    registryService.getProduttori.and.returnValue(
      of({ items: [prodMulti, prodSingolo, prodPrivato], total: 3 }) as any
    )
    registryService.getTrasportatori.and.returnValue(
      of({
        items: [
          { id: 't1', ragioneSociale: 'Trasporti SRL', partitaIVA: '22345678902' },
          {
            id: 't-priv',
            ragioneSociale: 'Verdi Luca',
            partitaIVA: null,
            codiceFiscale: 'VRDLCU80A01H501X',
          },
        ],
        total: 2,
      }) as any
    )
    registryService.getDestinatari.and.returnValue(of({ items: [destMulti], total: 1 }) as any)
    registryService.getDitta.and.callFake(
      (id: string) => of(id === 'ditta-multi' ? dittaMulti : dittaSingola) as any
    )

    TestBed.configureTestingModule({
      imports: [FirListComponent, NoopAnimationsModule, HttpClientTestingModule],
      providers: [
        { provide: FirService, useValue: firService },
        { provide: RegistryService, useValue: registryService },
        {
          provide: AuthService,
          useValue: { currentUser: () => ({ id: 'u1', email: 'u@x.it', role: 'ADMIN' }) },
        },
        {
          provide: RENTRISyncService,
          useValue: jasmine.createSpyObj('RENTRISyncService', ['syncFIR', 'confermaLegame']),
        },
        provideRouter([]),
        MessageService,
        ConfirmationService,
        ExportService,
      ],
    })
    fixture = TestBed.createComponent(FirListComponent)
    component = fixture.componentInstance
    fixture.detectChanges()
    if (fir) {
      component.showEditDialog(fir)
    } else {
      component.showCreateDialog()
    }
    fixture.detectChanges()
  }

  /** Apre la tendina con un click reale e sceglie la voce che contiene `testo`. */
  function scegli(inputId: string, testo: string): void {
    const radice = document
      .querySelector('#' + inputId)!
      .closest('p-dropdown')!
      .querySelector('.p-dropdown') as HTMLElement
    radice.click()
    fixture.detectChanges()
    const voce = Array.from(document.querySelectorAll('li.p-dropdown-item'))
      .filter(li => (li.textContent ?? '').includes(testo))
      .pop() as HTMLElement
    expect(voce).withContext(`voce «${testo}» in ${inputId}`).toBeTruthy()
    voce.click()
    fixture.detectChanges()
  }

  const sedeProduttore = () => document.querySelector('[data-testid="fir-sede-produttore"]')
  const salva = () =>
    (document.querySelector('[data-testid="fir-dialog-salva"] button') as HTMLButtonElement).click()

  function compilaResto(): void {
    component.newFIR.trasportatoreId = 't1'
    component.newFIR.destinatarioId = 'd-multi'
    component.newFIR.rifiuto.cerCode = '150101'
    component.newFIR.rifiuto.quantita = 10
    component.newFIR.provenienza = 'SPECIALE'
    component.newFIR.tipoTrattaPrincipale = 'TERRESTRE'
    fixture.detectChanges()
  }

  it('con una sola sede attiva non compare la tendina “Sede del produttore”', () => {
    setup()
    scegli('new-produttore', 'Beta SRL')

    expect(registryService.getDitta).toHaveBeenCalledWith('ditta-singola')
    expect(sedeProduttore()).toBeNull()
  })

  it('con più sedi compare “Sede del produttore” preimpostata sulla predefinita del ruolo', () => {
    setup()
    scegli('new-produttore', 'Acme SRL')

    expect(sedeProduttore()).toBeTruthy()
    expect(sedeProduttore()!.textContent).toContain('Sede del produttore')
    expect(component.newFIR.produttoreSedeId).toBe('s1')
    // la sede non attiva non si propone
    expect(component.sediProduttore().map(s => s.id)).toEqual(['s1', 's2'])
  })

  it('compare “Sede del destinatario” per un destinatario con più sedi, preimpostata sulla sua sede predefinita', () => {
    setup()
    scegli('new-destinatario', 'Impianto SRL')

    expect(document.querySelector('[data-testid="fir-sede-destinatario"]')).toBeTruthy()
    expect(component.newFIR.destinatarioSedeId).toBe('s2')
  })

  it('getDitta una sola volta per ditta, anche se il produttore viene riscelto', () => {
    setup()
    scegli('new-produttore', 'Acme SRL')
    scegli('new-produttore', 'Beta SRL')
    scegli('new-produttore', 'Acme SRL')

    const chiamate = registryService.getDitta.calls
      .allArgs()
      .filter(a => a[0] === 'ditta-multi').length
    expect(chiamate).toBe(1)
  })

  it('creazione: la sede NON è nel DTO se l’utente non la cambia', () => {
    setup()
    scegli('new-produttore', 'Acme SRL')
    compilaResto()
    salva()

    expect(firService.createFIR).toHaveBeenCalledTimes(1)
    const dto = firService.createFIR.calls.mostRecent().args[0]
    expect(dto.produttoreId).toBe('p-multi')
    expect('produttoreSedeId' in dto).toBeFalse()
    expect('destinatarioSedeId' in dto).toBeFalse()
  })

  it('creazione: la sede è nel DTO se l’utente la cambia dalla tendina', () => {
    setup()
    scegli('new-produttore', 'Acme SRL')
    scegli('new-produttore-sede', 'Via Due')
    compilaResto()
    salva()

    const dto = firService.createFIR.calls.mostRecent().args[0]
    expect(dto.produttoreSedeId).toBe('s2')
    expect('destinatarioSedeId' in dto).toBeFalse()
  })

  it('creazione: tornare alla sede iniziale la toglie dal DTO', () => {
    setup()
    scegli('new-produttore', 'Acme SRL')
    scegli('new-produttore-sede', 'Via Due')
    scegli('new-produttore-sede', 'Via Uno')
    compilaResto()
    salva()

    expect('produttoreSedeId' in firService.createFIR.calls.mostRecent().args[0]).toBeFalse()
  })

  it('modifica: tendina preimpostata sulla sede del FIR; salvando senza toccarla il DTO non la porta', () => {
    setup(
      bozza({
        produttore: { ragioneSociale: 'Acme SRL', partitaIva: '12345678903', sedeId: 's2' },
      })
    )

    expect(sedeProduttore()).toBeTruthy()
    expect(component.newFIR.produttoreSedeId).toBe('s2')
    salva()

    const [id, dto] = firService.modificaFIR.calls.mostRecent().args
    expect(id).toBe('f1')
    expect('produttoreSedeId' in dto).toBeFalse()
    expect('destinatarioSedeId' in dto).toBeFalse()
  })

  it('modifica di un FIR precedente (sede NULL): mostra la predefinita e non la scrive', () => {
    setup(bozza({ produttore: { ragioneSociale: 'Acme SRL', partitaIva: '12345678903' } }))

    expect(component.newFIR.produttoreSedeId).toBe('s1')
    salva()

    expect('produttoreSedeId' in firService.modificaFIR.calls.mostRecent().args[1]).toBeFalse()
  })

  it('modifica: cambiando la sede il DTO la porta', () => {
    setup(
      bozza({
        produttore: { ragioneSociale: 'Acme SRL', partitaIva: '12345678903', sedeId: 's2' },
      })
    )
    scegli('new-produttore-sede', 'Via Uno')
    salva()

    expect(firService.modificaFIR.calls.mostRecent().args[1].produttoreSedeId).toBe('s1')
  })

  it('le tendine mostrano “C.F. …” per un privato e mai “P.IVA null”', () => {
    setup()
    const radice = document
      .querySelector('#new-produttore')!
      .closest('p-dropdown')!
      .querySelector('.p-dropdown') as HTMLElement
    radice.click()
    fixture.detectChanges()
    const testo = Array.from(document.querySelectorAll('li.p-dropdown-item'))
      .map(li => li.textContent ?? '')
      .join('|')

    expect(testo).toContain('C.F. RSSMRA80A01H501U')
    expect(testo).toContain('P.IVA 12345678903')
    expect(testo).not.toContain('null')
    expect(testo).not.toContain('P.IVA RSSMRA')
  })

  it('anche la tendina del trasportatore mostra “C.F. …” per chi non ha la P.IVA', () => {
    setup()
    const radice = document
      .querySelector('#new-trasportatore')!
      .closest('p-dropdown')!
      .querySelector('.p-dropdown') as HTMLElement
    radice.click()
    fixture.detectChanges()
    const testo = Array.from(document.querySelectorAll('li.p-dropdown-item'))
      .map(li => li.textContent ?? '')
      .join('|')

    expect(testo).toContain('C.F. VRDLCU80A01H501X')
    expect(testo).not.toContain('null')
  })
})

describe('FirListComponent — Esc nel sub-dialog anagrafica', () => {
  let fixture: ComponentFixture<FirListComponent>
  let component: FirListComponent

  beforeEach(() => {
    const firService = firServiceSpia(['getFIRList'])
    firService.getFIRList.and.returnValue(of({ items: [], total: 0 }))
    const registryService = jasmine.createSpyObj('RegistryService', [
      'getProduttori',
      'getTrasportatori',
      'getDestinatari',
    ])
    registryService.getProduttori.and.returnValue(of({ items: [], total: 0 }))
    registryService.getTrasportatori.and.returnValue(of({ items: [], total: 0 }))
    registryService.getDestinatari.and.returnValue(of({ items: [], total: 0 }))
    TestBed.configureTestingModule({
      imports: [FirListComponent, NoopAnimationsModule, HttpClientTestingModule],
      providers: [
        { provide: FirService, useValue: firService },
        { provide: RegistryService, useValue: registryService },
        {
          provide: AuthService,
          useValue: { currentUser: () => ({ id: 'u1', email: 'u@e.it', role: 'ADMIN' }) },
        },
        {
          provide: RentriBlocchiService,
          useValue: jasmine.createSpyObj('RentriBlocchiService', ['emissionePossibile']),
        },
        {
          provide: RENTRISyncService,
          useValue: jasmine.createSpyObj('RENTRISyncService', ['syncFIR', 'confermaLegame']),
        },
        provideRouter([]),
        MessageService,
        ConfirmationService,
        ExportService,
      ],
    })
    fixture = TestBed.createComponent(FirListComponent)
    component = fixture.componentInstance
    fixture.detectChanges()
  })

  afterEach(() => {
    fixture.destroy()
    document.body.querySelectorAll('.p-dialog-mask').forEach(e => e.remove())
  })

  it('Esc chiude solo il sub-dialog: il dialog "Nuovo FIR" resta aperto', async () => {
    component.showCreateDialog()
    fixture.detectChanges()
    component.openAnagraficaDialog('produttore', 'create')
    fixture.detectChanges()
    await fixture.whenStable()

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    fixture.detectChanges()

    expect(component.showAnagraficaDialog).toBeFalse()
    expect(component.displayCreateDialog).toBeTrue()
  })
})

/** Colonna RENTRI per una bozza legata: solo il numero ufficiale, senza stato di sync. */
describe('FirListComponent — numero RENTRI di una bozza legata', () => {
  const bozza = (extra: Partial<FIR> = {}): FIR =>
    ({
      id: 'f1',
      numeroProgressivo: null,
      anno: 2026,
      stato: FIRStato.BOZZA,
      versione: 1,
      modificabile: true,
      motivoNonModificabile: null,
      produttoreId: 'p1',
      trasportatoreId: 't1',
      destinatarioId: 'd1',
      provenienza: 'SPECIALE',
      tipoTrattaPrincipale: 'TERRESTRE',
      rifiuto: {
        cerCode: '150101',
        quantita: 10,
        unitaMisura: 't',
        descrizione: 'Imballaggi',
        categoria: 'URBANI',
        tipoOperazione: 'RECOVERY',
      },
      createdAt: '2026-07-01T10:00:00.000Z',
      ...extra,
    }) as FIR

  function setup(righe: FIR[]): HTMLElement {
    const firService = firServiceSpia(['getFIRList', 'getFIRById'])
    firService.getFIRList.and.returnValue(
      of({ items: righe, total: righe.length, page: 1, limit: 10, totalPages: 1 }) as any
    )
    const registryService = jasmine.createSpyObj('RegistryService', [
      'getProduttori',
      'getTrasportatori',
      'getDestinatari',
    ])
    registryService.getProduttori.and.returnValue(of({ items: [], total: 0 }))
    registryService.getTrasportatori.and.returnValue(of({ items: [], total: 0 }))
    registryService.getDestinatari.and.returnValue(of({ items: [], total: 0 }))
    TestBed.configureTestingModule({
      imports: [FirListComponent, NoopAnimationsModule, HttpClientTestingModule],
      providers: [
        provideRouter([]),
        {
          provide: ActivatedRoute,
          useValue: { snapshot: { queryParamMap: convertToParamMap({}) } },
        },
        { provide: FirService, useValue: firService },
        { provide: RegistryService, useValue: registryService },
        {
          provide: AuthService,
          useValue: { currentUser: () => ({ id: 'u1', email: 'u@x.it', role: 'ADMIN' }) },
        },
        { provide: FeatureFlagsService, useValue: { has: () => true } },
        {
          provide: RentriBlocchiService,
          useValue: jasmine.createSpyObj('RentriBlocchiService', ['emissionePossibile']),
        },
        {
          provide: RENTRISyncService,
          useValue: jasmine.createSpyObj('RENTRISyncService', ['syncFIR', 'confermaLegame']),
        },
        MessageService,
        ConfirmationService,
        ExportService,
      ],
    })
    const fixture = TestBed.createComponent(FirListComponent)
    fixture.detectChanges()
    return fixture.nativeElement as HTMLElement
  }

  it('una bozza legata mostra il numero ufficiale e nessun badge di sync', () => {
    const el = setup([bozza({ rentriNumeroFir: 'RENTRI-000777' })])
    const cella = el.querySelector('td.f-rentri')
    expect(cella?.textContent).toContain('RENTRI-000777')
    expect(el.querySelector('td.f-rentri app-rentri-sync-badge')).toBeNull()
  })

  it('una bozza libera resta con il trattino', () => {
    const el = setup([bozza({ rentriNumeroFir: null })])
    const cella = el.querySelector('td.f-rentri')
    expect(cella?.textContent?.trim()).toBe('—')
  })
})

/** FIR in continuità RENTRI (K10): badge solo con il periodo, azioni digitali disabilitate con il motivo. */
describe('FirListComponent — FIR in continuità RENTRI', () => {
  const emesso = (extra: Partial<FIR> = {}): FIR =>
    ({
      id: 'f1',
      numeroProgressivo: 'FIR-2026-000001',
      anno: 2026,
      stato: FIRStato.EMESSO,
      versione: 1,
      produttoreId: 'p1',
      trasportatoreId: 't1',
      destinatarioId: 'd1',
      rifiuto: { cerCode: '150101', quantita: 10, unitaMisura: 't' },
      createdAt: '2026-12-09T10:00:00.000Z',
      rentriSyncStatus: 'PENDING',
      canSyncToRENTRI: true,
      ...extra,
    }) as FIR

  function setup(righe: FIR[], inContinuita: boolean): HTMLElement {
    const firService = firServiceSpia(['getFIRList', 'getFIRById'])
    firService.getFIRList.and.returnValue(
      of({ items: righe, total: righe.length, page: 1, limit: 10, totalPages: 1 }) as never
    )
    firService.inContinuita.and.returnValue(of(inContinuita))
    const registryService = jasmine.createSpyObj('RegistryService', [
      'getProduttori',
      'getTrasportatori',
      'getDestinatari',
    ])
    for (const m of ['getProduttori', 'getTrasportatori', 'getDestinatari'])
      registryService[m].and.returnValue(of({ items: [], total: 0 }))
    TestBed.configureTestingModule({
      imports: [FirListComponent, NoopAnimationsModule, HttpClientTestingModule],
      providers: [
        provideRouter([]),
        {
          provide: ActivatedRoute,
          useValue: { snapshot: { queryParamMap: convertToParamMap({}) } },
        },
        { provide: FirService, useValue: firService },
        { provide: RegistryService, useValue: registryService },
        {
          provide: AuthService,
          useValue: { currentUser: () => ({ id: 'u1', email: 'u@x.it', role: 'ADMIN' }) },
        },
        { provide: FeatureFlagsService, useValue: { has: () => true } },
        {
          provide: RentriBlocchiService,
          useValue: jasmine.createSpyObj('RentriBlocchiService', ['emissionePossibile']),
        },
        {
          provide: RENTRISyncService,
          useValue: jasmine.createSpyObj('RENTRISyncService', ['syncFIR', 'confermaLegame']),
        },
        MessageService,
        ConfirmationService,
        ExportService,
      ],
    })
    const fixture = TestBed.createComponent(FirListComponent)
    fixture.detectChanges()
    return fixture.nativeElement as HTMLElement
  }

  const trasmetti = (el: HTMLElement) =>
    el.querySelector(
      '[data-testid="fir-rentri-trasmetti-FIR-2026-000001"] button'
    ) as HTMLButtonElement

  it('il badge «Cartaceo, continuità del GG/MM» c è solo con il periodo', () => {
    const el = setup(
      [
        emesso({ id: 'a', continuita: { periodoId: 'p1', dal: '2026-12-09T08:30:00Z' } }),
        emesso({ id: 'b', numeroProgressivo: 'FIR-2026-000002', continuita: null }),
      ],
      false
    )
    expect(
      el.querySelector('[data-testid="fir-riga-a"] [data-testid="fir-continuita-badge"]')
        ?.textContent
    ).toContain('Cartaceo, continuità del 09/12')
    expect(
      el.querySelector('[data-testid="fir-riga-b"] [data-testid="fir-continuita-badge"]')
    ).toBeNull()
  })

  it('continuità attiva: «Trasmetti a RENTRI» resta visibile ma disabilitato', () => {
    const el = setup([emesso()], true)
    expect(trasmetti(el)).not.toBeNull()
    expect(trasmetti(el).disabled).toBeTrue()
  })

  it('FIR nato in continuità: «Trasmetti» disabilitato anche a continuità chiusa', () => {
    const el = setup(
      [emesso({ continuita: { periodoId: 'p1', dal: '2026-12-09T08:30:00Z' } })],
      false
    )
    expect(trasmetti(el).disabled).toBeTrue()
  })

  it('fuori continuità e FIR normale: «Trasmetti» abilitato', () => {
    const el = setup([emesso()], false)
    expect(trasmetti(el).disabled).toBeFalse()
  })
})

describe('FirListComponent — avviso sui formulari non leggibili (K12)', () => {
  let fixture: ComponentFixture<FirListComponent>
  let firService: jasmine.SpyObj<FirService>

  function crea(risposta: unknown): void {
    firService = firServiceSpia(['getFIRList'])
    firService.getFIRList.and.returnValue(of(risposta) as any)
    const registryService = jasmine.createSpyObj('RegistryService', [
      'getProduttori',
      'getTrasportatori',
      'getDestinatari',
    ])
    for (const m of ['getProduttori', 'getTrasportatori', 'getDestinatari']) {
      registryService[m].and.returnValue(of({ items: [], total: 0 }) as any)
    }
    TestBed.configureTestingModule({
      imports: [FirListComponent, NoopAnimationsModule, HttpClientTestingModule],
      providers: [
        { provide: FirService, useValue: firService },
        { provide: RegistryService, useValue: registryService },
        {
          provide: AuthService,
          useValue: { currentUser: () => ({ id: 'u1', email: 'u@example.com', role: 'ADMIN' }) },
        },
        {
          provide: RENTRISyncService,
          useValue: jasmine.createSpyObj('RENTRISyncService', ['syncFIR', 'confermaLegame']),
        },
        provideRouter([]),
        MessageService,
        ConfirmationService,
        ExportService,
      ],
    })
    fixture = TestBed.createComponent(FirListComponent)
    fixture.detectChanges()
    fixture.componentInstance.loadFIRList({ first: 0, rows: 10 })
    fixture.detectChanges()
  }

  const avviso = (): HTMLElement | null =>
    (fixture.nativeElement as HTMLElement).querySelector('[data-testid="fir-lista-non-leggibili"]')

  it('con nonLeggibili 2 mostra l avviso con il numero', () => {
    crea({ items: [], total: 0, nonLeggibili: 2 })
    expect(avviso()).not.toBeNull()
    expect(avviso()!.textContent).toContain('2 formulari non si possono mostrare')
  })

  it('con nonLeggibili 1 usa il singolare', () => {
    crea({ items: [], total: 0, nonLeggibili: 1 })
    expect(avviso()!.textContent).toContain('1 formulario non si può mostrare')
  })

  it('con una ricerca non dice che i non leggibili ne fanno parte', () => {
    crea({ items: [], total: 0, nonLeggibili: 2 })
    fixture.componentInstance.searchText = 'alfa'
    fixture.componentInstance.loadFIRList({ first: 0, rows: 10 })
    fixture.detectChanges()
    expect(avviso()!.textContent).toContain('2 formulari non si possono leggere')
    expect(avviso()!.textContent).toContain('non si sa se corrispondono alla ricerca')
  })

  for (const [nome, valore] of [
    ['0', 0],
    ['assente', undefined],
    ['stringa "x"', 'x'],
    ['stringa "3"', '3'],
    ['negativo', -1],
    ['NaN', NaN],
    ['frazione', 1.5],
    ['null', null],
    ['oggetto', {}],
  ] as [string, unknown][]) {
    it(`con nonLeggibili ${nome} non mostra l avviso e non va in errore`, () => {
      crea({ items: [], total: 0, nonLeggibili: valore })
      expect(avviso()).toBeNull()
      expect(fixture.componentInstance.error).toBeFalse()
    })
  }
})

/** Conferma del legame IBRIDA (pila 10, J1): legata al numero e alla versione che l'utente ha visto. */
describe('FirListComponent — conferma legame RENTRI IBRIDA', () => {
  const conProposta = (extra: Partial<FIR> = {}): FIR =>
    ({
      id: 'f1',
      numeroProgressivo: 'FIR-2026-000001',
      anno: 2026,
      stato: FIRStato.EMESSO,
      versione: 3,
      produttoreId: 'p1',
      trasportatoreId: 't1',
      destinatarioId: 'd1',
      rifiuto: { cerCode: '150101', quantita: 10, unitaMisura: 't' },
      createdAt: '2026-12-09T10:00:00.000Z',
      rentriSyncStatus: 'SYNCED',
      rentriNumeroFir: null,
      rentriNumeroFirProposto: 'RENTRI-PROP-1',
      ...extra,
    }) as FIR

  let firService: any
  let rentriSync: jasmine.SpyObj<RENTRISyncService>
  let messaggi: MessageService
  let fixture: ComponentFixture<FirListComponent>

  function setup(righe: FIR[]): void {
    firService = firServiceSpia(['getFIRList', 'getFIRById'])
    firService.getFIRList.and.returnValue(
      of({ items: righe, total: righe.length, page: 1, limit: 10, totalPages: 1 }) as never
    )
    const registryService = jasmine.createSpyObj('RegistryService', [
      'getProduttori',
      'getTrasportatori',
      'getDestinatari',
    ])
    for (const m of ['getProduttori', 'getTrasportatori', 'getDestinatari'])
      registryService[m].and.returnValue(of({ items: [], total: 0 }))
    rentriSync = jasmine.createSpyObj('RENTRISyncService', ['syncFIR', 'confermaLegame'])
    TestBed.configureTestingModule({
      imports: [FirListComponent, NoopAnimationsModule, HttpClientTestingModule],
      providers: [
        provideRouter([]),
        {
          provide: ActivatedRoute,
          useValue: { snapshot: { queryParamMap: convertToParamMap({}) } },
        },
        { provide: FirService, useValue: firService },
        { provide: RegistryService, useValue: registryService },
        {
          provide: AuthService,
          useValue: { currentUser: () => ({ id: 'u1', email: 'u@x.it', role: 'ADMIN' }) },
        },
        { provide: FeatureFlagsService, useValue: { has: () => true } },
        {
          provide: RentriBlocchiService,
          useValue: jasmine.createSpyObj('RentriBlocchiService', ['emissionePossibile']),
        },
        { provide: RENTRISyncService, useValue: rentriSync },
        MessageService,
        ConfirmationService,
        ExportService,
      ],
    })
    fixture = TestBed.createComponent(FirListComponent)
    fixture.detectChanges()
    const conferme = fixture.debugElement.injector.get(ConfirmationService)
    spyOn(conferme, 'confirm').and.callFake((opts: { accept?: () => void }) => {
      opts.accept?.()
      return conferme
    })
    messaggi = fixture.debugElement.injector.get(MessageService)
  }

  it('manda al server numero proposto e versione del FIR mostrato', () => {
    const fir = conProposta()
    setup([fir])
    rentriSync.confermaLegame.and.returnValue(of({ numeroFir: 'RENTRI-PROP-1' }))

    fixture.componentInstance.confermaLegameRENTRI(fir)

    expect(rentriSync.confermaLegame).toHaveBeenCalledOnceWith('f1', {
      numeroFirProposto: 'RENTRI-PROP-1',
      versione: 3,
    })
  })

  for (const [nome, extra] of [
    ['versione assente', { versione: undefined }],
    ['versione come stringa', { versione: '3' as unknown as number }],
    ['numero proposto assente', { rentriNumeroFirProposto: undefined }],
  ] as Array<[string, Partial<FIR>]>) {
    it(`${nome}: pulsante assente e nessuna chiamata`, () => {
      const fir = conProposta(extra)
      setup([fir])

      expect(fixture.componentInstance.canConfermareLegameRentri(fir)).toBeFalse()
      expect(
        (fixture.nativeElement as HTMLElement).querySelector(
          '[data-testid^="fir-rentri-conferma-legame-"]'
        )
      ).toBeNull()
      fixture.componentInstance.confermaLegameRENTRI(fir)
      expect(rentriSync.confermaLegame).not.toHaveBeenCalled()
    })
  }

  it('409 FIR_MODIFICATO_NEL_FRATTEMPO: avviso e ricarica della lista', () => {
    const fir = conProposta()
    setup([fir])
    rentriSync.confermaLegame.and.returnValue(
      throwError(() => ({ status: 409, error: { error: 'FIR_MODIFICATO_NEL_FRATTEMPO' } }))
    )
    const add = spyOn(messaggi, 'add')
    firService.getFIRList.calls.reset()

    fixture.componentInstance.confermaLegameRENTRI(fir)

    expect(add).toHaveBeenCalledWith(
      jasmine.objectContaining({
        severity: 'warn',
        detail: jasmine.stringMatching(/ricarico i dati, controlla il numero e conferma di nuovo/),
      })
    )
    expect(firService.getFIRList).toHaveBeenCalled()
  })

  it('409 con un altro codice: NON mostra l’avviso «FIR cambiato», segue l’errore generico', () => {
    const fir = conProposta()
    setup([fir])
    rentriSync.confermaLegame.and.returnValue(
      throwError(() => ({ status: 409, error: { error: 'ALTRO_CODICE', message: 'Conflitto.' } }))
    )
    const add = spyOn(messaggi, 'add')

    fixture.componentInstance.confermaLegameRENTRI(fir)

    expect(add).toHaveBeenCalledTimes(1)
    expect(add).toHaveBeenCalledWith(jasmine.objectContaining({ severity: 'error' }))
    expect(add).not.toHaveBeenCalledWith(jasmine.objectContaining({ summary: 'FIR cambiato' }))
  })
})
