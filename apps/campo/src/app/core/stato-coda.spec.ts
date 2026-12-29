import { TestBed } from '@angular/core/testing';
import { signal } from '@angular/core';
import { CodaEventi } from './coda-eventi';
import { CodaRicevute } from './coda-ricevute';
import { StatoCoda } from './stato-coda';

const finta = () => ({
  daInviare: signal(0),
  fotoDaInviare: signal(0),
  bloccata: signal<string | null>(null),
  rifiutati: signal(0),
  rifiutate: signal(0),
  nonSalvato: signal(false),
  nonSalvata: signal(false),
  diAltriUtenti: signal(0),
  diAltraAzienda: signal(0),
  senzaAzienda: signal<unknown[]>([]),
  confermaAzienda: vi.fn(),
  scartaSenzaAzienda: vi.fn(),
  scartaDiAltraAzienda: vi.fn(),
});

describe('StatoCoda: voci di un altra azienda o senza azienda', () => {
  let eventi: ReturnType<typeof finta>;
  let ricevute: ReturnType<typeof finta>;
  const monta = () => {
    const f = TestBed.createComponent(StatoCoda);
    f.detectChanges();
    const el = f.nativeElement as HTMLElement;
    return {
      testo: (id: string) =>
        el.querySelector(`[data-testid="${id}"]`)?.textContent?.replace(/\s+/g, ' ') ?? null,
      tocca: (id: string) => el.querySelector<HTMLButtonElement>(`[data-testid="${id}"]`)?.click(),
    };
  };

  beforeEach(() => {
    eventi = finta();
    ricevute = finta();
    TestBed.configureTestingModule({
      imports: [StatoCoda],
      providers: [
        { provide: CodaEventi, useValue: eventi },
        { provide: CodaRicevute, useValue: ricevute },
      ],
    });
  });
  afterEach(() => vi.restoreAllMocks());

  it('niente voci: nessun avviso', () => {
    const v = monta();
    expect(v.testo('altra-azienda')).toBeNull();
    expect(v.testo('senza-azienda')).toBeNull();
  });

  it('altra azienda: dice quante, perche non partono e cosa fare', () => {
    eventi.diAltraAzienda.set(2);
    ricevute.diAltraAzienda.set(1);
    const t = monta().testo('altra-azienda');
    expect(t).toContain("2 esiti e 1 ricevuta registrati per un'altra azienda");
    expect(t).toContain("Avvisa l'ufficio di quell'azienda");
  });

  it('altra azienda: si scarta solo dopo la conferma', () => {
    eventi.diAltraAzienda.set(1);
    const v = monta();
    const chiedi = vi.spyOn(window, 'confirm').mockReturnValue(false);
    v.tocca('scarta-altra-azienda');
    expect(eventi.scartaDiAltraAzienda).not.toHaveBeenCalled();
    chiedi.mockReturnValue(true);
    v.tocca('scarta-altra-azienda');
    expect(eventi.scartaDiAltraAzienda).toHaveBeenCalledOnce();
    expect(ricevute.scartaDiAltraAzienda).toHaveBeenCalledOnce();
  });

  it('senza azienda: chiede di chi sono; «invia» conferma, «scarta» chiede ancora', () => {
    eventi.senzaAzienda.set([{}]);
    const v = monta();
    expect(v.testo('senza-azienda')).toContain('1 esito');
    expect(v.testo('senza-azienda')).toContain("l'azienda con cui sei entrato adesso");
    v.tocca('conferma-azienda');
    expect(eventi.confermaAzienda).toHaveBeenCalledOnce();
    expect(ricevute.confermaAzienda).toHaveBeenCalledOnce();
    vi.spyOn(window, 'confirm').mockReturnValue(false);
    v.tocca('scarta-senza-azienda');
    expect(eventi.scartaSenzaAzienda).not.toHaveBeenCalled();
  });
});
