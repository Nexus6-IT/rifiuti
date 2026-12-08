import { ComponentFixture, TestBed } from '@angular/core/testing'
import { provideRouter } from '@angular/router'
import { of, throwError } from 'rxjs'
import { RentriCopieDaGestireComponent } from './rentri-copie-da-gestire.component'
import { DaGestire, RentriCopieDaGestireService } from './rentri-copie-da-gestire.service'

function dati(over: Partial<DaGestire> = {}): DaGestire {
  return {
    digitaliDaConfermare: [
      {
        id: 'd1',
        firId: 'fir-1',
        numeroFir: 'BCDFG000001BC',
        ruolo: 'PRODUTTORE',
        stato: 'DA_CONFERMARE',
        rilevataIl: '2026-12-01T08:00:00.000Z',
      },
    ],
    cartaceeDaConfermare: [
      {
        id: 'c1',
        firId: 'fir-2',
        numeroFir: 'BCDFG000002BC',
        ruolo: 'TRASPORTATORE',
        stato: 'DA_CONFERMARE',
        rilevataIl: '2026-12-02T08:00:00.000Z',
      },
    ],
    senzaFirLocale: [
      { tipo: 'DIGITALE', numeroFir: 'ZZZZZ000009ZZ', ruolo: 'PRODUTTORE' },
      { tipo: 'CARTACEA', numeroFir: 'YYYYY000008YY', ruolo: 'INTERMEDIARIO' },
    ],
    ...over,
  }
}

describe('RentriCopieDaGestireComponent', () => {
  let fixture: ComponentFixture<RentriCopieDaGestireComponent>
  let service: jasmine.SpyObj<RentriCopieDaGestireService>

  function setup(risposta: ReturnType<RentriCopieDaGestireService['carica']>): void {
    service = jasmine.createSpyObj<RentriCopieDaGestireService>('RentriCopieDaGestireService', [
      'carica',
    ])
    service.carica.and.returnValue(risposta)
    TestBed.configureTestingModule({
      imports: [RentriCopieDaGestireComponent],
      providers: [provideRouter([]), { provide: RentriCopieDaGestireService, useValue: service }],
    })
    fixture = TestBed.createComponent(RentriCopieDaGestireComponent)
    fixture.detectChanges()
  }
  const el = (): HTMLElement => fixture.nativeElement as HTMLElement
  const q = (id: string): HTMLElement | null => el().querySelector(`[data-testid="${id}"]`)
  const righe = (id: string): number => q(id)?.querySelectorAll('tbody tr').length ?? 0

  it('mostra i due elenchi: da confermare (digitali e cartacee) e senza FIR locale', () => {
    setup(of(dati()))
    expect(righe('da-gestire-da-confermare')).toBe(2)
    expect(righe('da-gestire-senza-fir')).toBe(2)
    expect(q('da-gestire-da-confermare')?.textContent).toContain('BCDFG000001BC')
    expect(q('da-gestire-da-confermare')?.textContent).toContain('BCDFG000002BC')
    expect(q('da-gestire-senza-fir')?.textContent).toContain('ZZZZZ000009ZZ')
    expect(q('da-gestire-senza-fir')?.textContent).toContain('Cartacea')
  })

  it('le copie da confermare portano al FIR e alla pagina delle copie cartacee', () => {
    setup(of(dati()))
    const link = q('da-gestire-da-confermare')?.querySelectorAll('a') ?? []
    const href = Array.from(link).map(a => a.getAttribute('href'))
    expect(href).toContain('/fir/fir-1')
    expect(href).toContain('/fir/fir-2')
  })

  it('senza copie da gestire mostra lo stato vuoto', () => {
    setup(of(dati({ digitaliDaConfermare: [], cartaceeDaConfermare: [], senzaFirLocale: [] })))
    expect(q('da-gestire-vuoto')).not.toBeNull()
    expect(q('da-gestire-da-confermare')).toBeNull()
    expect(q('da-gestire-senza-fir')).toBeNull()
  })

  it('un errore di caricamento si dice, senza elenchi', () => {
    setup(throwError(() => new Error('rete')))
    expect(q('da-gestire-errore')).not.toBeNull()
    expect(q('da-gestire-da-confermare')).toBeNull()
  })

  it('i titoli delle sezioni hanno lo stile del componente stesso (non quello della pagina padre)', () => {
    setup(of(dati()))
    const titolo = el().querySelector('h2.cc-titolo') as HTMLElement
    expect(getComputedStyle(titolo).marginBottom).not.toBe('')
    expect(getComputedStyle(titolo).fontFamily).toBeTruthy()
    expect(parseFloat(getComputedStyle(titolo).marginTop)).toBe(0)
    expect(parseFloat(getComputedStyle(titolo).marginBottom)).toBeGreaterThan(0)
  })
})
