import { TestBed } from '@angular/core/testing'
import { HttpClient, provideHttpClient, withInterceptors } from '@angular/common/http'
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing'
import { MessageService } from 'primeng/api'
import {
  azzeraAvvisoTroppeRichieste,
  MESSAGGIO_TROPPE_RICHIESTE,
  troppeRichiesteInterceptor,
} from './troppe-richieste.interceptor'
import { environment } from '../../../environments/environment'

describe('troppeRichiesteInterceptor', () => {
  let http: HttpClient
  let backend: HttpTestingController
  let aggiunti: { severity?: string; detail?: string }[]
  let adesso: number
  const url = `${environment.apiUrl}/fir`

  beforeEach(() => {
    azzeraAvvisoTroppeRichieste()
    adesso = 1_000_000
    spyOn(Date, 'now').and.callFake(() => adesso)
    aggiunti = []
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(withInterceptors([troppeRichiesteInterceptor])),
        provideHttpClientTesting(),
        { provide: MessageService, useValue: { add: (m: never) => aggiunti.push(m) } },
      ],
    })
    http = TestBed.inject(HttpClient)
    backend = TestBed.inject(HttpTestingController)
  })

  afterEach(() => backend.verify())

  const rifiuta = (path = url, status = 429) => {
    let errore: unknown
    http.get(path).subscribe({ error: e => (errore = e) })
    backend.expectOne(path).flush({ message: 'x' }, { status, statusText: 'x' })
    return errore as { status: number } | undefined
  }

  it("su 429 mostra il toast e ripropaga l'errore", () => {
    const errore = rifiuta()
    expect(aggiunti.length).toBe(1)
    expect(aggiunti[0].severity).toBe('warn')
    expect(aggiunti[0].detail).toBe(MESSAGGIO_TROPPE_RICHIESTE)
    expect(MESSAGGIO_TROPPE_RICHIESTE).toBe('Troppe richieste: riprova fra qualche secondo')
    expect(errore?.status).toBe(429)
  })

  it('una raffica di 429 entro 10 s produce un solo toast', () => {
    rifiuta()
    adesso += 9_999
    const errore = rifiuta()
    expect(aggiunti.length).toBe(1)
    expect(errore?.status).toBe(429)
  })

  it('dopo 10 s il toast torna a comparire', () => {
    rifiuta()
    adesso += 10_000
    rifiuta()
    expect(aggiunti.length).toBe(2)
  })

  it('altri errori non producono toast e sono ripropagati', () => {
    expect(rifiuta(url, 500)?.status).toBe(500)
    expect(aggiunti.length).toBe(0)
  })

  it('un 429 di un altro host non produce toast', () => {
    expect(rifiuta('https://altro.example/x')?.status).toBe(429)
    expect(aggiunti.length).toBe(0)
  })
})
