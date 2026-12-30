import { TestBed } from '@angular/core/testing';
import { provideHttpClient, withInterceptors } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';
import { ArchivioCoda } from './archivio-coda';
import { ArchivioCodaMemoria } from './archivio-coda.memoria';
import { ArchivioGiro } from './archivio-giro';
import { ArchivioGiroMemoria } from './archivio-giro.memoria';
import { ArchivioRicevute } from './archivio-ricevute';
import { ArchivioRicevuteMemoria } from './archivio-ricevute.memoria';
import { authInterceptor } from './auth.interceptor';
import { CodaEventi, type EventoInCoda } from './coda-eventi';
import { CodaRicevute, type RicevutaInCoda } from './coda-ricevute';
import { GiroService, dataLocaleIso } from './giro.service';
import { PORTA_PUSH, type PortaPush } from './porta-push';
import { PushService } from './push.service';
import { CHIAVE_SESSIONE, SessioneService } from './sessione.service';

/** Due schede sullo stesso telefono: stesso localStorage e stessi archivi, memorie separate. */
describe('Due schede sullo stesso telefono', () => {
  const oggi = dataLocaleIso();
  const jwt = (sub: string, n = 1, tenantId = 'A') =>
    `h.${btoa(JSON.stringify({ sub, tenantId, n }))}.s`;
  const RINNOVO = '/api/v1/auth/refresh';
  const LOGOUT = '/api/v1/auth/logout';

  let vecchia: SessioneService;
  let http: HttpTestingController;
  let eventi: ArchivioCodaMemoria;
  let ricevute: ArchivioRicevuteMemoria;
  let copia: ArchivioGiroMemoria;
  let endpoint: string | null;
  let annullate: number;

  const porta = {
    supportato: () => true,
    endpointAttuale: async () => endpoint,
    annullaLocale: async () => {
      annullate++;
      endpoint = null;
    },
  } as Partial<PortaPush> as PortaPush;

  const salvata = () => JSON.parse(localStorage.getItem(CHIAVE_SESSIONE) ?? 'null');
  const attesa = () => new Promise<void>((r) => setTimeout(r));
  /** Un'altra scheda: seconda istanza sullo stesso localStorage, che fa un accesso nuovo. */
  const accessoInAltraScheda = (sub: string, refresh = 'nuovo') =>
    TestBed.runInInjectionContext(() => new SessioneService()).salvaDaFragment(
      `#accessToken=${jwt(sub, 2)}&refreshToken=${refresh}`,
    );
  /** La copia offline del giro scaricata dalla sessione nuova. */
  const copiaDi = (utenteId: string) =>
    copia.salva({
      utenteId,
      data: oggi,
      aggiornatoIl: new Date().toISOString(),
      giro: { data: oggi, autista: { id: 'a', nome: 'M', cognome: 'B' }, ritiri: [] },
    });

  beforeEach(async () => {
    localStorage.clear();
    eventi = new ArchivioCodaMemoria();
    ricevute = new ArchivioRicevuteMemoria();
    copia = new ArchivioGiroMemoria();
    endpoint = 'https://push.example/abc';
    annullate = 0;
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(withInterceptors([authInterceptor])),
        provideHttpClientTesting(),
        // La fine della sessione porta a `/login`: senza la rotta la navigazione lancia NG04002.
        provideRouter([{ path: 'login', children: [] }]),
        { provide: ArchivioCoda, useValue: eventi },
        { provide: ArchivioRicevute, useValue: ricevute },
        { provide: ArchivioGiro, useValue: copia },
        { provide: PORTA_PUSH, useValue: porta },
      ],
    });
    vecchia = TestBed.inject(SessioneService);
    http = TestBed.inject(HttpTestingController);
    vecchia.salvaDaFragment(`#accessToken=${jwt('u1')}&refreshToken=vecchio`);
    await attesa();
    TestBed.inject(PushService);
    TestBed.inject(GiroService);
    TestBed.inject(CodaEventi);
    TestBed.inject(CodaRicevute);
    annullate = 0;
    const comune = { utenteId: 'u1', aziendaId: 'A' };
    await eventi.salva({ ...comune, id: 'fatto', stato: 'CONFERMATO' } as EventoInCoda);
    await eventi.salva({ ...comune, id: 'in-attesa', stato: 'DA_INVIARE' } as EventoInCoda);
    await ricevute.salva({ ...comune, id: 'firmata', stato: 'CONFERMATO' } as RicevutaInCoda);
  });

  const idEventi = async () => (await eventi.tutti()).map((e) => e.id).sort();
  const idRicevute = async () => (await ricevute.tutte()).map((r) => r.id);

  describe('rinnovo riuscito nella scheda vecchia', () => {
    const rinnova = () => {
      vecchia.rinnova().subscribe();
      http.expectOne(RINNOVO).flush({ accessToken: jwt('u1', 3) });
    };

    it('non riscrive la sessione di un altro autista', () => {
      accessoInAltraScheda('u2');
      rinnova();
      expect(salvata()).toEqual({ accessToken: jwt('u2', 2), refreshToken: 'nuovo' });
      expect(vecchia.accessToken()).toBe(jwt('u1', 3));
    });

    it('dopo un «Esci» in un’altra scheda non ricrea la sessione', () => {
      localStorage.removeItem(CHIAVE_SESSIONE);
      rinnova();
      expect(salvata()).toBeNull();
      expect(vecchia.accessToken()).toBe(jwt('u1', 3));
    });

    const cambiaAzienda = async () => {
      vecchia.rinnova().subscribe();
      http.expectOne(RINNOVO).flush({ accessToken: jwt('u1', 3, 'B') });
      await attesa();
    };

    it('con l’azienda cambiata non tocca la copia e i promemoria di un altro autista', async () => {
      accessoInAltraScheda('u2');
      await copiaDi('u2');
      await cambiaAzienda();
      expect(copia.corrente?.utenteId).toBe('u2');
      expect(await idEventi()).toEqual(['fatto', 'in-attesa']);
      expect(await idRicevute()).toEqual(['firmata']);
    });

    it('con l’azienda cambiata e la propria sessione salvata pulisce, come prima', async () => {
      await copiaDi('u1');
      await cambiaAzienda();
      expect(copia.corrente).toBeNull();
      expect(await idEventi()).toEqual(['in-attesa']);
      expect(await idRicevute()).toEqual([]);
    });

    it('con la propria sessione salvata la aggiorna', () => {
      rinnova();
      expect(salvata()).toEqual({ accessToken: jwt('u1', 3), refreshToken: 'vecchio' });
    });
  });

  describe('401 nella scheda vecchia', () => {
    /** Richiesta vera: interceptor, rinnovo rifiutato e secondo `pulisci()`. */
    const scade = async () => {
      TestBed.inject(GiroService)
        .carica(oggi)
        .subscribe({ error: () => undefined });
      http
        .expectOne((r) => r.url === '/api/v1/campo/giro')
        .flush({}, { status: 401, statusText: 'Unauthorized' });
      http.expectOne(RINNOVO).flush({}, { status: 401, statusText: 'Unauthorized' });
      await attesa();
    };

    it.each(['u1', 'u2'])(
      'con un accesso nuovo di %s svuota solo la propria memoria',
      async (utente) => {
        accessoInAltraScheda(utente);
        await copiaDi(utente);
        await scade();
        // Ripresa della scheda vecchia, ferma sull'accesso.
        await TestBed.inject(GiroService).controllaGiorno(oggi);

        expect(vecchia.autenticato()).toBe(false);
        expect(salvata()?.refreshToken).toBe('nuovo');
        expect(copia.corrente?.utenteId).toBe(utente);
        expect(annullate).toBe(0);
        expect(await idEventi()).toEqual(['fatto', 'in-attesa']);
        expect(await idRicevute()).toEqual(['firmata']);
      },
    );

    it('senza rete la scheda vecchia non mostra e non cancella la copia dell’altro', async () => {
      accessoInAltraScheda('u2');
      await copiaDi('u2');
      let esito = '';
      TestBed.inject(GiroService)
        .carica(oggi)
        .subscribe({ next: () => (esito = 'mostrata'), error: () => (esito = 'errore') });
      http
        .expectOne((r) => r.url === '/api/v1/campo/giro')
        .error(new ProgressEvent('error'), { status: 0 });
      await vi.waitFor(() => expect(esito).toBe('errore'));
      expect(copia.corrente?.utenteId).toBe('u2');
    });

    it.each([
      ['con la propria sessione salvata', () => undefined],
      ['con lo storage svuotato', () => localStorage.removeItem(CHIAVE_SESSIONE)],
    ])('%s fa tutta la pulizia, come prima', async (_caso, prepara) => {
      prepara();
      await copiaDi('u1');
      await scade();

      expect(salvata()).toBeNull();
      expect(copia.corrente).toBeNull();
      expect(annullate).toBeGreaterThan(0);
      expect(await idEventi()).toEqual(['in-attesa']);
      expect(await idRicevute()).toEqual([]);
    });
  });

  describe('«Esci» da una scheda superata', () => {
    const esci = async () => {
      let uscita = false;
      vecchia.esci().subscribe(() => {
        TestBed.inject(GiroService).svuota();
        uscita = true;
      });
      await attesa();
      return () => uscita;
    };

    it('stesso utente: toglie la sessione dal telefono e la revoca sul server', async () => {
      accessoInAltraScheda('u1');
      await copiaDi('u1');
      const uscita = await esci();
      const push = http.expectOne('/api/v1/push/sottoscrizione/annulla');
      expect(push.request.headers.get('Authorization')).toBe(`Bearer ${jwt('u1', 2)}`);
      push.flush(null);
      await attesa();
      const logout = http.expectOne(LOGOUT);
      expect(logout.request.body).toEqual({ refreshToken: 'nuovo' });
      expect(logout.request.headers.get('Authorization')).toBe(`Bearer ${jwt('u1', 2)}`);
      logout.flush({});

      await attesa();
      expect(uscita()).toBe(true);
      expect(salvata()).toBeNull();
      expect(copia.corrente).toBeNull();
      expect(await idEventi()).toEqual(['in-attesa']);
    });

    it('stesso utente senza rete: lo storage si svuota comunque', async () => {
      accessoInAltraScheda('u1');
      endpoint = null;
      await esci();
      http.expectOne(LOGOUT).error(new ProgressEvent('error'));
      expect(salvata()).toBeNull();
    });

    it('stesso utente con la memoria azzerata prima del logout: lo storage si svuota', async () => {
      endpoint = null;
      vecchia.primaDelLogout(async () => {
        accessoInAltraScheda('u1');
        vecchia.pulisci();
      });
      await esci();
      http.expectOne(LOGOUT).flush({});
      expect(salvata()).toBeNull();
    });

    it('altro utente: restano sessione, copia offline, push e promemoria', async () => {
      accessoInAltraScheda('u2');
      await copiaDi('u2');
      const uscita = await esci();
      const logout = http.expectOne(LOGOUT);
      expect(logout.request.body).toEqual({ refreshToken: 'vecchio' });
      logout.flush({});

      expect(uscita()).toBe(true);
      expect(vecchia.autenticato()).toBe(false);
      expect(salvata()?.refreshToken).toBe('nuovo');
      expect(copia.corrente?.utenteId).toBe('u2');
      expect(annullate).toBe(0);
      expect(await idEventi()).toEqual(['fatto', 'in-attesa']);
      expect(await idRicevute()).toEqual(['firmata']);
    });
  });

  it('il giro scaricato dalla scheda vecchia non sovrascrive la copia di un altro autista', async () => {
    accessoInAltraScheda('u2');
    await copiaDi('u2');
    const giro = TestBed.inject(GiroService);
    giro.carica(oggi).subscribe();
    http
      .expectOne((r) => r.url === '/api/v1/campo/giro')
      .flush({ data: oggi, autista: { id: 'a', nome: 'M', cognome: 'B' }, ritiri: [] });
    await attesa();
    expect(giro.corrente()).not.toBeNull();
    expect(copia.corrente?.utenteId).toBe('u2');
  });

  it('un accesso che non si riesce a scrivere non lascia la sessione di prima', () => {
    const scrittura = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('pieno', 'QuotaExceededError');
    });
    try {
      vecchia.salvaDaFragment(`#accessToken=${jwt('u2')}&refreshToken=nuovo`);
    } finally {
      scrittura.mockRestore();
    }
    expect(vecchia.utenteId()).toBe('u2');
    expect(salvata()).toBeNull();
  });
});
