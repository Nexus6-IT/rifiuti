import { HttpClientTestingModule, HttpTestingController } from '@angular/common/http/testing'
import { TestBed } from '@angular/core/testing'
import { environment } from '../../../environments/environment'
import { ImpostazioniGiriService } from './impostazioni-giri.service'

const api = environment.apiUrl

describe('ImpostazioniGiriService', () => {
  let servizio: ImpostazioniGiriService
  let http: HttpTestingController

  beforeEach(() => {
    TestBed.configureTestingModule({ imports: [HttpClientTestingModule] })
    servizio = TestBed.inject(ImpostazioniGiriService)
    http = TestBed.inject(HttpTestingController)
  })

  afterEach(() => http.verify())

  const attesa = (metodo: string, url: string, corpo: unknown = null): void => {
    const r = http.expectOne(url)
    expect(r.request.method).toBe(metodo)
    expect(r.request.body).toEqual(corpo)
    r.flush({})
  }

  it('coordinate: elenco col filtro, punto manuale e ricalcolo', () => {
    servizio.coordinate('tutte').subscribe()
    attesa('GET', `${api}/giri/coordinate?filtro=tutte`)
    servizio.salvaPunto('s1', 45.1, 9.2).subscribe()
    attesa('PUT', `${api}/giri/coordinate/s1`, { latitudine: 45.1, longitudine: 9.2 })
    servizio.ricalcola('s1').subscribe()
    attesa('POST', `${api}/giri/coordinate/s1/ricalcola`, {})
  })

  it('zone: elenco, creazione, modifica con versione e cancellazione', () => {
    const dati = { nome: 'Nord', giorni: [1], codiciIstat: ['015146'], automezziIds: [] }
    servizio.zone().subscribe()
    attesa('GET', `${api}/giri/zone`)
    servizio.creaZona(dati).subscribe()
    attesa('POST', `${api}/giri/zone`, dati)
    servizio.modificaZona('z1', { ...dati, versione: 3 }).subscribe()
    attesa('PUT', `${api}/giri/zone/z1`, { ...dati, versione: 3 })
    servizio.eliminaZona('z1').subscribe()
    attesa('DELETE', `${api}/giri/zone/z1`)
  })

  it('depositi e ricerca dei comuni', () => {
    servizio.depositi().subscribe()
    attesa('GET', `${api}/giri/depositi`)
    servizio.salvaDeposito('t1', null).subscribe()
    attesa('PUT', `${api}/giri/depositi/t1`, { sedeId: null })
    servizio.cercaComuni("Sant'Agata").subscribe()
    const r = http.expectOne(q => q.url === `${api}/reference-data/comuni`)
    expect(r.request.params.get('q')).toBe("Sant'Agata")
    r.flush([])
  })
})
