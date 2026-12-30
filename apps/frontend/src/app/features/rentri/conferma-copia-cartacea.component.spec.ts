import { HttpHeaders, HttpResponse } from '@angular/common/http'
import { ComponentFixture, TestBed } from '@angular/core/testing'
import { BrowserAnimationsModule, NoopAnimationsModule } from '@angular/platform-browser/animations'
import { of, throwError } from 'rxjs'
import { ToastService } from '../../core/services/toast.service'
import { RentriCopieCartaceeService } from './rentri-copie-cartacee.service'
import {
  ConfermaCopiaCartaceaComponent,
  CopiaDaRiconoscere,
  RichiestaConferma,
  richiestaConfermaDa,
} from './conferma-copia-cartacea.component'

const err409 = (codice: string, details?: unknown) => ({
  status: 409,
  error: { error: codice, message: 'testo del backend', details },
})

const MOSTRATA = { nonVerificate: ['A'], principale: 'B' }

const COPIA: CopiaDaRiconoscere = {
  identificativo: 'fuori-1',
  dataEmissione: '2026-11-20T00:00:00.000Z',
  caricataIl: '2026-11-21T09:00:00.000Z',
  caricataDa: 'Trasporti SRL',
  unitaLocale: 'OP0001-MI0001',
  produttore: 'Produttore SRL',
  note: null,
}

describe('richiestaConfermaDa', () => {
  it('il possibile doppione chiede la conferma del nuovo invio', () => {
    expect(
      richiestaConfermaDa(err409('COPIA_CARTACEA_POSSIBILE_DOPPIONE', { conferma: MOSTRATA }))
    ).toEqual({
      tipo: 'DOPPIONE',
      messaggio: 'testo del backend',
      risposta: { doppioneConfermato: MOSTRATA },
    })
  })

  it('copia gia registrata: conferma dedicata, diversa da quella del doppione; le risposte si sommano', () => {
    for (const codice of [
      'COPIA_DIFFERITA_COPIA_GIA_REGISTRATA',
      'COPIA_DIFFERITA_DA_CONFERMARE',
    ]) {
      expect(richiestaConfermaDa(err409(codice))).toEqual({
        tipo: 'GIA_REGISTRATA',
        messaggio: 'testo del backend',
        risposta: { ancheSeRegistrata: true },
      })
    }
    expect(
      richiestaConfermaDa(err409('COPIA_CARTACEA_POSSIBILE_DOPPIONE', { conferma: MOSTRATA }), {
        ancheSeRegistrata: true,
        copieEscluse: ['a'],
      })?.risposta
    ).toEqual({ ancheSeRegistrata: true, copieEscluse: ['a'], doppioneConfermato: MOSTRATA })
  })

  it('copia da riconoscere: porta le copie; una nuova domanda azzera la conferma del nuovo invio', () => {
    expect(
      richiestaConfermaDa(err409('COPIA_CARTACEA_DA_VERIFICARE', { copie: [COPIA] }), {
        doppioneConfermato: MOSTRATA,
        copieEscluse: ['a'],
      })
    ).toEqual({
      tipo: 'DA_RICONOSCERE',
      messaggio: 'testo del backend',
      risposta: { copieEscluse: ['a'] },
      copie: [COPIA],
    })
    // Senza l'elenco non c'e' niente da scegliere: resta un errore.
    expect(richiestaConfermaDa(err409('COPIA_CARTACEA_DA_VERIFICARE'))).toBeNull()
  })

  it('gli altri errori non chiedono niente', () => {
    expect(richiestaConfermaDa(err409('COPIA_CARTACEA_ELABORAZIONE_NON_CONCLUSA'))).toBeNull()
    expect(richiestaConfermaDa(new Error('rete'))).toBeNull()
    expect(richiestaConfermaDa(null)).toBeNull()
  })
})

describe('ConfermaCopiaCartaceaComponent', () => {
  let fixture: ComponentFixture<ConfermaCopiaCartaceaComponent>
  let risposte: unknown[]
  let annullate: number
  const service = jasmine.createSpyObj<RentriCopieCartaceeService>('copie', [
    'scaricaDaRiconoscere',
  ])
  const toast = jasmine.createSpyObj<ToastService>('toast', ['error'])

  function mostra(richiesta: RichiestaConferma | null): void {
    TestBed.configureTestingModule({
      imports: [ConfermaCopiaCartaceaComponent, NoopAnimationsModule],
      providers: [
        { provide: RentriCopieCartaceeService, useValue: service },
        { provide: ToastService, useValue: toast },
      ],
    })
    fixture = TestBed.createComponent(ConfermaCopiaCartaceaComponent)
    risposte = []
    annullate = 0
    fixture.componentInstance.risposta.subscribe(r => risposte.push(r))
    fixture.componentInstance.annullata.subscribe(() => annullate++)
    fixture.componentRef.setInput('richiesta', richiesta)
    fixture.detectChanges()
  }
  // Il dialog di PrimeNG puo' stare fuori dal componente: si cerca nel documento.
  const q = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`)
  const premi = (id: string) => {
    const nodo = q(id)
    ;(nodo?.querySelector('button') ?? nodo)?.click()
    fixture.detectChanges()
  }

  afterEach(() => fixture.destroy())

  it('senza richiesta non mostra niente', () => {
    mostra(null)
    expect(q('conferma-copia-messaggio')).toBeNull()
  })

  it('doppione: mostra l avviso del backend; «Carica lo stesso» risponde, «Non caricare» annulla', () => {
    mostra({ tipo: 'DOPPIONE', messaggio: 'due volte', risposta: { doppioneConfermato: MOSTRATA } })
    expect(q('conferma-copia-messaggio')?.textContent).toContain('due volte')
    expect(risposte).toEqual([])
    premi('conferma-copia-annulla')
    expect(annullate).toBe(1)
    expect(risposte).toEqual([])
    premi('conferma-copia-invia')
    expect(risposte).toEqual([{ doppioneConfermato: MOSTRATA }])
  })

  describe('copia da riconoscere', () => {
    const richiesta: RichiestaConferma = {
      tipo: 'DA_RICONOSCERE',
      messaggio: 'è questa?',
      risposta: { copieEscluse: ['a'] },
      copie: [COPIA, { ...COPIA, identificativo: 'fuori-2', caricataDa: null }],
    }

    it('mostra i dati di ogni copia; niente «Carica lo stesso»', () => {
      mostra(richiesta)
      const testo = q('conferma-copia-voce-fuori-1')?.textContent ?? ''
      for (const atteso of ['Trasporti SRL', 'OP0001-MI0001', 'Produttore SRL', '21/11/2026']) {
        expect(testo).toContain(atteso)
      }
      expect(q('conferma-copia-voce-fuori-2')).not.toBeNull()
      expect(q('conferma-copia-invia')).toBeNull()
    })

    it('«È questa» indica la copia', () => {
      mostra(richiesta)
      premi('conferma-copia-riconosci-fuori-2')
      expect(risposte).toEqual([{ copieEscluse: ['a'], copiaRiconosciuta: 'fuori-2' }])
    })

    it('«Nessuna di queste» le esclude tutte, insieme a quelle di prima, senza confermare un nuovo invio', () => {
      mostra(richiesta)
      premi('conferma-copia-nessuna')
      expect(risposte).toEqual([{ copieEscluse: ['a', 'fuori-1', 'fuori-2'] }])
    })

    it('scarica la copia per confrontarla; se non si puo lo dice e la domanda resta', () => {
      mostra(richiesta)
      service.scaricaDaRiconoscere.and.returnValue(
        of(new HttpResponse({ body: new Blob(['x']), headers: new HttpHeaders() }))
      )
      const clic = spyOn(HTMLAnchorElement.prototype, 'click')
      premi('conferma-copia-scarica-fuori-1')
      expect(service.scaricaDaRiconoscere).toHaveBeenCalledWith('fuori-1')
      expect(clic).toHaveBeenCalled()
      service.scaricaDaRiconoscere.and.returnValue(throwError(() => ({ status: 409 })))
      premi('conferma-copia-scarica-fuori-1')
      expect(toast.error).toHaveBeenCalled()
      expect(risposte).toEqual([])
    })
  })
})

describe('ConfermaCopiaCartaceaComponent con le animazioni vere', () => {
  it('la domanda che arriva mentre il dialog di prima si chiude si vede lo stesso', async () => {
    await TestBed.configureTestingModule({
      imports: [ConfermaCopiaCartaceaComponent, BrowserAnimationsModule],
      providers: [
        { provide: RentriCopieCartaceeService, useValue: {} },
        { provide: ToastService, useValue: {} },
      ],
    }).compileComponents()
    const fixture = TestBed.createComponent(ConfermaCopiaCartaceaComponent)
    const attendi = (ms: number) => new Promise(r => setTimeout(r, ms))
    const mostra = async (richiesta: RichiestaConferma | null, ms: number) => {
      fixture.componentRef.setInput('richiesta', richiesta)
      fixture.detectChanges()
      await attendi(ms)
      fixture.detectChanges()
    }
    await mostra(
      { tipo: 'DA_RICONOSCERE', messaggio: 'prima domanda', risposta: {}, copie: [COPIA] },
      400
    )
    await mostra(null, 20) // risposta data: il backend replica subito con un'altra domanda
    await mostra({ tipo: 'DOPPIONE', messaggio: 'seconda domanda', risposta: {} }, 600)
    const messaggi = document.querySelectorAll('[data-testid="conferma-copia-messaggio"]')
    expect(messaggi.length).toBe(1)
    expect(messaggi[0]?.textContent).toContain('seconda domanda')
    await mostra(null, 400)
    expect(document.querySelector('.p-dialog-mask')).toBeNull()
    expect(document.body.classList).not.toContain('p-overflow-hidden')
  })
})
