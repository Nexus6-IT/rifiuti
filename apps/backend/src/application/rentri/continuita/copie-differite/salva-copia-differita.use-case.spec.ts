import { DomainException } from '../../../../domain/shared/domain-exception'
import { SalvaCopiaDifferitaUseCase } from './salva-copia-differita.use-case'
import type { CopiaDifferitaMeta } from './copia-differita'

const PDF = Buffer.from('%PDF-1.4\n%sintetico\n', 'latin1')
const PERIODO = 'periodo-aperto'
const FIR = '11111111-1111-4111-8111-111111111111'

const dati = (o: Record<string, unknown> = {}) => ({
  numeroFir: 'XYZW 123456 BC',
  dataEmissione: new Date('2026-12-10T00:00:00.000Z'),
  produttore: { codiceFiscale: '12345678903', denominazione: 'Produttore Srl' },
  trasportatori: [{ codiceFiscale: '12345678903', denominazione: 'Trasporti Srl' }],
  ...o,
})

const meta: CopiaDifferitaMeta = {
  id: 'c1',
  firId: FIR,
  periodoId: PERIODO,
  numeroFir: 'XYZW123456BC',
  nomeFile: 'scan.pdf',
  mime: 'application/pdf',
  dimensioneByte: PDF.length,
  stato: 'DA_CARICARE',
  copiaId: null,
  erroreCodice: null,
  salvataIl: new Date(),
  caricataIl: null,
  avviso: null,
}

function crea(
  o: {
    periodo?: { id: string } | null
    fir?: unknown
    trovato?: string | null
    salva?: jest.Mock
  } = {}
) {
  const repo = {
    leggiFirPerSalvataggio: jest.fn().mockResolvedValue(
      'fir' in o
        ? o.fir
        : {
            annullato: false,
            continuitaPeriodoId: PERIODO,
            aziendaTrasportatrice: true,
            numeroVidimato: 'XYZW 123456 BC',
          }
    ),
    trovaFirPerNumero: jest.fn().mockResolvedValue('trovato' in o ? o.trovato : FIR),
    salva: o.salva ?? jest.fn().mockResolvedValue(meta),
  }
  const continuita = {
    perTenant: jest.fn().mockResolvedValue('periodo' in o ? o.periodo : { id: PERIODO }),
  }
  const logger = { setContext: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() }
  const uc = new SalvaCopiaDifferitaUseCase(repo as never, continuita as never, logger as never)
  return { uc, repo, continuita, logger }
}

const comando = (o: Record<string, unknown> = {}) => ({
  tenantId: 't1',
  userId: 'u1',
  firId: FIR,
  file: { nomeFile: 'scan.pdf', contenuto: PDF, mimeDichiarato: 'application/pdf' },
  ...dati(),
  ...o,
})

async function regola(p: Promise<unknown>): Promise<string | undefined> {
  try {
    await p
  } catch (e) {
    return (e as DomainException).metadata?.rule
  }
  return undefined
}

describe('SalvaCopiaDifferitaUseCase', () => {
  it('con la continuita accesa salva il file e i dati, senza altro', async () => {
    const { uc, repo } = crea()
    const r = await uc.execute(comando())
    expect(r).toBe(meta)
    expect(repo.salva).toHaveBeenCalledTimes(1)
    const [tenant, nuova] = repo.salva.mock.calls[0]
    expect(tenant).toBe('t1')
    expect(nuova).toMatchObject({
      firId: FIR,
      periodoId: PERIODO,
      numeroFir: 'XYZW123456BC',
      mime: 'application/pdf',
      salvataDa: 'u1',
    })
    expect(nuova.file).toBe(PDF)
    expect(nuova.sha256).toMatch(/^[0-9a-f]{64}$/)
    expect(nuova.dati.dataEmissione).toBe('2026-12-10T00:00:00.000Z')
  })

  it('senza un periodo aperto: 409 CONTINUITA_NON_ATTIVA e nulla salvato', async () => {
    const { uc, repo } = crea({ periodo: null })
    expect(await regola(uc.execute(comando()))).toBe('CONTINUITA_NON_ATTIVA')
    expect(repo.leggiFirPerSalvataggio).not.toHaveBeenCalled()
    expect(repo.salva).not.toHaveBeenCalled()
  })

  it.each([
    [
      'file vuoto',
      { file: { nomeFile: 'a.pdf', contenuto: Buffer.alloc(0) } },
      'COPIA_CARTACEA_FILE_VUOTO',
    ],
    [
      'tipo non ammesso',
      { file: { nomeFile: 'a.pdf', contenuto: Buffer.from('MZ\x90\x00 exe') } },
      'COPIA_CARTACEA_TIPO_NON_AMMESSO',
    ],
    [
      'oltre 5 MB',
      {
        file: { nomeFile: 'a.pdf', contenuto: Buffer.concat([PDF, Buffer.alloc(5 * 1024 * 1024)]) },
      },
      'COPIA_CARTACEA_FILE_TROPPO_GRANDE',
    ],
    ['numero FIR non valido', { numeroFir: '123' }, 'COPIA_CARTACEA_DATI_NON_VALIDI'],
    [
      'produttore senza denominazione',
      { produttore: { codiceFiscale: '12345678903', denominazione: ' ' } },
      'COPIA_CARTACEA_DATI_NON_VALIDI',
    ],
  ])('controlla le condizioni PRIMA di salvare: %s', async (_nome, parziale, atteso) => {
    const { uc, repo } = crea()
    expect(await regola(uc.execute(comando(parziale)))).toBe(atteso)
    expect(repo.salva).not.toHaveBeenCalled()
  })

  it.each([
    ['FIR inesistente', { fir: null }],
    [
      'FIR non del periodo (digitale o di un altro periodo)',
      {
        fir: {
          annullato: false,
          continuitaPeriodoId: 'altro',
          aziendaTrasportatrice: true,
          numeroVidimato: 'XYZW 123456 BC',
        },
      },
    ],
    [
      'FIR digitale (nessun periodo)',
      {
        fir: {
          annullato: false,
          continuitaPeriodoId: null,
          aziendaTrasportatrice: true,
          numeroVidimato: 'XYZW 123456 BC',
        },
      },
    ],
    [
      'FIR annullato',
      {
        fir: {
          annullato: true,
          continuitaPeriodoId: PERIODO,
          aziendaTrasportatrice: true,
          numeroVidimato: 'XYZW 123456 BC',
        },
      },
    ],
    [
      'azienda non trasportatrice',
      {
        fir: {
          annullato: false,
          continuitaPeriodoId: PERIODO,
          aziendaTrasportatrice: false,
          numeroVidimato: 'XYZW 123456 BC',
        },
      },
    ],
  ])('rifiuta: %s', async (_nome, o) => {
    const { uc, repo } = crea(o)
    expect(await regola(uc.execute(comando()))).toBe('COPIA_DIFFERITA_FIR_NON_IDONEO')
    expect(repo.salva).not.toHaveBeenCalled()
  })

  it('senza firId il FIR si ricava dal numero (il FIR del periodo che ha consumato quel numero)', async () => {
    const { uc, repo } = crea()
    await uc.execute(comando({ firId: undefined }))
    expect(repo.trovaFirPerNumero).toHaveBeenCalledWith('t1', PERIODO, 'XYZW123456BC')
    expect(repo.leggiFirPerSalvataggio).toHaveBeenCalledWith('t1', FIR)
    expect(repo.salva.mock.calls[0][1].firId).toBe(FIR)
  })

  it('senza firId e nessun FIR col numero (o piu di uno): non idoneo, nulla salvato', async () => {
    const { uc, repo } = crea({ trovato: null })
    expect(await regola(uc.execute(comando({ firId: undefined })))).toBe(
      'COPIA_DIFFERITA_FIR_NON_IDONEO'
    )
    expect(repo.leggiFirPerSalvataggio).not.toHaveBeenCalled()
    expect(repo.salva).not.toHaveBeenCalled()
  })

  it('il numero della scansione deve essere quello vidimato del FIR, anche con separatori diversi', async () => {
    const base = { annullato: false, continuitaPeriodoId: PERIODO, aziendaTrasportatrice: true }
    const giusto = crea({ fir: { ...base, numeroVidimato: 'XYZW-123456/BC' } })
    await giusto.uc.execute(comando())
    expect(giusto.repo.salva).toHaveBeenCalledTimes(1)
    const sbagliato = crea({ fir: { ...base, numeroVidimato: 'XYZW 999999 BC' } })
    expect(await regola(sbagliato.uc.execute(comando()))).toBe('COPIA_DIFFERITA_FIR_NON_IDONEO')
    expect(sbagliato.repo.salva).not.toHaveBeenCalled()
  })

  it('FIR senza numero vidimato: rifiuta (fail closed), anche con firId esplicito', async () => {
    const { uc, repo } = crea({
      fir: {
        annullato: false,
        continuitaPeriodoId: PERIODO,
        aziendaTrasportatrice: true,
        numeroVidimato: null,
      },
    })
    expect(await regola(uc.execute(comando()))).toBe('COPIA_DIFFERITA_FIR_NON_IDONEO')
    expect(repo.salva).not.toHaveBeenCalled()
  })

  it('una seconda scansione per lo stesso FIR: il 409 del repository sale com e', async () => {
    const salva = jest
      .fn()
      .mockRejectedValue(
        DomainException.businessRuleViolation('COPIA_DIFFERITA_GIA_SALVATA', 'gia salvata')
      )
    const { uc } = crea({ salva })
    expect(await regola(uc.execute(comando()))).toBe('COPIA_DIFFERITA_GIA_SALVATA')
  })

  it('nel log solo identificativi e dimensione: mai file, nome, codici fiscali o numero FIR', async () => {
    const { uc, logger } = crea()
    await uc.execute(comando())
    const testo = JSON.stringify(logger.info.mock.calls)
    expect(testo).toContain(FIR)
    for (const vietato of ['scan.pdf', '12345678903', 'Produttore', 'XYZ', '%PDF']) {
      expect(testo).not.toContain(vietato)
    }
  })
})
