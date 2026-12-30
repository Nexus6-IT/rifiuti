import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { ArchivioCoda } from './archivio-coda';
import { ArchivioCodaMemoria } from './archivio-coda.memoria';
import { CodaEventi } from './coda-eventi';
import { SessioneService, CHIAVE_SESSIONE } from './sessione.service';
import { generaNonceAccesso } from './nonce-accesso';

describe('SessioneService', () => {
  let servizio: SessioneService;
  let http: HttpTestingController;

  beforeEach(() => {
    localStorage.clear();
    TestBed.configureTestingModule({
      providers: [provideHttpClient(), provideHttpClientTesting()],
    });
    servizio = TestBed.inject(SessioneService);
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => http.verify());

  it('parte non autenticato', () => {
    expect(servizio.autenticato()).toBe(false);
    expect(servizio.accessToken()).toBeNull();
  });

  it('salva i token dal fragment del ritorno SPID e diventa autenticato', () => {
    const ok = servizio.salvaDaFragment('#accessToken=aaa&refreshToken=rrr&expiresIn=900');
    expect(ok).toBe(true);
    expect(servizio.autenticato()).toBe(true);
    expect(servizio.accessToken()).toBe('aaa');
    expect(JSON.parse(localStorage.getItem(CHIAVE_SESSIONE)!).refreshToken).toBe('rrr');
  });

  it.each(['', '#', '#accessToken=aaa', '#refreshToken=rrr', '#accessToken=&refreshToken='])(
    'rifiuta un fragment incompleto %p',
    (frammento) => {
      expect(servizio.salvaDaFragment(frammento)).toBe(false);
      expect(servizio.autenticato()).toBe(false);
    },
  );

  it('ripristina la sessione salvata (refresh di 30 giorni: sopravvive alla chiusura)', () => {
    servizio.salvaDaFragment('#accessToken=aaa&refreshToken=rrr&expiresIn=900');
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [provideHttpClient(), provideHttpClientTesting()],
    });
    expect(TestBed.inject(SessioneService).autenticato()).toBe(true);
  });

  it('ignora un contenuto salvato non valido', () => {
    localStorage.setItem(CHIAVE_SESSIONE, '{non json');
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [provideHttpClient(), provideHttpClientTesting()],
    });
    expect(TestBed.inject(SessioneService).autenticato()).toBe(false);
  });

  it('rinnova: una sola chiamata anche con richieste concorrenti', () => {
    servizio.salvaDaFragment('#accessToken=vecchio&refreshToken=rrr&expiresIn=900');
    const visti: string[] = [];
    servizio.rinnova().subscribe((t) => visti.push(t));
    servizio.rinnova().subscribe((t) => visti.push(t));
    const req = http.expectOne('/api/v1/auth/refresh');
    expect(req.request.body).toEqual({ refreshToken: 'rrr' });
    req.flush({ accessToken: 'nuovo', expiresIn: 900 });
    expect(visti).toEqual(['nuovo', 'nuovo']);
    expect(servizio.accessToken()).toBe('nuovo');
  });

  it('rinnova rifiutato (401): la sessione viene cancellata', () => {
    servizio.salvaDaFragment('#accessToken=a&refreshToken=r&expiresIn=900');
    let errore: unknown;
    servizio.rinnova().subscribe({ error: (e) => (errore = e) });
    http.expectOne('/api/v1/auth/refresh').flush({}, { status: 401, statusText: 'Unauthorized' });
    expect(errore).toBeTruthy();
    expect(servizio.autenticato()).toBe(false);
    expect(localStorage.getItem(CHIAVE_SESSIONE)).toBeNull();
  });

  it('rinnova senza rete (status 0): la sessione resta, per riprovare', () => {
    servizio.salvaDaFragment('#accessToken=a&refreshToken=r&expiresIn=900');
    servizio.rinnova().subscribe({ error: () => undefined });
    http.expectOne('/api/v1/auth/refresh').error(new ProgressEvent('error'));
    expect(servizio.autenticato()).toBe(true);
  });

  it('esci: chiama il logout col refresh token e cancella la sessione anche se fallisce', () => {
    servizio.salvaDaFragment('#accessToken=a&refreshToken=r&expiresIn=900');
    servizio.esci().subscribe();
    const req = http.expectOne('/api/v1/auth/logout');
    expect(req.request.body).toEqual({ refreshToken: 'r' });
    req.flush({}, { status: 500, statusText: 'KO' });
    expect(servizio.autenticato()).toBe(false);
    expect(localStorage.getItem(CHIAVE_SESSIONE)).toBeNull();
  });

  it('esci: i passi preliminari (notifiche) girano PRIMA del logout, con il token ancora valido', async () => {
    const ordine: string[] = [];
    servizio.primaDelLogout(async () => {
      ordine.push(`prima:${servizio.accessToken()}`);
    });
    servizio.salvaDaFragment('#accessToken=a&refreshToken=r&expiresIn=900');
    servizio.esci().subscribe();
    http.expectNone('/api/v1/auth/logout');
    await new Promise<void>((r) => setTimeout(r));
    const req = http.expectOne('/api/v1/auth/logout');
    ordine.push('logout');
    req.flush({});
    expect(ordine).toEqual(['prima:a', 'logout']);
    expect(servizio.autenticato()).toBe(false);
  });

  it('esci: un passo preliminare che fallisce non impedisce il logout', async () => {
    servizio.primaDelLogout(() => Promise.reject(new Error('push giu')));
    servizio.salvaDaFragment('#accessToken=a&refreshToken=r&expiresIn=900');
    servizio.esci().subscribe();
    await new Promise<void>((r) => setTimeout(r));
    http.expectOne('/api/v1/auth/logout').flush({});
    expect(servizio.autenticato()).toBe(false);
  });
});

describe('SessioneService.accettaRitornoSpid (nonce)', () => {
  beforeEach(() => {
    localStorage.clear();
    TestBed.configureTestingModule({
      providers: [provideHttpClient(), provideHttpClientTesting()],
    });
  });

  it('con il nonce ricordato apre la sessione; senza o con un altro, no', () => {
    const s = TestBed.inject(SessioneService);
    const n = generaNonceAccesso();
    expect(s.accettaRitornoSpid(`#accessToken=a&refreshToken=r&nonce=${n}`)).toBe(true);
    expect(s.autenticato()).toBe(true);
    s.pulisci();
    generaNonceAccesso();
    expect(s.accettaRitornoSpid('#accessToken=a&refreshToken=r')).toBe(false);
    expect(s.autenticato()).toBe(false);
  });

  describe('azienda della sessione', () => {
    const jwt = (tenantId?: string) => `h.${btoa(JSON.stringify({ sub: 'u1', tenantId }))}.s`;
    const rinnovaCon = (servizio: SessioneService, tenantId: string) => {
      servizio.rinnova().subscribe();
      TestBed.inject(HttpTestingController)
        .expectOne('/api/v1/auth/refresh')
        .flush({ accessToken: jwt(tenantId) });
    };

    it('si legge dall access token; senza token o senza il dato e null', () => {
      const servizio = TestBed.inject(SessioneService);
      expect(servizio.aziendaId()).toBeNull();
      servizio.salvaDaFragment(`#accessToken=${jwt('A')}&refreshToken=r`);
      expect(servizio.aziendaId()).toBe('A');
      servizio.salvaDaFragment(`#accessToken=${jwt()}&refreshToken=r`);
      expect(servizio.aziendaId()).toBeNull();
    });

    it('un rinnovo che cambia azienda fa pulizia (giro della vecchia azienda), uno normale no', () => {
      const servizio = TestBed.inject(SessioneService);
      servizio.salvaDaFragment(`#accessToken=${jwt('A')}&refreshToken=r`);
      const eventi: boolean[] = [];
      servizio.allaChiusura((ev) => eventi.push(ev.stessoUtente));
      rinnovaCon(servizio, 'A');
      expect(eventi).toEqual([]);
      rinnovaCon(servizio, 'B');
      expect(eventi).toEqual([true]);
      expect(servizio.aziendaId()).toBe('B');
    });
  });

  describe('allaChiusura: stesso utente', () => {
    const jwt = (sub: string) => `h.${btoa(JSON.stringify({ sub }))}.s`;
    it('segnala stessoUtente solo se il sub non cambia', () => {
      const eventi: boolean[] = [];
      const servizio = TestBed.inject(SessioneService);
      servizio.allaChiusura((ev) => eventi.push(ev.stessoUtente));
      servizio.salvaDaFragment(`#accessToken=${jwt('u1')}&refreshToken=r`);
      servizio.salvaDaFragment(`#accessToken=${jwt('u1')}&refreshToken=r2`);
      servizio.salvaDaFragment(`#accessToken=${jwt('u2')}&refreshToken=r3`);
      expect(eventi).toEqual([false, true, false]);
    });
  });
});

describe('SessioneService: due schede sullo stesso telefono', () => {
  const jwt = (sub: string) => `h.${btoa(JSON.stringify({ sub, tenantId: 'A' }))}.s`;
  let vecchia: SessioneService;
  let http: HttpTestingController;
  let archivio: ArchivioCodaMemoria;

  /** Una seconda istanza sullo stesso localStorage, come un'altra scheda aperta dopo. */
  const altraScheda = () => TestBed.runInInjectionContext(() => new SessioneService());
  const salvata = () => JSON.parse(localStorage.getItem(CHIAVE_SESSIONE) ?? 'null');

  beforeEach(() => {
    localStorage.clear();
    archivio = new ArchivioCodaMemoria();
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        { provide: ArchivioCoda, useValue: archivio },
      ],
    });
    vecchia = TestBed.inject(SessioneService);
    http = TestBed.inject(HttpTestingController);
    vecchia.salvaDaFragment(`#accessToken=${jwt('u1')}&refreshToken=vecchio`);
  });

  const rifiutaRinnovo = () => {
    vecchia.rinnova().subscribe({ error: () => undefined });
    http.expectOne('/api/v1/auth/refresh').flush({}, { status: 401, statusText: 'Unauthorized' });
    // L'interceptor, ricevuto l'errore del rinnovo, pulisce una seconda volta.
    vecchia.pulisci();
  };

  it.each(['u1', 'u2'])(
    'il 401 della scheda vecchia non toglie la sessione nuova (di %s)',
    (utente) => {
      altraScheda().salvaDaFragment(`#accessToken=${jwt(utente)}&refreshToken=nuovo`);
      rifiutaRinnovo();
      expect(vecchia.autenticato()).toBe(false);
      expect(salvata()).toEqual({ accessToken: jwt(utente), refreshToken: 'nuovo' });
    },
  );

  it('l’esito ancora da inviare resta sul telefono, intestato a chi l’ha registrato', async () => {
    await TestBed.inject(CodaEventi).registra({
      ritiroId: 'r1',
      tipo: 'RITIRO_ESEGUITO',
      versioneVista: 1,
      dataVista: '2026-12-01',
      sedeVista: 's1',
      dati: {},
    });
    http.expectOne('/api/v1/campo/eventi').error(new ProgressEvent('error'));
    altraScheda().salvaDaFragment(`#accessToken=${jwt('u2')}&refreshToken=nuovo`);
    rifiutaRinnovo();
    expect(await archivio.tutti()).toEqual([
      expect.objectContaining({ utenteId: 'u1', aziendaId: 'A', stato: 'DA_INVIARE' }),
    ]);
  });
});
