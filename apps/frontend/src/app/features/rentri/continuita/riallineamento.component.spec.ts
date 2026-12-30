import { ComponentFixture, TestBed } from '@angular/core/testing'
import { NoopAnimationsModule } from '@angular/platform-browser/animations'
import { provideRouter } from '@angular/router'
import { RentriCopieCartaceeService } from '../rentri-copie-cartacee.service'
import { Subject, of, throwError } from 'rxjs'
import { ToastService } from '../../../core/services/toast.service'
import {
  ContinuitaService,
  ElencoRiallineamento,
  StatoVoce,
  TipoVoce,
  VoceRiallineamento,
} from './continuita.service'
import {
  RiallineamentoComponent,
  azioneUtente,
  ordinaPerLavorazione,
} from './riallineamento.component'

function voce(
  id: string,
  tipo: TipoVoce,
  stato: StatoVoce,
  extra: Partial<VoceRiallineamento> = {}
): VoceRiallineamento {
  return {
    id,
    periodoId: 'p1',
    daPeriodoPrecedente: false,
    tipo,
    oggettoTipo: 'FIR',
    oggettoId: `fir-${id}`,
    stato,
    scadenza: null,
    scadenzaIndicativa: true,
    esecuzione: [
      'COPIA_CARTACEA',
      'TRASMISSIONE_PERICOLOSO',
      'NUMERO_DA_ANNULLARE',
      'OPERAZIONE_SOSPESA',
    ].includes(tipo)
      ? 'GESTO'
      : 'AUTOMATICA',
    motivoChiusura: null,
    tentativi: 0,
    ultimoErroreCodice: null,
    ultimoErrore: null,
    creataIl: '2026-12-09T10:00:00.000Z',
    aggiornataIl: '2026-12-09T10:00:00.000Z',
    ...extra,
  }
}

function elenco(voci: VoceRiallineamento[]): ElencoRiallineamento {
  return {
    periodo: { id: 'p1' } as ElencoRiallineamento['periodo'],
    terminiIndicativi: true,
    tipiNonGenerati: ['OPERAZIONE_SOSPESA'],
    conteggi: { DA_FARE: 0, IN_CORSO: 0, FATTA: 0, IN_ERRORE: 0, NON_DOVUTA: 0, FATTA_ALTROVE: 0 },
    voci,
  }
}

describe('ordinaPerLavorazione', () => {
  it('tiene le voci aperte prima delle chiuse, senza scambiare l’ordine del backend dentro ciascun gruppo', () => {
    const v = [
      voce('a', 'COPIA_CARTACEA', 'FATTA'),
      voce('b', 'TRASMISSIONE_REGISTRO', 'DA_FARE'),
      voce('c', 'COPIA_CARTACEA', 'NON_DOVUTA'),
      voce('d', 'COPIA_CARTACEA', 'IN_ERRORE'),
    ]
    expect(ordinaPerLavorazione(v).map(x => x.id)).toEqual(['b', 'd', 'a', 'c'])
  })
})

describe('azioneUtente', () => {
  it('dice cosa fare per ogni voce a gesto e niente per quelle chiuse', () => {
    expect(azioneUtente(voce('1', 'COPIA_CARTACEA', 'DA_FARE'))).toContain('scansione')
    expect(azioneUtente(voce('2', 'OPERAZIONE_SOSPESA', 'DA_FARE'))).toContain('dettaglio del FIR')
    expect(azioneUtente(voce('3', 'NUMERO_DA_ANNULLARE', 'DA_FARE'))).toContain('amministratore')
    expect(azioneUtente(voce('4', 'TRASMISSIONE_PERICOLOSO', 'DA_FARE'))).toContain(
      'Trasmissioni pericolosi'
    )
    expect(azioneUtente(voce('5', 'COPIA_CARTACEA', 'FATTA'))).toBeNull()
  })
})

describe('azioneUtente con la scansione salvata', () => {
  const scansione = (stato: 'DA_CARICARE' | 'IN_ERRORE' | 'CARICATA') => ({
    id: 's1',
    nomeFile: 'scan.pdf',
    salvataIl: '2026-12-10T09:00:00.000Z',
    stato,
    erroreCodice: null,
    avviso: null,
  })

  it('con la scansione in attesa invita a caricarla, senza promettere nulla sui termini', () => {
    const t = azioneUtente(
      voce('1', 'COPIA_CARTACEA', 'DA_FARE', { scansioneSalvata: scansione('DA_CARICARE') })
    )
    expect(t).toContain('Carica la scansione salvata')
    expect(t?.toLowerCase()).not.toContain('termin')
    expect(
      azioneUtente(
        voce('2', 'COPIA_CARTACEA', 'DA_FARE', {
          scansioneSalvata: scansione('IN_ERRORE'),
          esecuzione: 'AUTOMATICA',
        })
      )
    ).toContain('carica da solo')
  })

  it('una scansione già caricata non cambia il testo di sempre', () => {
    expect(
      azioneUtente(
        voce('3', 'COPIA_CARTACEA', 'DA_FARE', { scansioneSalvata: scansione('CARICATA') })
      )
    ).toContain('dal dettaglio del FIR')
  })
})

describe('RiallineamentoComponent', () => {
  let fixture: ComponentFixture<RiallineamentoComponent>
  let service: jasmine.SpyObj<ContinuitaService>
  let toast: jasmine.SpyObj<ToastService>

  function setup(e: ElencoRiallineamento, input: Partial<RiallineamentoComponent> = {}): void {
    service = jasmine.createSpyObj<ContinuitaService>('ContinuitaService', [
      'elenco',
      'riprova',
      'nonDovuta',
      'caricaScansione',
    ])
    service.elenco.and.returnValue(of(e))
    toast = jasmine.createSpyObj<ToastService>('ToastService', ['success', 'error'])
    TestBed.configureTestingModule({
      imports: [RiallineamentoComponent, NoopAnimationsModule],
      providers: [
        provideRouter([]),
        { provide: RentriCopieCartaceeService, useValue: {} },
        { provide: ContinuitaService, useValue: service },
        { provide: ToastService, useValue: toast },
      ],
    })
    fixture = TestBed.createComponent(RiallineamentoComponent)
    Object.assign(fixture.componentInstance, input)
    fixture.componentInstance.ngOnChanges()
    fixture.detectChanges()
  }
  const el = (): HTMLElement => fixture.nativeElement as HTMLElement
  const tutti = (id: string): HTMLElement[] =>
    Array.from(el().querySelectorAll(`[data-testid="${id}"]`))
  const q = (id: string): HTMLElement | null => el().querySelector(`[data-testid="${id}"]`)

  it('mostra le voci in ordine con badge di stato, scadenza «indicativa» e l’azione per le voci a gesto', () => {
    setup(
      elenco([
        voce('a', 'COPIA_CARTACEA', 'FATTA'),
        voce('b', 'COPIA_CARTACEA', 'DA_FARE', { scadenza: '2027-01-08' }),
      ])
    )
    const voci = tutti('ria-voce')
    expect(voci.length).toBe(2)
    expect(voci[0].getAttribute('data-voce')).toBe('b')
    expect(voci[0].querySelector('[data-testid="ria-stato"]')?.textContent?.trim()).toBe('Da fare')
    expect(voci[0].querySelector('[data-testid="ria-scadenza"]')?.textContent).toContain(
      'Scadenza indicativa: 08/01/2027'
    )
    expect(voci[0].querySelector('[data-testid="ria-azione"]')?.textContent).toContain('scansione')
    expect(voci[0].querySelector('[data-testid="ria-gesto"]')).not.toBeNull()
    expect(voci[1].querySelector('[data-testid="ria-stato"]')?.textContent?.trim()).toBe('Fatta')
    expect(voci[1].querySelector('[data-testid="ria-azione"]')).toBeNull()
  })

  it('dice che le operazioni sospese non sono nell’elenco e vanno ripetute dal dettaglio del FIR', () => {
    setup(elenco([]))
    expect(q('ria-nota-sospese')?.textContent?.toLowerCase()).toContain(
      'le operazioni rifiutate durante la continuità vanno ripetute dal dettaglio del fir'
    )
    expect(q('ria-vuoto')).not.toBeNull()
  })

  it('nessun periodo: niente voci né note sulle sospese mancanti', () => {
    setup({ ...elenco([]), periodo: null })
    expect(q('ria-nessun-periodo')).not.toBeNull()
  })

  it('evidenzia la voce del FIR indicato', () => {
    setup(
      elenco([voce('a', 'COPIA_CARTACEA', 'DA_FARE'), voce('b', 'COPIA_CARTACEA', 'DA_FARE')]),
      {
        firEvidenziato: 'fir-b',
      }
    )
    const evidenziate = el().querySelectorAll('.ria__voce--evidenza')
    expect(evidenziate.length).toBe(1)
    expect(evidenziate[0].getAttribute('data-voce')).toBe('b')
  })

  it('«Riprova» solo per le voci in errore e solo a chi può; richiama l’elenco', () => {
    setup(elenco([voce('a', 'TRASMISSIONE_REGISTRO', 'IN_ERRORE', { ultimoErrore: 'ente giù' })]), {
      puoRiprovare: true,
    })
    service.riprova.and.returnValue(of(voce('a', 'TRASMISSIONE_REGISTRO', 'DA_FARE')))
    expect(q('ria-errore-voce')?.textContent).toContain('ente giù')
    ;(q('ria-riprova') as HTMLButtonElement).click()
    expect(service.riprova).toHaveBeenCalledWith('a')
    expect(service.elenco).toHaveBeenCalledTimes(2)
  })

  it('senza permesso non ci sono «Riprova» né «non dovuta»', () => {
    setup(elenco([voce('a', 'TRASMISSIONE_REGISTRO', 'IN_ERRORE')]))
    expect(q('ria-riprova')).toBeNull()
    expect(q('ria-non-dovuta')).toBeNull()
  })

  it('«non dovuta» chiede un motivo obbligatorio e lo invia', async () => {
    setup(elenco([voce('a', 'COPIA_CARTACEA', 'DA_FARE'), voce('b', 'COPIA_CARTACEA', 'FATTA')]), {
      isAdmin: true,
    })
    expect(tutti('ria-non-dovuta').length).toBe(1)
    service.nonDovuta.and.returnValue(of(voce('a', 'COPIA_CARTACEA', 'NON_DOVUTA')))
    ;(q('ria-non-dovuta') as HTMLButtonElement).click()
    fixture.detectChanges()
    await new Promise(r => setTimeout(r))
    expect((q('ria-conferma') as HTMLButtonElement).disabled).toBeTrue()
    const area = q('ria-motivo') as HTMLTextAreaElement
    area.value = 'Il cliente ha annullato il ritiro'
    area.dispatchEvent(new Event('input'))
    fixture.detectChanges()
    ;(q('ria-conferma') as HTMLButtonElement).click()
    expect(service.nonDovuta).toHaveBeenCalledWith('a', 'Il cliente ha annullato il ritiro')
    expect(toast.success).toHaveBeenCalled()
  })

  it('un errore di lettura mostra il messaggio', () => {
    service = jasmine.createSpyObj<ContinuitaService>('ContinuitaService', [
      'elenco',
      'riprova',
      'nonDovuta',
    ])
    service.elenco.and.returnValue(throwError(() => ({ status: 500 })))
    TestBed.configureTestingModule({
      imports: [RiallineamentoComponent, NoopAnimationsModule],
      providers: [
        provideRouter([]),
        { provide: RentriCopieCartaceeService, useValue: {} },
        { provide: ContinuitaService, useValue: service },
        {
          provide: ToastService,
          useValue: jasmine.createSpyObj('ToastService', ['success', 'error']),
        },
      ],
    })
    fixture = TestBed.createComponent(RiallineamentoComponent)
    fixture.componentInstance.ngOnChanges()
    fixture.detectChanges()
    expect(q('ria-errore')?.textContent).toContain('Impossibile leggere')
  })
  describe('scansione salvata in continuita', () => {
    const conScansione = (stato: 'DA_CARICARE' | 'IN_ERRORE' | 'CARICATA' = 'DA_CARICARE') =>
      voce('s', 'COPIA_CARTACEA', 'DA_FARE', {
        scansioneSalvata: {
          id: 'sc1',
          nomeFile: 'scan.pdf',
          salvataIl: '2026-12-10T09:00:00.000Z',
          stato,
          erroreCodice: stato === 'IN_ERRORE' ? 'COPIA_CARTACEA_RIFIUTATA_DALL_ENTE' : null,
          avviso: null,
        },
      })

    it('mostra la scansione e «Carica la scansione salvata»; il clic la carica e ricarica l elenco', () => {
      setup(elenco([conScansione()]), { puoRiprovare: true })
      expect(q('ria-scansione')?.textContent).toContain('scan.pdf')
      const bottone = q('ria-carica-scansione') as HTMLButtonElement
      expect(bottone).not.toBeNull()
      service.caricaScansione.and.returnValue(of({ scansione: null, giaPresente: false }))
      bottone.click()
      expect(service.caricaScansione).toHaveBeenCalledWith('sc1', undefined)
      expect(toast.success).toHaveBeenCalled()
      expect(service.elenco).toHaveBeenCalledTimes(2)
    })

    it('un 409 in continuita mostra il messaggio del backend e non cambia altro', () => {
      setup(elenco([conScansione('IN_ERRORE')]), { puoRiprovare: true })
      expect(q('ria-scansione')?.textContent).toContain('l’ente ha rifiutato la scansione')
      expect(q('ria-scansione')?.textContent).not.toContain('COPIA_CARTACEA')
      service.caricaScansione.and.returnValue(
        throwError(() => ({
          status: 409,
          error: { error: 'RENTRI_IN_CONTINUITA', message: 'Il RENTRI è in continuità operativa' },
        }))
      )
      ;(q('ria-carica-scansione') as HTMLButtonElement).click()
      expect(toast.error).toHaveBeenCalledWith('Il RENTRI è in continuità operativa')
    })

    it('possibile doppione: chiede conferma e rimanda la stessa scansione solo dopo il sì', () => {
      setup(elenco([conScansione('IN_ERRORE')]), { puoRiprovare: true })
      service.caricaScansione.and.returnValue(
        throwError(() => ({
          status: 409,
          error: {
            error: 'COPIA_CARTACEA_POSSIBILE_DOPPIONE',
            message: 'puo essere doppia',
            details: { conferma: { nonVerificate: [], principale: 'B' } },
          },
        }))
      )
      ;(q('ria-carica-scansione') as HTMLButtonElement).click()
      const c = fixture.componentInstance
      expect(c.daConfermare()?.richiesta.tipo).toBe('DOPPIONE')
      expect(toast.error).not.toHaveBeenCalled()
      service.caricaScansione.and.returnValue(of({ scansione: null, giaPresente: false }))
      c.rispondi({ doppioneConfermato: { nonVerificate: [], principale: 'B' } })
      expect(service.caricaScansione).toHaveBeenCalledWith('sc1', {
        doppioneConfermato: { nonVerificate: [], principale: 'B' },
      })
      expect(c.daConfermare()).toBeNull()
    })

    it('una voce alla volta: con una in volo o una domanda aperta le altre non partono; il dialog dice FIR e file', async () => {
      const prima = conScansione()
      Object.assign(prima.scansioneSalvata!, { numeroFir: 'XYZW123456BC' })
      const seconda = { ...conScansione(), id: 's2' }
      seconda.scansioneSalvata = { ...prima.scansioneSalvata!, id: 'sc2' }
      setup(elenco([prima, seconda]), { puoRiprovare: true })
      const bottoni = () =>
        Array.from(
          document.querySelectorAll<HTMLButtonElement>('[data-testid="ria-carica-scansione"]')
        )
      const inVolo = new Subject<never>()
      service.caricaScansione.and.returnValue(inVolo)
      bottoni()[1].click()
      fixture.detectChanges()
      expect(bottoni().map(b => b.disabled)).toEqual([true, true])
      const avvisi = Array.from(document.querySelectorAll('#riallineamento [role="status"]'))
      expect(avvisi.length).toBe(1)
      expect(avvisi[0].textContent).toContain('caricamento in corso')
      expect(avvisi[0].closest('li')).toBeNull()
      inVolo.error({
        status: 409,
        error: {
          error: 'COPIA_CARTACEA_POSSIBILE_DOPPIONE',
          message: 'domanda',
          details: { conferma: { nonVerificate: [], principale: 'B' } },
        },
      })
      fixture.detectChanges()
      const oggetto = document.querySelector('[data-testid="conferma-copia-oggetto"]')?.textContent
      expect(oggetto).toContain('XYZW123456BC')
      expect(oggetto).toContain('scan.pdf')
      fixture.componentInstance.caricaScansione(prima)
      expect(service.caricaScansione).toHaveBeenCalledTimes(1)
      document
        .querySelector<HTMLButtonElement>('[data-testid="conferma-copia-annulla"] button')!
        .click()
      fixture.detectChanges()
      await new Promise(r => setTimeout(r, 150))
      expect(document.activeElement).toBe(bottoni()[1])
    })

    it('scansione che non serve più: l avviso c è anche a voce chiusa e dice dove eliminarla', () => {
      const v = conScansione()
      v.stato = 'FATTA'
      v.scansioneSalvata!.avviso = 'COPIA_GIA_CARICATA'
      setup(elenco([v]), { puoRiprovare: true })
      expect(q('ria-scansione-avviso')?.textContent).toContain('già registrata')
      expect(q('ria-scansione-avviso')?.textContent).toContain('Copie cartacee')
    })

    it('FIR annullato: avviso, nessun invito a caricare e nessun pulsante', () => {
      const v = conScansione()
      v.scansioneSalvata!.avviso = 'FIR_ANNULLATO'
      setup(elenco([v]), { puoRiprovare: true })
      expect(q('ria-scansione-avviso')?.textContent).toContain('annullato')
      expect(q('ria-carica-scansione')).toBeNull()
      expect(q('ria-azione')).toBeNull()
    })

    it('senza permesso di riprovare non c è il pulsante', () => {
      setup(elenco([conScansione()]))
      expect(q('ria-carica-scansione')).toBeNull()
    })

    it('con la scansione già caricata non c è il pulsante', () => {
      setup(elenco([conScansione('CARICATA')]), { puoRiprovare: true })
      expect(q('ria-carica-scansione')).toBeNull()
    })

    it('senza scansione salvata non c è né il pulsante né la riga della scansione', () => {
      setup(elenco([voce('n', 'COPIA_CARTACEA', 'DA_FARE')]), { puoRiprovare: true })
      expect(q('ria-carica-scansione')).toBeNull()
      expect(q('ria-scansione')).toBeNull()
    })
  })
})
