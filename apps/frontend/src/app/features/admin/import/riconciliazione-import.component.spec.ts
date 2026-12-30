import { ComponentFixture, TestBed } from '@angular/core/testing'
import { signal } from '@angular/core'
import { HttpErrorResponse } from '@angular/common/http'
import { of, Subject, throwError } from 'rxjs'

import { AuthService } from '../../../core/services/auth.service'
import { ToastService } from '../../../core/services/toast.service'
import { RiconciliazioneImportComponent } from './riconciliazione-import.component'
import {
  AnteprimaAnnullamento,
  AnteprimaSblocco,
  LottoDelRapporto,
  LottoFallito,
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
      'anteprimaAnnullamento',
      'annullaLotto',
      'lottiFalliti',
    ])
    service.lottiFalliti.and.returnValue(of([]))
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

  it('azienda cambiata in un altra scheda: mostra il messaggio dell errore', () => {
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
    service.chiudi.and.returnValue(
      throwError(
        () =>
          new HttpErrorResponse({
            status: 403,
            error: { error: 'AZIENDA_CAMBIATA', message: 'Non salvato: azienda cambiata.' },
          })
      )
    )
    component.chiudi()
    expect(component.errore()).toBe('Non salvato: azienda cambiata.')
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

    it('D7: con un lotto annullato nel rapporto il verbale e decaduto e i lotti fratelli non si sbloccano', () => {
      setup('SUPER_ADMIN')
      apriChiuso({
        lotti: [
          lotto({ id: 'l-annullato', stato: 'ANNULLATO' }),
          lotto({ id: 'l-fratello', ambito: 'FIR' }),
        ],
      })
      expect(el('sblocco-motivo-blocco')!.textContent).toContain('Verbale decaduto')
      expect(el('sblocco-avvia-l-fratello')!.querySelector('button')!.disabled).toBeTrue()
      component.avviaSblocco(lotto({ id: 'l-fratello', ambito: 'FIR' }))
      expect(service.anteprimaSblocco).not.toHaveBeenCalled()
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
              sbloccatoDaNome: 'Mario Rossi',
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
      expect(riga).toContain('da Mario Rossi')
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

  describe('annullamento del lotto (I10)', () => {
    const MOTIVO = 'Archivio sbagliato: ricaricare'
    const prevista: AnteprimaAnnullamento = {
      cancellate: { waste_movements: 4, firs: 1, ditte: 2, movimenti_trasmissione_rentri: 4 },
    }

    function apriConLotti(
      lotti: LottoDelRapporto[],
      over: Partial<RapportoRiconciliazione> = {}
    ): void {
      service.leggi.and.returnValue(of(rapporto({ lotti, ...over })))
      apriRapporto()
    }

    const fallito: LottoFallito = {
      id: 'ffffffff-ffff-4fff-8fff-ffffffffffff',
      ambito: 'ANAGRAFICHE',
      archivio: 'WW00022026',
      stato: 'FALLITO',
      errore: 'blocco 2 fallito',
      avviatoIl: '2026-12-01T10:00:00.000Z',
    }

    it('M3: i lotti FALLITO si elencano a parte (anche senza rapporto) e si annullano da li', () => {
      setup('SUPER_ADMIN')
      service.lottiFalliti.and.returnValue(of([fallito]))
      service.anteprimaAnnullamento.and.returnValue(of(prevista))
      service.annullaLotto.and.returnValue(of({ annullamentoId: 'a', cancellate: {} }))
      component.tenantId.set(TENANT)
      component.caricaElenco()
      fixture.detectChanges()
      expect(service.lottiFalliti).toHaveBeenCalledWith(TENANT)
      expect(el(`falliti-riga-${fallito.id}`)!.textContent).toContain('blocco 2 fallito')
      component.apriAnnullamento(fallito)
      component.impostaMotivoAnnullamento(MOTIVO)
      component.controllaAnnullamento()
      component.confermaAnnullamento()
      expect(service.annullaLotto).toHaveBeenCalledOnceWith(TENANT, fallito.id, MOTIVO, true)
      expect(service.lottiFalliti).toHaveBeenCalledTimes(2)
    })

    it('L2: il box dell annullamento esiste una volta sola, nella riga del lotto scelto', () => {
      setup('SUPER_ADMIN')
      apriConLotti([lotto(), lotto({ id: 'altro', archivio: 'WW00032026' })])
      component.apriAnnullamento(lotto())
      fixture.detectChanges()
      expect(fixture.nativeElement.querySelectorAll('#annulla-motivo').length).toBe(1)
      expect(fixture.nativeElement.querySelectorAll('[data-testid="annulla-box"]').length).toBe(1)
    })

    it('L3: le categorie delle dipendenze sono in italiano', () => {
      setup('SUPER_ADMIN')
      expect(component.etichettaCategoria('giacenze_usate')).toContain('consumate')
      expect(component.etichettaCategoria('non_importati:righe_documento_fattura')).toContain(
        'righe di fattura'
      )
      expect(component.etichettaCategoria('zone_giro_automezzi')).toBe(
        'mezzi assegnati a una zona di raccolta (toglierli dalla zona)'
      )
      expect(component.etichettaCategoria('sconosciuta')).toBe('sconosciuta')
    })

    it('un lotto COMPLETATO non sbloccato ha il pulsante, anche a rapporto aperto', () => {
      setup('SUPER_ADMIN')
      apriConLotti([lotto()])
      const bottone = el(`annulla-avvia-${LOTTO}`)!.querySelector('button')!
      expect(bottone.disabled).toBeFalse()
    })

    it('un lotto sbloccato non si annulla: nessun pulsante, la ragione scritta', () => {
      setup('SUPER_ADMIN')
      apriConLotti([
        lotto({
          sblocco: {
            sbloccatoIl: '2026-12-01T10:00:00.000Z',
            sbloccatoDa: 'u1',
            sbloccatoDaNome: null,
            giaSuRentri: 0,
            daTrasmettere: 1,
            nonTrasmissibili: 0,
            firSbloccati: 0,
          },
        }),
      ])
      expect(el(`annulla-avvia-${LOTTO}`)).toBeNull()
      expect(el(`annulla-riga-${LOTTO}`)!.textContent).toContain('sbloccato')
    })

    it('un lotto gia annullato lo dice e non ha il pulsante', () => {
      setup('SUPER_ADMIN')
      apriConLotti([lotto({ stato: 'ANNULLATO' })])
      expect(el(`annulla-avvia-${LOTTO}`)).toBeNull()
      expect(el(`annulla-riga-${LOTTO}`)!.textContent).toContain('Annullato')
    })

    it('4.7: un rapporto con un lotto annullato dice di generarne uno nuovo sul lotto ricaricato', () => {
      setup('SUPER_ADMIN')
      apriConLotti([lotto({ stato: 'ANNULLATO' })])
      expect(el('lotto-annullato-avviso')!.textContent).toContain(
        'genera un nuovo rapporto sul lotto ricaricato'
      )
      apriConLotti([lotto()])
      expect(el('lotto-annullato-avviso')).toBeNull()
    })

    describe('D7: il verbale firmato decade', () => {
      function portaAllaConferma(): void {
        service.anteprimaAnnullamento.and.returnValue(of(prevista))
        component.apriAnnullamento(lotto())
        component.impostaMotivoAnnullamento(MOTIVO)
        component.controllaAnnullamento()
        fixture.detectChanges()
      }

      it('rapporto CHIUSO con verbale: la conferma avvisa che il verbale decade e serve un nuovo rapporto', () => {
        setup('SUPER_ADMIN')
        apriConLotti([lotto()], { stato: 'CHIUSO', valutazione: chiudibile, verbali: [verbale] })
        portaAllaConferma()
        const avviso = el('annulla-avviso-verbale')!.textContent!.replace(/\s+/g, ' ')
        expect(avviso).toContain('il verbale decade')
        expect(avviso).toContain('nuovo rapporto')
        // l'annullamento resta ammesso
        expect(el('annulla-conferma')).not.toBeNull()
      })

      it('rapporto APERTO: nessun avviso sul verbale', () => {
        setup('SUPER_ADMIN')
        apriConLotti([lotto()])
        portaAllaConferma()
        expect(el('annulla-conferma-box')).not.toBeNull()
        expect(el('annulla-avviso-verbale')).toBeNull()
      })

      it('lotto FALLITO (fuori da ogni rapporto): nessun avviso', () => {
        setup('SUPER_ADMIN')
        service.leggi.and.returnValue(
          of(rapporto({ stato: 'CHIUSO', valutazione: chiudibile, verbali: [verbale] }))
        )
        apriRapporto()
        expect(component.verbaleDecade(fallito)).toBeFalse()
      })
    })

    it('un lotto in corso non ha il pulsante', () => {
      setup('SUPER_ADMIN')
      apriConLotti([lotto({ stato: 'IN_CORSO' })])
      expect(el(`annulla-avvia-${LOTTO}`)).toBeNull()
    })

    it('primo passaggio: serve un motivo di almeno 10 caratteri, poi l anteprima senza annullare', () => {
      setup('SUPER_ADMIN')
      apriConLotti([lotto()])
      component.apriAnnullamento(lotto())
      fixture.detectChanges()
      expect(service.anteprimaAnnullamento).not.toHaveBeenCalled()
      component.impostaMotivoAnnullamento('corto')
      component.controllaAnnullamento()
      expect(service.anteprimaAnnullamento).not.toHaveBeenCalled()
      service.anteprimaAnnullamento.and.returnValue(of(prevista))
      component.impostaMotivoAnnullamento(MOTIVO)
      component.controllaAnnullamento()
      fixture.detectChanges()
      expect(service.anteprimaAnnullamento).toHaveBeenCalledOnceWith(TENANT, LOTTO, MOTIVO)
      expect(service.annullaLotto).not.toHaveBeenCalled()
      const box = el('annulla-conferma-box')!.textContent!.replace(/\s+/g, ' ')
      expect(box).toContain('4')
      expect(box).toContain('non si annulla')
      expect(el('annulla-conferma')).not.toBeNull()
    })

    it('secondo passaggio: conferma esplicita, poi rilettura del rapporto e avviso', () => {
      setup('SUPER_ADMIN')
      apriConLotti([lotto()])
      service.anteprimaAnnullamento.and.returnValue(of(prevista))
      service.annullaLotto.and.returnValue(of({ annullamentoId: 'a1', cancellate: {} }))
      component.apriAnnullamento(lotto())
      component.impostaMotivoAnnullamento(MOTIVO)
      component.controllaAnnullamento()
      const letture = service.leggi.calls.count()
      component.confermaAnnullamento()
      expect(service.annullaLotto).toHaveBeenCalledOnceWith(TENANT, LOTTO, MOTIVO, true)
      expect(service.leggi.calls.count()).toBe(letture + 1)
      expect(toast.success).toHaveBeenCalled()
      expect(component.annullamentoInCorso()).toBeNull()
    })

    it('senza anteprima la conferma non parte', () => {
      setup('SUPER_ADMIN')
      apriConLotti([lotto()])
      component.apriAnnullamento(lotto())
      component.impostaMotivoAnnullamento(MOTIVO)
      component.confermaAnnullamento()
      expect(service.annullaLotto).not.toHaveBeenCalled()
    })

    it('se il motivo cambia dopo l anteprima, bisogna ricontrollare', () => {
      setup('SUPER_ADMIN')
      apriConLotti([lotto()])
      service.anteprimaAnnullamento.and.returnValue(of(prevista))
      component.apriAnnullamento(lotto())
      component.impostaMotivoAnnullamento(MOTIVO)
      component.controllaAnnullamento()
      component.impostaMotivoAnnullamento(`${MOTIVO} bis`)
      component.confermaAnnullamento()
      expect(service.annullaLotto).not.toHaveBeenCalled()
    })

    it('il doppio clic su «Conferma l annullamento» manda una sola POST', () => {
      setup('SUPER_ADMIN')
      apriConLotti([lotto()])
      service.anteprimaAnnullamento.and.returnValue(of(prevista))
      const risposta = new Subject<{ annullamentoId: string; cancellate: Record<string, number> }>()
      service.annullaLotto.and.returnValue(risposta)
      component.apriAnnullamento(lotto())
      component.impostaMotivoAnnullamento(MOTIVO)
      component.controllaAnnullamento()
      component.confermaAnnullamento()
      component.confermaAnnullamento()
      expect(service.annullaLotto).toHaveBeenCalledTimes(1)
    })

    it('con dipendenze l anteprima le elenca e non offre la conferma', () => {
      setup('SUPER_ADMIN')
      apriConLotti([lotto()])
      service.anteprimaAnnullamento.and.returnValue(
        throwError(
          () =>
            new HttpErrorResponse({
              status: 409,
              error: {
                message: 'il lotto ha dipendenze',
                error: 'LOTTO_CON_DIPENDENZE',
                details: { dipendenze: { correzioni: 2, legami: 1 } },
              },
            })
        )
      )
      const letture = service.leggi.calls.count()
      component.apriAnnullamento(lotto())
      component.impostaMotivoAnnullamento(MOTIVO)
      component.controllaAnnullamento()
      fixture.detectChanges()
      const box = el('annulla-dipendenze')!.textContent!
      expect(box).toContain('correzioni')
      expect(box).toContain('2')
      expect(box).toContain('legami')
      expect(el('annulla-conferma')).toBeNull()
      // Non e' un rapporto cambiato: non si rilegge.
      expect(service.leggi.calls.count()).toBe(letture)
      component.confermaAnnullamento()
      expect(service.annullaLotto).not.toHaveBeenCalled()
    })

    it('un lotto sbloccato nel frattempo (409) si rilegge e si avvisa', () => {
      setup('SUPER_ADMIN')
      apriConLotti([lotto()])
      service.anteprimaAnnullamento.and.returnValue(
        throwError(
          () =>
            new HttpErrorResponse({
              status: 409,
              error: { message: 'righe sbloccate', codice: 'LOTTO_SBLOCCATO' },
            })
        )
      )
      const letture = service.leggi.calls.count()
      component.apriAnnullamento(lotto())
      component.impostaMotivoAnnullamento(MOTIVO)
      component.controllaAnnullamento()
      expect(service.leggi.calls.count()).toBe(letture + 1)
      expect(component.errore()).toContain('righe sbloccate')
    })

    it('annullare il secondo passaggio non annulla nulla', () => {
      setup('SUPER_ADMIN')
      apriConLotti([lotto()])
      service.anteprimaAnnullamento.and.returnValue(of(prevista))
      component.apriAnnullamento(lotto())
      component.impostaMotivoAnnullamento(MOTIVO)
      component.controllaAnnullamento()
      component.chiudiAnnullamento()
      expect(component.annullamentoInCorso()).toBeNull()
      component.confermaAnnullamento()
      expect(service.annullaLotto).not.toHaveBeenCalled()
    })

    it('un errore 422 mostra il messaggio del server', () => {
      setup('SUPER_ADMIN')
      apriConLotti([lotto()])
      service.anteprimaAnnullamento.and.returnValue(
        throwError(
          () =>
            new HttpErrorResponse({ status: 422, error: { message: 'il lotto non e concluso' } })
        )
      )
      component.apriAnnullamento(lotto())
      component.impostaMotivoAnnullamento(MOTIVO)
      component.controllaAnnullamento()
      expect(component.errore()).toBe('il lotto non e concluso')
    })
  })
})
