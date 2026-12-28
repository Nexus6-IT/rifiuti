import {
  CONTROLLI_LOCALI,
  CopiaCartaceaDifferitaEsecutore,
  TrasmissioneRegistroEsecutore,
  VerificaFirDigitaleEsecutore,
  creaEsecutori,
  type PorteRiallineamento,
  type StatoFirDigitale,
} from './esecutori'
import type { VoceEsecuzione } from './esecuzione-riallineamento.repository'

const voce = (tipo: VoceEsecuzione['tipo'] = 'FIR_DIGITALE_DA_VERIFICARE'): VoceEsecuzione => ({
  id: 'v1',
  tenantId: 't1',
  periodoId: 'p1',
  tipo,
  oggettoTipo: 'FIR',
  oggettoId: 'f1',
  stato: 'DA_FARE',
  scadenza: null,
  tentativi: 0,
  bloccataFino: null,
  riferimento: null,
})

const fir = (o: Partial<StatoFirDigitale> = {}): StatoFirDigitale => ({
  status: 'AWAITING_CARRIER',
  syncStatus: 'PERMANENTLY_FAILED',
  numeroFir: null,
  numeroProposto: null,
  modalita: 'AUTOMATICA',
  transazioneInAttesa: null,
  syncAvviatoAt: null,
  erroreCodice: 'RENTRI_TRASMISSIONE_INCERTA',
  numeroVidimato: 'XYZ 123456/24 AB1',
  ...o,
})

function porte(o: Partial<PorteRiallineamento> = {}): jest.Mocked<PorteRiallineamento> {
  return {
    leggiFirDigitale: jest.fn().mockResolvedValue(fir()),
    firAnnullato: jest.fn().mockResolvedValue(false),
    formularioPressoEnte: jest.fn().mockResolvedValue(true),
    adottaFormulario: jest.fn().mockResolvedValue(true),
    copiaCartaceaRegistrata: jest.fn().mockResolvedValue(false),
    scansioneDifferita: jest.fn().mockResolvedValue(null),
    caricaScansioneDifferita: jest.fn().mockResolvedValue({ ok: true }),
    annullaScansioniDifferite: jest.fn().mockResolvedValue(undefined),
    chiudiScansioneGiaRegistrata: jest.fn().mockResolvedValue(undefined),
    annotazioniDaTrasmettere: jest.fn().mockResolvedValue(0),
    annotazioniDaPersona: jest.fn().mockResolvedValue(0),
    trasmettiRegistro: jest.fn().mockResolvedValue(undefined),
    inviiRegistroAttivi: jest.fn().mockReturnValue(true),
    ...o,
  } as jest.Mocked<PorteRiallineamento>
}

describe('creaEsecutori', () => {
  it('solo FIR_DIGITALE_DA_VERIFICARE e TRASMISSIONE_REGISTRO sono automatiche', () => {
    const e = creaEsecutori(porte())
    expect(Object.keys(e).sort()).toEqual(['FIR_DIGITALE_DA_VERIFICARE', 'TRASMISSIONE_REGISTRO'])
    // Il pericoloso di un FIR cartaceo (L9 aperto), la copia (a interruttore spento), l'annullo e le operazioni sospese sono a gesto.
    expect(e.TRASMISSIONE_PERICOLOSO).toBeUndefined()
    expect(e.COPIA_CARTACEA).toBeUndefined()
    expect(e.NUMERO_DA_ANNULLARE).toBeUndefined()
    expect(e.OPERAZIONE_SOSPESA).toBeUndefined()
  })
})

describe('creaEsecutori: COPIA_CARTACEA dietro RENTRI_COPIA_DIFFERITA_AUTOMATICA', () => {
  const originale = process.env.RENTRI_COPIA_DIFFERITA_AUTOMATICA
  afterEach(() => {
    if (originale === undefined) delete process.env.RENTRI_COPIA_DIFFERITA_AUTOMATICA
    else process.env.RENTRI_COPIA_DIFFERITA_AUTOMATICA = originale
  })

  it.each([undefined, '', 'false', 'TRUE', '1', ' true'])('valore %p: nessun esecutore', valore => {
    if (valore === undefined) delete process.env.RENTRI_COPIA_DIFFERITA_AUTOMATICA
    else process.env.RENTRI_COPIA_DIFFERITA_AUTOMATICA = valore
    expect(creaEsecutori(porte()).COPIA_CARTACEA).toBeUndefined()
  })

  it('solo il testo esatto true registra l esecutore, e si legge a ogni accesso', () => {
    delete process.env.RENTRI_COPIA_DIFFERITA_AUTOMATICA
    const e = creaEsecutori(porte())
    expect(e.COPIA_CARTACEA).toBeUndefined()
    process.env.RENTRI_COPIA_DIFFERITA_AUTOMATICA = 'true'
    expect(e.COPIA_CARTACEA).toBeInstanceOf(CopiaCartaceaDifferitaEsecutore)
    expect(e.COPIA_CARTACEA?.servizio).toBe('FORMULARI')
    process.env.RENTRI_COPIA_DIFFERITA_AUTOMATICA = 'false'
    expect(e.COPIA_CARTACEA).toBeUndefined()
  })
})

describe('CopiaCartaceaDifferitaEsecutore', () => {
  const esegui = (p: PorteRiallineamento) =>
    new CopiaCartaceaDifferitaEsecutore(p).esegui({ tenantId: 't1', voce: voce('COPIA_CARTACEA') })

  it('scansione salvata: la carica e la voce e FATTA', async () => {
    const p = porte({
      scansioneDifferita: jest.fn().mockResolvedValue({ id: 's1', stato: 'DA_CARICARE' }),
    })
    expect(await esegui(p)).toMatchObject({ tipo: 'FATTA' })
    expect(p.caricaScansioneDifferita).toHaveBeenCalledWith('t1', 's1')
  })

  it('scansione IN_CORSO (un altro caricamento): RIMANDATA, nessuna chiamata', async () => {
    const p = porte({
      scansioneDifferita: jest.fn().mockResolvedValue({ id: 's1', stato: 'IN_CORSO' }),
    })
    expect(await esegui(p)).toMatchObject({ tipo: 'RIMANDATA' })
    expect(p.caricaScansioneDifferita).not.toHaveBeenCalled()
  })

  it('scansione in errore: si riprova', async () => {
    const p = porte({
      scansioneDifferita: jest.fn().mockResolvedValue({ id: 's1', stato: 'IN_ERRORE' }),
    })
    expect(await esegui(p)).toMatchObject({ tipo: 'FATTA' })
    expect(p.caricaScansioneDifferita).toHaveBeenCalledTimes(1)
  })

  it('nessuna scansione salvata: ERRORE definitivo che richiede una persona, nessuna chiamata', async () => {
    const p = porte()
    expect(await esegui(p)).toMatchObject({
      tipo: 'ERRORE',
      codice: 'RIALLINEAMENTO_RICHIEDE_INTERVENTO',
      definitivo: true,
    })
    expect(p.caricaScansioneDifferita).not.toHaveBeenCalled()
  })

  it('gia CARICATA: FATTA senza ricaricare', async () => {
    const p = porte({
      scansioneDifferita: jest.fn().mockResolvedValue({ id: 's1', stato: 'CARICATA' }),
    })
    expect(await esegui(p)).toMatchObject({ tipo: 'FATTA' })
    expect(p.caricaScansioneDifferita).not.toHaveBeenCalled()
  })

  it('copia registrata a mano nel frattempo: FATTA, non un errore', async () => {
    const p = porte({
      scansioneDifferita: jest.fn().mockResolvedValue({ id: 's1', stato: 'DA_CARICARE' }),
      caricaScansioneDifferita: jest.fn().mockResolvedValue({
        ok: false,
        codice: 'COPIA_DIFFERITA_COPIA_GIA_REGISTRATA',
        messaggio: 'x',
        definitivo: true,
      }),
    })
    expect(await esegui(p)).toMatchObject({ tipo: 'FATTA' })
  })

  it('errore del caricamento: porta codice, messaggio fisso e definitivo come dichiarati', async () => {
    const p = porte({
      scansioneDifferita: jest.fn().mockResolvedValue({ id: 's1', stato: 'DA_CARICARE' }),
      caricaScansioneDifferita: jest.fn().mockResolvedValue({
        ok: false,
        codice: 'RENTRI_HTTP_503',
        messaggio: 'non concluso',
        definitivo: false,
      }),
    })
    expect(await esegui(p)).toEqual({
      tipo: 'ERRORE',
      codice: 'RENTRI_HTTP_503',
      messaggio: 'non concluso',
      definitivo: false,
    })
  })
})

describe('VerificaFirDigitaleEsecutore', () => {
  const esegui = (p: PorteRiallineamento) =>
    new VerificaFirDigitaleEsecutore(p).esegui({ tenantId: 't1', voce: voce() })

  it("esito incerto, formulario presso l'ente col numero vidimato: lo adotta e la voce e FATTA", async () => {
    const p = porte()
    const r = await esegui(p)
    expect(r.tipo).toBe('FATTA')
    expect(p.formularioPressoEnte).toHaveBeenCalledWith('t1', 'XYZ 123456/24 AB1')
    expect(p.adottaFormulario).toHaveBeenCalledTimes(1)
    expect(p.adottaFormulario).toHaveBeenCalledWith('t1', 'f1', 'XYZ 123456/24 AB1')
  })

  it("l'ente non ha il formulario: serve una persona, MAI una nuova creazione (nessuna adozione)", async () => {
    const p = porte({ formularioPressoEnte: jest.fn().mockResolvedValue(false) })
    const r = await esegui(p)
    expect(r).toMatchObject({
      tipo: 'ERRORE',
      codice: 'RENTRI_FORMULARIO_NON_TROVATO',
      definitivo: true,
    })
    expect(p.adottaFormulario).not.toHaveBeenCalled()
  })

  it("nessun numero da cercare: IN_ERRORE definitivo, nessuna chiamata all'ente", async () => {
    const p = porte({
      leggiFirDigitale: jest.fn().mockResolvedValue(fir({ numeroVidimato: null })),
    })
    const r = await esegui(p)
    expect(r).toMatchObject({ tipo: 'ERRORE', codice: 'RENTRI_NESSUN_NUMERO_DA_CERCARE' })
    expect(p.formularioPressoEnte).not.toHaveBeenCalled()
  })

  it('numero attribuito diverso (errore della sync): RENTRI_NUMERO_FIR_DIVERSO definitivo, nessuna ricerca', async () => {
    const p = porte({
      leggiFirDigitale: jest
        .fn()
        .mockResolvedValue(
          fir({ erroreCodice: 'RENTRI_NUMERO_FIR_DIVERSO', numeroFir: 'ALTRO 1' })
        ),
    })
    const r = await esegui(p)
    expect(r).toMatchObject({
      tipo: 'ERRORE',
      codice: 'RENTRI_NUMERO_FIR_DIVERSO',
      definitivo: true,
    })
    expect(p.formularioPressoEnte).not.toHaveBeenCalled()
  })

  it('FIR gia legato col numero vidimato: FATTA_ALTROVE; legato con un numero diverso: NUMERO_FIR_DIVERSO', async () => {
    const legato = porte({
      leggiFirDigitale: jest
        .fn()
        .mockResolvedValue(
          fir({ syncStatus: 'SYNCED', erroreCodice: null, numeroFir: 'XYZ-123456-24-AB1' })
        ),
    })
    expect((await esegui(legato)).tipo).toBe('FATTA_ALTROVE')
    expect(legato.formularioPressoEnte).not.toHaveBeenCalled()
    const diverso = porte({
      leggiFirDigitale: jest
        .fn()
        .mockResolvedValue(fir({ syncStatus: 'SYNCED', erroreCodice: null, numeroFir: 'ZZZ 9' })),
    })
    expect(await esegui(diverso)).toMatchObject({ codice: 'RENTRI_NUMERO_FIR_DIVERSO' })
  })

  it("annullato senza incertezza: NON_DOVUTA, senza chiamare l'ente", async () => {
    const p = porte({
      leggiFirDigitale: jest
        .fn()
        .mockResolvedValue(fir({ status: 'CANCELLED', syncStatus: 'SYNCED', erroreCodice: null })),
    })
    expect((await esegui(p)).tipo).toBe('NON_DOVUTA')
    expect(p.formularioPressoEnte).not.toHaveBeenCalled()
  })

  it("I5: annullato ma con esito incerto, formulario presente presso l'ente: IN_ERRORE, annullarlo sul portale", async () => {
    const p = porte({
      leggiFirDigitale: jest.fn().mockResolvedValue(fir({ status: 'CANCELLED' })),
    })
    expect(await esegui(p)).toMatchObject({
      tipo: 'ERRORE',
      codice: 'RENTRI_FORMULARIO_PRESENTE_FIR_ANNULLATO',
    })
    expect(p.formularioPressoEnte).toHaveBeenCalledWith('t1', 'XYZ 123456/24 AB1')
    expect(p.adottaFormulario).not.toHaveBeenCalled()
  })

  it('I5: annullato con esito incerto (SYNCING, transazione in attesa) e formulario assente: NON_DOVUTA', async () => {
    for (const o of [
      { syncStatus: 'SYNCING', erroreCodice: null },
      { syncStatus: 'FAILED', erroreCodice: null, transazioneInAttesa: 'tx1' },
    ]) {
      const p = porte({
        leggiFirDigitale: jest.fn().mockResolvedValue(fir({ status: 'CANCELLED', ...o })),
        formularioPressoEnte: jest.fn().mockResolvedValue(false),
      })
      expect((await esegui(p)).tipo).toBe('NON_DOVUTA')
      expect(p.formularioPressoEnte).toHaveBeenCalledTimes(1)
    }
  })

  it("I3: SYNCING e sempre RIMANDATA, anche se stallato; nessuna chiamata all'ente", async () => {
    const p = porte({
      leggiFirDigitale: jest.fn().mockResolvedValue(
        fir({
          syncStatus: 'SYNCING',
          erroreCodice: null,
          syncAvviatoAt: new Date(Date.now() - 60 * 60_000),
        })
      ),
    })
    expect((await esegui(p)).tipo).toBe('RIMANDATA')
    expect(p.formularioPressoEnte).not.toHaveBeenCalled()
  })

  it('I3: adozione non riuscita perche il FIR e cambiato nel frattempo: RIMANDATA', async () => {
    const p = porte({ adottaFormulario: jest.fn().mockResolvedValue(false) })
    expect((await esegui(p)).tipo).toBe('RIMANDATA')
  })

  it('I1: IBRIDA, proposta di legame in attesa (SYNCED, solo numero proposto): RIMANDATA, nessuna adozione; confermato: FATTA_ALTROVE', async () => {
    const inAttesa = porte({
      leggiFirDigitale: jest.fn().mockResolvedValue(
        fir({
          syncStatus: 'SYNCED',
          erroreCodice: null,
          numeroProposto: 'BCDFGH00001JK',
          numeroVidimato: null,
          modalita: 'IBRIDA',
        })
      ),
    })
    expect((await esegui(inAttesa)).tipo).toBe('RIMANDATA')
    expect(inAttesa.formularioPressoEnte).not.toHaveBeenCalled()
    expect(inAttesa.adottaFormulario).not.toHaveBeenCalled()
    const confermato = porte({
      leggiFirDigitale: jest.fn().mockResolvedValue(
        fir({
          syncStatus: 'SYNCED',
          erroreCodice: null,
          numeroFir: 'BCDFGH00001JK',
          numeroVidimato: null,
        })
      ),
    })
    expect((await esegui(confermato)).tipo).toBe('FATTA_ALTROVE')
  })

  it('I1: SYNCED senza alcun numero non si adotta mai', async () => {
    const p = porte({
      leggiFirDigitale: jest
        .fn()
        .mockResolvedValue(fir({ syncStatus: 'SYNCED', erroreCodice: null })),
    })
    expect((await esegui(p)).tipo).toBe('RIMANDATA')
    expect(p.adottaFormulario).not.toHaveBeenCalled()
  })

  it('I2: PERMANENTLY_FAILED con rifiuto definitivo: NON_DOVUTA; FAILED ritentabile: RIMANDATA; PERMANENTLY_FAILED transitorio (tentativi finiti): si cerca', async () => {
    const con = (o: Partial<StatoFirDigitale>, p = porte()) => {
      p.leggiFirDigitale.mockResolvedValue(fir(o))
      return esegui(p)
    }
    expect((await con({ erroreCodice: 'RENTRI_VALIDATION_ERROR' })).tipo).toBe('NON_DOVUTA')
    expect((await con({ erroreCodice: 'RENTRI_FORBIDDEN' })).tipo).toBe('NON_DOVUTA')
    expect((await con({ syncStatus: 'FAILED', erroreCodice: 'RENTRI_RATE_LIMITED' })).tipo).toBe(
      'RIMANDATA'
    )
    const cerca = porte()
    expect((await con({ erroreCodice: 'RENTRI_RATE_LIMITED' }, cerca)).tipo).toBe('FATTA')
    expect(cerca.formularioPressoEnte).toHaveBeenCalledTimes(1)
  })

  it('M8: numero del FIR diverso dal vidimato fuori da SYNCED: errore, nessuna adozione', async () => {
    const p = porte({
      leggiFirDigitale: jest
        .fn()
        .mockResolvedValue(fir({ numeroFir: 'ZZZ 9', numeroVidimato: 'BCDFGH00001JK' })),
    })
    expect(await esegui(p)).toMatchObject({ codice: 'RENTRI_NUMERO_FIR_DIVERSO' })
    expect(p.adottaFormulario).not.toHaveBeenCalled()
  })

  it('I4: PENDING in MANUALE richiede una persona; in AUTOMATICA/IBRIDA e RIMANDATA', async () => {
    const con = (modalita: 'MANUALE' | 'AUTOMATICA' | 'IBRIDA') =>
      esegui(
        porte({
          leggiFirDigitale: jest
            .fn()
            .mockResolvedValue(fir({ syncStatus: 'PENDING', erroreCodice: null, modalita })),
        })
      )
    expect(await con('MANUALE')).toMatchObject({
      tipo: 'ERRORE',
      codice: 'RIALLINEAMENTO_RICHIEDE_INTERVENTO',
    })
    expect(((await con('MANUALE')) as { definitivo?: boolean }).definitivo).toBeUndefined()
    expect((await con('AUTOMATICA')).tipo).toBe('RIMANDATA')
    expect((await con('IBRIDA')).tipo).toBe('RIMANDATA')
  })

  it('FIR non trovato: errore definitivo', async () => {
    const r = await esegui(porte({ leggiFirDigitale: jest.fn().mockResolvedValue(null) }))
    expect(r).toMatchObject({ tipo: 'ERRORE', definitivo: true })
  })
})

describe('TrasmissioneRegistroEsecutore', () => {
  const esegui = (p: PorteRiallineamento) =>
    new TrasmissioneRegistroEsecutore(p).esegui({
      tenantId: 't1',
      voce: { ...voce('TRASMISSIONE_REGISTRO'), oggettoTipo: 'REGISTRO', oggettoId: 'r1' },
    })

  it("nessuna annotazione da trasmettere: FATTA senza chiamare l'ente", async () => {
    const p = porte()
    expect((await esegui(p)).tipo).toBe('FATTA')
    expect(p.trasmettiRegistro).not.toHaveBeenCalled()
  })

  it('annotazioni in coda: un giro F2-9, poi FATTA se non ne restano', async () => {
    const conta = jest.fn().mockResolvedValueOnce(3).mockResolvedValueOnce(0)
    const p = porte({ annotazioniDaTrasmettere: conta })
    expect((await esegui(p)).tipo).toBe('FATTA')
    expect(p.trasmettiRegistro).toHaveBeenCalledWith('t1', 'r1')
  })

  it('ne restano dopo il giro: RIMANDATA (non e un errore)', async () => {
    const p = porte({ annotazioniDaTrasmettere: jest.fn().mockResolvedValue(2) })
    expect((await esegui(p)).tipo).toBe('RIMANDATA')
  })

  it('I4: restano solo righe che chiedono una persona: ERRORE non definitivo', async () => {
    const p = porte({
      annotazioniDaTrasmettere: jest.fn().mockResolvedValue(2),
      annotazioniDaPersona: jest.fn().mockResolvedValue(2),
    })
    const r = await esegui(p)
    expect(r).toMatchObject({ tipo: 'ERRORE', codice: 'RIALLINEAMENTO_RICHIEDE_INTERVENTO' })
    expect((r as { definitivo?: boolean }).definitivo).toBeUndefined()
  })

  it('I4: righe in coda e righe da persona insieme: RIMANDATA (la coda si smaltisce)', async () => {
    const p = porte({
      annotazioniDaTrasmettere: jest.fn().mockResolvedValue(3),
      annotazioniDaPersona: jest.fn().mockResolvedValue(1),
    })
    expect((await esegui(p)).tipo).toBe('RIMANDATA')
  })

  it('interruttore degli invii spento: RIMANDATA, nessun giro', async () => {
    const p = porte({
      annotazioniDaTrasmettere: jest.fn().mockResolvedValue(2),
      inviiRegistroAttivi: jest.fn().mockReturnValue(false),
    })
    expect((await esegui(p)).tipo).toBe('RIMANDATA')
    expect(p.trasmettiRegistro).not.toHaveBeenCalled()
  })
})

describe('CONTROLLI_LOCALI', () => {
  const ctx = (tipo: VoceEsecuzione['tipo']) => ({ tenantId: 't1', voce: voce(tipo) })

  it('FIR annullato: pericoloso, copia e FIR digitale non sono piu dovuti; NUMERO_DA_ANNULLARE e SOSPESA non hanno controlli', async () => {
    const p = porte({ firAnnullato: jest.fn().mockResolvedValue(true) })
    for (const tipo of ['TRASMISSIONE_PERICOLOSO', 'COPIA_CARTACEA'] as const) {
      const c = CONTROLLI_LOCALI[tipo]
      expect(await c?.(ctx(tipo), p)).toMatchObject({ tipo: 'NON_DOVUTA' })
    }
    // La scansione salvata di un FIR annullato si annulla (file cancellato), solo per la copia cartacea.
    expect(p.annullaScansioniDifferite).toHaveBeenCalledTimes(1)
    expect(p.annullaScansioniDifferite).toHaveBeenCalledWith('t1', 'f1')
    // FIR digitale: l'annullo non scioglie l'incertezza, decide l'esecutore (I5).
    expect(CONTROLLI_LOCALI.FIR_DIGITALE_DA_VERIFICARE).toBeUndefined()
    expect(CONTROLLI_LOCALI.NUMERO_DA_ANNULLARE).toBeDefined()
    expect(CONTROLLI_LOCALI.OPERAZIONE_SOSPESA).toBeUndefined()
    expect(CONTROLLI_LOCALI.TRASMISSIONE_REGISTRO).toBeUndefined()
  })

  it('NUMERO_DA_ANNULLARE: scarta la scansione salvata del FIR e lascia la voce a gesto (null)', async () => {
    const p = porte()
    expect(await CONTROLLI_LOCALI.NUMERO_DA_ANNULLARE?.(ctx('NUMERO_DA_ANNULLARE'), p)).toBeNull()
    expect(p.annullaScansioniDifferite).toHaveBeenCalledWith('t1', 'f1')
  })

  it('COPIA_CARTACEA: copia gia registrata = FATTA, altrimenti nessuna decisione', async () => {
    const fatta = porte({ copiaCartaceaRegistrata: jest.fn().mockResolvedValue(true) })
    expect(await CONTROLLI_LOCALI.COPIA_CARTACEA?.(ctx('COPIA_CARTACEA'), fatta)).toMatchObject({
      tipo: 'FATTA',
    })
    expect(fatta.chiudiScansioneGiaRegistrata).toHaveBeenCalledWith('t1', 'f1')
    expect(await CONTROLLI_LOCALI.COPIA_CARTACEA?.(ctx('COPIA_CARTACEA'), porte())).toBeNull()
  })

  it('COPIA_CARTACEA: scansione salvata CARICATA = FATTA; in attesa o assente = nessuna decisione', async () => {
    const caricata = porte({
      scansioneDifferita: jest.fn().mockResolvedValue({ id: 's1', stato: 'CARICATA' }),
    })
    expect(await CONTROLLI_LOCALI.COPIA_CARTACEA?.(ctx('COPIA_CARTACEA'), caricata)).toMatchObject({
      tipo: 'FATTA',
    })
    for (const stato of ['DA_CARICARE', 'IN_ERRORE'] as const) {
      const inAttesa = porte({
        scansioneDifferita: jest.fn().mockResolvedValue({ id: 's1', stato }),
      })
      expect(await CONTROLLI_LOCALI.COPIA_CARTACEA?.(ctx('COPIA_CARTACEA'), inAttesa)).toBeNull()
    }
  })
})
