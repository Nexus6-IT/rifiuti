import { ComponentFixture, TestBed, fakeAsync, tick } from '@angular/core/testing'
import { HttpClientTestingModule } from '@angular/common/http/testing'
import { provideNoopAnimations } from '@angular/platform-browser/animations'
import { Subject, of, throwError } from 'rxjs'
import {
  RentriRegistroPannelloComponent,
  RentriRigaAzioniComponent,
} from './rentri-registro-pannello.component'
import {
  ElencoRegistriRentri,
  ImpostazioniRegistroRentri,
  RentriRegistroService,
} from './rentri-registro.service'
import { STATI_RENTRI, StatoRentri } from './stato-rentri'
import { ToastService } from '../../core/services/toast.service'

function registro(p: Partial<ImpostazioniRegistroRentri> = {}): ImpostazioniRegistroRentri {
  return {
    registroId: 'r1',
    descrizione: 'Sede',
    identificativoRentri: 'RABCDE12345',
    invioAutomatico: false,
    invioAutomaticoDal: null,
    perStato: {},
    nonTrasmessi: 7,
    escluse: 0,
    importatiFermi: 0,
    haCertificato: true,
    scadenzaTrasmissione: null,
    numIscrSito: 'OP0001XX000001-MI0001',
    rentriAttivita: [],
    rentriAttivitaRecSmalt: [],
    aperturaInCorso: false,
    rentriChiusoIl: null,
    chiusuraInCorso: false,
    ...p,
  }
}

function elenco(
  r: Partial<ImpostazioniRegistroRentri> = {},
  permessi: Partial<ElencoRegistriRentri> = {}
): ElencoRegistriRentri {
  return { registri: [registro(r)], puoConfigurare: true, puoTrasmettere: true, ...permessi }
}

const q = <T extends HTMLElement = HTMLElement>(testid: string): T | null =>
  document.body.querySelector<T>(`[data-testid="${testid}"]`)
const clic = (testid: string): void => {
  const b = document.body.querySelector<HTMLElement>(`[data-testid="${testid}"] button`)
  expect(b).withContext(testid).not.toBeNull()
  b!.click()
}

describe('RentriRegistroPannelloComponent', () => {
  let servizio: jasmine.SpyObj<RentriRegistroService>
  let toast: jasmine.SpyObj<ToastService>
  let fixture: ComponentFixture<RentriRegistroPannelloComponent>

  function apri(e: ElencoRegistriRentri, selezionati: string[] = []): void {
    servizio.registri.and.returnValue(of(e))
    fixture = TestBed.createComponent(RentriRegistroPannelloComponent)
    fixture.componentRef.setInput('registroId', 'r1')
    fixture.componentRef.setInput('selezionati', selezionati)
    fixture.componentRef.setInput('annoCorrente', 2026)
    fixture.detectChanges()
  }

  beforeEach(() => {
    servizio = jasmine.createSpyObj<RentriRegistroService>('RentriRegistroService', [
      'registri',
      'trasmetti',
      'trasmettiStorico',
      'trasmettiImportati',
      'allineamento',
      'imposta',
      'dichiaraGiaSuRentri',
    ])
    toast = jasmine.createSpyObj<ToastService>('ToastService', ['error', 'success', 'info', 'warn'])
    TestBed.configureTestingModule({
      imports: [RentriRegistroPannelloComponent, HttpClientTestingModule],
      providers: [
        provideNoopAnimations(),
        { provide: RentriRegistroService, useValue: servizio },
        { provide: ToastService, useValue: toast },
      ],
    })
  })
  afterEach(() => fixture?.destroy())

  it("registro non collegato: dice di inserire l'identificativo e offre il bottone solo all'admin", () => {
    apri(elenco({ identificativoRentri: null }))
    expect(q('rentri-non-collegato')?.textContent).toContain(
      "Registro non collegato a RENTRI: inserisci l'identificativo preso dal portale"
    )
    expect(q('rentri-impostazioni')).not.toBeNull()
    fixture.destroy()
    apri(elenco({ identificativoRentri: null }, { puoConfigurare: false }))
    expect(q('rentri-impostazioni')).toBeNull()
  })

  it('le azioni da amministratore compaiono solo se il backend dice puoConfigurare', () => {
    apri(elenco({}, { puoConfigurare: false }))
    expect(q('rentri-storico')).toBeNull()
    expect(q('rentri-impostazioni')).toBeNull()
    expect(q('rentri-trasmetti')).not.toBeNull()
  })

  it("senza puoTrasmettere non c'è il bottone Trasmetti", () => {
    apri(elenco({}, { puoTrasmettere: false }))
    expect(q('rentri-trasmetti')).toBeNull()
  })

  it('modalità e conteggi per stato con le etichette italiane; la nota Q1', () => {
    apri(
      elenco({
        invioAutomatico: true,
        invioAutomaticoDal: '2026-10-01T08:00:00.000Z',
        perStato: { TRASMESSA: 4, ATTESA_ESITO: 2, INCERTA: 1 },
      })
    )
    const t = q('rentri-pannello')!.textContent!
    expect(t).toContain('automatico')
    expect(t).toContain('01/10/2026')
    expect(q('rentri-conteggio-TRASMESSA')?.textContent).toContain('Trasmessa')
    expect(q('rentri-conteggio-TRASMESSA')?.textContent).toContain('4')
    expect(q('rentri-conteggio-ATTESA_ESITO')?.textContent).toContain("In attesa dell'esito")
    expect(q('rentri-conteggio-INCERTA')?.textContent).toContain('Esito incerto')
    expect(q('rentri-nota-obbligo')?.textContent).toContain('portale')
  })

  it("conteggio delle annotazioni escluse dall'invio automatico: solo se ce ne sono", () => {
    apri(elenco({ perStato: { DA_TRASMETTERE: 3 }, escluse: 2 }))
    const t = q('rentri-conteggio-escluse')!.textContent!
    expect(t).toContain("Escluse dall'invio automatico")
    expect(t).toContain('2')
    fixture.destroy()
    apri(elenco({ perStato: { DA_TRASMETTERE: 3 }, escluse: 0 }))
    expect(q('rentri-conteggio-escluse')).toBeNull()
  })

  describe('termine della trasmissione mensile (E0)', () => {
    const dal = (entro: string, scaduta: boolean, giorni: number) => ({
      mese: '2026-01',
      entro,
      scaduta,
      giorniRimanenti: giorni,
    })

    it('in tempo: «Da trasmettere entro il …», severità warning, termine indicativo', () => {
      apri(elenco({ scadenzaTrasmissione: dal('2026-02-28', false, 12) }))
      const el = q('rentri-termine')!
      expect(el.textContent).toContain('Da trasmettere entro il 28/02/2026')
      expect(el.textContent).toContain('termine indicativo')
      expect(el.querySelector('.p-tag-warning')).not.toBeNull()
      expect(el.querySelector('.p-tag-danger')).toBeNull()
    })

    it('scaduto: «Termine superato», severità danger, con il termine mancato', () => {
      apri(elenco({ scadenzaTrasmissione: dal('2026-02-28', true, -3) }))
      const el = q('rentri-termine')!
      expect(el.textContent).toContain('Termine superato')
      expect(el.textContent).toContain('28/02/2026')
      expect(el.querySelector('.p-tag-danger')).not.toBeNull()
    })

    it('nessun termine (nulla da trasmettere): niente tag', () => {
      apri(elenco({ scadenzaTrasmissione: null }))
      expect(q('rentri-termine')).toBeNull()
    })

    it('registro non collegato: niente tag anche se il backend ne mandasse uno', () => {
      apri(
        elenco({ identificativoRentri: null, scadenzaTrasmissione: dal('2026-02-28', true, -3) })
      )
      expect(q('rentri-termine')).toBeNull()
    })
  })

  it('manca il certificato: lo dice, e le annotazioni restano in coda', () => {
    apri(elenco({ haCertificato: false }))
    expect(q('rentri-senza-certificato')?.textContent).toContain('certificato')
  })

  it('Trasmetti selezionati: disabilitato senza selezione', () => {
    apri(elenco())
    expect(
      document.body.querySelector<HTMLButtonElement>('[data-testid="rentri-trasmetti"] button')!
        .disabled
    ).toBeTrue()
  })

  it('Trasmetti: dialog di conferma col numero, 202 mostra solo "avviato", mai "trasmesso"', () => {
    servizio.trasmetti.and.returnValue(of({ accodate: 2, saltate: [], avvio: 'AVVIATO' }))
    apri(elenco(), ['m1', 'm2'])
    let aggiornato = 0
    fixture.componentInstance.aggiornato.subscribe(() => aggiornato++)
    clic('rentri-trasmetti')
    fixture.detectChanges()
    expect(q('rentri-conferma')?.textContent).toContain('2 annotazioni')
    expect(servizio.trasmetti).not.toHaveBeenCalled()
    clic('rentri-conferma-si')
    expect(servizio.trasmetti).toHaveBeenCalledWith('r1', ['m1', 'm2'])
    const testo = toast.info.calls.mostRecent().args[0]
    expect(testo).toContain('invio avviato')
    expect(testo.toLowerCase()).not.toContain('trasmesse con successo')
    expect(aggiornato).toBe(1)
  })

  it('senza certificato il 202 è un avviso, non un successo', () => {
    servizio.trasmetti.and.returnValue(of({ accodate: 1, saltate: [], avvio: 'SENZA_CERTIFICATO' }))
    apri(elenco(), ['m1'])
    clic('rentri-trasmetti')
    fixture.detectChanges()
    clic('rentri-conferma-si')
    expect(toast.warn).toHaveBeenCalled()
    expect(toast.success).not.toHaveBeenCalled()
  })

  it('Trasmetti lo storico: conferma con anno e numero, poi POST con conferma implicita', () => {
    servizio.trasmettiStorico.and.returnValue(of({ accodate: 7, saltate: [], avvio: 'AVVIATO' }))
    apri(elenco({ nonTrasmessi: 7 }))
    clic('rentri-storico')
    fixture.detectChanges()
    const c = q('rentri-conferma')!.textContent!
    expect(c).toContain('7 annotazioni mai trasmesse, in tutti gli anni')
    expect(c).toContain('Partiranno quelle del 2026')
    expect(c).toContain('il numero esatto comparirà dopo l')
    expect(c).toContain("L'invio parte subito")
    expect(c).toContain('non si possono ritirare')
    clic('rentri-conferma-si')
    expect(servizio.trasmettiStorico).toHaveBeenCalledWith('r1', 2026)
  })

  it("storico senza certificato: non dice che l'invio parte subito", () => {
    apri(elenco({ nonTrasmessi: 3, haCertificato: false }))
    clic('rentri-storico')
    fixture.detectChanges()
    expect(q('rentri-conferma')!.textContent).not.toContain("L'invio parte subito")
  })

  it('storico: anno vuoto o fuori da 2000-2100 disabilita la conferma', () => {
    apri(elenco({ nonTrasmessi: 3 }))
    clic('rentri-storico')
    fixture.detectChanges()
    const si = () =>
      document.body.querySelector<HTMLButtonElement>('[data-testid="rentri-conferma-si"] button')!
    expect(si().disabled).toBeFalse()
    for (const anno of [null, 1999, 2101]) {
      ;(fixture.componentInstance as any).annoStorico = anno
      fixture.detectChanges()
      expect(si().disabled).withContext(String(anno)).toBeTrue()
    }
  })

  describe('importati sbloccati e fermi (I9)', () => {
    it('conteggio a parte, non fra le escluse dall invio automatico', () => {
      apri(elenco({ importatiFermi: 3, perStato: { DA_TRASMETTERE: 3 } }))
      expect(q('rentri-conteggio-importati-fermi')!.textContent).toContain('3')
      expect(q('rentri-conteggio-importati-fermi')!.textContent).toContain('Trasmetti')
      expect(q('rentri-conteggio-escluse')).toBeNull()
    })

    it('«Trasmetti gli importati fermi»: solo ADMIN e solo se ce ne sono', () => {
      apri(elenco({ importatiFermi: 0 }))
      expect(q('rentri-importati')).toBeNull()
      fixture.destroy()
      apri(elenco({ importatiFermi: 3 }, { puoConfigurare: false }))
      expect(q('rentri-importati')).toBeNull()
      fixture.destroy()
      apri(elenco({ importatiFermi: 3 }))
      expect(q('rentri-importati')!.textContent).toContain('(3)')
    })

    it('chiede conferma col numero e l ordine di protocollo, poi rilascia e notifica la pagina', () => {
      servizio.trasmettiImportati.and.returnValue(
        of({ accodate: 3, saltate: [], avvio: 'SOSPESO' })
      )
      apri(elenco({ importatiFermi: 3 }))
      let aggiornato = 0
      fixture.componentInstance.aggiornato.subscribe(() => aggiornato++)
      clic('rentri-importati')
      fixture.detectChanges()
      const testo = q('rentri-conferma')!.textContent!
      expect(testo).toContain('3 movimenti importati')
      expect(testo).toContain('ordine di protocollo')
      expect(servizio.trasmettiImportati).not.toHaveBeenCalled()
      clic('rentri-conferma-si')
      expect(servizio.trasmettiImportati).toHaveBeenCalledWith('r1')
      // Interruttore spento: il toast dice che non e' partito nulla.
      expect(toast.warn.calls.mostRecent().args[0]).toContain('sospesi')
      expect(aggiornato).toBe(1)
    })
  })

  it('al cambio di registro i dati del precedente spariscono e il pannello si rilegge', () => {
    apri(elenco())
    expect(q('rentri-pannello')).not.toBeNull()
    servizio.registri.and.returnValue(new Subject<ElencoRegistriRentri>())
    fixture.componentRef.setInput('registroId', 'r2')
    fixture.detectChanges()
    expect(q('rentri-pannello')).toBeNull()
    expect(servizio.registri).toHaveBeenCalledTimes(2)
  })

  it("l'aggiornamento della pagina rilegge i conteggi", () => {
    apri(elenco())
    fixture.componentRef.setInput('aggiornamento', 1)
    fixture.detectChanges()
    expect(servizio.registri).toHaveBeenCalledTimes(2)
  })

  it('202 con 0 accodate e avvio: testo proprio, non "0 annotazioni in coda"', () => {
    servizio.trasmetti.and.returnValue(
      of({ accodate: 0, saltate: [{ motivo: 'Già in coda', numero: 2 }], avvio: 'AVVIATO' })
    )
    apri(elenco(), ['m1'])
    clic('rentri-trasmetti')
    fixture.detectChanges()
    clic('rentri-conferma-si')
    const t = toast.info.calls.mostRecent().args[0]
    expect(t).toContain('già in coda')
    expect(t).not.toContain('0 annotazioni')
    expect(t).toContain('Già in coda: 2')
  })

  it('allineamento: parla di confermate o dichiarate già su RENTRI', () => {
    servizio.allineamento.and.returnValue(of({ locali: 10, trasmessi: 8, suRentri: 8 }))
    apri(elenco())
    clic('rentri-allineamento')
    fixture.detectChanges()
    expect(q('rentri-allineamento-esito')!.textContent).toContain(
      'confermate o dichiarate già su RENTRI'
    )
  })

  it('allineamento: chi non può trasmettere non vede il pulsante (il backend lo nega)', () => {
    apri(elenco({}, { puoTrasmettere: false }))
    expect(q('rentri-allineamento')).toBeNull()
  })

  it('storico: con 0 annotazioni da trasmettere la conferma è disabilitata', () => {
    apri(elenco({ nonTrasmessi: 0 }))
    clic('rentri-storico')
    fixture.detectChanges()
    expect(
      document.body.querySelector<HTMLButtonElement>('[data-testid="rentri-conferma-si"] button')!
        .disabled
    ).toBeTrue()
  })

  it('errore del backend nel trasmettere: messaggio verbatim', () => {
    servizio.trasmetti.and.returnValue(
      throwError(() => ({ status: 403, error: { message: 'Ruolo non ammesso.' } }))
    )
    apri(elenco(), ['m1'])
    clic('rentri-trasmetti')
    fixture.detectChanges()
    clic('rentri-conferma-si')
    expect(toast.error).toHaveBeenCalledWith('Ruolo non ammesso.')
  })

  it('Verifica allineamento: mostra i numeri, o dice che RENTRI non ha risposto', () => {
    servizio.allineamento.and.returnValue(of({ locali: 10, trasmessi: 8, suRentri: 8 }))
    apri(elenco())
    clic('rentri-allineamento')
    fixture.detectChanges()
    const t = q('rentri-allineamento-esito')!.textContent!
    expect(t).toContain('10')
    expect(t).toContain('8')
    servizio.allineamento.and.returnValue(of({ locali: 10, trasmessi: 8, suRentri: null }))
    clic('rentri-allineamento')
    fixture.detectChanges()
    expect(q('rentri-allineamento-esito')!.textContent).toContain('non ha risposto')
  })

  it('emette i permessi per la pagina (collegato, puoTrasmettere, puoConfigurare)', () => {
    servizio.registri.and.returnValue(of(elenco({}, { puoTrasmettere: false })))
    fixture = TestBed.createComponent(RentriRegistroPannelloComponent)
    let ricevuto: unknown
    fixture.componentInstance.statoChange.subscribe((s: unknown) => (ricevuto = s))
    fixture.componentRef.setInput('registroId', 'r1')
    fixture.componentRef.setInput('selezionati', [])
    fixture.componentRef.setInput('annoCorrente', 2026)
    fixture.detectChanges()
    expect(ricevuto).toEqual({ collegato: true, puoTrasmettere: false, puoConfigurare: true })
  })
})

describe('RentriRegistroPannelloComponent: esito senza ricaricare (G6)', () => {
  let servizio: jasmine.SpyObj<RentriRegistroService>
  let toast: jasmine.SpyObj<ToastService>
  let fixture: ComponentFixture<RentriRegistroPannelloComponent>
  let stato: Partial<ImpostazioniRegistroRentri>
  let versione: number

  /** Apre il pannello e fa da pagina: a ogni `aggiornato` incrementa `aggiornamento`. */
  function apriConPagina(): void {
    servizio.registri.and.callFake(() => of(elenco(stato)))
    fixture = TestBed.createComponent(RentriRegistroPannelloComponent)
    fixture.componentRef.setInput('registroId', 'r1')
    fixture.componentRef.setInput('selezionati', ['m1'])
    fixture.componentRef.setInput('annoCorrente', 2026)
    fixture.componentRef.setInput('aggiornamento', 0)
    fixture.detectChanges()
    fixture.componentInstance.aggiornato.subscribe(() => {
      fixture.componentRef.setInput('aggiornamento', ++versione)
      fixture.detectChanges()
    })
  }

  function trasmettiUno(): void {
    clic('rentri-trasmetti')
    fixture.detectChanges()
    clic('rentri-conferma-si')
    fixture.detectChanges()
  }

  beforeEach(() => {
    versione = 0
    stato = { perStato: {} }
    servizio = jasmine.createSpyObj<RentriRegistroService>('RentriRegistroService', [
      'registri',
      'trasmetti',
    ])
    servizio.trasmetti.and.returnValue(of({ accodate: 1, saltate: [], avvio: 'AVVIATO' }))
    toast = jasmine.createSpyObj<ToastService>('ToastService', ['error', 'success', 'info', 'warn'])
    TestBed.configureTestingModule({
      imports: [RentriRegistroPannelloComponent, HttpClientTestingModule],
      providers: [
        provideNoopAnimations(),
        { provide: RentriRegistroService, useValue: servizio },
        { provide: ToastService, useValue: toast },
      ],
    })
  })
  afterEach(() => fixture?.destroy())

  it("dopo un 202 rilegge con backoff finche' l'esito e' terminale, senza ricaricare", fakeAsync(() => {
    apriConPagina()
    stato = { perStato: { IN_INVIO: 1 } }
    trasmettiUno()
    expect(q('rentri-conteggio-IN_INVIO')).not.toBeNull()
    const letture = servizio.registri.calls.count()
    tick(2000)
    expect(servizio.registri.calls.count()).toBe(letture + 1)
    tick(3999)
    expect(servizio.registri.calls.count()).toBe(letture + 1) // il secondo giro attende 4 s
    stato = { perStato: { TRASMESSA: 1 } }
    tick(1)
    fixture.detectChanges()
    expect(servizio.registri.calls.count()).toBe(letture + 2)
    expect(q('rentri-conteggio-TRASMESSA')).not.toBeNull()
    expect(q('rentri-conteggio-IN_INVIO')).toBeNull()
    tick(8000) // il giro dopo si accorge dell'esito terminale e si ferma
    const finali = servizio.registri.calls.count()
    tick(300000)
    expect(servizio.registri.calls.count()).toBe(finali)
    expect(q('rentri-esito-lento')).toBeNull()
  }))

  it('oltre i 2 minuti senza esito si ferma e dice di ricaricare piu tardi', fakeAsync(() => {
    apriConPagina()
    stato = { perStato: { IN_INVIO: 1 } }
    trasmettiUno()
    tick(120000)
    fixture.detectChanges()
    expect(q('rentri-esito-lento')?.textContent).toContain(
      "L'esito arriverà più tardi: ricarica fra qualche minuto"
    )
    const finali = servizio.registri.calls.count()
    tick(600000)
    expect(servizio.registri.calls.count()).toBe(finali)
  }))

  it('alla distruzione del componente le riletture si fermano', fakeAsync(() => {
    apriConPagina()
    stato = { perStato: { IN_INVIO: 1 } }
    trasmettiUno()
    tick(2000)
    fixture.destroy()
    const finali = servizio.registri.calls.count()
    tick(600000)
    expect(servizio.registri.calls.count()).toBe(finali)
  }))

  it("senza invii in corso all'apertura non parte nessun polling", fakeAsync(() => {
    stato = { perStato: { ATTESA_ESITO: 2 } }
    apriConPagina()
    const letture = servizio.registri.calls.count()
    tick(600000)
    expect(servizio.registri.calls.count()).toBe(letture)
    expect(q('rentri-esito-lento')).toBeNull()
  }))
})

describe('RentriRigaAzioniComponent', () => {
  let servizio: jasmine.SpyObj<RentriRegistroService>
  let toast: jasmine.SpyObj<ToastService>
  let fixture: ComponentFixture<RentriRigaAzioniComponent>

  function riga(
    stato: StatoRentri | null,
    motivo: string | null = null,
    puo = true,
    extra: { origine?: string; escluso?: boolean; puoConfigurare?: boolean } = {}
  ) {
    fixture = TestBed.createComponent(RentriRigaAzioniComponent)
    fixture.componentRef.setInput('movimentoId', 'm1')
    fixture.componentRef.setInput('registroId', 'r1')
    fixture.componentRef.setInput('numero', '2026/12')
    fixture.componentRef.setInput(
      'trasmissione',
      stato
        ? {
            stato,
            identificativo: null,
            motivo,
            origine: extra.origine ?? 'MANUALE',
            escluso: extra.escluso ?? false,
          }
        : null
    )
    fixture.componentRef.setInput('puoTrasmettere', puo)
    fixture.componentRef.setInput('puoConfigurare', extra.puoConfigurare ?? false)
    fixture.detectChanges()
  }

  beforeEach(() => {
    servizio = jasmine.createSpyObj<RentriRegistroService>('RentriRegistroService', [
      'verifica',
      'togliDallaCoda',
      'trasmetti',
      'escludiInvioAutomatico',
      'includiInvioAutomatico',
    ])
    toast = jasmine.createSpyObj<ToastService>('ToastService', ['error', 'success', 'info', 'warn'])
    TestBed.configureTestingModule({
      imports: [RentriRigaAzioniComponent, HttpClientTestingModule],
      providers: [
        provideNoopAnimations(),
        { provide: RentriRegistroService, useValue: servizio },
        { provide: ToastService, useValue: toast },
      ],
    })
  })
  afterEach(() => fixture?.destroy())

  it("mostra in colonna l'etichetta italiana di ogni stato", () => {
    const attese: Record<string, string> = {
      DA_TRASMETTERE: 'Da trasmettere',
      IN_INVIO: 'In invio',
      ATTESA_ESITO: "In attesa dell'esito",
      TRASMESSA: 'Trasmessa',
      RIFIUTATA: 'Rifiutata',
      NON_TRASMISSIBILE: 'Non trasmissibile',
      INCERTA: 'Esito incerto',
      GIA_SU_RENTRI: 'Già su RENTRI',
      DA_RICONCILIARE: 'Importata, da riconciliare',
    }
    for (const s of STATI_RENTRI) {
      riga(s)
      expect(q('rentri-stato-m1')!.textContent).withContext(s).toContain(attese[s])
      fixture.destroy()
    }
    riga(null)
    expect(q('rentri-stato-m1')!.textContent).toContain('Non trasmessa')
  })

  it('"in attesa dell\'esito" e "incerto" non si presentano come confermate', () => {
    riga('ATTESA_ESITO')
    expect(q('rentri-stato-m1')!.textContent).not.toContain('Trasmessa')
    expect(q('rentri-stato-m1')!.textContent).not.toContain('onfermata')
    fixture.destroy()
    riga('INCERTA')
    expect(document.body.textContent).toContain('verificare')
    expect(q('rentri-verifica-m1')).not.toBeNull()
  })

  it('il tooltip accessibile riporta il motivo', () => {
    riga('RIFIUTATA', 'Codice CER non ammesso')
    expect(q('rentri-motivo-m1')!.textContent).toContain('Codice CER non ammesso')
  })

  it('azioni per stato', () => {
    riga('DA_TRASMETTERE')
    expect(q('rentri-togli-m1')).not.toBeNull()
    expect(q('rentri-verifica-m1')).toBeNull()
    expect(q('rentri-riprova-m1')).toBeNull()
    fixture.destroy()
    riga('RIFIUTATA')
    expect(q('rentri-riprova-m1')).not.toBeNull()
    fixture.destroy()
    riga('NON_TRASMISSIBILE')
    expect(q('rentri-riprova-m1')).not.toBeNull()
    fixture.destroy()
    riga('ATTESA_ESITO')
    expect(q('rentri-verifica-m1')).not.toBeNull()
    fixture.destroy()
    riga('TRASMESSA')
    expect(q('rentri-verifica-m1')).toBeNull()
    expect(q('rentri-togli-m1')).toBeNull()
  })

  it('DA_RICONCILIARE: nessuna azione offerta (né Trasmetti, né Escludi, né Togli dalla coda, né Verifica)', () => {
    riga('DA_RICONCILIARE')
    for (const azione of ['togli', 'verifica', 'riprova', 'escludi']) {
      expect(q(`rentri-${azione}-m1`))
        .withContext(azione)
        .toBeNull()
    }
    expect(q('rentri-stato-m1')!.textContent).toContain('Importata, da riconciliare')
  })

  it('senza puoTrasmettere nessuna azione', () => {
    riga('INCERTA', null, false)
    expect(q('rentri-verifica-m1')).toBeNull()
  })

  it('Togli dalla coda: 409 mostrato verbatim', () => {
    const msg = "È stata accodata dall'invio automatico: non si toglie a mano."
    servizio.togliDallaCoda.and.returnValue(
      throwError(() => ({ status: 409, error: { message: msg } }))
    )
    riga('DA_TRASMETTERE')
    clic('rentri-togli-m1')
    expect(toast.error).toHaveBeenCalledWith(msg)
  })

  it('Togli dalla coda riuscito: notifica la pagina', () => {
    servizio.togliDallaCoda.and.returnValue(of(undefined))
    riga('DA_TRASMETTERE')
    let cambiato = 0
    fixture.componentInstance.cambiato.subscribe(() => cambiato++)
    clic('rentri-togli-m1')
    expect(cambiato).toBe(1)
  })

  describe("esclusione dall'invio automatico", () => {
    const MOTIVO = 'Da correggere prima di inviarla'
    const automatica = { origine: 'AUTOMATICA', puoConfigurare: true }

    it('ADMIN su riga automatica in coda: «Escludi» al posto di «Togli dalla coda»', () => {
      riga('DA_TRASMETTERE', null, true, automatica)
      expect(q('rentri-escludi-m1')).not.toBeNull()
      expect(q('rentri-togli-m1')).toBeNull()
    })

    it('non ADMIN o riga manuale: nessun «Escludi»; la manuale ha «Togli dalla coda»', () => {
      riga('DA_TRASMETTERE', null, true, { origine: 'AUTOMATICA', puoConfigurare: false })
      expect(q('rentri-escludi-m1')).toBeNull()
      expect(q('rentri-togli-m1')).not.toBeNull()
      fixture.destroy()
      riga('DA_TRASMETTERE', null, true, { origine: 'MANUALE', puoConfigurare: true })
      expect(q('rentri-escludi-m1')).toBeNull()
      expect(q('rentri-togli-m1')).not.toBeNull()
      fixture.destroy()
      riga('TRASMESSA', null, true, automatica)
      expect(q('rentri-escludi-m1')).toBeNull()
    })

    it('chiede conferma e motivo: senza motivo non parte; con motivo chiama il servizio e notifica la pagina', () => {
      servizio.escludiInvioAutomatico.and.returnValue(of(undefined))
      riga('DA_TRASMETTERE', null, true, automatica)
      clic('rentri-escludi-m1')
      fixture.detectChanges()
      const conferma = q('rentri-escludi-conferma-m1')
      expect(conferma).not.toBeNull()
      expect(conferma!.textContent).toContain('2026/12')
      clic('rentri-escludi-si-m1')
      expect(servizio.escludiInvioAutomatico).not.toHaveBeenCalled()
      const campo = q<HTMLTextAreaElement>('rentri-escludi-motivo-m1')!
      campo.value = `  ${MOTIVO} `
      campo.dispatchEvent(new Event('input'))
      fixture.detectChanges()
      let cambiato = 0
      fixture.componentInstance.cambiato.subscribe(() => cambiato++)
      clic('rentri-escludi-si-m1')
      expect(servizio.escludiInvioAutomatico).toHaveBeenCalledWith('m1', MOTIVO)
      expect(toast.success).toHaveBeenCalled()
      expect(cambiato).toBe(1)
    })

    it('«No» chiude la conferma senza chiamare il servizio; errore del backend mostrato verbatim', () => {
      riga('DA_TRASMETTERE', null, true, automatica)
      clic('rentri-escludi-m1')
      fixture.detectChanges()
      clic('rentri-escludi-no-m1')
      fixture.detectChanges()
      expect(q('rentri-escludi-conferma-m1')).toBeNull()
      expect(servizio.escludiInvioAutomatico).not.toHaveBeenCalled()
      const msg = "L'annotazione non è più in coda: l'esclusione vale solo prima dell'invio."
      servizio.escludiInvioAutomatico.and.returnValue(
        throwError(() => ({ status: 409, error: { message: msg } }))
      )
      clic('rentri-escludi-m1')
      fixture.detectChanges()
      const campo = q<HTMLTextAreaElement>('rentri-escludi-motivo-m1')!
      campo.value = MOTIVO
      campo.dispatchEvent(new Event('input'))
      fixture.detectChanges()
      clic('rentri-escludi-si-m1')
      expect(toast.error).toHaveBeenCalledWith(msg)
    })

    it("riga esclusa: etichetta «Escluso dall'invio automatico», motivo nel tooltip, «Includi di nuovo» solo per ADMIN", () => {
      riga('DA_TRASMETTERE', MOTIVO, true, { ...automatica, escluso: true })
      expect(q('rentri-stato-m1')!.textContent).toContain("Escluso dall'invio automatico")
      expect(q('rentri-motivo-m1')!.textContent).toContain(MOTIVO)
      expect(q('rentri-includi-m1')).not.toBeNull()
      expect(q('rentri-escludi-m1')).toBeNull()
      expect(q('rentri-togli-m1')).toBeNull()
      fixture.destroy()
      riga('DA_TRASMETTERE', MOTIVO, true, { ...automatica, escluso: true, puoConfigurare: false })
      expect(q('rentri-stato-m1')!.textContent).toContain("Escluso dall'invio automatico")
      expect(q('rentri-includi-m1')).toBeNull()
    })

    it('Includi di nuovo: chiama il servizio e notifica la pagina', () => {
      servizio.includiInvioAutomatico.and.returnValue(of(undefined))
      riga('DA_TRASMETTERE', MOTIVO, true, { ...automatica, escluso: true })
      let cambiato = 0
      fixture.componentInstance.cambiato.subscribe(() => cambiato++)
      clic('rentri-includi-m1')
      expect(servizio.includiInvioAutomatico).toHaveBeenCalledWith('m1')
      expect(cambiato).toBe(1)
    })
  })

  describe('importata sbloccata e ferma (I9)', () => {
    const ferma = { origine: 'IMPORTAZIONE', escluso: true, puoConfigurare: true }
    const MOTIVO_IMPORT = 'Importato: parte solo con Trasmetti ora'

    it('etichetta e tooltip propri; niente «Includi di nuovo», «Escludi», «Togli dalla coda»', () => {
      riga('DA_TRASMETTERE', MOTIVO_IMPORT, true, ferma)
      expect(q('rentri-stato-m1')!.textContent).toContain('Importata, ferma')
      expect(q('rentri-stato-m1')!.textContent).not.toContain("Escluso dall'invio automatico")
      expect(q('rentri-motivo-m1')!.textContent).toContain('Trasmetti ora')
      for (const azione of ['includi', 'escludi', 'togli', 'riprova']) {
        expect(q(`rentri-${azione}-m1`))
          .withContext(azione)
          .toBeNull()
      }
      expect(q('rentri-trasmetti-ora-m1')).not.toBeNull()
    })

    it('«Trasmetti ora» chiede conferma, poi accoda la sola riga e notifica la pagina', () => {
      servizio.trasmetti.and.returnValue(of({ accodate: 1, saltate: [], avvio: 'AVVIATO' }))
      riga('DA_TRASMETTERE', MOTIVO_IMPORT, true, { ...ferma, puoConfigurare: false })
      let cambiato = 0
      fixture.componentInstance.cambiato.subscribe(() => cambiato++)
      clic('rentri-trasmetti-ora-m1')
      fixture.detectChanges()
      expect(servizio.trasmetti).not.toHaveBeenCalled()
      expect(q('rentri-trasmetti-ora-conferma-m1')!.textContent).toContain('2026/12')
      clic('rentri-trasmetti-ora-si-m1')
      expect(servizio.trasmetti).toHaveBeenCalledWith('r1', ['m1'])
      expect(toast.info).toHaveBeenCalled()
      expect(cambiato).toBe(1)
    })

    it('importata già rilasciata: niente «Escludi», «Togli dalla coda» per ADMIN e operatore', () => {
      const rilasciata = { origine: 'IMPORTAZIONE', escluso: false }
      for (const puoConfigurare of [true, false]) {
        riga('DA_TRASMETTERE', null, true, { ...rilasciata, puoConfigurare })
        expect(q('rentri-stato-m1')!.textContent).toContain('Da trasmettere')
        expect(q('rentri-escludi-m1')).withContext(String(puoConfigurare)).toBeNull()
        expect(q('rentri-togli-m1')).withContext(String(puoConfigurare)).not.toBeNull()
        expect(q('rentri-trasmetti-ora-m1')).toBeNull()
        fixture.destroy()
      }
    })

    it('«Togli dalla coda» sull importata rilasciata: la riporta ferma e lo dice', () => {
      servizio.togliDallaCoda.and.returnValue(of(undefined))
      riga('DA_TRASMETTERE', null, true, {
        origine: 'IMPORTAZIONE',
        escluso: false,
        puoConfigurare: true,
      })
      let cambiato = 0
      fixture.componentInstance.cambiato.subscribe(() => cambiato++)
      clic('rentri-togli-m1')
      expect(servizio.togliDallaCoda).toHaveBeenCalledWith('m1')
      expect(toast.success.calls.mostRecent().args[0]).toContain('ferm')
      expect(cambiato).toBe(1)
    })

    it('chi non può trasmettere vede lo stato ma nessuna azione', () => {
      riga('DA_TRASMETTERE', MOTIVO_IMPORT, false, ferma)
      expect(q('rentri-stato-m1')!.textContent).toContain('Importata, ferma')
      expect(q('rentri-trasmetti-ora-m1')).toBeNull()
    })
  })

  it('Verifica: mostra il messaggio del backend', () => {
    servizio.verifica.and.returnValue(
      of({ esito: 'TRASMESSA', stato: 'TRASMESSA', messaggio: 'RENTRI conferma la registrazione.' })
    )
    riga('INCERTA')
    clic('rentri-verifica-m1')
    expect(toast.info).toHaveBeenCalledWith('RENTRI conferma la registrazione.')
  })

  it('Verifica NON_VERIFICABILE: avviso con il messaggio, non info', () => {
    servizio.verifica.and.returnValue(
      of({
        esito: 'NON_VERIFICABILE',
        stato: 'INCERTA',
        messaggio: 'RENTRI non risponde: riprova.',
      })
    )
    riga('INCERTA')
    clic('rentri-verifica-m1')
    expect(toast.warn).toHaveBeenCalledWith('RENTRI non risponde: riprova.')
    expect(toast.info).not.toHaveBeenCalled()
  })

  it('conferma di Trasmetti di nuovo: focus su Sì, e Esc/No riportano il focus al pulsante', fakeAsync(() => {
    riga('RIFIUTATA')
    clic('rentri-riprova-m1')
    fixture.detectChanges()
    tick()
    expect(document.activeElement).toBe(
      document.body.querySelector('[data-testid="rentri-riprova-si-m1"] button')
    )
    q('rentri-riprova-conferma-m1')!.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })
    )
    fixture.detectChanges()
    tick()
    expect(q('rentri-riprova-conferma-m1')).toBeNull()
    expect(document.activeElement).toBe(
      document.body.querySelector('[data-testid="rentri-riprova-m1"] button')
    )
  }))

  it('Trasmetti di nuovo: chiede conferma prima di inviare', () => {
    servizio.trasmetti.and.returnValue(of({ accodate: 1, saltate: [], avvio: 'AVVIATO' }))
    riga('RIFIUTATA')
    clic('rentri-riprova-m1')
    fixture.detectChanges()
    expect(servizio.trasmetti).not.toHaveBeenCalled()
    expect(q('rentri-riprova-conferma-m1')!.textContent).toContain('2026/12')
    clic('rentri-riprova-si-m1')
    expect(servizio.trasmetti).toHaveBeenCalledWith('r1', ['m1'])
  })
})
