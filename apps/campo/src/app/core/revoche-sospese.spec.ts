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

  describe('ritentativi con la rete «presente»', () => {
    /** «Esci» con un errore del server, con i timer finti: non arriva nessun evento `online`. */
    const esciConTimerFinti = async (status = 503) => {
      vi.useFakeTimers();
      const refresh = salvata().refreshToken as string;
      sessione.esci().subscribe();
      giu(LOGOUT, status);
      await vi.advanceTimersByTimeAsync(0);
      return refresh;
    };
    const passa = (ms: number) => vi.advanceTimersByTimeAsync(ms);
    const rinnovi = () => http.match(RINNOVO);
    const fallisci = async () => {
      const [r, ...altri] = rinnovi();
      expect(altri).toEqual([]);
      r.flush(null, { status: 503, statusText: 'Errore' });
      await passa(0);
    };

    it('dopo un 503 o un 429 riprova da se’, con attesa crescente', async () => {
      await esciConTimerFinti(429);
      await passa(29_000);
      expect(rinnovi()).toEqual([]);
      await passa(2_000);
      await fallisci();
      await passa(59_000);
      expect(rinnovi()).toEqual([]);
      await passa(2_000);
      await fallisci();
      await passa(119_000);
      expect(rinnovi()).toEqual([]);
      await passa(2_000);
      await fallisci();
    });

    it('l’attesa non supera i quindici minuti', async () => {
      await esciConTimerFinti();
      for (const secondi of [30, 60, 120, 240, 480, 900, 900]) {
        await passa(secondi * 1000);
        await fallisci();
      }
    });

    it('quando l’app torna in primo piano riprova subito', async () => {
      await esciConTimerFinti();
      document.dispatchEvent(new Event('visibilitychange'));
      await passa(0);
      expect(rinnovi()).toHaveLength(1);
    });

    it('alla scadenza del token smette e lo cancella', async () => {
      entra('u1', '2', jwt('u1', 'corto', Math.floor(Date.now() / 1000) + 45));
      await esciConTimerFinti();
      await passa(30_000);
      await fallisci();
      await passa(16_000);
      expect(rinnovi()).toEqual([]);
      expect(coda()).toBe('');
      await passa(3_600_000);
      expect(rinnovi()).toEqual([]);
    });

    it('a elenco vuoto non resta nessun timer', async () => {
      await esciConTimerFinti();
      await passa(30_000);
      rinnovi()[0].flush(null, { status: 401, statusText: 'No' });
      await passa(0);
      expect(vi.getTimerCount()).toBe(0);
    });

    it('un 403 al rinnovo non revoca: il token resta e si riprova', async () => {
      const refresh = await esciConTimerFinti();
      await passa(30_000);
      rinnovi()[0].flush(null, { status: 403, statusText: 'No' });
      await passa(0);
      expect(JSON.parse(coda())).toEqual([refresh]);
    });
  });

  describe('due schede', () => {
    /** Web Locks ridotto a cio' che serve: un solo titolare, gli altri ricevono `null`. */
    const lucchetto = () => {
      const presi = new Set<string>();
      return {
        request: async (
          nome: string,
          _opzioni: unknown,
          fn: (l: object | null) => Promise<unknown>,
        ) => {
          if (presi.has(nome)) return fn(null);
          presi.add(nome);
          try {
            return await fn({});
          } finally {
            presi.delete(nome);
          }
        },
      };
    };
    beforeEach(() =>
      Object.defineProperty(navigator, 'locks', { value: lucchetto(), configurable: true }),
    );
    afterEach(() => delete (navigator as { locks?: unknown }).locks);

    it('a token scaduto e lucchetto tenuto dall’altra scheda non riprova di continuo', async () => {
      const richiesta = vi.fn(async (_n: string, _o: unknown, fn: (l: null) => Promise<void>) =>
        fn(null),
      );
      Object.defineProperty(navigator, 'locks', {
        value: { request: richiesta },
        configurable: true,
      });
      localStorage.setItem(CHIAVE_REVOCHE, JSON.stringify([jwt('u1', 'x', 1000)]));
      vi.useFakeTimers();
      revoche.avvia();
      await vi.advanceTimersByTimeAsync(2_500);
      // Subito, poi al massimo una volta al secondo.
      expect(richiesta.mock.calls.length).toBeLessThanOrEqual(3);
    });

    it('non revocano mai insieme, e ciascuna non perde il token dell’altra', async () => {
      const refresh = await esciSenzaRete();
      const altra = TestBed.runInInjectionContext(() => new RevocheSospese());
      window.dispatchEvent(new Event('online'));
      altra.avvia();
      await attesa();
      const rinnovi = http.match(RINNOVO);
      expect(rinnovi).toHaveLength(1);
      // Mentre la prima e' in volo, l'altra scheda accoda la sua uscita.
      const altro = jwt('u2', 'rb');
      altra.aggiungi(altro);
      rinnovi[0].flush(null, { status: 401, statusText: 'No' });
      await attesa();
      expect(JSON.parse(coda())).toEqual([altro]);
      expect(refresh).not.toBe(altro);
    });
  });
});
