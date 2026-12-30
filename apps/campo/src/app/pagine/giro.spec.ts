import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';
import { ArchivioCoda } from '../core/archivio-coda';
import { ArchivioCodaMemoria } from '../core/archivio-coda.memoria';
import { ArchivioGiro } from '../core/archivio-giro';
import { ArchivioGiroMemoria } from '../core/archivio-giro.memoria';
import { ArchivioRicevute } from '../core/archivio-ricevute';
import { ArchivioRicevuteMemoria } from '../core/archivio-ricevute.memoria';
import { dataLocaleIso } from '../core/giro.service';
import type { GiroVista } from '../core/modelli';
import { SessioneService } from '../core/sessione.service';
import { GiroPagina } from './giro';

describe('Pagina del giro: azienda attiva accanto all’autista', () => {
  const oggi = dataLocaleIso();
  const giro: GiroVista = {
    data: oggi,
    azienda: { nome: 'Trasporti Verdi Srl' },
    autista: { id: 'a1', nome: 'Mario', cognome: 'Bianchi' },
    ritiri: [],
  };
  const token = `h.${btoa(JSON.stringify({ sub: 'u1', tenantId: 'A' }))}.s`;
  let archivio: ArchivioGiroMemoria;
  let http: HttpTestingController;

  beforeEach(() => {
    localStorage.clear();
    archivio = new ArchivioGiroMemoria();
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        provideRouter([]),
        { provide: ArchivioGiro, useValue: archivio },
        { provide: ArchivioCoda, useValue: new ArchivioCodaMemoria() },
        { provide: ArchivioRicevute, useValue: new ArchivioRicevuteMemoria() },
      ],
    });
    http = TestBed.inject(HttpTestingController);
    TestBed.inject(SessioneService).salvaDaFragment(`#accessToken=${token}&refreshToken=r`);
  });

  const apri = async () => {
    const fixture = TestBed.createComponent(GiroPagina);
    fixture.detectChanges();
    await fixture.whenStable();
    const richiesta = http.expectOne((r) => r.url === '/api/v1/campo/giro');
    const riga = () =>
      (fixture.nativeElement as HTMLElement).querySelector('.testata .sotto')?.textContent ?? '';
    return { fixture, richiesta, riga };
  };

  it('in rete la mostra e la salva con la copia del giro', async () => {
    const { fixture, richiesta, riga } = await apri();
    richiesta.flush(giro);
    await fixture.whenStable();
    expect(riga()).toContain('Mario Bianchi');
    expect(riga()).toContain('Trasporti Verdi Srl');
    await vi.waitFor(() =>
      expect(archivio.corrente?.giro.azienda).toEqual({ nome: 'Trasporti Verdi Srl' }),
    );
  });

  it('senza rete la legge dalla copia sul telefono', async () => {
    await archivio.salva({
      utenteId: 'u1',
      data: oggi,
      aggiornatoIl: new Date().toISOString(),
      giro,
    });
    const { fixture, richiesta, riga } = await apri();
    richiesta.error(new ProgressEvent('error'), { status: 0 });
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(riga()).toContain('Trasporti Verdi Srl');
    });
  });

  it('una copia salvata prima, senza azienda, si apre senza rete come prima', async () => {
    await archivio.salva({
      utenteId: 'u1',
      data: oggi,
      aggiornatoIl: new Date().toISOString(),
      giro: { data: oggi, autista: giro.autista, ritiri: [] },
    });
    const { fixture, richiesta, riga } = await apri();
    richiesta.error(new ProgressEvent('error'), { status: 0 });
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(riga().trim()).toBe(`Mario Bianchi · ${oggi}`);
    });
  });

  it('se il server non la manda la riga resta senza separatore in coda', async () => {
    const { fixture, richiesta, riga } = await apri();
    richiesta.flush({ ...giro, azienda: undefined });
    await fixture.whenStable();
    expect(riga().trim()).toBe(`Mario Bianchi · ${oggi}`);
  });
});
