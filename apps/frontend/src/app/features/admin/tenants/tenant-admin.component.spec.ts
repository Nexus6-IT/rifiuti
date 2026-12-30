import { ComponentFixture, TestBed } from '@angular/core/testing'
import { signal } from '@angular/core'
import { provideNoopAnimations } from '@angular/platform-browser/animations'
import { Confirmation, ConfirmationService } from 'primeng/api'
import { of, throwError } from 'rxjs'

import { TenantAdminComponent } from './tenant-admin.component'
import { Tenant, TenantAdminService } from './tenant-admin.service'
import { AuthService } from '../../../core/services/auth.service'
import { ToastService } from '../../../core/services/toast.service'
import { UserAdminService } from '../users/user-admin.service'

function tenant(overrides: Partial<Tenant> = {}): Tenant {
  return {
    id: 't1',
    partitaIva: '12345678901',
    ragioneSociale: 'Ecologia Srl',
    address: 'Via Roma',
    city: 'Roma',
    province: 'RM',
    postalCode: '00100',
    subscriptionTier: 'TRIAL',
    subscriptionStatus: 'TRIAL',
    firLimitPerMonth: 100,
    userLimitTotal: 5,
    createdAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  }
}

describe('TenantAdminComponent - Numero REA', () => {
  let fixture: ComponentFixture<TenantAdminComponent>
  let component: TenantAdminComponent
  let service: jasmine.SpyObj<TenantAdminService>

  beforeEach(async () => {
    service = jasmine.createSpyObj<TenantAdminService>('TenantAdminService', [
      'list',
      'create',
      'update',
      'setStatus',
    ])
    service.list.and.returnValue(of([]))
    service.create.and.returnValue(of(tenant()))
    service.update.and.returnValue(of(tenant()))
    const userService = jasmine.createSpyObj<UserAdminService>('UserAdminService', ['list'])
    userService.list.and.returnValue(of([]))

    await TestBed.configureTestingModule({
      imports: [TenantAdminComponent],
      providers: [
        provideNoopAnimations(),
        ConfirmationService,
        { provide: TenantAdminService, useValue: service },
        { provide: UserAdminService, useValue: userService },
        {
          provide: AuthService,
          useValue: { currentUser: signal({ id: 'u1', email: 'u@test.com', role: 'SUPER_ADMIN' }) },
        },
        {
          provide: ToastService,
          useValue: jasmine.createSpyObj<ToastService>('ToastService', [
            'success',
            'error',
            'info',
            'warn',
          ]),
        },
      ],
    }).compileComponents()

    fixture = TestBed.createComponent(TenantAdminComponent)
    component = fixture.componentInstance
    fixture.detectChanges()
  })

  async function apriDialog(t?: Tenant): Promise<HTMLInputElement> {
    if (t) {
      component.openEditDialog(t)
    } else {
      component.openCreateDialog()
    }
    fixture.detectChanges()
    await fixture.whenStable()
    fixture.detectChanges()
    const input = document.body.querySelector<HTMLInputElement>('[data-testid="tenant-rea-number"]')
    expect(input).not.toBeNull()
    return input as HTMLInputElement
  }

  async function scrivi(input: HTMLInputElement, valore: string): Promise<void> {
    input.value = valore
    input.dispatchEvent(new Event('input'))
    fixture.detectChanges()
    await fixture.whenStable()
  }

  function compilaObbligatori(): void {
    Object.assign(component.form, {
      ragioneSociale: 'Ecologia Srl',
      partitaIva: '12345678901',
      address: 'Via Roma',
      city: 'Roma',
      province: 'RM',
      postalCode: '00100',
    })
  }

  describe('«Riattiva»', () => {
    function riattiva(dati: Partial<Tenant>): { domanda: string; toast: string } {
      const conferme = fixture.debugElement.injector.get(ConfirmationService)
      let domanda = ''
      spyOn(conferme, 'confirm').and.callFake((c: Confirmation) => {
        domanda = c.message!
        c.accept!()
        return conferme
      })
      service.setStatus.and.returnValue(of(tenant()))
      component.confirmSetStatus(tenant({ subscriptionStatus: 'SUSPENDED', ...dati }), 'ACTIVE')
      const toast = TestBed.inject(ToastService) as jasmine.SpyObj<ToastService>
      return { domanda, toast: toast.success.calls.mostRecent().args[0] }
    }

    it('prova ancora valida: dice che torna in prova e fino a quando', () => {
      const { domanda, toast } = riattiva({ subscriptionEnd: '2099-01-15T22:59:59.999Z' })
      expect(domanda).toContain('torna in prova, fino al 15/01/2099')
      expect(toast).toBe('Tenant tornato in prova')
    })

    it('prova passata: dice che resta limitata', () => {
      const { domanda, toast } = riattiva({ subscriptionEnd: '2026-01-15T22:59:59.999Z' })
      expect(domanda).toContain('la prova è terminata il 15/01/2026')
      expect(domanda).toContain('resterà limitata')
      expect(toast).toBe('Tenant tornato in prova: la prova è terminata, resta limitato')
    })

    it('senza data, o con abbonamento Stripe: riattivazione di sempre', () => {
      expect(riattiva({}).toast).toBe('Tenant riattivato')
    })

    it('con abbonamento Stripe la data non fa tornare in prova', () => {
      const { domanda, toast } = riattiva({
        stripeSubscriptionId: 'sub_1',
        subscriptionEnd: '2099-01-15T22:59:59.999Z',
      })
      expect(domanda).not.toContain('prova')
      expect(toast).toBe('Tenant riattivato')
    })
  })

  describe('fine della prova', () => {
    const campo = () => document.body.querySelector<HTMLInputElement>('#t-fine-prova')

    async function apri(t?: Tenant): Promise<void> {
      await apriDialog(t)
      await fixture.whenStable()
      fixture.detectChanges()
    }

    it('in prova: campo con etichetta, precaricato col giorno di Roma', async () => {
      await apri(tenant({ subscriptionEnd: '2027-01-15T23:30:00.000Z' }))

      expect(campo()!.value).toBe('2027-01-16')
      expect(document.body.querySelector('label[for="t-fine-prova"]')!.textContent!.trim()).toBe(
        'Fine della prova (facoltativa)'
      )
    })

    it('con un altro stato il campo non c’e’', async () => {
      await apri(tenant({ subscriptionStatus: 'ACTIVE' }))
      expect(campo()).toBeNull()
    })

    it('per un’azienda figlia il campo non c’e’', async () => {
      await apri(tenant({ parentTenantId: 'madre' }))
      expect(campo()).toBeNull()
    })

    it('con un abbonamento Stripe il campo non c’e’', async () => {
      await apri(tenant({ stripeSubscriptionId: 'sub_1' }))
      expect(campo()).toBeNull()
    })

    it('invia il giorno cambiato', async () => {
      await apri(tenant())
      await scrivi(campo()!, '2027-03-31')

      component.save()

      expect(service.update.calls.mostRecent().args[1].fineProva).toBe('2027-03-31')
    })

    it('svuotata, invia null', async () => {
      await apri(tenant({ subscriptionEnd: '2027-01-15T22:59:59.999Z' }))
      await scrivi(campo()!, '')

      component.save()

      expect(service.update.calls.mostRecent().args[1].fineProva).toBeNull()
    })

    it('non toccata, non la riscrive', async () => {
      await apri(tenant({ subscriptionEnd: '2027-01-15T10:00:00.000Z' }))

      component.save()

      expect(service.update.calls.mostRecent().args[1].fineProva).toBeUndefined()
    })

    it('in creazione la invia solo se scritta', async () => {
      await apri()
      compilaObbligatori()
      component.save()
      expect(service.create.calls.mostRecent().args[0].fineProva).toBeUndefined()

      await apri()
      compilaObbligatori()
      await scrivi(campo()!, '2027-03-31')
      component.save()
      expect(service.create.calls.mostRecent().args[0].fineProva).toBe('2027-03-31')
    })
  })

  it('mostra il campo con label, id e maxlength 9', async () => {
    const input = await apriDialog()

    expect(input.id).toBe('t-rea')
    expect(input.getAttribute('maxlength')).toBe('9')
    const label = document.body.querySelector<HTMLLabelElement>('label[for="t-rea"]')
    expect(label?.textContent).toContain('Numero REA')
  })

  it('invia il numero REA in creazione', async () => {
    const input = await apriDialog()
    compilaObbligatori()
    await scrivi(input, ' RM-123456 ')

    component.save()

    expect(service.create).toHaveBeenCalledTimes(1)
    expect(service.create.calls.mostRecent().args[0].reaNumber).toBe('RM-123456')
  })

  it('non invia il campo in creazione se vuoto', async () => {
    await apriDialog()
    compilaObbligatori()

    component.save()

    expect(service.create.calls.mostRecent().args[0].reaNumber).toBeUndefined()
  })

  it('precarica il numero REA in modifica', async () => {
    const input = await apriDialog(tenant({ reaNumber: '654321' }))

    expect(component.form.reaNumber).toBe('654321')
    expect(input.value).toBe('654321')
  })

  it('invia il numero REA modificato in modifica', async () => {
    const input = await apriDialog(tenant({ reaNumber: '654321' }))
    await scrivi(input, '777888')

    component.save()

    expect(service.update).toHaveBeenCalledTimes(1)
    expect(service.update.calls.mostRecent().args[1].reaNumber).toBe('777888')
  })

  it('svuotando REA e ATECO in modifica invia null (azzera il valore)', async () => {
    const input = await apriDialog(tenant({ reaNumber: '654321', atecoCode: '381100' }))
    await scrivi(input, '')
    component.form.atecoCode = '  '

    component.save()

    const dto = service.update.calls.mostRecent().args[1]
    expect(dto.reaNumber).toBeNull()
    expect(dto.atecoCode).toBeNull()
  })

  it('svuotando codice fiscale, PEC, telefono e civico in modifica invia null; i campi obbligatori restano stringhe', async () => {
    await apriDialog(
      tenant({ codiceFiscale: '12345678901', pec: 'a@pec.it', telefono: '06123', civico: '5' })
    )
    component.form.codiceFiscale = ''
    component.form.pec = '  '
    component.form.telefono = ''
    component.form.civico = ''

    component.save()

    const dto = service.update.calls.mostRecent().args[1]
    expect(dto.codiceFiscale).toBeNull()
    expect(dto.pec).toBeNull()
    expect(dto.telefono).toBeNull()
    expect(dto.civico).toBeNull()
    expect(typeof dto.ragioneSociale).toBe('string')
    expect(typeof dto.address).toBe('string')
    expect(typeof dto.city).toBe('string')
    expect(typeof dto.province).toBe('string')
    expect(typeof dto.postalCode).toBe('string')
  })

  it('in modifica un campo facoltativo non toccato resta invariato e country svuotato non va mai a null', async () => {
    await apriDialog(tenant({ telefono: '06123' }))
    component.form.country = ''

    component.save()

    const dto = service.update.calls.mostRecent().args[1]
    expect(dto.telefono).toBe('06123')
    expect(dto.country).toBeUndefined()
  })

  it('in creazione i campi facoltativi vuoti sono omessi, non null', async () => {
    await apriDialog()
    compilaObbligatori()

    component.save()

    const dto = service.create.calls.mostRecent().args[0]
    expect(dto.codiceFiscale).toBeUndefined()
    expect(dto.pec).toBeUndefined()
    expect(dto.telefono).toBeUndefined()
    expect(dto.civico).toBeUndefined()
  })

  it('il suggerimento del REA dice solo cifre, senza sigla', async () => {
    const input = await apriDialog()

    expect(input.placeholder).toContain('solo cifre')
  })
})

describe('TenantAdminComponent - moduli (feature flags) azienda', () => {
  let fixture: ComponentFixture<TenantAdminComponent>
  let component: TenantAdminComponent
  let service: jasmine.SpyObj<TenantAdminService>

  beforeEach(async () => {
    service = jasmine.createSpyObj<TenantAdminService>('TenantAdminService', [
      'list',
      'create',
      'update',
      'setStatus',
    ])
    service.list.and.returnValue(of([]))
    service.update.and.returnValue(of(tenant()))
    const userService = jasmine.createSpyObj<UserAdminService>('UserAdminService', ['list'])
    userService.list.and.returnValue(of([]))

    await TestBed.configureTestingModule({
      imports: [TenantAdminComponent],
      providers: [
        provideNoopAnimations(),
        ConfirmationService,
        { provide: TenantAdminService, useValue: service },
        { provide: UserAdminService, useValue: userService },
        {
          provide: AuthService,
          useValue: { currentUser: signal({ id: 'u1', email: 'u@test.com', role: 'SUPER_ADMIN' }) },
        },
        {
          provide: ToastService,
          useValue: jasmine.createSpyObj<ToastService>('ToastService', [
            'success',
            'error',
            'info',
            'warn',
          ]),
        },
      ],
    }).compileComponents()

    fixture = TestBed.createComponent(TenantAdminComponent)
    component = fixture.componentInstance
    fixture.detectChanges()
  })

  async function apriModifica(t: Tenant): Promise<void> {
    component.openEditDialog(t)
    fixture.detectChanges()
    await fixture.whenStable()
    fixture.detectChanges()
  }

  function casella(key: string): HTMLElement {
    const el = document.body.querySelector<HTMLElement>(
      `p-checkbox[ng-reflect-input-id="feat-${key}"] .p-checkbox-box`
    )
    expect(el).withContext(`casella ${key}`).not.toBeNull()
    return el as HTMLElement
  }

  async function clicca(key: string): Promise<void> {
    casella(key).click()
    fixture.detectChanges()
    await fixture.whenStable()
    fixture.detectChanges()
  }

  it('il click sul DOM aggiunge e toglie il modulo, e update lo invia', async () => {
    await apriModifica(tenant({ moduliEffettivi: ['fir'] }))
    const catalogo = component.featureCatalog.map(f => f.key)
    const daAggiungere = catalogo.find(k => !component.form.featureFlags.includes(k))!
    const daTogliere = component.form.featureFlags[0]

    await clicca(daAggiungere)
    expect(component.form.featureFlags).toContain(daAggiungere)

    await clicca(daTogliere)
    expect(component.form.featureFlags).not.toContain(daTogliere)

    component.save()
    const dto = service.update.calls.mostRecent().args[1]
    expect(dto.featureFlags).toContain(daAggiungere)
    expect(dto.featureFlags).not.toContain(daTogliere)
  })

  function casellaChecked(key: string): boolean {
    return casella(key).classList.contains('p-highlight')
  }

  it('deseleziona un modulo del piano: il payload non lo contiene', async () => {
    await apriModifica(tenant({ moduliEffettivi: ['fir', 'cer', 'anagrafiche', 'registro'] }))
    expect(casellaChecked('cer')).toBeTrue()

    await clicca('cer')
    component.save()

    const dto = service.update.calls.mostRecent().args[1]
    expect(dto.featureFlags).not.toContain('cer')
    expect(dto.featureFlags).toContain('fir')
  })

  it('riapre con moduliEffettivi senza quel modulo: casella vuota', async () => {
    await apriModifica(tenant({ moduliEffettivi: ['fir', 'anagrafiche', 'registro'] }))
    expect(casellaChecked('cer')).toBeFalse()
    expect(casellaChecked('fir')).toBeTrue()
  })

  it('nessun modulo resta nessun modulo alla riapertura', async () => {
    await apriModifica(tenant({ moduliEffettivi: [] }))
    expect(component.form.featureFlags).toEqual([])
    for (const f of component.featureCatalog) {
      expect(casellaChecked(f.key)).withContext(f.key).toBeFalse()
    }
  })

  it('cambio piano: caselle = moduli del piano + aggiunti - tolti', async () => {
    await apriModifica(
      tenant({
        subscriptionTier: 'TRIAL',
        moduliEffettivi: ['fir', 'cer', 'anagrafiche', 'esg'],
        featureFlags: ['esg'],
        featureTolte: ['registro'],
      })
    )
    component.onTierChange('PROFESSIONAL')
    fixture.detectChanges()
    await fixture.whenStable()
    fixture.detectChanges()

    expect(component.form.featureFlags).toContain('mud')
    expect(component.form.featureFlags).toContain('esg')
    expect(component.form.featureFlags).not.toContain('registro')
  })

  it('passare a ENTERPRISE non accende la conservazione (modulo a pagamento aggiuntivo); se gia aggiunta, resta', async () => {
    await apriModifica(
      tenant({
        subscriptionTier: 'TRIAL',
        moduliEffettivi: ['fir', 'cer', 'anagrafiche', 'registro'],
      })
    )
    component.onTierChange('ENTERPRISE')
    fixture.detectChanges()
    await fixture.whenStable()
    expect(component.form.featureFlags).toContain('comunicazioni')
    expect(component.form.featureFlags).not.toContain('conservazione')

    await apriModifica(
      tenant({
        subscriptionTier: 'TRIAL',
        moduliEffettivi: ['fir', 'cer', 'anagrafiche', 'registro', 'conservazione'],
        featureFlags: ['conservazione'],
      })
    )
    component.onTierChange('ENTERPRISE')
    fixture.detectChanges()
    await fixture.whenStable()
    expect(component.form.featureFlags).toContain('conservazione')
  })

  it('azienda figlia: caselle disabilitate, nota visibile, save senza featureFlags', async () => {
    await apriModifica(tenant({ parentTenantId: 'madre-1', moduliEffettivi: ['fir'] }))

    const input = document.body.querySelector<HTMLInputElement>(
      'p-checkbox[ng-reflect-input-id="feat-fir"] input'
    )
    expect(input?.disabled).toBeTrue()
    expect(document.body.textContent).toContain(
      "I moduli arrivano dal contratto del gruppo: si cambiano sull'azienda madre"
    )

    component.save()
    const dto = service.update.calls.mostRecent().args[1]
    expect(dto.featureFlags).toBeUndefined()
  })

  it('il catalogo contiene registro', () => {
    expect(component.featureCatalog.map(f => f.key)).toContain('registro')
  })

  it('cambio piano dopo i clic: conserva le scelte fatte (nuovo piano + aggiunti - tolti)', async () => {
    await apriModifica(
      tenant({
        subscriptionTier: 'TRIAL',
        moduliEffettivi: ['fir', 'cer', 'anagrafiche', 'registro'],
      })
    )
    await clicca('cer') // tolto dal piano TRIAL
    await clicca('esg') // aggiunto oltre il piano TRIAL

    component.form.subscriptionTier = 'PROFESSIONAL'
    component.onTierChange('PROFESSIONAL')
    fixture.detectChanges()
    await fixture.whenStable()
    fixture.detectChanges()

    expect(component.form.featureFlags).toContain('mud') // nuovo del piano
    expect(component.form.featureFlags).toContain('esg') // aggiunto, resta
    expect(component.form.featureFlags).not.toContain('cer') // tolto, resta tolto
  })
})

describe('TenantAdminComponent - permesso delle pesate simulate', () => {
  let fixture: ComponentFixture<TenantAdminComponent>
  let component: TenantAdminComponent
  let service: jasmine.SpyObj<TenantAdminService>
  let toast: jasmine.SpyObj<ToastService>

  async function avvia(ruolo: 'SUPER_ADMIN' | 'ADMIN'): Promise<void> {
    service = jasmine.createSpyObj<TenantAdminService>('TenantAdminService', [
      'list',
      'create',
      'update',
      'setStatus',
      'setPeseSimulazione',
    ])
    service.list.and.returnValue(of([]))
    service.setPeseSimulazione.and.returnValue(of(tenant({ peseSimulazioneAmmessa: true })))
    const userService = jasmine.createSpyObj<UserAdminService>('UserAdminService', ['list'])
    userService.list.and.returnValue(of([]))
    toast = jasmine.createSpyObj<ToastService>('ToastService', ['success', 'error', 'info', 'warn'])
    await TestBed.configureTestingModule({
      imports: [TenantAdminComponent],
      providers: [
        provideNoopAnimations(),
        { provide: TenantAdminService, useValue: service },
        { provide: UserAdminService, useValue: userService },
        {
          provide: AuthService,
          useValue: { currentUser: signal({ id: 'u1', email: 'u@test.com', role: ruolo }) },
        },
        { provide: ToastService, useValue: toast },
      ],
    }).compileComponents()
    fixture = TestBed.createComponent(TenantAdminComponent)
    component = fixture.componentInstance
    fixture.detectChanges()
  }

  async function apriModifica(t: Tenant): Promise<void> {
    component.openEditDialog(t)
    fixture.detectChanges()
    await fixture.whenStable()
    fixture.detectChanges()
  }

  const interruttore = () =>
    document.body.querySelector<HTMLInputElement>('[data-testid="pese-simulazione"]')

  /** Le conferme si accettano o si rifiutano via spy: il dialog di PrimeNG non e' il soggetto. */
  function conferma(esito: 'accept' | 'reject'): jasmine.Spy {
    const cs = fixture.debugElement.injector.get(ConfirmationService)
    return spyOn(cs, 'confirm').and.callFake(c => {
      c[esito]?.()
      return cs
    })
  }

  it("l'ADMIN modifica solo le aziende che ha creato: sulle altre niente matita", async () => {
    await avvia('ADMIN')
    component.tenants.set([
      tenant({ id: 'propria', ownerUserId: 'u1' }),
      tenant({ id: 'appartenenza', ownerUserId: null }),
      tenant({ id: 'altrui', ownerUserId: 'u2' }),
    ])
    fixture.detectChanges()
    const matite = fixture.nativeElement.querySelectorAll('[data-testid="azione-principale"]')
    expect(matite.length).toBe(1)
  })

  it('il SUPER_ADMIN le modifica tutte', async () => {
    await avvia('SUPER_ADMIN')
    component.tenants.set([tenant({ id: 'a', ownerUserId: null }), tenant({ id: 'b' })])
    fixture.detectChanges()
    const matite = fixture.nativeElement.querySelectorAll('[data-testid="azione-principale"]')
    expect(matite.length).toBe(2)
  })

  it("l'ADMIN non vede l'interruttore", async () => {
    await avvia('ADMIN')
    await apriModifica(tenant())
    expect(interruttore()).toBeNull()
  })

  it('il SUPER_ADMIN lo vede spento e, con conferma, lo accende', async () => {
    await avvia('SUPER_ADMIN')
    await apriModifica(tenant())
    expect(interruttore()!.checked).toBeFalse()
    const conf = conferma('accept')
    interruttore()!.click()
    fixture.detectChanges()
    expect(conf).toHaveBeenCalledTimes(1)
    expect(conf.calls.mostRecent().args[0].message).toContain('Ecologia Srl')
    expect(service.setPeseSimulazione).toHaveBeenCalledOnceWith('t1', true)
    expect(interruttore()!.checked).toBeTrue()
    expect(toast.success).toHaveBeenCalled()
  })

  it('senza conferma non cambia nulla e la casella resta com era', async () => {
    await avvia('SUPER_ADMIN')
    await apriModifica(tenant())
    conferma('reject')
    interruttore()!.click()
    fixture.detectChanges()
    expect(service.setPeseSimulazione).not.toHaveBeenCalled()
    expect(interruttore()!.checked).toBeFalse()
  })

  it('parte acceso se l azienda ha il permesso e lo toglie con conferma', async () => {
    await avvia('SUPER_ADMIN')
    await apriModifica(tenant({ peseSimulazioneAmmessa: true }))
    expect(interruttore()!.checked).toBeTrue()
    service.setPeseSimulazione.and.returnValue(of(tenant({ peseSimulazioneAmmessa: false })))
    conferma('accept')
    interruttore()!.click()
    fixture.detectChanges()
    expect(service.setPeseSimulazione).toHaveBeenCalledOnceWith('t1', false)
    expect(interruttore()!.checked).toBeFalse()
  })

  it('un errore del backend lascia lo stato com era e lo dice', async () => {
    await avvia('SUPER_ADMIN')
    await apriModifica(tenant())
    service.setPeseSimulazione.and.returnValue(
      throwError(() => ({ error: { message: 'Azienda non trovata' } }))
    )
    conferma('accept')
    interruttore()!.click()
    fixture.detectChanges()
    expect(interruttore()!.checked).toBeFalse()
    expect(toast.error).toHaveBeenCalledWith('Azienda non trovata')
  })

  it("l'etichetta del modulo nel catalogo e Pese", async () => {
    await avvia('SUPER_ADMIN')
    expect(component.featureCatalog.find(f => f.key === 'pese')?.label).toBe('Pese')
  })
})
