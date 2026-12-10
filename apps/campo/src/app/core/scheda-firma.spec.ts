import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { SchedaFirma } from './scheda-firma';
import { StatoRete } from './stato-rete';

const flush = () => new Promise<void>((r) => setTimeout(r));
const URL = '/api/v1/campo/credenziale-firma';

// Il primo test compila il componente: sul runner CI carico supera i 5 s predefiniti. Il timeout va nelle
// opzioni del describe: un vi.setConfig in beforeAll non cambia i test gia' raccolti.
describe('SchedaFirma (C1, sola lettura)', { timeout: 20_000 }, () => {
  let http: HttpTestingController;
  function monta(online = true) {
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        { provide: StatoRete, useValue: { online: () => online } },
      ],
    });
    http = TestBed.inject(HttpTestingController);
    return TestBed.createComponent(SchedaFirma);
  }
  const testo = (f: { nativeElement: unknown }) => (f.nativeElement as HTMLElement).textContent;
  const cerca = (f: { nativeElement: unknown }, id: string) =>
    (f.nativeElement as HTMLElement).querySelector(`[data-testid="${id}"]`);

  it('credenziale personale: lo dice con la data di verifica, senza nessun codice', async () => {
    const f = monta();
    http.expectOne(URL).flush({ origine: 'PERSONA', verificataIl: '2026-12-01T08:00:00.000Z' });
    await flush();
    f.detectChanges();
    expect(cerca(f, 'firma-persona')?.textContent).toContain(
      'Hai una credenziale personale, verificata il 01/12/2026',
    );
    expect(testo(f)).not.toMatch(/[A-Z0-9]{9}/);
  });

  it('credenziale dell azienda', async () => {
    const f = monta();
    http.expectOne(URL).flush({ origine: 'AZIENDA', verificataIl: null });
    await flush();
    f.detectChanges();
    expect(cerca(f, 'firma-azienda')?.textContent).toContain(
      "Firmi con la credenziale dell'azienda.",
    );
  });

  it('nessuna credenziale: chiedi all ufficio', async () => {
    const f = monta();
    http.expectOne(URL).flush({ origine: 'NESSUNA', verificataIl: null });
    await flush();
    f.detectChanges();
    expect(cerca(f, 'firma-nessuna')?.textContent).toContain("chiedi all'ufficio");
  });

  it('offline: non disponibile senza rete, nessuna richiesta', async () => {
    const f = monta(false);
    await flush();
    f.detectChanges();
    http.expectNone(URL);
    expect(cerca(f, 'firma-non-disponibile')?.textContent).toContain('senza rete');
  });

  it('errore del server: non disponibile, nessun dato inventato', async () => {
    const f = monta();
    http.expectOne(URL).flush({}, { status: 500, statusText: 'x' });
    await flush();
    f.detectChanges();
    expect(cerca(f, 'firma-non-disponibile')).not.toBeNull();
    expect(cerca(f, 'firma-persona')).toBeNull();
  });

  it('nessuna azione di firma: nessun pulsante e nessun campo', async () => {
    const f = monta();
    http.expectOne(URL).flush({ origine: 'PERSONA', verificataIl: '2026-12-01T08:00:00.000Z' });
    await flush();
    f.detectChanges();
    const radice = f.nativeElement as HTMLElement;
    expect(radice.querySelector('button, input')).toBeNull();
  });
});
