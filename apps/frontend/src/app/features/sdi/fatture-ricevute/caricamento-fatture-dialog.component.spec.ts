import { ComponentFixture, TestBed } from '@angular/core/testing'
import { provideNoopAnimations } from '@angular/platform-browser/animations'
import { Subject, of, throwError } from 'rxjs'
import { CaricamentoFattureDialogComponent } from './caricamento-fatture-dialog.component'
import { esitoFile } from './fatture-ricevute.fixture'
import { EsitoArchiviazioneFile } from './fatture-ricevute.model'
import { FattureRicevuteService } from './fatture-ricevute.service'

type Risposta = { esiti: EsitoArchiviazioneFile[] }

const MB = 1024 * 1024
const q = (id: string): HTMLElement | null => document.body.querySelector(`[data-testid="${id}"]`)
const xml = (nome: string, byte = 1): File => new File([new Uint8Array(byte)], nome)

describe('CaricamentoFattureDialogComponent', () => {
  let fixture: ComponentFixture<CaricamentoFattureDialogComponent>
  let comp: CaricamentoFattureDialogComponent
  let servizio: jasmine.SpyObj<FattureRicevuteService>
  let caricate: number

  beforeEach(() => {
    servizio = jasmine.createSpyObj('FattureRicevuteService', ['carica'])
    TestBed.configureTestingModule({
      imports: [CaricamentoFattureDialogComponent],
      providers: [provideNoopAnimations(), { provide: FattureRicevuteService, useValue: servizio }],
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
    risposte[0].next({ esiti: [esitoFile()] })
    risposte[0].complete()
    expect(servizio.carica.calls.count()).toBe(2)
    expect(caricate).toBe(0)
    risposte[1].next({ esiti: [esitoFile()] })
    risposte[1].complete()
    risposte[2].next({ esiti: [esitoFile()] })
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
    servizio.carica.and.callFake(() => of({ esiti: [esiti[n++]] }))
    scegli(xml('a.xml'), xml('b.xml'), xml('c.xml'))
    expect(q('fr-esito-0')!.textContent).toContain('Archiviata (1 nuova)')
    expect(q('fr-esito-1')!.textContent).toContain('Già presente')
    expect(q('fr-esito-2')!.textContent).toContain(
      'Rifiutata: La fattura è intestata a X, non a questa azienda'
    )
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
      })
    )
    scegli(xml('tutti.zip'))
    const testo = q('fr-esito-0')!.textContent!
    expect(testo).toContain('uno.xml')
    expect(testo).toContain('due.pdf')
    expect(testo).toContain('Rifiutata: file non valido')
  })

  it('un xml di 6 MB non parte: «supera 5 MB»', () => {
    scegli(xml('grande.xml', 6 * MB))
    expect(servizio.carica).not.toHaveBeenCalled()
    expect(q('fr-esito-0')!.textContent).toContain('supera 5 MB')
    expect(caricate).toBe(0)
  })

  it('limiti: 5 MB esatti partono, lo zip fino a 50 MB, oltre no', () => {
    servizio.carica.and.returnValue(of({ esiti: [esitoFile()] }))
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
          : of({ esiti: [esitoFile()] })
    )
    scegli(xml('a.xml'), xml('b.xml'), xml('c.xml'))
    expect(q('fr-esito-0')!.textContent).toContain('Non caricata: Il file supera 5 MB')
    expect(q('fr-esito-1')!.textContent).toContain('Non caricata: caricamento non riuscito')
    expect(q('fr-esito-1')!.textContent).not.toContain('dettaglio interno')
    expect(q('fr-esito-2')!.textContent).toContain('Archiviata')
  })

  it('alla riapertura gli esiti precedenti spariscono', () => {
    servizio.carica.and.returnValue(of({ esiti: [esitoFile()] }))
    scegli(xml('a.xml'))
    fixture.componentRef.setInput('visible', false)
    fixture.detectChanges()
    fixture.componentRef.setInput('visible', true)
    fixture.detectChanges()
    expect(q('fr-esito-0')).toBeNull()
  })
})
