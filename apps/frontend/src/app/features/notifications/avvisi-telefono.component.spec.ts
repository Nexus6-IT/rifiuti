import { HttpClientTestingModule, HttpTestingController } from '@angular/common/http/testing'
import { TestBed } from '@angular/core/testing'
import { signal } from '@angular/core'
import { MessageService } from 'primeng/api'
import { AuthService } from '../../core/services/auth.service'
import { provideNoopAnimations } from '@angular/platform-browser/animations'
import { environment } from '../../../environments/environment'
import {
  CHIAVE_ENDPOINT_UFFICIO,
  PORTA_PUSH_UFFICIO,
} from '../../core/services/push-ufficio.service'
import { portaFinta } from '../../core/services/push-ufficio.testing'
import { AvvisiTelefonoComponent, TESTO_STATO } from './avvisi-telefono.component'

const base = `${environment.apiUrl}/push`
const attendi = () => new Promise(r => setTimeout(r, 0))

describe('AvvisiTelefonoComponent', () => {
  let http: HttpTestingController

  const monta = (porta = portaFinta(), role = 'ADMIN') => {
    TestBed.configureTestingModule({
      imports: [AvvisiTelefonoComponent, HttpClientTestingModule],
      providers: [
        provideNoopAnimations(),
        MessageService,
        { provide: AuthService, useValue: { currentUser: signal({ role }) } },
        { provide: PORTA_PUSH_UFFICIO, useValue: porta },
      ],
    })
    http = TestBed.inject(HttpTestingController)
    const fixture = TestBed.createComponent(AvvisiTelefonoComponent)
    fixture.detectChanges()
    return { fixture, el: fixture.nativeElement as HTMLElement, porta }
  }
  const risolvi = async (fixture: { detectChanges(): void }) => {
    await attendi()
    fixture.detectChanges()
  }

  afterEach(() => {
    http.verify()
    localStorage.removeItem(CHIAVE_ENDPOINT_UFFICIO)
  })

  it('su iPhone nel browser spiega come installare, senza pulsanti', async () => {
    const { fixture, el } = monta(portaFinta({ supportato: false, installare: true }))
    await risolvi(fixture)
    expect(el.querySelector('[data-testid="avvisi-stato"]')?.textContent).toContain(
      TESTO_STATO.installare
    )
    expect(el.querySelector('[data-testid="avvisi-attiva"]')).toBeNull()
  })

  it('spento: mostra «Attiva avvisi»; il tocco attiva e passa allo stato acceso', async () => {
    const { fixture, el } = monta()
    await attendi()
    http.expectOne(`${base}/configurazione`).flush({ disponibile: true, chiavePubblica: 'K' })
    await risolvi(fixture)
    const attiva = el.querySelector<HTMLElement>('[data-testid="avvisi-attiva"] button')
    expect(attiva).not.toBeNull()
    attiva!.click()
    await attendi()
    http.expectOne(`${base}/configurazione`).flush({ disponibile: true, chiavePubblica: 'K' })
    await attendi()
    await attendi()
    http.expectOne(`${base}/sottoscrizione`).flush(null, { status: 204, statusText: 'No Content' })
    await attendi()
    http.expectOne(`${base}/preferenze`).flush({ giroModificato: true, avvisiUfficio: true })
    await risolvi(fixture)
    expect(el.querySelector('[data-testid="avvisi-stato"]')?.textContent).toContain(
      TESTO_STATO.acceso
    )
    expect(el.querySelector('[data-testid="avvisi-disattiva"]')).not.toBeNull()
  })

  it('acceso: l interruttore degli avvisi d ufficio salva solo quel campo', async () => {
    const { fixture, el } = monta(portaFinta({ permesso: 'granted', endpoint: 'https://x.test/e' }))
    await attendi()
    http.expectOne(`${base}/configurazione`).flush({ disponibile: true, chiavePubblica: 'K' })
    await attendi()
    http.expectOne(`${base}/preferenze`).flush({ giroModificato: true, avvisiUfficio: true })
    await risolvi(fixture)
    const casella = el.querySelector<HTMLInputElement>('[data-testid="avvisi-ufficio"]')!
    expect(casella.checked).toBeTrue()
    casella.click()
    const r = http.expectOne(`${base}/preferenze`)
    expect(r.request.body).toEqual({ avvisiUfficio: false })
    r.flush({ giroModificato: true, avvisiUfficio: false })
  })

  it('agli altri ruoli (OPERATOR, VIEWER, SUPER_ADMIN) la scheda non compare e non fa richieste', async () => {
    for (const ruolo of ['OPERATOR', 'VIEWER', 'SUPER_ADMIN']) {
      TestBed.resetTestingModule()
      const { fixture, el } = monta(portaFinta({ permesso: 'granted' }), ruolo)
      await risolvi(fixture)
      expect(el.querySelector('[data-testid="avvisi-telefono"]')).toBeNull()
      http.verify() // nessuna GET /push/configurazione
    }
  })

  it('negato: spiega come riattivare le notifiche', async () => {
    const { fixture, el } = monta(portaFinta({ permesso: 'denied' }))
    await risolvi(fixture)
    expect(el.querySelector('[data-testid="avvisi-stato"]')?.textContent).toContain(
      TESTO_STATO.negato
    )
  })
})
