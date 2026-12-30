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
