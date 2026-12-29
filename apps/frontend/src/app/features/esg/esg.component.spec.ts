import { ComponentFixture, TestBed } from '@angular/core/testing'
import { provideNoopAnimations } from '@angular/platform-browser/animations'
import { of } from 'rxjs'
import { ToastService } from '../../core/services/toast.service'
import { EsgComponent } from './esg.component'
import { EsgReport, EsgService } from './esg.service'

const REPORT: EsgReport = {
  period: null,
  totals: {
    producedKg: 12500,
    recoveryKg: 9000,
    awaitingKg: 500,
    disposalKg: 3000,
    unclassifiedKg: 250,
    recyclingRate: 0.72,
  },
  senzaPeso: { formulari: 2, unita: ['litri'] },
  landfillDivertedKg: 9000,
  co2AvoidedKg: 4200,
  byCer: [
    {
      cerCode: '17 04 05',
      recoveryKg: 9000,
      awaitingKg: 500,
      disposalKg: 3000,
      unclassifiedKg: 250,
      co2AvoidedKg: 4200,
    },
  ],
}

describe('EsgComponent (DOM)', () => {
  let fixture: ComponentFixture<EsgComponent>
  const el = () => fixture.nativeElement as HTMLElement

  beforeEach(async () => {
    const service = jasmine.createSpyObj<EsgService>('EsgService', ['getReport'])
    service.getReport.and.returnValue(of(REPORT))
    await TestBed.configureTestingModule({
      imports: [EsgComponent],
      providers: [
        provideNoopAnimations(),
        { provide: EsgService, useValue: service },
        { provide: ToastService, useValue: jasmine.createSpyObj('ToastService', ['error']) },
      ],
    }).compileComponents()
    fixture = TestBed.createComponent(EsgComponent)
    fixture.detectChanges()
  })
  afterEach(() => fixture.destroy())

  it('scrive «CO₂» col pedice ovunque, mai «CO2»', () => {
    const testo = el().textContent ?? ''
    expect(testo).toContain('CO₂')
    expect(testo).not.toContain('CO2')
    expect(el().querySelector('h1')!.textContent).toContain('ESG / CO₂')
  })

  it('la card «CO₂ evitata» è una card come le altre: niente bordo né fondo teal', () => {
    const card = Array.from(el().querySelectorAll<HTMLElement>('.stat-card')).find(c =>
      c.textContent!.includes('CO₂ evitata')
    )!
    expect(card).toBeDefined()
    expect(card.className).not.toContain('accent')
    const altra = Array.from(el().querySelectorAll<HTMLElement>('.stat-card')).find(c =>
      c.textContent!.includes('Tasso di recupero')
    )!
    expect(getComputedStyle(card).borderTopColor).toBe(getComputedStyle(altra).borderTopColor)
    expect(getComputedStyle(card).backgroundColor).toBe(getComputedStyle(altra).backgroundColor)
  })

  it('mostra a parte i rifiuti «In attesa di recupero» (R12 e R13)', () => {
    const card = Array.from(el().querySelectorAll<HTMLElement>('.stat-card')).find(c =>
      c.textContent!.includes('In attesa di recupero')
    )!
    expect(card).toBeDefined()
    expect(card.textContent).toContain('500')
    expect(card.textContent).toContain('R12')
    const intestazioni = Array.from(el().querySelectorAll('th')).map(t => t.textContent!.trim())
    expect(intestazioni).toContain('In attesa di recupero (kg)')
  })

  it('spiega le regole, mostra i «Non classificato» e avvisa dei formulari senza peso', () => {
    const testo = (id: string) =>
      el().querySelector(`[data-testid="${id}"]`)!.textContent!.replace(/\s+/g, ' ')
    expect(testo('esg-regole')).toContain('data di presa in carico (se manca, di trasporto)')
    expect(testo('esg-regole')).toContain('R12 e R13')
    expect(testo('esg-senza-peso')).toContain('(litri): 2.')
    const intestazioni = Array.from(el().querySelectorAll('th')).map(t => t.textContent!.trim())
    expect(intestazioni).toContain('Non classificato (kg)')
  })
})
