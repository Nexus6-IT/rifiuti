import {
  ComponentFixture,
  TestBed,
  fakeAsync,
  tick,
  discardPeriodicTasks,
} from '@angular/core/testing'
import { signal } from '@angular/core'
import { provideRouter } from '@angular/router'
import { of, throwError } from 'rxjs'
import { AuthService } from '../../../core/services/auth.service'
import { ToastService } from '../../../core/services/toast.service'
import {
  INTERVALLO_POLLING_MS,
  StatoEnteBannerComponent,
  varianteBanner,
} from './stato-ente-banner.component'
import {
  ContinuitaService,
  PeriodoContinuita,
  ServizioRentri,
  StatoContinuita,
  StatoEnte,
  StatoEnteVista,
  StatoServizio,
} from './continuita.service'

function vista(
  stati: Partial<Record<ServizioRentri, StatoEnte>> = {},
  extra: { manutenzioni?: string[]; dal?: string; fonte?: StatoServizio['fonte'] } = {}
): StatoEnteVista {
  const tutti: ServizioRentri[] = [
    'FORMULARI',
    'CA_RENTRI',
    'VIDIMAZIONE_FORMULARI',
    'DATI_REGISTRI',
    'ANAGRAFICHE',
    'CODIFICHE',
  ]
  return {
    aggiornatoIl: '2026-12-09T10:00:00.000Z',
    continuitaConsigliata: false,
    servizi: tutti.map(servizio => ({
      servizio,
      stato: stati[servizio] ?? 'OPERATIVO',
      dal:
        stati[servizio] && stati[servizio] !== 'OPERATIVO'
          ? (extra.dal ?? '2026-12-09T09:15:00.000Z')
          : null,
      fonte: stati[servizio] && stati[servizio] !== 'OPERATIVO' ? (extra.fonte ?? 'PASSIVO') : null,
      ultimoEsitoIl: null,
      messaggioEnte: null,
      manutenzioni: servizio === 'ANAGRAFICHE' ? (extra.manutenzioni ?? []) : [],
      continuitaConsigliata: false,
    })),
  }
}

function periodo(chiuso = false): PeriodoContinuita {
  return {
    id: 'p1',
    apertoIl: '2026-12-09T09:30:00.000Z',
    apertoDa: 'u1',
    motivoApertura: 'x',
    statoEnteAllApertura: {},
    chiusoIl: chiuso ? '2026-12-09T11:00:00.000Z' : null,
    chiusoDa: null,
    motivoChiusura: null,
    elencoCompletoIl: null,
  }
}

const nessuna: StatoContinuita = { periodoAperto: null, ultimiPeriodi: [] }
const attiva: StatoContinuita = { periodoAperto: periodo(), ultimiPeriodi: [periodo()] }

describe('varianteBanner', () => {
  it('una risposta senza servizi vale come stato non letto (nessuna eccezione nel layout)', () => {
    const malformato = { data: [], items: [], total: 0 } as unknown as Parameters<
      typeof varianteBanner
    >[0]
    expect(() => varianteBanner(malformato, null)).not.toThrow()
    expect(varianteBanner(malformato, null)).toBeNull()
  })

  it('nessun banner con tutto operativo e nessuna manutenzione', () => {
    expect(varianteBanner(vista(), nessuna)).toBeNull()
  })
  it('rosso solo con FORMULARI o CA_RENTRI non disponibili', () => {
    expect(varianteBanner(vista({ FORMULARI: 'NON_DISPONIBILE' }), nessuna)).toBe('ROSSO')
    expect(varianteBanner(vista({ CA_RENTRI: 'NON_DISPONIBILE' }), nessuna)).toBe('ROSSO')
    expect(varianteBanner(vista({ DATI_REGISTRI: 'NON_DISPONIBILE' }), nessuna)).toBe('GIALLO')
  })
  it('giallo con un servizio lento o in ripresa', () => {
    expect(varianteBanner(vista({ FORMULARI: 'LENTO' }), nessuna)).toBe('GIALLO')
    expect(varianteBanner(vista({ FORMULARI: 'IN_RIPRESA' }), nessuna)).toBe('GIALLO')
  })
  it('blu con una manutenzione annunciata', () => {
    expect(varianteBanner(vista({}, { manutenzioni: ['sabato'] }), nessuna)).toBe('BLU')
  })
  it('viola con la continuita attiva, verde se FORMULARI e CA_RENTRI sono tornati', () => {
    expect(varianteBanner(vista({ FORMULARI: 'NON_DISPONIBILE' }), attiva)).toBe('VIOLA')
    expect(varianteBanner(vista({ FORMULARI: 'IN_RIPRESA' }), attiva)).toBe('VIOLA')
    expect(varianteBanner(vista(), attiva)).toBe('VERDE')
  })
  it('un periodo chiuso non conta come continuita attiva', () => {
    expect(
      varianteBanner(vista(), { periodoAperto: null, ultimiPeriodi: [periodo(true)] })
    ).toBeNull()
  })
})

describe('StatoEnteBannerComponent', () => {
  let fixture: ComponentFixture<StatoEnteBannerComponent>
  let service: jasmine.SpyObj<ContinuitaService>
  let toast: jasmine.SpyObj<ToastService>

  function setup(role: string, stato: StatoEnteVista, continuita: StatoContinuita): void {
    service = jasmine.createSpyObj<ContinuitaService>('ContinuitaService', [
      'statoEnte',
      'continuita',
      'attiva',
      'disattiva',
    ])
    service.statoEnte.and.returnValue(of(stato))
    service.continuita.and.returnValue(of(continuita))
    toast = jasmine.createSpyObj<ToastService>('ToastService', ['success', 'error'])
    TestBed.configureTestingModule({
      imports: [StatoEnteBannerComponent],
      providers: [
        provideRouter([]),
        { provide: ContinuitaService, useValue: service },
        {
          provide: AuthService,
          useValue: { currentUser: signal({ id: 'u1', email: 'a@b.it', role }) },
        },
        { provide: ToastService, useValue: toast },
      ],
    })
    fixture = TestBed.createComponent(StatoEnteBannerComponent)
    fixture.detectChanges()
  }

  const el = (): HTMLElement => fixture.nativeElement as HTMLElement
  const q = (id: string): HTMLElement | null => el().querySelector(`[data-testid="${id}"]`)

  function nascondiScheda(nascosta: boolean): void {
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () => (nascosta ? 'hidden' : 'visible'),
    })
  }

  afterEach(() => {
    delete (document as unknown as Record<string, unknown>)['visibilityState']
  })

  it("rosso: dice «secondo le verifiche di WasteFlow», ha role=status/aria-live e mai «l'ente ha dichiarato»", () => {
    setup('ADMIN', vista({ FORMULARI: 'NON_DISPONIBILE' }), nessuna)
    const banner = q('stato-ente-banner') as HTMLElement
    expect(banner.getAttribute('data-variante')).toBe('ROSSO')
    expect(banner.getAttribute('role')).toBe('status')
    expect(banner.getAttribute('aria-live')).toBe('polite')
    expect(q('stato-ente-banner-testo')?.textContent).toContain('secondo le verifiche di WasteFlow')
    expect(q('stato-ente-banner-testo')?.textContent).toMatch(/non risponde dalle \d\d:\d\d/)
    expect(el().textContent).not.toContain("l'ente ha dichiarato")
  })

  it('«Attiva la continuità» c’è per ADMIN e manca per OPERATOR, VIEWER e SUPER_ADMIN', () => {
    setup('ADMIN', vista({ FORMULARI: 'NON_DISPONIBILE' }), nessuna)
    expect(q('banner-attiva')).not.toBeNull()
    for (const ruolo of ['OPERATOR', 'VIEWER', 'SUPER_ADMIN']) {
      TestBed.resetTestingModule()
      setup(ruolo, vista({ FORMULARI: 'NON_DISPONIBILE' }), nessuna)
      expect(q('banner-attiva')).toBeNull()
    }
  })

  it('giallo, blu, viola e verde con i loro testi; il pulsante di chiusura solo ad ADMIN', () => {
    setup('ADMIN', vista({ FORMULARI: 'LENTO' }), nessuna)
    expect(q('stato-ente-banner')?.getAttribute('data-variante')).toBe('GIALLO')
    expect(q('banner-attiva')).toBeNull()
    TestBed.resetTestingModule()
    setup('ADMIN', vista({}, { manutenzioni: ['x'] }), nessuna)
    expect(q('stato-ente-banner-testo')?.textContent).toContain('Manutenzione programmata')
    TestBed.resetTestingModule()
    setup('OPERATOR', vista({ FORMULARI: 'NON_DISPONIBILE' }), attiva)
    expect(q('stato-ente-banner-testo')?.textContent).toContain('i FIR si emettono su carta')
    TestBed.resetTestingModule()
    setup('ADMIN', vista(), attiva)
    expect(q('stato-ente-banner-testo')?.textContent).toContain("L'ente è tornato")
    expect(q('banner-chiudi')).not.toBeNull()
    TestBed.resetTestingModule()
    setup('OPERATOR', vista(), attiva)
    expect(q('banner-chiudi')).toBeNull()
  })

  it('nessun banner se tutto va bene', () => {
    setup('ADMIN', vista(), nessuna)
    expect(q('stato-ente-banner')).toBeNull()
  })

  it('attivazione senza motivo; se il backend lo richiede (400) mostra il campo obbligatorio e blocca l’invio vuoto', async () => {
    setup('ADMIN', vista({ FORMULARI: 'NON_DISPONIBILE' }), nessuna)
    service.attiva.and.returnValues(
      throwError(() => ({
        status: 400,
        error: { error: 'MOTIVO_CONTINUITA_OBBLIGATORIO', message: 'Indica il motivo.' },
      })),
      of(periodo())
    )
    ;(q('banner-attiva') as HTMLButtonElement).click()
    fixture.detectChanges()
    await new Promise(r => setTimeout(r))
    expect(q('banner-form')?.textContent).toContain('Motivo (facoltativo)')
    expect((q('banner-motivo') as HTMLTextAreaElement).value).toMatch(/^Ente non disponibile dalle/)
    ;(q('banner-conferma') as HTMLButtonElement).click()
    fixture.detectChanges()
    await new Promise(r => setTimeout(r))
    expect(service.attiva).toHaveBeenCalledWith(
      jasmine.stringMatching(/^Ente non disponibile dalle \d\d:\d\d, rilevato da WasteFlow$/)
    )
    expect(q('banner-form')?.textContent).toContain('Motivo (obbligatorio)')
    expect(q('banner-errore')?.textContent).toContain('Indica il motivo.')
    const area = q('banner-motivo') as HTMLTextAreaElement
    area.value = ''
    area.dispatchEvent(new Event('input'))
    fixture.detectChanges()
    expect((q('banner-conferma') as HTMLButtonElement).disabled).toBeTrue()
    area.value = 'Comunicazione ufficiale del 9/12'
    area.dispatchEvent(new Event('input'))
    fixture.detectChanges()
    ;(q('banner-conferma') as HTMLButtonElement).click()
    fixture.detectChanges()
    expect(service.attiva).toHaveBeenCalledWith('Comunicazione ufficiale del 9/12')
    expect(toast.success).toHaveBeenCalled()
    expect(q('banner-form')).toBeNull()
  })

  it('chiusura: motivo facoltativo, chiama disattiva', () => {
    setup('ADMIN', vista(), attiva)
    service.disattiva.and.returnValue(of(periodo(true)))
    ;(q('banner-chiudi') as HTMLButtonElement).click()
    fixture.detectChanges()
    ;(q('banner-conferma') as HTMLButtonElement).click()
    expect(service.disattiva).toHaveBeenCalled()
  })

  it('polling ogni 60 s, sospeso con la scheda nascosta e ripreso al ritorno', fakeAsync(() => {
    setup('ADMIN', vista(), nessuna)
    expect(service.statoEnte).toHaveBeenCalledTimes(1)
    tick(INTERVALLO_POLLING_MS)
    expect(service.statoEnte).toHaveBeenCalledTimes(2)
    nascondiScheda(true)
    tick(INTERVALLO_POLLING_MS * 3)
    expect(service.statoEnte).toHaveBeenCalledTimes(2)
    nascondiScheda(false)
    document.dispatchEvent(new Event('visibilitychange'))
    expect(service.statoEnte).toHaveBeenCalledTimes(3)
    tick(INTERVALLO_POLLING_MS)
    expect(service.statoEnte).toHaveBeenCalledTimes(4)
    fixture.destroy()
    tick(INTERVALLO_POLLING_MS * 2)
    expect(service.statoEnte).toHaveBeenCalledTimes(4)
    discardPeriodicTasks()
  }))

  it('un errore di lettura non fa sparire il banner già mostrato', fakeAsync(() => {
    setup('ADMIN', vista({ FORMULARI: 'NON_DISPONIBILE' }), nessuna)
    service.statoEnte.and.returnValue(throwError(() => new Error('rete')))
    tick(INTERVALLO_POLLING_MS)
    fixture.detectChanges()
    expect(q('stato-ente-banner')?.getAttribute('data-variante')).toBe('ROSSO')
    discardPeriodicTasks()
  }))

  it('I2: «Attiva la continuità» non compare finché la continuità non è stata letta, né se la lettura fallisce', () => {
    service = jasmine.createSpyObj<ContinuitaService>('ContinuitaService', [
      'statoEnte',
      'continuita',
      'attiva',
      'disattiva',
    ])
    service.statoEnte.and.returnValue(of(vista({ FORMULARI: 'NON_DISPONIBILE' })))
    service.continuita.and.returnValue(throwError(() => new Error('rete')))
    TestBed.configureTestingModule({
      imports: [StatoEnteBannerComponent],
      providers: [
        provideRouter([]),
        { provide: ContinuitaService, useValue: service },
        {
          provide: AuthService,
          useValue: { currentUser: signal({ id: 'u1', email: 'a@b.it', role: 'ADMIN' }) },
        },
        {
          provide: ToastService,
          useValue: jasmine.createSpyObj('ToastService', ['success', 'error']),
        },
      ],
    })
    fixture = TestBed.createComponent(StatoEnteBannerComponent)
    fixture.detectChanges()
    expect(q('stato-ente-banner')?.getAttribute('data-variante')).toBe('ROSSO')
    expect(q('banner-attiva')).toBeNull()
  })

  it('B1: una dichiarazione dell’amministrazione non si presenta come verifica di WasteFlow', () => {
    setup('OPERATOR', vista({ FORMULARI: 'NON_DISPONIBILE' }, { fonte: 'DICHIARAZIONE' }), nessuna)
    const t = q('stato-ente-banner-testo')?.textContent ?? ''
    expect(t).toContain("Segnalazione dell'amministrazione di WasteFlow")
    expect(t).not.toContain('secondo le verifiche di WasteFlow')
  })

  it('M2: il testo verde dice «un amministratore» a chi non è ADMIN', () => {
    setup('OPERATOR', vista(), attiva)
    expect(q('stato-ente-banner-testo')?.textContent).toContain('un amministratore')
    TestBed.resetTestingModule()
    setup('ADMIN', vista(), attiva)
    expect(q('stato-ente-banner-testo')?.textContent).not.toContain('un amministratore')
  })
})
