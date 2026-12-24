import { ComponentFixture, TestBed } from '@angular/core/testing'
import { provideNoopAnimations } from '@angular/platform-browser/animations'
import {
  InvioSdiDialogComponent,
  MSG_GIA_EMESSI,
  MSG_INVIO_SDI,
  MSG_SANDBOX_SDI,
} from './invio-sdi-dialog.component'

const q = <T extends HTMLElement = HTMLElement>(id: string): T | null =>
  document.body.querySelector<T>(`[data-testid="${id}"]`)

describe('InvioSdiDialogComponent', () => {
  let fixture: ComponentFixture<InvioSdiDialogComponent>
  let comp: InvioSdiDialogComponent

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [InvioSdiDialogComponent],
      providers: [provideNoopAnimations()],
    }).compileComponents()
    fixture = TestBed.createComponent(InvioSdiDialogComponent)
    comp = fixture.componentInstance
    comp.visible = true
    comp.quanti = 3
  })

  it('mostra il conteggio e il testo, senza la conferma dei gia emessi se non ce ne sono', () => {
    fixture.detectChanges()
    expect(q('invio-sdi-conteggio')!.textContent).toContain('3 documenti selezionati')
    expect(q('invio-sdi-testo')!.textContent).toContain(MSG_INVIO_SDI)
    expect(q('invio-sdi-gia-emessi')).toBeNull()
    const confermati: { confermaGiaEmesso: boolean; confermaSandbox: boolean }[] = []
    comp.confermato.subscribe(v => confermati.push(v))
    q('invio-sdi-ok')!.querySelector('button')!.click()
    expect(confermati).toEqual([{ confermaGiaEmesso: false, confermaSandbox: false }])
  })

  it('con documenti gia emessi: avviso del duplicato e conferma obbligatoria', () => {
    comp.giaEmessi = 2
    fixture.detectChanges()
    const nota = q('invio-sdi-gia-emessi')!.textContent!
    expect(nota).toContain('2 documenti risultano già emessi')
    expect(nota).toContain(MSG_GIA_EMESSI)
    const ok = () => q('invio-sdi-ok')!.querySelector('button')!
    expect(ok().disabled).toBeTrue()
    const confermati: { confermaGiaEmesso: boolean; confermaSandbox: boolean }[] = []
    comp.confermato.subscribe(v => confermati.push(v))
    comp.conferma()
    expect(confermati).toEqual([])
    comp.confermaGiaEmesso = true
    fixture.detectChanges()
    expect(ok().disabled).toBeFalse()
    comp.conferma()
    expect(confermati).toEqual([{ confermaGiaEmesso: true, confermaSandbox: false }])
  })

  it('con documenti emessi fuori SDI: li dichiara esclusi con la strada da seguire, la conferma non li riguarda', () => {
    comp.fuoriSdi = 1
    comp.giaEmessi = 0
    fixture.detectChanges()
    const nota = q('invio-sdi-fuori-sdi')!.textContent!
    expect(nota).toContain('1 documento è già stato emesso fuori dallo SDI e non sarà inviato')
    expect(nota).toContain('nota di credito')
    expect(nota).toContain('nuova fattura')
    expect(q('invio-sdi-gia-emessi')).toBeNull()
    const confermati: { confermaGiaEmesso: boolean; confermaSandbox: boolean }[] = []
    comp.confermato.subscribe(v => confermati.push(v))
    q('invio-sdi-ok')!.querySelector('button')!.click()
    expect(confermati).toEqual([{ confermaGiaEmesso: false, confermaSandbox: false }])
  })

  it('se tutti i selezionati sono fuori SDI: bottone disabilitato e nessuna emissione, anche con la spunta', () => {
    comp.quanti = 2
    comp.fuoriSdi = 2
    comp.giaEmessi = 0
    fixture.detectChanges()
    expect(q('invio-sdi-fuori-sdi')!.textContent).toContain('2 documenti sono già stati emessi')
    expect(q('invio-sdi-ok')!.querySelector('button')!.disabled).toBeTrue()
    const confermati: { confermaGiaEmesso: boolean; confermaSandbox: boolean }[] = []
    comp.confermato.subscribe(v => confermati.push(v))
    comp.confermaGiaEmesso = true
    comp.conferma()
    expect(confermati).toEqual([])
  })

  it('il motivo EMESSO_FUORI_SDI nell esito ha l etichetta con la strada da seguire', () => {
    comp.esito = {
      accodate: [],
      saltate: [{ documentoId: 'a', motivo: 'EMESSO_FUORI_SDI' }],
    }
    comp.nomi = { a: '1/A' }
    fixture.detectChanges()
    const t = q('invio-sdi-saltato')!.textContent!
    expect(t).toContain('1/A')
    expect(t).toContain('nota di credito')
  })

  it('ambiente di prova: avviso che il documento diventa emesso e conferma obbligatoria', () => {
    comp.sandbox = true
    fixture.detectChanges()
    expect(q('invio-sdi-sandbox')!.textContent).toContain(MSG_SANDBOX_SDI)
    const ok = () => q('invio-sdi-ok')!.querySelector('button')!
    expect(ok().disabled).toBeTrue()
    const confermati: { confermaGiaEmesso: boolean; confermaSandbox: boolean }[] = []
    comp.confermato.subscribe(v => confermati.push(v))
    comp.conferma()
    expect(confermati).toEqual([])
    comp.confermaSandbox = true
    fixture.detectChanges()
    expect(ok().disabled).toBeFalse()
    comp.conferma()
    expect(confermati).toEqual([{ confermaGiaEmesso: false, confermaSandbox: true }])
    comp.chiudi()
    expect(comp.confermaSandbox).toBeFalse()
  })

  it('durante la richiesta: conferma e chiusura bloccate', () => {
    comp.inCorso = true
    fixture.detectChanges()
    let chiuso = 0
    let confermato = 0
    comp.chiuso.subscribe(() => chiuso++)
    comp.confermato.subscribe(() => confermato++)
    comp.conferma()
    comp.chiudi()
    expect(chiuso).toBe(0)
    expect(confermato).toBe(0)
  })

  it('dopo la risposta: accodati, saltati col motivo in italiano e solo «Chiudi»', () => {
    comp.nomi = { a: '5/A', b: '6/A' }
    comp.esito = {
      accodate: [{ documentoId: 'a', trasmissioneId: 't', avvisi: [] }],
      saltate: [
        { documentoId: 'b', motivo: 'GIA_EMESSO' },
        { documentoId: 'zz', motivo: 'NON_TROVATO' },
      ],
    }
    fixture.detectChanges()
    expect(q('invio-sdi-esito')!.textContent).toContain('1 documento accodato')
    const voci = Array.from(
      document.body.querySelectorAll('[data-testid="invio-sdi-saltato"]')
    ).map(x => x.textContent!.replace(/\s+/g, ' ').trim())
    expect(voci).toEqual([
      '6/A: È già stato emesso dall’invio allo SDI: serve la conferma',
      'Documento: Documento non trovato',
    ])
    expect(q('invio-sdi-ok')).toBeNull()
    expect(q('invio-sdi-chiudi')).not.toBeNull()
  })

  it('mostra l errore, senza HTML interpretato', () => {
    comp.errore = '<b>x</b>'
    fixture.detectChanges()
    expect(q('invio-sdi-errore')!.textContent).toContain('<b>x</b>')
    expect(q('invio-sdi-errore')!.querySelector('b')).toBeNull()
  })
})
