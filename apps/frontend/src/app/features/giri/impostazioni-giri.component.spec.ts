import { HttpClientTestingModule, HttpTestingController } from '@angular/common/http/testing'
import { signal } from '@angular/core'
import { ComponentFixture, TestBed } from '@angular/core/testing'
import { provideNoopAnimations } from '@angular/platform-browser/animations'
import { environment } from '../../../environments/environment'
import { AuthService } from '../../core/services/auth.service'
import { ToastService } from '../../core/services/toast.service'
import { ImpostazioniGiriComponent } from './impostazioni-giri.component'
import { Deposito, Zona } from './impostazioni-giri.service'

const api = environment.apiUrl

const zona = (p: Partial<Zona> = {}): Zona => ({
  id: 'z1',
  nome: 'Nord',
  giorni: [2, 4],
  comuni: [{ codiceIstat: '015146', nome: 'Milano', provincia: 'MI' }],
  automezziPreferiti: [{ id: 'a9', targa: 'ZZ999ZZ' }],
  versione: 3,
  ...p,
})
const deposito = (p: Partial<Deposito> = {}): Deposito => ({
  trasportatoreId: 't1',
  ragioneSociale: 'Trasporti Bianchi',
  sedeId: 's1',
  indirizzo: 'Via Po 1, Lodi',
  predefinito: false,
  sediDisponibili: [
    { id: 's1', etichetta: 'Piazzale Lodi' },
    { id: 's2', etichetta: 'Capannone Crema' },
  ],
  ...p,
})

describe('ImpostazioniGiriComponent', () => {
  let fixture: ComponentFixture<ImpostazioniGiriComponent>
  let http: HttpTestingController
  let toast: jasmine.SpyObj<ToastService>

  const q = <T extends HTMLElement = HTMLElement>(id: string): T | null =>
    document.body.querySelector<T>(`[data-testid="${id}"]`)
  const testo = (id: string): string => q(id)?.textContent?.trim() ?? ''
  const premi = (id: string): void => {
    const e = q(id)!
    const b = e instanceof HTMLButtonElement ? e : e.querySelector('button')!
    b.click()
    fixture.detectChanges()
  }
  const spunta = (id: string): void => {
    q<HTMLInputElement>(id)!.click()
    fixture.detectChanges()
  }
  const scrivi = (id: string, valore: string): void => {
    const campo = q<HTMLInputElement>(id)!
    campo.value = valore
    campo.dispatchEvent(new Event('input'))
    fixture.detectChanges()
  }

  async function crea(
    zone: Zona[] = [zona()],
    depositi: Deposito[] = [deposito()],
    ruolo = 'ADMIN'
  ): Promise<void> {
    toast = jasmine.createSpyObj<ToastService>('ToastService', ['success', 'error', 'info', 'warn'])
    await TestBed.configureTestingModule({
      imports: [ImpostazioniGiriComponent, HttpClientTestingModule],
      providers: [
        provideNoopAnimations(),
        { provide: ToastService, useValue: toast },
        { provide: AuthService, useValue: { currentUser: signal({ role: ruolo }) } },
      ],
    }).compileComponents()
    http = TestBed.inject(HttpTestingController)
    fixture = TestBed.createComponent(ImpostazioniGiriComponent)
    fixture.detectChanges()
    http.expectOne(`${api}/giri/zone`).flush({ zone })
    http.expectOne(`${api}/giri/depositi`).flush({ depositi })
    http
      .expectOne(`${api}/pese/automezzi`)
      .flush({ righe: [{ id: 'a1', targa: 'AB123CD' }], permessi: {} })
    fixture.detectChanges()
  }

  afterEach(() => {
    http.verify()
    fixture.destroy()
  })

  it('elenca le zone con giorni, comuni e mezzi', async () => {
    await crea()
    const riga = testo('ig-zona-z1')
    for (const atteso of ['Nord', 'Mar, Gio', 'Milano (MI)', 'ZZ999ZZ']) {
      expect(riga).toContain(atteso)
    }
  })

  it('nuova zona: i giorni selezionati vanno nel body come [1,3,5]', async () => {
    await crea([])
    premi('ig-nuova')
    scrivi('ig-nome', '  Sud  ')
    spunta('ig-giorno-5')
    spunta('ig-giorno-1')
    spunta('ig-giorno-3')
    fixture.componentInstance.aggiungiComune({
      code: '098031',
      name: 'Lodi',
      provinciaSigla: 'LO',
    })
    fixture.detectChanges()
    spunta('ig-mezzo-a1')
    premi('ig-salva')
    const post = http.expectOne(`${api}/giri/zone`)
    expect(post.request.method).toBe('POST')
    expect(post.request.body).toEqual({
      nome: 'Sud',
      giorni: [1, 3, 5],
      codiciIstat: ['098031'],
      automezziIds: ['a1'],
    })
    post.flush(zona())
    http.expectOne(`${api}/giri/zone`).flush({ zone: [zona()] })
    fixture.detectChanges()
    expect(q('ig-form')).toBeNull()
  })

  it('senza nome o senza giorni non parte nulla', async () => {
    await crea([])
    premi('ig-nuova')
    premi('ig-salva')
    expect(testo('ig-errore-form')).toBe('Indica il nome della zona.')
    scrivi('ig-nome', 'Sud')
    premi('ig-salva')
    expect(testo('ig-errore-form')).toBe('Scegli almeno un giorno.')
  })

  it('modifica: PUT con la versione e coi mezzi già preferiti anche se fuori elenco', async () => {
    await crea()
    premi('ig-modifica-z1')
    premi('ig-togli-015146')
    premi('ig-salva')
    const put = http.expectOne(`${api}/giri/zone/z1`)
    expect(put.request.method).toBe('PUT')
    expect(put.request.body).toEqual({
      nome: 'Nord',
      giorni: [2, 4],
      codiciIstat: [],
      automezziIds: ['a9'],
      versione: 3,
    })
    put.flush(zona())
    http.expectOne(`${api}/giri/zone`).flush({ zone: [zona()] })
  })

  it('409 sulla versione: messaggio e nuova GET', async () => {
    await crea()
    premi('ig-modifica-z1')
    premi('ig-salva')
    http
      .expectOne(`${api}/giri/zone/z1`)
      .flush({ error: 'ZONA_MODIFICATA' }, { status: 409, statusText: 'Conflict' })
    http.expectOne(`${api}/giri/zone`).flush({ zone: [zona({ versione: 4 })] })
    fixture.detectChanges()
    expect(testo('ig-errore')).toBe('La zona è stata modificata da un altro utente: ricarico.')
    expect(q('ig-form')).toBeNull()
  })

  it('409 per un comune di un’altra zona: messaggio del backend e form aperto', async () => {
    await crea()
    premi('ig-modifica-z1')
    premi('ig-salva')
    http
      .expectOne(`${api}/giri/zone/z1`)
      .flush(
        { error: 'COMUNE_GIA_IN_ZONA', message: 'Milano è già nella zona «Est».' },
        { status: 409, statusText: 'Conflict' }
      )
    fixture.detectChanges()
    expect(testo('ig-errore-form')).toBe('Milano è già nella zona «Est».')
    expect(q('ig-form')).not.toBeNull()
  })

  it('elimina dopo conferma e rilegge', async () => {
    await crea()
    premi('ig-elimina-z1')
    premi('ig-elimina-conferma')
    const del = http.expectOne(`${api}/giri/zone/z1`)
    expect(del.request.method).toBe('DELETE')
    del.flush(null, { status: 204, statusText: 'No Content' })
    http.expectOne(`${api}/giri/zone`).flush({ zone: [] })
  })

  it('cerca i comuni da due caratteri e non ripropone quelli già scelti', async () => {
    await crea()
    premi('ig-modifica-z1')
    const c = fixture.componentInstance
    c.cercaComuni({ query: 'M' })
    c.cercaComuni({ query: 'Mi' })
    http
      .expectOne(r => r.url === `${api}/reference-data/comuni`)
      .flush([
        { code: '015146', name: 'Milano', provinciaSigla: 'MI' },
        { code: '098031', name: 'Lodi', provinciaSigla: 'LO' },
      ])
    expect(c.suggerimenti().map(s => s.etichetta)).toEqual(['Lodi (LO)'])
  })

  it('ricerca dei comuni rifiutata: lo dice', async () => {
    await crea()
    premi('ig-nuova')
    fixture.componentInstance.cercaComuni({ query: 'Mi' })
    http
      .expectOne(r => r.url === `${api}/reference-data/comuni`)
      .flush({}, { status: 403, statusText: 'Forbidden' })
    fixture.detectChanges()
    expect(testo('ig-errore-comuni')).toBe('Ricerca dei comuni non disponibile.')
  })

  const scegliDeposito = (valore: string): void => {
    const select = q<HTMLSelectElement>('ig-deposito-t1')!
    select.value = Array.from(select.options).find(o => o.textContent!.trim() === valore)!.value
    select.dispatchEvent(new Event('change'))
    fixture.detectChanges()
  }

  /** `ngModel` scrive nel DOM in un microtask. */
  const assesta = async (): Promise<void> => {
    fixture.detectChanges()
    await fixture.whenStable()
  }

  it('deposito «Sede principale» → sedeId null', async () => {
    await crea()
    await assesta()
    scegliDeposito('Sede principale')
    const put = http.expectOne(`${api}/giri/depositi/t1`)
    expect(put.request.method).toBe('PUT')
    expect(put.request.body).toEqual({ sedeId: null })
    put.flush(deposito({ predefinito: true }))
  })

  it('deposito non salvato: la scelta torna quella di prima', async () => {
    await crea()
    await assesta()
    scegliDeposito('Capannone Crema')
    const put = http.expectOne(`${api}/giri/depositi/t1`)
    expect(put.request.body).toEqual({ sedeId: 's2' })
    put.flush({}, { status: 500, statusText: 'Errore' })
    await assesta()
    const select = q<HTMLSelectElement>('ig-deposito-t1')!
    expect(select.options[select.selectedIndex].textContent!.trim()).toBe('Piazzale Lodi')
    expect(toast.error).toHaveBeenCalled()
  })

  it('chi non può scrivere non ha comandi', async () => {
    await crea([zona()], [deposito()], 'VIEWER')
    expect(q('ig-nuova')).toBeNull()
    expect(q('ig-modifica-z1')).toBeNull()
    expect(q<HTMLSelectElement>('ig-deposito-t1')!.disabled).toBeTrue()
  })
})
