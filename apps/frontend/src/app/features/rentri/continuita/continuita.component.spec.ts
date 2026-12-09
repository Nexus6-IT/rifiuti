import { ComponentFixture, TestBed } from '@angular/core/testing'
import { signal } from '@angular/core'
import { ActivatedRoute, convertToParamMap, provideRouter } from '@angular/router'
import { BehaviorSubject, of } from 'rxjs'
import { AuthService } from '../../../core/services/auth.service'
import { ToastService } from '../../../core/services/toast.service'
import { ContinuitaComponent, messaggioServizio } from './continuita.component'
import {
  ContinuitaService,
  ElencoRiallineamento,
  StatoContinuita,
  StatoEnteVista,
  StatoServizio,
} from './continuita.service'

const servizio = (extra: Partial<StatoServizio> = {}): StatoServizio => ({
  servizio: 'FORMULARI',
  stato: 'NON_DISPONIBILE',
  dal: '2026-12-09T09:15:00.000Z',
  ultimoEsitoIl: null,
  messaggioEnte: null,
  manutenzioni: [],
  continuitaConsigliata: true,
  ...extra,
})

describe('messaggioServizio', () => {
  it('una dichiarazione SUPER_ADMIN si etichetta «Dichiarazione dell’amministrazione di WasteFlow»', () => {
    const m = messaggioServizio(
      servizio({
        messaggioEnte:
          'Segnalazione della piattaforma WasteFlow: il servizio non risponde. Motivo: comunicato ufficiale',
      })
    )
    expect(m?.etichetta).toBe("Dichiarazione dell'amministrazione di WasteFlow")
    expect(m?.testo).toContain('comunicato ufficiale')
  })
  it('un testo dell’ente resta tale; nessun messaggio = nulla', () => {
    expect(messaggioServizio(servizio({ messaggioEnte: 'Manutenzione' }))).toEqual({
      etichetta: null,
      testo: 'Manutenzione',
    })
    expect(messaggioServizio(servizio())).toBeNull()
  })
})

describe('ContinuitaComponent', () => {
  let fixture: ComponentFixture<ContinuitaComponent>
  let service: jasmine.SpyObj<ContinuitaService>
  let params: BehaviorSubject<ReturnType<typeof convertToParamMap>>
  let fragment: BehaviorSubject<string | null>

  const stato: StatoEnteVista = {
    aggiornatoIl: '2026-12-09T10:00:00.000Z',
    continuitaConsigliata: true,
    servizi: [
      servizio({
        messaggioEnte:
          'Segnalazione della piattaforma WasteFlow: fermo. Motivo: comunicato ufficiale',
      }),
      servizio({
        servizio: 'ANAGRAFICHE',
        stato: 'OPERATIVO',
        dal: null,
        manutenzioni: ['sabato notte'],
      }),
    ],
  }
  const vuota: StatoContinuita = { periodoAperto: null, ultimiPeriodi: [] }
  const elenco: ElencoRiallineamento = {
    periodo: null,
    terminiIndicativi: true,
    tipiNonGenerati: ['OPERAZIONE_SOSPESA'],
    conteggi: { DA_FARE: 0, IN_CORSO: 0, FATTA: 0, IN_ERRORE: 0, NON_DOVUTA: 0, FATTA_ALTROVE: 0 },
    voci: [],
  }

  function setup(role: string, continuita: StatoContinuita = vuota): void {
    params = new BehaviorSubject(convertToParamMap({}))
    fragment = new BehaviorSubject<string | null>(null)
    service = jasmine.createSpyObj<ContinuitaService>('ContinuitaService', [
      'statoEnte',
      'continuita',
      'attiva',
      'disattiva',
      'elenco',
      'riprova',
      'nonDovuta',
      'dichiara',
    ])
    service.statoEnte.and.returnValue(of(stato))
    service.continuita.and.returnValue(of(continuita))
    service.elenco.and.returnValue(of(elenco))
    TestBed.configureTestingModule({
      imports: [ContinuitaComponent],
      providers: [
        provideRouter([]),
        { provide: ContinuitaService, useValue: service },
        {
          provide: ToastService,
          useValue: jasmine.createSpyObj('ToastService', ['success', 'error']),
        },
        {
          provide: AuthService,
          useValue: { currentUser: signal({ id: 'u', email: 'a@b.it', role }) },
        },
        { provide: ActivatedRoute, useValue: { queryParamMap: params, fragment } },
      ],
    })
    fixture = TestBed.createComponent(ContinuitaComponent)
    fixture.detectChanges()
  }
  const el = (): HTMLElement => fixture.nativeElement as HTMLElement
  const q = (id: string): HTMLElement | null => el().querySelector(`[data-testid="${id}"]`)

  it('mostra lo stato per servizio con la dichiarazione di piattaforma etichettata e la manutenzione', () => {
    setup('VIEWER')
    expect(el().querySelectorAll('[data-testid="cont-servizio"]').length).toBe(2)
    expect(q('cont-dichiarazione')?.textContent).toBe(
      "Dichiarazione dell'amministrazione di WasteFlow"
    )
    expect(el().textContent).toContain('Manutenzione programmata: sabato notte')
    expect(el().textContent).not.toContain("l'ente ha dichiarato")
    expect(q('cont-nessun-periodo')).not.toBeNull()
  })

  it('accetta ?fir= e #riallineamento e li passa all’elenco', () => {
    setup('VIEWER')
    params.next(convertToParamMap({ fir: 'fir-9' }))
    fragment.next('riallineamento')
    fixture.detectChanges()
    const ria = fixture.debugElement.children
      .flatMap(c => c.queryAll(() => true))
      .map(d => d.componentInstance)
      .find(c => c && 'firEvidenziato' in c)
    expect(ria.firEvidenziato).toBe('fir-9')
    expect(ria.portaInVista).toBeTrue()
  })

  it('i pulsanti di attivazione ci sono solo per ADMIN; il modulo di dichiarazione solo per SUPER_ADMIN', () => {
    setup('ADMIN')
    expect(q('cont-attiva-btn')).not.toBeNull()
    expect(q('cont-dichiara-form')).toBeNull()
    TestBed.resetTestingModule()
    setup('OPERATOR')
    expect(q('cont-attiva-btn')).toBeNull()
    TestBed.resetTestingModule()
    setup('SUPER_ADMIN')
    expect(q('cont-attiva-btn')).toBeNull()
    expect(q('cont-dichiara-form')).not.toBeNull()
  })

  it('con la continuità attiva c’è «Chiudi» e il testo «i FIR si emettono su carta»', () => {
    const periodo = {
      id: 'p1',
      apertoIl: '2026-12-09T09:30:00.000Z',
      apertoDa: 'u',
      motivoApertura: 'x',
      statoEnteAllApertura: {},
      chiusoIl: null,
      chiusoDa: null,
      motivoChiusura: null,
      elencoCompletoIl: null,
    }
    setup('ADMIN', { periodoAperto: periodo, ultimiPeriodi: [periodo] })
    expect(q('cont-chiudi-btn')).not.toBeNull()
    expect(q('cont-attiva-btn')).toBeNull()
    expect(q('cont-attiva')?.textContent).toContain('i FIR si emettono su carta')
    expect(el().querySelectorAll('[data-testid="cont-periodo"]').length).toBe(1)
  })

  it('la dichiarazione SUPER_ADMIN richiede almeno 10 caratteri di motivo', async () => {
    setup('SUPER_ADMIN')
    await new Promise(r => setTimeout(r))
    const invia = q('cont-dich-invia') as HTMLButtonElement
    expect(invia.disabled).toBeTrue()
    service.dichiara.and.returnValue(of({ servizi: [] }))
    const area = q('cont-dich-motivo') as HTMLTextAreaElement
    area.value = 'Comunicato ufficiale del 9/12'
    area.dispatchEvent(new Event('input'))
    fixture.detectChanges()
    expect(invia.disabled).toBeFalse()
    invia.click()
    expect(service.dichiara).toHaveBeenCalledWith({
      stato: 'NON_DISPONIBILE',
      motivo: 'Comunicato ufficiale del 9/12',
    })
  })
})
