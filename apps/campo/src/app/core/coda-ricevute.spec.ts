import { firstValueFrom } from 'rxjs';
import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ArchivioRicevute } from './archivio-ricevute';
import { ArchivioRicevuteMemoria } from './archivio-ricevute.memoria';
import { CodaRicevute } from './coda-ricevute';
import { SessioneService } from './sessione.service';

const AZIENDA_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const AZIENDA_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const jwt = (sub: string, tenantId = AZIENDA_A) =>
  `h.${btoa(JSON.stringify({ sub, tenantId })).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_')}.s`;

const URL_RICEVUTE = '/api/v1/campo/ricevute';
const nuova = (ritiroId = 'r1', extra: Record<string, unknown> = {}) => ({
  ritiroId,
  firmatarioNome: 'Mario Rossi',
  firmaPng: 'iVBORw0KGgo=',
  emailCliente: null,
  ...extra,
});
const ok = (id: string, invio = 'NON_RICHIESTO') => ({
  id,
  ricevutoIl: '2026-12-01T09:00:00.000Z',
  pdfSha256: 'a'.repeat(64),
  contenutoSha256: 'b'.repeat(64),
  invio,
});

describe('CodaRicevute (coda di uscita delle ricevute)', () => {
  let archivio: ArchivioRicevuteMemoria;
  let http: HttpTestingController;
  let coda: CodaRicevute;
  let sessione: SessioneService;

  const accedi = (utente: string, azienda = AZIENDA_A) =>
    sessione.salvaDaFragment(`#accessToken=${jwt(utente, azienda)}&refreshToken=r`);
  const flush = () => new Promise<void>((r) => setTimeout(r, 0));
  const rispondi = async (fn: (req: ReturnType<HttpTestingController['expectOne']>) => void) => {
    fn(http.expectOne(URL_RICEVUTE));
    await flush();
  };
  const senzaRete = (req: { error: (e: ProgressEvent, o: { status: number }) => void }) =>
    req.error(new ProgressEvent('error'), { status: 0 });
  const conStato =
    (status: number, body: unknown = {}) =>
    (req: { flush: (b: unknown, o: { status: number; statusText: string }) => void }) =>
      req.flush(body, { status, statusText: 'x' });

  beforeEach(() => {
    localStorage.clear();
    archivio = new ArchivioRicevuteMemoria();
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        { provide: ArchivioRicevute, useValue: archivio },
      ],
    });
    http = TestBed.inject(HttpTestingController);
    coda = TestBed.inject(CodaRicevute);
    sessione = TestBed.inject(SessioneService);
  });

  afterEach(() => {
    coda.ferma();
    http.verify();
  });

  it('scrive sul telefono PRIMA di inviare e spedisce nome, ora e firma (mai utente o dati del ritiro)', async () => {
    accedi('u1');
    const r = await coda.registra(nuova());
    expect(r).toMatchObject({ utenteId: 'u1', stato: 'DA_INVIARE', firmaPng: 'iVBORw0KGgo=' });
    expect(r.id).toMatch(/^[0-9a-f-]{36}$/);
    expect((await archivio.tutte()).map((x) => x.id)).toEqual([r.id]);
    const req = http.expectOne(URL_RICEVUTE);
    expect(req.request.body).toEqual({
      id: r.id,
      ritiroId: 'r1',
      firmatarioNome: 'Mario Rossi',
      firmatoIl: r.firmatoIl,
      firmaPng: 'iVBORw0KGgo=',
    });
    req.flush(ok(r.id));
    await flush();
  });

  it('arrivata: CONFERMATO con le impronte del server e senza firma ne email sul telefono', async () => {
    accedi('u1');
    const r = await coda.registra(nuova('r1', { emailCliente: 'c@esempio.it' }));
    const req = http.expectOne(URL_RICEVUTE);
    expect(req.request.body.emailCliente).toBe('c@esempio.it');
    req.flush(ok(r.id, 'INVIATO'));
    await flush();
    const [x] = coda.mie();
    expect(x).toMatchObject({
      stato: 'CONFERMATO',
      firmaPng: null,
      emailCliente: null,
      pdfSha256: 'a'.repeat(64),
      contenutoSha256: 'b'.repeat(64),
      invio: 'INVIATO',
    });
    const [inArchivio] = await archivio.tutte();
    expect(inArchivio.firmaPng).toBeNull();
    expect(inArchivio.emailCliente).toBeNull();
    expect(coda.daInviare()).toBe(0);
    await coda.invia();
    http.expectNone(URL_RICEVUTE);
  });

  it('senza rete resta in coda e riparte con LO STESSO uuid; la firma resta finche non e arrivata', async () => {
    accedi('u1');
    const r = await coda.registra(nuova());
    await rispondi(senzaRete);
    expect(coda.mie()[0]).toMatchObject({
      stato: 'DA_INVIARE',
      tentativi: 1,
      firmaPng: 'iVBORw0KGgo=',
    });
    void coda.invia();
    const req = http.expectOne(URL_RICEVUTE);
    expect(req.request.body.id).toBe(r.id);
    req.flush(ok(r.id));
    await flush();
    expect(coda.mie()).toHaveLength(1);
    expect(coda.daInviare()).toBe(0);
  });

  it('rifiuto definitivo (400/404/409/413/422): RIFIUTATO col messaggio, firma CONSERVATA, nessun ritentativo', async () => {
    accedi('u1');
    for (const status of [400, 404, 409, 413, 422]) {
      const r = await coda.registra(nuova(`r${status}`));
      await rispondi(conStato(status, { message: `No ${status}` }));
      const x = coda.mie().find((y) => y.id === r.id);
      expect(x).toMatchObject({
        stato: 'RIFIUTATO',
        errore: `No ${status}`,
        firmaPng: 'iVBORw0KGgo=',
        emailCliente: null,
      });
    }
    expect(coda.rifiutate()).toBe(5);
    await coda.invia();
    http.expectNone(URL_RICEVUTE);
    // Anche nell'archivio la firma resta, finche' l'autista non scarta a mano.
    expect((await archivio.tutte()).every((x) => x.firmaPng === 'iVBORw0KGgo=')).toBe(true);
    await coda.scarta(coda.mie()[0].id);
    expect(coda.rifiutate()).toBe(4);
    expect(await archivio.tutte()).toHaveLength(4);
  });

  it('il server archivia «da riconciliare»: la ricevuta e CONFERMATA, firma azzerata e il segno resta', async () => {
    accedi('u1');
    const r = await coda.registra(nuova());
    await rispondi((req) => req.flush({ ...ok(r.id), esito: 'DA_RICONCILIARE' }));
    expect(coda.mie()[0]).toMatchObject({
      stato: 'CONFERMATO',
      esitoServer: 'DA_RICONCILIARE',
      firmaPng: null,
    });
    const [inArchivio] = await archivio.tutte();
    expect(inArchivio.esitoServer).toBe('DA_RICONCILIARE');
  });

  it('un 5xx, un 401 o un 429 NON rifiutano: restano da inviare', async () => {
    accedi('u1');
    await coda.registra(nuova());
    await rispondi(conStato(503));
    expect(coda.mie()[0].stato).toBe('DA_INVIARE');
    void coda.invia();
    await rispondi(conStato(401));
    void coda.invia();
    await rispondi(conStato(429));
    expect(coda.mie()[0]).toMatchObject({ stato: 'DA_INVIARE', tentativi: 3 });
  });

  it('403 ferma i tentativi automatici; «Invia ora» riprova una volta', async () => {
    accedi('u1');
    await coda.registra(nuova());
    await rispondi(conStato(403, { message: 'Non sei collegato a un autista.' }));
    expect(coda.bloccata()).toBe('Non sei collegato a un autista.');
    window.dispatchEvent(new Event('online'));
    await flush();
    http.expectNone(URL_RICEVUTE);
    void coda.invia();
    await rispondi(conStato(403, { message: 'Non sei collegato a un autista.' }));
    expect(coda.bloccata()).not.toBeNull();
  });

  it('invia in ordine, una alla volta', async () => {
    accedi('u1');
    const a = await coda.registra(nuova('r1'));
    const b = await coda.registra(nuova('r2'));
    const prima = http.expectOne(URL_RICEVUTE);
    expect(prima.request.body.id).toBe(a.id);
    prima.flush(ok(a.id));
    await flush();
    const seconda = http.expectOne(URL_RICEVUTE);
    expect(seconda.request.body.id).toBe(b.id);
    seconda.flush(ok(b.id));
    await flush();
    expect(coda.daInviare()).toBe(0);
  });

  it('e per utente: quelle di un altro utente non partono col token di chi e entrato', async () => {
    accedi('u1');
    await coda.registra(nuova());
    await rispondi(senzaRete);
    sessione.salvaDaFragment(`#accessToken=${jwt('u2')}&refreshToken=r`);
    expect(coda.mie()).toHaveLength(0);
    expect(coda.diAltriUtenti()).toBe(1);
    await coda.invia();
    http.expectNone(URL_RICEVUTE);
    await coda.scartaDiAltriUtenti();
    expect(await archivio.tutte()).toHaveLength(0);
  });

  it('lo scarto toglie solo quelle da inviare: una rifiutata resta al suo autore; senza sessione nulla', async () => {
    accedi('u1');
    const rifiutata = await coda.registra(nuova());
    await rispondi(conStato(409));
    const daInviare = await coda.registra(nuova());
    await rispondi(senzaRete);
    sessione.pulisci();
    expect(coda.diAltriUtenti()).toBe(0);
    await coda.scartaDiAltriUtenti();
    expect((await archivio.tutte()).map((r) => r.id).sort()).toEqual(
      [rifiutata.id, daInviare.id].sort(),
    );
    accedi('u2');
    expect(coda.diAltriUtenti()).toBe(1);
    await coda.scartaDiAltriUtenti();
    const restano = await archivio.tutte();
    expect(restano.map((r) => [r.id, r.stato])).toEqual([[rifiutata.id, 'RIFIUTATO']]);
    expect(restano[0].firmaPng).toBe('iVBORw0KGgo=');
  });

  describe('autista che cambia azienda', () => {
    const vecchia = async (ritiroId = 'r1') =>
      archivio.salva({
        id: `vecchia-${ritiroId}`,
        utenteId: 'u1',
        ritiroId,
        firmatarioNome: 'Mario Rossi',
        firmatoIl: new Date().toISOString(),
        firmaPng: 'iVBORw0KGgo=',
        emailCliente: 'c@esempio.it',
        stato: 'DA_INVIARE',
        tentativi: 0,
        errore: null,
        ricevutoIl: null,
        pdfSha256: null,
        contenutoSha256: null,
        invio: null,
      });

    it('porta l azienda in cui e nata; con un altra non parte e non si perde', async () => {
      accedi('u1', AZIENDA_A);
      const r = await coda.registra(nuova());
      const prima = http.expectOne(URL_RICEVUTE);
      expect(prima.request.headers.get('X-Tenant-ID')).toBe(AZIENDA_A);
      expect(prima.request.body).not.toHaveProperty('aziendaId');
      senzaRete(prima);
      await flush();
      accedi('u1', AZIENDA_B);
      await coda.avvia();
      http.expectNone(URL_RICEVUTE);
      expect(coda.mie()).toEqual([]);
      expect(coda.daInviare()).toBe(0);
      expect(coda.diAltraAzienda()).toBe(1);
      expect((await archivio.tutte())[0]).toMatchObject({ id: r.id, firmaPng: 'iVBORw0KGgo=' });
      accedi('u1', AZIENDA_A);
      await coda.avvia();
      await rispondi((q) => q.flush(ok(r.id)));
      expect(coda.daInviare()).toBe(0);
    });

    it('una rifiutata dell altra azienda conserva la firma e si scarta solo a mano', async () => {
      accedi('u1', AZIENDA_A);
      await coda.registra(nuova());
      await rispondi(conStato(409));
      accedi('u1', AZIENDA_B);
      expect(coda.diAltraAzienda()).toBe(1);
      await coda.scartaDiAltraAzienda();
      expect(await archivio.tutte()).toEqual([]);
    });

    it('senza azienda (versione precedente): ferma; parte se il ritiro e nel giro scaricato', async () => {
      await vecchia('r1');
      await vecchia('r2');
      accedi('u1', AZIENDA_A);
      await coda.avvia();
      http.expectNone(URL_RICEVUTE);
      expect(coda.senzaAzienda()).toHaveLength(2);
      expect(coda.daInviare()).toBe(0);
      expect(coda.perRitiro('r1')).toHaveLength(1);
      await coda.riconosci(['r1']);
      await rispondi((q) => q.flush(ok('vecchia-r1')));
      expect(coda.senzaAzienda().map((r) => r.id)).toEqual(['vecchia-r2']);
    });

    it('403 dopo un rinnovo che cambia azienda: la coda non si blocca', async () => {
      accedi('u1', AZIENDA_A);
      await coda.registra(nuova());
      const vecchiaReq = http.expectOne(URL_RICEVUTE);
      const rinnovo = firstValueFrom(sessione.rinnova());
      http.expectOne('/api/v1/auth/refresh').flush({ accessToken: jwt('u1', AZIENDA_B) });
      await rinnovo;
      vecchiaReq.flush({ message: 'x' }, { status: 403, statusText: 'x' });
      await flush();
      expect(coda.bloccata()).toBeNull();
      expect(coda.diAltraAzienda()).toBe(1);
    });

    it('riconosciute mentre se ne scarta una: la scartata non torna in coda', async () => {
      await vecchia('r1');
      await vecchia('r2');
      accedi('u1', AZIENDA_A);
      await coda.avvia();
      await Promise.all([coda.riconosci(['r1', 'r2']), coda.scarta('vecchia-r2')]);
      await rispondi((q) => q.flush(ok('vecchia-r1')));
      http.expectNone(URL_RICEVUTE);
      expect((await archivio.tutte()).map((r) => r.id)).toEqual(['vecchia-r1']);
    });

    it('senza azienda, confermata per sbaglio (404): torna ferma con firma ed email', async () => {
      await vecchia();
      accedi('u1', AZIENDA_B);
      await coda.avvia();
      await coda.confermaAzienda();
      await rispondi(conStato(404, { message: 'Ritiro non trovato.' }));
      expect(coda.senzaAzienda()).toHaveLength(1);
      expect((await archivio.tutte())[0]).toMatchObject({
        stato: 'DA_INVIARE',
        firmaPng: 'iVBORw0KGgo=',
        emailCliente: 'c@esempio.it',
      });
      await coda.scartaSenzaAzienda();
      expect(await archivio.tutte()).toEqual([]);
    });
  });

  it('senza sessione non registra', async () => {
    await expect(coda.registra(nuova())).rejects.toThrow(/Nessuna sessione/);
  });

  it('ripristina dall archivio all avvio e riprende l invio', async () => {
    accedi('u1');
    const r = await coda.registra(nuova());
    await rispondi(senzaRete);
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        { provide: ArchivioRicevute, useValue: archivio },
      ],
    });
    http = TestBed.inject(HttpTestingController);
    sessione = TestBed.inject(SessioneService);
    coda = TestBed.inject(CodaRicevute);
    accedi('u1');
    await coda.avvia();
    const req = http.expectOne(URL_RICEVUTE);
    expect(req.request.body.id).toBe(r.id);
    req.flush(ok(r.id));
    await flush();
    expect(coda.daInviare()).toBe(0);
  });

  it('perRitiro elenca solo le ricevute di quel ritiro', async () => {
    accedi('u1');
    await coda.registra(nuova('r1'));
    await coda.registra(nuova('r2'));
    expect(coda.perRitiro('r1')).toHaveLength(1);
    expect(coda.perRitiro('r3')).toHaveLength(0);
    http.match(URL_RICEVUTE);
  });
});
