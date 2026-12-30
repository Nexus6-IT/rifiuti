import { ComponentFixture, TestBed } from '@angular/core/testing'
import { provideNoopAnimations } from '@angular/platform-browser/animations'
import { ActivatedRoute, convertToParamMap, provideRouter } from '@angular/router'
import { Observable, Subject, of, throwError } from 'rxjs'
import { erroreBlob, svuotaPromesse } from '../../fatturazione/documenti/documenti.fixture'
import { FileScaricato } from '../../fatturazione/fatturazione.service'
import { dettaglioRicevuta } from './fatture-ricevute.fixture'
import { FatturaRicevutaDettaglio } from './fatture-ricevute.model'
import {
  FatturaRicevutaDettaglioComponent,
  MSG_ALLEGATO_NON_TROVATO,
  MSG_DETTAGLIO_NON_CARICATO,
  MSG_DOCUMENTO_NON_CARICATO,
  MSG_NON_TROVATA,
  MSG_SCARICO_FALLITO,
} from './fattura-ricevuta-dettaglio.component'
import { FattureRicevuteService } from './fatture-ricevute.service'

const HTML = '<!doctype html><style>p{color:red}</style><p style="margin:0">Riga uno</p>'
const file: FileScaricato = { blob: new Blob(['x']), nomeFile: null, saltati: 0 }

describe('FatturaRicevutaDettaglioComponent', () => {
  let fixture: ComponentFixture<FatturaRicevutaDettaglioComponent>
  let servizio: jasmine.SpyObj<FattureRicevuteService>
  let salvati: string[]

  const q = (id: string): HTMLElement | null =>
    fixture.nativeElement.querySelector(`[data-testid="${id}"]`)
  const premi = (id: string): void => {
    q(id)!.querySelector('button')!.click()
    fixture.detectChanges()
  }

  function crea(
    opzioni: {
      dettaglio?: Observable<FatturaRicevutaDettaglio>
      html?: Observable<string>
    } = {}
  ): void {
    salvati = []
    servizio = jasmine.createSpyObj('FattureRicevuteService', [
      'dettaglio',
      'html',
      'originale',
      'allegato',
    ])
    servizio.dettaglio.and.returnValue(opzioni.dettaglio ?? of(dettaglioRicevuta()))
    servizio.html.and.returnValue(opzioni.html ?? of(HTML))
    servizio.originale.and.returnValue(of(file))
    servizio.allegato.and.returnValue(of(file))
    TestBed.configureTestingModule({
      imports: [FatturaRicevutaDettaglioComponent],
      providers: [
        provideNoopAnimations(),
        provideRouter([]),
        { provide: FattureRicevuteService, useValue: servizio },
        { provide: ActivatedRoute, useValue: { paramMap: of(convertToParamMap({ id: 'f1' })) } },
      ],
    })
    fixture = TestBed.createComponent(FatturaRicevutaDettaglioComponent)
    fixture.componentInstance.salva = (_f, nome) => salvati.push(nome)
    fixture.detectChanges()
  }

  it('iframe con sandbox vuoto e srcdoc uguale al contenuto ricevuto', () => {
    crea()
    const iframe = fixture.nativeElement.querySelector('iframe') as HTMLIFrameElement
    expect(iframe.getAttribute('sandbox')).toBe('')
    expect(iframe.srcdoc).toBe(HTML)
    expect(iframe.getAttribute('src')).toBeNull()
    expect(servizio.html).toHaveBeenCalledOnceWith('f1')
  })

  it('fattura di prova: avviso ben visibile in testata; una vera no', () => {
    crea({ dettaglio: of(dettaglioRicevuta({ prova: true })) })
    expect(q('fr-prova')!.textContent).toContain('Prova')
    TestBed.resetTestingModule()
    crea()
    expect(q('fr-prova')).toBeNull()
  })

  it('badge «firma non verificata» solo se firmato', () => {
    crea({ dettaglio: of(dettaglioRicevuta({ firmato: true })) })
    expect(q('fr-firma')!.textContent).toContain('firma non verificata')
  })

  it('senza firma nessun badge', () => {
    crea()
    expect(q('fr-firma')).toBeNull()
  })

  it('scarica originale: passa da HttpClient, nessun link diretto', () => {
    crea()
    premi('fr-originale')
    expect(servizio.originale).toHaveBeenCalledOnceWith('f1')
    expect(salvati).toEqual(['fattura.xml'])
    expect(fixture.nativeElement.querySelector('a[href*="fatture-ricevute/f1"]')).toBeNull()
  })

  it('un pulsante per allegato', () => {
    const allegato = { formato: null, descrizione: null, dimensione: 10 }
    crea({
      dettaglio: of(
        dettaglioRicevuta({
          allegati: [
            { ...allegato, indice: 0, nome: 'ddt.pdf' },
            { ...allegato, indice: 1, nome: 'foto.jpg' },
          ],
        })
      ),
    })
    premi('fr-allegato-1')
    expect(q('fr-allegato-0')).not.toBeNull()
    expect(servizio.allegato).toHaveBeenCalledOnceWith('f1', 1)
    expect(salvati).toEqual(['foto.jpg'])
  })

  it('scarico fallito: si mostra', async () => {
    crea()
    servizio.originale.and.returnValue(throwError(() => ({ status: 500 })))
    premi('fr-originale')
    await svuotaPromesse()
    fixture.detectChanges()
    expect(q('fr-errore-scarico')!.textContent).toContain(MSG_SCARICO_FALLITO)
    expect(salvati).toEqual([])
  })

  it('allegato non trovato: legge il codice dal Blob', async () => {
    crea({
      dettaglio: of(
        dettaglioRicevuta({
          allegati: [
            { indice: 0, nome: 'ddt.pdf', formato: null, descrizione: null, dimensione: 1 },
          ],
        })
      ),
    })
    servizio.allegato.and.returnValue(
      throwError(() => erroreBlob(404, { error: 'ALLEGATO_NON_TROVATO' }))
    )
    premi('fr-allegato-0')
    await svuotaPromesse()
    fixture.detectChanges()
    expect(q('fr-errore-scarico')!.textContent).toContain(MSG_ALLEGATO_NON_TROVATO)
  })

  it('404: fattura non trovata', () => {
    crea({
      dettaglio: throwError(() => ({ status: 404 })),
      html: throwError(() => ({ status: 404 })),
    })
    expect(q('fr-errore')!.textContent).toContain(MSG_NON_TROVATA)
    expect(fixture.nativeElement.querySelector('iframe')).toBeNull()
  })

  it('errore del dettaglio: si mostra', () => {
    crea({ dettaglio: throwError(() => ({ status: 500 })) })
    expect(q('fr-errore')!.textContent).toContain(MSG_DETTAGLIO_NON_CARICATO)
  })

  it('errore del documento leggibile: si mostra e lo scarico resta', () => {
    crea({ html: throwError(() => ({ status: 500 })) })
    expect(q('fr-errore-html')!.textContent).toContain(MSG_DOCUMENTO_NON_CARICATO)
    expect(fixture.nativeElement.querySelector('iframe')).toBeNull()
    expect(q('fr-originale')).not.toBeNull()
  })

  it('HTML 404 con dettaglio riuscito: si mostra un errore', () => {
    crea({ html: throwError(() => ({ status: 404 })) })
    expect(q('fr-errore-html')!.textContent).toContain(MSG_DOCUMENTO_NON_CARICATO)
  })

  it('mostra il caricamento finché dettaglio e documento non arrivano', () => {
    const dettaglio = new Subject<FatturaRicevutaDettaglio>()
    const html = new Subject<string>()
    crea({ dettaglio, html })
    expect(q('fr-caricamento')).not.toBeNull()
    dettaglio.next(dettaglioRicevuta())
    fixture.detectChanges()
    expect(q('fr-caricamento')).not.toBeNull()
    html.next(HTML)
    fixture.detectChanges()
    expect(q('fr-caricamento')).toBeNull()
  })

  it('durante uno scarico i pulsanti sono disabilitati', () => {
    crea({
      dettaglio: of(
        dettaglioRicevuta({
          allegati: [
            { indice: 0, nome: 'ddt.pdf', formato: null, descrizione: null, dimensione: 1 },
          ],
        })
      ),
    })
    const risposta = new Subject<FileScaricato>()
    servizio.originale.and.returnValue(risposta)
    const pulsante = (id: string) => q(id)!.querySelector('button')!
    premi('fr-originale')
    expect(pulsante('fr-originale').disabled).toBeTrue()
    expect(pulsante('fr-allegato-0').disabled).toBeTrue()
    risposta.next(file)
    risposta.complete()
    fixture.detectChanges()
    expect(pulsante('fr-originale').disabled).toBeFalse()
    expect(pulsante('fr-allegato-0').disabled).toBeFalse()
  })
})
