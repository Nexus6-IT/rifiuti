import { HttpClient, provideHttpClient, withInterceptors } from '@angular/common/http'
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing'
import { TestBed } from '@angular/core/testing'
import { environment } from '../../../environments/environment'
import { appConfig } from '../../app.config'
import { ScrittureInVolo } from '../services/scritture-in-volo'
import { scrittureInVoloInterceptor } from './scritture-in-volo.interceptor'

describe('scrittureInVoloInterceptor', () => {
  let http: HttpClient
  let server: HttpTestingController
  let scritture: ScrittureInVolo
  const api = (percorso: string): string => environment.apiUrl + percorso

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(withInterceptors([scrittureInVoloInterceptor])),
        provideHttpClientTesting(),
      ],
    })
    http = TestBed.inject(HttpClient)
    server = TestBed.inject(HttpTestingController)
    scritture = TestBed.inject(ScrittureInVolo)
  })

  it('conta le scritture finche non finiscono, anche con errore o annullate', () => {
    http.post(api('/fir'), {}).subscribe()
    http.delete(api('/fir/1')).subscribe({ error: () => undefined })
    const annullata = http.put(api('/fir/2'), {}).subscribe()
    expect(scritture.quante).toBe(3)
    server.expectOne(api('/fir')).flush({})
    server.expectOne(api('/fir/1')).flush('no', { status: 500, statusText: 'x' })
    annullata.unsubscribe()
    expect(scritture.quante).toBe(0)
  })

  it('letture non contate, comprese le POST di sola lettura', () => {
    http.get(api('/fir')).subscribe()
    http.post(api('/ditte/cerca'), {}).subscribe()
    expect(scritture.quante).toBe(0)
  })
})

describe('scrittureInVoloInterceptor nell app', () => {
  it('e registrato: una scrittura partita dall app si conta', () => {
    TestBed.configureTestingModule({
      providers: [...appConfig.providers, provideHttpClientTesting()],
    })
    TestBed.inject(HttpClient).post(`${environment.apiUrl}/fir`, {}).subscribe()
    expect(TestBed.inject(ScrittureInVolo).quante).toBe(1)
  })
})

describe('scrittureInVoloInterceptor nell app, col rinnovo della sessione', () => {
  const api = (percorso: string): string => environment.apiUrl + percorso

  beforeEach(() => {
    localStorage.clear()
    localStorage.setItem('accessToken', 'scaduto')
    localStorage.setItem('refreshToken', 'rinnovo')
  })
  afterEach(() => localStorage.clear())

  it('401, rinnovo in attesa e ritento: la scrittura resta una, in volo fino all esito', () => {
    TestBed.configureTestingModule({
      providers: [...appConfig.providers, provideHttpClientTesting()],
    })
    const server = TestBed.inject(HttpTestingController)
    const scritture = TestBed.inject(ScrittureInVolo)
    TestBed.inject(HttpClient).post(api('/fir'), {}).subscribe()

    server.expectOne(api('/fir')).flush(null, { status: 401, statusText: 'Unauthorized' })
    const rinnovo = server.expectOne(api('/auth/refresh'))
    expect(scritture.quante).withContext('rinnovo in attesa').toBe(1)

    rinnovo.flush({ accessToken: 'nuovo', refreshToken: 'rinnovo-2' })
    const ritento = server.expectOne(api('/fir'))
    expect(scritture.quante).withContext('ritento in volo').toBe(1)

    ritento.flush({})
    expect(scritture.quante).toBe(0)
  })
})
