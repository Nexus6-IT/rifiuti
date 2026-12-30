import { HttpErrorResponse, HttpHeaders } from '@angular/common/http'
import { ComponentFixture, TestBed, fakeAsync, flush, tick } from '@angular/core/testing'
import { provideNoopAnimations } from '@angular/platform-browser/animations'
import { Observable, Subject, of, throwError } from 'rxjs'
import {
  ATTESA_OCCUPATO_MS,
  ATTESA_PREDEFINITA_MS,
  CaricamentoFattureDialogComponent,
  MAX_NUOVI_TENTATIVI,
  TETTO_OCCUPATO_MS,
} from './caricamento-fatture-dialog.component'
import { AuthService } from '../../../core/services/auth.service'
import { RicaricaVoluta } from '../../../core/services/ricarica-pagina'
import { esitoFile } from './fatture-ricevute.fixture'
import { EsitoArchiviazioneFile } from './fatture-ricevute.model'
import { FattureRicevuteService } from './fatture-ricevute.service'

type Risposta = { esiti: EsitoArchiviazioneFile[]; ignorati: number; nomiIgnorati?: string[] }

const MB = 1024 * 1024
const q = (id: string): HTMLElement | null => document.body.querySelector(`[data-testid="${id}"]`)
const xml = (nome: string, byte = 1): File => new File([new Uint8Array(byte)], nome)

describe('CaricamentoFattureDialogComponent', () => {
  let fixture: ComponentFixture<CaricamentoFattureDialogComponent>
  let comp: CaricamentoFattureDialogComponent
  let servizio: jasmine.SpyObj<FattureRicevuteService>
  let caricate: number
  let eDellaScheda: jasmine.Spy

  beforeEach(() => {
    servizio = jasmine.createSpyObj('FattureRicevuteService', ['carica'])
    eDellaScheda = jasmine.createSpy('eDellaScheda').and.returnValue(true)
    TestBed.configureTestingModule({
      imports: [CaricamentoFattureDialogComponent],
      providers: [
        provideNoopAnimations(),
        { provide: FattureRicevuteService, useValue: servizio },
        { provide: AuthService, useValue: { eDellaScheda, getAccessToken: () => 'token' } },
      ],
    })
    fixture = TestBed.createComponent(CaricamentoFattureDialogComponent)
    comp = fixture.componentInstance
    caricate = 0
    comp.caricate.subscribe(() => caricate++)
    fixture.componentRef.setInput('visible', true)
    fixture.detectChanges()
  })
  // Le animazioni del p-dialog si chiudono prima della distruzione, altrimenti NG0205.
  afterEach(async () => {
    await fixture.whenStable()
    fixture.destroy()
  })

  const scegli = (...file: File[]): void => {
    comp.scegli(file)
    fixture.detectChanges()
  }

  it('il campo accetta più file xml, p7m e zip', () => {
    const input = q('fr-file') as HTMLInputElement
    expect(input.multiple).toBeTrue()
    expect(input.accept).toBe('.xml,.p7m,.zip')
  })

  it('tre file: tre POST in sequenza, il secondo dopo la risposta del primo', () => {
    const risposte = [new Subject<Risposta>(), new Subject<Risposta>(), new Subject<Risposta>()]
    let n = 0
    servizio.carica.and.callFake(() => risposte[n++])
    const file = [xml('a.xml'), xml('b.xml'), xml('c.xml')]
    scegli(...file)
    expect(servizio.carica.calls.count()).toBe(1)
    risposte[0].next({ esiti: [esitoFile()], ignorati: 0 })
    risposte[0].complete()
    expect(servizio.carica.calls.count()).toBe(2)
    expect(caricate).toBe(0)
    risposte[1].next({ esiti: [esitoFile()], ignorati: 0 })
    risposte[1].complete()
    risposte[2].next({ esiti: [esitoFile()], ignorati: 0 })
    risposte[2].complete()
    expect(servizio.carica.calls.allArgs()).toEqual(file.map(f => [f]))
    expect(caricate).toBe(1)
  })

  it('durante l’invio non si può chiudere né scegliere altri file', () => {
    const risposta = new Subject<Risposta>()
    servizio.carica.and.returnValue(risposta)
    let chiusure = 0
    comp.chiuso.subscribe(() => chiusure++)
    scegli(xml('a.xml'))
    comp.chiudi()
    scegli(xml('b.xml'))
    expect(chiusure).toBe(0)
    expect((q('fr-file') as HTMLInputElement).disabled).toBeTrue()
    expect(servizio.carica.calls.count()).toBe(1)
  })

  it('archiviata, già presente e rifiutata con i motivi', () => {
    const esiti = [
      esitoFile(),
      esitoFile({ esito: 'GIA_PRESENTE', fatture: [] }),
      esitoFile({
        esito: 'RIFIUTATO',
        motivo: 'CESSIONARIO_DIVERSO',
        motivi: ['La fattura è intestata a X, non a questa azienda'],
        fatture: [],
      }),
    ]
    let n = 0
    servizio.carica.and.callFake(() => of({ esiti: [esiti[n++]], ignorati: 0 }))
    scegli(xml('a.xml'), xml('b.xml'), xml('c.xml'))
    expect(q('fr-esito-0')!.textContent).toContain('Archiviata (1 nuova)')
    expect(q('fr-esito-1')!.textContent).toContain('Già presente')
    expect(q('fr-esito-2')!.textContent).toContain(
      'Rifiutata: La fattura è intestata a X, non a questa azienda'
    )
  })

  describe('già in archivio come prova', () => {
    const daConfermare = esitoFile({
      nomeFile: 'due.xml',
      esito: 'DA_CONFERMARE',
      fatture: [{ ...esitoFile().fatture[0], esito: 'DI_PROVA' }],
    })
    const premi = (): void => {
      const e = q('fr-conferma-prova-0')!
      ;(e.querySelector('button') ?? e).click()
      fixture.detectChanges()
    }

    it('dice quale fattura e che non è stata caricata; senza conferma non invia altro', () => {
      servizio.carica.and.returnValue(of({ esiti: [daConfermare], ignorati: 0 }))
      scegli(xml('due.xml'))
      const testo = q('fr-esito-0')!.textContent!
      expect(testo).toContain('Non caricata')
      expect(testo).toContain('come prova')
      expect(testo).toContain('12 del 01/12/2026')
      expect(testo).not.toContain('Archiviata')
      expect(servizio.carica).toHaveBeenCalledTimes(1)
    })

    it('confermando rimanda lo stesso file; gli esiti già buoni dello zip restano', () => {
      const uno = esitoFile({ nomeFile: 'uno.xml' })
      servizio.carica.and.returnValues(
        of({ esiti: [uno, daConfermare], ignorati: 0 }),
        of({
          esiti: [{ ...uno, esito: 'GIA_PRESENTE' as const }, esitoFile({ nomeFile: 'due.xml' })],
          ignorati: 0,
        })
      )
      const zip = xml('tutti.zip')
      scegli(zip)
      premi()
      expect(servizio.carica.calls.mostRecent().args).toEqual([zip, true])
      const testo = q('fr-esito-0')!.textContent!
      expect(testo.match(/Archiviata/g)).toHaveSize(2)
      expect(testo).not.toContain('Già presente')
      expect(q('fr-conferma-prova-0')).toBeNull()
      expect(caricate).toBe(2)
    })
  })

  describe('zip con più file: conferma', () => {
    const attesa = (nomeFile: string) =>
      esitoFile({
        nomeFile,
        esito: 'DA_CONFERMARE',
        fatture: [{ ...esitoFile().fatture[0], esito: 'DI_PROVA' }],
      })
    const rifiutata = (nomeFile: string) =>
      esitoFile({
        nomeFile,
        esito: 'RIFIUTATO',
        motivo: null,
        motivi: ['archiviazione non riuscita, riprova'],
        fatture: [],
      })
    const pulsante = (): HTMLButtonElement => {
      const e = q('fr-conferma-prova-0')!
      return (e.querySelector('button') ?? e) as HTMLButtonElement
    }

    it('un file rifiutato al primo invio mostra l’esito nuovo', () => {
      servizio.carica.and.returnValues(
        of({ esiti: [rifiutata('uno.xml'), attesa('due.xml')], ignorati: 0 }),
        of({
          esiti: [esitoFile({ nomeFile: 'uno.xml' }), esitoFile({ nomeFile: 'due.xml' })],
          ignorati: 0,
        })
      )
      scegli(xml('tutti.zip'))
      pulsante().click()
      fixture.detectChanges()
      const testo = q('fr-esito-0')!.textContent!
      expect(testo).not.toContain('Rifiutata')
      expect(testo.match(/Archiviata/g)).toHaveSize(2)
    })

    it('più file in attesa: il pulsante dice quanti e come sceglierne solo alcuni', () => {
      const esiti = [attesa('uno.xml'), attesa('due.xml'), esitoFile({ nomeFile: 'tre.xml' })]
      servizio.carica.and.returnValue(of({ esiti, ignorati: 0 }))
      scegli(xml('tutti.zip'))
      expect(pulsante().textContent!.trim()).toBe('Archivia come vere tutte e 2')
      expect(q('fr-esito-0')!.textContent).toContain('caricale con file separati')
    })

    it('un solo file in attesa: il pulsante resta al singolare', () => {
      servizio.carica.and.returnValue(of({ esiti: [attesa('uno.xml')], ignorati: 0 }))
      scegli(xml('tutti.zip'))
      expect(pulsante().textContent!.trim()).toBe('Archivia come vera')
      expect(q('fr-esito-0')!.textContent).not.toContain('file separati')
    })
  })

  it('zip: un esito per voce, col nome della voce', () => {
    servizio.carica.and.returnValue(
      of({
        esiti: [
          esitoFile({ nomeFile: 'uno.xml' }),
          esitoFile({
            nomeFile: 'due.pdf',
            esito: 'RIFIUTATO',
            motivo: 'FILE_NON_VALIDO',
            motivi: [],
            fatture: [],
          }),
        ],
        ignorati: 0,
      })
    )
    scegli(xml('tutti.zip'))
    const testo = q('fr-esito-0')!.textContent!
    expect(testo).toContain('uno.xml')
    expect(testo).toContain('due.pdf')
    expect(testo).toContain('Rifiutata: file non valido')
  })

  for (const [ignorati, testo] of [
    [1, '1 file ignorato'],
    [3, '3 file ignorati'],
  ] as const) {
    it(`zip con fatture e ${testo}: il conteggio in tono neutro`, () => {
      servizio.carica.and.returnValue(of({ esiti: [esitoFile()], ignorati }))
      scegli(xml('tutti.zip'))
      const riga = q('fr-ignorati-0')!
      expect(riga.textContent!.trim()).toBe(testo)
      expect(riga.classList).not.toContain('field-error')
    })
  }

  it('zip con file ignorati: i nomi, senza i metadati', () => {
    servizio.carica.and.returnValue(
      of({ esiti: [esitoFile()], ignorati: 3, nomiIgnorati: ['uno.pdf', 'due.txt'] })
    )
    scegli(xml('tutti.zip'))
    expect(q('fr-ignorati-0')!.textContent!.trim()).toBe(
      '3 file ignorati: uno.pdf, due.txt e 1 di metadati'
    )
  })

  it('molti file ignorati: i primi 20 nomi, poi quanti altri', () => {
    const nomi = Array.from({ length: 25 }, (_, i) => `f${i}.pdf`)
    servizio.carica.and.returnValue(of({ esiti: [], ignorati: 25, nomiIgnorati: nomi }))
    scegli(xml('tutti.zip'))
    const testo = q('fr-esito-0')!.textContent!
    expect(testo).toContain('solo file ignorati')
    expect(testo).toContain('f19.pdf e altri 5')
    expect(testo).not.toContain('f20.pdf')
  })

  it('zip di soli file ignorati: lo dice', () => {
    servizio.carica.and.returnValue(of({ esiti: [], ignorati: 2 }))
    scegli(xml('tutti.zip'))
    const testo = q('fr-esito-0')!.textContent!
    expect(testo).toContain('Lo zip contiene solo file ignorati (2): nessuna fattura da caricare.')
    expect(testo).not.toContain('Nessuna fattura trovata nel file.')
    expect(q('fr-ignorati-0')).toBeNull()
  })

  it('file di metadati scelto da solo: ignorato, in tono neutro', () => {
    servizio.carica.and.returnValue(of({ esiti: [], ignorati: 1 }))
    scegli(xml('a.xml_metaDato.xml'))
    const riga = q('fr-ignorati-0')!
    expect(riga.textContent!.trim()).toBe('File ignorato: non è una fattura.')
    expect(riga.classList).not.toContain('field-error')
    const testo = q('fr-esito-0')!.textContent!
    expect(testo).not.toContain('Rifiutata')
    expect(testo).not.toContain('zip')
  })

  it('senza file ignorati non compare il conteggio', () => {
    servizio.carica.and.returnValue(of({ esiti: [esitoFile()], ignorati: 0 }))
    scegli(xml('a.xml'))
    expect(q('fr-ignorati-0')).toBeNull()
  })

  it('un xml di 6 MB non parte: «supera 5 MB»', () => {
    scegli(xml('grande.xml', 6 * MB))
    expect(servizio.carica).not.toHaveBeenCalled()
    expect(q('fr-esito-0')!.textContent).toContain('supera 5 MB')
    expect(caricate).toBe(0)
  })

  it('limiti: 5 MB esatti partono, lo zip fino a 50 MB, oltre no', () => {
    servizio.carica.and.returnValue(of({ esiti: [esitoFile()], ignorati: 0 }))
    scegli(xml('giusto.p7m', 5 * MB), xml('a.ZIP', 6 * MB), xml('b.zip', 50 * MB + 1))
    expect(servizio.carica.calls.count()).toBe(2)
    expect(q('fr-esito-2')!.textContent).toContain('supera 50 MB')
  })

  it('errore HTTP: si mostra e gli altri file proseguono', () => {
    let n = 0
    servizio.carica.and.callFake(() =>
      n++ === 0
        ? throwError(() => ({ status: 413, error: { message: 'Il file supera 5 MB' } }))
        : n === 2
          ? throwError(() => ({ status: 500, error: { message: 'dettaglio interno' } }))
          : of({ esiti: [esitoFile()], ignorati: 0 })
    )
    scegli(xml('a.xml'), xml('b.xml'), xml('c.xml'))
    expect(q('fr-esito-0')!.textContent).toContain('Non caricata: Il file supera 5 MB')
    expect(q('fr-esito-1')!.textContent).toContain('Non caricata: caricamento non riuscito')
    expect(q('fr-esito-1')!.textContent).not.toContain('dettaglio interno')
    expect(q('fr-esito-2')!.textContent).toContain('Archiviata')
  })

  it('azienda cambiata in un’altra scheda: la coda si ferma e il dialog si chiude', () => {
    servizio.carica.and.returnValue(
      throwError(() => new HttpErrorResponse({ status: 403, error: { error: 'AZIENDA_CAMBIATA' } }))
    )
    let chiusure = 0
    comp.chiuso.subscribe(() => chiusure++)
    scegli(xml('a.xml'), xml('b.xml'), xml('c.xml'))
    expect(servizio.carica.calls.count()).toBe(1)
    expect(q('fr-esito-0')!.textContent).toContain(
      "Non caricata: azienda o utente cambiati in un'altra scheda"
    )
    expect(comp.voci().map(v => v.stato)).toEqual(['ERRORE', 'NON_INVIATA', 'NON_INVIATA'])
    expect(comp.inCorso()).toBeFalse()
    comp.chiudi()
    expect(chiusure).toBe(1)
  })

  for (const [nome, risposta, attese] of [
    ['rifiutata', () => of({ esiti: [esitoFile({ esito: 'RIFIUTATO' })], ignorati: 0 }), 0],
    // Una fattura arrivata dal provider ora risulta anche «Caricata a mano».
    ['già presente', () => of({ esiti: [esitoFile({ esito: 'GIA_PRESENTE' })], ignorati: 0 }), 1],
    ['solo ignorati', () => of({ esiti: [], ignorati: 2 }), 0],
    ['403', () => throwError(() => ({ status: 403 })), 0],
    ['413', () => throwError(() => ({ status: 413 })), 0],
    ['archiviata', () => of({ esiti: [esitoFile()], ignorati: 0 }), 1],
    // La risposta è andata persa: la fattura potrebbe essere in archivio.
    ['rete caduta', () => throwError(() => ({ status: 0 })), 1],
    ['502', () => throwError(() => ({ status: 502 })), 1],
  ] as [string, () => Observable<Risposta>, number][]) {
    it(`${nome}: l’elenco ${attese ? 'si rilegge' : 'non si rilegge'}`, () => {
      servizio.carica.and.callFake(risposta)
      scegli(xml('a.xml'))
      expect(comp.inCorso()).toBeFalse()
      expect(caricate).toBe(attese)
    })
  }

  it('azienda cambiata dopo un file archiviato: l’elenco non si rilegge col token nuovo', () => {
    const risposte = [
      () => of({ esiti: [esitoFile()], ignorati: 0 }),
      () => {
        eDellaScheda.and.returnValue(false)
        return throwError(() => ({ status: 403, error: { error: 'AZIENDA_CAMBIATA' } }))
      },
    ]
    servizio.carica.and.callFake(() => risposte.shift()!())
    scegli(xml('a.xml'), xml('b.xml'))
    expect(comp.inCorso()).toBeFalse()
    expect(caricate).toBe(0)
  })

  it('azienda cambiata con l’ultimo file in volo: l’elenco non si rilegge', () => {
    const risposta = new Subject<Risposta>()
    servizio.carica.and.returnValue(risposta)
    scegli(xml('a.xml'))
    eDellaScheda.and.returnValue(false)
    risposta.next({ esiti: [esitoFile()], ignorati: 0 })
    risposta.complete()
    expect(comp.inCorso()).toBeFalse()
    expect(caricate).toBe(0)
  })

  it('basta una fattura archiviata fra le altre: l’elenco si rilegge una volta', () => {
    const esiti = [esitoFile(), esitoFile({ esito: 'RIFIUTATO' })]
    servizio.carica.and.callFake(() => of({ esiti: [esiti.shift()!], ignorati: 0 }))
    scegli(xml('a.xml'), xml('b.xml'))
    expect(caricate).toBe(1)
  })

  it('alla riapertura gli esiti precedenti spariscono', () => {
    servizio.carica.and.returnValue(of({ esiti: [esitoFile()], ignorati: 0 }))
    scegli(xml('a.xml'))
    fixture.componentRef.setInput('visible', false)
    fixture.detectChanges()
    fixture.componentRef.setInput('visible', true)
    fixture.detectChanges()
    expect(q('fr-esito-0')).toBeNull()
  })

  const troppe = (intestazioni: Record<string, string> = {}) =>
    throwError(() => new HttpErrorResponse({ status: 429, headers: new HttpHeaders(intestazioni) }))
  const ok = () => of({ esiti: [esitoFile()], ignorati: 0 })
  const inviati = (): string[] => servizio.carica.calls.allArgs().map(a => a[0].name)

  it('429 sul secondo file: attende Retry-After, ritenta lo stesso, poi il terzo', fakeAsync(() => {
    const risposte = [ok, () => troppe({ 'Retry-After-medium': '30' }), ok, ok]
    let n = 0
    servizio.carica.and.callFake(() => risposte[n++]())
    scegli(xml('a.xml'), xml('b.xml'), xml('c.xml'))
    expect(inviati()).toEqual(['a.xml', 'b.xml'])
    expect(q('fr-esito-1')!.textContent).toContain('In attesa')
    tick(29_999)
    expect(inviati().length).toBe(2)
    tick(1)
    fixture.detectChanges()
    expect(inviati()).toEqual(['a.xml', 'b.xml', 'b.xml', 'c.xml'])
    expect(q('fr-esito-1')!.textContent).toContain('Archiviata')
    expect(caricate).toBe(1)
    flush()
  }))

  it('429 senza Retry-After leggibile: ritardo fisso', fakeAsync(() => {
    let n = 0
    servizio.carica.and.callFake(() => (n++ === 0 ? troppe() : ok()))
    scegli(xml('a.xml'))
    tick(ATTESA_PREDEFINITA_MS - 1)
    expect(servizio.carica.calls.count()).toBe(1)
    tick(1)
    expect(servizio.carica.calls.count()).toBe(2)
    flush()
  }))

  it('429 oltre il tetto dei tentativi: errore chiaro e si passa al file dopo', fakeAsync(() => {
    servizio.carica.and.callFake(f =>
      f.name === 'a.xml' ? troppe({ 'Retry-After-short': '1' }) : ok()
    )
    scegli(xml('a.xml'), xml('b.xml'))
    for (let i = 0; i < MAX_NUOVI_TENTATIVI; i++) tick(1000)
    fixture.detectChanges()
    expect(inviati().filter(x => x === 'a.xml').length).toBe(MAX_NUOVI_TENTATIVI + 1)
    expect(inviati().at(-1)).toBe('b.xml')
    expect(q('fr-esito-0')!.textContent).toContain('Non caricata: troppe richieste')
    expect(q('fr-esito-1')!.textContent).toContain('Archiviata')
    flush()
  }))

  const interrompi = (): void => {
    q('fr-interrompi')!.querySelector('button')!.click()
    fixture.detectChanges()
  }

  it('Interrompi: il file in volo finisce, i restanti sono «Non inviata»', () => {
    const risposta = new Subject<Risposta>()
    servizio.carica.and.returnValue(risposta)
    scegli(xml('a.xml'), xml('b.xml'), xml('c.xml'))
    interrompi()
    expect(q('fr-esito-1')!.textContent).toContain('Non inviata')
    risposta.next({ esiti: [esitoFile()], ignorati: 0 })
    risposta.complete()
    fixture.detectChanges()
    expect(servizio.carica.calls.count()).toBe(1)
    expect(q('fr-esito-0')!.textContent).toContain('Archiviata')
    expect(q('fr-esito-2')!.textContent).toContain('Non inviata')
    expect(q('fr-interrompi')).toBeNull()
    expect(caricate).toBe(1)
  })

  it('Interrompi durante l’attesa del 429: nessun altro invio', fakeAsync(() => {
    servizio.carica.and.callFake(() => troppe({ 'Retry-After-long': '900' }))
    scegli(xml('a.xml'), xml('b.xml'))
    interrompi()
    tick(900_000)
    expect(servizio.carica.calls.count()).toBe(1)
    expect(q('fr-esito-0')!.textContent).toContain('Non inviata')
    expect((q('fr-file') as HTMLInputElement).disabled).toBeFalse()
    flush()
  }))

  it('beforeunload avvisa solo durante l’invio', () => {
    // Karma legge `onbeforeunload` come un ricaricamento della pagina: si sospende per il test.
    const diKarma = window.onbeforeunload
    window.onbeforeunload = null
    const uscita = (): boolean => {
      const e = new Event('beforeunload', { cancelable: true })
      window.dispatchEvent(e)
      return e.defaultPrevented
    }
    const risposta = new Subject<Risposta>()
    servizio.carica.and.returnValue(risposta)
    expect(uscita()).toBeFalse()
    scegli(xml('a.xml'))
    expect(uscita()).toBeTrue()
    // Ricarica decisa dall'app: token o azienda sono gia' cambiati, l'avviso tace.
    TestBed.inject(RicaricaVoluta).inCorso = true
    expect(uscita()).toBeFalse()
    TestBed.inject(RicaricaVoluta).inCorso = false
    expect(uscita()).toBeTrue()
    risposta.next({ esiti: [], ignorati: 0 })
    risposta.complete()
    expect(uscita()).toBeFalse()
    window.onbeforeunload = diKarma
  })

  const risposta503 = (codice: string, intestazioni: Record<string, string> = {}) =>
    throwError(
      () =>
        new HttpErrorResponse({
          status: 503,
          error: { error: codice },
          headers: new HttpHeaders(intestazioni),
        })
    )
  const occupato = () => risposta503('CARICAMENTO_OCCUPATO', { 'Retry-After': '5' })
  const TESTO_OCCUPATO = 'Un altro caricamento è in corso: attendo…'

  it('503 occupato: attende Retry-After, ritenta lo stesso file, poi il successivo', fakeAsync(() => {
    const risposte = [occupato, ok, ok]
    let n = 0
    servizio.carica.and.callFake(() => risposte[n++]())
    scegli(xml('a.xml'), xml('b.xml'))
    expect(q('fr-esito-0')!.textContent).toContain(TESTO_OCCUPATO)
    tick(4999)
    expect(inviati()).toEqual(['a.xml'])
    tick(1)
    fixture.detectChanges()
    expect(inviati()).toEqual(['a.xml', 'a.xml', 'b.xml'])
    expect(q('fr-esito-0')!.textContent).toContain('Archiviata')
    flush()
  }))

  it('503 occupato senza Retry-After: 5 secondi', fakeAsync(() => {
    let n = 0
    servizio.carica.and.callFake(() => (n++ === 0 ? risposta503('CARICAMENTO_OCCUPATO') : ok()))
    scegli(xml('a.xml'))
    tick(ATTESA_OCCUPATO_MS - 1)
    expect(servizio.carica.calls.count()).toBe(1)
    tick(1)
    expect(servizio.carica.calls.count()).toBe(2)
    flush()
  }))

  it('503 con un altro codice: nessun nuovo tentativo', fakeAsync(() => {
    servizio.carica.and.callFake(() => risposta503('ALTRO', { 'Retry-After': '5' }))
    scegli(xml('a.xml'))
    fixture.detectChanges()
    tick(60_000)
    expect(servizio.carica.calls.count()).toBe(1)
    expect(q('fr-esito-0')!.textContent).toContain('Non caricata: caricamento non riuscito')
    flush()
  }))

  it('503 oltre i 5 minuti: errore chiaro e si passa al file dopo', fakeAsync(() => {
    servizio.carica.and.callFake(f => (f.name === 'a.xml' ? occupato() : ok()))
    scegli(xml('a.xml'), xml('b.xml'))
    // Molti più tentativi di quelli concessi al 429: conta il tempo, non il numero.
    const tentativi = TETTO_OCCUPATO_MS / 5000
    for (let i = 0; i < tentativi - 1; i++) tick(5000)
    expect(inviati()).not.toContain('b.xml')
    tick(5000)
    fixture.detectChanges()
    expect(inviati().filter(x => x === 'a.xml').length).toBe(tentativi + 1)
    expect(inviati().at(-1)).toBe('b.xml')
    expect(q('fr-esito-0')!.textContent).toContain(
      'Non caricata: un altro caricamento è ancora in corso, riprova più tardi'
    )
    flush()
  }))

  it('Interrompi durante l’attesa del 503: nessun altro invio', fakeAsync(() => {
    servizio.carica.and.callFake(occupato)
    scegli(xml('a.xml'), xml('b.xml'))
    interrompi()
    tick(TETTO_OCCUPATO_MS)
    expect(servizio.carica.calls.count()).toBe(1)
    expect(q('fr-esito-0')!.textContent).toContain('Non inviata')
    expect(q('fr-esito-1')!.textContent).toContain('Non inviata')
    flush()
  }))

  it('distruzione durante l’attesa: nessun altro POST', fakeAsync(() => {
    servizio.carica.and.callFake(occupato)
    scegli(xml('a.xml'), xml('b.xml'))
    fixture.destroy()
    tick(TETTO_OCCUPATO_MS)
    expect(servizio.carica.calls.count()).toBe(1)
    expect(caricate).toBe(0)
    flush()
  }))
})
