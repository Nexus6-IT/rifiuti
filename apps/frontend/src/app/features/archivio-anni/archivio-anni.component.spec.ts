import { registerLocaleData } from '@angular/common'
import localeIt from '@angular/common/locales/it'
import { LOCALE_ID } from '@angular/core'
import { ComponentFixture, TestBed } from '@angular/core/testing'
import { HttpClientTestingModule } from '@angular/common/http/testing'
import { provideNoopAnimations } from '@angular/platform-browser/animations'
import { Subject, of, throwError } from 'rxjs'
import { ArchivioAnniComponent } from './archivio-anni.component'
import {
  AnnoArchivio,
  ArchivioAnniService,
  DettaglioRigaArchivio,
  DocumentoArchivio,
  PaginaRigheArchivio,
  RigaArchivio,
} from './archivio-anni.service'

registerLocaleData(localeIt, 'it-IT')

const anno = (p: Partial<AnnoArchivio> = {}): AnnoArchivio => ({
  id: 'a2022',
  archivio: 'WW00012022',
  anno: 2022,
  hashPacchetto: 'ab'.repeat(32),
  caricatoIl: '2026-12-04T09:00:00.000Z',
  righe: { MOVIMENTI: 120, FORMULARI: 30, MUDAZ: 4 },
  documenti: 2,
  ...p,
})
const riga = (p: Partial<RigaArchivio> = {}): RigaArchivio => ({
  id: 'r1',
  tabella: 'MOVIMENTI',
  cod: '1',
  data: '2022-03-04',
  protocollo: '12',
  registro: 'REG1',
  cer: '15 01 01',
  causale: 'A1',
  quantitaKg: 125.5,
  controparte: 'Rossi Srl (000001)',
  ...p,
})
const pagina = (righe: RigaArchivio[], totale = righe.length, n = 1): PaginaRigheArchivio => ({
  totale,
  pagina: n,
  dimensione: 50,
  righe,
})
const documento = (p: Partial<DocumentoArchivio> = {}): DocumentoArchivio => ({
  id: 'd1',
  tipo: 'MUD_TELEMATICO',
  annoRiferimento: 2022,
  nomeFile: 'mud-2022.xml',
  mime: 'application/xml',
  dimensione: 2048,
  sha256: 'cd'.repeat(32),
  ...p,
})
const q = (id: string): HTMLElement | null => document.body.querySelector(`[data-testid="${id}"]`)
/** `p-button` e il host: il clic va sul `button` che contiene. */
const clic = (id: string): void => (q(id)?.querySelector('button') as HTMLButtonElement).click()
const qa = (id: string): HTMLElement[] =>
  Array.from(document.body.querySelectorAll(`[data-testid="${id}"]`))

describe('ArchivioAnniComponent (DOM, sola consultazione)', () => {
  let servizio: jasmine.SpyObj<ArchivioAnniService>
  let fixture: ComponentFixture<ArchivioAnniComponent>

  async function apri(anni: AnnoArchivio[] | 'errore', righe = pagina([riga()])): Promise<void> {
    servizio.anni.and.returnValue(
      anni === 'errore' ? throwError(() => ({ status: 500, error: {} })) : of(anni)
    )
    servizio.cerca.and.returnValue(of(righe))
    servizio.documenti.and.returnValue(of([documento()]))
    fixture = TestBed.createComponent(ArchivioAnniComponent)
    document.body.appendChild(fixture.nativeElement)
    fixture.detectChanges()
    await fixture.whenStable()
    fixture.detectChanges()
  }
  const aggiorna = async () => {
    fixture.detectChanges()
    await fixture.whenStable()
    fixture.detectChanges()
  }
  const scrivi = (id: string, valore: string) => {
    const el = q(id) as HTMLInputElement
    el.value = valore
    el.dispatchEvent(new Event('input'))
  }

  beforeEach(async () => {
    servizio = jasmine.createSpyObj<ArchivioAnniService>('ArchivioAnniService', [
      'anni',
      'cerca',
      'dettaglio',
      'documenti',
      'scaricaDocumento',
      'scaricaPacchetto',
    ])
    await TestBed.configureTestingModule({
      imports: [ArchivioAnniComponent, HttpClientTestingModule],
      providers: [
        provideNoopAnimations(),
        { provide: LOCALE_ID, useValue: 'it-IT' },
        { provide: ArchivioAnniService, useValue: servizio },
      ],
    }).compileComponents()
  })
  afterEach(() => fixture?.nativeElement.remove())

  it('dice che e una copia in sola consultazione, non il registro vigente', async () => {
    await apri([anno()])
    const t = q('aa-avviso')?.textContent ?? ''
    expect(t).toContain('sola consultazione')
    expect(t.toLowerCase()).toContain('non è il registro vigente')
  })

  it('senza archivi caricati mostra lo stato vuoto e non cerca nulla', async () => {
    await apri([])
    expect(q('aa-vuoto')?.textContent).toContain('Nessun anno archiviato')
    expect(servizio.cerca).not.toHaveBeenCalled()
  })

  it('un errore di lettura si dice, senza dettagli tecnici', async () => {
    await apri('errore')
    expect(q('aa-errore')?.textContent).toContain('Impossibile leggere l’archivio')
  })

  it('elenca gli anni, apre il piu recente e cerca nei movimenti (pagina 1)', async () => {
    await apri([anno(), anno({ id: 'a2021', archivio: 'WW00012021', anno: 2021 })])
    expect(qa('aa-anno').map(e => e.textContent?.trim())).toEqual([
      jasmine.stringContaining('2022'),
      jasmine.stringContaining('2021'),
    ])
    expect(servizio.cerca).toHaveBeenCalledWith(
      'a2022',
      jasmine.objectContaining({ tabella: 'MOVIMENTI', pagina: 1 })
    )
    const r = q('aa-riga-r1')?.textContent ?? ''
    expect(r).toContain('04/03/2022')
    expect(r).toContain('15 01 01')
    expect(r).toContain('125,5')
    expect(r).toContain('Rossi Srl')
  })

  it('le schede mostrano solo le tabelle con righe e il loro numero', async () => {
    await apri([anno()])
    const schede = qa('aa-scheda').map(e => e.textContent?.replace(/\s+/g, ' ').trim())
    expect(schede).toEqual(['Registro (movimenti) 120', 'Formulari 30', 'MUD azienda 4'])
  })

  it('cambiando scheda si cerca in quella tabella da pagina 1', async () => {
    await apri([anno()])
    servizio.cerca.calls.reset()
    ;(qa('aa-scheda')[1] as HTMLButtonElement).click()
    await aggiorna()
    expect(servizio.cerca).toHaveBeenCalledWith(
      'a2022',
      jasmine.objectContaining({ tabella: 'FORMULARI', pagina: 1 })
    )
  })

  it('i filtri si applicano con Cerca e si azzerano con Azzera', async () => {
    await apri([anno()])
    servizio.cerca.calls.reset()
    scrivi('aa-filtro-cer', '150101')
    scrivi('aa-filtro-controparte', 'rossi')
    scrivi('aa-filtro-da', '2022-01-01')
    clic('aa-cerca')
    await aggiorna()
    expect(servizio.cerca).toHaveBeenCalledWith(
      'a2022',
      jasmine.objectContaining({
        tabella: 'MOVIMENTI',
        cer: '150101',
        controparte: 'rossi',
        da: '2022-01-01',
        pagina: 1,
      })
    )
    servizio.cerca.calls.reset()
    clic('aa-azzera')
    await aggiorna()
    const f = servizio.cerca.calls.mostRecent().args[1]
    expect(f.cer).toBeFalsy()
    expect(f.controparte).toBeFalsy()
    expect((q('aa-filtro-cer') as HTMLInputElement).value).toBe('')
  })

  it('pagina successiva e precedente, col totale', async () => {
    await apri([anno()], pagina([riga()], 120))
    expect(q('aa-pagina')?.textContent).toContain('Pagina 1 di 3')
    expect(q('aa-pagina')?.textContent).toContain('120')
    servizio.cerca.calls.reset()
    clic('aa-successiva')
    await aggiorna()
    expect(servizio.cerca).toHaveBeenCalledWith('a2022', jasmine.objectContaining({ pagina: 2 }))
  })

  it('il dettaglio mostra tutti i campi del gestionale precedente e lo scarto di decodifica', async () => {
    await apri([anno()])
    const d: DettaglioRigaArchivio = {
      ...riga(),
      dati: { campi: { COD: '1', NETTO: '125,5' }, scarto: 'RELAZIONE_MANCANTE' },
    }
    servizio.dettaglio.and.returnValue(of(d))
    clic('aa-apri-r1')
    await aggiorna()
    expect(servizio.dettaglio).toHaveBeenCalledWith('r1')
    const t = q('aa-dettaglio')?.textContent ?? ''
    expect(t).toContain('NETTO')
    expect(t).toContain('125,5')
    expect(t).toContain('RELAZIONE_MANCANTE')
  })

  it('documenti: nome, impronta e scarico; il pacchetto si scarica con un clic', async () => {
    await apri([anno()])
    expect(q('aa-documento-d1')?.textContent).toContain('mud-2022.xml')
    expect(q('aa-documento-d1')?.textContent).toContain('SHA-256 cdcdcdcdcdcd')
    const salvati: string[] = []
    ;(fixture.componentInstance as any).salva = (_b: Blob, n: string) => salvati.push(n)
    servizio.scaricaDocumento.and.returnValue(
      of({ blob: new Blob(['x']), nomeFile: 'mud-2022.xml' })
    )
    servizio.scaricaPacchetto.and.returnValue(
      of({ blob: new Blob(['PK']), nomeFile: 'archivio-WW00012022.zip' })
    )
    clic('aa-scarica-d1')
    clic('aa-pacchetto')
    await aggiorna()
    expect(servizio.scaricaDocumento).toHaveBeenCalledWith('d1')
    expect(servizio.scaricaPacchetto).toHaveBeenCalledWith('a2022')
    expect(salvati).toEqual(['mud-2022.xml', 'archivio-WW00012022.zip'])
  })

  it('una risposta in ritardo di una ricerca precedente non sovrascrive quella piu recente', async () => {
    await apri([anno()])
    const lenta = new Subject<PaginaRigheArchivio>()
    servizio.cerca.and.returnValues(lenta, of(pagina([riga({ id: 'r2', cod: '2' })])))
    scrivi('aa-filtro-cer', '1')
    clic('aa-cerca')
    scrivi('aa-filtro-cer', '2')
    clic('aa-cerca')
    await aggiorna()
    lenta.next(pagina([riga({ id: 'vecchia', cod: '9' })]))
    await aggiorna()
    expect(q('aa-riga-r2')).not.toBeNull()
    expect(q('aa-riga-vecchia')).toBeNull()
  })

  it('uno scarico fallito si dice', async () => {
    await apri([anno()])
    servizio.scaricaPacchetto.and.returnValue(throwError(() => ({ status: 500 })))
    clic('aa-pacchetto')
    await aggiorna()
    expect(q('aa-errore')?.textContent).toContain('Download non riuscito')
  })

  it('nessuna azione di scrittura: nessun pulsante per creare, modificare o eliminare', async () => {
    await apri([anno()])
    const testo = (fixture.nativeElement as HTMLElement).textContent?.toLowerCase() ?? ''
    for (const parola of ['elimina', 'modifica', 'aggiungi', 'nuovo', 'importa']) {
      expect(testo).not.toContain(parola)
    }
  })
})
