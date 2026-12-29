import { ComponentFixture, TestBed, fakeAsync, tick } from '@angular/core/testing'
import { provideNoopAnimations } from '@angular/platform-browser/animations'
import { By } from '@angular/platform-browser'
import { provideRouter, Route, Router } from '@angular/router'
import { Observable, Subject, of, throwError } from 'rxjs'
import { routes } from '../../../app.routes'
import { confermaUscitaGuard } from '../../../core/guards/conferma-uscita.guard'
import { AuthService } from '../../../core/services/auth.service'
import { CaricamentoFattureDialogComponent } from './caricamento-fatture-dialog.component'
import { PaginaRicevute, PaginaScartate } from './fatture-ricevute.model'
import { rigaRicevuta } from './fatture-ricevute.fixture'
import {
  FattureRicevuteListaComponent,
  MSG_NESSUNA_FATTURA,
  MSG_NON_CARICATE,
} from './fatture-ricevute-lista.component'
import { FattureRicevuteService } from './fatture-ricevute.service'

describe('FattureRicevuteListaComponent', () => {
  let fixture: ComponentFixture<FattureRicevuteListaComponent>
  let comp: FattureRicevuteListaComponent
  let servizio: jasmine.SpyObj<FattureRicevuteService>

  const q = (id: string): HTMLElement | null =>
    fixture.nativeElement.querySelector(`[data-testid="${id}"]`)
  const testo = (): string => fixture.nativeElement.textContent as string

  function crea(
    ruolo = 'ADMIN',
    opzioni: {
      lista?: Observable<PaginaRicevute>
      scartate?: Observable<PaginaScartate>
    } = {}
  ): void {
    servizio = jasmine.createSpyObj('FattureRicevuteService', [
      'lista',
      'scartate',
      'carica',
      'risolvi',
    ])
    servizio.lista.and.returnValue(
      opzioni.lista ?? of({ elementi: [rigaRicevuta()], totale: 1, totaleProva: 0 })
    )
    servizio.scartate.and.returnValue(
      opzioni.scartate ?? of({ elementi: [], totale: 0, risolti: 0 })
    )
    TestBed.configureTestingModule({
      imports: [FattureRicevuteListaComponent],
      providers: [
        provideNoopAnimations(),
        provideRouter([]),
        { provide: FattureRicevuteService, useValue: servizio },
        { provide: AuthService, useValue: { currentUser: () => ({ role: ruolo }) } },
      ],
    })
    fixture = TestBed.createComponent(FattureRicevuteListaComponent)
    comp = fixture.componentInstance
    fixture.detectChanges()
  }

  const scartata = {
    id: 's1',
    ricevutoIl: '2026-12-03T10:00:00.000Z',
    provider: 'fake',
    nomeFile: 'altro.xml',
    motivo: 'SCARTATA:CESSIONARIO_DIVERSO',
    prova: false,
    risolto: null,
  }

  it('VIEWER non vede «Carica fatture»', () => {
    crea('VIEWER')
    expect(q('fr-carica')).toBeNull()
  })

  for (const ruolo of ['OPERATOR', 'ADMIN', 'SUPER_ADMIN']) {
    it(`${ruolo} vede «Carica fatture»`, () => {
      crea(ruolo)
      expect(q('fr-carica')).not.toBeNull()
    })
  }

  it('ADMIN vede «Arrivi scartati» e può chiudere il pannello', () => {
    crea('ADMIN', { scartate: of({ elementi: [scartata], totale: 1, risolti: 0 }) })
    expect(q('fr-scartate')!.textContent).toContain('Arrivi scartati')
    expect(q('fr-scartate')!.textContent).toContain('altro.xml')
    expect(q('fr-scartate')!.textContent).toContain('la fattura è intestata a un’altra azienda')
    expect(q('fr-scartate')!.textContent).not.toContain('CESSIONARIO_DIVERSO')
    q('fr-scartate-chiudi')!.querySelector('button')!.click()
    fixture.detectChanges()
    expect(q('fr-scartate')).toBeNull()
  })

  it('OPERATOR non vede «Arrivi scartati» e non li chiede', () => {
    crea('OPERATOR', { scartate: of({ elementi: [scartata], totale: 1, risolti: 0 }) })
    expect(q('fr-scartate')).toBeNull()
    expect(servizio.scartate).not.toHaveBeenCalled()
  })

  it('errore degli arrivi scartati: si mostra', () => {
    crea('ADMIN', { scartate: throwError(() => ({ status: 500 })) })
    expect(q('fr-errore-scartate')).not.toBeNull()
  })

  it('riga: data, totale italiano, canali e firma', () => {
    crea('VIEWER', {
      lista: of({
        elementi: [rigaRicevuta({ daProvider: true, daCaricamento: true, firmato: true })],
        totale: 1,
        totaleProva: 0,
      }),
    })
    const riga = q('fr-riga-12')!
    expect(riga.textContent).toContain('01/12/2026')
    expect(riga.textContent).toContain('1.234,56 €')
    expect(riga.querySelector('[data-testid="fr-canale-provider"]')).not.toBeNull()
    expect(riga.querySelector('[data-testid="fr-canale-caricamento"]')).not.toBeNull()
    expect(riga.querySelector('[data-testid="fr-firmato"]')).not.toBeNull()
    expect(q('fr-lista')).not.toBeNull()
  })

  it('fattura di prova: etichetta «Prova» in elenco e conteggio a parte', () => {
    crea('VIEWER', {
      lista: of({
        elementi: [rigaRicevuta({ prova: true }), rigaRicevuta({ id: 'f2', numero: '13' })],
        totale: 5,
        totaleProva: 2,
      }),
    })
    expect(q('fr-riga-12')!.querySelector('[data-testid="fr-prova"]')!.textContent).toContain(
      'Prova'
    )
    expect(q('fr-riga-13')!.querySelector('[data-testid="fr-prova"]')).toBeNull()
    expect(q('fr-conteggio')!.textContent!.trim()).toBe(
      'Fatture: 3. Di prova, escluse dal conteggio: 2.'
    )
  })

  it('senza fatture di prova il conteggio a parte non compare', () => {
    crea('VIEWER')
    expect(q('fr-conteggio')).toBeNull()
  })

  it('filtro delle fatture di prova', () => {
    crea('VIEWER')
    comp.cambia('prova', 'ESCLUSE')
    expect(servizio.lista.calls.mostRecent().args[0]).toEqual(
      jasmine.objectContaining({ prova: 'ESCLUSE', pagina: 1 })
    )
  })

  it('arrivo scartato di prova: si vede che lo è', () => {
    crea('ADMIN', {
      scartate: of({ elementi: [{ ...scartata, prova: true }], totale: 1, risolti: 0 }),
    })
    expect(q('fr-scartate')!.querySelector('[data-testid="fr-prova"]')).not.toBeNull()
  })

  describe('segna come risolto', () => {
    const risolta = {
      ...scartata,
      risolto: { il: '2026-12-04T09:00:00.000Z', da: 'Ada Prova', motivo: 'Caricata a mano' },
    }
    const premi = (id: string): void => {
      const el = document.querySelector<HTMLElement>(`[data-testid="${id}"]`)!
      ;(el.querySelector('button') ?? el).click()
      fixture.detectChanges()
    }
    const scrivi = async (motivo: string): Promise<void> => {
      await fixture.whenStable()
      const campo = document.querySelector<HTMLTextAreaElement>('#fr-risolto-motivo')!
      campo.value = motivo
      campo.dispatchEvent(new Event('input'))
      fixture.detectChanges()
    }
    const conferma = () =>
      document.querySelector<HTMLButtonElement>('[data-testid="fr-risolto-conferma"] button')!

    it('senza motivo non parte; col motivo la voce lascia l’elenco', async () => {
      crea('ADMIN', { scartate: of({ elementi: [scartata], totale: 1, risolti: 0 }) })
      servizio.risolvi.and.returnValue(of(undefined))
      premi('fr-risolvi')
      await scrivi('   ')
      expect(conferma().disabled).toBeTrue()
      await scrivi(' Caricata a mano ')
      servizio.scartate.and.returnValue(of({ elementi: [], totale: 0, risolti: 1 }))
      conferma().click()
      fixture.detectChanges()
      expect(servizio.risolvi).toHaveBeenCalledOnceWith('s1', 'Caricata a mano')
      expect(q('fr-scartate')).toBeNull()
      expect(q('fr-vedi-risolti')!.textContent).toContain('Arrivi risolti (1)')
    })

    it('i risolti si aprono anche senza scarti aperti: chi, quando e perché', () => {
      crea('ADMIN', { scartate: of({ elementi: [], totale: 0, risolti: 1 }) })
      servizio.scartate.and.returnValue(of({ elementi: [risolta], totale: 1, risolti: 1 }))
      premi('fr-vedi-risolti')
      expect(servizio.scartate).toHaveBeenCalledWith(1, 25, 'RISOLTI')
      const testoPannello = q('fr-scartate')!.textContent!
      expect(testoPannello).toContain('Arrivi risolti (1)')
      expect(testoPannello).toContain('Ada Prova')
      expect(testoPannello).toContain('04/12/2026')
      expect(testoPannello).toContain('Caricata a mano')
      expect(q('fr-risolvi')).toBeNull()
      premi('fr-scartate-chiudi')
      expect(servizio.scartate).toHaveBeenCalledWith(1, 25, 'APERTI')
    })

    it('errore: resta nel dialog; già risolto da altri: si rilegge l’elenco', async () => {
      crea('ADMIN', { scartate: of({ elementi: [scartata], totale: 1, risolti: 0 }) })
      servizio.risolvi.and.returnValue(throwError(() => ({ status: 500 })))
      premi('fr-risolvi')
      await scrivi('x')
      conferma().click()
      fixture.detectChanges()
      expect(document.querySelector('[data-testid="fr-risolto-errore"]')).not.toBeNull()
      servizio.scartate.calls.reset()
      servizio.risolvi.and.returnValue(throwError(() => ({ status: 409 })))
      conferma().click()
      fixture.detectChanges()
      expect(servizio.scartate).toHaveBeenCalledTimes(1)
    })
  })

  describe('uscita dalla pagina', () => {
    /** Come fa il router: apre un altro indirizzo e dice se la pagina e' cambiata. */
    async function esci(rispondi?: 'Resta' | 'Esci'): Promise<boolean> {
      const uscita = Promise.resolve(comp.puoUscire())
      fixture.detectChanges()
      if (rispondi) {
        const bottoni = Array.from(document.querySelectorAll('.p-confirm-dialog button'))
        const b = bottoni.find(x => x.textContent!.trim() === rispondi) as HTMLButtonElement
        expect(b).withContext(`bottone «${rispondi}»`).toBeDefined()
        b.click()
      }
      return uscita
    }
    const inCorso = (): Subject<{ esiti: []; ignorati: number }> => {
      const risposta = new Subject<{ esiti: []; ignorati: number }>()
      servizio.carica.and.returnValue(risposta)
      fixture.debugElement
        .query(By.directive(CaricamentoFattureDialogComponent))
        .componentInstance.scegli([new File(['x'], 'a.xml')])
      return risposta
    }

    it('senza caricamenti in corso si esce subito, senza domande', async () => {
      crea()
      expect(await esci()).toBeTrue()
      expect(document.querySelector('.p-confirm-dialog')).toBeNull()
    })

    it('chi non può caricare esce subito', async () => {
      crea('VIEWER')
      expect(await esci()).toBeTrue()
    })

    it('durante un caricamento chiede conferma: «Resta» ferma l’uscita', async () => {
      crea()
      inCorso()
      expect(await esci('Resta')).toBeFalse()
    })

    it('durante un caricamento chiede conferma: «Esci» la permette', async () => {
      crea()
      inCorso()
      expect(await esci('Esci')).toBeTrue()
    })

    it('la rotta usa il controllo di uscita', () => {
      const rotte = (r: Route[]): Route[] => r.flatMap(x => [x, ...rotte(x.children ?? [])])
      const rotta = rotte(routes).find(r => r.path === 'sdi/fatture-ricevute')
      expect(rotta?.canDeactivate).toEqual([confermaUscitaGuard])
    })
  })

  it('il testo sulla conservazione è sempre visibile', () => {
    crea('VIEWER')
    expect(q('fr-conservazione')!.textContent).toContain('non sostituisce la conservazione a norma')
  })

  it('chiede sempre perPagina', () => {
    crea('VIEWER')
    expect(servizio.lista).toHaveBeenCalledOnceWith(
      jasmine.objectContaining({ pagina: 1, perPagina: 25 })
    )
  })

  it('stato vuoto per chi carica: dice di usare «Carica fatture»', () => {
    crea('OPERATOR', { lista: of({ elementi: [], totale: 0, totaleProva: 0 }) })
    expect(testo()).toContain(
      'Nessuna fattura ricevuta. Scarica i file dal cassetto fiscale e caricali con Carica fatture.'
    )
    expect(testo()).not.toContain('provider SDI')
  })

  it('stato vuoto per il VIEWER: senza istruzioni che non può seguire', () => {
    crea('VIEWER', { lista: of({ elementi: [], totale: 0, totaleProva: 0 }) })
    expect(testo()).toContain('Nessuna fattura ricevuta.')
    expect(testo()).not.toContain('cassetto fiscale e caricali')
  })

  it('errore della lista: si mostra, senza il testo dello stato vuoto', () => {
    crea('VIEWER', { lista: throwError(() => ({ status: 500 })) })
    expect(q('fr-errore')!.textContent).toContain(MSG_NON_CARICATE)
    expect(testo()).not.toContain(MSG_NESSUNA_FATTURA)
  })

  it('riga cliccata: apre il dettaglio', () => {
    crea('VIEWER')
    const naviga = spyOn(TestBed.inject(Router), 'navigate').and.resolveTo(true)
    q('fr-riga-12')!.click()
    expect(naviga).toHaveBeenCalledWith(['/sdi/fatture-ricevute', 'f1'])
  })

  it('ricerca con debounce di 300 ms e ritorno alla prima pagina', fakeAsync(() => {
    crea('VIEWER')
    comp.cambiaPagina({ page: 1 })
    servizio.lista.calls.reset()
    comp.cerca('ro')
    tick(200)
    comp.cerca('rossi')
    tick(299)
    expect(servizio.lista).not.toHaveBeenCalled()
    tick(1)
    expect(servizio.lista).toHaveBeenCalledOnceWith(
      jasmine.objectContaining({ q: 'rossi', pagina: 1 })
    )
  }))

  it('una risposta di una ricerca superata non sostituisce la più recente', () => {
    const vecchia = new Subject<PaginaRicevute>()
    const nuova = new Subject<PaginaRicevute>()
    crea('VIEWER', { lista: vecchia })
    servizio.lista.and.returnValue(nuova)
    comp.cambia('tipo', 'TD16')
    nuova.next({ elementi: [rigaRicevuta({ numero: 'NUOVA' })], totale: 1, totaleProva: 0 })
    vecchia.next({ elementi: [rigaRicevuta({ numero: 'VECCHIA' })], totale: 1, totaleProva: 0 })
    fixture.detectChanges()
    expect(q('fr-riga-NUOVA')).not.toBeNull()
    expect(q('fr-riga-VECCHIA')).toBeNull()
  })

  it('filtri: date in formato ISO e origine', () => {
    crea('VIEWER')
    comp.cambia('dal', new Date(2026, 0, 1))
    comp.cambia('al', new Date(2026, 0, 31))
    comp.cambia('origine', 'PROVIDER')
    expect(servizio.lista.calls.mostRecent().args[0]).toEqual(
      jasmine.objectContaining({ dal: '2026-01-01', al: '2026-01-31', origine: 'PROVIDER' })
    )
  })

  it('intervallo rovesciato: avviso e nessuna richiesta', () => {
    crea('VIEWER')
    comp.cambia('dal', new Date(2026, 1, 1))
    servizio.lista.calls.reset()
    comp.cambia('al', new Date(2026, 0, 1))
    fixture.detectChanges()
    expect(servizio.lista).not.toHaveBeenCalled()
    expect(q('fr-periodo')).not.toBeNull()
    expect(q('fr-riga-12')).toBeNull()
  })

  it('dopo un caricamento rilegge lista e arrivi scartati', () => {
    crea('ADMIN')
    servizio.lista.calls.reset()
    servizio.scartate.calls.reset()
    comp.dopoCaricamento()
    expect(servizio.lista).toHaveBeenCalledTimes(1)
    expect(servizio.scartate).toHaveBeenCalledTimes(1)
  })
})
