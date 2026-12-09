import { ComponentFixture, TestBed } from '@angular/core/testing'
import { NoopAnimationsModule } from '@angular/platform-browser/animations'
import { FirContinuitaBadgeComponent } from './fir-continuita-badge.component'

describe('FirContinuitaBadgeComponent', () => {
  let fixture: ComponentFixture<FirContinuitaBadgeComponent>
  const el = (): HTMLElement => fixture.nativeElement
  const cerca = (id: string) => el().querySelector(`[data-testid="${id}"]`)

  function crea(
    fir: {
      continuita?: { periodoId: string; dal: string } | null
      numeroVidimatoConsumato?: string | null
    },
    conNumeroVidimato = false
  ) {
    fixture = TestBed.createComponent(FirContinuitaBadgeComponent)
    fixture.componentInstance.fir = fir
    fixture.componentInstance.conNumeroVidimato = conNumeroVidimato
    fixture.detectChanges()
  }

  beforeEach(() =>
    TestBed.configureTestingModule({ imports: [FirContinuitaBadgeComponent, NoopAnimationsModule] })
  )

  it('badge presente solo con il periodo di continuità', () => {
    crea({ continuita: { periodoId: 'p1', dal: '2026-12-09T08:30:00Z' } })
    expect(cerca('fir-continuita-badge')?.textContent).toContain('Cartaceo, continuità del 09/12')
  })

  it('nessun badge senza periodo', () => {
    crea({ continuita: null })
    expect(cerca('fir-continuita-badge')).toBeNull()
  })

  it('il badge e raggiungibile da tastiera e porta la descrizione per i lettori di schermo', () => {
    crea({ continuita: { periodoId: 'p1', dal: '2026-12-09T08:30:00Z' } })
    const badge = cerca('fir-continuita-badge') as HTMLElement
    expect(badge.getAttribute('tabindex')).toBe('0')
    expect(badge.querySelector('.sr-only')?.textContent).toContain('09/12/2026')
  })

  it('il numero vidimato si mostra solo se richiesto e presente, anche fuori continuità', () => {
    crea({ numeroVidimatoConsumato: 'MI-0001-000042' }, true)
    expect(cerca('fir-numero-vidimato')?.textContent).toContain(
      'Cartaceo vidimato n. MI-0001-000042'
    )
    expect(cerca('fir-continuita-badge')).toBeNull()
  })

  it('nella lista (senza conNumeroVidimato) il numero non compare', () => {
    crea({ numeroVidimatoConsumato: 'MI-0001-000042' }, false)
    expect(cerca('fir-numero-vidimato')).toBeNull()
  })

  it('senza numero consumato nessuna etichetta', () => {
    crea({ numeroVidimatoConsumato: null }, true)
    expect(cerca('fir-numero-vidimato')).toBeNull()
  })
})
