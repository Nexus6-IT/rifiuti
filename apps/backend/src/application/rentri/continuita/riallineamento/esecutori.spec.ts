import {
  CONTROLLI_LOCALI,
  TrasmissioneRegistroEsecutore,
  VerificaFirDigitaleEsecutore,
  creaEsecutori,
  type PorteRiallineamento,
  type StatoFirDigitale,
} from './esecutori'
import type { VoceEsecuzione } from './esecuzione-riallineamento.repository'

const ORA = new Date('2026-12-10T10:00:00Z')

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
  syncStatus: 'FAILED',
  numeroFir: null,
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
    adottaFormulario: jest.fn().mockResolvedValue(undefined),
    copiaCartaceaRegistrata: jest.fn().mockResolvedValue(false),
    annotazioniDaTrasmettere: jest.fn().mockResolvedValue(0),
    trasmettiRegistro: jest.fn().mockResolvedValue(undefined),
    inviiRegistroAttivi: jest.fn().mockReturnValue(true),
    ...o,
  } as jest.Mocked<PorteRiallineamento>
}

describe('creaEsecutori', () => {
  it('solo FIR_DIGITALE_DA_VERIFICARE e TRASMISSIONE_REGISTRO sono automatiche', () => {
    const e = creaEsecutori(porte())
    expect(Object.keys(e).sort()).toEqual(['FIR_DIGITALE_DA_VERIFICARE', 'TRASMISSIONE_REGISTRO'])
    // Il pericoloso di un FIR cartaceo (L9 aperto), la copia, l'annullo e le operazioni sospese sono a gesto.
    expect(e.TRASMISSIONE_PERICOLOSO).toBeUndefined()
    expect(e.COPIA_CARTACEA).toBeUndefined()
    expect(e.NUMERO_DA_ANNULLARE).toBeUndefined()
    expect(e.OPERAZIONE_SOSPESA).toBeUndefined()
  })
})

describe('VerificaFirDigitaleEsecutore', () => {
  const esegui = (p: PorteRiallineamento) =>
    new VerificaFirDigitaleEsecutore(p, () => ORA).esegui({ tenantId: 't1', voce: voce() })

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

  it('annullato: NON_DOVUTA; sync viva o ritentativo previsto: RIMANDATA; rifiuto definitivo: NON_DOVUTA', async () => {
    const con = (o: Partial<StatoFirDigitale>) =>
      esegui(porte({ leggiFirDigitale: jest.fn().mockResolvedValue(fir(o)) }))
    expect((await con({ status: 'CANCELLED' })).tipo).toBe('NON_DOVUTA')
    expect(
      (
        await con({
          syncStatus: 'SYNCING',
          erroreCodice: null,
          syncAvviatoAt: new Date(ORA.getTime() - 60_000),
        })
      ).tipo
    ).toBe('RIMANDATA')
    expect((await con({ syncStatus: 'PENDING', erroreCodice: null })).tipo).toBe('RIMANDATA')
    expect((await con({ erroreCodice: 'RENTRI_RATE_LIMITED' })).tipo).toBe('RIMANDATA')
    expect((await con({ erroreCodice: 'RENTRI_VALIDATION_ERROR' })).tipo).toBe('NON_DOVUTA')
  })

  it("SYNCING stallato (oltre 15 minuti): si verifica presso l'ente", async () => {
    const p = porte({
      leggiFirDigitale: jest.fn().mockResolvedValue(
        fir({
          syncStatus: 'SYNCING',
          erroreCodice: null,
          syncAvviatoAt: new Date(ORA.getTime() - 20 * 60_000),
        })
      ),
    })
    expect((await esegui(p)).tipo).toBe('FATTA')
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
    for (const tipo of [
      'TRASMISSIONE_PERICOLOSO',
      'COPIA_CARTACEA',
      'FIR_DIGITALE_DA_VERIFICARE',
    ] as const) {
      const c = CONTROLLI_LOCALI[tipo]
      expect(await c?.(ctx(tipo), p)).toMatchObject({ tipo: 'NON_DOVUTA' })
    }
    expect(CONTROLLI_LOCALI.NUMERO_DA_ANNULLARE).toBeUndefined()
    expect(CONTROLLI_LOCALI.OPERAZIONE_SOSPESA).toBeUndefined()
    expect(CONTROLLI_LOCALI.TRASMISSIONE_REGISTRO).toBeUndefined()
  })

  it('COPIA_CARTACEA: copia gia registrata = FATTA, altrimenti nessuna decisione', async () => {
    const fatta = porte({ copiaCartaceaRegistrata: jest.fn().mockResolvedValue(true) })
    expect(await CONTROLLI_LOCALI.COPIA_CARTACEA?.(ctx('COPIA_CARTACEA'), fatta)).toMatchObject({
      tipo: 'FATTA',
    })
    expect(await CONTROLLI_LOCALI.COPIA_CARTACEA?.(ctx('COPIA_CARTACEA'), porte())).toBeNull()
  })
})
