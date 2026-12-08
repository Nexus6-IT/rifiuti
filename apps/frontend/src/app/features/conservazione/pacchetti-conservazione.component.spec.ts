import {
  ComponentFixture,
  TestBed,
  fakeAsync,
  tick,
  discardPeriodicTasks,
} from '@angular/core/testing'
import { provideNoopAnimations } from '@angular/platform-browser/animations'
import { provideRouter } from '@angular/router'
import { MessageService } from 'primeng/api'
import { of } from 'rxjs'
import { AuthService } from '../../core/services/auth.service'
import { bottone, q, stabilizza } from '../clienti/tabelle/tabelle-test-utils'
import {
  PacchettoRiga,
  RiepilogoConservazione,
  STATI_PACCHETTO,
  StatoPacchetto,
  STATI_PACCHETTO_VOCI,
} from './conservazione.model'
import { PacchettiConservazioneService } from './pacchetti-conservazione.service'
import {
  INTERVALLO_POLLING_PACCHETTI_MS,
  MAX_LETTURE_PACCHETTI,
  PacchettiConservazioneComponent,
} from './pacchetti-conservazione.component'

export const riga = (
  stato: StatoPacchetto,
  n = 1,
  extra: Partial<PacchettoRiga> = {}
): PacchettoRiga => ({
  id: `p${n}`,
  ambiente: 'TEST',
  tipo: 'REGISTRO',
  chiaveNaturale: `reg-2026-${n}`,
  versione: 1,
  sostituisceId: null,
  sostituito: false,
  periodoDa: '2026-01-01',
  periodoA: '2026-12-31',
  scadenzaVersamento: null,
  stato,
  motivoAnnullamento: null,
  numeroDocumenti: 3,
  dimensioneByte: 1024,
  tentativi: 0,
  prossimoTentativoIl: null,
  ultimoErroreCodice: null,
  ultimoErroreMessaggio: null,
  idVersamento: null,
  rapportoPresente: false,
  rapportoCorrisponde: null,
  presoInCaricoIl: null,
  rapportoRicevutoIl: null,
  createdAt: '2026-12-01T10:00:00Z',
  updatedAt: '2026-12-01T10:00:00Z',
  ...extra,
})

const vuoti = Object.fromEntries(STATI_PACCHETTO.map(s => [s, 0])) as Record<StatoPacchetto, number>
const riepilogo: RiepilogoConservazione = {
  ambiente: 'TEST',
  totale: 4,
  perStato: { ...vuoti, DA_VERSARE: 3, CONSERVATO: 1 },
  perTipo: { REGISTRO: vuoti, FIR: vuoti, FATTURA: vuoti },
  prossimaScadenzaRegistro: {
    pacchettoId: 'p1',
    chiaveNaturale: 'reg-2026-1',
    scadenza: '2027-03-31',
  },
}

describe('PacchettiConservazioneComponent', () => {
  let fixture: ComponentFixture<PacchettiConservazioneComponent>
  let servizio: jasmine.SpyObj<PacchettiConservazioneService>

  function prepara(ruolo: string, elementi: PacchettoRiga[]): void {
    servizio = jasmine.createSpyObj('PacchettiConservazioneService', [
      'lista',
      'riepilogo',
      'preparaOra',
    ])
    servizio.lista.and.callFake(() =>
      of({ elementi, totale: elementi.length, pagina: 1, dimensione: 50 })
    )
    servizio.riepilogo.and.callFake(() => of(riepilogo))
    TestBed.configureTestingModule({
      imports: [PacchettiConservazioneComponent],
      providers: [
        provideNoopAnimations(),
        provideRouter([]),
        MessageService,
        { provide: PacchettiConservazioneService, useValue: servizio },
        { provide: AuthService, useValue: { currentUser: () => ({ role: ruolo }) } },
      ],
    })
    fixture = TestBed.createComponent(PacchettiConservazioneComponent)
  }

  afterEach(() => fixture?.destroy())

  it('un badge in italiano per ogni stato', async () => {
    prepara(
      'ADMIN',
      STATI_PACCHETTO.map((s, i) => riga(s, i))
    )
    // Con pacchetti in corso c'e' un timer di polling pendente: whenStable non finirebbe.
    fixture.detectChanges()
    await Promise.resolve()
    fixture.detectChanges()
    const badge = Array.from(document.body.querySelectorAll('[data-testid="pk-stato"]')).map(e =>
      e.textContent?.trim()
    )
    expect(badge).toEqual(STATI_PACCHETTO.map(s => STATI_PACCHETTO_VOCI[s].etichetta))
  })

  it('mostra l ambiente nella lista e nel riepilogo, con la prossima scadenza', async () => {
    prepara('ADMIN', [riga('CONSERVATO', 1, { ambiente: 'PRODUZIONE' })])
    await stabilizza(fixture)
    expect(q('pk-ambiente')?.textContent).toContain('Produzione')
    expect(q('pk-riepilogo-ambiente')?.textContent).toContain('Test')
    expect(q('pk-scadenza')?.textContent).toContain('31/03/2027')
    expect(q('pk-riepilogo')?.textContent).toContain('4')
  })

  it('i filtri vanno nella query della lista', async () => {
    prepara('ADMIN', [riga('CONSERVATO')])
    await stabilizza(fixture)
    const scegli = async (id: string, v: string) => {
      const el = q<HTMLSelectElement | HTMLInputElement>(id)!
      el.value = v
      el.dispatchEvent(
        new Event(el instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true })
      )
      await stabilizza(fixture)
    }
    await scegli('pk-filtro-tipo', 'FIR')
    await scegli('pk-filtro-stato', 'RIFIUTATO')
    await scegli('pk-filtro-da', '2026-01-01')
    bottone('pk-applica')!.click()
    await stabilizza(fixture)
    expect(servizio.lista.calls.mostRecent().args[0]).toEqual(
      jasmine.objectContaining({ tipo: 'FIR', stato: 'RIFIUTATO', da: '2026-01-01', pagina: 1 })
    )
  })

  it('polling: con pacchetti in corso rilegge, con soli stati finali no', fakeAsync(() => {
    prepara('ADMIN', [riga('IN_VERSAMENTO')])
    fixture.detectChanges()
    tick(0)
    const dopoPrima = servizio.lista.calls.count()
    tick(INTERVALLO_POLLING_PACCHETTI_MS)
    expect(servizio.lista.calls.count()).toBeGreaterThan(dopoPrima)
    fixture.destroy()
    const alla = servizio.lista.calls.count()
    tick(INTERVALLO_POLLING_PACCHETTI_MS * 3)
    expect(servizio.lista.calls.count()).toBe(alla)
    discardPeriodicTasks()
  }))

  it('polling: oltre il tetto di letture avvisa e «Aggiorna» riparte da zero', fakeAsync(() => {
    prepara('ADMIN', [riga('IN_VERSAMENTO')])
    fixture.detectChanges()
    tick(INTERVALLO_POLLING_PACCHETTI_MS * (MAX_LETTURE_PACCHETTI + 5))
    fixture.detectChanges()
    expect(servizio.lista.calls.count()).toBe(MAX_LETTURE_PACCHETTI)
    expect(q('pk-polling-sospeso')?.textContent).toContain('Aggiornamento automatico')
    const n = servizio.lista.calls.count()
    tick(INTERVALLO_POLLING_PACCHETTI_MS * 5)
    expect(servizio.lista.calls.count()).toBe(n)

    bottone('pk-polling-riprendi')!.click()
    fixture.detectChanges()
    tick(0)
    fixture.detectChanges()
    expect(servizio.lista.calls.count()).toBeGreaterThan(n)
    expect(q('pk-polling-sospeso')).toBeNull()
    fixture.destroy()
    discardPeriodicTasks()
  }))

  it('polling: con tutti gli stati finali non compare nessun avviso di sospensione', fakeAsync(() => {
    prepara('ADMIN', [riga('CONSERVATO')])
    fixture.detectChanges()
    tick(INTERVALLO_POLLING_PACCHETTI_MS * 3)
    fixture.detectChanges()
    expect(q('pk-polling-sospeso')).toBeNull()
  }))

  it('polling: nessuna rilettura se tutti i pacchetti sono in stato finale', fakeAsync(() => {
    prepara('ADMIN', [riga('CONSERVATO'), riga('RIFIUTATO', 2), riga('ANNULLATO', 3)])
    fixture.detectChanges()
    tick(0)
    const n = servizio.lista.calls.count()
    tick(INTERVALLO_POLLING_PACCHETTI_MS * 3)
    expect(servizio.lista.calls.count()).toBe(n)
  }))

  it('«Prepara ora» solo per ADMIN e ricarica la lista', async () => {
    prepara('ADMIN', [riga('CONSERVATO')])
    servizio.preparaOra.and.returnValue(of({ creati: 2, saltati: {} }))
    await stabilizza(fixture)
    const prima = servizio.lista.calls.count()
    bottone('pk-prepara')!.click()
    await stabilizza(fixture)
    expect(servizio.preparaOra).toHaveBeenCalled()
    expect(servizio.lista.calls.count()).toBeGreaterThan(prima)
  })

  it('un lettore non vede «Prepara ora»', async () => {
    prepara('USER', [riga('CONSERVATO')])
    await stabilizza(fixture)
    expect(q('pk-prepara')).toBeNull()
  })
})
