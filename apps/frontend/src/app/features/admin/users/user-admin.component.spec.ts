import { ComponentFixture, TestBed } from '@angular/core/testing'
import { signal } from '@angular/core'
import { ConfirmationService } from 'primeng/api'
import { of } from 'rxjs'

import { UserAdminComponent } from './user-admin.component'
import { AdminUser, UserAdminService } from './user-admin.service'
import { AuthService } from '../../../core/services/auth.service'
import { ToastService } from '../../../core/services/toast.service'

function utente(overrides: Partial<AdminUser>): AdminUser {
  return {
    id: 'u-1',
    tenantId: 't-1',
    keycloakId: 'kc-1',
    fiscalCode: 'RSSMRA80A01H501U',
    firstName: 'Mario',
    lastName: 'Rossi',
    email: 'mario.rossi@esempio.it',
    role: 'OPERATOR',
    createdAt: '2026-12-01T10:00:00.000Z',
    ...overrides,
  }
}

describe('UserAdminComponent: stato abilitazione (H5)', () => {
  let fixture: ComponentFixture<UserAdminComponent>

  function monta(utenti: AdminUser[]): HTMLElement {
    const service = jasmine.createSpyObj<UserAdminService>('UserAdminService', [
      'list',
      'listTenants',
      'setStatus',
    ])
    service.list.and.returnValue(of(utenti))
    service.listTenants.and.returnValue(of([]))
    TestBed.configureTestingModule({
      imports: [UserAdminComponent],
      providers: [
        { provide: UserAdminService, useValue: service },
        {
          provide: AuthService,
          useValue: { currentUser: signal({ id: 'a-1', role: 'ADMIN', tenantId: 't-1' }) },
        },
        {
          provide: ToastService,
          useValue: jasmine.createSpyObj<ToastService>('ToastService', ['success', 'error']),
        },
        ConfirmationService,
      ],
    })
    fixture = TestBed.createComponent(UserAdminComponent)
    fixture.detectChanges()
    return fixture.nativeElement as HTMLElement
  }

  it('un utente con enabled=false compare «Disabilitato», uno con enabled=true «Abilitato»', () => {
    const html = monta([
      utente({ id: 'u-1', lastName: 'Attivo', enabled: true }),
      utente({ id: 'u-2', lastName: 'Spento', enabled: false }),
    ])
    const testo = html.textContent ?? ''
    expect(testo).toContain('Disabilitato')
    expect(testo).toContain('Abilitato')
    const righe = Array.from(html.querySelectorAll('tbody tr'))
    const spenta = righe.find(r => r.textContent?.includes('Spento'))
    const attiva = righe.find(r => r.textContent?.includes('Attivo'))
    expect(spenta?.textContent).toContain('Disabilitato')
    expect(attiva?.textContent).not.toContain('Disabilitato')
  })

  it('una risposta senza il campo enabled (backend vecchio) non rompe la lista: abilitato', () => {
    const html = monta([utente({ lastName: 'Senzacampo' })])
    const riga = Array.from(html.querySelectorAll('tbody tr')).find(r =>
      r.textContent?.includes('Senzacampo')
    )
    expect(riga?.textContent).not.toContain('Disabilitato')
  })
})
