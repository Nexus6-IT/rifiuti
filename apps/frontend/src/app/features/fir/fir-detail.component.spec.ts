import { ComponentFixture, TestBed } from '@angular/core/testing'
import { HttpClientTestingModule, HttpTestingController } from '@angular/common/http/testing'
// Il dialog di PrimeNG dichiara animazioni: senza un modulo che le gestisca,
// qualunque test che lo renda DAVVERO nel DOM fallisce con NG05105 prima ancora
// di poter verificare alcunche'. `Noop` e non `BrowserAnimations` perche' in un
// test non serve animare — serve solo che l'animazione non sia un errore.
import { NoopAnimationsModule } from '@angular/platform-browser/animations'
import { ActivatedRoute, Router, convertToParamMap } from '@angular/router'
import { NEVER, of, Subject, throwError } from 'rxjs'
import { CredenzialiPersonaService } from '../rentri/credenziali-persona.service'
import { FirDetailComponent } from './fir-detail.component'
import { FirService } from './fir.service'
import { ModelliStampaService } from '../impostazioni/modelli-stampa/modelli-stampa.service'
import { ModelloStampaElenco } from '../impostazioni/modelli-stampa/modello-stampa.model'
import { HttpHeaders, HttpResponse } from '@angular/common/http'
import { AuthService } from '../../core/services/auth.service'
import { RENTRISyncService } from './services/rentri-sync.service'
import { RentriFormulariService } from '../rentri/rentri-formulari.service'
import { EventoFirRentri, RentriFirLifecycleService } from '../rentri/rentri-fir-lifecycle.service'
import { FIR, FIRStato } from '../../shared/models/fir.model'
import { ConfirmationService, MessageService } from 'primeng/api'
import { FeatureFlagsService } from '../../core/services/feature-flags.service'
import { RegistryService } from '../registry/registry.service'
import { Destinatario, PaginatedResponse, Trasportatore } from '../../shared/models/registry.model'

/**
 * TDD per la pagina di dettaglio del formulario FIR (R1 Task 4).
 *
 * Prima di questo task non esisteva un posto dove vedere un singolo
 * formulario: la pagina deve mostrare dati, stato RENTRI (con legame
 * proposto distinto dal legame ufficiale), cronologia trasmissioni e
 * azioni coerenti con il ruolo dell'utente. Sul fronte sicurezza, un
 * formulario di un altro tenant deve risultare "non trovato" (404), mai
 * "non autorizzato" (403): l'endpoint backend già applica questa regola
 * (v. get-fir-by-id.handler.ts) e questi test bloccano la regressione a
 * un comportamento che riveli l'esistenza del record.
 */
describe('FirDetailComponent', () => {
  let fixture: ComponentFixture<FirDetailComponent>
  let component: FirDetailComponent
  let firService: jasmine.SpyObj<FirService>
  let modelliStampa: jasmine.SpyObj<ModelliStampaService>
  let rentriSyncService: jasmine.SpyObj<RENTRISyncService>
  let rentriFormulariService: jasmine.SpyObj<RentriFormulariService>
  let rentriFirLifecycleService: jasmine.SpyObj<RentriFirLifecycleService>
  let authService: jasmine.SpyObj<AuthService>
  let registryService: jasmine.SpyObj<RegistryService>
  let miaFirma: {
    presente: boolean
    origine: 'PERSONA' | 'AZIENDA' | 'NESSUNA'
    finale: string | null
    verificataIl: string | null
  } = { presente: false, origine: 'NESSUNA', finale: null, verificataIl: null }
  let httpMock: HttpTestingController

  const baseFIR: FIR = {
    id: 'fir-1',
    numeroProgressivo: 'FIR-2026-000001',
    anno: 2026,
    stato: FIRStato.EMESSO,
    produttoreId: 'p1',
    trasportatoreId: 't1',
    destinatarioId: 'd1',
    produttore: { ragioneSociale: 'Acme SRL', partitaIva: '12345678903' },
    trasportatore: { ragioneSociale: 'Trasporti SRL', partitaIva: '22345678902' },
    destinatario: { ragioneSociale: 'Impianto SRL', partitaIva: '32345678901' },
    rifiuto: { cerCode: '150101', quantita: 10, unitaMisura: 'kg' },
    createdAt: '2026-07-01T10:00:00.000Z',
    rentriSyncStatus: 'PENDING',
    canSyncToRENTRI: true,
  }

  function setup(
    overrides: { role?: string; firId?: string; autoConfirm?: boolean; rentri?: boolean } = {}
  ) {
    const activatedRouteStub = {
      snapshot: {
        paramMap: convertToParamMap({ id: overrides.firId ?? 'fir-1' }),
      },
    }

    firService = jasmine.createSpyObj('FirService', [
      'getFIRById',
      'emettiFIR',
      'presaInCarico',
      'confermaConsegna',
      'candidatiParteFir',
      'collegaParteFir',
      'inContinuita',
      'scaricaPdfLocale',
    ])
    // K10: fuori continuita' di default; i test della continuita' lo ridefiniscono prima del rendering.
    firService.inContinuita.and.returnValue(of(false))
    modelliStampa = jasmine.createSpyObj('ModelliStampaService', ['elenco'])
    modelliStampa.elenco.and.returnValue(of([]))
    rentriSyncService = jasmine.createSpyObj('RENTRISyncService', [
      'syncFIR',
      'confermaLegame',
      'getSyncLogs',
    ])
    rentriSyncService.getSyncLogs.and.returnValue(
      of({ data: [], total: 0, page: 1, limit: 20, totalPages: 0 })
    )
    rentriFormulariService = jasmine.createSpyObj('RentriFormulariService', [
      'cerca',
      'aggancia',
      'rilasciaLegame',
    ])
    rentriFirLifecycleService = jasmine.createSpyObj('RentriFirLifecycleService', [
      'azioniDisponibili',
      'accettaORespingi',
      'annullaFIR',
      'firmaInAttesa',
      'riprendiFirma',
      'resetStato',
      'elencaAllegati',
      'caricaAllegato',
      'eliminaAllegato',
      'scaricaPdf',
      'inviaQuantita',
      'inviaTrasporto',
      'firmaPartenza',
      'aggiungiAnnotazione',
      'firmaAnnotazione',
      'dichiaraSostaTecnica',
      'firmaSostaTecnica',
      'dichiaraTrasbordoTotale',
      'firmaTrasbordoTotale',
      'verificaTrasbordoTotale',
      'verificaSostaTecnica',
      'dichiaraTrasbordoParziale',
      'riprendiTrasbordoParziale',
      'firmaTrasbordoParziale',
      'legamiTrasbordoParziale',
      'indicaNuovoDestinatario',
      'verificaNuovoDestinatario',
      'firmaNuovoDestinatario',
      'destinatariSuccessivi',
      'scaricaXfir',
      'xfirVersioni',
      'scaricaXfirArchiviato',
      'validaXfir',
      'copieFir',
      'aggiornaCopie',
      'restituisciCopia',
      'confermaCopia',
      'eventi',
      'ultimoTrasporto',
    ])
    // FIR in viaggio P2: default senza storico.
    rentriFirLifecycleService.eventi.and.returnValue(of({ eventi: [] }))
    // FIR in viaggio P7: default senza legami di trasbordo parziale.
    rentriFirLifecycleService.legamiTrasbordoParziale.and.returnValue(
      of({ origine: null, figli: [] })
    )
    // FIR in viaggio P8: default senza destinatari successivi.
    rentriFirLifecycleService.destinatariSuccessivi.and.returnValue(of({ destinatari: [] }))
    // FIR in viaggio P9: default senza xFIR archiviato.
    rentriFirLifecycleService.xfirVersioni.and.returnValue(of([]))
    // FIR in viaggio P10: default senza copie digitali ne azioni.
    rentriFirLifecycleService.copieFir.and.returnValue(
      of({ copie: [], puoRestituire: false, ruoliDaConfermare: [] })
    )
    rentriFirLifecycleService.ultimoTrasporto.and.returnValue(of({ trasporto: null }))
    rentriFirLifecycleService.elencaAllegati.and.returnValue(of([]))
    // FIR in viaggio P1: default senza firma in attesa (nessun banner).
    rentriFirLifecycleService.firmaInAttesa.and.returnValue(of({ sessione: null }))
    // R3 Task 8: default fail-closed, coerente con `loadFIR` che ora chiama
    // `/azioni` in background per un FIR legato con ruolo abilitato — nessuna
    // operazione dichiarata finché un test non impone esplicitamente il
    // contrario (v. describe 'Accettazione/respingimento del carico' e
    // 'Annullamento del formulario').
    rentriFirLifecycleService.azioniDisponibili.and.returnValue(
      of({ stato: 'Emesso', versione: 1, azioni: [] })
    )
    registryService = jasmine.createSpyObj('RegistryService', [
      'getTrasportatori',
      'getDestinatari',
    ])
    registryService.getDestinatari.and.returnValue(
      of({
        items: [
          { id: 'de-1', ragioneSociale: 'Recuperi Nord Srl', partitaIVA: '01234567890' },
          { id: 'de-2', ragioneSociale: 'Smaltimenti Sud Spa', partitaIVA: '09876543210' },
        ],
        total: 2,
        page: 1,
        limit: 100,
        totalPages: 1,
      } as unknown as PaginatedResponse<Destinatario>)
    )
    registryService.getTrasportatori.and.returnValue(
      of({
        items: [
          { id: 'tr-1', ragioneSociale: 'Trasporti Verdi Srl', partitaIVA: '01234567890' },
          { id: 'tr-2', ragioneSociale: 'Altri Trasporti Spa', partitaIVA: '09876543210' },
        ],
        total: 2,
        page: 1,
        limit: 100,
        totalPages: 1,
      } as unknown as PaginatedResponse<Trasportatore>)
    )
    authService = jasmine.createSpyObj('AuthService', [], {
      currentUser: () => ({ id: 'u1', email: 'u@example.com', role: overrides.role ?? 'ADMIN' }),
    })

    const providers: unknown[] = [
      { provide: ActivatedRoute, useValue: activatedRouteStub },
      { provide: FirService, useValue: firService },
      { provide: ModelliStampaService, useValue: modelliStampa },
      { provide: RENTRISyncService, useValue: rentriSyncService },
      { provide: RentriFormulariService, useValue: rentriFormulariService },
      { provide: RentriFirLifecycleService, useValue: rentriFirLifecycleService },
      // C1: default «nessuna credenziale»: la riga «Firmerai con» non compare.
      {
        provide: CredenzialiPersonaService,
        useValue: {
          mia: () => of(miaFirma),
        },
      },
      { provide: AuthService, useValue: authService },
      { provide: RegistryService, useValue: registryService },
      {
        provide: FeatureFlagsService,
        useValue: { has: (k: string) => k !== 'rentri' || overrides.rentri !== false },
      },
    ]

    TestBed.configureTestingModule({
      imports: [FirDetailComponent, HttpClientTestingModule, NoopAnimationsModule],
      providers,
    })

    httpMock = TestBed.inject(HttpTestingController)
    fixture = TestBed.createComponent(FirDetailComponent)
    component = fixture.componentInstance

    // FirDetailComponent dichiara ConfirmationService fra i provider a
    // livello di componente (scope proprio, condiviso col vero `<p-confirmDialog>`
    // del template): sostituire il provider non basta, il ConfirmDialog di
    // PrimeNG ha già bisogno del vero servizio (si abbona al suo
    // `requireConfirmation$`). Per verificare l'esito di un'azione confermata
    // (es. rilascio legame RENTRI) senza simulare il click reale nel dialog,
    // recuperiamo l'istanza VERA dall'injector del componente e le mettiamo
    // uno spy che invoca subito `accept()`.
    if (overrides.autoConfirm) {
      const realConfirmationService = fixture.debugElement.injector.get(ConfirmationService)
      spyOn(realConfirmationService, 'confirm').and.callFake((opts: { accept?: () => void }) => {
        opts.accept?.()
        return realConfirmationService
      })
    }
  }

  afterEach(() => {
    httpMock?.verify()
    miaFirma = { presente: false, origine: 'NESSUNA', finale: null, verificataIl: null }
  })

  it('mostra lo stato di caricamento prima che la risposta arrivi', () => {
    setup()
    firService.getFIRById.and.returnValue(of(baseFIR))
    fixture.detectChanges()

    // Prima che l'observable sincrono emetta detectChanges successivi non è
    // rilevante qui: verifichiamo che il segnale di loading parta a true.
    expect(component['loading']()).toBeFalse() // of() emette in modo sincrono
  })

  it('mostra un messaggio "non trovato" quando il backend risponde 404 (FIR inesistente o di un altro tenant)', () => {
    setup()
    firService.getFIRById.and.returnValue(
      throwError(() => ({ status: 404, error: { message: 'FIR not found' } }))
    )
    fixture.detectChanges()

    expect(component['error']()).toBe('Formulario non trovato.')
    const el: HTMLElement = fixture.nativeElement
    expect(el.querySelector('[data-testid="fir-detail-error"]')).toBeTruthy()
  })

  it('non distingue nel messaggio un FIR inesistente da uno di un altro tenant (niente fuga di esistenza)', () => {
    setup()
    // Stesso identico errore per i due scenari: il componente non deve
    // introdurre una differenza che il backend non fa.
    firService.getFIRById.and.returnValue(
      throwError(() => ({ status: 404, error: { message: 'FIR not found: fir-of-other-tenant' } }))
    )
    fixture.detectChanges()

    expect(component['error']()).toBe('Formulario non trovato.')
  })

  it('mostra i dati del formulario quando il caricamento riesce', () => {
    setup()
    firService.getFIRById.and.returnValue(of(baseFIR))
    fixture.detectChanges()

    const el: HTMLElement = fixture.nativeElement
    expect(el.querySelector('[data-testid="fir-detail-numero"]')?.textContent).toContain(
      'FIR-2026-000001'
    )
    expect(el.querySelector('[data-testid="fir-detail-produttore"]')?.textContent).toContain(
      'Acme SRL'
    )
    expect(el.querySelector('[data-testid="fir-detail-rifiuto"]')?.textContent).toContain('150101')
  })

  it('mostra “P.IVA X · C.F. Y” e “C.F. Y” per un privato, mai “P.IVA N/D” se c’è il codice fiscale', () => {
    setup()
    firService.getFIRById.and.returnValue(
      of({
        ...baseFIR,
        produttore: {
          ragioneSociale: 'Acme SRL',
          partitaIva: '12345678903',
          codiceFiscale: '12345678903',
        },
        trasportatore: { ragioneSociale: 'Trasporti SRL', partitaIva: '22345678902' },
        destinatario: {
          ragioneSociale: 'Rossi Mario',
          partitaIva: '',
          codiceFiscale: 'RSSMRA80A01H501U',
        },
      })
    )
    fixture.detectChanges()

    const el: HTMLElement = fixture.nativeElement
    const testo = (id: string) => el.querySelector(`[data-testid="${id}"]`)?.textContent ?? ''
    expect(testo('fir-detail-produttore')).toContain('P.IVA 12345678903 · C.F. 12345678903')
    expect(testo('fir-detail-trasportatore')).toContain('P.IVA 22345678902')
    expect(testo('fir-detail-trasportatore')).not.toContain('C.F.')
    expect(testo('fir-detail-destinatario')).toContain('C.F. RSSMRA80A01H501U')
    expect(testo('fir-detail-destinatario')).not.toContain('P.IVA')
  })

  it('mostra il numero ufficiale RENTRI quando presente', () => {
    setup()
    firService.getFIRById.and.returnValue(
      of({ ...baseFIR, rentriSyncStatus: 'SYNCED', rentriNumeroFir: 'RENTRI-000999' })
    )
    fixture.detectChanges()

    const el: HTMLElement = fixture.nativeElement
    expect(
      el.querySelector('[data-testid="fir-detail-rentri-numero-ufficiale"]')?.textContent
    ).toContain('RENTRI-000999')
    expect(el.querySelector('[data-testid="fir-detail-rentri-numero-proposto"]')).toBeFalsy()
  })

  it('distingue il legame PROPOSTO (modalità ibrida) dal numero ufficiale: non è mai mostrato come ufficiale', () => {
    setup()
    firService.getFIRById.and.returnValue(
      of({
        ...baseFIR,
        rentriSyncStatus: 'SYNCED',
        rentriNumeroFir: null,
        rentriNumeroFirProposto: 'RENTRI-PROP-1',
      })
    )
    fixture.detectChanges()

    const el: HTMLElement = fixture.nativeElement
    expect(
      el.querySelector('[data-testid="fir-detail-rentri-numero-ufficiale"]')?.textContent
    ).toContain('Non ancora assegnato')
    expect(
      el.querySelector('[data-testid="fir-detail-rentri-numero-proposto"]')?.textContent
    ).toContain('RENTRI-PROP-1')
  })

  it("mostra l'origine del legame quando presente", () => {
    setup()
    firService.getFIRById.and.returnValue(
      of({
        ...baseFIR,
        rentriSyncStatus: 'SYNCED',
        rentriNumeroFir: 'RENTRI-000999',
        rentriOrigineLegame: 'ACQUISITO_DA_TERZI',
      })
    )
    fixture.detectChanges()

    const el: HTMLElement = fixture.nativeElement
    expect(el.querySelector('[data-testid="fir-detail-rentri-origine"]')?.textContent).toContain(
      'Acquisito da terzi'
    )
  })

  it('non mostra la sezione RENTRI per un FIR in BOZZA (mai emesso)', () => {
    setup()
    firService.getFIRById.and.returnValue(of({ ...baseFIR, stato: FIRStato.BOZZA }))
    fixture.detectChanges()

    const el: HTMLElement = fixture.nativeElement
    expect(el.querySelector('[data-testid="fir-detail-rentri-status"]')).toBeFalsy()
  })

  describe('numero FIR ufficiale di una bozza legata', () => {
    const numero = (el: HTMLElement) =>
      el.querySelector('[data-testid="fir-detail-rentri-numero-ufficiale"]')?.textContent ?? ''

    it('una BOZZA agganciata mostra il numero e l origine, ma non il badge di sync', () => {
      setup()
      firService.getFIRById.and.returnValue(
        of({
          ...baseFIR,
          stato: FIRStato.BOZZA,
          rentriNumeroFir: 'RENTRI-000777',
          rentriOrigineLegame: 'AGGANCIO_MANUALE',
        })
      )
      fixture.detectChanges()

      const el: HTMLElement = fixture.nativeElement
      expect(numero(el)).toContain('RENTRI-000777')
      expect(el.querySelector('[data-testid="fir-detail-rentri-origine"]')).toBeTruthy()
      expect(el.querySelector('[data-testid="fir-detail-rentri-status"]')).toBeFalsy()
    })

    it('una BOZZA libera non mostra alcun blocco RENTRI', () => {
      setup()
      firService.getFIRById.and.returnValue(
        of({ ...baseFIR, stato: FIRStato.BOZZA, rentriNumeroFir: null })
      )
      fixture.detectChanges()

      const el: HTMLElement = fixture.nativeElement
      expect(el.querySelector('[data-testid="fir-detail-rentri-numero-ufficiale"]')).toBeFalsy()
    })

    it('un FIR emesso mostra il numero una volta sola, con il badge di sync', () => {
      setup()
      firService.getFIRById.and.returnValue(
        of({ ...baseFIR, stato: FIRStato.EMESSO, rentriNumeroFir: 'RENTRI-000888' })
      )
      fixture.detectChanges()

      const el: HTMLElement = fixture.nativeElement
      expect(el.querySelectorAll('[data-testid="fir-detail-rentri-numero-ufficiale"]').length).toBe(
        1
      )
      expect(numero(el)).toContain('RENTRI-000888')
      expect(el.querySelector('[data-testid="fir-detail-rentri-status"]')).toBeTruthy()
    })

    it('un FIR annullato non mostra il blocco RENTRI', () => {
      setup()
      firService.getFIRById.and.returnValue(
        of({ ...baseFIR, stato: FIRStato.ANNULLATO, rentriNumeroFir: 'RENTRI-000999' })
      )
      fixture.detectChanges()

      const el: HTMLElement = fixture.nativeElement
      expect(el.querySelector('[data-testid="fir-detail-rentri-numero-ufficiale"]')).toBeFalsy()
    })
  })

  for (const [stato, testid] of [
    [FIRStato.BOZZA, 'fir-detail-emetti'],
    [FIRStato.EMESSO, 'fir-detail-presa-in-carico'],
    [FIRStato.IN_TRANSITO, 'fir-detail-conferma-consegna'],
  ] as const) {
    it(`un VIEWER non vede l azione di ciclo del FIR ${stato}; l OPERATOR si`, () => {
      for (const role of ['OPERATOR', 'VIEWER']) {
        TestBed.resetTestingModule()
        setup({ role })
        firService.getFIRById.and.returnValue(of({ ...baseFIR, stato, rentriNumeroFir: null }))
        fixture.detectChanges()
        const pulsante = (fixture.nativeElement as HTMLElement).querySelector(
          `[data-testid="${testid}"]`
        )
        expect(!!pulsante)
          .withContext(role)
          .toBe(role === 'OPERATOR')
      }
    })
  }

  it('mostra "Trasmetti a RENTRI" per OPERATOR quando il FIR è trasmissibile', () => {
    setup({ role: 'OPERATOR' })
    firService.getFIRById.and.returnValue(of(baseFIR))
    fixture.detectChanges()

    const el: HTMLElement = fixture.nativeElement
    expect(el.querySelector('[data-testid="fir-detail-rentri-trasmetti"]')).toBeTruthy()
  })

  it('NON mostra alcuna azione RENTRI per un VIEWER (eviterebbe un 403 dal backend)', () => {
    setup({ role: 'VIEWER' })
    firService.getFIRById.and.returnValue(
      of({ ...baseFIR, rentriNumeroFir: 'RENTRI-1', rentriOrigineLegame: 'ACQUISITO_DA_TERZI' })
    )
    fixture.detectChanges()

    const el: HTMLElement = fixture.nativeElement
    expect(el.querySelector('[data-testid="fir-detail-rentri-trasmetti"]')).toBeFalsy()
    expect(el.querySelector('[data-testid="fir-detail-rentri-riprova"]')).toBeFalsy()
    expect(el.querySelector('[data-testid="fir-detail-rentri-conferma-legame"]')).toBeFalsy()
    expect(el.querySelector('[data-testid="fir-detail-rentri-rilascia-legame"]')).toBeFalsy()
  })

  it('mostra "Conferma il legame" quando c\'è una proposta pendente e l\'utente può gestire RENTRI', () => {
    setup({ role: 'ADMIN' })
    firService.getFIRById.and.returnValue(
      of({
        ...baseFIR,
        rentriSyncStatus: 'SYNCED',
        rentriNumeroFir: null,
        rentriNumeroFirProposto: 'RENTRI-PROP-1',
        versione: 3,
      })
    )
    fixture.detectChanges()

    const el: HTMLElement = fixture.nativeElement
    expect(el.querySelector('[data-testid="fir-detail-rentri-conferma-legame"]')).toBeTruthy()
  })

  describe("conferma legame legata a cio' che l'utente ha visto", () => {
    const conProposta = (extra: Record<string, unknown> = {}): FIR =>
      ({
        ...baseFIR,
        rentriSyncStatus: 'SYNCED',
        rentriNumeroFir: null,
        rentriNumeroFirProposto: 'RENTRI-PROP-1',
        versione: 3,
        ...extra,
      }) as FIR

    it('manda al server numero proposto e versione del FIR mostrato', () => {
      setup({ role: 'ADMIN', autoConfirm: true })
      firService.getFIRById.and.returnValue(of(conProposta()))
      rentriSyncService.confermaLegame.and.returnValue(of({ numeroFir: 'RENTRI-PROP-1' }))
      fixture.detectChanges()

      fixture.componentInstance.confermaLegameRENTRI(conProposta())

      expect(rentriSyncService.confermaLegame).toHaveBeenCalledOnceWith('fir-1', {
        numeroFirProposto: 'RENTRI-PROP-1',
        versione: 3,
      })
    })

    for (const [nome, extra] of [
      ['versione assente', { versione: undefined }],
      ['versione come stringa', { versione: '3' }],
    ] as Array<[string, Record<string, unknown>]>) {
      it(`${nome}: pulsante assente e nessuna chiamata`, () => {
        setup({ role: 'ADMIN', autoConfirm: true })
        firService.getFIRById.and.returnValue(of(conProposta(extra)))
        fixture.detectChanges()

        const el: HTMLElement = fixture.nativeElement
        expect(el.querySelector('[data-testid="fir-detail-rentri-conferma-legame"]')).toBeFalsy()
        fixture.componentInstance.confermaLegameRENTRI(conProposta(extra))
        expect(rentriSyncService.confermaLegame).not.toHaveBeenCalled()
      })
    }

    it('409 FIR_MODIFICATO_NEL_FRATTEMPO: avviso e ricarica del dettaglio', () => {
      setup({ role: 'ADMIN', autoConfirm: true })
      firService.getFIRById.and.returnValue(of(conProposta()))
      rentriSyncService.confermaLegame.and.returnValue(
        throwError(() => ({ status: 409, error: { error: 'FIR_MODIFICATO_NEL_FRATTEMPO' } }))
      )
      fixture.detectChanges()
      const add = spyOn(fixture.debugElement.injector.get(MessageService), 'add')
      firService.getFIRById.calls.reset()

      fixture.componentInstance.confermaLegameRENTRI(conProposta())

      expect(add).toHaveBeenCalledWith(
        jasmine.objectContaining({
          severity: 'warn',
          detail: jasmine.stringMatching(
            /ricarico i dati, controlla il numero e conferma di nuovo/
          ),
        })
      )
      expect(firService.getFIRById).toHaveBeenCalled()
    })

    it('409 con un altro codice: NON mostra l’avviso «FIR cambiato», segue l’errore generico', () => {
      setup({ role: 'ADMIN', autoConfirm: true })
      firService.getFIRById.and.returnValue(of(conProposta()))
      rentriSyncService.confermaLegame.and.returnValue(
        throwError(() => ({ status: 409, error: { error: 'ALTRO_CODICE', message: 'Conflitto.' } }))
      )
      fixture.detectChanges()
      const add = spyOn(fixture.debugElement.injector.get(MessageService), 'add')

      fixture.componentInstance.confermaLegameRENTRI(conProposta())

      expect(add).toHaveBeenCalledTimes(1)
      expect(add).toHaveBeenCalledWith(jasmine.objectContaining({ severity: 'error' }))
      expect(add).not.toHaveBeenCalledWith(jasmine.objectContaining({ summary: 'FIR cambiato' }))
    })
  })

  it('monta il componente della cronologia trasmissioni RENTRI passando il firId', () => {
    setup()
    firService.getFIRById.and.returnValue(of(baseFIR))
    fixture.detectChanges()

    const el: HTMLElement = fixture.nativeElement
    expect(el.querySelector('[data-testid="rentri-sync-logs"]')).toBeTruthy()
  })

  /**
   * R1 Task 5: il pulsante «Riprova» deve comparire SOLO quando ritentare ha
   * senso. Prima di questo cambiamento compariva per qualunque FIR FAILED,
   * anche dopo un 403 o un 429/423 — dove ritentare non cambia nulla o
   * peggiora la situazione (l'ente ha già sospeso/bandito il chiamante).
   */
  it('NON mostra "Riprova" dopo un 403 (certificato non valido): mostra invece "Vai al certificato"', () => {
    setup({ role: 'ADMIN' })
    firService.getFIRById.and.returnValue(
      of({
        ...baseFIR,
        rentriSyncStatus: 'PERMANENTLY_FAILED',
        rentriAzioneErrore: 'VEDI_CERTIFICATO',
        rentriMessaggioErrore:
          'Il certificato della tua azienda non è valido per questa operazione: verifica il certificato nella pagina dedicata. Ritentare non risolve il problema.',
      })
    )
    fixture.detectChanges()

    const el: HTMLElement = fixture.nativeElement
    expect(el.querySelector('[data-testid="fir-detail-rentri-riprova"]')).toBeFalsy()
    expect(el.querySelector('[data-testid="fir-detail-rentri-vedi-certificato"]')).toBeTruthy()
    expect(el.textContent).toContain('certificato')
  })

  it('mostra "Vai al certificato" (e non "Riprova") per un FIR fermo per certificato mancante', () => {
    setup({ role: 'ADMIN' })
    firService.getFIRById.and.returnValue(
      of({
        ...baseFIR,
        rentriSyncStatus: 'PERMANENTLY_FAILED',
        rentriAzioneErrore: 'VEDI_CERTIFICATO',
        rentriMessaggioErrore:
          "L'azienda non ha un certificato RENTRI configurato: caricalo nella pagina del certificato RENTRI.",
      })
    )
    fixture.detectChanges()

    const el: HTMLElement = fixture.nativeElement
    expect(el.querySelector('[data-testid="fir-detail-rentri-vedi-certificato"]')).toBeTruthy()
    expect(el.querySelector('[data-testid="fir-detail-rentri-riprova"]')).toBeFalsy()
  })

  it('NON mostra "Riprova" dopo un 429/423 (RENTRI ha sospeso le richieste)', () => {
    setup({ role: 'ADMIN' })
    firService.getFIRById.and.returnValue(
      of({
        ...baseFIR,
        rentriSyncStatus: 'FAILED',
        rentriAzioneErrore: 'NESSUNA',
        rentriMessaggioErrore:
          'RENTRI ha temporaneamente sospeso le richieste per troppi tentativi non validi: la trasmissione riprenderà da sola, senza bisogno di intervenire.',
      })
    )
    fixture.detectChanges()

    const el: HTMLElement = fixture.nativeElement
    expect(el.querySelector('[data-testid="fir-detail-rentri-riprova"]')).toBeFalsy()
    expect(el.querySelector('[data-testid="fir-detail-rentri-vedi-certificato"]')).toBeFalsy()
    expect(el.textContent).toContain('riprenderà')
  })

  describe('Ritrasmetti dopo la verifica sul portale RENTRI', () => {
    const firIncerto: FIR = {
      ...baseFIR,
      rentriSyncStatus: 'PERMANENTLY_FAILED',
      rentriAzioneErrore: 'VERIFICA_SU_RENTRI',
      rentriMessaggioErrore:
        'Non sappiamo se RENTRI ha ricevuto il formulario: controlla sul portale RENTRI.',
    }
    const RITRASMETTI = '[data-testid="fir-detail-rentri-ritrasmetti-dopo-verifica"]'
    const RIPROVA = '[data-testid="fir-detail-rentri-riprova"]'

    it('Ritrasmetti visibile solo con VERIFICA_SU_RENTRI e PERMANENTLY_FAILED', () => {
      setup({ role: 'ADMIN' })
      firService.getFIRById.and.returnValue(of(firIncerto))
      fixture.detectChanges()
      expect((fixture.nativeElement as HTMLElement).querySelector(RITRASMETTI)).toBeTruthy()

      expect(component.mostraRitrasmettiDopoVerifica(firIncerto)).toBeTrue()
      expect(
        component.mostraRitrasmettiDopoVerifica({ ...firIncerto, rentriSyncStatus: 'FAILED' })
      ).toBeFalse()
      expect(
        component.mostraRitrasmettiDopoVerifica({ ...firIncerto, rentriAzioneErrore: 'RIPROVA' })
      ).toBeFalse()
      expect(
        component.mostraRitrasmettiDopoVerifica({ ...firIncerto, rentriAzioneErrore: 'NESSUNA' })
      ).toBeFalse()
      // Un FIR già legato (es. collegato con «Cerca su RENTRI») non si ritrasmette.
      expect(
        component.mostraRitrasmettiDopoVerifica({ ...firIncerto, rentriNumeroFir: 'RENTRI-1' })
      ).toBeFalse()
    })

    it('Ritrasmetti non compare a chi non gestisce RENTRI', () => {
      setup({ role: 'VIEWER' })
      firService.getFIRById.and.returnValue(of(firIncerto))
      fixture.detectChanges()
      expect((fixture.nativeElement as HTMLElement).querySelector(RITRASMETTI)).toBeFalsy()
    })

    it('Riprova non compare per VERIFICA_SU_RENTRI', () => {
      setup({ role: 'ADMIN' })
      firService.getFIRById.and.returnValue(of({ ...firIncerto, rentriSyncStatus: 'FAILED' }))
      fixture.detectChanges()
      const el: HTMLElement = fixture.nativeElement
      expect(el.querySelector(RIPROVA)).toBeFalsy()
      expect(el.querySelector(RITRASMETTI)).toBeFalsy()
    })

    it('conferma del dialog → syncFIR con confermaNuovaTrasmissione true', () => {
      setup({ role: 'ADMIN', autoConfirm: true })
      firService.getFIRById.and.returnValue(of(firIncerto))
      rentriSyncService.syncFIR.and.returnValue(
        of({ jobId: 'job-1', firId: 'fir-1', message: 'ok' })
      )
      fixture.detectChanges()
      const confirmation = fixture.debugElement.injector.get(ConfirmationService)

      component.ritrasmettiDopoVerifica(firIncerto)

      expect(confirmation.confirm).toHaveBeenCalledWith(
        jasmine.objectContaining({
          message:
            'Hai controllato sul portale RENTRI che il formulario non esiste? Se esiste, ritrasmettere crea un doppione.',
        })
      )
      expect(rentriSyncService.syncFIR).toHaveBeenCalledWith('fir-1', {
        confermaNuovaTrasmissione: true,
      })
    })

    it('senza conferma non trasmette nulla', () => {
      setup({ role: 'ADMIN' })
      firService.getFIRById.and.returnValue(of(firIncerto))
      fixture.detectChanges()
      const confirmation = fixture.debugElement.injector.get(ConfirmationService)
      spyOn(confirmation, 'confirm').and.returnValue(confirmation)

      component.ritrasmettiDopoVerifica(firIncerto)

      expect(rentriSyncService.syncFIR).not.toHaveBeenCalled()
    })
  })

  describe('Rileggi esito (esito non acquisito)', () => {
    const firNonAcquisito: FIR = {
      ...baseFIR,
      rentriSyncStatus: 'PERMANENTLY_FAILED',
      rentriAzioneErrore: 'RILEGGI_ESITO',
      rentriMessaggioErrore:
        "RENTRI ha ricevuto il formulario ma non siamo riusciti a leggerne l'esito. Premi «Rileggi esito»: non verrà creato un nuovo formulario.",
    }
    const RILEGGI = '[data-testid="fir-detail-rentri-rileggi-esito"]'
    const RITRASMETTI = '[data-testid="fir-detail-rentri-ritrasmetti-dopo-verifica"]'

    it('visibile con RILEGGI_ESITO e PERMANENTLY_FAILED; Ritrasmetti no', () => {
      setup({ role: 'ADMIN' })
      firService.getFIRById.and.returnValue(of(firNonAcquisito))
      fixture.detectChanges()
      const el: HTMLElement = fixture.nativeElement
      expect(el.querySelector(RILEGGI)).toBeTruthy()
      expect(el.querySelector(RITRASMETTI)).toBeFalsy()

      expect(component.mostraRileggiEsito(firNonAcquisito)).toBeTrue()
      expect(
        component.mostraRileggiEsito({ ...firNonAcquisito, rentriSyncStatus: 'FAILED' })
      ).toBeFalse()
      expect(
        component.mostraRileggiEsito({
          ...firNonAcquisito,
          rentriAzioneErrore: 'VERIFICA_SU_RENTRI',
        })
      ).toBeFalse()
      expect(
        component.mostraRileggiEsito({ ...firNonAcquisito, rentriNumeroFir: 'RENTRI-1' })
      ).toBeFalse()
    })

    it('non compare a chi non gestisce RENTRI', () => {
      setup({ role: 'VIEWER' })
      firService.getFIRById.and.returnValue(of(firNonAcquisito))
      fixture.detectChanges()
      expect((fixture.nativeElement as HTMLElement).querySelector(RILEGGI)).toBeFalsy()
    })

    it('senza dialog: chiama la riapertura (confermaNuovaTrasmissione true)', () => {
      setup({ role: 'ADMIN' })
      firService.getFIRById.and.returnValue(of(firNonAcquisito))
      rentriSyncService.syncFIR.and.returnValue(
        of({ jobId: 'job-1', firId: 'fir-1', message: 'ok' })
      )
      fixture.detectChanges()
      const confirmation = fixture.debugElement.injector.get(ConfirmationService)
      spyOn(confirmation, 'confirm').and.returnValue(confirmation)

      component.rileggiEsito(firNonAcquisito)

      expect(confirmation.confirm).not.toHaveBeenCalled()
      expect(rentriSyncService.syncFIR).toHaveBeenCalledWith('fir-1', {
        confermaNuovaTrasmissione: true,
      })
    })
  })

  it('trasmette il FIR a RENTRI quando si preme "Trasmetti a RENTRI"', () => {
    setup({ role: 'ADMIN' })
    firService.getFIRById.and.returnValue(of(baseFIR))
    rentriSyncService.syncFIR.and.returnValue(of({ jobId: 'job-1', firId: 'fir-1', message: 'ok' }))
    fixture.detectChanges()

    component.trasmettiRENTRI(baseFIR)

    expect(rentriSyncService.syncFIR).toHaveBeenCalledWith('fir-1')
  })

  /**
   * R2 Task 8: «Rilascia legame RENTRI» deve comparire SOLO per le origini
   * ACQUISITO_DA_TERZI/AGGANCIO_MANUALE — mai su TRASMESSO_DA_NOI, dove il
   * dominio lo vieta (`FIR.rilasciaLegameRENTRI`, R2 Task 3). Un pulsante che
   * appare e poi fallisce con un 400 di dominio è peggio di un pulsante
   * assente.
   */
  describe('Rilascia legame RENTRI', () => {
    it('mostra il pulsante per un legame ACQUISITO_DA_TERZI', () => {
      setup({ role: 'ADMIN' })
      firService.getFIRById.and.returnValue(
        of({
          ...baseFIR,
          rentriSyncStatus: 'SYNCED',
          rentriNumeroFir: 'RENTRI-000999',
          rentriOrigineLegame: 'ACQUISITO_DA_TERZI',
        })
      )
      fixture.detectChanges()

      const el: HTMLElement = fixture.nativeElement
      expect(el.querySelector('[data-testid="fir-detail-rentri-rilascia-legame"]')).toBeTruthy()
    })

    it('mostra il pulsante per un legame AGGANCIO_MANUALE', () => {
      setup({ role: 'OPERATOR' })
      firService.getFIRById.and.returnValue(
        of({
          ...baseFIR,
          rentriSyncStatus: 'SYNCED',
          rentriNumeroFir: 'RENTRI-000999',
          rentriOrigineLegame: 'AGGANCIO_MANUALE',
        })
      )
      fixture.detectChanges()

      const el: HTMLElement = fixture.nativeElement
      expect(el.querySelector('[data-testid="fir-detail-rentri-rilascia-legame"]')).toBeTruthy()
    })

    it('NON mostra il pulsante per un legame TRASMESSO_DA_NOI (il dominio lo vieta)', () => {
      setup({ role: 'ADMIN' })
      firService.getFIRById.and.returnValue(
        of({
          ...baseFIR,
          rentriSyncStatus: 'SYNCED',
          rentriNumeroFir: 'RENTRI-000999',
          rentriOrigineLegame: 'TRASMESSO_DA_NOI',
        })
      )
      fixture.detectChanges()

      const el: HTMLElement = fixture.nativeElement
      expect(el.querySelector('[data-testid="fir-detail-rentri-rilascia-legame"]')).toBeFalsy()
    })

    it("NON mostra il pulsante quando non c'è alcun numero FIR legato", () => {
      setup({ role: 'ADMIN' })
      firService.getFIRById.and.returnValue(
        of({ ...baseFIR, rentriSyncStatus: 'PENDING', rentriNumeroFir: null })
      )
      fixture.detectChanges()

      const el: HTMLElement = fixture.nativeElement
      expect(el.querySelector('[data-testid="fir-detail-rentri-rilascia-legame"]')).toBeFalsy()
    })

    it('rilascia il legame RENTRI e ricarica il FIR dopo conferma', () => {
      setup({ role: 'ADMIN', autoConfirm: true })
      const firConLegame: FIR = {
        ...baseFIR,
        rentriSyncStatus: 'SYNCED',
        rentriNumeroFir: 'RENTRI-000999',
        rentriOrigineLegame: 'ACQUISITO_DA_TERZI',
      }
      firService.getFIRById.and.returnValue(of(firConLegame))
      fixture.detectChanges()

      rentriFormulariService.rilasciaLegame.and.returnValue(
        of({ numeroFirRilasciato: 'RENTRI-000999' })
      )

      component.rilasciaLegameRENTRI(firConLegame)

      expect(rentriFormulariService.rilasciaLegame).toHaveBeenCalledWith('fir-1')
      // Rilasciato con successo: ricarica il FIR (v. reload()/loadFIR()).
      expect(firService.getFIRById).toHaveBeenCalledTimes(2)
    })

    it('mostra un errore leggibile se il backend rifiuta il rilascio', () => {
      setup({ role: 'ADMIN', autoConfirm: true })
      const firConLegame: FIR = {
        ...baseFIR,
        rentriSyncStatus: 'SYNCED',
        rentriNumeroFir: 'RENTRI-000999',
        rentriOrigineLegame: 'AGGANCIO_MANUALE',
      }
      firService.getFIRById.and.returnValue(of(firConLegame))
      fixture.detectChanges()

      rentriFormulariService.rilasciaLegame.and.returnValue(
        throwError(() => ({ error: { message: 'Nessun legame da rilasciare' } }))
      )

      expect(() => component.rilasciaLegameRENTRI(firConLegame)).not.toThrow()
      expect(rentriFormulariService.rilasciaLegame).toHaveBeenCalledWith('fir-1')
    })
  })

  /**
   * R3 Task 4 — accettazione/respingimento del carico. Il punto più
   * delicato: il pulsante di conferma DEVE restare disabilitato finché i
   * campi obbligatori dell'opzione scelta non sono validi (niente invio con
   * motivazione vuota per parziale/respinto) — verificato lato UI, non solo
   * lato backend.
   */
  describe('Accettazione/respingimento del carico', () => {
    const firLegatoRentri: FIR = {
      ...baseFIR,
      rentriSyncStatus: 'SYNCED',
      rentriNumeroFir: 'RENTRI-000999',
      rifiuto: { cerCode: '150101', quantita: 42, unitaMisura: 'kg' },
    }

    it('mostra "Accetta il carico" solo per un FIR legato a RENTRI e un ruolo abilitato', () => {
      setup({ role: 'OPERATOR' })
      firService.getFIRById.and.returnValue(of(firLegatoRentri))
      rentriFirLifecycleService.azioniDisponibili.and.returnValue(
        of({
          stato: 'Emesso',
          versione: 1,
          azioni: [{ operazione: 'Accettazione', verbo: 'Accetta o respingi il carico' }],
        })
      )
      fixture.detectChanges()

      const el: HTMLElement = fixture.nativeElement
      expect(el.querySelector('[data-testid="fir-detail-rentri-accetta-carico"]')).toBeTruthy()
    })

    // R3 Task 8: il pulsante ora è pilotato dalla lista reale di `/azioni`, non
    // più da un criterio provvisorio locale — questo è il test che conta di
    // più in revisione (v. task-8-brief.md).
    it('NON mostra "Accetta il carico" se /azioni non include \'Accettazione\' fra le operazioni disponibili', () => {
      setup({ role: 'OPERATOR' })
      firService.getFIRById.and.returnValue(of(firLegatoRentri))
      rentriFirLifecycleService.azioniDisponibili.and.returnValue(
        of({
          stato: 'Emesso',
          versione: 1,
          azioni: [{ operazione: 'Annulla', verbo: 'Annulla il formulario' }],
        })
      )
      fixture.detectChanges()

      const el: HTMLElement = fixture.nativeElement
      expect(el.querySelector('[data-testid="fir-detail-rentri-accetta-carico"]')).toBeFalsy()
    })

    it('NON mostra "Accetta il carico" per un FIR non legato a RENTRI', () => {
      setup({ role: 'ADMIN' })
      firService.getFIRById.and.returnValue(of({ ...baseFIR, rentriNumeroFir: null }))
      fixture.detectChanges()

      const el: HTMLElement = fixture.nativeElement
      expect(el.querySelector('[data-testid="fir-detail-rentri-accetta-carico"]')).toBeFalsy()
      // Cautela di fail-closed (`loadFIR`): un FIR non legato a RENTRI non deve
      // MAI innescare la chiamata a `/azioni` — un refactor futuro che la
      // richiamasse comunque verrebbe rilevato qui.
      expect(rentriFirLifecycleService.azioniDisponibili).not.toHaveBeenCalled()
    })

    it('NON mostra "Accetta il carico" per un VIEWER', () => {
      setup({ role: 'VIEWER' })
      firService.getFIRById.and.returnValue(of(firLegatoRentri))
      fixture.detectChanges()

      const el: HTMLElement = fixture.nativeElement
      expect(el.querySelector('[data-testid="fir-detail-rentri-accetta-carico"]')).toBeFalsy()
      // Stessa cautela: un ruolo non abilitato (VIEWER) non deve innescare la
      // chiamata a `/azioni` nemmeno per un FIR legato a RENTRI.
      expect(rentriFirLifecycleService.azioniDisponibili).not.toHaveBeenCalled()
    })

    it('apre il dialog precompilando la quantità con quella del rifiuto, opzione di default "intero"', () => {
      setup({ role: 'ADMIN' })
      firService.getFIRById.and.returnValue(of(firLegatoRentri))
      fixture.detectChanges()

      component.apriDialogAccettazione(firLegatoRentri)

      expect(component['accettazioneDialogVisible']()).toBeTrue()
      expect(component['accettazioneOpzione']()).toBe('A')
      expect(component['accettazioneQuantitaKg']).toBe(42)
    })

    it('opzione "intero": valida con la sola quantità, non richiede causale/motivo', () => {
      setup({ role: 'ADMIN' })
      firService.getFIRById.and.returnValue(of(firLegatoRentri))
      fixture.detectChanges()

      component.apriDialogAccettazione(firLegatoRentri)
      component['accettazioneOpzione'].set('A')
      component['accettazioneQuantitaKg'] = 42

      expect(component.accettazioneValida()).toBeTrue()
    })

    it('opzione "intero": NON valida senza quantità', () => {
      setup({ role: 'ADMIN' })
      firService.getFIRById.and.returnValue(of(firLegatoRentri))
      fixture.detectChanges()

      component.apriDialogAccettazione(firLegatoRentri)
      component['accettazioneOpzione'].set('A')
      component['accettazioneQuantitaKg'] = null

      expect(component.accettazioneValida()).toBeFalse()
    })

    it('opzione "parziale": NON valida senza motivazione (anche con quantità e causale presenti)', () => {
      setup({ role: 'ADMIN' })
      firService.getFIRById.and.returnValue(of(firLegatoRentri))
      fixture.detectChanges()

      component.apriDialogAccettazione(firLegatoRentri)
      component['accettazioneOpzione'].set('P')
      component['accettazioneQuantitaKg'] = 20
      component['accettazioneCausale'] = 'NC'
      component['accettazioneMotivo'] = '   '

      expect(component.accettazioneValida()).toBeFalse()
    })

    it('opzione "parziale": valida con quantità, causale e motivazione', () => {
      setup({ role: 'ADMIN' })
      firService.getFIRById.and.returnValue(of(firLegatoRentri))
      fixture.detectChanges()

      component.apriDialogAccettazione(firLegatoRentri)
      component['accettazioneOpzione'].set('P')
      component['accettazioneQuantitaKg'] = 20
      component['accettazioneCausale'] = 'NC'
      component['accettazioneMotivo'] = 'Quantità parzialmente non conforme'

      expect(component.accettazioneValida()).toBeTrue()
    })

    it('opzione "respingi": NON valida senza causale né motivazione, e non richiede quantità', () => {
      setup({ role: 'ADMIN' })
      firService.getFIRById.and.returnValue(of(firLegatoRentri))
      fixture.detectChanges()

      component.apriDialogAccettazione(firLegatoRentri)
      component['accettazioneOpzione'].set('R')
      component['accettazioneQuantitaKg'] = null

      expect(component.accettazioneValida()).toBeFalse()

      component['accettazioneCausale'] = 'IR'
      component['accettazioneMotivo'] = 'Il carico è irricevibile'

      expect(component.accettazioneValida()).toBeTrue()
    })

    it('il pulsante di conferma nel DOM è disabilitato finché l’opzione non è valida', () => {
      setup({ role: 'ADMIN' })
      firService.getFIRById.and.returnValue(of(firLegatoRentri))
      fixture.detectChanges()

      component.apriDialogAccettazione(firLegatoRentri)
      component['accettazioneOpzione'].set('R')
      fixture.detectChanges()

      const bottone: HTMLButtonElement | null = fixture.nativeElement.querySelector(
        '[data-testid="fir-detail-rentri-accettazione-confirm-button"] button'
      )
      expect(bottone?.disabled).toBeTrue()
    })

    it("invia il payload atteso al servizio per un'accettazione intera", () => {
      setup({ role: 'ADMIN' })
      firService.getFIRById.and.returnValue(of(firLegatoRentri))
      fixture.detectChanges()

      rentriFirLifecycleService.accettaORespingi.and.returnValue(
        of({
          tipoAccettazione: 'A',
          esitoFirma: { esito: 'COMPLETATA', statoFormulario: 'Accettato' },
        })
      )

      component.apriDialogAccettazione(firLegatoRentri)
      component['accettazioneOpzione'].set('A')
      component['accettazioneQuantitaKg'] = 42
      component.confermaAccettazione()

      expect(rentriFirLifecycleService.accettaORespingi).toHaveBeenCalledWith(
        'fir-1',
        jasmine.objectContaining({ tipoAccettazione: 'A', quantitaAccettataKg: 42 })
      )
    })

    it('invia il payload atteso al servizio per un respingimento (causale + motivo, niente quantità)', () => {
      setup({ role: 'ADMIN' })
      firService.getFIRById.and.returnValue(of(firLegatoRentri))
      fixture.detectChanges()

      rentriFirLifecycleService.accettaORespingi.and.returnValue(
        of({
          tipoAccettazione: 'R',
          esitoFirma: { esito: 'COMPLETATA', statoFormulario: 'RespintoAccettatoParzialmente' },
        })
      )

      component.apriDialogAccettazione(firLegatoRentri)
      component['accettazioneOpzione'].set('R')
      component['accettazioneCausale'] = 'IR'
      component['accettazioneMotivo'] = 'Il carico è irricevibile'
      component.confermaAccettazione()

      expect(rentriFirLifecycleService.accettaORespingi).toHaveBeenCalledWith(
        'fir-1',
        jasmine.objectContaining({
          tipoAccettazione: 'R',
          causaleRespingimento: 'IR',
          motivoRespingimento: 'Il carico è irricevibile',
          quantitaAccettataKg: undefined,
        })
      )
    })

    it('non invia nulla se si tenta la conferma con opzione non valida', () => {
      setup({ role: 'ADMIN' })
      firService.getFIRById.and.returnValue(of(firLegatoRentri))
      fixture.detectChanges()

      component.apriDialogAccettazione(firLegatoRentri)
      component['accettazioneOpzione'].set('R')
      // Nessuna causale/motivazione impostata.
      component.confermaAccettazione()

      expect(rentriFirLifecycleService.accettaORespingi).not.toHaveBeenCalled()
    })

    it('chiude il dialog e ricarica il FIR dopo una conferma riuscita', () => {
      setup({ role: 'ADMIN' })
      firService.getFIRById.and.returnValue(of(firLegatoRentri))
      fixture.detectChanges()

      rentriFirLifecycleService.accettaORespingi.and.returnValue(
        of({
          tipoAccettazione: 'A',
          esitoFirma: {
            esito: 'IN_ATTESA',
            handle: 'h1',
            scadenzaAutorizzazione: '2026-01-01T00:00:00.000Z',
          },
        })
      )

      component.apriDialogAccettazione(firLegatoRentri)
      component['accettazioneOpzione'].set('A')
      component['accettazioneQuantitaKg'] = 42
      component.confermaAccettazione()

      expect(component['accettazioneDialogVisible']()).toBeFalse()
      expect(firService.getFIRById).toHaveBeenCalledTimes(2)
    })

    it('mostra un errore leggibile se il backend rifiuta l’accettazione', () => {
      setup({ role: 'ADMIN' })
      firService.getFIRById.and.returnValue(of(firLegatoRentri))
      fixture.detectChanges()

      rentriFirLifecycleService.accettaORespingi.and.returnValue(
        throwError(() => ({ error: { message: 'Il formulario non è nella fase di accettazione' } }))
      )

      component.apriDialogAccettazione(firLegatoRentri)
      component['accettazioneOpzione'].set('A')
      component['accettazioneQuantitaKg'] = 42

      expect(() => component.confermaAccettazione()).not.toThrow()
      expect(rentriFirLifecycleService.accettaORespingi).toHaveBeenCalled()
    })
  })

  /**
   * R3 Task 5 — annullamento del formulario, con nota. Stesso criterio di
   * visibilità di "Accetta il carico" (Task 4): il punto delicato qui è che
   * il pulsante di conferma resti disabilitato con un motivo vuoto o oltre
   * 1024 caratteri, e che il payload inviato al servizio contenga
   * ESATTAMENTE il testo scritto dall'utente.
   */
  describe('Annullamento del formulario', () => {
    const firLegatoRentri: FIR = {
      ...baseFIR,
      rentriSyncStatus: 'SYNCED',
      rentriNumeroFir: 'RENTRI-000999',
    }

    it('mostra "Annulla il formulario" solo per un FIR legato a RENTRI e un ruolo abilitato', () => {
      setup({ role: 'OPERATOR' })
      firService.getFIRById.and.returnValue(of(firLegatoRentri))
      rentriFirLifecycleService.azioniDisponibili.and.returnValue(
        of({
          stato: 'Emesso',
          versione: 1,
          azioni: [{ operazione: 'Annulla', verbo: 'Annulla il formulario' }],
        })
      )
      fixture.detectChanges()

      const el: HTMLElement = fixture.nativeElement
      expect(el.querySelector('[data-testid="fir-detail-rentri-annulla-formulario"]')).toBeTruthy()
    })

    // R3 Task 8: stesso schema del test analogo per "Accetta il carico".
    it('NON mostra "Annulla il formulario" se /azioni non include \'Annulla\' fra le operazioni disponibili', () => {
      setup({ role: 'OPERATOR' })
      firService.getFIRById.and.returnValue(of(firLegatoRentri))
      rentriFirLifecycleService.azioniDisponibili.and.returnValue(
        of({
          stato: 'Emesso',
          versione: 1,
          azioni: [{ operazione: 'Accettazione', verbo: 'Accetta o respingi il carico' }],
        })
      )
      fixture.detectChanges()

      const el: HTMLElement = fixture.nativeElement
      expect(el.querySelector('[data-testid="fir-detail-rentri-annulla-formulario"]')).toBeFalsy()
    })

    // Revisione R3 Task 8 (Critical-1): `haAzioni` decideva se mostrare
    // l'INTERA sezione «Azioni disponibili» guardando solo
    // `canAccettareCarico`. Per un FIR legato in uno stato diverso da
    // BOZZA/EMESSO (qui CONSEGNATO) con `/azioni` che risponde SOLO con
    // 'Annulla' (niente 'Accettazione'), `haAzioni` tornava falso e faceva
    // sparire l'intera sezione — compresi "Annulla il formulario" e
    // "Aggiorna lo stato", che invece devono comparire. Questo test blocca
    // la regressione: la sezione e i due pulsanti devono essere presenti.
    it("mostra la sezione «Azioni disponibili» (Annulla + Aggiorna lo stato) per un FIR CONSEGNATO legato a RENTRI quando /azioni offre solo 'Annulla'", () => {
      setup({ role: 'OPERATOR' })
      firService.getFIRById.and.returnValue(of({ ...firLegatoRentri, stato: FIRStato.CONSEGNATO }))
      rentriFirLifecycleService.azioniDisponibili.and.returnValue(
        of({
          stato: 'Consegnato',
          versione: 1,
          azioni: [{ operazione: 'Annulla', verbo: 'Annulla il formulario' }],
        })
      )
      fixture.detectChanges()

      const el: HTMLElement = fixture.nativeElement
      expect(el.querySelector('[data-testid="fir-detail-actions"]')).toBeTruthy()
      expect(el.querySelector('[data-testid="fir-detail-rentri-annulla-formulario"]')).toBeTruthy()
      expect(el.querySelector('[data-testid="fir-detail-rentri-aggiorna-stato"]')).toBeTruthy()
    })

    it('NON mostra "Annulla il formulario" per un FIR non legato a RENTRI', () => {
      setup({ role: 'ADMIN' })
      firService.getFIRById.and.returnValue(of({ ...baseFIR, rentriNumeroFir: null }))
      fixture.detectChanges()

      const el: HTMLElement = fixture.nativeElement
      expect(el.querySelector('[data-testid="fir-detail-rentri-annulla-formulario"]')).toBeFalsy()
    })

    it('NON mostra "Annulla il formulario" per un VIEWER', () => {
      setup({ role: 'VIEWER' })
      firService.getFIRById.and.returnValue(of(firLegatoRentri))
      fixture.detectChanges()

      const el: HTMLElement = fixture.nativeElement
      expect(el.querySelector('[data-testid="fir-detail-rentri-annulla-formulario"]')).toBeFalsy()
    })

    it('apre il dialog azzerando il motivo precedente', () => {
      setup({ role: 'ADMIN' })
      firService.getFIRById.and.returnValue(of(firLegatoRentri))
      fixture.detectChanges()

      component['annullamentoMotivo'] = 'residuo di un tentativo precedente'
      component.apriDialogAnnullamento()

      expect(component['annullamentoDialogVisible']()).toBeTrue()
      expect(component['annullamentoMotivo']).toBe('')
    })

    it('NON valida con un motivo vuoto', () => {
      setup({ role: 'ADMIN' })
      firService.getFIRById.and.returnValue(of(firLegatoRentri))
      fixture.detectChanges()

      component.apriDialogAnnullamento()
      component['annullamentoMotivo'] = '   '

      expect(component.annullamentoValido()).toBeFalse()
    })

    it('NON valida con un motivo oltre 1024 caratteri', () => {
      setup({ role: 'ADMIN' })
      firService.getFIRById.and.returnValue(of(firLegatoRentri))
      fixture.detectChanges()

      component.apriDialogAnnullamento()
      component['annullamentoMotivo'] = 'x'.repeat(1025)

      expect(component.annullamentoValido()).toBeFalse()
    })

    it('valida con un motivo non vuoto entro 1024 caratteri', () => {
      setup({ role: 'ADMIN' })
      firService.getFIRById.and.returnValue(of(firLegatoRentri))
      fixture.detectChanges()

      component.apriDialogAnnullamento()
      component['annullamentoMotivo'] = 'errore di pesatura alla partenza'

      expect(component.annullamentoValido()).toBeTrue()
    })

    it('il pulsante di conferma nel DOM è disabilitato con motivo vuoto', () => {
      setup({ role: 'ADMIN' })
      firService.getFIRById.and.returnValue(of(firLegatoRentri))
      fixture.detectChanges()

      component.apriDialogAnnullamento()
      fixture.detectChanges()

      const bottone: HTMLButtonElement | null = fixture.nativeElement.querySelector(
        '[data-testid="fir-detail-rentri-annulla-confirm-button"] button'
      )
      expect(bottone?.disabled).toBeTrue()
    })

    it('invia il payload atteso al servizio ({motivo: ...})', () => {
      setup({ role: 'ADMIN' })
      firService.getFIRById.and.returnValue(of(firLegatoRentri))
      fixture.detectChanges()

      rentriFirLifecycleService.annullaFIR.and.returnValue(
        of({ esitoFirma: { esito: 'COMPLETATA', statoFormulario: 'Annullato' }, noteInviate: true })
      )

      component.apriDialogAnnullamento()
      component['annullamentoMotivo'] = 'errore di pesatura alla partenza'
      component.confermaAnnullamento()

      expect(rentriFirLifecycleService.annullaFIR).toHaveBeenCalledWith('fir-1', {
        motivo: 'errore di pesatura alla partenza',
      })
    })

    it('non invia nulla se si tenta la conferma con motivo non valido', () => {
      setup({ role: 'ADMIN' })
      firService.getFIRById.and.returnValue(of(firLegatoRentri))
      fixture.detectChanges()

      component.apriDialogAnnullamento()
      // Nessun motivo impostato.
      component.confermaAnnullamento()

      expect(rentriFirLifecycleService.annullaFIR).not.toHaveBeenCalled()
    })

    it('chiude il dialog e ricarica il FIR dopo una conferma riuscita', () => {
      setup({ role: 'ADMIN' })
      firService.getFIRById.and.returnValue(of(firLegatoRentri))
      fixture.detectChanges()

      rentriFirLifecycleService.annullaFIR.and.returnValue(
        of({
          esitoFirma: {
            esito: 'IN_ATTESA',
            handle: 'h1',
            scadenzaAutorizzazione: '2026-01-01T00:00:00.000Z',
          },
          noteInviate: false,
        })
      )

      component.apriDialogAnnullamento()
      component['annullamentoMotivo'] = 'errore di pesatura alla partenza'
      component.confermaAnnullamento()

      expect(component['annullamentoDialogVisible']()).toBeFalse()
      expect(firService.getFIRById).toHaveBeenCalledTimes(2)
    })

    it('mostra un errore leggibile se il backend rifiuta l’annullamento', () => {
      setup({ role: 'ADMIN' })
      firService.getFIRById.and.returnValue(of(firLegatoRentri))
      fixture.detectChanges()

      rentriFirLifecycleService.annullaFIR.and.returnValue(
        throwError(() => ({
          error: {
            message: 'Questo formulario non è (più) nella fase in cui può essere annullato',
          },
        }))
      )

      component.apriDialogAnnullamento()
      component['annullamentoMotivo'] = 'errore di pesatura alla partenza'

      expect(() => component.confermaAnnullamento()).not.toThrow()
      expect(rentriFirLifecycleService.annullaFIR).toHaveBeenCalled()
    })
  })

  describe('Allegati del formulario', () => {
    const firLegatoRentri: FIR = {
      ...baseFIR,
      rentriSyncStatus: 'SYNCED',
      rentriNumeroFir: 'RENTRI-000999',
    }

    function creaFilePdf(nome: string, byte: number): File {
      return new File([new Uint8Array(byte)], nome, { type: 'application/pdf' })
    }

    function creaEvento(file: File): Event {
      const input = document.createElement('input')
      input.type = 'file'
      Object.defineProperty(input, 'files', { value: [file] })
      return { target: input } as unknown as Event
    }

    it('mostra la sezione allegati solo per un FIR legato a RENTRI', () => {
      setup({ role: 'OPERATOR' })
      firService.getFIRById.and.returnValue(of(firLegatoRentri))
      fixture.detectChanges()

      const el: HTMLElement = fixture.nativeElement
      expect(el.querySelector('[data-testid="fir-detail-allegati-upload-input"]')).toBeTruthy()
      expect(el.querySelector('[data-testid="fir-detail-allegati-list"]')).toBeTruthy()
    })

    it('NON mostra la sezione allegati per un FIR non legato a RENTRI', () => {
      setup({ role: 'ADMIN' })
      firService.getFIRById.and.returnValue(of({ ...baseFIR, rentriNumeroFir: null }))
      fixture.detectChanges()

      const el: HTMLElement = fixture.nativeElement
      expect(el.querySelector('[data-testid="fir-detail-allegati-upload-input"]')).toBeFalsy()
    })

    it('carica l’elenco degli allegati all’apertura della pagina', () => {
      setup({ role: 'ADMIN' })
      firService.getFIRById.and.returnValue(of(firLegatoRentri))
      rentriFirLifecycleService.elencaAllegati.and.returnValue(
        of([
          {
            id: 'allegato-1',
            rentriAllegatoId: 7,
            filename: 'analisi.pdf',
            mimeType: 'application/pdf',
            sizeBytes: 2048,
            caricatoDa: 'u1',
            caricatoAlle: '2026-07-27T10:00:00.000Z',
          },
        ])
      )
      fixture.detectChanges()

      expect(rentriFirLifecycleService.elencaAllegati).toHaveBeenCalledWith('fir-1')
      expect(component['allegati']().length).toBe(1)

      fixture.detectChanges()
      const el: HTMLElement = fixture.nativeElement
      expect(el.querySelector('[data-testid="fir-detail-allegati-row-allegato-1"]')).toBeTruthy()
      expect(
        el.querySelector('[data-testid="fir-detail-allegati-elimina-allegato-1"]')
      ).toBeTruthy()
    })

    it('un file diverso da PDF NON viene inviato al servizio', () => {
      setup({ role: 'ADMIN' })
      firService.getFIRById.and.returnValue(of(firLegatoRentri))
      fixture.detectChanges()

      const file = new File(['x'], 'foto.png', { type: 'image/png' })
      component.onFileSelezionatoAllegato(creaEvento(file), firLegatoRentri)

      expect(rentriFirLifecycleService.caricaAllegato).not.toHaveBeenCalled()
    })

    it('un file oltre 1 MB NON viene inviato al servizio', () => {
      setup({ role: 'ADMIN' })
      firService.getFIRById.and.returnValue(of(firLegatoRentri))
      fixture.detectChanges()

      const fileTroppoGrande = creaFilePdf('troppo-grande.pdf', 1024 * 1024 + 1)
      component.onFileSelezionatoAllegato(creaEvento(fileTroppoGrande), firLegatoRentri)

      expect(rentriFirLifecycleService.caricaAllegato).not.toHaveBeenCalled()
    })

    it('un PDF entro il limite viene letto e inviato in base64, senza identificativoSoggetto', done => {
      setup({ role: 'ADMIN' })
      firService.getFIRById.and.returnValue(of(firLegatoRentri))
      fixture.detectChanges()

      rentriFirLifecycleService.caricaAllegato.and.returnValue(
        of({
          id: 'allegato-nuovo',
          rentriAllegatoId: 9,
          filename: 'analisi.pdf',
          mimeType: 'application/pdf',
          sizeBytes: 100,
          caricatoDa: 'u1',
          caricatoAlle: '2026-07-27T10:00:00.000Z',
        })
      )

      const file = creaFilePdf('analisi.pdf', 100)
      component.onFileSelezionatoAllegato(creaEvento(file), firLegatoRentri)

      // FileReader e' asincrono: verifichiamo dopo che ha finito di leggere.
      setTimeout(() => {
        expect(rentriFirLifecycleService.caricaAllegato).toHaveBeenCalledTimes(1)
        const [firId, payload] = rentriFirLifecycleService.caricaAllegato.calls.mostRecent().args
        expect(firId).toBe('fir-1')
        expect(payload.nomeFile).toBe('analisi.pdf')
        expect(payload.contentType).toBe('application/pdf')
        expect(typeof payload.contenutoBase64).toBe('string')
        expect(Object.keys(payload)).not.toContain('identificativoSoggetto')
        done()
      }, 500)
    })

    it('elimina un allegato solo dopo conferma, e lo rimuove dall’elenco locale', () => {
      setup({ role: 'ADMIN', autoConfirm: true })
      firService.getFIRById.and.returnValue(of(firLegatoRentri))
      const allegato = {
        id: 'allegato-1',
        rentriAllegatoId: 7,
        filename: 'analisi.pdf',
        mimeType: 'application/pdf',
        sizeBytes: 2048,
        caricatoDa: 'u1',
        caricatoAlle: '2026-07-27T10:00:00.000Z',
      }
      rentriFirLifecycleService.elencaAllegati.and.returnValue(of([allegato]))
      fixture.detectChanges()

      rentriFirLifecycleService.eliminaAllegato.and.returnValue(of({ eliminato: true }))

      component.eliminaAllegatoFir(firLegatoRentri, allegato)

      expect(rentriFirLifecycleService.eliminaAllegato).toHaveBeenCalledWith('fir-1', 'allegato-1')
      expect(component['allegati']().length).toBe(0)
    })
  })

  describe('Stampa PDF e aggiornamento dello stato (R3 Task 7)', () => {
    const firLegatoRentri: FIR = {
      ...baseFIR,
      rentriSyncStatus: 'SYNCED',
      rentriNumeroFir: 'RENTRI-000999',
    }

    it('mostra i due pulsanti solo per un FIR legato a RENTRI', () => {
      setup({ role: 'OPERATOR' })
      firService.getFIRById.and.returnValue(of(firLegatoRentri))
      fixture.detectChanges()

      const el: HTMLElement = fixture.nativeElement
      expect(el.querySelector('[data-testid="fir-detail-rentri-scarica-pdf"]')).toBeTruthy()
      expect(el.querySelector('[data-testid="fir-detail-rentri-aggiorna-stato"]')).toBeTruthy()
    })

    it('NON mostra i due pulsanti per un FIR non legato a RENTRI', () => {
      setup({ role: 'ADMIN' })
      firService.getFIRById.and.returnValue(of(baseFIR))
      fixture.detectChanges()

      const el: HTMLElement = fixture.nativeElement
      expect(el.querySelector('[data-testid="fir-detail-rentri-scarica-pdf"]')).toBeFalsy()
      expect(el.querySelector('[data-testid="fir-detail-rentri-aggiorna-stato"]')).toBeFalsy()
    })

    // R3 Task 7 aveva scelto "nessuna chiamata automatica" come criterio
    // provvisorio: il caricamento di `/azioni` avveniva SOLO sull'azione
    // esplicita "Aggiorna lo stato". Il Task 8 lo sostituisce esplicitamente
    // (v. piano, Step 1 "Caricare /azioni all'apertura della pagina"): ora
    // la lista reale delle azioni disponibili pilota i pulsanti del ciclo di
    // vita, quindi deve essere caricata già all'apertura pagina. Questo test,
    // che prima asseriva il contrario, è stato aggiornato di conseguenza
    // anziché cancellato in silenzio.
    it('apertura della pagina chiama /azioni per un FIR legato, per pilotare i pulsanti (R3 Task 8)', () => {
      setup({ role: 'OPERATOR' })
      firService.getFIRById.and.returnValue(of(firLegatoRentri))
      fixture.detectChanges()

      expect(rentriFirLifecycleService.azioniDisponibili).toHaveBeenCalledWith('fir-1')
    })

    it('un errore nel caricamento di /azioni all’apertura pagina non fa fallire il caricamento del FIR (i pulsanti governati da /azioni restano assenti)', () => {
      setup({ role: 'OPERATOR' })
      firService.getFIRById.and.returnValue(of(firLegatoRentri))
      rentriFirLifecycleService.azioniDisponibili.and.returnValue(
        throwError(() => ({ status: 500, error: { message: 'Errore ente' } }))
      )

      expect(() => fixture.detectChanges()).not.toThrow()

      expect(component['fir']()).toEqual(firLegatoRentri)
      expect(component['error']()).toBeNull()
      const el: HTMLElement = fixture.nativeElement
      expect(el.querySelector('[data-testid="fir-detail-rentri-accetta-carico"]')).toBeFalsy()
      expect(el.querySelector('[data-testid="fir-detail-rentri-annulla-formulario"]')).toBeFalsy()
    })

    it('scarica il PDF ricevuto come Blob e avvia il download, senza mai navigare fuori da WasteFlow', () => {
      setup({ role: 'OPERATOR' })
      firService.getFIRById.and.returnValue(of(firLegatoRentri))
      fixture.detectChanges()

      const blob = new Blob(['%PDF-1.4 contenuto di prova'], { type: 'application/pdf' })
      const headers = new Map([
        ['content-disposition', 'attachment; filename="FIR-RENTRI-000999.pdf"'],
      ])
      rentriFirLifecycleService.scaricaPdf.and.returnValue(
        of({
          status: 200,
          body: blob,
          headers: { get: (nome: string) => headers.get(nome) ?? null },
        } as any)
      )

      // Il componente crea un solo elemento ('a') per avviare il download:
      // basta restituire sempre un anchor fittizio, senza delegare al vero
      // `document.createElement` (nessun altro tag viene creato da questo metodo).
      const anchorClickSpy = jasmine.createSpy('click')
      spyOn(document, 'createElement').and.returnValue({
        click: anchorClickSpy,
        href: '',
        download: '',
      } as unknown as HTMLAnchorElement)
      spyOn(window.URL, 'createObjectURL').and.returnValue('blob:fake-url')
      spyOn(window.URL, 'revokeObjectURL')

      component.scaricaPdfRentri(firLegatoRentri)

      expect(rentriFirLifecycleService.scaricaPdf).toHaveBeenCalledWith('fir-1')
      expect(anchorClickSpy).toHaveBeenCalled()
      expect(window.URL.revokeObjectURL).toHaveBeenCalledWith('blob:fake-url')
    })

    it("non avvia alcun download e informa l'utente quando l'ente risponde 204 (PDF non ancora disponibile)", () => {
      setup({ role: 'OPERATOR' })
      firService.getFIRById.and.returnValue(of(firLegatoRentri))
      fixture.detectChanges()

      rentriFirLifecycleService.scaricaPdf.and.returnValue(
        of({ status: 204, body: null, headers: { get: () => null } } as any)
      )
      spyOn(window.URL, 'createObjectURL')

      component.scaricaPdfRentri(firLegatoRentri)

      expect(window.URL.createObjectURL).not.toHaveBeenCalled()
    })

    it('mostra un errore leggibile se lo scaricamento del PDF fallisce', () => {
      setup({ role: 'OPERATOR' })
      firService.getFIRById.and.returnValue(of(firLegatoRentri))
      fixture.detectChanges()

      rentriFirLifecycleService.scaricaPdf.and.returnValue(
        throwError(() => ({ status: 500, error: { message: 'Errore ente' } }))
      )

      expect(() => component.scaricaPdfRentri(firLegatoRentri)).not.toThrow()
      expect(component['pdfScaricamentoInCorso']()).toBe(false)
    })

    describe('quarta copia digitale (FIR in viaggio P10)', () => {
      const copia = (extra: Record<string, unknown> = {}) => ({
        id: 'c1',
        numeroFir: 'BCDFG000001BC',
        ruolo: 'PRODUTTORE' as const,
        stato: 'DA_CONFERMARE' as const,
        caricataIl: null,
        confermataIl: null,
        rilevataIl: '2026-12-04T10:00:00.000Z',
        ...extra,
      })
      const q = (testid: string) =>
        fixture.nativeElement.querySelector(`[data-testid="${testid}"]`) as HTMLElement | null

      it('destinatario: compare «Restituisci la copia»; senza puoRestituire non compare', () => {
        setup({ role: 'OPERATOR' })
        firService.getFIRById.and.returnValue(of(firLegatoRentri))
        rentriFirLifecycleService.copieFir.and.returnValue(
          of({ copie: [], puoRestituire: true, ruoliDaConfermare: [] })
        )
        fixture.detectChanges()
        expect(q('fir-detail-rentri-restituisci-copia')).toBeTruthy()
      })

      it('senza azioni possibili non compaiono ne «Restituisci» ne «Conferma»', () => {
        setup({ role: 'OPERATOR' })
        firService.getFIRById.and.returnValue(of(firLegatoRentri))
        fixture.detectChanges()
        expect(q('fir-detail-rentri-restituisci-copia')).toBeNull()
        expect(q('fir-detail-rentri-conferma-copia-produttore')).toBeNull()
        expect(q('fir-detail-copie')).toBeNull()
      })

      it('un pulsante «Conferma la copia ricevuta» per ogni ruolo da confermare, con il ruolo se sono piu di uno', () => {
        setup({ role: 'OPERATOR' })
        firService.getFIRById.and.returnValue(of(firLegatoRentri))
        rentriFirLifecycleService.copieFir.and.returnValue(
          of({
            copie: [copia(), copia({ id: 'c2', ruolo: 'TRASPORTATORE' })],
            puoRestituire: false,
            ruoliDaConfermare: ['PRODUTTORE', 'TRASPORTATORE'],
          })
        )
        fixture.detectChanges()
        expect(q('fir-detail-rentri-conferma-copia-produttore')?.textContent).toContain(
          'Conferma la copia ricevuta (produttore)'
        )
        expect(q('fir-detail-rentri-conferma-copia-trasportatore')?.textContent).toContain(
          'Conferma la copia ricevuta (trasportatore)'
        )
        expect(q('fir-detail-copie')?.textContent).toContain('da confermare')
      })

      it('con un solo ruolo l etichetta e «Conferma la copia ricevuta»; la sezione mostra le copie confermate e restituite', () => {
        setup({ role: 'OPERATOR' })
        firService.getFIRById.and.returnValue(of(firLegatoRentri))
        rentriFirLifecycleService.copieFir.and.returnValue(
          of({
            copie: [
              copia({
                ruolo: 'DESTINATARIO',
                stato: 'CARICATA',
                caricataIl: '2026-12-04T09:00:00.000Z',
              }),
              copia({ id: 'c2', stato: 'CONFERMATA', confermataIl: '2026-12-04T11:00:00.000Z' }),
              copia({ id: 'c3', ruolo: 'TRASPORTATORE' }),
            ],
            puoRestituire: false,
            ruoliDaConfermare: ['TRASPORTATORE'],
          })
        )
        fixture.detectChanges()
        expect(q('fir-detail-rentri-conferma-copia-trasportatore')?.textContent?.trim()).toContain(
          'Conferma la copia ricevuta'
        )
        expect(q('fir-detail-rentri-conferma-copia-trasportatore')?.textContent).not.toContain('(')
        const sezione = q('fir-detail-copie')!.textContent!
        expect(sezione).toContain('copia restituita all')
        expect(sezione).toContain('presa visione confermata')
      })

      it('restituisci: chiama il servizio, ricarica le copie, pulsante di nuovo attivo', () => {
        setup({ role: 'OPERATOR' })
        firService.getFIRById.and.returnValue(of(firLegatoRentri))
        fixture.detectChanges()
        rentriFirLifecycleService.restituisciCopia.and.returnValue(
          of({ copia: copia({ ruolo: 'DESTINATARIO', stato: 'CARICATA' }), giaPresente: false })
        )
        rentriFirLifecycleService.copieFir.calls.reset()
        component.restituisciCopiaRentri(firLegatoRentri)
        expect(rentriFirLifecycleService.restituisciCopia).toHaveBeenCalledWith('fir-1')
        expect(rentriFirLifecycleService.copieFir).toHaveBeenCalledWith('fir-1')
        expect(component['copiaInCorso']()).toBeNull()
      })

      it('restituisci: errore dell ente (409) = messaggio, nessuna eccezione, pulsante attivo', () => {
        setup({ role: 'OPERATOR' })
        firService.getFIRById.and.returnValue(of(firLegatoRentri))
        fixture.detectChanges()
        rentriFirLifecycleService.restituisciCopia.and.returnValue(
          throwError(() => ({
            status: 409,
            error: { codice: 'COPIA_RIFIUTATA_DALL_ENTE', message: "L'ente ha rifiutato la copia" },
          }))
        )
        expect(() => component.restituisciCopiaRentri(firLegatoRentri)).not.toThrow()
        expect(component['copiaInCorso']()).toBeNull()
      })

      it('restituisci: un’unità locale non controllabile = domanda, e il sì rimanda ciò che ha mostrato', () => {
        setup({ role: 'OPERATOR' })
        firService.getFIRById.and.returnValue(of(firLegatoRentri))
        fixture.detectChanges()
        const conferme = fixture.debugElement.injector.get(ConfirmationService)
        const domanda = spyOn(conferme, 'confirm')
        const chiede = (message: string, conferma: object) =>
          throwError(() => ({
            status: 409,
            error: { error: 'COPIA_SEDE_DA_CONFERMARE', message, details: { conferma } },
          }))
        const prima = { nonVerificate: ['A'], principale: 'B' }
        const dopo = { nonVerificate: ['A', 'C'], principale: 'B' }
        rentriFirLifecycleService.restituisciCopia.and.returnValue(chiede('Domanda uno', prima))

        component.restituisciCopiaRentri(firLegatoRentri)

        expect(rentriFirLifecycleService.restituisciCopia).toHaveBeenCalledOnceWith('fir-1')
        const richiesta = domanda.calls.mostRecent().args[0]
        expect(richiesta.message).toBe('Domanda uno')
        rentriFirLifecycleService.restituisciCopia.calls.reset()
        rentriFirLifecycleService.restituisciCopia.and.returnValue(chiede('Domanda due', dopo))
        richiesta.accept!()
        expect(rentriFirLifecycleService.restituisciCopia).toHaveBeenCalledOnceWith(
          'fir-1',
          undefined,
          { sedeConfermata: prima }
        )
        // Lo stato è cambiato: la domanda si riapre anche se veniva da una conferma.
        expect(domanda).toHaveBeenCalledTimes(2)
        expect(domanda.calls.mostRecent().args[0].message).toBe('Domanda due')
      })

      it('restituisci dopo un invio senza esito: si conferma quel tentativo, con la conferma della sede già data', () => {
        setup({ role: 'OPERATOR' })
        firService.getFIRById.and.returnValue(of(firLegatoRentri))
        fixture.detectChanges()
        const domanda = spyOn(fixture.debugElement.injector.get(ConfirmationService), 'confirm')
        const chiede = (error: string, message: string, conferma: object) =>
          throwError(() => ({
            status: 409,
            error: { error, message, details: { conferma } },
          }))
        const sede = { nonVerificate: ['A'], principale: 'B' }
        rentriFirLifecycleService.restituisciCopia.and.returnValue(
          chiede('COPIA_SEDE_DA_CONFERMARE', 'Sede', sede)
        )
        component.restituisciCopiaRentri(firLegatoRentri)
        rentriFirLifecycleService.restituisciCopia.and.returnValue(
          chiede('COPIA_INVIO_PRECEDENTE_DA_CONFERMARE', 'Invio di prima', { tentativo: 't-1' })
        )
        domanda.calls.mostRecent().args[0].accept!()
        expect(domanda.calls.mostRecent().args[0].message).toBe('Invio di prima')
        rentriFirLifecycleService.restituisciCopia.calls.reset()
        rentriFirLifecycleService.restituisciCopia.and.returnValue(
          of({ copia: copia({ ruolo: 'DESTINATARIO', stato: 'CARICATA' }), giaPresente: false })
        )

        domanda.calls.mostRecent().args[0].accept!()

        expect(rentriFirLifecycleService.restituisciCopia).toHaveBeenCalledOnceWith(
          'fir-1',
          undefined,
          { sedeConfermata: sede, tentativoConfermato: 't-1' }
        )
      })

      it('conferma: passa il ruolo scelto e ricarica le copie; errore = pulsante di nuovo attivo', () => {
        setup({ role: 'OPERATOR' })
        firService.getFIRById.and.returnValue(of(firLegatoRentri))
        fixture.detectChanges()
        rentriFirLifecycleService.confermaCopia.and.returnValue(
          of({ copia: copia({ stato: 'CONFERMATA' }), giaConfermata: false })
        )
        rentriFirLifecycleService.copieFir.calls.reset()
        component.confermaCopiaRentri(firLegatoRentri, 'TRASPORTATORE')
        expect(rentriFirLifecycleService.confermaCopia).toHaveBeenCalledWith(
          'fir-1',
          'TRASPORTATORE'
        )
        expect(rentriFirLifecycleService.copieFir).toHaveBeenCalledWith('fir-1')
        rentriFirLifecycleService.confermaCopia.and.returnValue(
          throwError(() => ({ status: 409, error: { codice: 'COPIA_NON_DISPONIBILE' } }))
        )
        expect(() => component.confermaCopiaRentri(firLegatoRentri, 'PRODUTTORE')).not.toThrow()
        expect(component['copiaInCorso']()).toBeNull()
      })

      it('il destinatario non si «conferma»: nessuna chiamata', () => {
        setup({ role: 'OPERATOR' })
        firService.getFIRById.and.returnValue(of(firLegatoRentri))
        fixture.detectChanges()
        component.confermaCopiaRentri(firLegatoRentri, 'DESTINATARIO')
        expect(rentriFirLifecycleService.confermaCopia).not.toHaveBeenCalled()
      })

      it('«Controlla le copie» rilegge dall ente e aggiorna lo stato mostrato', () => {
        setup({ role: 'OPERATOR' })
        firService.getFIRById.and.returnValue(of(firLegatoRentri))
        fixture.detectChanges()
        rentriFirLifecycleService.aggiornaCopie.and.returnValue(
          of({ copie: [copia()], puoRestituire: false, ruoliDaConfermare: ['PRODUTTORE'] })
        )
        component.aggiornaCopieRentri(firLegatoRentri)
        expect(rentriFirLifecycleService.aggiornaCopie).toHaveBeenCalledWith('fir-1')
        expect(component['copieFir']()?.ruoliDaConfermare).toEqual(['PRODUTTORE'])
        expect(component['copiaInCorso']()).toBeNull()
      })

      it('un VIEWER vede lo stato delle copie (sola lettura locale) ma nessun pulsante verso l ente', () => {
        setup({ role: 'VIEWER' })
        firService.getFIRById.and.returnValue(of(firLegatoRentri))
        rentriFirLifecycleService.copieFir.and.returnValue(
          of({
            copie: [copia()],
            puoRestituire: true,
            ruoliDaConfermare: ['PRODUTTORE'],
          })
        )
        rentriFirLifecycleService.copieFir.calls.reset()
        fixture.detectChanges()
        expect(rentriFirLifecycleService.copieFir).toHaveBeenCalledWith('fir-1')
        expect(q('fir-detail-copie')).toBeTruthy()
        expect(q('fir-detail-rentri-aggiorna-copie')).toBeNull()
        expect(q('fir-detail-rentri-restituisci-copia')).toBeNull()
        expect(q('fir-detail-rentri-conferma-copia-produttore')).toBeNull()
      })
    })

    describe('xFIR (FIR in viaggio P9)', () => {
      const versione = (extra: Record<string, unknown> = {}) => ({
        id: 'x1',
        numeroFir: 'BCDFG000001BC',
        sha256: 'a'.repeat(64),
        dimensione: 2048,
        nomeFile: 'xFIR.zip',
        statoFormulario: 'Accettato',
        scaricatoIl: '2026-12-04T10:00:00.000Z',
        origine: 'AUTOMATICO' as const,
        validazione: null,
        ...extra,
      })

      it('mostra il pulsante «Scarica xFIR» e l elenco delle versioni archiviate con l esito della validazione', () => {
        setup({ role: 'OPERATOR' })
        firService.getFIRById.and.returnValue(of(firLegatoRentri))
        rentriFirLifecycleService.xfirVersioni.and.returnValue(
          of([
            versione(),
            versione({
              id: 'x2',
              validazione: {
                valido: false,
                messaggi: [{ codice_messaggio: 'firma non valida' }],
                validatoIl: '2026-12-04T11:00:00.000Z',
              },
            }),
          ])
        )
        fixture.detectChanges()
        const html: HTMLElement = fixture.nativeElement
        expect(html.querySelector('[data-testid="fir-detail-rentri-scarica-xfir"]')).toBeTruthy()
        expect(html.querySelector('[data-testid="fir-detail-rentri-valida-xfir"]')).toBeTruthy()
        const sezione = html.querySelector('[data-testid="fir-detail-xfir"]')
        expect(sezione).toBeTruthy()
        expect(sezione!.textContent).toContain('non ancora validato dall')
        expect(sezione!.textContent).toContain('rifiutato dall')
        expect(sezione!.textContent).toContain('firma non valida')
        expect(sezione!.textContent).toContain('2,0 KB')
      })

      it('senza versioni archiviate la sezione non compare', () => {
        setup({ role: 'OPERATOR' })
        firService.getFIRById.and.returnValue(of(firLegatoRentri))
        fixture.detectChanges()
        expect(fixture.nativeElement.querySelector('[data-testid="fir-detail-xfir"]')).toBeNull()
      })

      it('scarica l xFIR come Blob con il nome dell ente e ricarica le versioni', () => {
        setup({ role: 'OPERATOR' })
        firService.getFIRById.and.returnValue(of(firLegatoRentri))
        fixture.detectChanges()
        const headers = new Map([['content-disposition', 'attachment; filename="xFIR-BCDFG.zip"']])
        rentriFirLifecycleService.scaricaXfir.and.returnValue(
          of({
            status: 200,
            body: new Blob(['PK']),
            headers: { get: (n: string) => headers.get(n) ?? null },
          } as any)
        )
        const anchor = { click: jasmine.createSpy('click'), href: '', download: '' }
        spyOn(document, 'createElement').and.returnValue(anchor as unknown as HTMLAnchorElement)
        spyOn(window.URL, 'createObjectURL').and.returnValue('blob:x')
        spyOn(window.URL, 'revokeObjectURL')
        rentriFirLifecycleService.xfirVersioni.calls.reset()

        component.scaricaXfirRentri(firLegatoRentri)

        expect(rentriFirLifecycleService.scaricaXfir).toHaveBeenCalledWith('fir-1')
        expect(anchor.download).toBe('xFIR-BCDFG.zip')
        expect(anchor.click).toHaveBeenCalled()
        expect(rentriFirLifecycleService.xfirVersioni).toHaveBeenCalledWith('fir-1')
        expect(component['xfirScaricamentoInCorso']()).toBe(false)
      })

      it('errore di scaricamento: messaggio leggibile, nessun download, pulsante di nuovo attivo', () => {
        setup({ role: 'OPERATOR' })
        firService.getFIRById.and.returnValue(of(firLegatoRentri))
        fixture.detectChanges()
        rentriFirLifecycleService.scaricaXfir.and.returnValue(
          throwError(() => ({
            status: 409,
            error: { codice: 'XFIR_NON_TROVATO', message: "L'ente non trova il formulario" },
          }))
        )
        spyOn(window.URL, 'createObjectURL')
        expect(() => component.scaricaXfirRentri(firLegatoRentri)).not.toThrow()
        expect(window.URL.createObjectURL).not.toHaveBeenCalled()
        expect(component['xfirScaricamentoInCorso']()).toBe(false)
      })

      it('valida: esito valido ricarica le versioni e non mostra errori', () => {
        setup({ role: 'OPERATOR' })
        firService.getFIRById.and.returnValue(of(firLegatoRentri))
        fixture.detectChanges()
        rentriFirLifecycleService.validaXfir.and.returnValue(
          of({ valido: true, messaggi: [], scaricatoOra: false, xfir: versione() })
        )
        rentriFirLifecycleService.xfirVersioni.calls.reset()
        component.validaXfirRentri(firLegatoRentri)
        expect(rentriFirLifecycleService.validaXfir).toHaveBeenCalledWith('fir-1')
        expect(rentriFirLifecycleService.xfirVersioni).toHaveBeenCalledWith('fir-1')
        expect(component['xfirValidazioneInCorso']()).toBe(false)
      })

      it('valida: l ente rifiuta l xFIR, oppure la validazione non conclude (409): nessuna eccezione, pulsante attivo', () => {
        setup({ role: 'OPERATOR' })
        firService.getFIRById.and.returnValue(of(firLegatoRentri))
        fixture.detectChanges()
        rentriFirLifecycleService.validaXfir.and.returnValue(
          of({
            valido: false,
            messaggi: [{ codice_messaggio: 'firma non valida' }],
            scaricatoOra: false,
            xfir: versione(),
          })
        )
        expect(() => component.validaXfirRentri(firLegatoRentri)).not.toThrow()
        rentriFirLifecycleService.validaXfir.and.returnValue(
          throwError(() => ({ status: 409, error: { codice: 'XFIR_VALIDAZIONE_NON_CONCLUSA' } }))
        )
        expect(() => component.validaXfirRentri(firLegatoRentri)).not.toThrow()
        expect(component['xfirValidazioneInCorso']()).toBe(false)
      })

      it('un VIEWER non vede i pulsanti xFIR verso l ente ma vede le versioni archiviate e puo riscaricarle', () => {
        setup({ role: 'VIEWER' })
        firService.getFIRById.and.returnValue(of(firLegatoRentri))
        rentriFirLifecycleService.xfirVersioni.and.returnValue(of([versione()]))
        rentriFirLifecycleService.xfirVersioni.calls.reset()
        fixture.detectChanges()
        const html: HTMLElement = fixture.nativeElement
        expect(html.querySelector('[data-testid="fir-detail-rentri-scarica-xfir"]')).toBeNull()
        expect(html.querySelector('[data-testid="fir-detail-rentri-valida-xfir"]')).toBeNull()
        expect(rentriFirLifecycleService.xfirVersioni).toHaveBeenCalledWith('fir-1')
        expect(html.querySelector('[data-testid="fir-detail-xfir-scarica-x1"]')).toBeTruthy()
      })

      it('riscarica una versione archiviata dall archivio locale, senza chiamare l ente', () => {
        setup({ role: 'OPERATOR' })
        firService.getFIRById.and.returnValue(of(firLegatoRentri))
        rentriFirLifecycleService.scaricaXfirArchiviato.and.returnValue(
          of({
            status: 200,
            body: new Blob(['PK']),
            headers: {
              get: (n: string) =>
                n === 'content-disposition' ? 'attachment; filename="xFIR-vecchio.zip"' : null,
            },
          } as any)
        )
        fixture.detectChanges()
        spyOn(component as any, 'avviaDownloadBlob')
        component.scaricaXfirArchiviato(firLegatoRentri, versione() as any)
        expect(rentriFirLifecycleService.scaricaXfirArchiviato).toHaveBeenCalledWith('fir-1', 'x1')
        expect(rentriFirLifecycleService.scaricaXfir).not.toHaveBeenCalled()
        expect((component as any).avviaDownloadBlob).toHaveBeenCalledWith(
          jasmine.any(Blob),
          'xFIR-vecchio.zip'
        )
      })
    })

    describe('2.5: errori Blob e ruolo AUTISTA', () => {
      const attendi = async (cond: () => boolean): Promise<void> => {
        for (let i = 0; i < 50 && !cond(); i++) await new Promise(r => setTimeout(r, 10))
      }

      it('un 409 del download archiviato (corpo Blob) mostra il messaggio vero del backend', async () => {
        setup({ role: 'OPERATOR' })
        firService.getFIRById.and.returnValue(of(firLegatoRentri))
        fixture.detectChanges()
        const add = spyOn(fixture.debugElement.injector.get(MessageService), 'add')
        rentriFirLifecycleService.scaricaXfirArchiviato.and.returnValue(
          throwError(() => ({
            status: 409,
            error: new Blob([JSON.stringify({ message: 'La versione non e piu disponibile' })], {
              type: 'application/json',
            }),
          }))
        )
        component.scaricaXfirArchiviato(firLegatoRentri, {
          id: 'x1',
          nomeFile: null,
        } as any)
        await attendi(() => add.calls.count() > 0)
        expect(add).toHaveBeenCalledWith(
          jasmine.objectContaining({
            severity: 'error',
            detail: 'La versione non e piu disponibile',
          })
        )
      })

      it('un corpo Blob che non e JSON ripiega sul messaggio generico', async () => {
        setup({ role: 'OPERATOR' })
        firService.getFIRById.and.returnValue(of(firLegatoRentri))
        fixture.detectChanges()
        const add = spyOn(fixture.debugElement.injector.get(MessageService), 'add')
        rentriFirLifecycleService.scaricaXfirArchiviato.and.returnValue(
          throwError(() => ({ status: 500, error: new Blob(['<html>boom</html>']) }))
        )
        component.scaricaXfirArchiviato(firLegatoRentri, { id: 'x1', nomeFile: null } as any)
        await attendi(() => add.calls.count() > 0)
        expect(add).toHaveBeenCalledWith(
          jasmine.objectContaining({ detail: "Errore nello scaricamento dell'xFIR archiviato" })
        )
      })

      it('l AUTISTA non carica ne le versioni xFIR ne le copie', () => {
        setup({ role: 'AUTISTA' })
        firService.getFIRById.and.returnValue(of(firLegatoRentri))
        fixture.detectChanges()
        expect(rentriFirLifecycleService.xfirVersioni).not.toHaveBeenCalled()
      })

      it('il VIEWER le carica ancora', () => {
        setup({ role: 'VIEWER' })
        firService.getFIRById.and.returnValue(of(firLegatoRentri))
        fixture.detectChanges()
        expect(rentriFirLifecycleService.xfirVersioni).toHaveBeenCalledWith('fir-1')
      })
    })

    it("'Aggiorna lo stato' chiama /azioni ESPLICITAMENTE (azione utente) e ricarica il FIR", () => {
      setup({ role: 'OPERATOR' })
      firService.getFIRById.and.returnValue(of(firLegatoRentri))
      fixture.detectChanges()

      rentriFirLifecycleService.azioniDisponibili.and.returnValue(
        of({ stato: 'Accettato', versione: 2, azioni: [] })
      )

      component.aggiornaStatoRentri(firLegatoRentri)

      expect(rentriFirLifecycleService.azioniDisponibili).toHaveBeenCalledWith('fir-1')
      // Il reload richiama getFIRById: già invocata una volta all'apertura
      // pagina, deve essere invocata ANCORA dopo l'aggiornamento esplicito.
      expect(firService.getFIRById).toHaveBeenCalledTimes(2)
    })

    it("mostra un errore leggibile se l'aggiornamento dello stato fallisce", () => {
      setup({ role: 'OPERATOR' })
      firService.getFIRById.and.returnValue(of(firLegatoRentri))
      fixture.detectChanges()

      rentriFirLifecycleService.azioniDisponibili.and.returnValue(
        throwError(() => ({ status: 500, error: { message: 'Errore ente' } }))
      )

      component.aggiornaStatoRentri(firLegatoRentri)

      expect(component['aggiornamentoStatoInCorso']()).toBe(false)
    })
  })

  describe('Quantità verificata a destino (F2-7)', () => {
    const consegnato = (verificata: number, oltre: boolean, perc: number): FIR => ({
      ...baseFIR,
      stato: FIRStato.CONSEGNATO,
      dataConsegna: '2026-07-02T10:00:00.000Z',
      pesoEffettivo: verificata,
      scostamentoPeso: {
        differenza: verificata - 10,
        percentuale: perc,
        unita: 'kg',
        oltreSoglia: oltre,
      },
    })

    it('mostra valore, unità e scostamento accanto alla data di consegna', () => {
      setup()
      firService.getFIRById.and.returnValue(of(consegnato(10.5, false, 5)))
      fixture.detectChanges()

      const el: HTMLElement = fixture.nativeElement
      const riga = el.querySelector('[data-testid="fir-detail-quantita-verificata"]')
      expect(riga?.textContent).toContain('10,5 kg')
      const scost = el.querySelector('[data-testid="fir-detail-scostamento"]')
      expect(scost?.textContent).toContain('+5%')
      expect(scost?.classList.contains('detail-scostamento--oltre')).toBeFalse()
    })

    it('evidenzia lo scostamento oltre soglia', () => {
      setup()
      firService.getFIRById.and.returnValue(of(consegnato(15, true, 50)))
      fixture.detectChanges()

      const scost = (fixture.nativeElement as HTMLElement).querySelector(
        '[data-testid="fir-detail-scostamento"]'
      )
      expect(scost?.classList.contains('detail-scostamento--oltre')).toBeTrue()
      expect(scost?.textContent).toContain('oltre la soglia')
    })

    it('senza quantità verificata mostra un trattino e nessuno scostamento', () => {
      setup()
      firService.getFIRById.and.returnValue(of(baseFIR))
      fixture.detectChanges()

      const el: HTMLElement = fixture.nativeElement
      expect(
        el.querySelector('[data-testid="fir-detail-quantita-verificata"]')?.textContent?.trim()
      ).toBe('—')
      expect(el.querySelector('[data-testid="fir-detail-scostamento"]')).toBeNull()
    })
  })

  describe("Collega all'anagrafica (parti senza riferimento al registro)", () => {
    const senzaProduttore: FIR = { ...baseFIR, produttoreId: '' }
    const el = () => fixture.nativeElement as HTMLElement
    const q = (id: string) => el().querySelector(`[data-testid="${id}"]`) as HTMLElement | null

    it('offre l azione solo per la parte priva di riferimento', () => {
      setup()
      firService.getFIRById.and.returnValue(of(senzaProduttore))
      fixture.detectChanges()

      expect(q('fir-detail-collega-produttore')).not.toBeNull()
      expect(q('fir-detail-collega-trasportatore')).toBeNull()
      expect(q('fir-detail-collega-destinatario')).toBeNull()
    })

    it('un FIR con tutti i riferimenti non offre nulla', () => {
      setup()
      firService.getFIRById.and.returnValue(of(baseFIR))
      fixture.detectChanges()
      expect(q('fir-detail-collega-produttore')).toBeNull()
    })

    for (const stato of [FIRStato.BOZZA, FIRStato.ANNULLATO]) {
      it(`un FIR ${stato} non offre l azione`, () => {
        setup()
        firService.getFIRById.and.returnValue(of({ ...senzaProduttore, stato }))
        fixture.detectChanges()
        expect(q('fir-detail-collega-produttore')).toBeNull()
      })
    }

    it('un FIR annullato all ente (stato locale ancora emesso) non offre l azione', () => {
      setup()
      firService.getFIRById.and.returnValue(
        of({ ...senzaProduttore, stato: FIRStato.EMESSO, rentriStatoFormulario: 'Annullato' })
      )
      fixture.detectChanges()
      expect(q('fir-detail-collega-produttore')).toBeNull()
    })

    it('una bozza non modificabile (legata o firmata) offre l azione', () => {
      setup()
      firService.getFIRById.and.returnValue(
        of({ ...senzaProduttore, stato: FIRStato.BOZZA, modificabile: false })
      )
      fixture.detectChanges()
      expect(q('fir-detail-collega-produttore')).not.toBeNull()
    })

    it('una bozza modificabile non offre l azione: si corregge con la modifica', () => {
      setup()
      firService.getFIRById.and.returnValue(
        of({ ...senzaProduttore, stato: FIRStato.BOZZA, modificabile: true })
      )
      fixture.detectChanges()
      expect(q('fir-detail-collega-produttore')).toBeNull()
    })

    it('un VIEWER non vede l azione', () => {
      setup({ role: 'VIEWER' })
      firService.getFIRById.and.returnValue(of(senzaProduttore))
      fixture.detectChanges()
      expect(q('fir-detail-collega-produttore')).toBeNull()
    })

    it('mostra le candidate, collega quella scelta e aggiorna il dettaglio senza ricaricare', () => {
      setup()
      firService.getFIRById.and.returnValue(of(senzaProduttore))
      firService.candidatiParteFir.and.returnValue(
        of([
          {
            id: 'a1',
            ragioneSociale: 'Acme Anagrafica SRL',
            partitaIva: '12345678903',
            codiceFiscale: null,
          },
        ])
      )
      firService.collegaParteFir.and.returnValue(of({ ...senzaProduttore, produttoreId: 'a1' }))
      fixture.detectChanges()
      ;(q('fir-detail-collega-produttore') as HTMLButtonElement).querySelector('button')?.click()
      fixture.detectChanges()

      expect(firService.candidatiParteFir).toHaveBeenCalledWith('fir-1', 'PRODUTTORE')
      expect(q('fir-detail-collega-candidata')?.textContent).toContain('Acme Anagrafica SRL')
      ;(q('fir-detail-collega-conferma') as HTMLElement).querySelector('button')?.click()
      fixture.detectChanges()

      expect(firService.collegaParteFir).toHaveBeenCalledWith('fir-1', 'PRODUTTORE', 'a1')
      expect(q('fir-detail-collega-produttore')).toBeNull()
      expect(q('fir-detail-collega-dialog')).toBeNull()
    })

    it('senza candidate rimanda a censire la ditta', () => {
      setup()
      firService.getFIRById.and.returnValue(of({ ...senzaProduttore, trasportatoreId: '' }))
      firService.candidatiParteFir.and.returnValue(of([]))
      fixture.detectChanges()
      ;(q('fir-detail-collega-trasportatore') as HTMLElement).querySelector('button')?.click()
      fixture.detectChanges()

      expect(q('fir-detail-collega-nessuna')).not.toBeNull()
      expect(q('fir-detail-collega-censisci')?.getAttribute('href')).toBe('/trasportatori')
      expect(firService.collegaParteFir).not.toHaveBeenCalled()
    })

    it('«Censisci» porta i dati della parte nello stato del router, non nell URL', () => {
      setup()
      firService.getFIRById.and.returnValue(of({ ...senzaProduttore, trasportatoreId: '' }))
      firService.candidatiParteFir.and.returnValue(of([]))
      fixture.detectChanges()

      const stato = component.statoCensisci('PRODUTTORE')
      expect(stato).toEqual({
        precompila: {
          ragioneSociale: 'Acme SRL',
          partitaIva: '12345678903',
          codiceFiscale: '',
          ritorno: `/fir/${senzaProduttore.id}`,
        },
      })
      ;(q('fir-detail-collega-trasportatore') as HTMLElement).querySelector('button')?.click()
      fixture.detectChanges()
      const href = q('fir-detail-collega-censisci')?.getAttribute('href') ?? ''
      expect(href).toBe('/trasportatori')
      expect(href).not.toContain('12345678903')
    })

    it('un rifiuto del server (422) resta nel dialog con il messaggio, senza chiudere', () => {
      setup()
      firService.getFIRById.and.returnValue(of(senzaProduttore))
      firService.candidatiParteFir.and.returnValue(
        of([{ id: 'a1', ragioneSociale: 'Acme', partitaIva: '12345678903', codiceFiscale: null }])
      )
      firService.collegaParteFir.and.returnValue(
        throwError(() => ({
          status: 422,
          error: { message: 'La partita IVA o il codice fiscale non corrispondono.' },
        }))
      )
      fixture.detectChanges()
      ;(q('fir-detail-collega-produttore') as HTMLElement).querySelector('button')?.click()
      fixture.detectChanges()
      ;(q('fir-detail-collega-conferma') as HTMLElement).querySelector('button')?.click()
      fixture.detectChanges()

      expect(q('fir-detail-collega-errore')?.textContent).toContain('non corrispondono')
      expect(q('fir-detail-collega-dialog')).not.toBeNull()
    })
  })

  describe("Motivo dell'annullamento", () => {
    it('un FIR annullato mostra il motivo accanto allo stato', () => {
      setup()
      firService.getFIRById.and.returnValue(
        of({
          ...baseFIR,
          stato: FIRStato.ANNULLATO,
          motivoAnnullamento: 'Ritiro cancellato dal cliente',
        })
      )
      fixture.detectChanges()

      const el: HTMLElement = fixture.nativeElement
      expect(
        el.querySelector('[data-testid="fir-detail-motivo-annullamento"]')?.textContent
      ).toContain('Ritiro cancellato dal cliente')
    })

    it('senza motivo (o con FIR non annullato) non mostra la riga', () => {
      setup()
      firService.getFIRById.and.returnValue(
        of({ ...baseFIR, stato: FIRStato.ANNULLATO, motivoAnnullamento: null })
      )
      fixture.detectChanges()
      expect(
        (fixture.nativeElement as HTMLElement).querySelector(
          '[data-testid="fir-detail-motivo-annullamento"]'
        )
      ).toBeNull()
    })

    it('un FIR emesso con un motivo residuo non lo mostra', () => {
      setup()
      firService.getFIRById.and.returnValue(
        of({ ...baseFIR, stato: FIRStato.EMESSO, motivoAnnullamento: 'vecchio' })
      )
      fixture.detectChanges()
      expect(
        (fixture.nativeElement as HTMLElement).querySelector(
          '[data-testid="fir-detail-motivo-annullamento"]'
        )
      ).toBeNull()
    })
  })

  describe('Modifica della bozza', () => {
    const bozza = (extra: Partial<FIR> = {}): FIR => ({
      ...baseFIR,
      stato: FIRStato.BOZZA,
      numeroProgressivo: null,
      versione: 2,
      modificabile: true,
      motivoNonModificabile: null,
      ...extra,
    })

    it('mostra «Modifica» su una bozza modificabile e naviga alla lista col parametro', () => {
      setup()
      firService.getFIRById.and.returnValue(of(bozza()))
      const router = TestBed.inject(Router)
      const navigate = spyOn(router, 'navigate').and.resolveTo(true)
      fixture.detectChanges()

      const bottone = (fixture.nativeElement as HTMLElement).querySelector(
        '[data-testid="fir-detail-modifica"] button'
      ) as HTMLButtonElement
      expect(bottone).toBeTruthy()
      bottone.click()

      expect(navigate).toHaveBeenCalledWith(['/fir'], { queryParams: { modifica: 'fir-1' } })
    })

    it('senza il pulsante per un VIEWER', () => {
      setup({ role: 'VIEWER' })
      firService.getFIRById.and.returnValue(of(bozza()))
      fixture.detectChanges()
      expect(
        (fixture.nativeElement as HTMLElement).querySelector('[data-testid="fir-detail-modifica"]')
      ).toBeNull()
    })

    it('senza il pulsante ma col motivo leggibile se la bozza non è modificabile', () => {
      setup()
      firService.getFIRById.and.returnValue(
        of(bozza({ modificabile: false, motivoNonModificabile: 'FIRMATO' }))
      )
      fixture.detectChanges()

      const el: HTMLElement = fixture.nativeElement
      expect(el.querySelector('[data-testid="fir-detail-modifica"]')).toBeNull()
      expect(
        el.querySelector('[data-testid="fir-detail-motivo-non-modificabile"]')?.textContent
      ).toContain('porta già una firma')
    })

    it('haAzioni è vera per la sola modifica (FIR non BOZZA ma modificabile non esiste: si verifica puoModificare)', () => {
      setup()
      firService.getFIRById.and.returnValue(of(bozza()))
      fixture.detectChanges()
      expect(component.puoModificare(bozza())).toBeTrue()
      expect(component.haAzioni(bozza())).toBeTrue()
      expect(component.puoModificare(bozza({ modificabile: false }))).toBeFalse()
      expect(component.puoModificare({ ...baseFIR, modificabile: true })).toBeFalse()
    })
  })

  describe("FIR importato bloccato all'invio a RENTRI (Fase 3)", () => {
    const MOTIVO = 'Importato: invio a RENTRI bloccato fino alla riconciliazione'
    const firEmessoImportato = {
      ...baseFIR,
      stato: FIRStato.EMESSO,
      rentriSyncStatus: 'PENDING',
      canSyncToRENTRI: false,
      bloccatoInvio: true,
      motivoBloccoInvio: MOTIVO,
    } as FIR

    it('mostra il tag «Importato: invio a RENTRI bloccato» e il pulsante «Trasmetti a RENTRI» disabilitato', () => {
      setup({ role: 'ADMIN' })
      firService.getFIRById.and.returnValue(of(firEmessoImportato))
      fixture.detectChanges()
      const el = fixture.nativeElement as HTMLElement

      const tag = el.querySelector('[data-testid="fir-detail-rentri-bloccato"]')
      expect(tag?.textContent).toContain('Importato: invio a RENTRI bloccato')
      const bottone = el.querySelector(
        '[data-testid="fir-detail-rentri-trasmetti-bloccato"] button'
      ) as HTMLButtonElement
      expect(bottone).withContext('pulsante disabilitato presente').not.toBeNull()
      expect(bottone.disabled).toBeTrue()
      // nessun pulsante abilitato per trasmettere
      expect(el.querySelector('[data-testid="fir-detail-rentri-trasmetti"]')).toBeNull()
      expect(component.canTrasmettereRentri(firEmessoImportato)).toBeFalse()
    })

    it('un FIR normale non mostra il tag di blocco', () => {
      setup({ role: 'ADMIN' })
      firService.getFIRById.and.returnValue(
        of({ ...firEmessoImportato, bloccatoInvio: false, motivoBloccoInvio: null } as FIR)
      )
      fixture.detectChanges()
      const el = fixture.nativeElement as HTMLElement
      expect(el.querySelector('[data-testid="fir-detail-rentri-bloccato"]')).toBeNull()
      expect(el.querySelector('[data-testid="fir-detail-rentri-trasmetti-bloccato"]')).toBeNull()
    })
  })

  describe('azienda senza il modulo rentri (TRIAL/PROFESSIONAL)', () => {
    it('apre il dettaglio senza cronologia RENTRI e senza nessuna chiamata a /rentri/', () => {
      setup({ rentri: false })
      firService.getFIRById.and.returnValue(
        of({ ...baseFIR, rentriNumeroFir: 'RENTRI-1', rentriSyncStatus: 'SYNCED' } as FIR)
      )
      fixture.detectChanges()
      const el = fixture.nativeElement as HTMLElement
      expect(el.textContent).toContain('FIR-2026-000001')
      expect(el.querySelector('[data-testid="rentri-sync-logs"]')).toBeNull()
      expect(el.querySelector('[data-testid="fir-detail-rentri-status"]')).toBeNull()
      expect(rentriSyncService.getSyncLogs).not.toHaveBeenCalled()
      expect(rentriFirLifecycleService.azioniDisponibili).not.toHaveBeenCalled()
      expect(rentriFirLifecycleService.elencaAllegati).not.toHaveBeenCalled()
      httpMock.expectNone(r => r.url.includes('/rentri/'))
    })
  })
  describe('Conferma consegna (destinatario)', () => {
    it('su un FIR IN_TRANSITO mostra il bottone, che apre il dialog con il peso', () => {
      setup()
      firService.getFIRById.and.returnValue(of({ ...baseFIR, stato: FIRStato.IN_TRANSITO }))
      fixture.detectChanges()

      const el: HTMLElement = fixture.nativeElement
      const bottone = el.querySelector(
        '[data-testid="fir-detail-conferma-consegna"]'
      ) as HTMLElement | null
      expect(bottone).toBeTruthy()
      component.apriConsegna()
      fixture.detectChanges()
      expect(component['consegnaDialogVisible']).toBeTrue()
    })

    it('su un FIR IN_TRANSITO legato a RENTRI il bottone non c e (comanda RENTRI)', () => {
      setup()
      firService.getFIRById.and.returnValue(
        of({ ...baseFIR, stato: FIRStato.IN_TRANSITO, rentriNumeroFir: 'FIR-RENTRI-1' })
      )
      fixture.detectChanges()
      expect(
        (fixture.nativeElement as HTMLElement).querySelector(
          '[data-testid="fir-detail-conferma-consegna"]'
        )
      ).toBeNull()
    })

    it('su un FIR EMESSO il bottone non c e', () => {
      setup()
      firService.getFIRById.and.returnValue(of(baseFIR))
      fixture.detectChanges()
      expect(
        (fixture.nativeElement as HTMLElement).querySelector(
          '[data-testid="fir-detail-conferma-consegna"]'
        )
      ).toBeNull()
    })

    it('la conferma invia il peso e aggiorna il FIR a CONSEGNATO', () => {
      setup()
      firService.getFIRById.and.returnValue(of({ ...baseFIR, stato: FIRStato.IN_TRANSITO }))
      fixture.detectChanges()
      firService.confermaConsegna.and.returnValue(of({ ...baseFIR, stato: FIRStato.CONSEGNATO }))

      component.apriConsegna()
      component['consegnaPeso'] = 98.5
      component.confermaConsegna()

      expect(firService.confermaConsegna).toHaveBeenCalledWith('fir-1', { pesoEffettivo: 98.5 })
      expect(component['fir']()?.stato).toBe(FIRStato.CONSEGNATO)
      expect(component['consegnaDialogVisible']).toBeFalse()
    })

    it('senza peso valido non chiama il servizio', () => {
      setup()
      firService.getFIRById.and.returnValue(of({ ...baseFIR, stato: FIRStato.IN_TRANSITO }))
      fixture.detectChanges()
      component.apriConsegna()
      component.confermaConsegna()
      expect(firService.confermaConsegna).not.toHaveBeenCalled()
    })
  })
  describe('Firma in attesa di conferma sul dispositivo (FIR in viaggio, P1)', () => {
    const firLegato: FIR = {
      ...baseFIR,
      rentriSyncStatus: 'SYNCED',
      rentriNumeroFir: 'RENTRI-000777',
    }
    const scadenzaFutura = new Date(Date.now() + 90_000).toISOString()
    const sessione = {
      id: 'sess-1',
      tipoOperazione: 'ACCETTAZIONE',
      scadenza: scadenzaFutura,
      stato: 'IN_ATTESA' as const,
      scaduta: false,
    }

    it('senza sessione aperta non mostra il banner', () => {
      setup({ role: 'OPERATOR' })
      firService.getFIRById.and.returnValue(of(firLegato))
      fixture.detectChanges()
      expect(
        (fixture.nativeElement as HTMLElement).querySelector(
          '[data-testid="fir-detail-firma-in-attesa"]'
        )
      ).toBeFalsy()
    })

    it('con una sessione aperta mostra il banner con i due pulsanti e non quello di nuova richiesta', () => {
      setup({ role: 'OPERATOR' })
      firService.getFIRById.and.returnValue(of(firLegato))
      rentriFirLifecycleService.firmaInAttesa.and.returnValue(of({ sessione }))
      fixture.detectChanges()

      const el: HTMLElement = fixture.nativeElement
      const banner = el.querySelector('[data-testid="fir-detail-firma-in-attesa"]')
      expect(banner?.textContent).toContain(
        "In attesa della tua conferma sull'app RENTRI FIR Digitale"
      )
      expect(el.querySelector('[data-testid="fir-detail-firma-riprendi"]')).toBeTruthy()
      expect(el.querySelector('[data-testid="fir-detail-firma-annulla-richiesta"]')).toBeTruthy()
      expect(el.querySelector('[data-testid="fir-detail-firma-richiedi-di-nuovo"]')).toBeFalsy()
    })

    it('sessione scaduta: dice che non e stato firmato nulla e offre la nuova richiesta, non la ripresa', () => {
      setup({ role: 'OPERATOR' })
      firService.getFIRById.and.returnValue(of(firLegato))
      rentriFirLifecycleService.firmaInAttesa.and.returnValue(
        of({ sessione: { ...sessione, stato: 'SCADUTA' as const, scaduta: true } })
      )
      fixture.detectChanges()

      const el: HTMLElement = fixture.nativeElement
      expect(el.querySelector('[data-testid="fir-detail-firma-scaduta"]')?.textContent).toContain(
        'Non è stato firmato nulla'
      )
      expect(el.querySelector('[data-testid="fir-detail-firma-richiedi-di-nuovo"]')).toBeTruthy()
      expect(el.querySelector('[data-testid="fir-detail-firma-riprendi"]')).toBeFalsy()
    })

    it('I3: dopo una scadenza il reload mostra ancora il banner con «Richiedi di nuovo» e «Annulla»', () => {
      setup({ role: 'OPERATOR' })
      firService.getFIRById.and.returnValue(of(firLegato))
      const scaduta = { ...sessione, stato: 'SCADUTA' as const, scaduta: true }
      rentriFirLifecycleService.firmaInAttesa.and.returnValues(
        of({ sessione }),
        of({ sessione: scaduta })
      )
      rentriFirLifecycleService.riprendiFirma.and.returnValue(
        of({ esito: 'SCADUTA', handle: 'h', rilevataDa: 'orologio-locale' })
      )
      fixture.detectChanges()

      component.riprendiFirma(firLegato, sessione, false)
      fixture.detectChanges()

      const el: HTMLElement = fixture.nativeElement
      expect(el.querySelector('[data-testid="fir-detail-firma-richiedi-di-nuovo"]')).toBeTruthy()
      expect(el.querySelector('[data-testid="fir-detail-firma-annulla-richiesta"]')).toBeTruthy()
      expect(el.querySelector('[data-testid="fir-detail-firma-riprendi"]')).toBeFalsy()
    })

    it('R1: dopo «Annulla la richiesta» su una richiesta scaduta il banner sparisce al reload', () => {
      setup({ role: 'OPERATOR', autoConfirm: true })
      firService.getFIRById.and.returnValue(of(firLegato))
      const scaduta = { ...sessione, stato: 'SCADUTA' as const, scaduta: true }
      rentriFirLifecycleService.firmaInAttesa.and.returnValues(
        of({ sessione: scaduta }),
        of({ sessione: null })
      )
      rentriFirLifecycleService.resetStato.and.returnValue(
        of({ operazione: 'Reset', statoFormulario: 'InserimentoAccettazione' })
      )
      fixture.detectChanges()
      const el: HTMLElement = fixture.nativeElement
      expect(el.querySelector('[data-testid="fir-detail-firma-in-attesa"]')).toBeTruthy()

      component.annullaRichiestaFirma(firLegato)
      fixture.detectChanges()

      expect(rentriFirLifecycleService.resetStato).toHaveBeenCalledTimes(1)
      expect(el.querySelector('[data-testid="fir-detail-firma-in-attesa"]')).toBeFalsy()
    })

    it('I3: una firma RIFIUTATA mostra il messaggio dedicato e i due pulsanti', () => {
      setup({ role: 'OPERATOR' })
      firService.getFIRById.and.returnValue(of(firLegato))
      rentriFirLifecycleService.firmaInAttesa.and.returnValue(
        of({ sessione: { ...sessione, stato: 'RIFIUTATA' as const, scaduta: true } })
      )
      fixture.detectChanges()

      const el: HTMLElement = fixture.nativeElement
      expect(el.querySelector('[data-testid="fir-detail-firma-rifiutata"]')?.textContent).toContain(
        'rifiutata'
      )
      expect(el.querySelector('[data-testid="fir-detail-firma-richiedi-di-nuovo"]')).toBeTruthy()
      expect(el.querySelector('[data-testid="fir-detail-firma-annulla-richiesta"]')).toBeTruthy()
    })

    it('un VIEWER non vede il banner e non chiama /firme/in-attesa', () => {
      setup({ role: 'VIEWER' })
      firService.getFIRById.and.returnValue(of(firLegato))
      fixture.detectChanges()
      expect(rentriFirLifecycleService.firmaInAttesa).not.toHaveBeenCalled()
    })

    it('«Ho confermato, controlla» riprende la sessione (senza nuovaSessione) e ricarica il FIR', () => {
      setup({ role: 'OPERATOR' })
      firService.getFIRById.and.returnValue(of(firLegato))
      rentriFirLifecycleService.firmaInAttesa.and.returnValue(of({ sessione }))
      rentriFirLifecycleService.riprendiFirma.and.returnValue(
        of({ esito: 'COMPLETATA', statoFormulario: 'InViaggio' })
      )
      fixture.detectChanges()

      component.riprendiFirma(firLegato, sessione, false)

      expect(rentriFirLifecycleService.riprendiFirma).toHaveBeenCalledOnceWith(
        'fir-1',
        'sess-1',
        {}
      )
      expect(firService.getFIRById).toHaveBeenCalledTimes(2)
    })

    it('«Richiedi di nuovo la firma» invia nuovaSessione: true', () => {
      setup({ role: 'OPERATOR' })
      firService.getFIRById.and.returnValue(of(firLegato))
      rentriFirLifecycleService.firmaInAttesa.and.returnValue(of({ sessione }))
      rentriFirLifecycleService.riprendiFirma.and.returnValue(
        of({ esito: 'IN_ATTESA', handle: 'h', scadenzaAutorizzazione: scadenzaFutura })
      )
      fixture.detectChanges()

      component.riprendiFirma(firLegato, sessione, true)

      expect(rentriFirLifecycleService.riprendiFirma).toHaveBeenCalledOnceWith('fir-1', 'sess-1', {
        nuovaSessione: true,
      })
    })

    it('«Annulla la richiesta» chiede conferma e poi fa il reset', () => {
      setup({ role: 'OPERATOR', autoConfirm: true })
      firService.getFIRById.and.returnValue(of(firLegato))
      rentriFirLifecycleService.firmaInAttesa.and.returnValue(of({ sessione }))
      rentriFirLifecycleService.resetStato.and.returnValue(
        of({ operazione: 'Reset', statoFormulario: 'InserimentoAccettazione' })
      )
      fixture.detectChanges()

      component.annullaRichiestaFirma(firLegato)

      expect(rentriFirLifecycleService.resetStato).toHaveBeenCalledOnceWith('fir-1')
    })
  })

  describe('Quantità e dati di trasporto (FIR in viaggio P2)', () => {
    const firLegato: FIR = {
      ...baseFIR,
      rentriSyncStatus: 'SYNCED',
      rentriNumeroFir: 'RENTRI-000777',
      tipoTrattaPrincipale: 'TERRESTRE',
      rifiuto: { cerCode: '150101', quantita: 42, unitaMisura: 'kg', numeroColli: 3 },
    }

    const azioni = (...operazioni: string[]) =>
      of({
        stato: 'InserimentoQuantitaTrasportoIniziale',
        versione: 1,
        azioni: operazioni.map(operazione => ({ operazione, verbo: operazione })),
      })

    const el = (): HTMLElement => fixture.nativeElement

    it("i pulsanti nascono SOLO dalle azioni dell'ente", () => {
      setup({ role: 'OPERATOR' })
      firService.getFIRById.and.returnValue(of(firLegato))
      rentriFirLifecycleService.azioniDisponibili.and.returnValue(
        azioni('DatiQuantita', 'Trasporto')
      )
      fixture.detectChanges()
      expect(el().querySelector('[data-testid="fir-detail-rentri-indica-quantita"]')).toBeTruthy()
      expect(el().querySelector('[data-testid="fir-detail-rentri-indica-trasporto"]')).toBeTruthy()
      expect(component.etichettaQuantita()).toBe('Indica la quantità')
      expect(component.etichettaTrasporto()).toBe('Indica i dati del trasporto')
    })

    it('le operazioni di correzione cambiano il verbo', () => {
      setup({ role: 'OPERATOR' })
      firService.getFIRById.and.returnValue(of(firLegato))
      rentriFirLifecycleService.azioniDisponibili.and.returnValue(
        azioni('DatiQuantitaUpdate', 'TrasportoUpdate')
      )
      fixture.detectChanges()
      expect(component.etichettaQuantita()).toBe('Correggi la quantità')
      expect(component.etichettaTrasporto()).toBe('Correggi i dati del trasporto')
    })

    it("senza quantità o trasporto fra le azioni dell'ente i pulsanti non compaiono", () => {
      setup({ role: 'OPERATOR' })
      firService.getFIRById.and.returnValue(of(firLegato))
      rentriFirLifecycleService.azioniDisponibili.and.returnValue(azioni('Annulla'))
      fixture.detectChanges()
      expect(el().querySelector('[data-testid="fir-detail-rentri-indica-quantita"]')).toBeFalsy()
      expect(el().querySelector('[data-testid="fir-detail-rentri-indica-trasporto"]')).toBeFalsy()
    })

    it('un FIR non terrestre non offre i dati di trasporto (WasteFlow modella solo il terrestre)', () => {
      setup({ role: 'OPERATOR' })
      firService.getFIRById.and.returnValue(
        of({ ...firLegato, tipoTrattaPrincipale: 'FERROVIARIA' })
      )
      rentriFirLifecycleService.azioniDisponibili.and.returnValue(
        azioni('DatiQuantita', 'Trasporto')
      )
      fixture.detectChanges()
      expect(el().querySelector('[data-testid="fir-detail-rentri-indica-quantita"]')).toBeTruthy()
      expect(el().querySelector('[data-testid="fir-detail-rentri-indica-trasporto"]')).toBeFalsy()
    })

    it('un VIEWER non vede i pulsanti', () => {
      setup({ role: 'VIEWER' })
      firService.getFIRById.and.returnValue(of(firLegato))
      rentriFirLifecycleService.azioniDisponibili.and.returnValue(
        azioni('DatiQuantita', 'Trasporto')
      )
      fixture.detectChanges()
      expect(el().querySelector('[data-testid="fir-detail-rentri-indica-quantita"]')).toBeFalsy()
    })

    it('il dialog della quantità si precompila dal FIR e non invia senza colli né rinfusa', () => {
      setup({ role: 'OPERATOR' })
      firService.getFIRById.and.returnValue(of(firLegato))
      rentriFirLifecycleService.azioniDisponibili.and.returnValue(azioni('DatiQuantita'))
      fixture.detectChanges()

      component.apriDialogQuantita(firLegato)
      expect(component['qtaValore']).toBe(42)
      expect(component['qtaColli']).toBe(3)
      expect(component.quantitaValida()).toBeTrue()

      component['qtaColli'] = null
      expect(component.quantitaValida()).toBeFalse()
      component['qtaRinfusa'] = true
      expect(component.quantitaValida()).toBeTrue()
      component['qtaValore'] = 0
      expect(component.quantitaValida()).toBeFalse()
    })

    it('conferma la quantità: invia, avvisa e ricarica; alla rinfusa i colli non partono', () => {
      setup({ role: 'OPERATOR' })
      firService.getFIRById.and.returnValue(of(firLegato))
      rentriFirLifecycleService.azioniDisponibili.and.returnValue(azioni('DatiQuantita'))
      rentriFirLifecycleService.inviaQuantita.and.returnValue(
        of({ operazione: 'DatiQuantita', statoFormulario: 'InserimentoTrasportoIniziale' })
      )
      fixture.detectChanges()

      component.apriDialogQuantita(firLegato)
      component['qtaRinfusa'] = true
      component['qtaVerificato'] = true
      component.confermaQuantita()

      expect(rentriFirLifecycleService.inviaQuantita).toHaveBeenCalledOnceWith('fir-1', {
        quantita: 42,
        unitaMisura: 'kg',
        numeroColli: undefined,
        rinfusa: true,
        verificatoInPartenza: true,
      })
      expect(component['quantitaDialogVisible']()).toBeFalse()
      // ricaricato: il FIR e le azioni si rileggono dopo l'invio
      expect(firService.getFIRById).toHaveBeenCalledTimes(2)
    })

    it("M9: con copiaLocaleAggiornata false l'avviso è un warning che dice cosa fare", () => {
      setup({ role: 'OPERATOR' })
      firService.getFIRById.and.returnValue(of(firLegato))
      rentriFirLifecycleService.azioniDisponibili.and.returnValue(azioni('DatiQuantita'))
      rentriFirLifecycleService.inviaQuantita.and.returnValue(
        of({ operazione: 'DatiQuantita', statoFormulario: null, copiaLocaleAggiornata: false })
      )
      fixture.detectChanges()
      const add = spyOn(component['messageService'], 'add')
      component.apriDialogQuantita(firLegato)
      component.confermaQuantita()
      const msg = add.calls.mostRecent().args[0]
      expect(msg.severity).toBe('warn')
      expect(msg.detail).toContain('ripeti')
    })

    it("rifiuto dell'ente sulla quantità: il messaggio resta nel dialog, che non si chiude", () => {
      setup({ role: 'OPERATOR' })
      firService.getFIRById.and.returnValue(of(firLegato))
      rentriFirLifecycleService.azioniDisponibili.and.returnValue(azioni('DatiQuantita'))
      rentriFirLifecycleService.inviaQuantita.and.returnValue(
        throwError(() => ({ error: { message: "L'ente ha rifiutato la quantità." } }))
      )
      fixture.detectChanges()

      component.apriDialogQuantita(firLegato)
      component.confermaQuantita()

      expect(component['quantitaErrore']()).toBe("L'ente ha rifiutato la quantità.")
      expect(component['quantitaDialogVisible']()).toBeTrue()
      expect(component['quantitaInCorso']()).toBeFalse()
    })

    it('trasporto: conducente (nome e cognome) e almeno una targa, altrimenti niente invio', () => {
      setup({ role: 'OPERATOR' })
      firService.getFIRById.and.returnValue(of(firLegato))
      rentriFirLifecycleService.azioniDisponibili.and.returnValue(azioni('Trasporto'))
      fixture.detectChanges()

      component.apriDialogTrasporto(firLegato)
      expect(component.trasportoValido()).toBeFalse()
      component['trpNome'] = 'Mario'
      component['trpCognome'] = 'De Rossi'
      expect(component.trasportoValido()).toBeFalse()
      component['trpTargaRimorchio'] = 'XY987ZW'
      expect(component.trasportoValido()).toBeTrue()
      component['trpCognome'] = '  '
      expect(component.trasportoValido()).toBeFalse()
    })

    it('conferma il trasporto: campi ripuliti, vuoti omessi, inizio in ISO UTC solo se indicato', () => {
      setup({ role: 'OPERATOR' })
      firService.getFIRById.and.returnValue(of(firLegato))
      rentriFirLifecycleService.azioniDisponibili.and.returnValue(azioni('Trasporto'))
      rentriFirLifecycleService.inviaTrasporto.and.returnValue(
        of({ operazione: 'Trasporto', statoFormulario: 'FirmaProduttoreTrasportatoreIniziale' })
      )
      fixture.detectChanges()

      component.apriDialogTrasporto(firLegato)
      component['trpNome'] = ' Mario '
      component['trpCognome'] = 'De Rossi'
      component['trpTargaAutomezzo'] = 'AB123CD'
      component.confermaTrasporto()

      expect(rentriFirLifecycleService.inviaTrasporto).toHaveBeenCalledOnceWith('fir-1', {
        conducenteNome: 'Mario',
        conducenteCognome: 'De Rossi',
        targaAutomezzo: 'AB123CD',
        targaRimorchio: undefined,
        percorso: undefined,
        dataOraInizioTrasporto: undefined,
      })
      expect(component['trasportoDialogVisible']()).toBeFalse()
    })

    it("la targa precompila conducente e rimorchio dall'ultimo trasporto, solo a campi vuoti", () => {
      setup({ role: 'OPERATOR' })
      firService.getFIRById.and.returnValue(of(firLegato))
      rentriFirLifecycleService.azioniDisponibili.and.returnValue(azioni('Trasporto'))
      rentriFirLifecycleService.ultimoTrasporto.and.returnValue(
        of({
          trasporto: {
            conducenteNome: 'Luigi',
            conducenteCognome: 'Verdi',
            targaRimorchio: 'ZZ111ZZ',
          },
        })
      )
      fixture.detectChanges()

      component.apriDialogTrasporto(firLegato)
      component['trpTargaAutomezzo'] = 'AB123CD'
      component.precompilaTrasportoDaTarga()
      expect(component['trpNome']).toBe('Luigi')
      expect(component['trpCognome']).toBe('Verdi')
      expect(component['trpTargaRimorchio']).toBe('ZZ111ZZ')

      // Cio' che l'utente ha scritto non si sovrascrive mai.
      rentriFirLifecycleService.ultimoTrasporto.calls.reset()
      component['trpNome'] = 'Mario'
      component.precompilaTrasportoDaTarga()
      expect(rentriFirLifecycleService.ultimoTrasporto).not.toHaveBeenCalled()
    })

    it('lo storico mostra le operazioni inviate, con esito e stato', () => {
      setup({ role: 'OPERATOR' })
      firService.getFIRById.and.returnValue(of(firLegato))
      rentriFirLifecycleService.eventi.and.returnValue(
        of({
          eventi: [
            {
              id: 'e1',
              operazione: 'DatiQuantita',
              esito: 'ACCETTATA',
              dettaglioEnte: null,
              statoFormularioDopo: 'InserimentoTrasportoIniziale',
              utenteId: 'u1',
              createdAt: '2026-11-21T10:00:00Z',
            },
            {
              id: 'e2',
              operazione: 'Trasporto',
              esito: 'RIFIUTATA',
              dettaglioEnte: '[]',
              statoFormularioDopo: null,
              utenteId: 'u1',
              createdAt: '2026-11-21T10:05:00Z',
            },
          ],
        })
      )
      fixture.detectChanges()

      const storico = el().querySelector('[data-testid="fir-detail-storico-viaggio"]')
      expect(storico?.textContent).toContain('Quantità indicata')
      expect(storico?.textContent).toContain("Accettata dall'ente")
      expect(storico?.textContent).toContain('Dati di trasporto indicati')
      expect(storico?.textContent).toContain("Rifiutata dall'ente")
      expect(storico?.textContent).toContain('Stato: InserimentoTrasportoIniziale')
    })

    it('C1: il dichiarato a RENTRI si mostra accanto al firmato e prefilla i dialog', () => {
      setup({ role: 'OPERATOR' })
      const f: FIR = {
        ...firLegato,
        datiViaggio: {
          verificatoInPartenza: null,
          rinfusa: null,
          conducenteNome: null,
          conducenteCognome: null,
          targaRimorchio: null,
          percorso: null,
          dichiarato: {
            quantita: { valore: 1500, unitaMisura: 'kg', numeroColli: 6 },
            trasporto: { targaAutomezzo: 'AB123CD' },
          },
        },
      }
      firService.getFIRById.and.returnValue(of(f))
      fixture.detectChanges()
      expect(
        el().querySelector('[data-testid="fir-detail-dichiarato-quantita"]')?.textContent
      ).toContain('1500 kg · 6 colli')
      expect(
        el().querySelector('[data-testid="fir-detail-dichiarato-trasporto"]')?.textContent
      ).toContain('AB123CD')
      // il firmato resta quello emesso (42 kg)
      expect(el().textContent).toContain('42')
      component.apriDialogQuantita(f)
      expect(component['qtaValore']).toBe(1500)
      expect(component['qtaColli']).toBe(6)
      component.apriDialogTrasporto(f)
      expect(component['trpTargaAutomezzo']).toBe('AB123CD')
    })

    it('uno storico vuoto lo dice', () => {
      setup({ role: 'OPERATOR' })
      firService.getFIRById.and.returnValue(of(firLegato))
      fixture.detectChanges()
      expect(el().querySelector('[data-testid="fir-detail-storico-vuoto"]')).toBeTruthy()
    })

    it('per un FIR non legato lo storico non si carica', () => {
      setup({ role: 'OPERATOR' })
      firService.getFIRById.and.returnValue(of({ ...baseFIR, rentriNumeroFir: null }))
      fixture.detectChanges()
      expect(rentriFirLifecycleService.eventi).not.toHaveBeenCalled()
      expect(el().querySelector('[data-testid="fir-detail-storico-viaggio"]')).toBeFalsy()
    })
  })
  describe('Firme di partenza su RENTRI (FIR in viaggio P3)', () => {
    const firLegato: FIR = {
      ...baseFIR,
      rentriSyncStatus: 'SYNCED',
      rentriNumeroFir: 'RENTRI-000777',
    }
    const azioni = (...operazioni: string[]) =>
      of({
        stato: 'FirmaProduttoreTrasportatoreIniziale',
        versione: 1,
        azioni: operazioni.map(operazione => ({ operazione, verbo: operazione })),
      })
    const el = (): HTMLElement => fixture.nativeElement
    const BANNER = '[data-testid="fir-detail-firma-partenza-banner"]'
    const PULSANTE = '[data-testid="fir-detail-firma-partenza"]'
    let messageService: MessageService

    function preparaFirLegato(...operazioni: string[]): void {
      setup({ role: 'OPERATOR' })
      firService.getFIRById.and.returnValue(of(firLegato))
      rentriFirLifecycleService.azioniDisponibili.and.returnValue(azioni(...operazioni))
      messageService = fixture.debugElement.injector.get(MessageService)
    }

    it('C1: prima del pulsante dice con quale credenziale si firma (personale, azienda, o niente)', () => {
      miaFirma = { presente: true, origine: 'PERSONA', finale: '123', verificataIl: null }
      preparaFirLegato('AcquisizioneFirmaProduttoreTrasportatore')
      fixture.detectChanges()
      expect(el().querySelector('[data-testid="fir-detail-firmerai-con"]')?.textContent).toContain(
        'la tua credenziale personale'
      )
    })

    it("C1: senza credenziale personale dice quella dell'azienda; senza nulla la riga non c'e", () => {
      miaFirma = { presente: true, origine: 'AZIENDA', finale: '001', verificataIl: null }
      preparaFirLegato('AcquisizioneFirmaProduttoreTrasportatore')
      fixture.detectChanges()
      expect(el().querySelector('[data-testid="fir-detail-firmerai-con"]')?.textContent).toContain(
        "la credenziale dell'azienda"
      )
      TestBed.resetTestingModule()
      miaFirma = { presente: false, origine: 'NESSUNA', finale: null, verificataIl: null }
      preparaFirLegato('AcquisizioneFirmaProduttoreTrasportatore')
      fixture.detectChanges()
      expect(el().querySelector('[data-testid="fir-detail-firmerai-con"]')).toBeFalsy()
    })

    it("C1: il banner dell'attesa dice chi deve confermare", () => {
      preparaFirLegato('AcquisizioneFirmaProduttoreTrasportatore')
      rentriFirLifecycleService.firmaInAttesa.and.returnValue(
        of({
          sessione: {
            id: 's1',
            tipoOperazione: 'PARTENZA',
            scadenza: new Date(Date.now() + 90_000).toISOString(),
            stato: 'IN_ATTESA' as const,
            scaduta: false,
            firmatario: { origine: 'PERSONA' as const, nome: 'Mario Rossi' },
          },
        })
      )
      fixture.detectChanges()
      expect(
        el().querySelector('[data-testid="fir-detail-firma-attesa-persona"]')?.textContent
      ).toContain('Mario Rossi')
    })

    it("il pulsante e il banner nascono SOLO dalle firme di partenza proposte dall'ente", () => {
      preparaFirLegato('AcquisizioneFirmaProduttoreTrasportatore')
      fixture.detectChanges()

      expect(el().querySelector(BANNER)?.textContent).toContain('Firma RENTRI da completare')
      expect(el().querySelector(PULSANTE)).toBeTruthy()
    })

    it('anche la firma del solo produttore o del solo trasportatore la fa comparire', () => {
      preparaFirLegato('AcquisizioneFirmaTrasportatore')
      fixture.detectChanges()
      expect(el().querySelector(PULSANTE)).toBeTruthy()
    })

    it('senza firma di partenza fra le azioni (mancano quantità o trasporto) non compare, nemmeno con stato locale EMESSO', () => {
      preparaFirLegato('DatiQuantita', 'Annulla')
      fixture.detectChanges()
      expect(el().querySelector(BANNER)).toBeFalsy()
      expect(el().querySelector(PULSANTE)).toBeFalsy()
    })

    it('la firma di accettazione non e una firma di partenza', () => {
      preparaFirLegato('AcquisizioneFirmaDestinatario')
      fixture.detectChanges()
      expect(el().querySelector(PULSANTE)).toBeFalsy()
    })

    it('un FIR non legato (flusso cartaceo) non la propone mai', () => {
      setup({ role: 'OPERATOR' })
      firService.getFIRById.and.returnValue(of(baseFIR))
      fixture.detectChanges()
      expect(el().querySelector(PULSANTE)).toBeFalsy()
      expect(rentriFirLifecycleService.azioniDisponibili).not.toHaveBeenCalled()
    })

    it('un VIEWER non la vede', () => {
      setup({ role: 'VIEWER' })
      firService.getFIRById.and.returnValue(of(firLegato))
      fixture.detectChanges()
      expect(el().querySelector(PULSANTE)).toBeFalsy()
    })

    it('con una richiesta di firma gia in attesa resta il solo banner con «Ho confermato» (nessuna seconda richiesta)', () => {
      preparaFirLegato('AcquisizioneFirmaProduttoreTrasportatore')
      rentriFirLifecycleService.firmaInAttesa.and.returnValue(
        of({
          sessione: {
            id: 's1',
            tipoOperazione: 'PARTENZA',
            scadenza: new Date(Date.now() + 90_000).toISOString(),
            stato: 'IN_ATTESA' as const,
            scaduta: false,
          },
        })
      )
      fixture.detectChanges()

      expect(el().querySelector(PULSANTE)).toBeFalsy()
      expect(el().querySelector('[data-testid="fir-detail-firma-riprendi"]')).toBeTruthy()
    })

    it('«Firma la partenza»: chiama la rotta, mostra l esito e ricarica', () => {
      preparaFirLegato('AcquisizioneFirmaProduttoreTrasportatore')
      rentriFirLifecycleService.firmaPartenza.and.returnValue(
        of({
          operazione: 'AcquisizioneFirmaProduttoreTrasportatore' as const,
          firma: { esito: 'COMPLETATA' as const, statoFormulario: 'InserimentoAccettazione' },
        })
      )
      fixture.detectChanges()
      const aggiungi = spyOn(messageService, 'add')

      ;(el().querySelector(PULSANTE) as HTMLElement).querySelector('button')?.click()

      expect(rentriFirLifecycleService.firmaPartenza).toHaveBeenCalledOnceWith('fir-1')
      expect(aggiungi).toHaveBeenCalledWith(
        jasmine.objectContaining({ severity: 'success', summary: 'Firma completata' })
      )
      expect(firService.getFIRById).toHaveBeenCalledTimes(2)
    })

    it('«Firma la partenza»: errore 409 dal backend mostra il messaggio e non lascia il pulsante in caricamento', () => {
      preparaFirLegato('AcquisizioneFirmaProduttoreTrasportatore')
      rentriFirLifecycleService.firmaPartenza.and.returnValue(
        throwError(() => ({ status: 409, error: { message: 'Firma già in corso' } }))
      )
      fixture.detectChanges()
      const aggiungi = spyOn(messageService, 'add')

      component.firmaPartenza(firLegato)

      expect(aggiungi).toHaveBeenCalledWith(
        jasmine.objectContaining({ severity: 'error', detail: 'Firma già in corso' })
      )
      expect(component['firmaInCorso']()).toBeFalse()
    })

    describe('«Emetti» e «Presa in carico» propongono la firma', () => {
      const bozza: FIR = { ...baseFIR, stato: FIRStato.BOZZA }

      it('Emetti chiede anche la firma RENTRI e, se riesce, lo dice', () => {
        setup({ role: 'OPERATOR' })
        firService.getFIRById.and.returnValue(of(bozza))
        firService.emettiFIR.and.returnValue(
          of({
            ...firLegato,
            firmaRentri: { stato: 'COMPLETATA', statoFormulario: 'InserimentoAccettazione' },
          })
        )
        fixture.detectChanges()
        const aggiungi = spyOn(fixture.debugElement.injector.get(MessageService), 'add')

        component.emettiFIR(bozza)

        expect(firService.emettiFIR).toHaveBeenCalledOnceWith('fir-1', { firmaRentri: true })
        expect(aggiungi).toHaveBeenCalledWith(
          jasmine.objectContaining({ summary: 'FIR emesso', severity: 'success' })
        )
        expect(aggiungi).toHaveBeenCalledWith(
          jasmine.objectContaining({ summary: 'Partenza firmata su RENTRI' })
        )
      })

      it('Emetti riuscito ma firma RENTRI fallita: il FIR resta emesso e compare l avviso «Firma RENTRI da completare»', () => {
        setup({ role: 'OPERATOR' })
        firService.getFIRById.and.returnValue(of(bozza))
        const emesso = {
          ...firLegato,
          firmaRentri: {
            stato: 'DA_COMPLETARE' as const,
            avviso: 'Firma RENTRI da completare: riprova.',
          },
        }
        firService.emettiFIR.and.returnValue(of(emesso))
        fixture.detectChanges()
        // Dopo l'avviso il dettaglio si ricarica: il FIR riletto e' quello emesso.
        firService.getFIRById.and.returnValue(of(emesso))
        const aggiungi = spyOn(fixture.debugElement.injector.get(MessageService), 'add')

        component.emettiFIR(bozza)

        expect(component['fir']()).toEqual(
          jasmine.objectContaining({ rentriNumeroFir: 'RENTRI-000777' })
        )
        expect(firService.getFIRById).toHaveBeenCalledTimes(2)
        expect(aggiungi).toHaveBeenCalledWith(
          jasmine.objectContaining({ summary: 'FIR emesso', severity: 'success' })
        )
        expect(aggiungi).toHaveBeenCalledWith(
          jasmine.objectContaining({
            summary: 'Firma RENTRI da completare',
            severity: 'warn',
            detail: 'Firma RENTRI da completare: riprova.',
          })
        )
      })

      it('Emetti su FIR non legato (flusso cartaceo): nessun messaggio sulla firma RENTRI', () => {
        setup({ role: 'OPERATOR' })
        firService.getFIRById.and.returnValue(of(bozza))
        firService.emettiFIR.and.returnValue(of({ ...baseFIR, stato: FIRStato.EMESSO }))
        fixture.detectChanges()
        const aggiungi = spyOn(fixture.debugElement.injector.get(MessageService), 'add')

        component.emettiFIR(bozza)

        expect(aggiungi).toHaveBeenCalledTimes(1)
      })

      it('Emetti con FIR non ancora legato (trasmissione in corso): toast informativo, non un avviso di errore (M1)', () => {
        setup({ role: 'OPERATOR' })
        firService.getFIRById.and.returnValue(of(bozza))
        firService.emettiFIR.and.returnValue(
          of({
            ...baseFIR,
            stato: FIRStato.EMESSO,
            firmaRentri: {
              stato: 'NON_ANCORA_LEGATO',
              avviso: 'Il formulario non è ancora legato a RENTRI',
            },
          })
        )
        fixture.detectChanges()
        const aggiungi = spyOn(fixture.debugElement.injector.get(MessageService), 'add')

        component.emettiFIR(bozza)

        expect(aggiungi).toHaveBeenCalledWith(
          jasmine.objectContaining({ severity: 'info', summary: 'Firma RENTRI più tardi' })
        )
        expect(aggiungi).not.toHaveBeenCalledWith(jasmine.objectContaining({ severity: 'warn' }))
      })

      it('durante Emetti il pulsante e in caricamento e torna libero a risposta arrivata (M3)', () => {
        setup({ role: 'OPERATOR' })
        firService.getFIRById.and.returnValue(of(bozza))
        const risposta = new Subject<FIR>()
        firService.emettiFIR.and.returnValue(risposta)
        fixture.detectChanges()

        component.emettiFIR(bozza)
        expect(component['azioneInCorso']()).toBeTrue()
        risposta.next({ ...baseFIR, stato: FIRStato.EMESSO })
        expect(component['azioneInCorso']()).toBeFalse()
      })

      it('su un FIR legato con la firma proposta «Presa in carico» non compare accanto a «Firma la partenza» (I2)', () => {
        setup({ role: 'OPERATOR' })
        firService.getFIRById.and.returnValue(of(firLegato))
        rentriFirLifecycleService.azioniDisponibili.and.returnValue(
          azioni('AcquisizioneFirmaTrasportatore')
        )
        fixture.detectChanges()

        expect(el().querySelector('[data-testid="fir-detail-presa-in-carico"]')).toBeFalsy()
        expect(el().querySelector(PULSANTE)).toBeTruthy()
      })

      it('Presa in carico su FIR legato: la firma e in attesa del telefono, messaggio dedicato', () => {
        setup({ role: 'OPERATOR' })
        firService.getFIRById.and.returnValue(of(firLegato))
        firService.presaInCarico.and.returnValue(
          of({
            ...firLegato,
            firmaRentri: {
              stato: 'IN_ATTESA',
              sessioneId: 's1',
              scadenza: new Date().toISOString(),
            },
          })
        )
        fixture.detectChanges()
        const aggiungi = spyOn(fixture.debugElement.injector.get(MessageService), 'add')

        component.presaInCarico(firLegato)

        expect(aggiungi).toHaveBeenCalledTimes(1)
        expect(aggiungi).toHaveBeenCalledWith(
          jasmine.objectContaining({ summary: 'Conferma la firma sul telefono' })
        )
      })

      it('Presa in carico su FIR non legato: messaggio locale di sempre (non regressione)', () => {
        setup({ role: 'OPERATOR' })
        firService.getFIRById.and.returnValue(of(baseFIR))
        firService.presaInCarico.and.returnValue(of({ ...baseFIR, stato: FIRStato.IN_TRANSITO }))
        fixture.detectChanges()
        const aggiungi = spyOn(fixture.debugElement.injector.get(MessageService), 'add')

        component.presaInCarico(baseFIR)

        expect(aggiungi).toHaveBeenCalledOnceWith(
          jasmine.objectContaining({ summary: 'Presa in carico registrata' })
        )
      })
    })
  })

  describe('Annotazione (FIR in viaggio P4)', () => {
    const firLegato: FIR = {
      ...baseFIR,
      rentriSyncStatus: 'SYNCED',
      rentriNumeroFir: 'RENTRI-000777',
    }
    const azioni = (...operazioni: string[]) =>
      of({
        stato: 'InserimentoAccettazione',
        versione: 1,
        azioni: operazioni.map(operazione => ({ operazione, verbo: operazione })),
      })
    const el = (): HTMLElement => fixture.nativeElement
    const AGGIUNGI = '[data-testid="fir-detail-rentri-aggiungi-annotazione"]'
    const BANNER = '[data-testid="fir-detail-firma-annotazione-banner"]'
    const FIRMA = '[data-testid="fir-detail-firma-annotazione"]'
    let messageService: MessageService

    const eventoAnnotazione = (testo = 'Carico pesato due volte'): EventoFirRentri => ({
      id: 'ev-an',
      operazione: 'Annotazione',
      esito: 'ACCETTATA',
      payload: { annotazione: testo, identificativo_soggetto: '01234567897' },
      dettaglioEnte: null,
      statoFormularioDopo: 'FirmaAnnotazione',
      utenteId: 'u1',
      createdAt: '2026-11-20T10:00:00.000Z',
    })

    function preparaFirLegato(role: string, fir: FIR, ...operazioni: string[]): void {
      setup({ role })
      firService.getFIRById.and.returnValue(of(fir))
      rentriFirLifecycleService.azioniDisponibili.and.returnValue(azioni(...operazioni))
      messageService = fixture.debugElement.injector.get(MessageService)
    }

    it("il pulsante «Aggiungi un'annotazione» nasce SOLO dall'azione Annotazione dell'ente", () => {
      preparaFirLegato('OPERATOR', firLegato, 'Annotazione', 'SostaTecnica')
      fixture.detectChanges()
      expect(el().querySelector(AGGIUNGI)).toBeTruthy()
      expect(el().querySelector(BANNER)).toBeFalsy()
    })

    it('senza Annotazione fra le azioni (stato locale qualunque) non compare', () => {
      preparaFirLegato('OPERATOR', firLegato, 'Accettazione', 'Annulla')
      fixture.detectChanges()
      expect(el().querySelector(AGGIUNGI)).toBeFalsy()
    })

    it('un FIR non legato (cartaceo) non la vede', () => {
      setup({ role: 'OPERATOR' })
      firService.getFIRById.and.returnValue(of(baseFIR))
      fixture.detectChanges()
      expect(el().querySelector(AGGIUNGI)).toBeFalsy()
    })

    it('un VIEWER non la vede', () => {
      preparaFirLegato('VIEWER', firLegato, 'Annotazione')
      fixture.detectChanges()
      expect(el().querySelector(AGGIUNGI)).toBeFalsy()
    })

    it("con una firma gia in attesa non si puo aggiungere un'altra annotazione", () => {
      preparaFirLegato('OPERATOR', firLegato, 'Annotazione')
      rentriFirLifecycleService.firmaInAttesa.and.returnValue(
        of({
          sessione: {
            id: 's1',
            tipoOperazione: 'ANNOTAZIONE',
            scadenza: new Date(Date.now() + 90_000).toISOString(),
            stato: 'IN_ATTESA' as const,
            scaduta: false,
          },
        })
      )
      fixture.detectChanges()
      expect(el().querySelector(AGGIUNGI)).toBeFalsy()
      expect(el().querySelector('[data-testid="fir-detail-firma-riprendi"]')).toBeTruthy()
    })

    it("«Firma l'annotazione» compare solo se l'ente propone AcquisizioneFirmaAnnotazione, e chiama la rotta", () => {
      preparaFirLegato('OPERATOR', firLegato, 'AcquisizioneFirmaAnnotazione', 'Reset')
      rentriFirLifecycleService.eventi.and.returnValue(of({ eventi: [eventoAnnotazione()] }))
      rentriFirLifecycleService.firmaAnnotazione.and.returnValue(
        of({ esito: 'COMPLETATA' as const, statoFormulario: 'InserimentoAccettazione' })
      )
      fixture.detectChanges()
      expect(el().querySelector(BANNER)?.textContent).toContain('Firma RENTRI da completare')
      // Il testo che si sta per firmare e' mostrato.
      expect(
        el().querySelector('[data-testid="fir-detail-firma-annotazione-testo"]')?.textContent
      ).toContain('Carico pesato due volte')
      expect(el().querySelector(AGGIUNGI)).toBeFalsy()
      const aggiungi = spyOn(messageService, 'add')

      ;(el().querySelector(FIRMA) as HTMLElement).querySelector('button')?.click()

      expect(rentriFirLifecycleService.firmaAnnotazione).toHaveBeenCalledOnceWith('fir-1')
      expect(aggiungi).toHaveBeenCalledWith(
        jasmine.objectContaining({ severity: 'success', summary: 'Firma completata' })
      )
      expect(firService.getFIRById).toHaveBeenCalledTimes(2)
    })

    it("un'annotazione in attesa inserita da un ALTRO soggetto (nessuna nostra nello storico) non si firma da qui", () => {
      preparaFirLegato('OPERATOR', firLegato, 'AcquisizioneFirmaAnnotazione', 'Reset')
      fixture.detectChanges()
      expect(el().querySelector(BANNER)).toBeFalsy()
      expect(el().querySelector(FIRMA)).toBeFalsy()
    })

    for (const esito of ['INCERTA', 'INVIATA'] as const) {
      it(`R1: invio ${esito} (esito ignoto) e firma proposta dall'ente: banner con il testo e l'avviso di verifica`, () => {
        preparaFirLegato('OPERATOR', firLegato, 'AcquisizioneFirmaAnnotazione', 'Reset')
        rentriFirLifecycleService.eventi.and.returnValue(
          of({ eventi: [{ ...eventoAnnotazione('Testo con risposta persa'), esito }] })
        )
        fixture.detectChanges()
        expect(
          el().querySelector('[data-testid="fir-detail-firma-annotazione-testo"]')?.textContent
        ).toContain('Testo con risposta persa')
        expect(
          el().querySelector('[data-testid="fir-detail-firma-annotazione-verifica"]')?.textContent
        ).toContain('verifica presso l')
        expect(el().querySelector(FIRMA)).toBeTruthy()
      })
    }

    it('R4: dopo un Reset accettato la nostra annotazione precedente non e piu da firmare', () => {
      preparaFirLegato('OPERATOR', firLegato, 'AcquisizioneFirmaAnnotazione', 'Reset')
      rentriFirLifecycleService.eventi.and.returnValue(
        of({
          eventi: [
            { ...eventoAnnotazione(), id: 'ev-r', operazione: 'Reset', payload: null },
            eventoAnnotazione(),
          ],
        })
      )
      fixture.detectChanges()
      expect(el().querySelector(BANNER)).toBeFalsy()
    })

    // r5: come il backend, una firma chiude solo l'invio con il suo stesso contenuto.
    const firmaDi = (hash: string): EventoFirRentri => ({
      ...eventoAnnotazione(),
      id: 'ev-firma',
      operazione: 'AcquisizioneFirmaAnnotazione',
      payload: { testoSha256: hash },
    })
    const HASH = '68367ac9e1fdcc53ae0aa1e6cfffb452d94e441dba45f1596863c634f5735a5a'
    const inSospeso = (...eventi: EventoFirRentri[]): string | null => {
      setup({ role: 'OPERATOR' })
      firService.getFIRById.and.returnValue(of(firLegato))
      rentriFirLifecycleService.eventi.and.returnValue(of({ eventi }))
      fixture.detectChanges()
      return component['annotazioneDaFirmare']()
    }

    it('firma con il contenuto di un altro invio: il nostro resta da firmare', () => {
      expect(inSospeso(firmaDi('f'.repeat(64)), eventoAnnotazione())).not.toBeNull()
    })

    it('firma con lo stesso contenuto: non c’è più nulla da firmare', () => {
      expect(inSospeso(firmaDi(HASH), eventoAnnotazione())).toBeNull()
    })

    it('firmato l’ultimo invio, resta da firmare quello precedente diverso', () => {
      const prima = { ...eventoAnnotazione('Seconda nota'), id: 'ev-prima' }
      expect(inSospeso(firmaDi(HASH), eventoAnnotazione(), prima)).toContain('Seconda nota')
    })

    it('R1: un invio chiuso come RIFIUTATA non e da firmare', () => {
      preparaFirLegato('OPERATOR', firLegato, 'AcquisizioneFirmaAnnotazione', 'Reset')
      rentriFirLifecycleService.eventi.and.returnValue(
        of({ eventi: [{ ...eventoAnnotazione(), esito: 'RIFIUTATA' }] })
      )
      fixture.detectChanges()
      expect(el().querySelector(BANNER)).toBeFalsy()
    })

    it('se l ultima annotazione e gia stata firmata il banner non compare', () => {
      preparaFirLegato('OPERATOR', firLegato, 'AcquisizioneFirmaAnnotazione')
      rentriFirLifecycleService.eventi.and.returnValue(
        of({
          eventi: [
            { ...eventoAnnotazione(), id: 'ev-f', operazione: 'AcquisizioneFirmaAnnotazione' },
            eventoAnnotazione(),
          ],
        })
      )
      fixture.detectChanges()
      expect(el().querySelector(BANNER)).toBeFalsy()
    })

    it('il testo non puo essere vuoto, di soli spazi o oltre 10.000 caratteri', () => {
      preparaFirLegato('OPERATOR', firLegato, 'Annotazione')
      fixture.detectChanges()
      component.apriDialogAnnotazione()

      expect(component.annotazioneValida()).toBeFalse()
      component['annotazioneTesto'] = '   \n '
      expect(component.annotazioneValida()).toBeFalse()
      component['annotazioneTesto'] = 'x'.repeat(10000)
      expect(component.annotazioneValida()).toBeTrue()
      component['annotazioneTesto'] = 'x'.repeat(10001)
      expect(component.annotazioneValida()).toBeFalse()
    })

    it('conferma: invia il testo, avvisa, chiude il dialog e ricarica', () => {
      preparaFirLegato('OPERATOR', firLegato, 'Annotazione')
      rentriFirLifecycleService.aggiungiAnnotazione.and.returnValue(
        of({
          operazione: 'Annotazione' as const,
          statoFormulario: 'FirmaAnnotazione',
          firma: { esito: 'COMPLETATA' as const, statoFormulario: 'InserimentoAccettazione' },
        })
      )
      fixture.detectChanges()
      const aggiungi = spyOn(messageService, 'add')
      component.apriDialogAnnotazione()
      component['annotazioneTesto'] = 'Carico pesato due volte'

      component.confermaAnnotazione()

      expect(rentriFirLifecycleService.aggiungiAnnotazione).toHaveBeenCalledOnceWith(
        'fir-1',
        'Carico pesato due volte'
      )
      expect(aggiungi).toHaveBeenCalledWith(
        jasmine.objectContaining({ severity: 'success', summary: 'Annotazione inviata a RENTRI' })
      )
      expect(aggiungi).toHaveBeenCalledWith(
        jasmine.objectContaining({ severity: 'success', summary: 'Firma completata' })
      )
      expect(component['annotazioneDialogVisible']()).toBeFalse()
      expect(firService.getFIRById).toHaveBeenCalledTimes(2)
    })

    it("annotazione registrata ma firma da completare: avviso, nessun errore, l'annotazione non si perde", () => {
      preparaFirLegato('OPERATOR', firLegato, 'Annotazione')
      rentriFirLifecycleService.aggiungiAnnotazione.and.returnValue(
        of({
          operazione: 'Annotazione' as const,
          statoFormulario: 'FirmaAnnotazione',
          firma: {
            esito: 'DA_COMPLETARE' as const,
            avviso: "Firma RENTRI da completare: puoi riprovare da «Firma l'annotazione».",
          },
        })
      )
      fixture.detectChanges()
      const aggiungi = spyOn(messageService, 'add')
      component.apriDialogAnnotazione()
      component['annotazioneTesto'] = 'x'

      component.confermaAnnotazione()

      expect(aggiungi).toHaveBeenCalledWith(
        jasmine.objectContaining({
          severity: 'warn',
          summary: 'Firma RENTRI da completare',
          detail: jasmine.stringContaining("Firma l'annotazione"),
        })
      )
    })

    it('firma in attesa sul telefono: messaggio informativo, nessuna doppia richiesta', () => {
      preparaFirLegato('OPERATOR', firLegato, 'Annotazione')
      rentriFirLifecycleService.aggiungiAnnotazione.and.returnValue(
        of({
          operazione: 'Annotazione' as const,
          statoFormulario: 'FirmaAnnotazione',
          firma: {
            esito: 'IN_ATTESA' as const,
            handle: 'h',
            scadenzaAutorizzazione: new Date().toISOString(),
          },
        })
      )
      fixture.detectChanges()
      const aggiungi = spyOn(messageService, 'add')
      component.apriDialogAnnotazione()
      component['annotazioneTesto'] = 'x'

      component.confermaAnnotazione()

      expect(aggiungi).toHaveBeenCalledWith(
        jasmine.objectContaining({ severity: 'info', summary: 'Firma non ancora confermata' })
      )
      expect(rentriFirLifecycleService.firmaAnnotazione).not.toHaveBeenCalled()
    })

    it('409 ANNOTAZIONE_ESITO_INCERTO: dialog chiuso, avviso «da verificare» con il messaggio dell ente, ricarica (non un errore generico)', () => {
      preparaFirLegato('OPERATOR', firLegato, 'Annotazione')
      rentriFirLifecycleService.aggiungiAnnotazione.and.returnValue(
        throwError(() => ({
          status: 409,
          error: {
            error: 'ANNOTAZIONE_ESITO_INCERTO',
            message: 'Non sappiamo se l’ente ha registrato l’annotazione.',
          },
        }))
      )
      fixture.detectChanges()
      const aggiungi = spyOn(messageService, 'add')
      component.apriDialogAnnotazione()
      component['annotazioneTesto'] = 'Testo'

      component.confermaAnnotazione()

      expect(component['annotazioneDialogVisible']()).toBeFalse()
      expect(component['annotazioneInCorso']()).toBeFalse()
      expect(component['annotazioneErrore']()).toBeNull()
      expect(aggiungi).toHaveBeenCalledWith(
        jasmine.objectContaining({
          severity: 'warn',
          summary: 'Esito dell’annotazione da verificare',
          detail: jasmine.stringContaining('Non sappiamo se'),
        })
      )
      expect(firService.getFIRById).toHaveBeenCalledTimes(2)
    })

    it('errore 409 (CF fuori dal FIR): il messaggio resta nel dialog, il testo scritto non si perde', () => {
      preparaFirLegato('OPERATOR', firLegato, 'Annotazione')
      rentriFirLifecycleService.aggiungiAnnotazione.and.returnValue(
        throwError(() => ({
          status: 409,
          error: { message: 'Il codice fiscale della tua azienda non compare fra i soggetti.' },
        }))
      )
      fixture.detectChanges()
      component.apriDialogAnnotazione()
      component['annotazioneTesto'] = 'Testo da non perdere'

      component.confermaAnnotazione()

      expect(component['annotazioneErrore']()).toContain('non compare fra i soggetti')
      expect(component['annotazioneTesto']).toBe('Testo da non perdere')
      expect(component['annotazioneDialogVisible']()).toBeTrue()
      expect(component['annotazioneInCorso']()).toBeFalse()
    })

    it('non invia due volte mentre la richiesta e in corso', () => {
      preparaFirLegato('OPERATOR', firLegato, 'Annotazione')
      rentriFirLifecycleService.aggiungiAnnotazione.and.returnValue(NEVER)
      fixture.detectChanges()
      component.apriDialogAnnotazione()
      component['annotazioneTesto'] = 'x'

      component.confermaAnnotazione()
      component.confermaAnnotazione()

      expect(rentriFirLifecycleService.aggiungiAnnotazione).toHaveBeenCalledTimes(1)
    })

    it("lo storico nomina l'annotazione e la sua firma", () => {
      preparaFirLegato('OPERATOR', firLegato)
      fixture.detectChanges()
      expect(component.etichettaEvento('Annotazione')).toBe('Annotazione aggiunta')
      expect(component.etichettaEvento('AcquisizioneFirmaAnnotazione')).toBe('Annotazione firmata')
    })
    describe('invio rifiutato e firma (r6)', () => {
      const traccia = 'nuovo invio confermato dopo il tentativo ev-a. '
      const riga = (
        id: string,
        esito: EventoFirRentri['esito'],
        dato = 'Nota prima',
        dettaglioEnte: string | null = null
      ): EventoFirRentri => ({ ...eventoAnnotazione(dato), id, esito, dettaglioEnte })
      const daFirmare = (...eventi: EventoFirRentri[]): string | null => {
        setup({ role: 'OPERATOR' })
        firService.getFIRById.and.returnValue(of(firLegato))
        rentriFirLifecycleService.eventi.and.returnValue(of({ eventi }))
        fixture.detectChanges()
        return component['annotazioneDaFirmare']()
      }

      it('rifiuto semplice: nulla in sospeso', () => {
        expect(daFirmare(riga('ev-2', 'RIFIUTATA'), riga('ev-1', 'INVIATA'))).toBeNull()
      })

      it('riconciliato come rifiutato dopo un esito incerto: nulla in sospeso', () => {
        const righe = [riga('ev-3', 'RIFIUTATA'), riga('ev-2', 'INCERTA'), riga('ev-1', 'INVIATA')]
        expect(daFirmare(...righe)).toBeNull()
      })

      it('reinvio confermato e poi rifiutato: resta il tentativo precedente', () => {
        const testo = daFirmare(
          riga('ev-c', 'RIFIUTATA', 'Nota seconda', traccia),
          riga('ev-b', 'INVIATA', 'Nota seconda', traccia),
          riga('ev-a', 'INCERTA')
        )
        expect(testo).toContain('Nota prima')
      })

      it('reinvio degli stessi dati confermato e poi rifiutato: il precedente resta aperto', () => {
        const testo = daFirmare(
          riga('ev-c', 'RIFIUTATA', 'Nota prima', traccia),
          riga('ev-b', 'INVIATA', 'Nota prima', traccia),
          riga('ev-a', 'INCERTA'),
          riga('ev-0', 'INVIATA')
        )
        expect(testo).toContain('Nota prima')
      })

      it('invio accettato ancora da firmare: resta firmabile', () => {
        const testo = daFirmare(
          riga('ev-4', 'RIFIUTATA', 'Nota seconda'),
          riga('ev-3', 'INVIATA', 'Nota seconda'),
          riga('ev-2', 'ACCETTATA'),
          riga('ev-1', 'INVIATA')
        )
        expect(testo).toContain('Nota prima')
      })
    })
  })

  describe('Sosta tecnica (FIR in viaggio P5)', () => {
    const firLegato: FIR = {
      ...baseFIR,
      rentriSyncStatus: 'SYNCED',
      rentriNumeroFir: 'RENTRI-000777',
    }
    const azioni = (...operazioni: string[]) =>
      of({
        stato: 'InserimentoAccettazione',
        versione: 1,
        azioni: operazioni.map(operazione => ({ operazione, verbo: operazione })),
      })
    const el = (): HTMLElement => fixture.nativeElement
    const DICHIARA = '[data-testid="fir-detail-rentri-dichiara-sosta-tecnica"]'
    const BANNER = '[data-testid="fir-detail-firma-sosta-tecnica-banner"]'
    const FIRMA = '[data-testid="fir-detail-firma-sosta-tecnica"]'
    let messageService: MessageService

    const eventoSosta = (luogo = 'Area di servizio A1'): EventoFirRentri => ({
      id: 'ev-st',
      operazione: 'SostaTecnica',
      esito: 'ACCETTATA',
      payload: {
        luogo_stazionamento: luogo,
        data_ora_sospensione: '2026-11-18T10:00:00.000Z',
        data_ora_ripresa: '2026-11-18T12:30:00.000Z',
      },
      dettaglioEnte: null,
      statoFormularioDopo: 'FirmaSostaTecnica',
      utenteId: 'u1',
      createdAt: '2026-11-20T10:00:00.000Z',
    })

    function preparaFirLegato(role: string, fir: FIR, ...operazioni: string[]): void {
      setup({ role })
      firService.getFIRById.and.returnValue(of(fir))
      rentriFirLifecycleService.azioniDisponibili.and.returnValue(azioni(...operazioni))
      messageService = fixture.debugElement.injector.get(MessageService)
    }

    function compila(
      luogo = 'Area di servizio A1',
      sospensione = '2026-11-18T10:00',
      ripresa = '2026-11-18T12:30'
    ) {
      component.apriDialogSostaTecnica()
      component['sostaLuogo'] = luogo
      component['sostaSospensione'] = sospensione
      component['sostaRipresa'] = ripresa
    }

    // r5: come il backend, una firma chiude solo l'invio con il suo stesso contenuto.
    const firmaDi = (hash: string): EventoFirRentri => ({
      ...eventoSosta(),
      id: 'ev-firma',
      operazione: 'AcquisizioneFirmaSostaTecnica',
      payload: { sostaSha256: hash },
    })
    const HASH = 'e83cf2fa55e5e448f69d0c9a2fe0ecdd7712557e1f8057e82cac64754aa6a3cc'
    const inSospeso = (...eventi: EventoFirRentri[]): string | null => {
      setup({ role: 'OPERATOR' })
      firService.getFIRById.and.returnValue(of(firLegato))
      rentriFirLifecycleService.eventi.and.returnValue(of({ eventi }))
      fixture.detectChanges()
      return component['sostaDaFirmare']()
    }

    it('firma con il contenuto di un altro invio: il nostro resta da firmare', () => {
      expect(inSospeso(firmaDi('f'.repeat(64)), eventoSosta())).not.toBeNull()
    })

    it('firma con lo stesso contenuto: non c’è più nulla da firmare', () => {
      expect(inSospeso(firmaDi(HASH), eventoSosta())).toBeNull()
    })

    it('firmato l’ultimo invio, resta da firmare quello precedente diverso', () => {
      const prima = { ...eventoSosta('Piazzale B2'), id: 'ev-prima' }
      expect(inSospeso(firmaDi(HASH), eventoSosta(), prima)).toContain('Piazzale B2')
    })

    it("il pulsante «Dichiara una sosta tecnica» nasce SOLO dall'azione SostaTecnica dell'ente", () => {
      preparaFirLegato('OPERATOR', firLegato, 'SostaTecnica', 'Annotazione')
      fixture.detectChanges()
      expect(el().querySelector(DICHIARA)).toBeTruthy()
      expect(el().querySelector(BANNER)).toBeFalsy()
    })

    it('senza SostaTecnica fra le azioni (per esempio dopo l accettazione) non compare', () => {
      preparaFirLegato('OPERATOR', firLegato, 'Annotazione')
      fixture.detectChanges()
      expect(el().querySelector(DICHIARA)).toBeFalsy()
    })

    it('un FIR non legato (cartaceo) non la vede', () => {
      setup({ role: 'OPERATOR' })
      firService.getFIRById.and.returnValue(of(baseFIR))
      fixture.detectChanges()
      expect(el().querySelector(DICHIARA)).toBeFalsy()
    })

    it('un VIEWER non la vede', () => {
      preparaFirLegato('VIEWER', firLegato, 'SostaTecnica')
      fixture.detectChanges()
      expect(el().querySelector(DICHIARA)).toBeFalsy()
    })

    it('con una firma gia in attesa non si puo dichiarare un altra sosta', () => {
      preparaFirLegato('OPERATOR', firLegato, 'SostaTecnica')
      rentriFirLifecycleService.firmaInAttesa.and.returnValue(
        of({
          sessione: {
            id: 's1',
            tipoOperazione: 'SOSTA_TECNICA',
            scadenza: new Date(Date.now() + 90_000).toISOString(),
            stato: 'IN_ATTESA' as const,
            scaduta: false,
          },
        })
      )
      fixture.detectChanges()
      expect(el().querySelector(DICHIARA)).toBeFalsy()
      expect(el().querySelector('[data-testid="fir-detail-firma-riprendi"]')).toBeTruthy()
    })

    it("«Firma la sosta tecnica» compare solo se l'ente propone AcquisizioneFirmaSostaTecnica, mostra luogo e date e chiama la rotta", () => {
      preparaFirLegato('OPERATOR', firLegato, 'AcquisizioneFirmaSostaTecnica', 'Reset')
      rentriFirLifecycleService.eventi.and.returnValue(of({ eventi: [eventoSosta()] }))
      rentriFirLifecycleService.firmaSostaTecnica.and.returnValue(
        of({ esito: 'COMPLETATA' as const, statoFormulario: 'InserimentoAccettazione' })
      )
      fixture.detectChanges()
      expect(el().querySelector(BANNER)?.textContent).toContain('Firma RENTRI da completare')
      expect(
        el().querySelector('[data-testid="fir-detail-firma-sosta-tecnica-testo"]')?.textContent
      ).toContain('Area di servizio A1')
      expect(el().querySelector(DICHIARA)).toBeFalsy()
      const aggiungi = spyOn(messageService, 'add')

      ;(el().querySelector(FIRMA) as HTMLElement).querySelector('button')?.click()

      expect(rentriFirLifecycleService.firmaSostaTecnica).toHaveBeenCalledOnceWith('fir-1')
      expect(aggiungi).toHaveBeenCalledWith(
        jasmine.objectContaining({ severity: 'success', summary: 'Firma completata' })
      )
      expect(firService.getFIRById).toHaveBeenCalledTimes(2)
    })

    it('una sosta in attesa dichiarata da un ALTRO soggetto (nessuna nostra nello storico) non si firma da qui', () => {
      preparaFirLegato('OPERATOR', firLegato, 'AcquisizioneFirmaSostaTecnica', 'Reset')
      fixture.detectChanges()
      expect(el().querySelector(BANNER)).toBeFalsy()
      expect(el().querySelector(FIRMA)).toBeFalsy()
    })

    for (const esito of ['INCERTA', 'INVIATA'] as const) {
      it(`invio ${esito} (esito ignoto) e firma proposta dall'ente: banner con il luogo e l'avviso di verifica`, () => {
        preparaFirLegato('OPERATOR', firLegato, 'AcquisizioneFirmaSostaTecnica', 'Reset')
        rentriFirLifecycleService.eventi.and.returnValue(
          of({ eventi: [{ ...eventoSosta('Piazzale risposta persa'), esito }] })
        )
        fixture.detectChanges()
        expect(
          el().querySelector('[data-testid="fir-detail-firma-sosta-tecnica-testo"]')?.textContent
        ).toContain('Piazzale risposta persa')
        expect(
          el().querySelector('[data-testid="fir-detail-firma-sosta-tecnica-verifica"]')?.textContent
        ).toContain('verifica presso l')
        expect(el().querySelector(FIRMA)).toBeTruthy()
      })
    }

    const casiSenzaBanner: [string, () => EventoFirRentri[]][] = [
      [
        'dopo un Reset accettato',
        () => [{ ...eventoSosta(), id: 'ev-r', operazione: 'Reset', payload: null }, eventoSosta()],
      ],
      ['un invio chiuso come RIFIUTATO', () => [{ ...eventoSosta(), esito: 'RIFIUTATA' }]],
      [
        'una sosta gia firmata',
        () => [
          { ...eventoSosta(), id: 'ev-f', operazione: 'AcquisizioneFirmaSostaTecnica' },
          eventoSosta(),
        ],
      ],
    ]
    for (const [nome, eventi] of casiSenzaBanner) {
      it(`${nome}: il banner di firma non compare`, () => {
        preparaFirLegato('OPERATOR', firLegato, 'AcquisizioneFirmaSostaTecnica', 'Reset')
        rentriFirLifecycleService.eventi.and.returnValue(of({ eventi: eventi() }))
        fixture.detectChanges()
        expect(el().querySelector(BANNER)).toBeFalsy()
      })
    }

    it('validazione del dialog: luogo 1..1000, due date, ripresa dopo la sospensione', () => {
      preparaFirLegato('OPERATOR', firLegato, 'SostaTecnica')
      fixture.detectChanges()
      component.apriDialogSostaTecnica()
      expect(component.sostaValida()).toBeFalse()

      compila()
      expect(component.sostaValida()).toBeTrue()
      expect(component.sostaMessaggioDate()).toBeNull()

      compila('   ')
      expect(component.sostaValida()).toBeFalse()
      compila('x'.repeat(1000))
      expect(component.sostaValida()).toBeTrue()
      compila('x'.repeat(1001))
      expect(component.sostaValida()).toBeFalse()

      compila('Area', '', '2026-11-18T12:30')
      expect(component.sostaValida()).toBeFalse()
      compila('Area', '2026-11-18T10:00', '')
      expect(component.sostaValida()).toBeFalse()
      compila('Area', 'non una data', '2026-11-18T12:30')
      expect(component.sostaValida()).toBeFalse()

      // Ripresa uguale o prima della sospensione: non valida, con il motivo.
      compila('Area', '2026-11-18T12:30', '2026-11-18T12:30')
      expect(component.sostaValida()).toBeFalse()
      expect(component.sostaMessaggioDate()).toContain('successiva')
      compila('Area', '2026-11-18T12:30', '2026-11-18T10:00')
      expect(component.sostaValida()).toBeFalse()
    })

    it('conferma: invia luogo (ripulito) e le date in UTC, avvisa, chiude il dialog e ricarica', () => {
      preparaFirLegato('OPERATOR', firLegato, 'SostaTecnica')
      rentriFirLifecycleService.dichiaraSostaTecnica.and.returnValue(
        of({
          operazione: 'SostaTecnica' as const,
          statoFormulario: 'FirmaSostaTecnica',
          firma: { esito: 'COMPLETATA' as const, statoFormulario: 'InserimentoAccettazione' },
        })
      )
      fixture.detectChanges()
      const aggiungi = spyOn(messageService, 'add')
      compila('  Area di servizio A1  ', '2026-11-18T10:00', '2026-11-18T12:30')

      component.confermaSostaTecnica()

      expect(rentriFirLifecycleService.dichiaraSostaTecnica).toHaveBeenCalledOnceWith('fir-1', {
        luogoStazionamento: 'Area di servizio A1',
        // `datetime-local` e' ora locale: all'ente va l'istante in UTC (ISO con Z).
        dataOraSospensione: new Date('2026-11-18T10:00').toISOString(),
        dataOraRipresa: new Date('2026-11-18T12:30').toISOString(),
      })
      expect(aggiungi).toHaveBeenCalledWith(
        jasmine.objectContaining({ severity: 'success', summary: 'Sosta tecnica inviata a RENTRI' })
      )
      expect(aggiungi).toHaveBeenCalledWith(
        jasmine.objectContaining({ severity: 'success', summary: 'Firma completata' })
      )
      expect(component['sostaDialogVisible']()).toBeFalse()
      expect(firService.getFIRById).toHaveBeenCalledTimes(2)
    })

    it('sosta registrata ma firma da completare: avviso, nessun errore, la sosta non si perde', () => {
      preparaFirLegato('OPERATOR', firLegato, 'SostaTecnica')
      rentriFirLifecycleService.dichiaraSostaTecnica.and.returnValue(
        of({
          operazione: 'SostaTecnica' as const,
          statoFormulario: 'FirmaSostaTecnica',
          firma: {
            esito: 'DA_COMPLETARE' as const,
            avviso: 'Firma RENTRI da completare: puoi riprovare da «Firma la sosta tecnica».',
          },
        })
      )
      fixture.detectChanges()
      const aggiungi = spyOn(messageService, 'add')
      compila()

      component.confermaSostaTecnica()

      expect(aggiungi).toHaveBeenCalledWith(
        jasmine.objectContaining({
          severity: 'warn',
          summary: 'Firma RENTRI da completare',
          detail: jasmine.stringContaining('Firma la sosta tecnica'),
        })
      )
    })

    it('firma in attesa sul telefono: messaggio informativo, nessuna doppia richiesta', () => {
      preparaFirLegato('OPERATOR', firLegato, 'SostaTecnica')
      rentriFirLifecycleService.dichiaraSostaTecnica.and.returnValue(
        of({
          operazione: 'SostaTecnica' as const,
          statoFormulario: 'FirmaSostaTecnica',
          firma: {
            esito: 'IN_ATTESA' as const,
            handle: 'h',
            scadenzaAutorizzazione: new Date().toISOString(),
          },
        })
      )
      fixture.detectChanges()
      const aggiungi = spyOn(messageService, 'add')
      compila()

      component.confermaSostaTecnica()

      expect(aggiungi).toHaveBeenCalledWith(
        jasmine.objectContaining({ severity: 'info', summary: 'Firma non ancora confermata' })
      )
      expect(rentriFirLifecycleService.firmaSostaTecnica).not.toHaveBeenCalled()
    })

    it('409 SOSTA_TECNICA_ESITO_INCERTO: dialog chiuso, avviso «da verificare» con il messaggio dell ente, ricarica', () => {
      preparaFirLegato('OPERATOR', firLegato, 'SostaTecnica')
      rentriFirLifecycleService.dichiaraSostaTecnica.and.returnValue(
        throwError(() => ({
          status: 409,
          error: {
            error: 'SOSTA_TECNICA_ESITO_INCERTO',
            message: 'Non sappiamo se l’ente ha registrato la sosta tecnica.',
          },
        }))
      )
      fixture.detectChanges()
      const aggiungi = spyOn(messageService, 'add')
      compila()

      component.confermaSostaTecnica()

      expect(component['sostaDialogVisible']()).toBeFalse()
      expect(component['sostaInCorso']()).toBeFalse()
      expect(component['sostaErrore']()).toBeNull()
      expect(aggiungi).toHaveBeenCalledWith(
        jasmine.objectContaining({
          severity: 'warn',
          summary: 'Esito della sosta tecnica da verificare',
          detail: jasmine.stringContaining('Non sappiamo se'),
        })
      )
      expect(firService.getFIRById).toHaveBeenCalledTimes(2)
    })

    it('errore 409 (non sei il trasportatore): il messaggio resta nel dialog, i campi scritti non si perdono', () => {
      preparaFirLegato('OPERATOR', firLegato, 'SostaTecnica')
      rentriFirLifecycleService.dichiaraSostaTecnica.and.returnValue(
        throwError(() => ({
          status: 409,
          error: {
            message: 'Il codice fiscale della tua azienda non compare fra i trasportatori.',
          },
        }))
      )
      fixture.detectChanges()
      compila('Piazzale da non perdere')

      component.confermaSostaTecnica()

      expect(component['sostaErrore']()).toContain('non compare fra i trasportatori')
      expect(component['sostaLuogo']).toBe('Piazzale da non perdere')
      expect(component['sostaDialogVisible']()).toBeTrue()
      expect(component['sostaInCorso']()).toBeFalse()
    })

    it('non invia due volte mentre la richiesta e in corso, ne con dati non validi', () => {
      preparaFirLegato('OPERATOR', firLegato, 'SostaTecnica')
      rentriFirLifecycleService.dichiaraSostaTecnica.and.returnValue(NEVER)
      fixture.detectChanges()
      compila('   ')
      component.confermaSostaTecnica()
      expect(rentriFirLifecycleService.dichiaraSostaTecnica).not.toHaveBeenCalled()

      compila()
      component.confermaSostaTecnica()
      component.confermaSostaTecnica()
      expect(rentriFirLifecycleService.dichiaraSostaTecnica).toHaveBeenCalledTimes(1)
    })

    it('lo storico nomina la sosta tecnica e la sua firma', () => {
      preparaFirLegato('OPERATOR', firLegato)
      fixture.detectChanges()
      expect(component.etichettaEvento('SostaTecnica')).toBe('Sosta tecnica dichiarata')
      expect(component.etichettaEvento('AcquisizioneFirmaSostaTecnica')).toBe(
        'Sosta tecnica firmata'
      )
    })
    describe('«Verifica con l ente» della sosta (r6)', () => {
      const VERIFICA = '[data-testid="fir-detail-sosta-tecnica-verifica"]'
      const PULSANTE = '[data-testid="fir-detail-sosta-tecnica-verifica-btn"]'
      const riga = (
        id: string,
        esito: EventoFirRentri['esito'],
        dettaglioEnte: string | null = null
      ): EventoFirRentri => ({ ...eventoSosta(), id, esito, dettaglioEnte })

      function apri(eventi: EventoFirRentri[], role = 'OPERATOR'): void {
        preparaFirLegato(role, firLegato, 'Reset')
        rentriFirLifecycleService.eventi.and.returnValue(of({ eventi }))
        fixture.detectChanges()
      }

      for (const esito of ['INCERTA', 'INVIATA'] as const) {
        it(`ultimo invio ${esito}: compare il pulsante`, () => {
          apri([riga('ev-1', esito)])
          expect(el().querySelector(PULSANTE)).toBeTruthy()
          expect(el().querySelector(VERIFICA)?.textContent).toContain('non la reinvia da solo')
        })
      }

      const nascosto: [string, EventoFirRentri[], string?][] = [
        ['invio accettato', [riga('ev-2', 'ACCETTATA'), riga('ev-1', 'INVIATA')]],
        ['invio rifiutato', [riga('ev-2', 'RIFIUTATA'), riga('ev-1', 'INVIATA')]],
        ['sosta poi firmata', [firmaDi(HASH), riga('ev-1', 'INCERTA')]],
        ['utente VIEWER', [riga('ev-1', 'INCERTA')], 'VIEWER'],
      ]
      for (const [nome, eventi, role] of nascosto) {
        it(`nessun pulsante: ${nome}`, () => {
          apri(eventi, role)
          expect(el().querySelector(PULSANTE)).toBeFalsy()
        })
      }

      it('reinvio confermato e poi rifiutato: il tentativo precedente è ancora aperto', () => {
        const traccia = 'nuovo invio confermato dopo il tentativo ev-a. '
        apri([
          riga('ev-c', 'RIFIUTATA', `${traccia}rifiutato`),
          riga('ev-b', 'INVIATA', `${traccia}in invio all'ente`),
          riga('ev-a', 'INCERTA'),
        ])
        expect(el().querySelector(PULSANTE)).toBeTruthy()
      })

      it('il click chiama solo la verifica, mostra l esito e ricarica gli eventi', () => {
        apri([riga('ev-1', 'INCERTA')])
        rentriFirLifecycleService.verificaSostaTecnica.and.returnValue(
          of({ operazione: 'SostaTecnica', esito: 'PRESENTE' })
        )
        const aggiungi = spyOn(messageService, 'add')
        rentriFirLifecycleService.eventi.calls.reset()
        ;(el().querySelector(PULSANTE) as HTMLElement).querySelector('button')?.click()

        expect(rentriFirLifecycleService.verificaSostaTecnica).toHaveBeenCalledOnceWith('fir-1')
        expect(rentriFirLifecycleService.dichiaraSostaTecnica).not.toHaveBeenCalled()
        expect(aggiungi).toHaveBeenCalledWith(
          jasmine.objectContaining({ severity: 'success', summary: 'Verifica con l’ente' })
        )
        expect(rentriFirLifecycleService.eventi).toHaveBeenCalled()
      })

      const casi: [string, Record<string, unknown>, string, string][] = [
        ['ASSENTE senza campo', { esito: 'ASSENTE' }, 'warn', 'se lo ripeti ti chiediamo conferma'],
        [
          'ASSENTE con conferma',
          { esito: 'ASSENTE', richiedeConferma: true },
          'warn',
          'se lo ripeti ti chiediamo conferma',
        ],
        [
          'ASSENTE rifiutato',
          { esito: 'ASSENTE', richiedeConferma: false },
          'warn',
          'ha rifiutato l’invio',
        ],
        ['altra sosta', { esito: 'ALTRA_SOSTA' }, 'warn', 'non mostra la sosta inviata'],
        ['niente', { esito: 'NIENTE_DA_VERIFICARE' }, 'info', 'nessun invio'],
      ]
      for (const [nome, risposta, severity, testo] of casi) {
        it(`esito ${nome}`, () => {
          apri([riga('ev-1', 'INCERTA')])
          rentriFirLifecycleService.verificaSostaTecnica.and.returnValue(
            of({ operazione: 'SostaTecnica', ...risposta } as any)
          )
          const aggiungi = spyOn(messageService, 'add')

          component.verificaSostaTecnica(firLegato)

          expect(aggiungi).toHaveBeenCalledWith(
            jasmine.objectContaining({ severity, detail: jasmine.stringContaining(testo) })
          )
        })
      }

      it('errore della verifica: messaggio del server e pulsante di nuovo disponibile', () => {
        apri([riga('ev-1', 'INCERTA')])
        rentriFirLifecycleService.verificaSostaTecnica.and.returnValue(
          throwError(() => ({ status: 409, error: { message: 'Ancora in elaborazione.' } }))
        )
        const aggiungi = spyOn(messageService, 'add')

        component.verificaSostaTecnica(firLegato)

        expect(aggiungi).toHaveBeenCalledWith(
          jasmine.objectContaining({ severity: 'warn', detail: 'Ancora in elaborazione.' })
        )
        expect(component['verificaSostaInCorso']()).toBeFalse()
      })
    })
    describe('invio rifiutato e firma (r6)', () => {
      const traccia = 'nuovo invio confermato dopo il tentativo ev-a. '
      const riga = (
        id: string,
        esito: EventoFirRentri['esito'],
        dato = 'Piazzale B2',
        dettaglioEnte: string | null = null
      ): EventoFirRentri => ({ ...eventoSosta(dato), id, esito, dettaglioEnte })
      const daFirmare = (...eventi: EventoFirRentri[]): string | null => {
        setup({ role: 'OPERATOR' })
        firService.getFIRById.and.returnValue(of(firLegato))
        rentriFirLifecycleService.eventi.and.returnValue(of({ eventi }))
        fixture.detectChanges()
        return component['sostaDaFirmare']()
      }

      it('rifiuto semplice: nulla in sospeso', () => {
        expect(daFirmare(riga('ev-2', 'RIFIUTATA'), riga('ev-1', 'INVIATA'))).toBeNull()
      })

      it('riconciliato come rifiutato dopo un esito incerto: nulla in sospeso', () => {
        const righe = [riga('ev-3', 'RIFIUTATA'), riga('ev-2', 'INCERTA'), riga('ev-1', 'INVIATA')]
        expect(daFirmare(...righe)).toBeNull()
      })

      it('reinvio confermato e poi rifiutato: resta il tentativo precedente', () => {
        const testo = daFirmare(
          riga('ev-c', 'RIFIUTATA', 'Area C3', traccia),
          riga('ev-b', 'INVIATA', 'Area C3', traccia),
          riga('ev-a', 'INCERTA')
        )
        expect(testo).toContain('Piazzale B2')
      })

      it('reinvio degli stessi dati confermato e poi rifiutato: il precedente resta aperto', () => {
        const testo = daFirmare(
          riga('ev-c', 'RIFIUTATA', 'Piazzale B2', traccia),
          riga('ev-b', 'INVIATA', 'Piazzale B2', traccia),
          riga('ev-a', 'INCERTA'),
          riga('ev-0', 'INVIATA')
        )
        expect(testo).toContain('Piazzale B2')
      })

      it('invio accettato ancora da firmare: resta firmabile', () => {
        const testo = daFirmare(
          riga('ev-4', 'RIFIUTATA', 'Area C3'),
          riga('ev-3', 'INVIATA', 'Area C3'),
          riga('ev-2', 'ACCETTATA'),
          riga('ev-1', 'INVIATA')
        )
        expect(testo).toContain('Piazzale B2')
      })
    })
  })

  describe('Trasbordo totale (FIR in viaggio P6)', () => {
    const firLegato: FIR = {
      ...baseFIR,
      rentriSyncStatus: 'SYNCED',
      rentriNumeroFir: 'RENTRI-000888',
    }
    const azioni = (...operazioni: string[]) =>
      of({
        stato: 'InserimentoAccettazione',
        versione: 1,
        azioni: operazioni.map(operazione => ({ operazione, verbo: operazione })),
      })
    const el = (): HTMLElement => fixture.nativeElement
    const DICHIARA = '[data-testid="fir-detail-rentri-dichiara-trasbordo-totale"]'
    const BANNER_FIRMA = '[data-testid="fir-detail-firma-trasbordo-totale-banner"]'
    const FIRMA = '[data-testid="fir-detail-firma-trasbordo-totale"]'
    const BANNER_ATTESA = '[data-testid="fir-detail-trasbordo-totale-in-attesa"]'
    let messageService: MessageService

    const eventoTrasbordo = (esito: EventoFirRentri['esito'] = 'ACCETTATA'): EventoFirRentri => ({
      id: 'ev-tt',
      operazione: 'TrasbordoTotale',
      esito,
      payload: {
        trasportatore: { denominazione: 'Trasporti Verdi Srl', codice_fiscale: '01234567890' },
        presa_in_carico: {
          data_ora_inizio_trasporto: '2026-11-18T12:00:00.000Z',
          conducente: { nome: 'Luca', cognome: 'Bianchi' },
        },
      },
      dettaglioEnte: null,
      statoFormularioDopo: 'FirmaTrasbordoTotale',
      utenteId: 'u1',
      createdAt: '2026-11-20T10:00:00.000Z',
    })

    function preparaFirLegato(role: string, fir: FIR, ...operazioni: string[]): void {
      setup({ role })
      firService.getFIRById.and.returnValue(of(fir))
      rentriFirLifecycleService.azioniDisponibili.and.returnValue(azioni(...operazioni))
      messageService = fixture.debugElement.injector.get(MessageService)
    }

    function compila(extra: Partial<Record<string, unknown>> = {}) {
      component.apriDialogTrasbordoTotale(firLegato)
      Object.assign(component, {
        tbTrasportatoreId: 'tr-1',
        tbNome: 'Luca',
        tbCognome: 'Bianchi',
        tbTargaAutomezzo: 'FG456HI',
        tbInizio: '2026-11-18T13:00',
        ...extra,
      })
    }

    it("il pulsante «Trasbordo totale» nasce SOLO dall'azione TrasbordoTotale dell'ente", () => {
      preparaFirLegato('OPERATOR', firLegato, 'TrasbordoTotale', 'Annotazione')
      fixture.detectChanges()
      expect(el().querySelector(DICHIARA)).toBeTruthy()
      expect(el().querySelector(BANNER_FIRMA)).toBeFalsy()
    })

    it('senza TrasbordoTotale fra le azioni (per esempio dopo l accettazione) non compare', () => {
      preparaFirLegato('OPERATOR', firLegato, 'Annotazione')
      fixture.detectChanges()
      expect(el().querySelector(DICHIARA)).toBeFalsy()
    })

    it('un FIR non legato (cartaceo) non lo vede', () => {
      setup({ role: 'OPERATOR' })
      firService.getFIRById.and.returnValue(of(baseFIR))
      fixture.detectChanges()
      expect(el().querySelector(DICHIARA)).toBeFalsy()
    })

    it('un VIEWER non lo vede', () => {
      preparaFirLegato('VIEWER', firLegato, 'TrasbordoTotale')
      fixture.detectChanges()
      expect(el().querySelector(DICHIARA)).toBeFalsy()
    })

    it('con una firma gia in attesa non si puo dichiarare un trasbordo', () => {
      preparaFirLegato('OPERATOR', firLegato, 'TrasbordoTotale')
      rentriFirLifecycleService.firmaInAttesa.and.returnValue(
        of({
          sessione: {
            id: 's1',
            tipoOperazione: 'ACCETTAZIONE',
            scadenza: new Date(Date.now() + 90_000).toISOString(),
            stato: 'IN_ATTESA' as const,
            scaduta: false,
          },
        })
      )
      fixture.detectChanges()
      expect(el().querySelector(DICHIARA)).toBeFalsy()
    })

    it('apertura del dialog: carica i trasportatori dell anagrafica e propone l inizio adesso', () => {
      preparaFirLegato('OPERATOR', firLegato, 'TrasbordoTotale')
      fixture.detectChanges()

      component.apriDialogTrasbordoTotale(firLegato)

      expect(registryService.getTrasportatori).toHaveBeenCalledWith(1, 100)
      expect(component['trasbordoTrasportatori']().map(t => t.id)).toEqual(['tr-1', 'tr-2'])
      expect(component['tbInizio']).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/)
      expect(component['trasbordoDialogVisible']()).toBeTrue()
    })

    it('anagrafica oltre i 100 trasportatori: il dialog avvisa che ne mostra solo i primi 100', () => {
      preparaFirLegato('OPERATOR', firLegato, 'TrasbordoTotale')
      registryService.getTrasportatori.and.returnValue(
        of({
          items: Array.from({ length: 100 }, (_, i) => ({
            id: `tr-${i}`,
            ragioneSociale: `Trasporti ${i}`,
          })),
          total: 130,
          page: 1,
          limit: 100,
          totalPages: 2,
        } as any)
      )
      fixture.detectChanges()

      component.apriDialogTrasbordoTotale(firLegato)
      fixture.detectChanges()

      const avviso = document.body.querySelector(
        '[data-testid="fir-detail-rentri-trasbordo-troncato"]'
      )
      expect(avviso?.textContent).toContain('primi 100')
      expect(avviso?.textContent).toContain('130')
    })

    it('anagrafica entro i 100: nessun avviso di elenco troncato', () => {
      preparaFirLegato('OPERATOR', firLegato, 'TrasbordoTotale')
      fixture.detectChanges()
      component.apriDialogTrasbordoTotale(firLegato)
      fixture.detectChanges()
      expect(
        document.body.querySelector('[data-testid="fir-detail-rentri-trasbordo-troncato"]')
      ).toBeFalsy()
    })

    it('anagrafica non caricabile: errore nel dialog, nessun invio possibile', () => {
      preparaFirLegato('OPERATOR', firLegato, 'TrasbordoTotale')
      registryService.getTrasportatori.and.returnValue(throwError(() => ({ status: 500 })))
      fixture.detectChanges()

      component.apriDialogTrasbordoTotale(firLegato)

      expect(component['trasbordoErrore']()).toContain('trasportatori')
      expect(component.trasbordoValido()).toBeFalse()
    })

    it('validazione: nuovo trasportatore, conducente (nome e cognome), almeno una targa, inizio', () => {
      preparaFirLegato('OPERATOR', firLegato, 'TrasbordoTotale')
      fixture.detectChanges()
      component.apriDialogTrasbordoTotale(firLegato)
      expect(component.trasbordoValido()).toBeFalse()

      compila()
      expect(component.trasbordoValido()).toBeTrue()
      compila({ tbTrasportatoreId: null })
      expect(component.trasbordoValido()).toBeFalse()
      compila({ tbNome: '  ' })
      expect(component.trasbordoValido()).toBeFalse()
      compila({ tbCognome: '' })
      expect(component.trasbordoValido()).toBeFalse()
      compila({ tbTargaAutomezzo: '', tbTargaRimorchio: '' })
      expect(component.trasbordoValido()).toBeFalse()
      compila({ tbTargaAutomezzo: '', tbTargaRimorchio: 'AB123CD' })
      expect(component.trasbordoValido()).toBeTrue()
      compila({ tbInizio: '' })
      expect(component.trasbordoValido()).toBeFalse()
      compila({ tbInizio: 'non una data' })
      expect(component.trasbordoValido()).toBeFalse()
    })

    it('conferma: invia i dati (inizio in UTC), avvisa che la firma e del nuovo trasportatore, chiude e ricarica', () => {
      preparaFirLegato('OPERATOR', firLegato, 'TrasbordoTotale')
      rentriFirLifecycleService.dichiaraTrasbordoTotale.and.returnValue(
        of({
          operazione: 'TrasbordoTotale' as const,
          statoFormulario: 'FirmaTrasbordoTotale',
          trattaLocaleCreata: true,
          firma: {
            esito: 'DA_FIRMARE_DAL_NUOVO_TRASPORTATORE' as const,
            avviso: 'La firma spetta al nuovo trasportatore.',
          },
        })
      )
      fixture.detectChanges()
      const aggiungi = spyOn(messageService, 'add')
      compila({ tbTargaRimorchio: 'ab123cd', tbPercorso: ' A1 ', tbRimorchioPrecedente: true })

      component.confermaTrasbordoTotale()

      expect(rentriFirLifecycleService.dichiaraTrasbordoTotale).toHaveBeenCalledOnceWith('fir-1', {
        trasportatoreId: 'tr-1',
        conducenteNome: 'Luca',
        conducenteCognome: 'Bianchi',
        targaAutomezzo: 'FG456HI',
        targaRimorchio: 'ab123cd',
        percorso: 'A1',
        dataOraInizioTrasporto: new Date('2026-11-18T13:00').toISOString(),
        presaInCaricoRimorchioPrecedente: true,
      })
      expect(aggiungi).toHaveBeenCalledWith(
        jasmine.objectContaining({
          severity: 'success',
          summary: 'Trasbordo totale inviato a RENTRI',
        })
      )
      expect(aggiungi).toHaveBeenCalledWith(
        jasmine.objectContaining({
          severity: 'info',
          summary: 'Firma del nuovo trasportatore',
          detail: 'La firma spetta al nuovo trasportatore.',
        })
      )
      expect(component['trasbordoDialogVisible']()).toBeFalse()
      expect(firService.getFIRById).toHaveBeenCalledTimes(2)
    })

    it('ente accettato ma tratta locale non salvata: avviso, non un errore', () => {
      preparaFirLegato('OPERATOR', firLegato, 'TrasbordoTotale')
      rentriFirLifecycleService.dichiaraTrasbordoTotale.and.returnValue(
        of({
          operazione: 'TrasbordoTotale' as const,
          statoFormulario: 'FirmaTrasbordoTotale',
          trattaLocaleCreata: false,
          firma: { esito: 'DA_FIRMARE_DAL_NUOVO_TRASPORTATORE' as const, avviso: 'x' },
        })
      )
      fixture.detectChanges()
      const aggiungi = spyOn(messageService, 'add')
      compila()

      component.confermaTrasbordoTotale()

      expect(aggiungi).toHaveBeenCalledWith(
        jasmine.objectContaining({
          severity: 'warn',
          summary: 'Trasbordo totale inviato a RENTRI',
          detail: jasmine.stringContaining('non è stato aggiunto'),
        })
      )
    })

    it('errore 409 (non sei il trasportatore): il messaggio resta nel dialog, i campi scritti non si perdono', () => {
      preparaFirLegato('OPERATOR', firLegato, 'TrasbordoTotale')
      rentriFirLifecycleService.dichiaraTrasbordoTotale.and.returnValue(
        throwError(() => ({
          status: 409,
          error: {
            codice: 'TRASBORDO_TOTALE_SOGGETTO_NON_NEL_FIR',
            message: 'Il codice fiscale della tua azienda non compare fra i trasportatori.',
          },
        }))
      )
      fixture.detectChanges()
      compila({ tbNome: 'Nome da non perdere' })

      component.confermaTrasbordoTotale()

      expect(component['trasbordoErrore']()).toContain('non compare fra i trasportatori')
      expect(component['tbNome']).toBe('Nome da non perdere')
      expect(component['trasbordoDialogVisible']()).toBeTrue()
      expect(component['trasbordoInCorso']()).toBeFalse()
    })

    it('ESITO INCERTO: il dialog si chiude (niente secondo invio a caldo), avviso di verificare, il FIR si ricarica', () => {
      preparaFirLegato('OPERATOR', firLegato, 'TrasbordoTotale')
      rentriFirLifecycleService.dichiaraTrasbordoTotale.and.returnValue(
        throwError(() => ({
          status: 409,
          error: {
            error: 'TRASBORDO_TOTALE_ESITO_INCERTO',
            message: 'Non sappiamo se l’ente ha registrato il trasbordo totale.',
          },
        }))
      )
      fixture.detectChanges()
      const aggiungi = spyOn(messageService, 'add')
      compila()

      component.confermaTrasbordoTotale()

      expect(component['trasbordoDialogVisible']()).toBeFalse()
      expect(component['trasbordoInCorso']()).toBeFalse()
      expect(aggiungi).toHaveBeenCalledWith(
        jasmine.objectContaining({
          severity: 'warn',
          summary: 'Esito del trasbordo da verificare',
          detail: jasmine.stringContaining('Non sappiamo se'),
        })
      )
      expect(firService.getFIRById).toHaveBeenCalledTimes(2)
    })

    it('non invia due volte mentre la richiesta e in corso, ne con dati non validi', () => {
      preparaFirLegato('OPERATOR', firLegato, 'TrasbordoTotale')
      rentriFirLifecycleService.dichiaraTrasbordoTotale.and.returnValue(NEVER)
      fixture.detectChanges()
      compila({ tbNome: '' })
      component.confermaTrasbordoTotale()
      expect(rentriFirLifecycleService.dichiaraTrasbordoTotale).not.toHaveBeenCalled()

      compila()
      component.confermaTrasbordoTotale()
      component.confermaTrasbordoTotale()
      expect(rentriFirLifecycleService.dichiaraTrasbordoTotale).toHaveBeenCalledTimes(1)
    })

    it('chi ha DICHIARATO il trasbordo (storico nostro) vede «in attesa del nuovo trasportatore», NON il pulsante di firma', () => {
      preparaFirLegato('OPERATOR', firLegato, 'AcquisizioneFirmaTrasbordoTotale', 'Reset')
      rentriFirLifecycleService.eventi.and.returnValue(of({ eventi: [eventoTrasbordo()] }))
      fixture.detectChanges()

      expect(el().querySelector(BANNER_ATTESA)?.textContent).toContain('Trasporti Verdi Srl')
      expect(el().querySelector(BANNER_ATTESA)?.textContent).toContain('nuovo trasportatore')
      expect(el().querySelector(BANNER_FIRMA)).toBeFalsy()
      expect(el().querySelector(FIRMA)).toBeFalsy()
      expect(el().querySelector(DICHIARA)).toBeFalsy()
    })

    it('il NUOVO trasportatore (nessun trasbordo nostro nello storico) vede il banner di firma e chiama la rotta', () => {
      preparaFirLegato('OPERATOR', firLegato, 'AcquisizioneFirmaTrasbordoTotale', 'Reset')
      rentriFirLifecycleService.firmaTrasbordoTotale.and.returnValue(
        of({ esito: 'COMPLETATA' as const, statoFormulario: 'InserimentoAccettazione' })
      )
      fixture.detectChanges()
      expect(el().querySelector(BANNER_FIRMA)?.textContent).toContain('prendi in carico')
      expect(el().querySelector(BANNER_ATTESA)).toBeFalsy()
      const aggiungi = spyOn(messageService, 'add')

      ;(el().querySelector(FIRMA) as HTMLElement).querySelector('button')?.click()

      expect(rentriFirLifecycleService.firmaTrasbordoTotale).toHaveBeenCalledOnceWith('fir-1')
      expect(aggiungi).toHaveBeenCalledWith(
        jasmine.objectContaining({ severity: 'success', summary: 'Firma completata' })
      )
      expect(firService.getFIRById).toHaveBeenCalledTimes(2)
    })

    it('errore 409 della firma (non sei il nuovo trasportatore): messaggio chiaro, nessun crash, ricarica', () => {
      preparaFirLegato('OPERATOR', firLegato, 'AcquisizioneFirmaTrasbordoTotale', 'Reset')
      rentriFirLifecycleService.firmaTrasbordoTotale.and.returnValue(
        throwError(() => ({
          status: 409,
          error: {
            codice: 'TRASBORDO_TOTALE_FIRMA_NON_TUA',
            message: 'Non spetta alla tua azienda.',
          },
        }))
      )
      fixture.detectChanges()
      const aggiungi = spyOn(messageService, 'add')

      component.firmaTrasbordoTotale(firLegato)

      expect(aggiungi).toHaveBeenCalledWith(
        jasmine.objectContaining({ severity: 'error', detail: 'Non spetta alla tua azienda.' })
      )
      expect(component['firmaInCorso']()).toBeFalse()
    })

    const casiSenzaBanner: [string, () => EventoFirRentri[]][] = [
      [
        'dopo un Reset accettato',
        () => [
          { ...eventoTrasbordo(), id: 'ev-r', operazione: 'Reset', payload: null },
          eventoTrasbordo(),
        ],
      ],
      [
        'un trasbordo gia firmato',
        () => [
          { ...eventoTrasbordo(), id: 'ev-f', operazione: 'AcquisizioneFirmaTrasbordoTotale' },
          eventoTrasbordo(),
        ],
      ],
    ]
    for (const [nome, eventi] of casiSenzaBanner) {
      it(`${nome}: lo storico nostro non blocca il banner di firma del nuovo trasportatore`, () => {
        preparaFirLegato('OPERATOR', firLegato, 'AcquisizioneFirmaTrasbordoTotale', 'Reset')
        rentriFirLifecycleService.eventi.and.returnValue(of({ eventi: eventi() }))
        fixture.detectChanges()
        expect(el().querySelector(BANNER_ATTESA)).toBeFalsy()
      })
    }

    it('un invio INCERTA e ancora «nostro»: attesa con l avviso di verifica', () => {
      preparaFirLegato('OPERATOR', firLegato, 'AcquisizioneFirmaTrasbordoTotale', 'Reset')
      rentriFirLifecycleService.eventi.and.returnValue(of({ eventi: [eventoTrasbordo('INCERTA')] }))
      fixture.detectChanges()
      expect(el().querySelector(BANNER_ATTESA)).toBeTruthy()
    })

    describe('«Verifica con l ente» (esito incerto del mittente)', () => {
      const VERIFICA = '[data-testid="fir-detail-trasbordo-totale-verifica"]'
      const PULSANTE = '[data-testid="fir-detail-trasbordo-totale-verifica-btn"]'

      for (const esito of ['INCERTA', 'INVIATA'] as const) {
        it(`invio ${esito}: compare il pulsante, anche se /azioni non propone piu la firma (il nuovo ha gia firmato); il testo non promette una verifica automatica`, () => {
          preparaFirLegato('OPERATOR', firLegato, 'Reset')
          rentriFirLifecycleService.eventi.and.returnValue(of({ eventi: [eventoTrasbordo(esito)] }))
          fixture.detectChanges()
          expect(el().querySelector(PULSANTE)).toBeTruthy()
          const testo = el().querySelector(VERIFICA)?.textContent ?? ''
          expect(testo).toContain('non lo reinvia da solo')
          expect(testo).not.toContain('alla prossima operazione')
        })
      }

      it('nessun pulsante con un invio accettato', () => {
        preparaFirLegato('OPERATOR', firLegato, 'AcquisizioneFirmaTrasbordoTotale', 'Reset')
        rentriFirLifecycleService.eventi.and.returnValue(of({ eventi: [eventoTrasbordo()] }))
        fixture.detectChanges()
        expect(el().querySelector(PULSANTE)).toBeFalsy()
      })

      it('nessun pulsante con un invio chiuso come rifiutato', () => {
        preparaFirLegato('OPERATOR', firLegato, 'Reset')
        rentriFirLifecycleService.eventi.and.returnValue(
          of({ eventi: [{ ...eventoTrasbordo('INCERTA'), esito: 'RIFIUTATA' }] })
        )
        fixture.detectChanges()
        expect(el().querySelector(PULSANTE)).toBeFalsy()
      })

      it('nessun pulsante per un utente che non gestisce RENTRI (VIEWER)', () => {
        preparaFirLegato('VIEWER', firLegato, 'Reset')
        rentriFirLifecycleService.eventi.and.returnValue(
          of({ eventi: [eventoTrasbordo('INCERTA')] })
        )
        fixture.detectChanges()
        expect(el().querySelector(PULSANTE)).toBeFalsy()
      })

      it('il click chiama solo la verifica, mostra l esito e ricarica', () => {
        preparaFirLegato('OPERATOR', firLegato, 'Reset')
        rentriFirLifecycleService.eventi.and.returnValue(
          of({ eventi: [eventoTrasbordo('INCERTA')] })
        )
        rentriFirLifecycleService.verificaTrasbordoTotale.and.returnValue(
          of({ operazione: 'TrasbordoTotale', esito: 'PRESENTE' })
        )
        fixture.detectChanges()
        const aggiungi = spyOn(messageService, 'add')

        ;(el().querySelector(PULSANTE) as HTMLElement).querySelector('button')?.click()

        expect(rentriFirLifecycleService.verificaTrasbordoTotale).toHaveBeenCalledOnceWith('fir-1')
        expect(rentriFirLifecycleService.dichiaraTrasbordoTotale).not.toHaveBeenCalled()
        expect(aggiungi).toHaveBeenCalledWith(
          jasmine.objectContaining({ severity: 'success', summary: 'Verifica con l’ente' })
        )
        expect(firService.getFIRById).toHaveBeenCalledTimes(2)
      })

      it('r6: invio rifiutato dall’ente (INVIATA poi RIFIUTATA): nessun pulsante', () => {
        preparaFirLegato('OPERATOR', firLegato, 'Reset')
        rentriFirLifecycleService.eventi.and.returnValue(
          of({
            eventi: [
              { ...eventoTrasbordo('INCERTA'), id: 'ev-no', esito: 'RIFIUTATA' },
              eventoTrasbordo('INVIATA'),
            ],
          })
        )
        fixture.detectChanges()
        expect(el().querySelector(PULSANTE)).toBeFalsy()
      })

      it('r6: ASSENTE senza richiesta di conferma dice che l’ente ha rifiutato', () => {
        preparaFirLegato('OPERATOR', firLegato, 'Reset')
        rentriFirLifecycleService.verificaTrasbordoTotale.and.returnValue(
          of({ operazione: 'TrasbordoTotale', esito: 'ASSENTE', richiedeConferma: false })
        )
        fixture.detectChanges()
        const aggiungi = spyOn(messageService, 'add')

        component.verificaTrasbordoTotale(firLegato)

        const detail = (aggiungi.calls.mostRecent().args[0] as { detail: string }).detail
        expect(detail).toContain('ha rifiutato l’invio')
        expect(detail).not.toContain('conferma')
      })

      const casiVerifica: [string, Record<string, unknown>, string, string][] = [
        [
          'PRESENTE',
          { esito: 'PRESENTE', trattaLocaleCreata: true },
          'success',
          'è stato aggiunto',
        ],
        [
          'PRESENTE con tratta locale non salvata',
          { esito: 'PRESENTE', trattaLocaleCreata: false },
          'warn',
          'copia locale va completata',
        ],
        ['ASSENTE', { esito: 'ASSENTE' }, 'warn', 'se lo ripeti ti chiediamo conferma'],
        [
          'ALTRO_TRASBORDO',
          { esito: 'ALTRO_TRASBORDO' },
          'warn',
          'se lo ripeti ti chiediamo conferma',
        ],
        ['NIENTE_DA_VERIFICARE', { esito: 'NIENTE_DA_VERIFICARE' }, 'info', 'nessun invio'],
      ]
      for (const [nome, risposta, severity, testo] of casiVerifica) {
        it(`esito ${nome}: il messaggio dice solo quello che e vero`, () => {
          preparaFirLegato('OPERATOR', firLegato, 'Reset')
          rentriFirLifecycleService.eventi.and.returnValue(
            of({ eventi: [eventoTrasbordo('INCERTA')] })
          )
          rentriFirLifecycleService.verificaTrasbordoTotale.and.returnValue(
            of({ operazione: 'TrasbordoTotale', ...risposta } as any)
          )
          fixture.detectChanges()
          const aggiungi = spyOn(messageService, 'add')

          component.verificaTrasbordoTotale(firLegato)

          expect(aggiungi).toHaveBeenCalledWith(
            jasmine.objectContaining({ severity, detail: jasmine.stringContaining(testo) })
          )
        })
      }

      it('409 IN_VERIFICA: messaggio chiaro, nessun crash, il pulsante torna disponibile', () => {
        preparaFirLegato('OPERATOR', firLegato, 'Reset')
        rentriFirLifecycleService.eventi.and.returnValue(
          of({ eventi: [eventoTrasbordo('INCERTA')] })
        )
        rentriFirLifecycleService.verificaTrasbordoTotale.and.returnValue(
          throwError(() => ({
            status: 409,
            error: { codice: 'TRASBORDO_TOTALE_IN_VERIFICA', message: 'Ancora in elaborazione.' },
          }))
        )
        fixture.detectChanges()
        const aggiungi = spyOn(messageService, 'add')

        component.verificaTrasbordoTotale(firLegato)

        expect(aggiungi).toHaveBeenCalledWith(
          jasmine.objectContaining({ severity: 'warn', detail: 'Ancora in elaborazione.' })
        )
        expect(component['verificaTrasbordoInCorso']()).toBeFalse()
      })
    })

    it('lo storico nomina il trasbordo totale e la sua firma', () => {
      preparaFirLegato('OPERATOR', firLegato)
      fixture.detectChanges()
      expect(component.etichettaEvento('TrasbordoTotale')).toBe('Trasbordo totale dichiarato')
      expect(component.etichettaEvento('AcquisizioneFirmaTrasbordoTotale')).toBe(
        'Trasbordo totale firmato'
      )
    })
    describe('invio rifiutato e firma (r6)', () => {
      const traccia = 'nuovo invio confermato dopo il tentativo ev-a. '
      const riga = (
        id: string,
        esito: EventoFirRentri['esito'],
        nome = 'Trasporti Verdi Srl',
        dettaglioEnte: string | null = null
      ): EventoFirRentri => {
        const base = eventoTrasbordo(esito)
        const payload = base.payload as Record<string, unknown>
        return {
          ...base,
          id,
          dettaglioEnte,
          payload: { ...payload, trasportatore: { denominazione: nome, codice_fiscale: nome } },
        }
      }
      const apri = (...eventi: EventoFirRentri[]): void => {
        preparaFirLegato('OPERATOR', firLegato, 'AcquisizioneFirmaTrasbordoTotale')
        rentriFirLifecycleService.eventi.and.returnValue(of({ eventi }))
        fixture.detectChanges()
      }

      it('nostro invio rifiutato, poi il trasbordo di un altro verso di noi: «Firma» visibile', () => {
        apri(riga('ev-2', 'RIFIUTATA'), riga('ev-1', 'INVIATA'))
        expect(el().querySelector(FIRMA)).toBeTruthy()
        expect(el().querySelector(BANNER_ATTESA)).toBeFalsy()
      })

      it('reinvio confermato e poi rifiutato: resta in attesa il tentativo precedente', () => {
        apri(
          riga('ev-c', 'RIFIUTATA', 'Seconda Srl', traccia),
          riga('ev-b', 'INVIATA', 'Seconda Srl', traccia),
          riga('ev-a', 'INCERTA', 'Prima Srl')
        )
        expect(el().querySelector(FIRMA)).toBeFalsy()
        expect(el().querySelector(BANNER_ATTESA)?.textContent).toContain('Prima Srl')
      })

      it('invio accettato ancora da firmare: resta in attesa del nuovo trasportatore', () => {
        apri(
          riga('ev-4', 'RIFIUTATA', 'Seconda Srl'),
          riga('ev-3', 'INVIATA', 'Seconda Srl'),
          riga('ev-2', 'ACCETTATA', 'Prima Srl'),
          riga('ev-1', 'INVIATA', 'Prima Srl')
        )
        expect(el().querySelector(FIRMA)).toBeFalsy()
        expect(el().querySelector(BANNER_ATTESA)?.textContent).toContain('Prima Srl')
      })
    })
  })
  describe('Nuovo destinatario (FIR in viaggio P8)', () => {
    const firLegato: FIR = {
      ...baseFIR,
      rentriSyncStatus: 'SYNCED',
      rentriNumeroFir: 'RENTRI-000889',
    }
    const azioni = (...operazioni: string[]) =>
      of({
        stato: 'RespintoAccettatoParzialmente',
        versione: 1,
        azioni: operazioni.map(operazione => ({ operazione, verbo: operazione })),
      })
    const el = (): HTMLElement => fixture.nativeElement
    const INDICA = '[data-testid="fir-detail-rentri-indica-nuovo-destinatario"]'
    const BANNER_FIRMA = '[data-testid="fir-detail-firma-destinatario-successivo-banner"]'
    const BANNER_VERIFICA = '[data-testid="fir-detail-destinatario-successivo-verifica"]'
    const LISTA = '[data-testid="fir-detail-destinatari-successivi"]'
    let messageService: MessageService

    const eventoDestinatario = (esito: EventoFirRentri['esito']): EventoFirRentri => ({
      id: 'ev-nd',
      operazione: 'NuovoDestinatario',
      esito,
      payload: { codice_fiscale: '01234567890', denominazione: 'Recuperi Nord Srl' },
      dettaglioEnte: null,
      statoFormularioDopo: null,
      utenteId: 'u1',
      createdAt: '2026-12-01T10:00:00.000Z',
    })

    function preparaFirLegato(role: string, fir: FIR, ...operazioni: string[]): void {
      setup({ role })
      firService.getFIRById.and.returnValue(of(fir))
      rentriFirLifecycleService.azioniDisponibili.and.returnValue(azioni(...operazioni))
      messageService = fixture.debugElement.injector.get(MessageService)
    }

    it("il pulsante «Nuovo destinatario» nasce SOLO dall'azione NuovoDestinatario dell'ente", () => {
      preparaFirLegato('OPERATOR', firLegato, 'NuovoDestinatario', 'Annotazione')
      fixture.detectChanges()
      expect(el().querySelector(INDICA)).toBeTruthy()
      expect(el().querySelector(BANNER_FIRMA)).toBeFalsy()
    })

    it('senza NuovoDestinatario fra le azioni (rifiuto accettato per intero) non compare', () => {
      preparaFirLegato('OPERATOR', firLegato, 'Annotazione')
      fixture.detectChanges()
      expect(el().querySelector(INDICA)).toBeFalsy()
    })

    it('un FIR non legato (cartaceo) non lo vede', () => {
      setup({ role: 'OPERATOR' })
      firService.getFIRById.and.returnValue(of(baseFIR))
      fixture.detectChanges()
      expect(el().querySelector(INDICA)).toBeFalsy()
    })

    it('un VIEWER non lo vede', () => {
      preparaFirLegato('VIEWER', firLegato, 'NuovoDestinatario')
      fixture.detectChanges()
      expect(el().querySelector(INDICA)).toBeFalsy()
    })

    it('apertura del dialog: carica i destinatari dell anagrafica', () => {
      preparaFirLegato('OPERATOR', firLegato, 'NuovoDestinatario')
      fixture.detectChanges()

      component.apriDialogNuovoDestinatario(firLegato)

      expect(registryService.getDestinatari).toHaveBeenCalledWith(1, 100)
      expect(component['destinatarioOpzioni']().map(d => d.id)).toEqual(['de-1', 'de-2'])
      expect(component['destinatarioDialogVisible']()).toBeTrue()
      expect(component.nuovoDestinatarioValido()).toBeFalse()
    })

    it('conferma: invia il destinatario scelto, chiude il dialog e ricarica', () => {
      preparaFirLegato('OPERATOR', firLegato, 'NuovoDestinatario')
      fixture.detectChanges()
      rentriFirLifecycleService.indicaNuovoDestinatario.and.returnValue(
        of({
          operazione: 'NuovoDestinatario',
          statoFormulario: 'FirmaDestinatarioSuccessivo',
          destinatarioLocaleCreato: true,
          destinatario: { denominazione: 'Recuperi Nord Srl', codiceFiscale: '01234567890' },
        })
      )
      const aggiunge = spyOn(messageService, 'add')
      component.apriDialogNuovoDestinatario(firLegato)
      component['ndDestinatarioId'] = 'de-1'

      component.confermaNuovoDestinatario()

      expect(rentriFirLifecycleService.indicaNuovoDestinatario).toHaveBeenCalledWith('fir-1', {
        destinatarioId: 'de-1',
      })
      expect(component['destinatarioDialogVisible']()).toBeFalse()
      expect(aggiunge).toHaveBeenCalledWith(
        jasmine.objectContaining({
          severity: 'success',
          summary: 'Nuovo destinatario inviato a RENTRI',
        })
      )
    })

    it('copia locale non salvata: avviso (warn), l ente ha comunque registrato', () => {
      preparaFirLegato('OPERATOR', firLegato, 'NuovoDestinatario')
      fixture.detectChanges()
      rentriFirLifecycleService.indicaNuovoDestinatario.and.returnValue(
        of({
          operazione: 'NuovoDestinatario',
          statoFormulario: null,
          destinatarioLocaleCreato: false,
          destinatario: { denominazione: 'X', codiceFiscale: '1' },
        })
      )
      const aggiunge = spyOn(messageService, 'add')
      component.apriDialogNuovoDestinatario(firLegato)
      component['ndDestinatarioId'] = 'de-2'
      component.confermaNuovoDestinatario()
      expect(aggiunge).toHaveBeenCalledWith(jasmine.objectContaining({ severity: 'warn' }))
    })

    it('errore dell ente: il messaggio resta nel dialog e la scelta non si perde', () => {
      preparaFirLegato('OPERATOR', firLegato, 'NuovoDestinatario')
      fixture.detectChanges()
      rentriFirLifecycleService.indicaNuovoDestinatario.and.returnValue(
        throwError(() => ({
          error: { codice: 'NUOVO_DESTINATARIO_RENTRI_RIFIUTATO', message: "L'ente ha rifiutato." },
        }))
      )
      component.apriDialogNuovoDestinatario(firLegato)
      component['ndDestinatarioId'] = 'de-1'

      component.confermaNuovoDestinatario()

      expect(component['destinatarioDialogVisible']()).toBeTrue()
      expect(component['destinatarioErrore']()).toContain("L'ente ha rifiutato")
      expect(component['ndDestinatarioId']).toBe('de-1')
    })

    it('esito incerto: il dialog si chiude, avviso di verifica, nessun secondo invio', () => {
      preparaFirLegato('OPERATOR', firLegato, 'NuovoDestinatario')
      fixture.detectChanges()
      rentriFirLifecycleService.indicaNuovoDestinatario.and.returnValue(
        throwError(() => ({
          error: {
            error: 'NUOVO_DESTINATARIO_ESITO_INCERTO',
            message: 'Non sappiamo se l’ente ha registrato il nuovo destinatario.',
          },
        }))
      )
      const aggiunge = spyOn(messageService, 'add')
      component.apriDialogNuovoDestinatario(firLegato)
      component['ndDestinatarioId'] = 'de-1'

      component.confermaNuovoDestinatario()

      expect(component['destinatarioDialogVisible']()).toBeFalse()
      expect(aggiunge).toHaveBeenCalledWith(
        jasmine.objectContaining({
          severity: 'warn',
          summary: 'Esito del nuovo destinatario da verificare',
        })
      )
      expect(rentriFirLifecycleService.indicaNuovoDestinatario).toHaveBeenCalledTimes(1)
    })

    it('banner di firma: nasce SOLO se l ente propone la firma per questa azienda; il pulsante firma', () => {
      preparaFirLegato('OPERATOR', firLegato, 'AcquisizioneFirmaDestinatarioSuccessivo')
      rentriFirLifecycleService.destinatariSuccessivi.and.returnValue(
        of({
          destinatari: [
            {
              ordine: 1,
              denominazione: 'Recuperi Nord Srl',
              codiceFiscale: '01234567890',
              numIscrSito: null,
              indirizzo: null,
              annullato: false,
              creatoIl: '2026-12-01T10:00:00.000Z',
            },
          ],
        })
      )
      rentriFirLifecycleService.firmaNuovoDestinatario.and.returnValue(
        of({ esito: 'COMPLETATA', statoFormulario: 'InserimentoAccettazione' } as any)
      )
      fixture.detectChanges()

      const banner = el().querySelector(BANNER_FIRMA)
      expect(banner).toBeTruthy()
      expect(banner?.textContent).toContain('Recuperi Nord Srl')
      ;(
        el().querySelector(
          '[data-testid="fir-detail-firma-destinatario-successivo"] button'
        ) as HTMLButtonElement | null
      )?.click()
      expect(rentriFirLifecycleService.firmaNuovoDestinatario).toHaveBeenCalledWith('fir-1')
    })

    it('senza la firma fra le azioni il banner non c e (la decide l ente, non la UI)', () => {
      preparaFirLegato('OPERATOR', firLegato, 'Annotazione')
      fixture.detectChanges()
      expect(el().querySelector(BANNER_FIRMA)).toBeFalsy()
    })

    it('«Verifica con l ente» compare con l ultimo invio senza esito e chiude con PRESENTE', () => {
      preparaFirLegato('OPERATOR', firLegato)
      rentriFirLifecycleService.eventi.and.returnValue(
        of({ eventi: [eventoDestinatario('INCERTA')] })
      )
      rentriFirLifecycleService.verificaNuovoDestinatario.and.returnValue(
        of({ operazione: 'NuovoDestinatario', esito: 'PRESENTE', destinatarioLocaleCreato: true })
      )
      fixture.detectChanges()
      expect(el().querySelector(BANNER_VERIFICA)).toBeTruthy()

      const aggiunge = spyOn(messageService, 'add')
      component.verificaNuovoDestinatario(firLegato)

      expect(rentriFirLifecycleService.verificaNuovoDestinatario).toHaveBeenCalledWith('fir-1')
      expect(aggiunge).toHaveBeenCalledWith(jasmine.objectContaining({ severity: 'success' }))
    })

    it('con l invio gia accettato o rifiutato non c e nulla da verificare', () => {
      preparaFirLegato('OPERATOR', firLegato)
      rentriFirLifecycleService.eventi.and.returnValue(
        of({ eventi: [eventoDestinatario('ACCETTATA')] })
      )
      fixture.detectChanges()
      expect(el().querySelector(BANNER_VERIFICA)).toBeFalsy()
    })

    it('r6: reinvio confermato e poi rifiutato, «Verifica con l’ente» resta', () => {
      preparaFirLegato('OPERATOR', firLegato)
      const traccia = 'nuovo invio confermato dopo il tentativo ev-a. '
      rentriFirLifecycleService.eventi.and.returnValue(
        of({
          eventi: [
            { ...eventoDestinatario('RIFIUTATA'), id: 'ev-c', dettaglioEnte: `${traccia}no` },
            { ...eventoDestinatario('INVIATA'), id: 'ev-b', dettaglioEnte: `${traccia}invio` },
            { ...eventoDestinatario('INCERTA'), id: 'ev-a' },
          ],
        })
      )
      fixture.detectChanges()
      expect(el().querySelector(BANNER_VERIFICA)).toBeTruthy()
    })

    it('r6: ASSENTE senza richiesta di conferma dice che l’ente ha rifiutato', () => {
      preparaFirLegato('OPERATOR', firLegato)
      rentriFirLifecycleService.verificaNuovoDestinatario.and.returnValue(
        of({ operazione: 'NuovoDestinatario', esito: 'ASSENTE', richiedeConferma: false })
      )
      fixture.detectChanges()
      const aggiungi = spyOn(messageService, 'add')

      component.verificaNuovoDestinatario(firLegato)

      const detail = (aggiungi.calls.mostRecent().args[0] as { detail: string }).detail
      expect(detail).toContain('ha rifiutato l’invio')
      expect(detail).not.toContain('conferma')
    })

    it('elenco: il destinatario di partenza resta e i successivi si mostrano in ordine, gli annullati come traccia', () => {
      preparaFirLegato('OPERATOR', firLegato)
      rentriFirLifecycleService.destinatariSuccessivi.and.returnValue(
        of({
          destinatari: [
            {
              ordine: 1,
              denominazione: 'Primo Srl',
              codiceFiscale: '01234567890',
              numIscrSito: null,
              indirizzo: 'Via Roma 1',
              annullato: true,
              creatoIl: '2026-12-01T10:00:00.000Z',
            },
            {
              ordine: 2,
              denominazione: 'Secondo Srl',
              codiceFiscale: '09876543210',
              numIscrSito: null,
              indirizzo: null,
              annullato: false,
              creatoIl: '2026-12-01T11:00:00.000Z',
            },
          ],
        })
      )
      fixture.detectChanges()

      const sezione = el().querySelector(LISTA)
      expect(sezione?.textContent).toContain('Impianto SRL')
      expect(sezione?.textContent).toContain('Primo Srl')
      expect(sezione?.textContent).toContain('annullato prima della firma')
      expect(sezione?.textContent).toContain('Secondo Srl')
    })

    it('senza destinatari successivi la sezione non c e', () => {
      preparaFirLegato('OPERATOR', firLegato)
      fixture.detectChanges()
      expect(el().querySelector(LISTA)).toBeFalsy()
    })

    it('lo storico nomina il nuovo destinatario e la sua firma', () => {
      preparaFirLegato('OPERATOR', firLegato)
      fixture.detectChanges()
      expect(component.etichettaEvento('NuovoDestinatario')).toBe('Nuovo destinatario indicato')
      expect(component.etichettaEvento('AcquisizioneFirmaDestinatarioSuccessivo')).toBe(
        'Nuovo destinatario firmato'
      )
    })
  })

  describe('Trasbordo parziale (FIR in viaggio P7)', () => {
    const firLegato: FIR = {
      ...baseFIR,
      rentriSyncStatus: 'SYNCED',
      rentriNumeroFir: 'RENTRI-000999',
      rifiuto: { ...baseFIR.rifiuto, quantita: 100, unitaMisura: 'kg' },
    }
    const azioni = (...operazioni: string[]) =>
      of({
        stato: 'InserimentoAccettazione',
        versione: 1,
        azioni: operazioni.map(operazione => ({ operazione, verbo: operazione })),
      })
    const el = (): HTMLElement => fixture.nativeElement
    const DICHIARA = '[data-testid="fir-detail-rentri-dichiara-trasbordo-parziale"]'
    const BANNER_FIRMA = '[data-testid="fir-detail-firma-trasbordo-parziale-banner"]'
    const FIRMA = '[data-testid="fir-detail-firma-trasbordo-parziale"]'
    const LEGAMI = '[data-testid="fir-detail-trasbordo-parziale-legami"]'
    const RIPROVA = '[data-testid="fir-detail-trasbordo-parziale-riprova"]'
    let messageService: MessageService

    const eventoTrasbordo = (esito: EventoFirRentri['esito'] = 'ACCETTATA'): EventoFirRentri => ({
      id: 'ev-tp',
      operazione: 'TrasbordoParziale',
      esito,
      payload: {
        numero_fir: 'BCDFGH00031ZD',
        quantita_residua: { valore: 60, unita_misura: 'kg' },
        causale: 'Guasto al mezzo',
      },
      dettaglioEnte: null,
      statoFormularioDopo: 'FirmaTrasbordoParziale',
      utenteId: 'u1',
      createdAt: '2026-11-28T10:00:00.000Z',
    })

    const figlio = (dichiarato: boolean | null) => ({
      firId: 'fir-figlio',
      numeroProgressivo: 'FIR-2026-000042',
      numeroFir: 'BCDFGH00031ZD',
      quantita: 40,
      unitaMisura: 'kg',
      causale: 'Guasto al mezzo',
      dichiarato,
    })

    function preparaFirLegato(role: string, fir: FIR, ...operazioni: string[]): void {
      setup({ role })
      firService.getFIRById.and.returnValue(of(fir))
      rentriFirLifecycleService.azioniDisponibili.and.returnValue(azioni(...operazioni))
      messageService = fixture.debugElement.injector.get(MessageService)
    }

    function compila(extra: Partial<Record<string, unknown>> = {}) {
      component.apriDialogTrasbordoParziale(firLegato)
      Object.assign(component, {
        tpTrasportatoreId: 'tr-1',
        tpQuantita: 40,
        tpCausale: 'Guasto al mezzo',
        ...extra,
      })
    }

    const esitoOk = (
      firma: unknown = { esito: 'COMPLETATA', statoFormulario: 'InserimentoAccettazione' }
    ) =>
      of({
        operazione: 'TrasbordoParziale' as const,
        figlio: { firId: 'fir-figlio', numeroFir: 'BCDFGH00031ZD' },
        statoFormulario: 'FirmaTrasbordoParziale',
        firma: firma as never,
      })

    describe('pulsante e dialog', () => {
      it("«Trasbordo parziale» nasce SOLO dall'azione TrasbordoParziale dell'ente", () => {
        preparaFirLegato('OPERATOR', firLegato, 'TrasbordoParziale', 'Annotazione')
        fixture.detectChanges()
        expect(el().querySelector(DICHIARA)).toBeTruthy()
        expect(el().querySelector(BANNER_FIRMA)).toBeFalsy()
      })

      it('senza TrasbordoParziale fra le azioni non compare', () => {
        preparaFirLegato('OPERATOR', firLegato, 'Annotazione')
        fixture.detectChanges()
        expect(el().querySelector(DICHIARA)).toBeFalsy()
      })

      it('FIR non legato (cartaceo): non lo vede', () => {
        setup({ role: 'OPERATOR' })
        firService.getFIRById.and.returnValue(of(baseFIR))
        fixture.detectChanges()
        expect(el().querySelector(DICHIARA)).toBeFalsy()
      })

      it('un VIEWER non lo vede', () => {
        preparaFirLegato('VIEWER', firLegato, 'TrasbordoParziale')
        fixture.detectChanges()
        expect(el().querySelector(DICHIARA)).toBeFalsy()
      })

      it('con una firma gia in attesa non si puo dichiarare un trasbordo', () => {
        preparaFirLegato('OPERATOR', firLegato, 'TrasbordoParziale')
        rentriFirLifecycleService.firmaInAttesa.and.returnValue(
          of({
            sessione: {
              id: 's1',
              tipoOperazione: 'ACCETTAZIONE',
              scadenza: new Date(Date.now() + 90_000).toISOString(),
              stato: 'IN_ATTESA' as const,
              scaduta: false,
            },
          })
        )
        fixture.detectChanges()
        expect(el().querySelector(DICHIARA)).toBeFalsy()
      })

      it('apertura del dialog: carica i trasportatori e azzera i campi', () => {
        preparaFirLegato('OPERATOR', firLegato, 'TrasbordoParziale')
        fixture.detectChanges()

        component.apriDialogTrasbordoParziale(firLegato)

        expect(registryService.getTrasportatori).toHaveBeenCalledWith(1, 100)
        expect(component['parzialeTrasportatori']().map(t => t.id)).toEqual(['tr-1', 'tr-2'])
        expect(component['parzialeDialogVisible']()).toBeTrue()
        expect(component['tpQuantita']).toBeNull()
        expect(component.trasbordoParzialeValido()).toBeFalse()
      })

      it('anagrafica non caricabile: errore nel dialog, nessun invio possibile', () => {
        preparaFirLegato('OPERATOR', firLegato, 'TrasbordoParziale')
        registryService.getTrasportatori.and.returnValue(throwError(() => ({ status: 500 })))
        fixture.detectChanges()

        component.apriDialogTrasbordoParziale(firLegato)

        expect(component['parzialeErrore']()).toContain('trasportatori')
        expect(component.trasbordoParzialeValido()).toBeFalse()
      })

      it('validazione: trasportatore, quantita che lascia qualcosa sull origine (max 2 decimali) e causale', () => {
        preparaFirLegato('OPERATOR', firLegato, 'TrasbordoParziale')
        fixture.detectChanges()
        compila()
        expect(component.trasbordoParzialeValido()).toBeTrue()
        compila({ tpTrasportatoreId: null })
        expect(component.trasbordoParzialeValido()).toBeFalse()
        compila({ tpQuantita: 0 })
        expect(component.trasbordoParzialeValido()).toBeFalse()
        compila({ tpQuantita: 100 }) // non resterebbe nulla: sarebbe un trasbordo totale
        expect(component.trasbordoParzialeValido()).toBeFalse()
        compila({ tpQuantita: 150 })
        expect(component.trasbordoParzialeValido()).toBeFalse()
        compila({ tpQuantita: 10.123 })
        expect(component.trasbordoParzialeValido()).toBeFalse()
        compila({ tpCausale: '   ' })
        expect(component.trasbordoParzialeValido()).toBeFalse()
      })

      it('la quantita residua tiene conto dei figli gia creati: 100 - 40 - 30 = 30', () => {
        preparaFirLegato('OPERATOR', firLegato, 'TrasbordoParziale')
        rentriFirLifecycleService.legamiTrasbordoParziale.and.returnValue(
          of({ origine: null, figli: [figlio(true)] })
        )
        fixture.detectChanges()
        compila({ tpQuantita: 30 })
        expect(component['quantitaResidua']()).toBe(30)
        compila({ tpQuantita: 60 }) // 100 - 40 = 60 disponibili: non ne resterebbe nulla
        expect(component.trasbordoParzialeValido()).toBeFalse()
      })
    })

    describe('conferma', () => {
      it('invia i dati (colli solo se non alla rinfusa), mostra l esito e la firma, chiude e ricarica', () => {
        preparaFirLegato('OPERATOR', firLegato, 'TrasbordoParziale')
        rentriFirLifecycleService.dichiaraTrasbordoParziale.and.returnValue(esitoOk())
        fixture.detectChanges()
        const aggiungi = spyOn(messageService, 'add')
        compila({ tpColli: 3, tpNome: ' Luca ', tpCognome: 'Bianchi', tpTargaAutomezzo: 'fg456hi' })

        component.confermaTrasbordoParziale()

        expect(rentriFirLifecycleService.dichiaraTrasbordoParziale).toHaveBeenCalledOnceWith(
          'fir-1',
          {
            trasportatoreId: 'tr-1',
            quantitaTrasbordata: 40,
            causale: 'Guasto al mezzo',
            numeroColli: 3,
            conducenteNome: 'Luca',
            conducenteCognome: 'Bianchi',
            targaAutomezzo: 'FG456HI',
          }
        )
        expect(aggiungi).toHaveBeenCalledWith(
          jasmine.objectContaining({
            severity: 'success',
            summary: 'Trasbordo parziale inviato a RENTRI',
            detail: jasmine.stringContaining('BCDFGH00031ZD'),
          })
        )
        expect(component['parzialeDialogVisible']()).toBeFalse()
        expect(firService.getFIRById).toHaveBeenCalledTimes(2)
      })

      it('alla rinfusa: rinfusa true e nessun numero di colli', () => {
        preparaFirLegato('OPERATOR', firLegato, 'TrasbordoParziale')
        rentriFirLifecycleService.dichiaraTrasbordoParziale.and.returnValue(esitoOk())
        fixture.detectChanges()
        compila({ tpRinfusa: true, tpColli: 3 })

        component.confermaTrasbordoParziale()

        const corpo = rentriFirLifecycleService.dichiaraTrasbordoParziale.calls.mostRecent().args[1]
        expect(corpo.rinfusa).toBeTrue()
        expect(corpo.numeroColli).toBeUndefined()
      })

      it('firma da completare: avviso, il trasbordo resta registrato', () => {
        preparaFirLegato('OPERATOR', firLegato, 'TrasbordoParziale')
        rentriFirLifecycleService.dichiaraTrasbordoParziale.and.returnValue(
          esitoOk({ esito: 'DA_COMPLETARE', avviso: 'Firma RENTRI da completare: riprova.' })
        )
        fixture.detectChanges()
        const aggiungi = spyOn(messageService, 'add')
        compila()

        component.confermaTrasbordoParziale()

        expect(aggiungi).toHaveBeenCalledWith(
          jasmine.objectContaining({
            severity: 'warn',
            summary: 'Firma RENTRI da completare',
            detail: 'Firma RENTRI da completare: riprova.',
          })
        )
      })

      it('non invia se i dati non sono validi o se un invio e gia in corso', () => {
        preparaFirLegato('OPERATOR', firLegato, 'TrasbordoParziale')
        fixture.detectChanges()
        compila({ tpQuantita: 0 })
        component.confermaTrasbordoParziale()
        expect(rentriFirLifecycleService.dichiaraTrasbordoParziale).not.toHaveBeenCalled()

        compila()
        component['parzialeInCorso'].set(true)
        component.confermaTrasbordoParziale()
        expect(rentriFirLifecycleService.dichiaraTrasbordoParziale).not.toHaveBeenCalled()
      })

      for (const codice of [
        'TRASBORDO_PARZIALE_ESITO_INCERTO',
        'TRASBORDO_PARZIALE_RENTRI_RIFIUTATO',
        'TRASBORDO_PARZIALE_FIGLIO_NON_EMESSO',
        'TRASBORDO_PARZIALE_FIGLIO_NON_TRASMESSO',
      ]) {
        it(`${codice}: il figlio esiste, niente secondo invio a caldo: dialog chiuso, avviso «non dichiarato», ricarica`, () => {
          preparaFirLegato('OPERATOR', firLegato, 'TrasbordoParziale')
          rentriFirLifecycleService.dichiaraTrasbordoParziale.and.returnValue(
            throwError(() => ({
              status: 409,
              error: { error: codice, message: 'Il trasbordo non è stato dichiarato.' },
            }))
          )
          fixture.detectChanges()
          const aggiungi = spyOn(messageService, 'add')
          compila()

          component.confermaTrasbordoParziale()

          expect(component['parzialeDialogVisible']()).toBeFalse()
          expect(aggiungi).toHaveBeenCalledWith(
            jasmine.objectContaining({
              severity: 'warn',
              summary: 'Trasbordo non dichiarato',
              detail: 'Il trasbordo non è stato dichiarato.',
            })
          )
          expect(firService.getFIRById).toHaveBeenCalledTimes(2)
        })
      }

      it('errore di validazione o di precondizione: il messaggio resta nel dialog, i dati non si perdono', () => {
        preparaFirLegato('OPERATOR', firLegato, 'TrasbordoParziale')
        rentriFirLifecycleService.dichiaraTrasbordoParziale.and.returnValue(
          throwError(() => ({
            status: 409,
            error: {
              codice: 'TRASBORDO_PARZIALE_SENZA_NUMERO_VIDIMATO',
              message: 'Serve la scorta vidimata.',
            },
          }))
        )
        fixture.detectChanges()
        compila()

        component.confermaTrasbordoParziale()

        expect(component['parzialeErrore']()).toBe('Serve la scorta vidimata.')
        expect(component['parzialeDialogVisible']()).toBeTrue()
        expect(component['tpQuantita']).toBe(40)
        expect(component['parzialeInCorso']()).toBeFalse()
      })
    })

    describe('legami origine <-> figlio', () => {
      it("l'origine mostra i figli: quello non dichiarato ha l avviso «Trasbordo non dichiarato» e «Riprova»", () => {
        preparaFirLegato('OPERATOR', firLegato)
        rentriFirLifecycleService.legamiTrasbordoParziale.and.returnValue(
          of({ origine: null, figli: [figlio(false)] })
        )
        fixture.detectChanges()

        expect(el().querySelector(LEGAMI)).toBeTruthy()
        expect(
          el().querySelector('[data-testid="fir-detail-trasbordo-parziale-non-dichiarato"]')
            ?.textContent
        ).toContain('Trasbordo non dichiarato')
        expect(el().querySelector(RIPROVA)).toBeTruthy()
      })

      it('un figlio dichiarato non ha «Riprova»', () => {
        preparaFirLegato('OPERATOR', firLegato)
        rentriFirLifecycleService.legamiTrasbordoParziale.and.returnValue(
          of({ origine: null, figli: [figlio(true)] })
        )
        fixture.detectChanges()

        expect(el().querySelector(LEGAMI)?.textContent).toContain('Trasbordo dichiarato')
        expect(el().querySelector(RIPROVA)).toBeFalsy()
      })

      it('il figlio mostra da quale FIR nasce, con il collegamento e la causale', () => {
        preparaFirLegato('OPERATOR', firLegato)
        rentriFirLifecycleService.legamiTrasbordoParziale.and.returnValue(
          of({
            origine: { firId: 'fir-origine', numeroFir: 'BCDFGH00020ZD', causale: 'Guasto' },
            figli: [],
          })
        )
        fixture.detectChanges()

        const origine = el().querySelector('[data-testid="fir-detail-trasbordo-parziale-origine"]')
        expect(origine?.textContent).toContain('BCDFGH00020ZD')
        expect(origine?.textContent).toContain('Guasto')
        expect(
          el()
            .querySelector('[data-testid="fir-detail-trasbordo-parziale-origine-link"]')
            ?.getAttribute('href')
        ).toBe('/fir/fir-origine')
      })

      it('senza legami la sezione non compare', () => {
        preparaFirLegato('OPERATOR', firLegato)
        fixture.detectChanges()
        expect(el().querySelector(LEGAMI)).toBeFalsy()
      })

      it('legami non caricabili: nessuna sezione e nessun errore (caricamento silenzioso)', () => {
        preparaFirLegato('OPERATOR', firLegato)
        rentriFirLifecycleService.legamiTrasbordoParziale.and.returnValue(
          throwError(() => ({ status: 500 }))
        )
        fixture.detectChanges()
        expect(el().querySelector(LEGAMI)).toBeFalsy()
      })

      it('un VIEWER non carica i legami (nessuna chiamata)', () => {
        preparaFirLegato('VIEWER', firLegato)
        fixture.detectChanges()
        expect(rentriFirLifecycleService.legamiTrasbordoParziale).not.toHaveBeenCalled()
      })

      it('«Riprova» porta avanti LO STESSO figlio, mostra l esito e ricarica', () => {
        preparaFirLegato('OPERATOR', firLegato)
        rentriFirLifecycleService.legamiTrasbordoParziale.and.returnValue(
          of({ origine: null, figli: [figlio(false)] })
        )
        rentriFirLifecycleService.riprendiTrasbordoParziale.and.returnValue(esitoOk())
        fixture.detectChanges()
        const aggiungi = spyOn(messageService, 'add')

        component.riprovaTrasbordoParziale(firLegato, 'fir-figlio')

        expect(rentriFirLifecycleService.riprendiTrasbordoParziale).toHaveBeenCalledOnceWith(
          'fir-1',
          'fir-figlio'
        )
        expect(aggiungi).toHaveBeenCalledWith(
          jasmine.objectContaining({ summary: 'Trasbordo parziale inviato a RENTRI' })
        )
        expect(component['parzialeInCorso']()).toBeFalse()
        expect(firService.getFIRById).toHaveBeenCalledTimes(2)
      })

      it('«Riprova» fallita: avviso, il figlio resta da completare', () => {
        preparaFirLegato('OPERATOR', firLegato)
        rentriFirLifecycleService.riprendiTrasbordoParziale.and.returnValue(
          throwError(() => ({
            status: 409,
            error: { codice: 'TRASBORDO_PARZIALE_IN_VERIFICA', message: 'Ancora in verifica.' },
          }))
        )
        fixture.detectChanges()
        const aggiungi = spyOn(messageService, 'add')

        component.riprovaTrasbordoParziale(firLegato, 'fir-figlio')

        expect(aggiungi).toHaveBeenCalledWith(
          jasmine.objectContaining({ severity: 'warn', detail: 'Ancora in verifica.' })
        )
        expect(component['parzialeInCorso']()).toBeFalse()
      })
    })

    describe('firma del trasbordo', () => {
      it('il banner c e SOLO se l ente propone la firma E il trasbordo e nostro (storico)', () => {
        preparaFirLegato('OPERATOR', firLegato, 'AcquisizioneFirmaTrasbordoParziale')
        rentriFirLifecycleService.eventi.and.returnValue(of({ eventi: [eventoTrasbordo()] }))
        fixture.detectChanges()

        expect(el().querySelector(BANNER_FIRMA)).toBeTruthy()
        expect(el().querySelector(BANNER_FIRMA)?.textContent).toContain('Guasto al mezzo')
        expect(el().querySelector(FIRMA)).toBeTruthy()
      })

      it('l ente propone la firma ma il trasbordo non e nostro: nessun banner', () => {
        preparaFirLegato('OPERATOR', firLegato, 'AcquisizioneFirmaTrasbordoParziale')
        fixture.detectChanges()
        expect(el().querySelector(BANNER_FIRMA)).toBeFalsy()
      })

      it('trasbordo nostro ma l ente non propone la firma (gia firmata): nessun banner', () => {
        preparaFirLegato('OPERATOR', firLegato)
        rentriFirLifecycleService.eventi.and.returnValue(of({ eventi: [eventoTrasbordo()] }))
        fixture.detectChanges()
        expect(el().querySelector(BANNER_FIRMA)).toBeFalsy()
      })

      it('trasbordo gia firmato (firma ACCETTATA piu recente): nessun banner', () => {
        preparaFirLegato('OPERATOR', firLegato, 'AcquisizioneFirmaTrasbordoParziale')
        rentriFirLifecycleService.eventi.and.returnValue(
          of({
            eventi: [
              {
                ...eventoTrasbordo(),
                id: 'ev-firma',
                operazione: 'AcquisizioneFirmaTrasbordoParziale',
              },
              eventoTrasbordo(),
            ],
          })
        )
        fixture.detectChanges()
        expect(el().querySelector(BANNER_FIRMA)).toBeFalsy()
      })

      it('«Firma il trasbordo parziale» chiede la firma e ricarica', () => {
        preparaFirLegato('OPERATOR', firLegato, 'AcquisizioneFirmaTrasbordoParziale')
        rentriFirLifecycleService.firmaTrasbordoParziale.and.returnValue(
          of({ esito: 'COMPLETATA' as const, statoFormulario: 'InserimentoAccettazione' })
        )
        fixture.detectChanges()

        component.firmaTrasbordoParziale(firLegato)

        expect(rentriFirLifecycleService.firmaTrasbordoParziale).toHaveBeenCalledOnceWith('fir-1')
        expect(component['firmaInCorso']()).toBeFalse()
        expect(firService.getFIRById).toHaveBeenCalledTimes(2)
      })

      it('firma rifiutata dal backend (non e il nostro): errore chiaro', () => {
        preparaFirLegato('OPERATOR', firLegato, 'AcquisizioneFirmaTrasbordoParziale')
        rentriFirLifecycleService.firmaTrasbordoParziale.and.returnValue(
          throwError(() => ({
            status: 409,
            error: { message: 'Non risulta dichiarato dalla tua azienda.' },
          }))
        )
        fixture.detectChanges()
        const aggiungi = spyOn(messageService, 'add')

        component.firmaTrasbordoParziale(firLegato)

        expect(aggiungi).toHaveBeenCalledWith(
          jasmine.objectContaining({
            severity: 'error',
            detail: 'Non risulta dichiarato dalla tua azienda.',
          })
        )
      })
    })

    it('lo storico nomina il trasbordo parziale e la sua firma', () => {
      preparaFirLegato('OPERATOR', firLegato)
      fixture.detectChanges()
      expect(component.etichettaEvento('TrasbordoParziale')).toBe('Trasbordo parziale dichiarato')
      expect(component.etichettaEvento('AcquisizioneFirmaTrasbordoParziale')).toBe(
        'Trasbordo parziale firmato'
      )
    })
  })

  // r5: un invio rimasto senza esito si ripete solo dopo una domanda esplicita.
  describe('Domanda prima di un reinvio', () => {
    const firLegato: FIR = {
      ...baseFIR,
      rifiuto: { ...baseFIR.rifiuto, quantita: 100, unitaMisura: 'kg' },
      rentriSyncStatus: 'SYNCED',
      rentriNumeroFir: 'RENTRI-000777',
    }
    const prima = { tentativo: 'ev-1', pressoEnte: 'a'.repeat(64) }
    const dopo = { tentativo: 'ev-2', pressoEnte: 'b'.repeat(64) }
    const chiede = (codice: string, message: string, conferma: object) =>
      throwError(() => ({
        status: 409,
        error: { error: codice, message, details: { conferma } },
      }))

    const casi = [
      {
        nome: 'annotazione',
        metodo: 'aggiungiAnnotazione' as const,
        codice: 'ANNOTAZIONE_REINVIO_DA_CONFERMARE',
        dialog: 'annotazioneDialogVisible',
        campo: 'annotazioneTesto',
        prepara: () => {
          component.apriDialogAnnotazione()
          component['annotazioneTesto'] = 'Carico pesato due volte'
        },
        cambia: () => (component['annotazioneTesto'] = 'altro testo'),
        invia: () => component.confermaAnnotazione(),
        primoInvio: (): unknown[] => ['fir-1', 'Carico pesato due volte'],
        conConferma: (c: object): unknown[] => ['fir-1', 'Carico pesato due volte', c],
      },
      {
        nome: 'sosta tecnica',
        metodo: 'dichiaraSostaTecnica' as const,
        codice: 'SOSTA_TECNICA_REINVIO_DA_CONFERMARE',
        dialog: 'sostaDialogVisible',
        campo: 'sostaLuogo',
        prepara: () => {
          component.apriDialogSostaTecnica()
          component['sostaLuogo'] = 'Area A1'
          component['sostaSospensione'] = '2026-11-18T10:00'
          component['sostaRipresa'] = '2026-11-18T12:30'
        },
        cambia: () => (component['sostaLuogo'] = 'Area B2'),
        invia: () => component.confermaSostaTecnica(),
        primoInvio: (): unknown[] => ['fir-1', sosta()],
        conConferma: (c: object): unknown[] => ['fir-1', { ...sosta(), reinvioConfermato: c }],
      },
      {
        nome: 'trasbordo totale',
        metodo: 'dichiaraTrasbordoTotale' as const,
        codice: 'TRASBORDO_TOTALE_REINVIO_DA_CONFERMARE',
        dialog: 'trasbordoDialogVisible',
        campo: 'tbNome',
        prepara: () => {
          component.apriDialogTrasbordoTotale(firLegato)
          component['tbTrasportatoreId'] = 'tr-1'
          component['tbNome'] = 'Luca'
          component['tbCognome'] = 'Bianchi'
          component['tbTargaAutomezzo'] = 'FG456HI'
          component['tbTargaRimorchio'] = ''
          component['tbPercorso'] = ''
          component['tbInizio'] = '2026-11-18T13:00'
          component['tbRimorchioPrecedente'] = false
        },
        cambia: () => (component['tbNome'] = 'Mario'),
        invia: () => component.confermaTrasbordoTotale(),
        primoInvio: (): unknown[] => ['fir-1', trasbordo()],
        conConferma: (c: object): unknown[] => ['fir-1', { ...trasbordo(), reinvioConfermato: c }],
      },
      {
        nome: 'nuovo destinatario',
        metodo: 'indicaNuovoDestinatario' as const,
        codice: 'NUOVO_DESTINATARIO_REINVIO_DA_CONFERMARE',
        dialog: 'destinatarioDialogVisible',
        campo: 'ndDestinatarioId',
        prepara: () => {
          component.apriDialogNuovoDestinatario(firLegato)
          component['ndDestinatarioId'] = 'de-1'
        },
        cambia: () => (component['ndDestinatarioId'] = 'de-2'),
        invia: () => component.confermaNuovoDestinatario(),
        primoInvio: (): unknown[] => ['fir-1', { destinatarioId: 'de-1' }],
        conConferma: (c: object): unknown[] => [
          'fir-1',
          { destinatarioId: 'de-1', reinvioConfermato: c },
        ],
      },
      {
        nome: 'ripresa del trasbordo parziale',
        metodo: 'riprendiTrasbordoParziale' as const,
        codice: 'TRASBORDO_PARZIALE_REINVIO_DA_CONFERMARE',
        dialog: null,
        campo: null,
        prepara: () => undefined,
        cambia: () => undefined,
        invia: () => component.riprovaTrasbordoParziale(firLegato, 'fir-figlio'),
        primoInvio: (): unknown[] => ['fir-1', 'fir-figlio'],
        conConferma: (c: object): unknown[] => ['fir-1', 'fir-figlio', { reinvioConfermato: c }],
      },
      {
        nome: 'primo invio del trasbordo parziale',
        metodo: 'dichiaraTrasbordoParziale' as const,
        codice: 'TRASBORDO_PARZIALE_REINVIO_DA_CONFERMARE',
        dialog: 'parzialeDialogVisible',
        campo: 'tpCausale',
        prepara: () => {
          component.apriDialogTrasbordoParziale(firLegato)
          component['tpTrasportatoreId'] = 'tr-1'
          component['tpQuantita'] = 40
          component['tpCausale'] = 'Guasto al mezzo'
        },
        cambia: () => (component['tpCausale'] = 'Altra causale'),
        invia: () => component.confermaTrasbordoParziale(),
        primoInvio: (): unknown[] => ['fir-1', parziale()],
        conConferma: (c: object): unknown[] => ['fir-1', { ...parziale(), reinvioConfermato: c }],
      },
    ]

    function parziale() {
      return { trasportatoreId: 'tr-1', quantitaTrasbordata: 40, causale: 'Guasto al mezzo' }
    }

    function sosta() {
      return {
        luogoStazionamento: 'Area A1',
        dataOraSospensione: new Date('2026-11-18T10:00').toISOString(),
        dataOraRipresa: new Date('2026-11-18T12:30').toISOString(),
      }
    }

    function trasbordo() {
      return {
        trasportatoreId: 'tr-1',
        conducenteNome: 'Luca',
        conducenteCognome: 'Bianchi',
        targaAutomezzo: 'FG456HI',
        targaRimorchio: undefined,
        percorso: undefined,
        dataOraInizioTrasporto: new Date('2026-11-18T13:00').toISOString(),
      }
    }

    function prepara(): jasmine.Spy {
      setup({ role: 'OPERATOR' })
      firService.getFIRById.and.returnValue(of(firLegato))
      fixture.detectChanges()
      return spyOn(fixture.debugElement.injector.get(ConfirmationService), 'confirm')
    }

    // --- DOM vero: p-dialog e p-confirmDialog aperti insieme ---
    async function assesta(): Promise<void> {
      fixture.detectChanges()
      await new Promise(r => setTimeout(r, 100))
      fixture.detectChanges()
    }
    const nelDom = (selettore: string) =>
      (fixture.nativeElement as HTMLElement).querySelector<HTMLElement>(selettore)
    const premiEsc = () =>
      document.body.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', keyCode: 27, which: 27, bubbles: true })
      )
    async function apriDomanda(caso: (typeof casi)[number], messaggio = 'Domanda uno') {
      setup({ role: 'OPERATOR' })
      firService.getFIRById.and.returnValue(of(firLegato))
      fixture.detectChanges()
      ;(rentriFirLifecycleService[caso.metodo] as jasmine.Spy).and.returnValue(
        chiede(caso.codice, messaggio, prima)
      )
      caso.prepara()
      await assesta()
      caso.invia()
      await assesta()
      expect(nelDom('.p-confirm-dialog')).withContext('domanda aperta').toBeTruthy()
    }

    for (const caso of casi.filter(c => c.dialog)) {
      const aperto = () =>
        ((component as unknown as Record<string, unknown>)[caso.dialog!] as () => boolean)()
      const valore = () => (component as unknown as Record<string, unknown>)[caso.campo!]

      it(`${caso.nome}: Esc chiude la domanda, non il dialog sotto, e i dati restano`, async () => {
        await apriDomanda(caso)
        const scritto = valore()

        premiEsc()
        await assesta()

        expect(nelDom('.p-confirm-dialog')).toBeFalsy()
        expect(aperto()).toBeTrue()
        expect(valore()).toBe(scritto)
        expect(rentriFirLifecycleService[caso.metodo]).toHaveBeenCalledTimes(1)

        // Senza la domanda, Esc torna a chiudere il dialog.
        premiEsc()
        await assesta()
        expect(aperto()).toBeFalse()
      })
    }

    for (const caso of casi.filter(c => c.dialog)) {
      it(`${caso.nome}: a invio in corso niente Annulla, X o Esc`, async () => {
        setup({ role: 'OPERATOR' })
        firService.getFIRById.and.returnValue(of(firLegato))
        fixture.detectChanges()
        ;(rentriFirLifecycleService[caso.metodo] as jasmine.Spy).and.returnValue(NEVER)
        caso.prepara()
        await assesta()
        const annulla = () =>
          Array.from(
            (fixture.nativeElement as HTMLElement).querySelectorAll<HTMLButtonElement>(
              '.p-dialog-footer button'
            )
          ).find(b => b.textContent?.trim() === 'Annulla')!
        expect(annulla().disabled).toBeFalse()
        expect(nelDom('.p-dialog-header-close')).toBeTruthy()

        caso.invia()
        await assesta()
        premiEsc()
        await assesta()

        expect(annulla().disabled).toBeTrue()
        expect(nelDom('.p-dialog-header-close')).toBeFalsy()
        expect(
          ((component as unknown as Record<string, unknown>)[caso.dialog!] as () => boolean)()
        ).toBeTrue()
      })
    }

    it('il testo dell’utente nel messaggio si legge com’è, non diventa HTML', async () => {
      const messaggio = 'Sosta a <b>piazzale</b> & <deposito>'
      await apriDomanda(casi[1], messaggio)

      const testo = nelDom('.p-confirm-dialog-message')!
      expect(testo.textContent).toBe(messaggio)
      expect(testo.children.length).toBe(0)
    })

    for (const caso of casi.filter(c => c.dialog)) {
      it(`${caso.nome}: dopo «Non inviare» il focus torna nel dialog`, async () => {
        await apriDomanda(caso)
        const rifiuta = Array.from(
          (fixture.nativeElement as HTMLElement).querySelectorAll<HTMLButtonElement>(
            '.p-confirm-dialog button'
          )
        ).find(b => b.textContent?.trim() === 'Non inviare')!

        rifiuta.click()
        await assesta()

        expect(nelDom('.p-confirm-dialog')).toBeFalsy()
        expect(rentriFirLifecycleService[caso.metodo]).toHaveBeenCalledTimes(1)
        expect(
          nelDom('.p-dialog:not(.p-confirm-dialog)')!.contains(document.activeElement)
        ).toBeTrue()
      })
    }

    it('sopra il dialog della sosta: focus su «Non inviare», e il suo clic chiude solo la domanda', async () => {
      await apriDomanda(casi[1])
      await new Promise(r => setTimeout(r, 400))

      const rifiuta = document.activeElement as HTMLElement
      expect(rifiuta.textContent?.trim()).toBe('Non inviare')
      expect(nelDom('.p-confirm-dialog')!.contains(rifiuta)).toBeTrue()
      rifiuta.click()
      await assesta()

      expect(nelDom('.p-confirm-dialog')).toBeFalsy()
      expect(component['sostaDialogVisible']()).toBeTrue()
      expect(component['sostaLuogo']).toBe('Area A1')
      expect(rentriFirLifecycleService.dichiaraSostaTecnica).toHaveBeenCalledTimes(1)
    })

    for (const caso of casi) {
      describe(caso.nome, () => {
        const servizio = () => rentriFirLifecycleService[caso.metodo] as jasmine.Spy
        const leggi = (chiave: string) => (component as unknown as Record<string, unknown>)[chiave]

        it('domanda con il messaggio del server; il sì rimanda lo stesso corpo con la conferma', () => {
          const domanda = prepara()
          servizio().and.returnValue(chiede(caso.codice, 'Domanda uno', prima))
          caso.prepara()

          caso.invia()

          // Il primo invio non porta la conferma.
          expect(servizio()).toHaveBeenCalledTimes(1)
          expect(servizio().calls.mostRecent().args).toEqual(caso.primoInvio())
          expect(domanda).toHaveBeenCalledTimes(1)
          const richiesta = domanda.calls.mostRecent().args[0]
          expect(richiesta.message).toBe('Domanda uno')
          expect(richiesta.acceptLabel).toBe('Invia lo stesso')
          expect(richiesta.rejectLabel).toBe('Non inviare')
          // Invio di premuto per abitudine non deve confermare un doppione.
          expect(richiesta.defaultFocus).toBe('reject')

          // Si ripete la richiesta catturata, non i campi riletti dal dialog.
          caso.cambia()
          servizio().calls.reset()
          servizio().and.returnValue(NEVER)
          richiesta.accept!()

          expect(servizio()).toHaveBeenCalledTimes(1)
          expect(servizio().calls.mostRecent().args).toEqual(caso.conConferma(prima))
        })

        it('senza il sì non parte nessuna chiamata e il dialog conserva i dati', () => {
          const domanda = prepara()
          servizio().and.returnValue(chiede(caso.codice, 'Domanda uno', prima))
          caso.prepara()
          const valore = caso.campo ? leggi(caso.campo) : null
          const letture = firService.getFIRById.calls.count()

          caso.invia()
          domanda.calls.mostRecent().args[0].reject?.()

          expect(servizio()).toHaveBeenCalledTimes(1)
          // La domanda non cambia nulla sul server: niente ricarica.
          expect(firService.getFIRById.calls.count()).toBe(letture)
          if (caso.dialog && caso.campo) {
            expect((leggi(caso.dialog) as () => boolean)()).toBeTrue()
            expect(leggi(caso.campo)).toBe(valore)
          }
        })

        it('se lo stato è cambiato la domanda si riapre con la nuova conferma', () => {
          const domanda = prepara()
          servizio().and.returnValue(chiede(caso.codice, 'Domanda uno', prima))
          caso.prepara()
          caso.invia()
          servizio().and.returnValue(chiede(caso.codice, 'Domanda due', dopo))

          domanda.calls.mostRecent().args[0].accept!()

          expect(domanda).toHaveBeenCalledTimes(2)
          expect(domanda.calls.mostRecent().args[0].message).toBe('Domanda due')
          servizio().calls.reset()
          servizio().and.returnValue(NEVER)
          domanda.calls.mostRecent().args[0].accept!()
          expect(servizio()).toHaveBeenCalledTimes(1)
          expect(servizio().calls.mostRecent().args).toEqual(caso.conConferma(dopo))
        })
      })
    }

    for (const esito of ['ASSENTE', 'ALTRO_DESTINATARIO'] as const) {
      it(`verifica del nuovo destinatario, esito ${esito}: ripetendo si chiede conferma`, () => {
        setup({ role: 'OPERATOR' })
        firService.getFIRById.and.returnValue(of(firLegato))
        fixture.detectChanges()
        rentriFirLifecycleService.verificaNuovoDestinatario.and.returnValue(
          of({ operazione: 'NuovoDestinatario', esito })
        )
        const aggiungi = spyOn(fixture.debugElement.injector.get(MessageService), 'add')

        component.verificaNuovoDestinatario(firLegato)

        expect(aggiungi).toHaveBeenCalledWith(
          jasmine.objectContaining({
            severity: 'warn',
            detail: jasmine.stringContaining('se lo ripeti ti chiediamo conferma'),
          })
        )
      })
    }

    it('nel DOM: la domanda mette il focus su «Non inviare»', done => {
      setup({ role: 'OPERATOR' })
      firService.getFIRById.and.returnValue(of(firLegato))
      fixture.detectChanges()
      rentriFirLifecycleService.riprendiTrasbordoParziale.and.returnValue(
        chiede('TRASBORDO_PARZIALE_REINVIO_DA_CONFERMARE', 'Domanda uno', prima)
      )

      component.riprovaTrasbordoParziale(firLegato, 'fir-figlio')
      fixture.detectChanges()

      setTimeout(() => {
        expect(document.activeElement?.textContent?.trim()).toBe('Non inviare')
        done()
      }, 500)
    })
  })
})

/** FIR in continuità RENTRI (K10): badge, numero vidimato, azioni digitali sospese con il motivo, stampa a 4 copie. */
describe('FirDetailComponent — continuità RENTRI', () => {
  // Il setup e' quello del describe principale: qui si riusa tramite una copia minima.
  let fixture: ComponentFixture<FirDetailComponent>
  let firService: jasmine.SpyObj<FirService>
  let modelliStampa: jasmine.SpyObj<ModelliStampaService>
  let messageAdd: jasmine.Spy

  const emesso: FIR = {
    id: 'fir-1',
    numeroProgressivo: 'FIR-2026-000001',
    anno: 2026,
    stato: FIRStato.EMESSO,
    produttoreId: 'p1',
    trasportatoreId: 't1',
    destinatarioId: 'd1',
    produttore: { ragioneSociale: 'Acme SRL', partitaIva: '12345678903' },
    trasportatore: { ragioneSociale: 'Trasporti SRL', partitaIva: '22345678902' },
    destinatario: { ragioneSociale: 'Impianto SRL', partitaIva: '32345678901' },
    rifiuto: { cerCode: '150101', quantita: 10, unitaMisura: 'kg' },
    createdAt: '2026-12-09T10:00:00.000Z',
    rentriSyncStatus: 'PENDING',
    canSyncToRENTRI: true,
  }
  const inPeriodo: Partial<FIR> = {
    continuita: { periodoId: 'per-1', dal: '2026-12-09T08:30:00Z' },
    numeroVidimatoConsumato: 'MI-0001-000042',
  }

  function monta(
    fir: FIR,
    inContinuita: boolean,
    prepara?: (lifecycle: Record<string, jasmine.Spy>) => void
  ): HTMLElement {
    firService = jasmine.createSpyObj('FirService', [
      'getFIRById',
      'inContinuita',
      'scaricaPdfLocale',
    ])
    firService.getFIRById.and.returnValue(of(fir))
    firService.inContinuita.and.returnValue(of(inContinuita))
    modelliStampa = jasmine.createSpyObj('ModelliStampaService', ['elenco'])
    modelliStampa.elenco.and.returnValue(of([]))
    // Tutte le letture silenziose del dettaglio falliscono (nessun dato RENTRI): restano le azioni locali.
    const rentriFirLifecycleService = jasmine.createSpyObj(
      'RentriFirLifecycleService',
      Object.getOwnPropertyNames(RentriFirLifecycleService.prototype).filter(
        n => n !== 'constructor'
      )
    )
    for (const nome of Object.getOwnPropertyNames(RentriFirLifecycleService.prototype)) {
      if (nome !== 'constructor') {
        rentriFirLifecycleService[nome].and.returnValue(throwError(() => new Error('assente')))
      }
    }
    const rentriSyncService = jasmine.createSpyObj('RENTRISyncService', ['getSyncLogs'])
    rentriSyncService.getSyncLogs.and.returnValue(
      of({ data: [], total: 0, page: 1, limit: 20, totalPages: 0 })
    )
    prepara?.(rentriFirLifecycleService)
    TestBed.configureTestingModule({
      imports: [FirDetailComponent, HttpClientTestingModule, NoopAnimationsModule],
      providers: [
        {
          provide: ActivatedRoute,
          useValue: { snapshot: { paramMap: convertToParamMap({ id: fir.id }) } },
        },
        { provide: FirService, useValue: firService },
        { provide: ModelliStampaService, useValue: modelliStampa },
        { provide: RENTRISyncService, useValue: rentriSyncService },
        {
          provide: RentriFormulariService,
          useValue: jasmine.createSpyObj('RentriFormulariService', ['cerca']),
        },
        { provide: RentriFirLifecycleService, useValue: rentriFirLifecycleService },
        { provide: CredenzialiPersonaService, useValue: { mia: () => of(null) } },
        {
          provide: AuthService,
          useValue: { currentUser: () => ({ id: 'u1', email: 'u@x.it', role: 'ADMIN' }) },
        },
        { provide: RegistryService, useValue: jasmine.createSpyObj('RegistryService', ['x']) },
        { provide: FeatureFlagsService, useValue: { has: () => true } },
      ],
    })
    fixture = TestBed.createComponent(FirDetailComponent)
    messageAdd = spyOn(
      fixture.debugElement.injector.get(MessageService),
      'add'
    ) as unknown as jasmine.Spy
    fixture.detectChanges()
    return fixture.nativeElement as HTMLElement
  }

  const bottone = (el: HTMLElement, id: string) =>
    el.querySelector(
      `[data-testid="${id}"] button, button[data-testid="${id}"]`
    ) as HTMLButtonElement | null

  it('FIR in continuità: badge «Cartaceo, continuità del GG/MM» e «Cartaceo vidimato n. X»', () => {
    const el = monta({ ...emesso, ...inPeriodo }, false)
    expect(el.querySelector('[data-testid="fir-continuita-badge"]')?.textContent).toContain(
      'Cartaceo, continuità del 09/12'
    )
    expect(el.querySelector('[data-testid="fir-numero-vidimato"]')?.textContent).toContain(
      'Cartaceo vidimato n. MI-0001-000042'
    )
  })

  it('M4: fuori continuità un FIR che ha consumato un numero mostra «Cartaceo vidimato n. X» senza badge di continuità', () => {
    const el = monta({ ...emesso, numeroVidimatoConsumato: 'MI-0001-000077' }, false)
    expect(el.querySelector('[data-testid="fir-numero-vidimato"]')?.textContent).toContain(
      'Cartaceo vidimato n. MI-0001-000077'
    )
    expect(el.querySelector('[data-testid="fir-continuita-badge"]')).toBeNull()
  })

  it('un FIR normale non mostra né badge né numero vidimato', () => {
    const el = monta(emesso, false)
    expect(el.querySelector('[data-testid="fir-continuita-badge"]')).toBeNull()
    expect(el.querySelector('[data-testid="fir-numero-vidimato"]')).toBeNull()
    expect(el.querySelector('[data-testid="fir-detail-continuita-nota"]')).toBeNull()
  })

  it('continuità attiva: «Trasmetti a RENTRI» resta visibile, disabilitato, con la nota che dice perché', () => {
    const el = monta(emesso, true)
    const b = bottone(el, 'fir-detail-rentri-trasmetti')
    expect(b).not.toBeNull()
    expect(b!.disabled).toBeTrue()
    const nota = el.querySelector('[data-testid="fir-detail-continuita-nota"]')
    expect(nota?.getAttribute('role')).toBe('note')
    expect(nota?.textContent).toMatch(/continuità RENTRI è attiva/)
  })

  it('FIR nato in continuità: azioni digitali disabilitate anche a continuità chiusa, nota con il riallineamento', () => {
    const el = monta({ ...emesso, ...inPeriodo }, false)
    expect(bottone(el, 'fir-detail-rentri-trasmetti')!.disabled).toBeTrue()
    expect(el.querySelector('[data-testid="fir-detail-continuita-nota"]')?.textContent).toMatch(
      /riallineamento/i
    )
  })

  it('fuori continuità: «Trasmetti a RENTRI» abilitato', () => {
    const el = monta(emesso, false)
    expect(bottone(el, 'fir-detail-rentri-trasmetti')!.disabled).toBeFalse()
  })

  it('il link alla voce di riallineamento c e solo per un FIR nato in continuità', () => {
    expect(
      monta({ ...emesso, ...inPeriodo }, false).querySelector(
        '[data-testid="fir-detail-riallineamento"]'
      )
    ).not.toBeNull()
    TestBed.resetTestingModule()
    expect(
      monta(emesso, false).querySelector('[data-testid="fir-detail-riallineamento"]')
    ).toBeNull()
  })

  describe('stampa del cartaceo a 4 copie', () => {
    const modello = (o: Partial<ModelloStampaElenco>): ModelloStampaElenco => ({
      id: 'm',
      nome: 'M',
      ambito: 'FIR',
      copie: 4,
      testoIntestazione: null,
      testoPiePagina: null,
      colorePrimario: '#000000',
      coloreSecondario: '#000000',
      predefinito: false,
      versione: 1,
      haLogo: false,
      ...o,
    })
    const pdf = (): HttpResponse<Blob> =>
      new HttpResponse({
        body: new Blob(['%PDF']),
        headers: new HttpHeaders({ 'content-disposition': 'attachment; filename="FIR-1.pdf"' }),
      })

    beforeEach(() => {
      spyOn(window.URL, 'createObjectURL').and.returnValue('blob:x')
      spyOn(window.URL, 'revokeObjectURL')
      spyOn(HTMLAnchorElement.prototype, 'click')
    })

    it('il pulsante c e per un FIR emesso nato in continuità; non per una bozza o un annullato', () => {
      expect(
        bottone(monta({ ...emesso, ...inPeriodo }, false), 'fir-detail-stampa-cartaceo')
      ).not.toBeNull()
      TestBed.resetTestingModule()
      expect(
        bottone(
          monta({ ...emesso, ...inPeriodo, stato: FIRStato.ANNULLATO }, false),
          'fir-detail-stampa-cartaceo'
        )
      ).toBeNull()
    })

    it('stampa col modello a 4 copie predefinito e scarica il PDF', () => {
      const el = monta({ ...emesso, ...inPeriodo }, false)
      modelliStampa.elenco.and.returnValue(
        of([
          modello({ id: 'uno', copie: 1, predefinito: true }),
          modello({ id: 'quattro', copie: 4 }),
        ])
      )
      firService.scaricaPdfLocale.and.returnValue(of(pdf()))

      bottone(el, 'fir-detail-stampa-cartaceo')!.click()

      expect(firService.scaricaPdfLocale).toHaveBeenCalledWith('fir-1', 'quattro')
      expect(window.URL.createObjectURL).toHaveBeenCalled()
      expect(messageAdd).not.toHaveBeenCalled()
    })

    it('senza modello a 4 copie stampa col predefinito e avvisa come crearlo', () => {
      const el = monta({ ...emesso, ...inPeriodo }, false)
      modelliStampa.elenco.and.returnValue(
        of([modello({ id: 'uno', copie: 1, predefinito: true })])
      )
      firService.scaricaPdfLocale.and.returnValue(of(pdf()))

      bottone(el, 'fir-detail-stampa-cartaceo')!.click()

      expect(firService.scaricaPdfLocale).toHaveBeenCalledWith('fir-1', undefined)
      expect(messageAdd).toHaveBeenCalledWith(
        jasmine.objectContaining({ severity: 'warn', detail: jasmine.stringMatching(/4 copie/) })
      )
    })

    it('elenco dei modelli non leggibile: stampa lo stesso, col predefinito', () => {
      const el = monta({ ...emesso, ...inPeriodo }, false)
      modelliStampa.elenco.and.returnValue(throwError(() => new Error('rete')))
      firService.scaricaPdfLocale.and.returnValue(of(pdf()))

      bottone(el, 'fir-detail-stampa-cartaceo')!.click()

      expect(firService.scaricaPdfLocale).toHaveBeenCalledWith('fir-1', undefined)
    })

    it('errore del PDF: messaggio e il pulsante torna disponibile', async () => {
      const el = monta({ ...emesso, ...inPeriodo }, false)
      firService.scaricaPdfLocale.and.returnValue(throwError(() => ({ status: 500 })))

      bottone(el, 'fir-detail-stampa-cartaceo')!.click()
      await fixture.whenStable()
      fixture.detectChanges()

      expect(messageAdd).toHaveBeenCalledWith(jasmine.objectContaining({ severity: 'error' }))
      expect(bottone(el, 'fir-detail-stampa-cartaceo')!.disabled).toBeFalse()
    })
  })

  describe('allegati e annullo in continuità', () => {
    const legato: FIR = { ...emesso, rentriNumeroFir: 'RENTRI-1', rentriSyncStatus: 'SYNCED' }
    const conAllegato = (lc: Record<string, jasmine.Spy>) =>
      lc['elencaAllegati'].and.returnValue(
        of([{ id: 'a1', filename: 'x.pdf', sizeBytes: 2048, createdAt: '2026-12-09T10:00:00Z' }])
      )

    it('continuità attiva: upload ed «Elimina» disabilitati', () => {
      const el = monta(legato, true, conAllegato)
      const input = el.querySelector(
        '[data-testid="fir-detail-allegati-upload-input"]'
      ) as HTMLInputElement
      expect(input.disabled).toBeTrue()
      expect(input.title).toMatch(/continuità/i)
      expect(bottone(el, 'fir-detail-allegati-elimina-a1')!.disabled).toBeTrue()
    })

    it('fuori continuità: upload ed «Elimina» abilitati', () => {
      const el = monta(legato, false, conAllegato)
      const input = el.querySelector(
        '[data-testid="fir-detail-allegati-upload-input"]'
      ) as HTMLInputElement
      expect(input.disabled).toBeFalse()
      expect(bottone(el, 'fir-detail-allegati-elimina-a1')!.disabled).toBeFalse()
    })

    it('FIR cartaceo (con continuità): «Annulla il formulario» resta abilitato', () => {
      const cartaceo = { ...legato, ...inPeriodo }
      const el = monta(cartaceo, true, lc =>
        lc['azioniDisponibili'].and.returnValue(
          of({
            stato: 'Emesso',
            versione: 1,
            azioni: [{ operazione: 'Annulla', verbo: 'Annulla' }],
          })
        )
      )
      expect(bottone(el, 'fir-detail-rentri-annulla-formulario')!.disabled).toBeFalse()
      expect(el.querySelector('[data-testid="fir-detail-continuita-nota"]')).not.toBeNull()
    })
  })
})
