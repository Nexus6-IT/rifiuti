import { TestBed } from '@angular/core/testing'
import { HttpClientTestingModule, HttpTestingController } from '@angular/common/http/testing'
import { ArchivioAnniService, nomeFileDa } from './archivio-anni.service'

describe('ArchivioAnniService (sola lettura)', () => {
  let http: HttpTestingController
  let servizio: ArchivioAnniService

  beforeEach(() => {
    TestBed.configureTestingModule({ imports: [HttpClientTestingModule] })
    http = TestBed.inject(HttpTestingController)
    servizio = TestBed.inject(ArchivioAnniService)
  })
  afterEach(() => http.verify())

  it('elenca gli anni con GET', () => {
    servizio.anni().subscribe()
    const req = http.expectOne(r => r.url.endsWith('/archivio-importato/anni'))
    expect(req.request.method).toBe('GET')
    req.flush([])
  })

  it('cerca passando solo i filtri valorizzati, tagliati degli spazi', () => {
    servizio
      .cerca('a1', {
        tabella: 'MOVIMENTI',
        da: '2022-01-01',
        cer: ' 150101 ',
        protocollo: '',
        controparte: '   ',
        pagina: 2,
      })
      .subscribe()
    const req = http.expectOne(r => r.url.endsWith('/archivio-importato/a1/righe'))
    expect(req.request.method).toBe('GET')
    expect(req.request.params.get('tabella')).toBe('MOVIMENTI')
    expect(req.request.params.get('da')).toBe('2022-01-01')
    expect(req.request.params.get('cer')).toBe('150101')
    expect(req.request.params.has('protocollo')).toBeFalse()
    expect(req.request.params.has('controparte')).toBeFalse()
    expect(req.request.params.get('pagina')).toBe('2')
    req.flush({ totale: 0, pagina: 2, dimensione: 50, righe: [] })
  })

  it('dettaglio e documenti: GET sugli id codificati', () => {
    servizio.dettaglio('r/1').subscribe()
    const d = http.expectOne(r => r.url.endsWith('/archivio-importato/righe/r%2F1'))
    expect(d.request.method).toBe('GET')
    d.flush({})
    servizio.documenti('a1').subscribe()
    const e = http.expectOne(r => r.url.endsWith('/archivio-importato/a1/documenti'))
    expect(e.request.method).toBe('GET')
    e.flush([])
  })

  it('scarica il pacchetto come blob e legge il nome dall intestazione', () => {
    let nome = ''
    servizio.scaricaPacchetto('a1').subscribe(f => (nome = f.nomeFile))
    const req = http.expectOne(r => r.url.endsWith('/archivio-importato/a1/pacchetto'))
    expect(req.request.method).toBe('GET')
    expect(req.request.responseType).toBe('blob')
    req.flush(new Blob(['PK']), {
      headers: { 'Content-Disposition': 'attachment; filename="archivio-WW00012022.zip"' },
    })
    expect(nome).toBe('archivio-WW00012022.zip')
  })

  it('scarica un documento col nome di ripiego se l intestazione manca', () => {
    let nome = ''
    servizio.scaricaDocumento('d1').subscribe(f => (nome = f.nomeFile))
    http
      .expectOne(r => r.url.endsWith('/archivio-importato/documenti/d1/contenuto'))
      .flush(new Blob(['x']))
    expect(nome).toBe('documento')
  })

  it('un nome file con caratteri strani non si usa', () => {
    expect(nomeFileDa('attachment; filename="../../etc/passwd"')).toBeNull()
    expect(nomeFileDa('attachment; filename=".bashrc"')).toBeNull()
    expect(nomeFileDa("attachment; filename*=UTF-8''..%2Fx.xml")).toBeNull()
    expect(nomeFileDa('attachment; filename="citt__.xml"; filename*=UTF-8\'\'citt%C3%A0.xml')).toBe(
      'città.xml'
    )
    expect(nomeFileDa(null)).toBeNull()
    expect(nomeFileDa('attachment; filename="mud 2022.xml"')).toBe('mud 2022.xml')
  })
})
