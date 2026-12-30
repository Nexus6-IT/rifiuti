import { ComponentFixture, TestBed } from '@angular/core/testing'
import { NoopAnimationsModule } from '@angular/platform-browser/animations'
import { provideRouter } from '@angular/router'
import { of, throwError } from 'rxjs'
import { BillingApiService } from '../../core/services/billing-api.service'
import { BillingPageComponent } from './billing-page.component'

describe('BillingPageComponent: abbonamento gia attivo', () => {
  let fixture: ComponentFixture<BillingPageComponent>
  let api: jasmine.SpyObj<BillingApiService>

  beforeEach(() => {
    api = jasmine.createSpyObj('BillingApiService', ['getStatus', 'createCheckout', 'createPortal'])
    api.getStatus.and.returnValue(
      of({
        tier: 'TRIAL',
        status: 'TRIAL',
        subscriptionEnd: null,
        firLimitPerMonth: 10,
        userLimitTotal: 2,
        stripeCustomerId: 'cus_1',
        stripeSubscriptionId: null,
        stripeConfigured: true,
        testMode: false,
      }) as never
    )
    TestBed.configureTestingModule({
      imports: [BillingPageComponent, NoopAnimationsModule],
      providers: [provideRouter([]), { provide: BillingApiService, useValue: api }],
    })
    fixture = TestBed.createComponent(BillingPageComponent)
    fixture.detectChanges()
  })

  const testo = () => (fixture.nativeElement as HTMLElement).textContent!
  const gestisci = () =>
    Array.from((fixture.nativeElement as HTMLElement).querySelectorAll('button')).some(b =>
      (b.textContent ?? '').includes('Gestisci abbonamento')
    )

  it('409 ABBONAMENTO_GIA_ATTIVO: lo dice e fa comparire «Gestisci abbonamento»', () => {
    expect(gestisci()).toBeFalse()
    api.createCheckout.and.returnValue(
      throwError(() => ({ status: 409, error: { error: 'ABBONAMENTO_GIA_ATTIVO' } }))
    )
    fixture.componentInstance.avviaCheckout('PROFESSIONAL')
    fixture.detectChanges()
    expect(testo()).toContain('ha già un abbonamento')
    expect(gestisci()).toBeTrue()
    expect(api.getStatus).toHaveBeenCalledTimes(2)
  })

  for (const codice of ['ABBONAMENTO_GIA_ATTIVO', 'CHECKOUT_IN_CORSO']) {
    it(`409 ${codice}: mostra il messaggio scritto dal server`, () => {
      const message = 'Pagamento non riuscito: aggiorna il pagamento.'
      api.createCheckout.and.returnValue(
        throwError(() => ({ status: 409, error: { error: codice, message } }))
      )
      fixture.componentInstance.avviaCheckout('PROFESSIONAL')
      fixture.detectChanges()
      expect(testo()).toContain(message)
    })
  }

  it('altro errore: messaggio generico', () => {
    api.createCheckout.and.returnValue(
      throwError(() => ({ status: 500, error: { message: 'An unexpected error occurred' } }))
    )
    fixture.componentInstance.avviaCheckout('PROFESSIONAL')
    fixture.detectChanges()
    expect(testo()).toContain('Impossibile avviare il checkout')
    expect(testo()).not.toContain('unexpected')
    expect(gestisci()).toBeFalse()
  })
})

describe('BillingPageComponent: fine della prova', () => {
  function testoCon(status: string, subscriptionEnd: string | null): string {
    const api = jasmine.createSpyObj('BillingApiService', ['getStatus'])
    api.getStatus.and.returnValue(of({ tier: 'TRIAL', status, subscriptionEnd }) as never)
    TestBed.configureTestingModule({
      imports: [BillingPageComponent, NoopAnimationsModule],
      providers: [provideRouter([]), { provide: BillingApiService, useValue: api }],
    })
    const fixture = TestBed.createComponent(BillingPageComponent)
    fixture.detectChanges()
    return (fixture.nativeElement as HTMLElement).textContent!
  }

  it('in prova con data: «Prova fino al», col giorno di Roma', () => {
    // 22:59:59.999 UTC del 15 gennaio e' ancora il 15 a Roma.
    expect(testoCon('TRIAL', '2027-01-15T22:59:59.999Z')).toContain('Prova fino al 15/01/2027')
  })

  it('il giorno e quello italiano anche dopo la mezzanotte UTC', () => {
    expect(testoCon('TRIAL', '2027-01-15T23:30:00.000Z')).toContain('Prova fino al 16/01/2027')
  })

  it('in prova senza data: niente', () => {
    expect(testoCon('TRIAL', null)).not.toContain('Prova fino al')
  })

  it('piano attivo: resta la scadenza, non la prova', () => {
    const testo = testoCon('ACTIVE', '2027-01-15T12:00:00.000Z')
    expect(testo).toContain('Scadenza')
    expect(testo).not.toContain('Prova fino al')
  })
})

describe('BillingPageComponent: prova terminata', () => {
  function pagina(subscriptionEnd: string, testMode: boolean): HTMLElement {
    const api = jasmine.createSpyObj('BillingApiService', ['getStatus'])
    api.getStatus.and.returnValue(
      of({ tier: 'TRIAL', status: 'TRIAL', subscriptionEnd, testMode }) as never
    )
    TestBed.configureTestingModule({
      imports: [BillingPageComponent, NoopAnimationsModule],
      providers: [provideRouter([]), { provide: BillingApiService, useValue: api }],
    })
    const fixture = TestBed.createComponent(BillingPageComponent)
    fixture.detectChanges()
    return fixture.nativeElement as HTMLElement
  }
  const avviso = (el: HTMLElement) =>
    el.querySelector('[data-testid="avviso-prova-terminata"]')?.textContent
  const badge = (el: HTMLElement) => el.querySelector('.status-badge')!

  it('avviso, e badge non verde', () => {
    const el = pagina('2026-01-15T22:59:59.999Z', false)
    expect(avviso(el)).toContain('terminata il 15/01/2026')
    expect(avviso(el)).toContain('Scegli un piano')
    expect(badge(el).textContent!.trim()).toBe('Prova terminata')
    expect(badge(el).classList).toContain('status-badge--danger')
    expect(badge(el).classList).not.toContain('status-badge--active')
  })

  it('con la fatturazione spenta rimanda al consulente, senza parlare di acquisto', () => {
    const el = pagina('2026-01-15T22:59:59.999Z', true)
    expect(avviso(el)).toContain('Contatta il tuo consulente')
    expect(avviso(el)).not.toContain('Scegli un piano')
  })

  it('prova in corso: nessun avviso, badge verde', () => {
    const el = pagina('2099-01-15T22:59:59.999Z', false)
    expect(avviso(el)).toBeUndefined()
    expect(badge(el).classList).toContain('status-badge--active')
  })
})
