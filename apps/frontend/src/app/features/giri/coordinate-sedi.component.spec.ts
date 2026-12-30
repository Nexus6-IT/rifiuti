import { HttpClientTestingModule, HttpTestingController } from '@angular/common/http/testing'
import { Component, EventEmitter, Input, Output, signal } from '@angular/core'
import { ComponentFixture, TestBed } from '@angular/core/testing'
import { By } from '@angular/platform-browser'
import { provideNoopAnimations } from '@angular/platform-browser/animations'
import { ActivatedRoute, convertToParamMap } from '@angular/router'
import { environment } from '../../../environments/environment'
import { Confirmation, ConfirmationService } from 'primeng/api'
import { AuthService } from '../../core/services/auth.service'
import { ToastService } from '../../core/services/toast.service'
import { CoordinateSediComponent } from './coordinate-sedi.component'
import { SedeCoordinate } from './impostazioni-giri.service'
import { MappaGiriComponent } from './mappa-giri.component'
import { PuntoMappa } from './mappa-giri.tipi'

/** Mappa finta: niente Leaflet, si provano solo gli input passati e l'evento di trascinamento. */
@Component({ selector: 'app-mappa-giri', standalone: true, template: '' })
class MappaFintaComponent {
  @Input() puntiSciolti: PuntoMappa[] = []
  @Input() spostabile = false
  @Input() altezza = ''
  @Input() zoomMassimo?: number
  @Output() puntoSpostato = new EventEmitter<{ id: string; lat: number; lon: number }>()
}

const url = `${environment.apiUrl}/giri/coordinate`

const sede = (p: Partial<SedeCoordinate> = {}): SedeCoordinate => ({
  sedeId: 's1',
  dittaId: 'd1',
  ragioneSociale: 'Rossi S.r.l.',
  denominazione: 'Magazzino',
  indirizzo: 'Via Roma 1',
  comune: 'Milano',
  provincia: 'MI',
  latitudine: 45.4,
  longitudine: 9.2,
  origine: 'CENTRO_COMUNE',
  daConfermare: false,
  personaFisica: false,
  ...p,
})

describe('CoordinateSediComponent', () => {
  let fixture: ComponentFixture<CoordinateSediComponent>
  let http: HttpTestingController
  let toast: jasmine.SpyObj<ToastService>

  const q = <T extends HTMLElement = HTMLElement>(id: string): T | null =>
    (fixture.nativeElement as HTMLElement).querySelector<T>(`[data-testid="${id}"]`)
  const testo = (id: string): string => q(id)?.textContent?.trim() ?? ''
  const premi = (id: string): void => {
    const e = q(id)!
    const b = e instanceof HTMLButtonElement ? e : e.querySelector('button')!
    b.click()
    fixture.detectChanges()
  }
  const scrivi = (id: string, valore: string): void => {
    const campo = q<HTMLInputElement>(id)!
    campo.value = valore
    campo.dispatchEvent(new Event('input'))
    fixture.detectChanges()
  }
  const mappa = (): MappaFintaComponent =>
    fixture.debugElement.query(By.directive(MappaFintaComponent)).componentInstance

  async function crea(
    righe: SedeCoordinate[] = [sede()],
    ruolo = 'ADMIN',
    richiesta?: string
  ): Promise<void> {
    toast = jasmine.createSpyObj<ToastService>('ToastService', ['success', 'error', 'info', 'warn'])
    await TestBed.configureTestingModule({
      imports: [CoordinateSediComponent, HttpClientTestingModule],
      providers: [
        provideNoopAnimations(),
        { provide: ToastService, useValue: toast },
        { provide: AuthService, useValue: { currentUser: signal({ role: ruolo }) } },
        {
          provide: ActivatedRoute,
          useValue: {
            snapshot: { queryParamMap: convertToParamMap(richiesta ? { sede: richiesta } : {}) },
          },
        },
      ],
    })
      .overrideComponent(CoordinateSediComponent, {
        remove: { imports: [MappaGiriComponent] },
        add: { imports: [MappaFintaComponent] },
      })
      .compileComponents()
    http = TestBed.inject(HttpTestingController)
    fixture = TestBed.createComponent(CoordinateSediComponent)
    // nel documento, o il focus non si sposta
    document.body.appendChild(fixture.nativeElement)
    fixture.detectChanges()
    http.expectOne(`${url}?filtro=${richiesta ? 'tutte' : 'da-sistemare'}`).flush({ sedi: righe })
    fixture.detectChanges()
  }

  afterEach(() => {
    http.verify()
    fixture.nativeElement.remove()
  })

  /** Spia sulla conferma: restituisce le richieste, da accettare a mano. */
  const conferme = (): Confirmation[] => {
    const chieste: Confirmation[] = []
    const servizio = fixture.debugElement.injector.get(ConfirmationService)
    spyOn(servizio, 'confirm').and.callFake((c: Confirmation) => {
      chieste.push(c)
      return servizio
    })
    return chieste
  }
  const cambia = (valore: string): void => {
    const filtro = q<HTMLSelectElement>('cs-filtro')!
    filtro.value = valore
    filtro.dispatchEvent(new Event('change'))
    fixture.detectChanges()
  }

  it('mostra le etichette dell’origine', async () => {
    await crea([
      sede({ sedeId: 'a' }),
      sede({ sedeId: 'b', origine: 'GEOCODIFICA' }),
      sede({ sedeId: 'c', origine: 'MANUALE' }),
      sede({ sedeId: 'd', origine: null, latitudine: null, longitudine: null }),
      sede({ sedeId: 'e', origine: 'MANUALE', daConfermare: true }),
    ])
    expect(testo('cs-origine-a')).toBe('Centro del comune')
    expect(testo('cs-origine-b')).toBe('Geocodificata')
    expect(testo('cs-origine-c')).toBe('Manuale')
    expect(testo('cs-origine-d')).toBe('Mancante')
    expect(testo('cs-origine-e')).toBe('Indirizzo cambiato: conferma il punto')
  })

  it('il filtro «tutte» rilegge l’elenco', async () => {
    await crea([])
    expect(q('cs-vuota')).not.toBeNull()
    const filtro = q<HTMLSelectElement>('cs-filtro')!
    filtro.value = 'tutte'
    filtro.dispatchEvent(new Event('change'))
    http.expectOne(`${url}?filtro=tutte`).flush({ sedi: [sede()] })
    fixture.detectChanges()
    expect(q('cs-riga-s1')).not.toBeNull()
  })

  it('trascinamento e «Salva punto» → PUT con 6 decimali, poi rilegge', async () => {
    await crea()
    premi('cs-scegli-s1')
    expect(mappa().spostabile).toBeTrue()
    expect(mappa().zoomMassimo).toBeUndefined()
    expect(mappa().puntiSciolti.map(p => [p.id, p.lat, p.lon])).toEqual([['s1', 45.4, 9.2]])

    mappa().puntoSpostato.emit({ id: 's1', lat: 45.123456789, lon: 9.000000449 })
    fixture.detectChanges()
    expect(q<HTMLInputElement>('cs-lat')!.value).toBe('45,123457')

    premi('cs-salva')
    const put = http.expectOne(`${url}/s1`)
    expect(put.request.method).toBe('PUT')
    expect(put.request.body).toEqual({ latitudine: 45.123457, longitudine: 9 })
    put.flush(sede({ origine: 'MANUALE' }))
    http.expectOne(`${url}?filtro=da-sistemare`).flush({ sedi: [] })
    fixture.detectChanges()
    expect(toast.success).toHaveBeenCalled()
    expect(q('cs-pannello')).toBeNull()
  })

  it('coordinate scritte con la virgola: muovono il punto e viaggiano col punto decimale', async () => {
    await crea()
    premi('cs-scegli-s1')
    scrivi('cs-lat', '44,5')
    scrivi('cs-lon', '8,1234567')
    expect(mappa().puntiSciolti[0]).toEqual(jasmine.objectContaining({ lat: 44.5, lon: 8.123457 }))
    premi('cs-salva')
    const put = http.expectOne(`${url}/s1`)
    expect(put.request.body).toEqual({ latitudine: 44.5, longitudine: 8.123457 })
    put.flush(sede())
    http.expectOne(`${url}?filtro=da-sistemare`).flush({ sedi: [] })
  })

  it('punto decimale o fuori intervallo: errore e nessuna PUT', async () => {
    await crea()
    premi('cs-scegli-s1')
    scrivi('cs-lat', '44.5')
    premi('cs-salva')
    expect(testo('cs-errore-punto')).toContain('Usa la virgola per i decimali')
    scrivi('cs-lat', '91')
    premi('cs-salva')
    expect(testo('cs-errore-punto')).toContain(
      'La latitudine deve essere un numero fra 35,4 e 47,1 (Italia).'
    )
    scrivi('cs-lat', '45')
    scrivi('cs-lon', '181')
    premi('cs-salva')
    expect(testo('cs-errore-punto')).toContain(
      'La longitudine deve essere un numero fra 6,6 e 18,6 (Italia).'
    )
    http.expectNone(`${url}/s1`)
  })

  it('senza coordinate: centro dell’Italia sulla mappa, campi vuoti e nessun salvataggio', async () => {
    await crea([sede({ origine: null, latitudine: null, longitudine: null })])
    premi('cs-scegli-s1')
    expect(mappa().puntiSciolti[0]).toEqual(jasmine.objectContaining({ lat: 41.9, lon: 12.5 }))
    expect(mappa().zoomMassimo).toBe(6)
    expect(q<HTMLInputElement>('cs-lat')!.value).toBe('')
    premi('cs-salva')
    expect(testo('cs-errore-punto')).toContain('trascina il punto')
    http.expectNone(`${url}/s1`)
  })

  it('col salvataggio in volo campi e trascinamento sono fermi; dopo un errore il focus torna', async () => {
    await crea()
    premi('cs-scegli-s1')
    scrivi('cs-lat', '44,5')
    q('cs-lat')!.focus()
    fixture.componentInstance.salva()
    fixture.detectChanges()
    expect(q<HTMLInputElement>('cs-lat')!.disabled).toBeTrue()
    expect(q<HTMLInputElement>('cs-lon')!.disabled).toBeTrue()
    expect(mappa().spostabile).toBeFalse()
    q('cs-lat')!.blur()

    http.expectOne(`${url}/s1`).flush({}, { status: 500, statusText: 'KO' })
    fixture.detectChanges()
    expect(q<HTMLInputElement>('cs-lat')!.disabled).toBeFalse()
    expect(mappa().spostabile).toBeTrue()
    expect(document.activeElement).toBe(q('cs-lat'))
  })

  it('«Ricalcola dall’indirizzo» → POST e rilettura', async () => {
    await crea()
    premi('cs-scegli-s1')
    premi('cs-ricalcola')
    const post = http.expectOne(`${url}/s1/ricalcola`)
    expect(post.request.method).toBe('POST')
    post.flush(sede({ origine: null }))
    http.expectOne(`${url}?filtro=da-sistemare`).flush({ sedi: [] })
  })

  it('errore di salvataggio: messaggio del backend e punto conservato', async () => {
    await crea()
    premi('cs-scegli-s1')
    premi('cs-salva')
    http
      .expectOne(`${url}/s1`)
      .flush({ message: 'Sede non trovata.' }, { status: 404, statusText: 'Not Found' })
    fixture.detectChanges()
    expect(testo('cs-errore-punto')).toContain('Sede non trovata.')
    expect(q('cs-pannello')).not.toBeNull()
  })

  it('la nota per le persone fisiche compare solo con personaFisica=true', async () => {
    await crea([sede({ sedeId: 'pf', personaFisica: true }), sede({ sedeId: 'az' })])
    premi('cs-scegli-az')
    expect(q('cs-persona-fisica')).toBeNull()
    premi('cs-scegli-pf')
    expect(testo('cs-persona-fisica')).toBe(
      'Persona fisica: l’indirizzo non viene mai inviato a servizi esterni'
    )
  })

  it('chi non può scrivere vede il punto ma non lo sposta', async () => {
    await crea([sede()], 'VIEWER')
    premi('cs-scegli-s1')
    expect(mappa().spostabile).toBeFalse()
    expect(q('cs-salva')).toBeNull()
    expect(q('cs-ricalcola')).toBeNull()
    expect(q<HTMLInputElement>('cs-lat')!.readOnly).toBeTrue()
  })

  it('cambio di riga con modifiche non salvate: chiede conferma', async () => {
    await crea([sede({ sedeId: 'a' }), sede({ sedeId: 'b' })])
    const chieste = conferme()
    premi('cs-scegli-a')
    scrivi('cs-lat', '44')
    premi('cs-scegli-b')
    expect(chieste.length).toBe(1)
    expect(q<HTMLInputElement>('cs-lat')!.value).toBe('44')
    chieste[0].accept!()
    fixture.detectChanges()
    expect(q<HTMLInputElement>('cs-lat')!.value).toBe('45,4')
    expect(mappa().puntiSciolti[0].id).toBe('b')
  })

  it('senza modifiche non chiede nulla', async () => {
    await crea([sede({ sedeId: 'a' }), sede({ sedeId: 'b' })])
    const chieste = conferme()
    premi('cs-scegli-a')
    premi('cs-scegli-b')
    cambia('tutte')
    http.expectOne(`${url}?filtro=tutte`).flush({ sedi: [] })
    expect(chieste.length).toBe(0)
  })

  it('cambio di filtro con modifiche: il filtro resta finché non si conferma', async () => {
    await crea()
    const chieste = conferme()
    premi('cs-scegli-s1')
    scrivi('cs-lat', '44')
    cambia('tutte')
    http.expectNone(`${url}?filtro=tutte`)
    expect(q<HTMLSelectElement>('cs-filtro')!.value).toBe('da-sistemare')
    chieste[0].accept!()
    fixture.detectChanges()
    http.expectOne(`${url}?filtro=tutte`).flush({ sedi: [] })
    expect(q<HTMLSelectElement>('cs-filtro')!.value).toBe('tutte')
    expect(q('cs-pannello')).toBeNull()
  })

  it('il cambio di filtro torna alla prima pagina', async () => {
    await crea()
    const pagina = fixture.componentInstance as unknown as { primo: number }
    pagina.primo = 25
    cambia('tutte')
    http.expectOne(`${url}?filtro=tutte`).flush({ sedi: [] })
    expect(pagina.primo).toBe(0)
  })

  it('il focus va al titolo del pannello e dopo il salvataggio torna a «Mappa»', async () => {
    await crea()
    premi('cs-scegli-s1')
    expect(document.activeElement).toBe(q('cs-titolo'))
    premi('cs-salva')
    http.expectOne(`${url}/s1`).flush(sede())
    http.expectOne(`${url}?filtro=da-sistemare`).flush({ sedi: [sede()] })
    expect(document.activeElement).toBe(q('cs-scegli-s1')!.querySelector('button'))
  })

  it('se la sede salvata esce dall’elenco il focus va al filtro', async () => {
    await crea()
    premi('cs-scegli-s1')
    premi('cs-salva')
    http.expectOne(`${url}/s1`).flush(sede())
    http.expectOne(`${url}?filtro=da-sistemare`).flush({ sedi: [] })
    expect(document.activeElement).toBe(q('cs-filtro'))
  })

  it('«Ricalcola» su un punto manuale chiede conferma', async () => {
    await crea([sede({ origine: 'MANUALE' })])
    const chieste = conferme()
    premi('cs-scegli-s1')
    premi('cs-ricalcola')
    http.expectNone(`${url}/s1/ricalcola`)
    expect(chieste[0].message).toContain('torna al centro del comune')
    expect(chieste[0].message).toContain('quello messo a mano si perde')
    chieste[0].accept!()
    http.expectOne(`${url}/s1/ricalcola`).flush(sede({ origine: null }))
    http.expectOne(`${url}?filtro=da-sistemare`).flush({ sedi: [] })
    expect(toast.success).toHaveBeenCalledWith(
      jasmine.stringMatching(/non si può geocodificare.*centro del comune/)
    )
  })

  it('«Ricalcola» su una persona fisica: il centro del comune è certo', async () => {
    await crea([sede({ origine: 'MANUALE', personaFisica: true })])
    const chieste = conferme()
    premi('cs-scegli-s1')
    premi('cs-ricalcola')
    expect(chieste[0].message).toContain('persona fisica')
    expect(chieste[0].message).toContain('tornerà al centro del comune')
    expect(chieste[0].message).not.toContain('Se l’indirizzo')
    chieste[0].accept!()
    http.expectOne(`${url}/s1/ricalcola`).flush(sede({ origine: null }))
    http.expectOne(`${url}?filtro=da-sistemare`).flush({ sedi: [] })
    expect(toast.success).toHaveBeenCalledWith(
      jasmine.stringMatching(/^Entro qualche minuto il punto sarà il centro del comune/)
    )
  })

  it('?sede= apre quella sede fra tutte, alla pagina giusta dell’elenco', async () => {
    const righe = Array.from({ length: 30 }, (_, i) => sede({ sedeId: `s${i}` }))
    await crea(righe, 'ADMIN', 's28')
    expect(q<HTMLSelectElement>('cs-filtro')!.value).toBe('tutte')
    expect(fixture.componentInstance.scelta()?.sedeId).toBe('s28')
    expect(document.activeElement).toBe(q('cs-titolo'))
    expect(q('cs-riga-s28')).not.toBeNull()
  })

  it('?sede= di una sede che non c’è: lo dice e mostra l’elenco', async () => {
    await crea([sede()], 'ADMIN', 'altra')
    expect(testo('cs-errore')).toContain(
      'L’unità locale del link è disattivata o non c’è più: cambiala nel ritiro.'
    )
    expect(q('cs-pannello')).toBeNull()
    expect(q('cs-riga-s1')).not.toBeNull()
  })

  it('telefono: indirizzo e punto sulla seconda linea, «Mappa» nella colonna delle azioni', async () => {
    await crea()
    const celle = Array.from(q('cs-riga-s1')!.querySelectorAll('td'))
    expect(celle.map(c => c.classList.contains('m2'))).toEqual([false, true, true, false])
    expect(celle[3].classList).toContain('azioni-col')
    expect(fixture.nativeElement.querySelector('th.azioni-col')).not.toBeNull()
  })
})
