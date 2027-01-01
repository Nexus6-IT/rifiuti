import { TestBed } from '@angular/core/testing';
import { provideHttpClient, withInterceptors } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';
import { ArchivioGiro } from './archivio-giro';
import { ArchivioGiroMemoria } from './archivio-giro.memoria';
import { authInterceptor } from './auth.interceptor';
import { CHIAVE_REVOCHE, RevocheSospese } from './revoche-sospese';
import { CHIAVE_SESSIONE, SessioneService } from './sessione.service';

describe('«Esci» senza rete: la revoca sul server si ripete', () => {
  const RINNOVO = '/api/v1/auth/refresh';
  const LOGOUT = '/api/v1/auth/logout';
  const fraUnMese = () => Math.floor(Date.now() / 1000) + 30 * 86400;
  const jwt = (sub: string, n: string, exp = fraUnMese()) =>
    `h.${btoa(JSON.stringify({ sub, n, exp, tenantId: 'A' }))}.s`;

  let sessione: SessioneService;
  let revoche: RevocheSospese;
  let http: HttpTestingController;

  const coda = () => localStorage.getItem(CHIAVE_REVOCHE) ?? '';
  const salvata = () => JSON.parse(localStorage.getItem(CHIAVE_SESSIONE) ?? 'null');
  const attesa = () => new Promise<void>((r) => setTimeout(r));
  const entra = (sub: string, n: string, refresh = jwt(sub, `r${n}`)) =>
    sessione.salvaDaFragment(`#accessToken=${jwt(sub, n)}&refreshToken=${refresh}`);
  const giu = (url: string, status = 0) =>
    http.expectOne(url).flush(null, { status, statusText: status ? 'Errore' : 'Unknown Error' });
  const tornaLaRete = async () => {
    window.dispatchEvent(new Event('online'));
    await attesa();
  };
  /** «Esci» con la rete assente; restituisce il refresh token della sessione uscita. */
  const esciSenzaRete = async (status = 0) => {
    const refresh = salvata().refreshToken as string;
    sessione.esci().subscribe();
    giu(LOGOUT, status);
    await attesa();
    return refresh;
  };

  beforeEach(() => {
    localStorage.clear();
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(withInterceptors([authInterceptor])),
        provideHttpClientTesting(),
        provideRouter([{ path: 'login', children: [] }]),
        { provide: ArchivioGiro, useValue: new ArchivioGiroMemoria() },
      ],
    });
    sessione = TestBed.inject(SessioneService);
    revoche = TestBed.inject(RevocheSospese);
    http = TestBed.inject(HttpTestingController);
    revoche.avvia();
    entra('u1', '1');
  });

  afterEach(() => {
    http.verify();
    vi.useRealTimers();
  });

  it.each([0, 503, 429])(
    'stato %i: la sessione si chiude subito e resta solo il token da revocare',
    async (status) => {
      const refresh = await esciSenzaRete(status);
      expect(sessione.autenticato()).toBe(false);
      expect(salvata()).toBeNull();
      expect(JSON.parse(coda())).toEqual([refresh]);
    },
  );

  it('al ritorno della rete revoca quella sessione e cancella il token', async () => {
    const refresh = await esciSenzaRete();
    await tornaLaRete();
    const rinnovo = http.expectOne(RINNOVO);
    expect(rinnovo.request.body).toEqual({ refreshToken: refresh });
    rinnovo.flush({ accessToken: jwt('u1', 'fresco') });
    await attesa();
    const logout = http.expectOne(LOGOUT);
    expect(logout.request.body).toEqual({ refreshToken: refresh });
    expect(logout.request.headers.get('Authorization')).toBe(`Bearer ${jwt('u1', 'fresco')}`);
    logout.flush({});
    await attesa();
    expect(coda()).toBe('');
  });

  it.each(['u1', 'u2'])('con una sessione nuova di %s sul telefono non la tocca', async (chi) => {
    const vecchio = await esciSenzaRete();
    entra(chi, '2');
    await tornaLaRete();
    http.expectOne(RINNOVO).flush({ accessToken: jwt('u1', 'fresco') });
    await attesa();
    const logout = http.expectOne(LOGOUT);
    expect(logout.request.body).toEqual({ refreshToken: vecchio });
    expect(logout.request.headers.get('Authorization')).toBe(`Bearer ${jwt('u1', 'fresco')}`);
    logout.flush({}, { status: 401, statusText: 'No' });
    await attesa();
    expect(sessione.autenticato()).toBe(true);
    expect(salvata().accessToken).toBe(jwt(chi, '2'));
  });

  it('token gia’ revocato dal server (nuovo accesso): si butta, la sessione nuova resta', async () => {
    await esciSenzaRete();
    entra('u1', '2');
    await tornaLaRete();
    giu(RINNOVO, 401);
    await attesa();
    expect(coda()).toBe('');
    expect(sessione.autenticato()).toBe(true);
    expect(salvata().accessToken).toBe(jwt('u1', '2'));
  });

  it('rete ancora assente: il token resta per il prossimo giro', async () => {
    const refresh = await esciSenzaRete();
    await tornaLaRete();
    giu(RINNOVO);
    await attesa();
    await tornaLaRete();
    http.expectOne(RINNOVO).flush({ accessToken: jwt('u1', 'fresco') });
    await attesa();
    giu(LOGOUT, 502);
    await attesa();
    expect(JSON.parse(coda())).toEqual([refresh]);
  });

  it('all’avvio dell’app riprova cio’ che era rimasto', async () => {
    await esciSenzaRete();
    revoche.avvia();
    await attesa();
    giu(RINNOVO, 401);
    await attesa();
    expect(coda()).toBe('');
  });

  it('un token scaduto si cancella senza chiamare il server', async () => {
    localStorage.setItem(CHIAVE_REVOCHE, JSON.stringify([jwt('u1', 'x', 1000)]));
    await tornaLaRete();
    expect(coda()).toBe('');
  });

  it('con la rete, «Esci» non conserva nulla', async () => {
    sessione.esci().subscribe();
    http.expectOne(LOGOUT).flush({});
    await attesa();
    expect(coda()).toBe('');
  });

  it('rete che non risponde: la sessione si chiude comunque in pochi secondi', async () => {
    const refresh = salvata().refreshToken;
    vi.useFakeTimers();
    sessione.esci().subscribe();
    const logout = http.expectOne(LOGOUT);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(logout.cancelled).toBe(true);
    expect(sessione.autenticato()).toBe(false);
    expect(JSON.parse(coda())).toEqual([refresh]);
  });

  it('un rinnovo che arriva dopo l’uscita non riapre la sessione', async () => {
    vi.useFakeTimers();
    sessione.esci().subscribe();
    giu(LOGOUT, 401);
    const rinnovo = http.expectOne(RINNOVO);
    await vi.advanceTimersByTimeAsync(10_000);
    rinnovo.flush({ accessToken: jwt('u1', 'tardi') });
    expect(sessione.autenticato()).toBe(false);
    expect(salvata()).toBeNull();
  });
});
