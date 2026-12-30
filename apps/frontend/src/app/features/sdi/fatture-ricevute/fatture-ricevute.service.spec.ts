import { TestBed } from '@angular/core/testing'
import { HttpClientTestingModule, HttpTestingController } from '@angular/common/http/testing'
import { environment } from '../../../../environments/environment'
import { FileScaricato } from '../../fatturazione/fatturazione.service'
import { FattureRicevuteService } from './fatture-ricevute.service'

describe('FattureRicevuteService', () => {
  let servizio: FattureRicevuteService
  let http: HttpTestingController
  const base = `${environment.apiUrl}/fatture-ricevute`

  beforeEach(() => {
    TestBed.configureTestingModule({ imports: [HttpClientTestingModule] })
    servizio = TestBed.inject(FattureRicevuteService)
    http = TestBed.inject(HttpTestingController)
  })
  afterEach(() => http.verify())

  it('lista: solo i filtri valorizzati', () => {
    servizio.lista({ q: 'rossi', pagina: 2 }).subscribe()
    const r = http.expectOne(`${base}?q=rossi&pagina=2`)
    expect(r.request.method).toBe('GET')
    r.flush({ elementi: [], totale: 0 })
  })

  it('lista: tipo, date e origine; i vuoti non partono', () => {
    servizio
      .lista({ q: '', tipo: 'TD16', dal: '2026-01-01', al: '2026-01-31', origine: 'PROVIDER' })
      .subscribe()
    const r = http.expectOne(`${base}?tipo=TD16&dal=2026-01-01&al=2026-01-31&origine=PROVIDER`)
    expect(r.request.params.has('q')).toBeFalse()
    r.flush({})
  })

  it('dettaglio e HTML (come testo)', () => {
    servizio.dettaglio('a/b').subscribe()
    http.expectOne(`${base}/a%2Fb`).flush({})
    servizio.html('f1').subscribe()
    const r = http.expectOne(`${base}/f1/html`)
    expect(r.request.responseType).toBe('text')
    r.flush('<p>x</p>')
  })

  it('originale e allegato: blob col nome da Content-Disposition', () => {
    let file: FileScaricato | undefined
    servizio.originale('f1').subscribe(f => (file = f))
    const r = http.expectOne(`${base}/f1/file`)
    expect(r.request.responseType).toBe('blob')
    r.flush(new Blob(['x']), {
      headers: {
        'Content-Disposition': `attachment; filename="a.xml"; filename*=UTF-8''a%20b.xml`,
      },
    })
    expect(file?.nomeFile).toBe('a b.xml')

    servizio.allegato('f1', 2).subscribe(f => (file = f))
    http.expectOne(`${base}/f1/allegati/2`).flush(new Blob(['y']))
    expect(file?.nomeFile).toBeNull()
  })

  it('carica: POST multipart col campo file', () => {
    servizio.carica(new File(['x'], 'a.xml')).subscribe()
    const r = http.expectOne(`${base}/caricamento`)
    expect(r.request.method).toBe('POST')
    const corpo = r.request.body as FormData
    expect((corpo.get('file') as File).name).toBe('a.xml')
    r.flush({ esiti: [], ignorati: 0 })
  })

  it('carica con la conferma per una fattura già presente come prova', () => {
    servizio.carica(new File(['x'], 'a.xml'), true).subscribe()
    http.expectOne(`${base}/caricamento?confermaProva=true`).flush({ esiti: [], ignorati: 0 })
  })

  it('scartate: paginate, aperte o risolte', () => {
    servizio.scartate(2, 25, 'RISOLTI').subscribe()
    const r = http.expectOne(`${base}/scartate?pagina=2&perPagina=25&vista=RISOLTI`)
    expect(r.request.method).toBe('GET')
    r.flush({ elementi: [], totale: 0, risolti: 0 })
  })

  it('segna come risolto: POST col motivo', () => {
    servizio.risolvi('a/b', 'Caricata a mano').subscribe()
    const r = http.expectOne(`${base}/scartate/a%2Fb/risolto`)
    expect(r.request.method).toBe('POST')
    expect(r.request.body).toEqual({ motivo: 'Caricata a mano' })
    r.flush(null)
  })
})
