import { ComponentFixture, TestBed } from '@angular/core/testing'
import { signal } from '@angular/core'
import { HttpErrorResponse } from '@angular/common/http'
import { of, Subject, throwError } from 'rxjs'

import { AuthService } from '../../../core/services/auth.service'
import { ToastService } from '../../../core/services/toast.service'
import { RiconciliazioneImportComponent } from './riconciliazione-import.component'
import {
  AnteprimaSblocco,
  LottoDelRapporto,
  RapportoRiconciliazione,
  RiconciliazioneImportService,
  RiepilogoRapporto,
} from './riconciliazione-import.service'

const TENANT = '33333333-3333-4333-8333-333333333333'
const RADICE = '44444444-4444-4444-8444-444444444444'
const LOTTO = '55555555-5555-4555-8555-555555555555'

function rapporto(over: Partial<RapportoRiconciliazione> = {}): RapportoRiconciliazione {
  return {
    id: RADICE,
    radiceId: RADICE,
    versione: 1,
    stato: 'APERTO',
    lottiImportIds: ['l1'],
    esiti: {
      archivioSorgente: 'WW00012026',
      confronti: [
        {
          numero: 1,
          titolo: 'Conteggi per tabella e verso',
          esito: 'DIFFERENZE',
          voci: [
            {
              chiave: 'fir',
              descrizione: 'Formulari',
              sorgente: 4,
              destinazione: 3,
              esito: 'DIFFERENZA',
            },
            {
              chiave: 'movimenti-carico',
              descrizione: 'Carichi',
              sorgente: 5,
              destinazione: 5,
              esito: 'OK',
            },
          ],
        },
        { numero: 2, titolo: 'Totali', esito: 'NON_APPLICABILE', nota: 'nessun lotto', voci: [] },
      ],
      campione: { seme: 'seme-1', richiesti: 2, movimenti: 1, fir: 0 },
      accettazioni: {},
    },
    hashRapporto: 'a'.repeat(64),
    chiusoIl: null,
    campioni: [
      {
        id: 'c1',
        tipo: 'MOVIMENTO',
        riferimentoId: 'm1',
        legacyKey: '0001|2026|MOVIMENTI|1',
        esito: null,
        nota: null,
      },
    ],
    verbali: [],
    valutazione: {
      chiudibile: false,
      differenzeAperte: ['1:fir'],
      campioniSenzaEsito: 1,
      campioniNonCorrispondono: 0,
    },
    lotti: [],
    obbligoRegistroRentriDal: '2025-02-13',
    ...over,
  }
}

const lotto = (over: Partial<LottoDelRapporto> = {}): LottoDelRapporto => ({
  id: LOTTO,
  ambito: 'REGISTRO',
  archivio: 'WW00012026',
  stato: 'COMPLETATO',
  sblocco: null,
  ...over,
})

const verbale = {
  id: 'v1',
  versioneRapporto: 1,
  nomeFile: 'verbale.pdf',
  dimensione: 1000,
  sha256: 'b'.repeat(64),
  createdAt: '2026-11-28T10:00:00.000Z',
}

const chiudibile = {
  chiudibile: true,
  differenzeAperte: [],
  campioniSenzaEsito: 0,
  campioniNonCorrispondono: 0,
}

const anteprima: AnteprimaSblocco = {
  giaSuRentri: 2,
  daTrasmettere: 5,
  nonTrasmissibili: 1,
  firSbloccati: 0,
  obbligoDal: '2025-02-13',
}

const riepilogo: RiepilogoRapporto = {
  radiceId: RADICE,
  versione: 1,
  stato: 'APERTO',
  archivio: 'WW00012026',
  lottiImportIds: ['l1'],
  creatoIl: '2026-11-28T10:00:00.000Z',
  chiudibile: false,
  differenzeAperte: 1,
  campioniSenzaEsito: 1,
  verbali: 0,
}

describe('RiconciliazioneImportComponent', () => {
  let fixture: ComponentFixture<RiconciliazioneImportComponent>
  let component: RiconciliazioneImportComponent
  let service: jasmine.SpyObj<RiconciliazioneImportService>
  let toast: jasmine.SpyObj<ToastService>

  function setup(role: string | undefined): void {
    service = jasmine.createSpyObj<RiconciliazioneImportService>('RiconciliazioneImportService', [
      'elenca',
      'leggi',
      'esitoCampione',
      'accetta',
      'chiudi',
      'caricaVerbale',
      'anteprimaSblocco',
      'sblocca',
      'impostaObbligo',
    ])
    service.elenca.and.returnValue(of([riepilogo]))
    service.leggi.and.returnValue(of(rapporto()))
    toast = jasmine.createSpyObj<ToastService>('ToastService', ['success', 'error'])
    TestBed.configureTestingModule({
      imports: [RiconciliazioneImportComponent],
      providers: [
        { provide: RiconciliazioneImportService, useValue: service },
        { provide: ToastService, useValue: toast },
        {
          provide: AuthService,
          useValue: { currentUser: signal(role ? { id: 'u1', email: 'u@t.it', role } : null) },
        },
      ],
    })
    fixture = TestBed.createComponent(RiconciliazioneImportComponent)
    component = fixture.componentInstance
    fixture.detectChanges()
  }

  const el = (id: string): HTMLElement | null =>
    fixture.nativeElement.querySelector(`[data-testid="${id}"]`)

  function apriRapporto(): void {
    component.tenantId.set(TENANT)
    component.caricaElenco()
    component.apri(riepilogo)
    fixture.detectChanges()
  }

  it('un ruolo diverso da SUPER_ADMIN non vede nulla e non chiama il servizio', () => {
    setup('ADMIN')
    expect(el('riconciliazione-non-autorizzato')).not.toBeNull()
    expect(el('riconciliazione-tenant')).toBeNull()
    expect(service.elenca).not.toHaveBeenCalled()
  })

  it('l azienda deve essere un UUID valido prima di cercare', () => {
    setup('SUPER_ADMIN')
    component.tenantId.set('abc')
    expect(component.tenantValido()).toBeFalse()
    component.tenantId.set(TENANT)
    expect(component.tenantValido()).toBeTrue()
  })

  it('mostra i confronti, le differenze e il campione', () => {
    setup('SUPER_ADMIN')
    apriRapporto()
    expect(service.leggi).toHaveBeenCalledWith(TENANT, RADICE)
    expect(el('riconciliazione-esito-1')!.textContent).toContain('Differenze')
    expect(el('riconciliazione-esito-2')!.textContent).toContain('Non applicabile')
    expect(el('riconciliazione-campione')!.textContent).toContain('0001|2026|MOVIMENTI|1')
  })

  it('con differenze aperte la chiusura e disabilitata e dice perche', () => {
    setup('SUPER_ADMIN')
    apriRapporto()
    const motivo = el('riconciliazione-motivo-blocco')!.textContent!
    expect(motivo).toContain('1 differenze da accettare')
    expect(motivo).toContain('1 campioni senza esito')
    expect(component.motivoBlocco()).not.toBeNull()
    component.chiudi()
    expect(service.chiudi).not.toHaveBeenCalled()
  })

  it('accetta solo con un motivo di almeno 5 caratteri, inviando la versione letta', () => {
    setup('SUPER_ADMIN')
    apriRapporto()
    const conf = component.rapporto()!.esiti.confronti[0]
    const voce = conf.voci[0]
    component.impostaMotivo(conf, voce, 'no')
    component.accetta(conf, voce)
    expect(service.accetta).not.toHaveBeenCalled()
    component.impostaMotivo(conf, voce, 'FIR digitali riacquisiti da RENTRI')
    service.accetta.and.returnValue(of(rapporto({ versione: 2 })))
    component.accetta(conf, voce)
    expect(service.accetta).toHaveBeenCalledWith(
      TENANT,
      RADICE,
      1,
      '1:fir',
      'FIR digitali riacquisiti da RENTRI'
    )
    expect(component.rapporto()!.versione).toBe(2)
    expect(toast.success).toHaveBeenCalled()
  })

  it('la chiusura chiede conferma in due passaggi e invia la versione letta', () => {
    setup('SUPER_ADMIN')
    service.leggi.and.returnValue(
      of(
        rapporto({
          valutazione: {
            chiudibile: true,
            differenzeAperte: [],
            campioniSenzaEsito: 0,
            campioniNonCorrispondono: 0,
          },
        })
      )
    )
    apriRapporto()
    expect(component.motivoBlocco()).toBeNull()
    expect(el('riconciliazione-chiudi')).not.toBeNull()
    component.confermaChiusura.set(true)
    fixture.detectChanges()
    expect(el('riconciliazione-conferma-chiusura')).not.toBeNull()
    service.chiudi.and.returnValue(of(rapporto({ stato: 'CHIUSO' })))
    component.chiudi()
    expect(service.chiudi).toHaveBeenCalledWith(TENANT, RADICE, 1)
    expect(component.rapporto()!.stato).toBe('CHIUSO')
  })

  it('409: il rapporto e cambiato, si rilegge e si avvisa', () => {
    setup('SUPER_ADMIN')
    service.leggi.and.returnValue(
      of(
        rapporto({
          valutazione: {
            chiudibile: true,
            differenzeAperte: [],
            campioniSenzaEsito: 0,
            campioniNonCorrispondono: 0,
          },
        })
      )
    )
    apriRapporto()
    service.chiudi.and.returnValue(throwError(() => new HttpErrorResponse({ status: 409 })))
    const letture = service.leggi.calls.count()
    component.chiudi()
    expect(service.leggi.calls.count()).toBe(letture + 1)
    expect(component.errore()).toContain('cambiato')
  })

  it('un rapporto chiuso non permette azioni: chiusura disabilitata con la sua ragione', () => {
    setup('SUPER_ADMIN')
    service.leggi.and.returnValue(of(rapporto({ stato: 'CHIUSO' })))
    apriRapporto()
    expect(component.motivoBlocco()).toBe('Il rapporto e gia chiuso.')
  })

  describe('sblocco dell invio (I9)', () => {
    const chiuso = (over: Partial<RapportoRiconciliazione> = {}) =>
      rapporto({
        stato: 'CHIUSO',
        valutazione: chiudibile,
        verbali: [verbale],
        lotti: [lotto()],
        ...over,
      })

    function apriChiuso(over: Partial<RapportoRiconciliazione> = {}): void {
      service.leggi.and.returnValue(of(chiuso(over)))
      apriRapporto()
    }

    it('con il rapporto aperto la sezione non c e', () => {
      setup('SUPER_ADMIN')
      apriRapporto()
      expect(el('sblocco-sezione')).toBeNull()
    })

    it('rapporto chiuso e verbale presente: il pulsante c e ed e abilitato', () => {
      setup('SUPER_ADMIN')
      apriChiuso()
      const bottone = el(`sblocco-avvia-${LOTTO}`)!.querySelector('button')!
      expect(bottone.disabled).toBeFalse()
      expect(component.motivoBloccoSblocco(component.rapporto()!)).toBeNull()
    })

    it('senza verbale il pulsante e sempre mostrato ma disabilitato, con la ragione scritta', () => {
      setup('SUPER_ADMIN')
      apriChiuso({ verbali: [] })
      expect(el(`sblocco-avvia-${LOTTO}`)!.querySelector('button')!.disabled).toBeTrue()
      expect(el('sblocco-motivo-blocco')!.textContent).toContain('verbale firmato')
      component.avviaSblocco(lotto())
      expect(service.anteprimaSblocco).not.toHaveBeenCalled()
    })

    it('senza la data dell obbligo il pulsante e disabilitato con la ragione, e si salva dallo scaglione', () => {
      setup('SUPER_ADMIN')
      apriChiuso({ obbligoRegistroRentriDal: null })
      expect(el(`sblocco-avvia-${LOTTO}`)!.querySelector('button')!.disabled).toBeTrue()
      expect(el('sblocco-motivo-blocco')!.textContent).toContain("data d'inizio dell'obbligo")
      component.avviaSblocco(lotto())
      expect(service.anteprimaSblocco).not.toHaveBeenCalled()

      component.scegliScaglione('2025-08-14')
      service.impostaObbligo.and.returnValue(of({ obbligoDal: '2025-08-14' }))
      service.leggi.and.returnValue(of(chiuso({ obbligoRegistroRentriDal: '2025-08-14' })))
      component.salvaObbligo()
      expect(service.impostaObbligo).toHaveBeenCalledOnceWith(TENANT, '2025-08-14')
      expect(component.motivoBloccoSblocco(component.rapporto()!)).toBeNull()
    })

    it('il doppio clic su «Conferma lo sblocco» manda una sola POST', () => {
      setup('SUPER_ADMIN')
      apriChiuso()
      service.anteprimaSblocco.and.returnValue(of(anteprima))
      const risposta = new Subject<{ sbloccoId: string } & AnteprimaSblocco>()
      service.sblocca.and.returnValue(risposta)
      component.avviaSblocco(lotto())
      component.confermaSblocco()
      component.confermaSblocco()
      expect(service.sblocca).toHaveBeenCalledTimes(1)
      risposta.next({ sbloccoId: 's', ...anteprima })
      expect(component.sbloccoInviato()).toBeFalse()
    })

    it('un verbale di una versione diversa non basta', () => {
      setup('SUPER_ADMIN')
      apriChiuso({ verbali: [{ ...verbale, versioneRapporto: 7 }] })
      expect(component.motivoBloccoSblocco(component.rapporto()!)).toContain('verbale firmato')
    })

    it('i lotti che non portano registro ne FIR non hanno il pulsante', () => {
      setup('SUPER_ADMIN')
      apriChiuso({
        lotti: [
          lotto({ id: 'l-anag', ambito: 'ANAGRAFICHE' }),
          lotto({ id: 'l-giac', ambito: 'GIACENZE' }),
        ],
      })
      expect(el('sblocco-avvia-l-anag')).toBeNull()
      expect(el('sblocco-avvia-l-giac')).toBeNull()
    })

    it('un lotto gia sbloccato mostra chi, quando e i conteggi, e nessun pulsante', () => {
      setup('SUPER_ADMIN')
      apriChiuso({
        lotti: [
          lotto({
            sblocco: {
              sbloccatoIl: '2026-12-04T10:00:00.000Z',
              sbloccatoDa: 'u1',
              giaSuRentri: 2,
              daTrasmettere: 5,
              nonTrasmissibili: 1,
              firSbloccati: 3,
            },
          }),
        ],
      })
      expect(el(`sblocco-avvia-${LOTTO}`)).toBeNull()
      const riga = el(`sblocco-fatto-${LOTTO}`)!.textContent!
      expect(riga).toContain('Invio sbloccato')
      expect(riga).toContain('2 gia su RENTRI')
      expect(riga).toContain('5 in coda')
      expect(riga).toContain('1 fuori obbligo')
      expect(riga).toContain('3 FIR')
    })

    it('primo passaggio: chiede l anteprima con la versione letta e la mostra, senza sbloccare', () => {
      setup('SUPER_ADMIN')
      apriChiuso()
      service.anteprimaSblocco.and.returnValue(of(anteprima))
      component.avviaSblocco(lotto())
      fixture.detectChanges()
      expect(service.anteprimaSblocco).toHaveBeenCalledWith(TENANT, LOTTO, RADICE, 1)
      expect(service.sblocca).not.toHaveBeenCalled()
      const conferma = el('sblocco-conferma-box')!.textContent!
      expect(conferma).toContain('5')
      expect(conferma).toContain('Nessun invio parte')
      expect(conferma).toContain('2025-02-13')
      expect(conferma).toContain('Trasmetti ora')
      expect(el('sblocco-conferma')).not.toBeNull()
    })

    it('secondo passaggio: conferma esplicita, poi rilettura del rapporto e avviso', () => {
      setup('SUPER_ADMIN')
      apriChiuso()
      service.anteprimaSblocco.and.returnValue(of(anteprima))
      service.sblocca.and.returnValue(of({ sbloccoId: 's1', ...anteprima }))
      component.avviaSblocco(lotto())
      const letture = service.leggi.calls.count()
      component.confermaSblocco()
      expect(service.sblocca).toHaveBeenCalledOnceWith(TENANT, LOTTO, RADICE, 1, true)
      expect(service.leggi.calls.count()).toBe(letture + 1)
      expect(toast.success).toHaveBeenCalled()
      expect(component.sbloccoInCorso()).toBeNull()
    })

    it('annullare il secondo passaggio non sblocca nulla', () => {
      setup('SUPER_ADMIN')
      apriChiuso()
      service.anteprimaSblocco.and.returnValue(of(anteprima))
      component.avviaSblocco(lotto())
      component.annullaSblocco()
      expect(component.sbloccoInCorso()).toBeNull()
      component.confermaSblocco()
      expect(service.sblocca).not.toHaveBeenCalled()
    })

    it('409 sull anteprima o sullo sblocco: si rilegge e si avvisa, senza sbloccare', () => {
      setup('SUPER_ADMIN')
      apriChiuso()
      service.anteprimaSblocco.and.returnValue(
        throwError(() => new HttpErrorResponse({ status: 409 }))
      )
      const letture = service.leggi.calls.count()
      component.avviaSblocco(lotto())
      expect(service.leggi.calls.count()).toBe(letture + 1)
      expect(component.errore()).toContain('cambiato')
      expect(component.sbloccoInCorso()).toBeNull()
    })

    it('un errore 422 mostra il messaggio del server', () => {
      setup('SUPER_ADMIN')
      apriChiuso()
      service.anteprimaSblocco.and.returnValue(
        throwError(
          () =>
            new HttpErrorResponse({ status: 422, error: { message: 'manca il verbale firmato' } })
        )
      )
      component.avviaSblocco(lotto())
      expect(component.errore()).toBe('manca il verbale firmato')
    })
  })
})
