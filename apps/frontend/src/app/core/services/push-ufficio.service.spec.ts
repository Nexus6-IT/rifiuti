import { HttpClientTestingModule, HttpTestingController } from '@angular/common/http/testing'
import { TestBed } from '@angular/core/testing'
import { environment } from '../../../environments/environment'
import {
  CHIAVE_ENDPOINT_UFFICIO,
  PORTA_PUSH_UFFICIO,
  PushUfficioService,
} from './push-ufficio.service'
import { portaFinta } from './push-ufficio.testing'

const base = `${environment.apiUrl}/push`
const EP = 'https://fcm.googleapis.com/fcm/send/xyz-123456789'

describe('PushUfficioService (avvisi sul telefono dell amministratore)', () => {
  let http: HttpTestingController

  const crea = (porta = portaFinta()) => {
    TestBed.configureTestingModule({
      imports: [HttpClientTestingModule],
      providers: [{ provide: PORTA_PUSH_UFFICIO, useValue: porta }],
    })
    http = TestBed.inject(HttpTestingController)
    return { servizio: TestBed.inject(PushUfficioService), porta }
  }
  const attendi = () => new Promise(r => setTimeout(r))

  beforeEach(() => localStorage.removeItem(CHIAVE_ENDPOINT_UFFICIO))
  afterEach(() => {
    http.verify()
    localStorage.removeItem(CHIAVE_ENDPOINT_UFFICIO)
  })

  it('browser senza push: non supportato, nessuna richiesta', async () => {
    const { servizio } = crea(portaFinta({ supportato: false }))
    expect(await servizio.aggiorna()).toBe('non-supportato')
  })

  it('iPhone nel browser: serve l installazione sulla Home', async () => {
    const { servizio } = crea(portaFinta({ supportato: false, installare: true }))
    expect(await servizio.aggiorna()).toBe('installare')
  })

  it('permesso negato: nessuna richiesta al server', async () => {
    const { servizio } = crea(portaFinta({ permesso: 'denied' }))
    expect(await servizio.aggiorna()).toBe('negato')
  })

  it('server senza chiavi: non disponibile', async () => {
    const { servizio } = crea()
    const p = servizio.aggiorna()
    await attendi()
    http.expectOne(`${base}/configurazione`).flush({ disponibile: false, chiavePubblica: null })
    expect(await p).toBe('non-disponibile')
  })

  it('permesso non ancora dato: spento', async () => {
    const { servizio } = crea()
    const p = servizio.aggiorna()
    await attendi()
    http.expectOne(`${base}/configurazione`).flush({ disponibile: true, chiavePubblica: 'k' })
    expect(await p).toBe('spento')
  })

  it('permesso dato e sottoscrizione del browser presente: acceso', async () => {
    const { servizio } = crea(portaFinta({ permesso: 'granted', endpoint: EP }))
    const p = servizio.aggiorna()
    await attendi()
    http.expectOne(`${base}/configurazione`).flush({ disponibile: true, chiavePubblica: 'k' })
    expect(await p).toBe('acceso')
  })

  it('attiva: permesso, worker, sottoscrizione e PUT col canale ufficio; ricorda l endpoint', async () => {
    const { servizio, porta } = crea()
    const p = servizio.attiva()
    await attendi()
    http.expectOne(`${base}/configurazione`).flush({ disponibile: true, chiavePubblica: 'CHIAVE' })
    await attendi()
    await attendi()
    const put = http.expectOne(`${base}/sottoscrizione`)
    expect(put.request.method).toBe('PUT')
    expect(put.request.body).toEqual({ endpoint: EP, canale: 'ufficio' })
    put.flush(null, { status: 204, statusText: 'No Content' })
    expect(await p).toBe('acceso')
    expect(porta.chiamate).toEqual(['chiediPermesso', 'registra', 'sottoscrivi:CHIAVE'])
    expect(localStorage.getItem(CHIAVE_ENDPOINT_UFFICIO)).toBe(EP)
  })

  it('attiva con permesso rifiutato: niente sottoscrizione', async () => {
    const { servizio, porta } = crea(portaFinta({ risposta: 'denied' }))
    const p = servizio.attiva()
    await attendi()
    http.expectOne(`${base}/configurazione`).flush({ disponibile: true, chiavePubblica: 'K' })
    expect(await p).toBe('negato')
    expect(porta.chiamate).toEqual(['chiediPermesso'])
  })

  it('503 dal server: non disponibile, senza errore', async () => {
    const { servizio } = crea()
    const p = servizio.attiva()
    await attendi()
    http.expectOne(`${base}/configurazione`).flush({ disponibile: true, chiavePubblica: 'K' })
    await attendi()
    await attendi()
    http
      .expectOne(`${base}/sottoscrizione`)
      .flush({ codice: 'PUSH_NON_DISPONIBILE' }, { status: 503, statusText: 'x' })
    expect(await p).toBe('non-disponibile')
  })

  it('disattiva: POST annulla e rimozione dal browser', async () => {
    const { servizio, porta } = crea(portaFinta({ permesso: 'granted', endpoint: EP }))
    localStorage.setItem(CHIAVE_ENDPOINT_UFFICIO, EP)
    const p = servizio.disattiva()
    await attendi()
    const r = http.expectOne(`${base}/sottoscrizione/annulla`)
    expect(r.request.body).toEqual({ endpoint: EP })
    r.flush(null, { status: 204, statusText: 'No Content' })
    expect(await p).toBe('spento')
    expect(porta.chiamate).toContain('annullaLocale')
    expect(localStorage.getItem(CHIAVE_ENDPOINT_UFFICIO)).toBeNull()
  })

  it('preferenze: PUT col solo campo avvisiUfficio', () => {
    const { servizio } = crea()
    servizio.impostaAvvisiUfficio(false).subscribe()
    const r = http.expectOne(`${base}/preferenze`)
    expect(r.request.method).toBe('PUT')
    expect(r.request.body).toEqual({ avvisiUfficio: false })
    r.flush({ giroModificato: true, avvisiUfficio: false })
  })

  describe('prima del logout', () => {
    it('senza sottoscrizione e sincrono e non fa richieste', () => {
      const { servizio } = crea()
      let fatto = false
      servizio.rimuoviPrimaDelLogout().subscribe(() => (fatto = true))
      expect(fatto).toBeTrue()
    })

    it('con sottoscrizione toglie il telefono dal server; un errore non blocca il logout', () => {
      const { servizio, porta } = crea()
      localStorage.setItem(CHIAVE_ENDPOINT_UFFICIO, EP)
      let fatto = false
      servizio.rimuoviPrimaDelLogout().subscribe(() => (fatto = true))
      const r = http.expectOne(`${base}/sottoscrizione/annulla`)
      expect(r.request.body).toEqual({ endpoint: EP })
      r.flush('x', { status: 500, statusText: 'Errore' })
      expect(fatto).toBeTrue()
      expect(porta.chiamate).toContain('annullaLocale')
      expect(localStorage.getItem(CHIAVE_ENDPOINT_UFFICIO)).toBeNull()
    })
  })
})
