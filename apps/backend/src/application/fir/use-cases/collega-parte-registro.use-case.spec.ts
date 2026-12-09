import { ConflictException, NotFoundException, UnprocessableEntityException } from '@nestjs/common'
import { FirNonTrovatoError } from '../../../core/domain/errors'
import {
  AnagraficaCandidata,
  CollegaParteRegistroUseCase,
  IFirCollegaParteRepository,
  LetturaCollegamentoParte,
  corrispondeAlloSnapshot,
  corrispondeEsatta,
  motivoNonCollegabile,
} from './collega-parte-registro.use-case'

const ANAG: AnagraficaCandidata = {
  id: 'a1',
  dittaId: 'dit-1',
  ragioneSociale: 'Rossi SRL',
  partitaIva: '01234567897',
  codiceFiscale: null,
}

describe('corrispondeAlloSnapshot', () => {
  it('coincide per partita IVA', () => {
    expect(corrispondeAlloSnapshot({ partitaIva: '01234567897', codiceFiscale: null }, ANAG)).toBe(
      true
    )
  })

  it('coincide per codice fiscale di un privato (senza partita IVA nello snapshot)', () => {
    const privato = { ...ANAG, partitaIva: null, codiceFiscale: 'rssmra80a01h501u' }
    expect(
      corrispondeAlloSnapshot({ partitaIva: '', codiceFiscale: 'RSSMRA80A01H501U' }, privato)
    ).toBe(true)
  })

  it('non coincide se gli identificativi sono diversi', () => {
    expect(corrispondeAlloSnapshot({ partitaIva: '99999999999', codiceFiscale: null }, ANAG)).toBe(
      false
    )
  })

  it('non coincide se la partita IVA combacia ma il codice fiscale, presente da entrambe le parti, no', () => {
    const a = { ...ANAG, codiceFiscale: 'AAAAAA00A00A000A' }
    expect(
      corrispondeAlloSnapshot({ partitaIva: '01234567897', codiceFiscale: 'BBBBBB00B00B000B' }, a)
    ).toBe(false)
  })

  it('non coincide se lo snapshot non ha alcun identificativo', () => {
    expect(corrispondeAlloSnapshot({ partitaIva: '', codiceFiscale: null }, ANAG)).toBe(false)
  })
})

describe('corrispondeEsatta (usata dallo script per il ricollegamento automatico)', () => {
  it('serve che ogni identificativo presente nello snapshot coincida', () => {
    expect(corrispondeEsatta({ partitaIva: '01234567897', codiceFiscale: null }, ANAG)).toBe(true)
  })

  it('un identificativo dello snapshot assente nell anagrafica non basta (Gruppo IVA)', () => {
    const a = { ...ANAG, codiceFiscale: null }
    expect(
      corrispondeEsatta({ partitaIva: '01234567897', codiceFiscale: 'RSSMRA80A01H501U' }, a)
    ).toBe(false)
  })

  it('senza identificativi nello snapshot non corrisponde', () => {
    expect(corrispondeEsatta({ partitaIva: '', codiceFiscale: null }, ANAG)).toBe(false)
  })
})

describe('motivoNonCollegabile', () => {
  const l = (statoDb: string, rentri: string | null = null, mod = false) => ({
    statoDb,
    rentriStatoFormulario: rentri,
    bozzaModificabile: mod,
  })

  it('una bozza modificabile va corretta con la modifica', () => {
    expect(motivoNonCollegabile(l('DRAFT', null, true))).toBe('BOZZA')
  })

  it.each([
    ['AWAITING_PRODUCER', false],
    ['DRAFT', false], // legata a RENTRI o firmata: la modifica non e' possibile
  ])('%s non modificabile (%s): si puo collegare', (stato, mod) => {
    expect(motivoNonCollegabile(l(stato, null, mod))).toBeNull()
  })

  it('annullato in locale', () => {
    expect(motivoNonCollegabile(l('CANCELLED'))).toBe('ANNULLATO')
  })

  it('annullato all ente anche se lo stato locale e ancora emesso o completato (firAnnullato)', () => {
    expect(motivoNonCollegabile(l('COMPLETED', 'Annullato'))).toBe('ANNULLATO')
    expect(motivoNonCollegabile(l('AWAITING_CARRIER', 'Annullato'))).toBe('ANNULLATO')
  })

  it.each(['AWAITING_CARRIER', 'AWAITING_RECEIVER', 'COMPLETED', 'SYNCED_TO_RENTRI'])(
    '%s si puo collegare',
    stato => {
      expect(motivoNonCollegabile(l(stato, 'Accettato'))).toBeNull()
    }
  )
})

describe('CollegaParteRegistroUseCase', () => {
  const lettura = (o: Partial<LetturaCollegamentoParte> = {}): LetturaCollegamentoParte => ({
    statoDb: 'AWAITING_CARRIER',
    rentriStatoFormulario: null,
    bozzaModificabile: false,
    riferimentoAttuale: null,
    snapshot: { partitaIva: '01234567897', codiceFiscale: null },
    sedeDittaId: null,
    anagrafica: ANAG,
    ...o,
  })

  let repo: jest.Mocked<IFirCollegaParteRepository>
  let uc: CollegaParteRegistroUseCase
  const cmd = {
    tenantId: 't1',
    firId: 'f1',
    ruolo: 'PRODUTTORE' as const,
    registroId: 'a1',
    userId: 'u1',
  }

  /** Il repository finto esegue la verifica sulla lettura data, come sotto lock. */
  const conLettura = (l: LetturaCollegamentoParte) =>
    repo.collegaParte.mockImplementation(async (_i, verifica) => {
      verifica(l)
      return { versione: 8 }
    })

  beforeEach(() => {
    repo = { leggiCandidati: jest.fn(), collegaParte: jest.fn(), collegaParteInTx: jest.fn() }
    uc = new CollegaParteRegistroUseCase(repo)
  })

  it('collega quando tutto torna', async () => {
    conLettura(lettura())
    await expect(uc.collega(cmd)).resolves.toEqual({ versione: 8 })
  })

  it('FIR in bozza: 409 FIR_PARTE_BOZZA', async () => {
    conLettura(lettura({ statoDb: 'DRAFT', bozzaModificabile: true }))
    await expect(uc.collega(cmd)).rejects.toMatchObject({
      response: expect.objectContaining({ codice: 'FIR_PARTE_BOZZA' }),
    })
    await expect(uc.collega(cmd)).rejects.toBeInstanceOf(ConflictException)
  })

  it('bozza non modificabile (legata o firmata): si collega', async () => {
    conLettura(lettura({ statoDb: 'DRAFT', bozzaModificabile: false }))
    await expect(uc.collega(cmd)).resolves.toEqual({ versione: 8 })
  })

  it('il messaggio della bozza indica la modifica', async () => {
    conLettura(lettura({ statoDb: 'DRAFT', bozzaModificabile: true }))
    const e = await uc.collega(cmd).catch((x: ConflictException) => x)
    expect(JSON.stringify((e as ConflictException).getResponse())).toMatch(/modifica/i)
  })

  it('FIR annullato all ente (stato locale completato): 409 FIR_PARTE_ANNULLATO', async () => {
    conLettura(lettura({ statoDb: 'COMPLETED', rentriStatoFormulario: 'Annullato' }))
    await expect(uc.collega(cmd)).rejects.toMatchObject({
      response: expect.objectContaining({ codice: 'FIR_PARTE_ANNULLATO' }),
    })
  })

  it('la sede del FIR appartiene a un altra ditta: 422', async () => {
    conLettura(lettura({ sedeDittaId: 'altra-ditta' }))
    await expect(uc.collega(cmd)).rejects.toBeInstanceOf(UnprocessableEntityException)
  })

  it('la sede del FIR appartiene alla stessa ditta: si collega', async () => {
    conLettura(lettura({ sedeDittaId: 'dit-1' }))
    await expect(uc.collega(cmd)).resolves.toEqual({ versione: 8 })
  })

  it('FIR annullato: 409 FIR_PARTE_ANNULLATO', async () => {
    conLettura(lettura({ statoDb: 'CANCELLED' }))
    await expect(uc.collega(cmd)).rejects.toMatchObject({
      response: expect.objectContaining({ codice: 'FIR_PARTE_ANNULLATO' }),
    })
  })

  it('parte gia collegata: 409 PARTE_GIA_COLLEGATA', async () => {
    conLettura(lettura({ riferimentoAttuale: 'x' }))
    await expect(uc.collega(cmd)).rejects.toMatchObject({
      response: expect.objectContaining({ codice: 'PARTE_GIA_COLLEGATA' }),
    })
  })

  it('anagrafica assente (o di un altra azienda): 404', async () => {
    conLettura(lettura({ anagrafica: null }))
    await expect(uc.collega(cmd)).rejects.toBeInstanceOf(NotFoundException)
  })

  it('codice fiscale / partita IVA diversi: 422 e nessun dato personale nel messaggio', async () => {
    conLettura(lettura({ anagrafica: { ...ANAG, partitaIva: '99999999999' } }))
    const errore: UnprocessableEntityException = await uc.collega(cmd).catch(e => e)
    expect(errore).toBeInstanceOf(UnprocessableEntityException)
    expect(JSON.stringify(errore.getResponse())).not.toMatch(/01234567897|99999999999/)
  })

  it('FIR assente: propaga FirNonTrovatoError', async () => {
    repo.collegaParte.mockRejectedValue(new FirNonTrovatoError())
    await expect(uc.collega(cmd)).rejects.toBeInstanceOf(FirNonTrovatoError)
  })

  describe('candidati', () => {
    it('restituisce solo le anagrafiche che corrispondono allo snapshot', async () => {
      repo.leggiCandidati.mockResolvedValue({
        statoDb: 'AWAITING_CARRIER',
        rentriStatoFormulario: null,
        bozzaModificabile: false,
        riferimentoAttuale: null,
        snapshot: { partitaIva: '01234567897', codiceFiscale: null },
        sedeDittaId: null,
        potenziali: [ANAG, { ...ANAG, id: 'a2', partitaIva: '99999999999' }],
      })
      const r = await uc.candidati({ tenantId: 't1', firId: 'f1', ruolo: 'PRODUTTORE' })
      expect(r.map(c => c.id)).toEqual(['a1'])
    })

    it('esclude le candidate di una ditta diversa da quella della sede del FIR', async () => {
      repo.leggiCandidati.mockResolvedValue({
        statoDb: 'AWAITING_CARRIER',
        rentriStatoFormulario: null,
        bozzaModificabile: false,
        riferimentoAttuale: null,
        snapshot: { partitaIva: '01234567897', codiceFiscale: null },
        sedeDittaId: 'altra-ditta',
        potenziali: [ANAG],
      })
      const r = await uc.candidati({ tenantId: 't1', firId: 'f1', ruolo: 'PRODUTTORE' })
      expect(r).toEqual([])
    })

    it('parte gia collegata: 409', async () => {
      repo.leggiCandidati.mockResolvedValue({
        statoDb: 'AWAITING_CARRIER',
        rentriStatoFormulario: null,
        bozzaModificabile: false,
        riferimentoAttuale: 'x',
        snapshot: { partitaIva: '01234567897', codiceFiscale: null },
        sedeDittaId: null,
        potenziali: [],
      })
      await expect(
        uc.candidati({ tenantId: 't1', firId: 'f1', ruolo: 'PRODUTTORE' })
      ).rejects.toBeInstanceOf(ConflictException)
    })

    it('FIR in bozza: 409', async () => {
      repo.leggiCandidati.mockResolvedValue({
        statoDb: 'DRAFT',
        rentriStatoFormulario: null,
        bozzaModificabile: true,
        riferimentoAttuale: null,
        snapshot: { partitaIva: '01234567897', codiceFiscale: null },
        sedeDittaId: null,
        potenziali: [],
      })
      await expect(
        uc.candidati({ tenantId: 't1', firId: 'f1', ruolo: 'PRODUTTORE' })
      ).rejects.toBeInstanceOf(ConflictException)
    })
  })
})
