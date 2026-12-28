import { HttpClientTestingModule, HttpTestingController } from '@angular/common/http/testing'
import { Component, EventEmitter, Input, Output, signal } from '@angular/core'
import { ComponentFixture, TestBed } from '@angular/core/testing'
import { By } from '@angular/platform-browser'
import { provideNoopAnimations } from '@angular/platform-browser/animations'
import { environment } from '../../../environments/environment'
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

  async function crea(righe: SedeCoordinate[] = [sede()], ruolo = 'ADMIN'): Promise<void> {
    toast = jasmine.createSpyObj<ToastService>('ToastService', ['success', 'error', 'info', 'warn'])
    await TestBed.configureTestingModule({
      imports: [CoordinateSediComponent, HttpClientTestingModule],
      providers: [
        provideNoopAnimations(),
        { provide: ToastService, useValue: toast },
        { provide: AuthService, useValue: { currentUser: signal({ role: ruolo }) } },
      ],
    })
      .overrideComponent(CoordinateSediComponent, {
        remove: { imports: [MappaGiriComponent] },
        add: { imports: [MappaFintaComponent] },
      })
      .compileComponents()
    http = TestBed.inject(HttpTestingController)
    fixture = TestBed.createComponent(CoordinateSediComponent)
    fixture.detectChanges()
    http.expectOne(`${url}?filtro=da-sistemare`).flush({ sedi: righe })
    fixture.detectChanges()
  }

  afterEach(() => http.verify())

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
    scrivi('cs-lon', '-8,1234567')
    expect(mappa().puntiSciolti[0]).toEqual(jasmine.objectContaining({ lat: 44.5, lon: -8.123457 }))
    premi('cs-salva')
    const put = http.expectOne(`${url}/s1`)
    expect(put.request.body).toEqual({ latitudine: 44.5, longitudine: -8.123457 })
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
    expect(testo('cs-errore-punto')).toContain('La latitudine va da -90 a 90')
    scrivi('cs-lat', '45')
    scrivi('cs-lon', '181')
    premi('cs-salva')
    expect(testo('cs-errore-punto')).toContain('La longitudine va da -180 a 180')
    http.expectNone(`${url}/s1`)
  })

  it('senza coordinate: centro dell’Italia sulla mappa, campi vuoti e nessun salvataggio', async () => {
    await crea([sede({ origine: null, latitudine: null, longitudine: null })])
    premi('cs-scegli-s1')
    expect(mappa().puntiSciolti[0]).toEqual(jasmine.objectContaining({ lat: 41.9, lon: 12.5 }))
    expect(q<HTMLInputElement>('cs-lat')!.value).toBe('')
    premi('cs-salva')
    expect(testo('cs-errore-punto')).toContain('trascina il punto')
    http.expectNone(`${url}/s1`)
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
})
