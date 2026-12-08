import { HttpErrorResponse } from '@angular/common/http'
import { ComponentFixture, TestBed } from '@angular/core/testing'
import { provideNoopAnimations } from '@angular/platform-browser/animations'
import { ActivatedRoute, Router, convertToParamMap, provideRouter } from '@angular/router'
import { MessageService } from 'primeng/api'
import { of, throwError } from 'rxjs'
import { AuthService } from '../../core/services/auth.service'
import { accettaConferma, bottone, q, stabilizza } from '../clienti/tabelle/tabelle-test-utils'
import { PacchettoDettaglio, StatoPacchetto } from './conservazione.model'
import { PacchettiConservazioneService } from './pacchetti-conservazione.service'
import { PacchettoDettaglioComponent } from './pacchetto-dettaglio.component'

const SHA = 'a'.repeat(64)

const dettaglio = (
  stato: StatoPacchetto,
  extra: Partial<PacchettoDettaglio> = {}
): PacchettoDettaglio => ({
  id: 'p1',
  ambiente: 'TEST',
  tipo: 'FIR',
  chiaveNaturale: 'fir-1',
  versione: 1,
  sostituisceId: null,
  sostituito: false,
  periodoDa: '2026-01-01',
  periodoA: '2026-01-31',
  scadenzaVersamento: null,
  stato,
  motivoAnnullamento: null,
  numeroDocumenti: 1,
  dimensioneByte: 2048,
  tentativi: 1,
  prossimoTentativoIl: null,
  ultimoErroreCodice: null,
  ultimoErroreMessaggio: null,
  idVersamento: null,
  rapportoPresente: false,
  rapportoCorrisponde: null,
  presoInCaricoIl: null,
  rapportoRicevutoIl: null,
  createdAt: '2026-12-01T10:00:00Z',
  updatedAt: '2026-12-01T10:00:00Z',
  conservatore: 'fake',
  idArchivio: 'ARCH-0',
  indiceSha256: 'b'.repeat(64),
  rapportoSha256: null,
  rapportoTipoMime: null,
  rapportoFirmato: null,
  creatoDa: null,
  documenti: [
    {
      ordine: 1,
      nomeFile: 'xfir-1.xml',
      tipoMime: 'application/xml',
      dimensione: 2048,
      sha256: SHA,
      metadati: { numeroFir: '123' },
    },
  ],
  eventi: [
    {
      id: 'e1',
      tipo: 'CREATO',
      statoDa: null,
      statoA: 'DA_VERSARE',
      codice: null,
      messaggio: null,
      utenteId: null,
      creatoIl: '2026-12-01T10:00:00Z',
    },
    {
      id: 'e2',
      tipo: 'PRENOTATO',
      statoDa: 'DA_VERSARE',
      statoA: 'IN_VERSAMENTO',
      codice: null,
      messaggio: null,
      utenteId: null,
      creatoIl: '2026-12-01T10:05:00Z',
    },
  ],
  ...extra,
})

describe('PacchettoDettaglioComponent', () => {
  let fixture: ComponentFixture<PacchettoDettaglioComponent>
  let servizio: jasmine.SpyObj<PacchettiConservazioneService>

  async function crea(ruolo: string, d: PacchettoDettaglio): Promise<void> {
    servizio = jasmine.createSpyObj('PacchettiConservazioneService', [
      'dettaglio',
      'scaricaIndice',
      'scaricaRapporto',
      'riprova',
      'annulla',
      'riscaricaXfir',
    ])
    servizio.dettaglio.and.returnValue(of(d))
    await TestBed.configureTestingModule({
      imports: [PacchettoDettaglioComponent],
      providers: [
        provideNoopAnimations(),
        provideRouter([]),
        MessageService,
        { provide: PacchettiConservazioneService, useValue: servizio },
        { provide: AuthService, useValue: { currentUser: () => ({ role: ruolo }) } },
        {
          provide: ActivatedRoute,
          useValue: { paramMap: of(convertToParamMap({ id: 'p1' })) },
        },
      ],
    }).compileComponents()
    fixture = TestBed.createComponent(PacchettoDettaglioComponent)
    await stabilizza(fixture)
  }

  const conflitto = (codice: string) =>
    throwError(
      () => new HttpErrorResponse({ status: 409, error: { error: codice, message: 'english' } })
    )

  afterEach(() => fixture?.destroy())

  it('mostra impronte dei documenti, dell indice, ambiente e cronologia in ordine', async () => {
    await crea('ADMIN', dettaglio('IN_VERSAMENTO'))
    expect(q('pd-impronta-documento')?.textContent).toContain(SHA)
    expect(q('pd-impronta-indice')?.textContent).toContain('b'.repeat(64))
    expect(q('pd-ambiente')?.textContent).toContain('Test')
    const eventi = Array.from(document.body.querySelectorAll('[data-testid="pd-evento"]')).map(
      e => e.textContent
    )
    expect(eventi.length).toBe(2)
    expect(eventi[0]).toContain('Pacchetto creato')
    expect(eventi[1]).toContain('Preso in carico')
  })

  it('scarica l indice con il nome file del server', async () => {
    await crea('ADMIN', dettaglio('VERSATO'))
    servizio.scaricaIndice.and.returnValue(
      of({ blob: new Blob(['<x/>']), nomeFile: 'indice-fir-1-v1.xml', saltati: 0 })
    )
    spyOn(URL, 'createObjectURL').and.returnValue('blob:x')
    let nome = ''
    spyOn(HTMLAnchorElement.prototype, 'click').and.callFake(function (this: HTMLAnchorElement) {
      nome = this.download
    })
    bottone('pd-scarica-indice')!.click()
    // salvaFile programma la revoca dell'URL a 60 s: whenStable aspetterebbe quel timer.
    await Promise.resolve()
    expect(servizio.scaricaIndice).toHaveBeenCalledWith('p1')
    expect(nome).toBe('indice-fir-1-v1.xml')
  })

  it('il rapporto si scarica solo se presente; se non corrisponde c e l avviso', async () => {
    await crea('ADMIN', dettaglio('VERSATO'))
    expect(q('pd-scarica-rapporto')).toBeNull()
    fixture.destroy()
    TestBed.resetTestingModule()
    await crea(
      'ADMIN',
      dettaglio('CONSERVATO', { rapportoPresente: true, rapportoCorrisponde: false })
    )
    expect(q('pd-scarica-rapporto')).not.toBeNull()
    expect(q('pd-rapporto-non-corrisponde')).not.toBeNull()
  })

  for (const stato of ['RIFIUTATO', 'ERRORE_VERSAMENTO'] as const) {
    it(`«Riprova» per ADMIN da ${stato}, poi si apre la nuova versione`, async () => {
      await crea('ADMIN', dettaglio(stato))
      servizio.riprova.and.returnValue(
        of({
          id: 'p2',
          tipo: 'FIR',
          chiaveNaturale: 'fir-1',
          versione: 2,
          stato: 'DA_VERSARE',
          sostituisceId: 'p1',
        })
      )
      const router = TestBed.inject(Router)
      const nav = spyOn(router, 'navigate').and.resolveTo(true)
      bottone('pd-riprova')!.click()
      await stabilizza(fixture)
      expect(servizio.riprova).toHaveBeenCalledWith('p1')
      expect(nav).toHaveBeenCalledWith(['/conservazione/pacchetti', 'p2'])
    })
  }

  for (const stato of [
    'DA_VERSARE',
    'IN_VERSAMENTO',
    'INCERTO',
    'VERSATO',
    'CONSERVATO',
    'ANNULLATO',
  ] as const) {
    it(`nessun «Riprova» da ${stato}`, async () => {
      await crea('ADMIN', dettaglio(stato))
      expect(q('pd-riprova')).toBeNull()
    })
  }

  it('un lettore non vede «Riprova» ne «Annulla»', async () => {
    await crea('USER', dettaglio('RIFIUTATO'))
    expect(q('pd-riprova')).toBeNull()
    fixture.destroy()
    TestBed.resetTestingModule()
    await crea('USER', dettaglio('DA_VERSARE'))
    expect(q('pd-annulla')).toBeNull()
  })

  it('«Riprova» respinto con 409: messaggio in italiano', async () => {
    await crea('ADMIN', dettaglio('RIFIUTATO'))
    servizio.riprova.and.returnValue(conflitto('CLASSE_NON_CONFIGURATA'))
    bottone('pd-riprova')!.click()
    await stabilizza(fixture)
    expect(q('pd-errore')?.textContent).toContain('classe documentale')
    expect(q('pd-errore')?.textContent).not.toContain('english')
  })

  it('sorgente alterata: «bloccato: sorgente alterata», niente «Riprova»', async () => {
    await crea('ADMIN', dettaglio('ERRORE_VERSAMENTO', { ultimoErroreCodice: 'SORGENTE_ALTERATA' }))
    expect(q('pd-bloccato')?.textContent?.toLowerCase()).toContain('bloccato: sorgente alterata')
    expect(q('pd-riprova')).toBeNull()
  })

  it('sorgente alterata: «Annulla» solo ADMIN, con motivo SORGENTE_ALTERATA', async () => {
    await crea('ADMIN', dettaglio('ERRORE_VERSAMENTO', { ultimoErroreCodice: 'SORGENTE_ALTERATA' }))
    servizio.annulla.and.returnValue(
      of({ id: 'p1', stato: 'ANNULLATO', motivoAnnullamento: 'SORGENTE_ALTERATA' })
    )
    bottone('pd-annulla')!.click()
    await stabilizza(fixture)
    accettaConferma()
    await stabilizza(fixture)
    expect(servizio.annulla).toHaveBeenCalledWith('p1', { motivo: 'SORGENTE_ALTERATA' })
    fixture.destroy()
    TestBed.resetTestingModule()
    await crea('USER', dettaglio('ERRORE_VERSAMENTO', { ultimoErroreCodice: 'SORGENTE_ALTERATA' }))
    expect(q('pd-annulla')).toBeNull()
    expect(q('pd-bloccato')).not.toBeNull()
  })

  it('sorgente alterata respinta dal backend: si mostra il 409', async () => {
    await crea('ADMIN', dettaglio('ERRORE_VERSAMENTO', { ultimoErroreCodice: 'SORGENTE_ALTERATA' }))
    servizio.annulla.and.returnValue(conflitto('NON_ANNULLABILE'))
    bottone('pd-annulla')!.click()
    await stabilizza(fixture)
    accettaConferma()
    await stabilizza(fixture)
    expect(q('pd-errore')?.textContent).toContain('non si può più annullare')
  })

  it('«Annulla» da DA_VERSARE: motivo MANUALE con la nota; testo d aiuto senza dati personali, max 400', async () => {
    await crea('ADMIN', dettaglio('DA_VERSARE'))
    const aiuto = q('pd-nota-aiuto')?.textContent ?? ''
    expect(aiuto).toContain('dati personali')
    expect(aiuto).toContain('400')
    expect(q<HTMLTextAreaElement>('pd-nota')!.maxLength).toBe(400)
    servizio.annulla.and.returnValue(
      of({ id: 'p1', stato: 'ANNULLATO', motivoAnnullamento: 'MANUALE' })
    )
    const nota = q<HTMLTextAreaElement>('pd-nota')!
    nota.value = 'Archivio sbagliato'
    nota.dispatchEvent(new Event('input', { bubbles: true }))
    await stabilizza(fixture)
    bottone('pd-annulla')!.click()
    await stabilizza(fixture)
    accettaConferma()
    await stabilizza(fixture)
    expect(servizio.annulla).toHaveBeenCalledWith('p1', {
      motivo: 'MANUALE',
      nota: 'Archivio sbagliato',
    })
  })

  it('«Annulla» senza nota non manda il campo', async () => {
    await crea('ADMIN', dettaglio('DA_VERSARE'))
    servizio.annulla.and.returnValue(
      of({ id: 'p1', stato: 'ANNULLATO', motivoAnnullamento: 'MANUALE' })
    )
    bottone('pd-annulla')!.click()
    await stabilizza(fixture)
    accettaConferma()
    await stabilizza(fixture)
    expect(servizio.annulla).toHaveBeenCalledWith('p1', { motivo: 'MANUALE' })
  })

  it('«Annulla il pacchetto» chiede conferma: senza conferma non parte nessuna chiamata', async () => {
    await crea('ADMIN', dettaglio('DA_VERSARE'))
    bottone('pd-annulla')!.click()
    await stabilizza(fixture)
    expect(document.body.querySelector('.p-confirm-dialog')).not.toBeNull()
    expect(servizio.annulla).not.toHaveBeenCalled()
  })

  for (const stato of ['RIFIUTATO', 'ERRORE_VERSAMENTO'] as const) {
    it(`«Annulla» per sorgente alterata anche da ${stato} con un altro errore, con conferma`, async () => {
      await crea('ADMIN', dettaglio(stato, { ultimoErroreCodice: 'TIMEOUT' }))
      expect(q('pd-riprova')).not.toBeNull()
      servizio.annulla.and.returnValue(
        of({ id: 'p1', stato: 'ANNULLATO', motivoAnnullamento: 'SORGENTE_ALTERATA' })
      )
      bottone('pd-annulla')!.click()
      await stabilizza(fixture)
      expect(servizio.annulla).not.toHaveBeenCalled()
      accettaConferma()
      await stabilizza(fixture)
      expect(servizio.annulla).toHaveBeenCalledWith('p1', { motivo: 'SORGENTE_ALTERATA' })
    })
  }

  it('un lettore non vede «Annulla» da RIFIUTATO', async () => {
    await crea('USER', dettaglio('RIFIUTATO'))
    expect(q('pd-annulla')).toBeNull()
  })

  it('409 SORGENTE_INTEGRA: messaggio in italiano', async () => {
    await crea('ADMIN', dettaglio('RIFIUTATO'))
    servizio.annulla.and.returnValue(conflitto('SORGENTE_INTEGRA'))
    bottone('pd-annulla')!.click()
    await stabilizza(fixture)
    accettaConferma()
    await stabilizza(fixture)
    expect(q('pd-errore')?.textContent).toContain(
      'La sorgente risulta integra: il pacchetto non si può annullare per alterazione'
    )
  })

  describe('Riscarica xFIR da RENTRI', () => {
    const alterato = () =>
      dettaglio('ERRORE_VERSAMENTO', { ultimoErroreCodice: 'SORGENTE_ALTERATA' })
    const annullato = () =>
      dettaglio('ANNULLATO', { motivoAnnullamento: 'SORGENTE_ALTERATA', ultimoErroreCodice: null })

    it('compare solo per l ADMIN, su un pacchetto FIR annullato o in errore per sorgente alterata', async () => {
      await crea('ADMIN', alterato())
      expect(q('pd-riscarica-xfir')).not.toBeNull()
      fixture.destroy()
      TestBed.resetTestingModule()
      await crea('ADMIN', annullato())
      expect(q('pd-riscarica-xfir')).not.toBeNull()
      for (const [ruolo, d] of [
        ['USER', alterato()],
        ['ADMIN', dettaglio('ERRORE_VERSAMENTO', { ultimoErroreCodice: 'E_ALTRO' })],
        ['ADMIN', dettaglio('RIFIUTATO')],
        ['ADMIN', dettaglio('DA_VERSARE')],
        ['ADMIN', { ...alterato(), tipo: 'REGISTRO' as const }],
        ['ADMIN', dettaglio('ANNULLATO', { motivoAnnullamento: 'MANUALE' })],
      ] as const) {
        fixture.destroy()
        TestBed.resetTestingModule()
        await crea(ruolo, d)
        expect(q('pd-riscarica-xfir')).toBeNull()
      }
    })

    it('chiede conferma, chiama il servizio, avvisa e ricarica il dettaglio', async () => {
      await crea('ADMIN', annullato())
      servizio.riscaricaXfir.and.returnValue(of({ xfirId: 'x1', riscarico: 1 }))
      bottone('pd-riscarica-xfir')!.click()
      await stabilizza(fixture)
      expect(servizio.riscaricaXfir).not.toHaveBeenCalled()
      accettaConferma()
      await stabilizza(fixture)
      expect(servizio.riscaricaXfir).toHaveBeenCalledWith('p1')
      expect(servizio.dettaglio).toHaveBeenCalledTimes(2)
      expect(q('pd-errore')).toBeNull()
    })

    it('B1: dopo un riscarico riuscito il pulsante sparisce; sparisce anche se la cronologia ha gia l evento', async () => {
      await crea('ADMIN', annullato())
      servizio.riscaricaXfir.and.returnValue(of({ xfirId: 'x1', riscarico: 1 }))
      bottone('pd-riscarica-xfir')!.click()
      await stabilizza(fixture)
      accettaConferma()
      await stabilizza(fixture)
      expect(servizio.riscaricaXfir).toHaveBeenCalledTimes(1)
      expect(q('pd-riscarica-xfir')).toBeNull()
      fixture.destroy()
      TestBed.resetTestingModule()
      const evento = {
        id: 'e9',
        tipo: 'XFIR_RISCARICATO',
        statoDa: 'ANNULLATO' as const,
        statoA: 'ANNULLATO' as const,
        codice: 'XFIR_RISCARICATO',
        messaggio: null,
        utenteId: null,
        creatoIl: '2026-12-02T10:00:00Z',
      }
      const d = annullato()
      await crea('ADMIN', { ...d, eventi: [...d.eventi, evento] })
      expect(q('pd-riscarica-xfir')).toBeNull()
      // Un tentativo andato a vuoto (XFIR_INTEGRO) non nasconde il pulsante.
      fixture.destroy()
      TestBed.resetTestingModule()
      await crea('ADMIN', { ...d, eventi: [...d.eventi, { ...evento, codice: 'XFIR_INTEGRO' }] })
      expect(q('pd-riscarica-xfir')).not.toBeNull()
    })

    it('xFIR gia integro (409): messaggio italiano, nessun testo inglese del backend', async () => {
      await crea('ADMIN', alterato())
      servizio.riscaricaXfir.and.returnValue(conflitto('XFIR_INTEGRO'))
      bottone('pd-riscarica-xfir')!.click()
      await stabilizza(fixture)
      accettaConferma()
      await stabilizza(fixture)
      expect(q('pd-errore')?.textContent).toContain('integro')
      expect(q('pd-errore')?.textContent).not.toContain('english')
    })

    it('ente non raggiungibile (502): messaggio dedicato', async () => {
      await crea('ADMIN', alterato())
      servizio.riscaricaXfir.and.returnValue(
        throwError(
          () =>
            new HttpErrorResponse({
              status: 502,
              error: { error: 'ENTE_NON_DISPONIBILE', message: 'english' },
            })
        )
      )
      bottone('pd-riscarica-xfir')!.click()
      await stabilizza(fixture)
      accettaConferma()
      await stabilizza(fixture)
      expect(q('pd-errore')?.textContent).toContain('RENTRI')
      expect(q('pd-errore')?.textContent).not.toContain('english')
    })
  })
})
