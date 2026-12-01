import { ComponentFixture, TestBed } from '@angular/core/testing'
import { Router, provideRouter } from '@angular/router'
import { NoopAnimationsModule } from '@angular/platform-browser/animations'
import { signal } from '@angular/core'
import { Subject, of, throwError } from 'rxjs'
import { ComunicazioniComponent } from './comunicazioni.component'
import { ComunicazioniService } from './comunicazioni.service'
import { DatiComunicazioniService } from './dati-comunicazioni.service'
import { ConsorziService } from './consorzi.service'
import { CausaliRegistroService } from '../registro/causali-registro.service'
import { AnteprimaOrso, ComunicazioneVista } from './comunicazioni.model'
import { RentriUnitaLocaleService } from '../rentri/rentri-unita-locale.service'
import { AuthService } from '../../core/services/auth.service'
import { ToastService } from '../../core/services/toast.service'

const sede = (id: string, denominazione: string, attiva = true) => ({
  id,
  denominazione,
  attiva,
  numIscrSito: 'X',
  principale: id === 'ul-1',
  createdAt: '',
  updatedAt: '',
})

const vista = (o: Partial<ComunicazioneVista> = {}): ComunicazioneVista => ({
  id: 'c1',
  consorzio: 'ORSO',
  unitaLocaleId: 'ul-1',
  periodoDa: '2026-01-01',
  periodoA: '2026-12-31',
  tracciato: 'ImpiantoMesi',
  versione: '1',
  stato: 'GENERATA',
  hashDati: 'h',
  nomeFile: 'f.xml',
  generataIl: '2026-11-10T10:00:00Z',
  generataDa: 'u1',
  modificataDopoInvio: false,
  ...o,
})

const anteprima = (o: Partial<AnteprimaOrso> = {}): AnteprimaOrso => ({
  unitaLocale: { id: 'ul-1', nome: 'Sede 1', provincia: 'MI' },
  anno: 2026,
  mesi: [
    {
      mese: 1,
      ricevuti: [
        {
          cer: '15 01 01',
          descrizione: 'Imballaggi',
          operazioni: ['R13'],
          totT: '10',
          extraT: '1',
          conFir: true,
        },
      ],
      prodotti: [],
    },
  ],
  avvisi: [],
  bloccanti: false,
  hashDati: 'h',
  ultima: null,
  puoGenerare: true,
  ...o,
})

describe('ComunicazioniComponent', () => {
  let fixture: ComponentFixture<ComunicazioniComponent>
  let component: ComunicazioniComponent
  let svc: jasmine.SpyObj<ComunicazioniService>
  let toast: jasmine.SpyObj<ToastService>

  function setup(role = 'OPERATOR', sedi = [sede('ul-1', 'Sede 1'), sede('ul-2', 'Sede 2')]): void {
    svc = jasmine.createSpyObj<ComunicazioniService>('ComunicazioniService', [
      'anteprimaOrso',
      'generaOrso',
      'storicoOrso',
      'scaricaFile',
      'segnaInviata',
    ])
    svc.anteprimaOrso.and.returnValue(of(anteprima()))
    svc.storicoOrso.and.returnValue(of([]))
    toast = jasmine.createSpyObj<ToastService>('ToastService', ['success', 'error', 'warn'])
    const sediSvc = jasmine.createSpyObj<RentriUnitaLocaleService>('RentriUnitaLocaleService', [
      'list',
    ])
    sediSvc.list.and.returnValue(of(sedi))
    TestBed.configureTestingModule({
      imports: [ComunicazioniComponent, NoopAnimationsModule],
      providers: [
        provideRouter([]),
        { provide: ComunicazioniService, useValue: svc },
        { provide: RentriUnitaLocaleService, useValue: sediSvc },
        {
          provide: CausaliRegistroService,
          useValue: { opzioni: () => of([]) },
        },
        {
          provide: ConsorziService,
          useValue: { regole: () => of({ regole: [], puoModificare: false }) },
        },
        {
          provide: AuthService,
          useValue: { currentUser: signal({ id: 'u1', email: 'a@b.it', role }) },
        },
        { provide: ToastService, useValue: toast },
        {
          provide: DatiComunicazioniService,
          useValue: {
            configurazione: () =>
              of({
                unitaLocaleId: 'ul-1',
                consorzio: 'CONOU',
                salvata: false,
                dati: {},
                puoModificare: false,
              }),
          },
        },
      ],
    })
    fixture = TestBed.createComponent(ComunicazioniComponent)
    component = fixture.componentInstance
    fixture.detectChanges()
  }
  const q = (id: string): HTMLElement | null =>
    fixture.nativeElement.querySelector(`[data-testid="${id}"]`)

  it('ha il link alla comunicazione O.R.R. Campania', () => {
    setup()
    const a = q('comunicazioni-vai-orr') as HTMLAnchorElement
    expect(a.getAttribute('href')).toBe('/comunicazioni/orr')
  })

  it('in modalità dettagliata mostra la nota sui soggetti, la colonna soggetto e le quote', () => {
    setup('OPERATOR', [sede('ul-1', 'Sede 1')])
    svc.anteprimaOrso.and.returnValue(
      of(
        anteprima({
          modalita: 'DETTAGLIATA',
          nuoviImpianti: 1,
          affidabilita: 'UFFICIALE',
          notaAffidabilita:
            'Modalità dettagliata: identificazione dei soggetti ricostruita senza specifica ufficiale.',
          mesi: [
            {
              mese: 1,
              ricevuti: [
                {
                  cer: '15 01 01',
                  descrizione: 'Imballaggi',
                  operazioni: ['R13'],
                  totT: '3',
                  extraT: '0',
                  conFir: true,
                  soggetti: [{ ts: 'Inew', s: '1', etichetta: 'Rossi Srl', qT: '3', conFir: true }],
                },
              ],
              prodotti: [],
            },
          ],
        })
      )
    )
    component.carica()
    fixture.detectChanges()
    expect(q('comunicazioni-nota-dettagliata')?.textContent).toContain(
      'ricostruita senza specifica ufficiale'
    )
    expect(q('comunicazioni-soggetto')?.textContent).toContain('Nuovo impianto n. 1 · Rossi Srl')
  })

  it('in modalità normale non mostra né la nota né la colonna soggetto', () => {
    setup('OPERATOR', [sede('ul-1', 'Sede 1')])
    expect(q('comunicazioni-nota-dettagliata')).toBeNull()
    expect(q('comunicazioni-soggetto')).toBeNull()
  })

  it('il pulsante CONOU e COBAT porta alla pagina dei tracciati a record', () => {
    setup()
    const nav = spyOn(TestBed.inject(Router), 'navigate').and.resolveTo(true)
    ;(q('comunicazioni-vai-consorzi')?.querySelector('button') as HTMLButtonElement).click()
    expect(nav).toHaveBeenCalledWith(['/comunicazioni/consorzi'])
  })

  it('con una sola sede la seleziona da sola e carica anteprima e storico', () => {
    setup('OPERATOR', [sede('ul-1', 'Sede 1')])
    expect(svc.anteprimaOrso).toHaveBeenCalledWith('ul-1', component.anno())
    expect(svc.storicoOrso).toHaveBeenCalledWith('ul-1', component.anno())
  })

  it('con più sedi non carica nulla finché non si sceglie la sede', () => {
    setup()
    expect(svc.anteprimaOrso).not.toHaveBeenCalled()
    component.scegliSede('ul-2')
    expect(svc.anteprimaOrso).toHaveBeenCalledWith('ul-2', component.anno())
  })

  it('ignora le sedi non attive', () => {
    setup('OPERATOR', [sede('ul-1', 'A'), sede('ul-2', 'B', false)])
    expect(component.sedi().map(s => s.id)).toEqual(['ul-1'])
  })

  it('mostra la tabella mese × CER con le quantità in it-IT', () => {
    setup('OPERATOR', [sede('ul-1', 'Sede 1')])
    const righe = fixture.nativeElement.querySelectorAll('[data-testid="comunicazioni-riga"]')
    expect(righe.length).toBe(1)
    expect(righe[0].textContent).toContain('Gennaio')
    expect(righe[0].textContent).toContain('15 01 01')
    expect(righe[0].textContent).toContain('10,000 t')
  })

  it('mostra gli avvisi e con bloccanti disabilita «Genera»', () => {
    setup('OPERATOR', [sede('ul-1', 'Sede 1')])
    svc.anteprimaOrso.and.returnValue(
      of(
        anteprima({
          bloccanti: true,
          avvisi: [
            { codice: 'PROVINCIA_MANCANTE', messaggio: 'Manca la provincia', movimentoIds: [] },
          ],
        })
      )
    )
    component.carica()
    fixture.detectChanges()
    expect(q('comunicazioni-avviso')?.textContent).toContain('Manca la provincia')
    expect(component.generaDisabilitato()).toBeTrue()
    expect(q('comunicazioni-genera')?.querySelector('button')?.disabled).toBeTrue()
  })

  it('«Genera» chiama il servizio, ricarica lo storico e avvisa', () => {
    setup('OPERATOR', [sede('ul-1', 'Sede 1')])
    svc.generaOrso.and.returnValue(of(vista()))
    component.genera()
    expect(svc.generaOrso).toHaveBeenCalledWith('ul-1', component.anno())
    expect(toast.success).toHaveBeenCalled()
    expect(svc.storicoOrso).toHaveBeenCalledTimes(2)
  })

  it('un errore COMUNICAZIONE_CON_BLOCCANTI mostra un messaggio chiaro', () => {
    setup('OPERATOR', [sede('ul-1', 'Sede 1')])
    svc.generaOrso.and.returnValue(
      throwError(() => ({
        status: 400,
        error: { error: 'COMUNICAZIONE_CON_BLOCCANTI', message: 'x', details: { avvisi: [] } },
      }))
    )
    component.genera()
    expect(toast.error).toHaveBeenCalledWith(jasmine.stringMatching(/bloccanti|avvisi/i))
  })

  it('un VIEWER nell azienda non vede «Genera» né «Segna inviata»', () => {
    setup('ADMIN', [sede('ul-1', 'Sede 1')])
    svc.anteprimaOrso.and.returnValue(of(anteprima({ puoGenerare: false })))
    svc.storicoOrso.and.returnValue(of([vista()]))
    component.carica()
    fixture.detectChanges()
    expect(q('comunicazioni-genera')).toBeNull()
    expect(q('comunicazioni-segna-inviata')).toBeNull()
  })

  it('conta il ruolo effettivo nell azienda, non quello globale dell utente', () => {
    setup('VIEWER', [sede('ul-1', 'Sede 1')]) // globale VIEWER, ma OPERATOR nell'azienda
    svc.storicoOrso.and.returnValue(of([vista()]))
    component.carica()
    fixture.detectChanges()
    expect(q('comunicazioni-genera')).not.toBeNull()
    expect(q('comunicazioni-segna-inviata')).not.toBeNull()
  })

  it('mostra per ogni avviso i movimenti coinvolti con data, numero e CER', () => {
    setup('OPERATOR', [sede('ul-1', 'Sede 1')])
    svc.anteprimaOrso.and.returnValue(
      of(
        anteprima({
          avvisi: [
            {
              codice: 'OPERAZIONE_MANCANTE',
              messaggio: 'Operazione mancante',
              movimentoIds: ['m1'],
              movimenti: [{ id: 'm1', data: '2026-03-10', numero: '4/2026', cer: '150101' }],
            },
          ],
        })
      )
    )
    component.carica()
    fixture.detectChanges()
    const testo = q('comunicazioni-avviso')?.textContent ?? ''
    expect(testo).toContain('4/2026')
    expect(testo).toContain('10/03/2026')
    expect(testo).toContain('150101')
  })

  it('una risposta vecchia non sovrascrive quella dell ultima sede scelta', () => {
    setup('OPERATOR', [sede('ul-1', 'Sede 1'), sede('ul-2', 'Sede 2')])
    const lenta = new Subject<AnteprimaOrso>()
    const veloce = new Subject<AnteprimaOrso>()
    svc.anteprimaOrso.and.returnValues(lenta, veloce)
    component.scegliSede('ul-1')
    component.scegliSede('ul-2')
    veloce.next(anteprima({ hashDati: 'nuova' }))
    lenta.next(anteprima({ hashDati: 'vecchia' }))
    expect(component.anteprima()?.hashDati).toBe('nuova')
  })

  it('la colonna dei prodotti dice «giacenza a fine mese»', () => {
    setup('OPERATOR', [sede('ul-1', 'Sede 1')])
    svc.anteprimaOrso.and.returnValue(
      of(
        anteprima({
          mesi: [
            {
              mese: 2,
              ricevuti: [],
              prodotti: [
                {
                  cer: '15 01 06',
                  descrizione: 'Misti',
                  operazioni: [],
                  totT: '2',
                  giacenzaFineMeseT: '3',
                },
              ],
            },
          ],
        })
      )
    )
    component.carica()
    fixture.detectChanges()
    const t = fixture.nativeElement.querySelector('[data-testid="comunicazioni-riga"]').textContent
    expect(t).toContain('giacenza a fine mese 3,000 t')
    expect(t).not.toContain('trattato internamente')
  })

  it('«Segna inviata» chiama il servizio e ricarica', () => {
    setup('OPERATOR', [sede('ul-1', 'Sede 1')])
    svc.segnaInviata.and.returnValue(of(vista({ stato: 'INVIATA' })))
    component.segnaInviata(vista())
    expect(svc.segnaInviata).toHaveBeenCalledWith('c1')
    expect(toast.success).toHaveBeenCalled()
  })

  it("lo storico segnala «modificata dopo l'invio»", () => {
    setup('OPERATOR', [sede('ul-1', 'Sede 1')])
    svc.storicoOrso.and.returnValue(of([vista({ stato: 'INVIATA', modificataDopoInvio: true })]))
    component.carica()
    fixture.detectChanges()
    expect(q('comunicazioni-modificata')?.textContent).toContain('dopo l')
  })

  it('«Scarica file» scarica il file della comunicazione', () => {
    setup('OPERATOR', [sede('ul-1', 'Sede 1')])
    svc.scaricaFile.and.returnValue(of({ blob: new Blob(['x']), nomeFile: 'a.xml' }))
    spyOn(URL, 'createObjectURL').and.returnValue('blob:x')
    component.scarica(vista())
    expect(svc.scaricaFile).toHaveBeenCalledWith('c1')
    expect(URL.createObjectURL).toHaveBeenCalled()
  })

  it('con una sede scelta mostra la configurazione della sede per i consorzi; senza sede no', () => {
    setup('OPERATOR', [sede('ul-1', 'Sede 1'), sede('ul-2', 'Sede 2')])
    expect(fixture.nativeElement.querySelector('app-configurazione-sede')).toBeNull()
    component.scegliSede('ul-2')
    fixture.detectChanges()
    expect(fixture.nativeElement.querySelector('app-configurazione-sede')).not.toBeNull()
  })
})
