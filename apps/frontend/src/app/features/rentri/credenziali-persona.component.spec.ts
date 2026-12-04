import { ComponentFixture, TestBed } from '@angular/core/testing'
import { HttpClientTestingModule } from '@angular/common/http/testing'
import { provideNoopAnimations } from '@angular/platform-browser/animations'
import { of, throwError } from 'rxjs'
import { ToastService } from '../../core/services/toast.service'
import { AdminUser, UserAdminService } from '../admin/users/user-admin.service'
import { CredenzialiPersonaComponent } from './credenziali-persona.component'
import {
  CredenzialePersona,
  CredenzialiPersonaService,
  ElencoCredenzialiPersona,
} from './credenziali-persona.service'

const cred = (p: Partial<CredenzialePersona> = {}): CredenzialePersona => ({
  id: 'c1',
  utenteId: 'u1',
  nome: 'Mario Rossi',
  credentialsIdMascherato: '******123',
  stato: 'ATTIVA',
  statoEnte: 'Attivo',
  sitiAbilitati: 2,
  verificataIl: '2026-12-01T08:00:00.000Z',
  creataIl: '2026-12-01T08:00:00.000Z',
  revocataIl: null,
  motivoRevoca: null,
  sostituisceId: null,
  avvisi: [],
  ...p,
})
const utente = (id: string, nome: string): AdminUser =>
  ({ id, firstName: nome, lastName: 'Prova', email: `${id}@x.it`, role: 'OPERATOR' }) as AdminUser

const q = <T extends HTMLElement = HTMLElement>(id: string): T | null =>
  document.body.querySelector<T>(`[data-testid="${id}"]`)
const bottone = (id: string): HTMLButtonElement | null => {
  const e = q(id)
  return e instanceof HTMLButtonElement ? e : (e?.querySelector('button') ?? null)
}
function scrivi(id: string, valore: string): void {
  const el = document.getElementById(id) as HTMLInputElement
  el.value = valore
  el.dispatchEvent(new Event('input', { bubbles: true }))
  el.dispatchEvent(new Event('change', { bubbles: true }))
}

describe('CredenzialiPersonaComponent (DOM)', () => {
  let servizio: jasmine.SpyObj<CredenzialiPersonaService>
  let toast: jasmine.SpyObj<ToastService>
  let utenti: jasmine.SpyObj<UserAdminService>
  let fixture: ComponentFixture<CredenzialiPersonaComponent>

  async function apri(elenco: ElencoCredenzialiPersona | 'errore'): Promise<void> {
    servizio.elenca.and.returnValue(
      elenco === 'errore' ? throwError(() => ({ status: 500, error: {} })) : of(elenco)
    )
    fixture = TestBed.createComponent(CredenzialiPersonaComponent)
    fixture.detectChanges()
    await fixture.whenStable()
    fixture.detectChanges()
  }

  beforeEach(async () => {
    servizio = jasmine.createSpyObj<CredenzialiPersonaService>('CredenzialiPersonaService', [
      'elenca',
      'collega',
      'sostituisci',
      'revoca',
      'verifica',
      'mia',
    ])
    toast = jasmine.createSpyObj<ToastService>('ToastService', ['success', 'error', 'warn'])
    utenti = jasmine.createSpyObj<UserAdminService>('UserAdminService', ['list'])
    utenti.list.and.returnValue(of([utente('u1', 'Mario'), utente('u2', 'Luisa')]))
    await TestBed.configureTestingModule({
      imports: [CredenzialiPersonaComponent, HttpClientTestingModule],
      providers: [
        provideNoopAnimations(),
        { provide: CredenzialiPersonaService, useValue: servizio },
        { provide: UserAdminService, useValue: utenti },
        { provide: ToastService, useValue: toast },
      ],
    }).compileComponents()
  })

  afterEach(() => document.body.querySelectorAll('.p-dialog-mask').forEach(e => e.remove()))

  it('elenca le credenziali con il codice mascherato, mai completo', async () => {
    await apri({ righe: [cred()], puoOperare: true })
    const riga = q('cp-riga-c1')!
    expect(riga.textContent).toContain('Mario Rossi')
    expect(riga.textContent).toContain('******123')
    expect(q('cp-stato-c1')!.textContent).toContain('Attiva')
  })

  it('mostra lo storico: una revocata col motivo e senza azioni', async () => {
    await apri({
      righe: [cred({ id: 'c0', stato: 'REVOCATA', motivoRevoca: 'sostituita' }), cred()],
      puoOperare: true,
    })
    expect(q('cp-stato-c0')!.textContent).toContain('Revocata')
    expect(q('cp-stato-c0')!.textContent).toContain('sostituita')
    expect(q('cp-revoca-c0')).toBeNull()
    expect(q('cp-revoca-c1')).not.toBeNull()
  })

  it('senza permesso di scrittura niente azioni', async () => {
    await apri({ righe: [cred()], puoOperare: false })
    expect(q('cp-collega')).toBeNull()
    expect(q('cp-revoca-c1')).toBeNull()
    expect(q('cp-sostituisci-c1')).toBeNull()
  })

  it('segnala l\'avviso non bloccante dell\'ente (nessuna unita locale)', async () => {
    await apri({
      righe: [cred({ avvisi: ['Nessuna unità locale risulta abilitata per questa credenziale.'] })],
      puoOperare: true,
    })
    expect(q('cp-riga-c1')!.textContent).toContain('Nessuna unità locale')
  })

  it('lista vuota e errore di lettura', async () => {
    await apri({ righe: [], puoOperare: true })
    expect(q('cp-vuota')).not.toBeNull()
    await apri('errore')
    expect(q('cp-errore-elenco')!.textContent).toContain('Impossibile leggere le credenziali.')
  })

  it('collega: codice di 9 caratteri obbligatorio, poi POST con persona e codice e ricarica', async () => {
    await apri({ righe: [], puoOperare: true })
    servizio.collega.and.returnValue(of(cred()))
    bottone('cp-collega')!.click()
    fixture.detectChanges()

    ;(document.getElementById('cp-utente') as HTMLSelectElement).value = 'u2'
    ;(document.getElementById('cp-utente') as HTMLSelectElement).dispatchEvent(new Event('change'))
    scrivi('cp-codice', 'CORTO')
    bottone('cp-conferma')!.click()
    fixture.detectChanges()
    expect(servizio.collega).not.toHaveBeenCalled()
    expect(q('cp-errore')!.textContent).toContain('9 caratteri')

    scrivi('cp-codice', 'ABCDEFGHI')
    bottone('cp-conferma')!.click()
    fixture.detectChanges()
    expect(servizio.collega).toHaveBeenCalledWith('u2', 'ABCDEFGHI')
    expect(toast.success).toHaveBeenCalledWith('Credenziale collegata.')
    expect(servizio.elenca).toHaveBeenCalledTimes(2)
  })

  it('non c\'e nessun campo PIN nel dialog', async () => {
    await apri({ righe: [], puoOperare: true })
    bottone('cp-collega')!.click()
    fixture.detectChanges()
    const testo = document.body.textContent ?? ''
    expect(document.body.querySelector('input[type="password"]')).toBeNull()
    expect(document.getElementById('cp-pin')).toBeNull()
    expect(testo).toContain('Il codice si legge sull\'app RENTRI FIR Digitale')
  })

  it('la persona che ha gia una credenziale attiva non e fra quelle collegabili', async () => {
    await apri({ righe: [cred({ utenteId: 'u1' })], puoOperare: true })
    bottone('cp-collega')!.click()
    fixture.detectChanges()
    const opzioni = Array.from(document.querySelectorAll('#cp-utente option')).map(o => o.textContent)
    expect(opzioni.join(' ')).toContain('Luisa')
    expect(opzioni.join(' ')).not.toContain('Mario')
  })

  it('un errore dell\'ente (422) si mostra testuale e il dialog resta aperto', async () => {
    await apri({ righe: [], puoOperare: true })
    servizio.collega.and.returnValue(
      throwError(() => ({
        status: 422,
        error: { message: 'La credenziale non risulta intestata a questa persona.' },
      }))
    )
    bottone('cp-collega')!.click()
    fixture.detectChanges()
    ;(document.getElementById('cp-utente') as HTMLSelectElement).value = 'u2'
    ;(document.getElementById('cp-utente') as HTMLSelectElement).dispatchEvent(new Event('change'))
    scrivi('cp-codice', 'ABCDEFGHI')
    bottone('cp-conferma')!.click()
    fixture.detectChanges()
    expect(q('cp-errore')!.textContent).toContain('non risulta intestata')
    expect(q('cp-form')).not.toBeNull()
  })

  it('sostituisci invia il nuovo codice; revoca invia il motivo', async () => {
    await apri({ righe: [cred()], puoOperare: true })
    servizio.sostituisci.and.returnValue(of(cred()))
    servizio.revoca.and.returnValue(of(cred({ stato: 'REVOCATA' })))

    bottone('cp-sostituisci-c1')!.click()
    fixture.detectChanges()
    scrivi('cp-codice', 'ZYXWVUTSR')
    bottone('cp-conferma')!.click()
    fixture.detectChanges()
    expect(servizio.sostituisci).toHaveBeenCalledWith('c1', 'ZYXWVUTSR')

    bottone('cp-revoca-c1')!.click()
    fixture.detectChanges()
    scrivi('cp-motivo', 'telefono perso')
    bottone('cp-conferma')!.click()
    fixture.detectChanges()
    expect(servizio.revoca).toHaveBeenCalledWith('c1', 'telefono perso')
  })

  it('verifica ora: avvisa se l\'ente l\'ha revocata', async () => {
    await apri({ righe: [cred()], puoOperare: true })
    servizio.verifica.and.returnValue(of(cred({ stato: 'REVOCATA' })))
    bottone('cp-verifica-c1')!.click()
    fixture.detectChanges()
    expect(servizio.verifica).toHaveBeenCalledWith('c1')
    expect(toast.success).toHaveBeenCalledWith(
      jasmine.stringContaining('è stata revocata')
    )
  })
})
