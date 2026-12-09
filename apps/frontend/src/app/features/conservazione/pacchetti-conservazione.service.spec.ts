import { HttpHeaders, provideHttpClient } from '@angular/common/http'
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing'
import { TestBed } from '@angular/core/testing'
import { PacchettiConservazioneService } from './pacchetti-conservazione.service'

describe('PacchettiConservazioneService', () => {
  let servizio: PacchettiConservazioneService
  let http: HttpTestingController

  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] })
    servizio = TestBed.inject(PacchettiConservazioneService)
    http = TestBed.inject(HttpTestingController)
  })
  afterEach(() => http.verify())

  it('lista: i filtri valorizzati vanno nella query, i vuoti no', () => {
    servizio
      .lista({ tipo: 'FIR', stato: '', ambiente: 'TEST', da: '2026-01-01', a: '', pagina: 2 })
      .subscribe()
    const r = http.expectOne(x => x.url.endsWith('/conservazione/pacchetti'))
    expect(r.request.params.get('tipo')).toBe('FIR')
    expect(r.request.params.get('ambiente')).toBe('TEST')
    expect(r.request.params.get('da')).toBe('2026-01-01')
    expect(r.request.params.get('pagina')).toBe('2')
    expect(r.request.params.has('stato')).toBeFalse()
    expect(r.request.params.has('a')).toBeFalse()
    r.flush({ elementi: [], totale: 0, pagina: 1, dimensione: 50 })
  })

  it('dettaglio, riepilogo, riprova, prepara: rotte e metodi', () => {
    servizio.dettaglio('p1').subscribe()
    expect(http.expectOne(x => x.url.endsWith('/conservazione/pacchetti/p1')).request.method).toBe(
      'GET'
    )
    servizio.riepilogo().subscribe()
    http.expectOne(x => x.url.endsWith('/conservazione/riepilogo')).flush({})
    servizio.riprova('p1').subscribe()
    expect(
      http.expectOne(x => x.url.endsWith('/conservazione/pacchetti/p1/riprova')).request.method
    ).toBe('POST')
    servizio.preparaOra().subscribe()
    expect(
      http.expectOne(x => x.url.endsWith('/conservazione/pacchetti/prepara')).request.method
    ).toBe('POST')
    http.match(() => true).forEach(r => r.flush({}))
  })

  it('riscaricaXfir: POST senza corpo sulla rotta del pacchetto', () => {
    servizio.riscaricaXfir('p1').subscribe()
    const r = http.expectOne(x => x.url.endsWith('/conservazione/pacchetti/p1/riscarica-xfir'))
    expect(r.request.method).toBe('POST')
    expect(r.request.body).toEqual({})
    r.flush({ xfirId: 'x1', riscarico: 1 })
  })

  it('annulla: POST con motivo e nota', () => {
    servizio.annulla('p1', { motivo: 'SORGENTE_ALTERATA', nota: 'x' }).subscribe()
    const r = http.expectOne(x => x.url.endsWith('/conservazione/pacchetti/p1/annulla'))
    expect(r.request.body).toEqual({ motivo: 'SORGENTE_ALTERATA', nota: 'x' })
    r.flush({})
  })

  it('scaricaIndice e scaricaRapporto: blob con il nome file da Content-Disposition', () => {
    const nomi: (string | null)[] = []
    servizio.scaricaIndice('p1').subscribe(f => nomi.push(f.nomeFile))
    const i = http.expectOne(x => x.url.endsWith('/conservazione/pacchetti/p1/indice'))
    expect(i.request.responseType).toBe('blob')
    i.flush(new Blob(['<x/>']), {
      headers: new HttpHeaders({ 'Content-Disposition': 'attachment; filename="indice-1.xml"' }),
    })
    servizio.scaricaRapporto('p1').subscribe(f => nomi.push(f.nomeFile))
    const r = http.expectOne(x => x.url.endsWith('/conservazione/pacchetti/p1/rapporto'))
    r.flush(new Blob(['r']), {
      headers: new HttpHeaders({ 'Content-Disposition': 'attachment; filename="rapporto-1.xml"' }),
    })
    expect(nomi).toEqual(['indice-1.xml', 'rapporto-1.xml'])
  })
})
