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
      const message = 'Pagamento non riuscito: la prova continua fino alla scadenza.'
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
