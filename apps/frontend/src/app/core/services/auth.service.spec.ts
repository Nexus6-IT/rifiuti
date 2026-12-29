import { fakeAsync, TestBed, tick } from '@angular/core/testing'
import {
  HttpClientTestingModule,
  HttpTestingController,
  TestRequest,
} from '@angular/common/http/testing'
import { Router } from '@angular/router'
import { AuthService, RefreshTokenMancante, User, AuthResponse } from './auth.service'
import { environment } from '../../../environments/environment'

/**
 * Test di AuthService allineati all'API corrente (login dev, token in localStorage,
 * signal currentUser/isAuthenticated). Copre anche la resilienza al refresh:
 * un access token valido non deve MAI causare logout su errore transitorio.
 */
describe('AuthService', () => {
  let httpMock: HttpTestingController
  let routerSpy: jasmine.SpyObj<Router>
  const api = environment.apiUrl

  // Costruisce un access token JWT fittizio con il payload dato (header/sig fissi).
  const makeToken = (payload: Record<string, unknown>): string =>
    `hdr.${btoa(JSON.stringify(payload))}.sig`

  const validToken = (extra: Record<string, unknown> = {}): string =>
    makeToken({ id: 'user-1', email: 'admin@test.com', role: 'ADMIN', exp: futureExp(), ...extra })

  const futureExp = (): number => Math.floor(Date.now() / 1000) + 3600
  const pastExp = (): number => Math.floor(Date.now() / 1000) - 3600

  const mockUser: User = {
    id: 'user-1',
    email: 'admin@test.com',
    firstName: 'Admin',
    role: 'ADMIN',
  }

  beforeEach(() => {
    localStorage.clear()
    routerSpy = jasmine.createSpyObj('Router', ['navigate'])
    TestBed.configureTestingModule({
      imports: [HttpClientTestingModule],
      providers: [AuthService, { provide: Router, useValue: routerSpy }],
    })
    httpMock = TestBed.inject(HttpTestingController)
  })

  afterEach(() => {
    httpMock.verify()
    localStorage.clear()
  })

  // Costruisce il service DOPO l'eventuale setup di localStorage (initializeAuth
  // legge il token in costruttore).
  const makeService = (): AuthService => TestBed.inject(AuthService)
  /** Con un token valido il profilo si chiede subito dopo il costruttore. */
  const avvia = async (): Promise<AuthService> => {
    const service = makeService()
    await Promise.resolve()
    return service
  }

  it('should be created', () => {
    expect(makeService()).toBeTruthy()
  })

  describe('login (dev)', () => {
    it('salva i token e imposta lo stato autenticato', () => {
      const service = makeService()
      const resp: AuthResponse = {
        accessToken: 'at-123',
        refreshToken: 'rt-123',
        user: mockUser,
      }

      let emitted: AuthResponse | undefined
      service.login('admin@test.com').subscribe(r => (emitted = r))

      const req = httpMock.expectOne(`${api}/auth/dev/login`)
      expect(req.request.method).toBe('POST')
      expect(req.request.body).toEqual({ email: 'admin@test.com' })
      req.flush(resp)

      expect(emitted).toEqual(resp)
      expect(localStorage.getItem('accessToken')).toBe('at-123')
      expect(localStorage.getItem('refreshToken')).toBe('rt-123')
      expect(service.isAuthenticated()).toBe(true)
      // Il ruolo di casa non basta a mostrare le azioni: si aspetta quello nell'azienda attiva.
      expect(service.currentUser()).toEqual({ ...mockUser, role: undefined })
      expect(service.ruoloDiCasa()).toBe('ADMIN')
    })
  })

  describe('ruolo nell azienda attiva', () => {
    const azienda = (ruolo: string) => ({ id: 'c', ragioneSociale: 'C', partitaIva: '1', ruolo })

    it('un altro utente sullo stesso browser non eredita il ruolo del precedente', () => {
      const service = makeService()
      service.completeSpidLogin('a', 'r').subscribe()
      httpMock.expectOne(`${api}/auth/profile`).flush(mockUser)
      service.caricaRuolo().subscribe()
      httpMock.expectOne(`${api}/me/company`).flush(azienda('ADMIN'))
      expect(service.currentUser()?.role).toBe('ADMIN')

      service.clearSession()
      service.completeSpidLogin('b', 'r').subscribe()
      httpMock.expectOne(`${api}/auth/profile`).flush({ ...mockUser, id: 'user-2' })
      expect(service.currentUser()?.role).toBeUndefined()
    })
  })

  describe('loginWithSPID / loginWithCIE', () => {
    // Il nonce nel RelayState deve essere quello salvato in sessionStorage: e' il legame
    // fra il browser che parte e quello che torna (difesa dal login CSRF).
    const relayState = (url: string): string =>
      new URL(url, 'http://x').searchParams.get('RelayState') ?? ''

    beforeEach(() => sessionStorage.clear())

    it("loginWithSPID naviga all'avvio SPID con RelayState «ritorno.<percorso>.<nonce>»", () => {
      const servizio = makeService()
      const naviga = spyOn(servizio as never, 'naviga' as never)
      servizio.loginWithSPID('/fir/1')
      expect(naviga).toHaveBeenCalledTimes(1)
      const url = (naviga as unknown as jasmine.Spy).calls.mostRecent().args[0] as string
      expect(url).toContain('/auth/spid/login?')
      expect(new URL(url, 'http://x').searchParams.get('provider')).toBe('spid')
      const [prefisso, , nonce] = relayState(url).split('.')
      expect(prefisso).toBe('ritorno')
      expect(sessionStorage.getItem('loginNonce')).toBe(nonce)
    })

    it("loginWithCIE naviga all'avvio CIE con RelayState «ufficio.<nonce>»", () => {
      const servizio = makeService()
      const naviga = spyOn(servizio as never, 'naviga' as never)
      servizio.loginWithCIE()
      const url = (naviga as unknown as jasmine.Spy).calls.mostRecent().args[0] as string
      expect(url).toContain('/auth/spid/login?')
      expect(new URL(url, 'http://x').searchParams.get('provider')).toBe('cie')
      const [prefisso, nonce] = relayState(url).split('.')
      expect(prefisso).toBe('ufficio')
      expect(sessionStorage.getItem('loginNonce')).toBe(nonce)
    })
  })

  describe('cambio di azienda durante un impersonificazione', () => {
    it('senza refresh token nella risposta toglie quello precedente', () => {
      const service = makeService()
      localStorage.setItem('refreshToken', 'rt-vecchio')
      service.salvaTokenCambioAzienda({ accessToken: 'at-nuovo' })
      expect(localStorage.getItem('accessToken')).toBe('at-nuovo')
      expect(localStorage.getItem('refreshToken')).toBeNull()
    })

    it('uno switch normale salva anche il refresh token', () => {
      const service = makeService()
      service.salvaTokenCambioAzienda({ accessToken: 'a', refreshToken: 'r' })
      expect(localStorage.getItem('refreshToken')).toBe('r')
    })

    it('all uscita il super admin ritrova la propria sessione', () => {
      const service = makeService()
      localStorage.setItem('wf_impersonator_token', 'at-super')
      localStorage.setItem('wf_impersonator_refresh', 'rt-super')
      localStorage.setItem('wf_impersonating_name', 'Mario')
      service.salvaTokenCambioAzienda({ accessToken: 'at-switch' })

      service.ripristinaSessioneImpersonatore()

      expect(localStorage.getItem('accessToken')).toBe('at-super')
      expect(localStorage.getItem('refreshToken')).toBe('rt-super')
      expect(localStorage.getItem('wf_impersonator_token')).toBeNull()
      expect(localStorage.getItem('wf_impersonator_refresh')).toBeNull()
      expect(localStorage.getItem('wf_impersonating_name')).toBeNull()
    })
  })

  describe('logout', () => {
    it('chiama /auth/logout, pulisce la sessione e reindirizza a /login', () => {
      const service = makeService()
      localStorage.setItem('accessToken', 'at')
      localStorage.setItem('refreshToken', 'rt')

      service.logout().subscribe()

      const req = httpMock.expectOne(`${api}/auth/logout`)
      expect(req.request.method).toBe('POST')
      // Senza il refresh token il backend risponde 400 e la sessione sul server resta valida.
      expect(req.request.body).toEqual({ refreshToken: 'rt' })
      req.flush(null)

      expect(localStorage.getItem('accessToken')).toBeNull()
      expect(localStorage.getItem('refreshToken')).toBeNull()
      expect(service.isAuthenticated()).toBe(false)
      expect(routerSpy.navigate).toHaveBeenCalledWith(['/login'])
    })

    it('server irraggiungibile o in errore: il logout locale riesce comunque', () => {
      for (const rispondi of [
        (r: TestRequest) => r.error(new ProgressEvent('error')),
        (r: TestRequest) => r.flush('x', { status: 500, statusText: 'Errore' }),
      ]) {
        const service = makeService()
        localStorage.setItem('accessToken', 'at')
        localStorage.setItem('refreshToken', 'rt')

        service.logout().subscribe()
        rispondi(httpMock.expectOne(`${api}/auth/logout`))

        expect(localStorage.getItem('refreshToken')).toBeNull()
        expect(routerSpy.navigate).toHaveBeenCalledWith(['/login'])
      }
    })

    it('server che non risponde mai: dopo 5 secondi il logout locale riesce comunque', fakeAsync(() => {
      const service = makeService()
      localStorage.setItem('accessToken', 'at')
      localStorage.setItem('refreshToken', 'rt')

      service.logout().subscribe()
      const req = httpMock.expectOne(`${api}/auth/logout`)
      tick(5000)

      expect(req.cancelled).toBe(true)
      expect(localStorage.getItem('accessToken')).toBeNull()
      expect(routerSpy.navigate).toHaveBeenCalledWith(['/login'])
    }))
  })

  for (const [status, resta] of [
    [0, true],
    [502, true],
    [401, false],
  ] as const) {
    it(`all apertura, rinnovo con ${status}: la sessione ${resta ? 'resta' : 'si chiude'}`, async () => {
      localStorage.setItem('accessToken', validToken())
      localStorage.setItem('refreshToken', 'rt')
      await avvia()
      httpMock
        .expectOne(`${api}/auth/profile`)
        .flush(null, { status: 401, statusText: 'Unauthorized' })
      const rinnovo = httpMock.expectOne(`${api}/auth/refresh`)
      if (status === 0) rinnovo.error(new ProgressEvent('error'))
      else rinnovo.flush(null, { status, statusText: 'KO' })
      expect(localStorage.getItem('refreshToken')).toBe(resta ? 'rt' : null)
    })
  }

  describe('logout con il telefono sottoscritto agli avvisi (P8)', () => {
    afterEach(() => localStorage.removeItem('wasteflow.push.ufficio.endpoint'))

    it('toglie PRIMA il telefono dal server (serve il token), poi chiude la sessione', () => {
      const service = makeService()
      localStorage.setItem('accessToken', 'at')
      localStorage.setItem(
        'wasteflow.push.ufficio.endpoint',
        'https://fcm.googleapis.com/fcm/send/abcdefgh'
      )

      service.logout().subscribe()

      // Finche' la rimozione non risponde, la sessione e /auth/logout non si toccano.
      httpMock.expectNone(`${api}/auth/logout`)
      expect(localStorage.getItem('accessToken')).toBe('at')
      httpMock.expectOne(`${api}/push/sottoscrizione/annulla`).flush(null)

      httpMock.expectOne(`${api}/auth/logout`).flush(null)
      expect(localStorage.getItem('accessToken')).toBeNull()
    })

    it('se la rimozione fallisce il logout avviene comunque', () => {
      const service = makeService()
      localStorage.setItem('accessToken', 'at')
      localStorage.setItem(
        'wasteflow.push.ufficio.endpoint',
        'https://fcm.googleapis.com/fcm/send/abcdefgh'
      )
      service.logout().subscribe()
      httpMock
        .expectOne(`${api}/push/sottoscrizione/annulla`)
        .flush('x', { status: 500, statusText: 'Errore' })
      httpMock.expectOne(`${api}/auth/logout`).flush(null)
      expect(routerSpy.navigate).toHaveBeenCalledWith(['/login'])
    })

    it('se la rimozione non risponde, dopo 2 secondi parte il logout col suo tempo intero', fakeAsync(() => {
      const service = makeService()
      localStorage.setItem('accessToken', 'at')
      localStorage.setItem('refreshToken', 'rt')
      localStorage.setItem(
        'wasteflow.push.ufficio.endpoint',
        'https://fcm.googleapis.com/fcm/send/abcdefgh'
      )
      service.logout().subscribe()
      const rimozione = httpMock.expectOne(`${api}/push/sottoscrizione/annulla`)

      tick(2000)
      expect(rimozione.cancelled).toBe(true)
      const req = httpMock.expectOne(`${api}/auth/logout`)
      expect(req.request.body).toEqual({ refreshToken: 'rt' })

      // I 2 secondi della rimozione non si tolgono ai 5 del logout.
      tick(4999)
      expect(req.cancelled).toBeFalsy()
      tick(1)
      expect(req.cancelled).toBe(true)
      expect(localStorage.getItem('accessToken')).toBeNull()
      expect(routerSpy.navigate).toHaveBeenCalledWith(['/login'])
    }))
  })

  describe('isTokenValid', () => {
    it('true con token non scaduto', () => {
      const service = makeService()
      localStorage.setItem('accessToken', validToken())
      expect(service.isTokenValid()).toBe(true)
    })

    it('false con token scaduto', () => {
      const service = makeService()
      localStorage.setItem('accessToken', makeToken({ id: 'x', exp: pastExp() }))
      expect(service.isTokenValid()).toBe(false)
    })

    it('false senza token', () => {
      expect(makeService().isTokenValid()).toBe(false)
    })

    it('false con token malformato', () => {
      const service = makeService()
      localStorage.setItem('accessToken', 'non-un-jwt')
      expect(service.isTokenValid()).toBe(false)
    })
  })

  describe('clearSession', () => {
    it('rimuove le chiavi di sessione e azzera lo stato (senza toccare altre chiavi)', () => {
      const service = makeService()
      localStorage.setItem('accessToken', 'at')
      localStorage.setItem('refreshToken', 'rt')
      localStorage.setItem('altro', 'da-preservare')

      service.clearSession()

      expect(localStorage.getItem('accessToken')).toBeNull()
      expect(localStorage.getItem('refreshToken')).toBeNull()
      expect(localStorage.getItem('altro')).toBe('da-preservare')
      expect(service.isAuthenticated()).toBe(false)
      expect(service.currentUser()).toBeNull()
    })
  })

  describe('initializeAuth (resilienza al refresh/deep-link)', () => {
    it('con token valido autentica ottimisticamente e idrata da /auth/profile', async () => {
      localStorage.setItem('accessToken', validToken())
      const service = await avvia()

      // Autenticazione ottimistica immediata dal token, prima della risposta.
      expect(service.isAuthenticated()).toBe(true)
      expect(service.currentUser()?.id).toBe('user-1')

      const req = httpMock.expectOne(`${api}/auth/profile`)
      req.flush(mockUser)
      expect(service.currentUser()?.firstName).toBe('Admin')
    })

    it('su errore 5xx transitorio NON cancella la sessione (token preservati)', async () => {
      localStorage.setItem('accessToken', validToken())
      localStorage.setItem('refreshToken', 'rt')
      const service = await avvia()

      const req = httpMock.expectOne(`${api}/auth/profile`)
      req.flush('boom', { status: 500, statusText: 'Server Error' })

      // Il fix: nessun logout su errore non-401.
      expect(localStorage.getItem('accessToken')).not.toBeNull()
      expect(service.isAuthenticated()).toBe(true)
      expect(routerSpy.navigate).not.toHaveBeenCalled()
    })

    it('con token scaduto rinnova prima di chiedere il profilo', () => {
      localStorage.setItem('accessToken', makeToken({ id: 'user-1', exp: pastExp() }))
      localStorage.setItem('refreshToken', 'rt')
      makeService()
      httpMock.expectNone(`${api}/auth/profile`)
      const nuovo = validToken()
      httpMock.expectOne(`${api}/auth/refresh`).flush({ accessToken: nuovo })
      httpMock.expectOne(`${api}/auth/profile`).flush(mockUser)
      expect(localStorage.getItem('accessToken')).toBe(nuovo)
    })

    for (const [dove, esci] of [
      ['qui', (s: AuthService) => s.clearSession()],
      ['da un altra scheda', () => localStorage.clear()],
    ] as [string, (s: AuthService) => void][]) {
      for (const status of [200, 502]) {
        it(`uscita ${dove} col rinnovo in volo (${status}): la sessione non torna`, () => {
          localStorage.setItem('accessToken', makeToken({ id: 'user-1', exp: pastExp() }))
          localStorage.setItem('refreshToken', 'rt')
          const service = makeService()
          let errore: unknown
          service.refreshAccessToken().subscribe({ error: e => (errore = e) })
          const rinnovo = httpMock.expectOne(`${api}/auth/refresh`)
          esci(service)
          if (status === 200) rinnovo.flush({ accessToken: validToken() })
          else rinnovo.flush(null, { status, statusText: 'KO' })

          expect(errore).toBeInstanceOf(RefreshTokenMancante)
          expect(localStorage.length).toBe(0)
          expect(service.currentUser()).toBeNull()
          expect(service.isAuthenticated()).toBeFalse()
        })
      }
    }

    it('rinnovo senza risposta: dopo 15 secondi si chiude, la sessione resta e si puo ritentare', fakeAsync(() => {
      localStorage.setItem('accessToken', makeToken({ id: 'user-1', exp: pastExp() }))
      localStorage.setItem('refreshToken', 'rt')
      const service = makeService()
      const rinnovo = httpMock.expectOne(`${api}/auth/refresh`)
      tick(14_999)
      expect(rinnovo.cancelled).toBeFalse()
      tick(1)
      expect(rinnovo.cancelled).toBeTrue()
      expect(localStorage.getItem('refreshToken')).toBe('rt')
      expect(service.currentUser()?.id).toBe('user-1')

      service.refreshAccessToken().subscribe()
      httpMock.expectOne(`${api}/auth/refresh`).flush({ accessToken: validToken() })
    }))

    it('profilo dell avvio arrivato dopo l uscita: l utente non torna', async () => {
      localStorage.setItem('accessToken', validToken())
      const service = await avvia()
      const profilo = httpMock.expectOne(`${api}/auth/profile`)
      service.clearSession()
      profilo.flush(mockUser)
      expect(service.currentUser()).toBeNull()
      expect(service.isAuthenticated()).toBeFalse()
    })

    for (const status of [200, 401]) {
      it(`login fatto mentre si rinnova la sessione vecchia (${status}): resta quella nuova`, () => {
        localStorage.setItem('accessToken', makeToken({ id: 'user-1', exp: pastExp() }))
        localStorage.setItem('refreshToken', 'rt')
        const service = makeService()
        const rinnovo = httpMock.expectOne(`${api}/auth/refresh`)
        const nuovo = validToken({ id: 'user-2' })
        service.completeSpidLogin(nuovo, 'rt-nuovo').subscribe()
        if (status === 200) rinnovo.flush({ accessToken: 'della-vecchia' })
        else rinnovo.flush(null, { status, statusText: 'KO' })

        expect(localStorage.getItem('accessToken')).toBe(nuovo)
        expect(localStorage.getItem('refreshToken')).toBe('rt-nuovo')
        httpMock.match(`${api}/auth/profile`).forEach(r => r.flush({ ...mockUser, id: 'user-2' }))
        expect(service.currentUser()?.id).toBe('user-2')
      })
    }

    it('su 401 tenta il refresh e ripristina la sessione', async () => {
      localStorage.setItem('accessToken', validToken())
      localStorage.setItem('refreshToken', 'rt')
      const service = await avvia()

      httpMock
        .expectOne(`${api}/auth/profile`)
        .flush('unauthorized', { status: 401, statusText: 'Unauthorized' })

      const refreshReq = httpMock.expectOne(`${api}/auth/refresh`)
      expect(refreshReq.request.body).toEqual({ refreshToken: 'rt' })
      refreshReq.flush({ accessToken: 'at-nuovo', expiresIn: 900 })

      httpMock.expectOne(`${api}/auth/profile`).flush(mockUser)

      expect(service.currentUser()?.firstName).toBe('Admin')
      expect(service.isAuthenticated()).toBe(true)
    })
  })
})
