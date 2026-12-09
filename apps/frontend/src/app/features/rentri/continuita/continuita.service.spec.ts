import { TestBed } from '@angular/core/testing'
import { HttpClientTestingModule, HttpTestingController } from '@angular/common/http/testing'
import {
  ContinuitaService,
  PeriodoContinuita,
  codiceErrore,
  inContinuita,
  messaggioErroreContinuita,
  motivoPredefinito,
  StatoEnteVista,
} from './continuita.service'

const periodo = (chiuso: string | null): PeriodoContinuita => ({
  id: 'p',
  apertoIl: '2026-12-09T09:00:00.000Z',
  apertoDa: null,
  motivoApertura: 'x',
  statoEnteAllApertura: {},
  chiusoIl: chiuso,
  chiusoDa: null,
  motivoChiusura: null,
  elencoCompletoIl: null,
})

describe('inContinuita', () => {
  it('accetta lo stato, il periodo e i valori assenti', () => {
    expect(inContinuita(null)).toBeFalse()
    expect(inContinuita(undefined)).toBeFalse()
    expect(inContinuita({ periodoAperto: null })).toBeFalse()
    expect(inContinuita({ periodoAperto: periodo(null) })).toBeTrue()
    expect(inContinuita({ periodoAperto: periodo('2026-12-09T10:00:00.000Z') })).toBeFalse()
    expect(inContinuita(periodo(null))).toBeTrue()
    expect(inContinuita(periodo('2026-12-09T10:00:00.000Z'))).toBeFalse()
  })
})

describe('motivoPredefinito', () => {
  const vista = (fonte: 'PASSIVO' | 'DICHIARAZIONE'): StatoEnteVista => ({
    aggiornatoIl: '2026-12-09T10:00:00.000Z',
    continuitaConsigliata: true,
    servizi: [
      {
        servizio: 'FORMULARI',
        stato: 'NON_DISPONIBILE',
        dal: '2026-12-09T09:15:00.000Z',
        fonte,
        ultimoEsitoIl: null,
        messaggioEnte: null,
        manutenzioni: [],
        continuitaConsigliata: true,
      },
    ],
  })
  it('rilevato da WasteFlow per le verifiche, segnalato dall’amministrazione per una dichiarazione', () => {
    expect(motivoPredefinito(vista('PASSIVO'))).toMatch(/, rilevato da WasteFlow$/)
    expect(motivoPredefinito(vista('DICHIARAZIONE'))).toMatch(
      /, segnalato dall'amministrazione di WasteFlow$/
    )
  })
})

describe('errori della continuita', () => {
  it('legge il codice macchina dal filtro globale', () => {
    expect(codiceErrore({ error: { error: 'RENTRI_IN_CONTINUITA' } })).toBe('RENTRI_IN_CONTINUITA')
    expect(codiceErrore(null)).toBeNull()
  })

  it('traduce il 409 RENTRI_IN_CONTINUITA col testo del backend o con uno di ripiego', () => {
    expect(
      messaggioErroreContinuita(
        {
          status: 409,
          error: { error: 'RENTRI_IN_CONTINUITA', message: 'Emetti il FIR cartaceo.' },
        },
        'x'
      )
    ).toBe('Emetti il FIR cartaceo.')
    expect(
      messaggioErroreContinuita({ status: 409, error: { error: 'RENTRI_IN_CONTINUITA' } }, 'x')
    ).toContain('continuità RENTRI')
  })

  it('usa il ripiego se non c’è un messaggio', () => {
    expect(messaggioErroreContinuita({ status: 500 }, 'Ripiego')).toBe('Ripiego')
  })
})

describe('ContinuitaService', () => {
  let http: HttpTestingController
  let service: ContinuitaService

  beforeEach(() => {
    TestBed.configureTestingModule({ imports: [HttpClientTestingModule] })
    http = TestBed.inject(HttpTestingController)
    service = TestBed.inject(ContinuitaService)
  })
  afterEach(() => http.verify())

  it('legge stato e continuità', () => {
    let stato: unknown
    let cont: unknown
    service.statoEnte().subscribe(s => (stato = s))
    http
      .expectOne(r => r.method === 'GET' && r.url.endsWith('/rentri/stato-ente'))
      .flush({ servizi: [] })
    service.continuita().subscribe(c => (cont = c))
    http
      .expectOne(r => r.method === 'GET' && r.url.endsWith('/rentri/continuita'))
      .flush({ periodoAperto: null })
    expect(stato).toEqual({ servizi: [] })
    expect(cont).toEqual({ periodoAperto: null })
  })

  it('attiva e disattiva mandano il motivo solo se scritto', () => {
    service.attiva('  ').subscribe()
    const r = http.expectOne(x => x.url.endsWith('/rentri/continuita/attiva'))
    expect(r.request.body).toEqual({})
    r.flush({})
  })

  it('attiva col motivo, disattiva, riprova e non-dovuta', () => {
    service.attiva(' perché ').subscribe()
    const a = http.expectOne(r => r.url.endsWith('/continuita/attiva'))
    expect(a.request.body).toEqual({ motivo: 'perché' })
    a.flush({})
    service.disattiva().subscribe()
    http.expectOne(r => r.url.endsWith('/continuita/disattiva')).flush({})
    service.riprova('v1').subscribe()
    http.expectOne(r => r.url.endsWith('/riallineamento/v1/riprova')).flush({})
    service.nonDovuta('v1', 'm').subscribe()
    const n = http.expectOne(r => r.url.endsWith('/riallineamento/v1/non-dovuta'))
    expect(n.request.body).toEqual({ motivo: 'm' })
    n.flush({})
  })

  it('l’elenco passa il periodo come query solo se indicato', () => {
    service.elenco().subscribe()
    const senza = http.expectOne(r => r.url.endsWith('/rentri/riallineamento'))
    expect(senza.request.params.has('periodo')).toBeFalse()
    senza.flush({})
    service.elenco('p1').subscribe()
    const con = http.expectOne(r => r.url.endsWith('/rentri/riallineamento'))
    expect(con.request.params.get('periodo')).toBe('p1')
    con.flush({})
  })

  it('lo storico passa servizio e limite solo se indicati', () => {
    service.storico().subscribe()
    const a = http.expectOne(r => r.url.endsWith('/rentri/stato-ente/storico'))
    expect(a.request.params.keys().length).toBe(0)
    a.flush([])
    service.storico('FORMULARI', 20).subscribe()
    const b = http.expectOne(r => r.url.endsWith('/rentri/stato-ente/storico'))
    expect(b.request.params.get('servizio')).toBe('FORMULARI')
    expect(b.request.params.get('limite')).toBe('20')
    b.flush([])
  })
})
