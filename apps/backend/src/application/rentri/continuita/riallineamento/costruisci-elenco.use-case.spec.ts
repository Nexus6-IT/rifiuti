import type { PeriodoContinuita } from '../periodi-continuita.repository'
import { CostruisciElencoUseCase, costruisciVoci } from './costruisci-elenco.use-case'
import {
  PeriodoContinuitaApertoError,
  PeriodoContinuitaNonTrovatoError,
} from './riallineamento-errori'
import type { CandidatiElenco, FirDelPeriodo } from './riallineamenti.repository'

const TENANT = '11111111-1111-4111-8111-111111111111'
const IO = '12345678901'
const ALTRO = '10987654321'

const periodo = (chiuso: boolean): PeriodoContinuita => ({
  id: 'p1',
  tenantId: TENANT,
  apertoIl: new Date('2026-12-01T08:00:00Z'),
  apertoDa: null,
  motivoApertura: 'x',
  statoEnteAllApertura: {},
  chiusoIl: chiuso ? new Date('2026-12-09T15:00:00Z') : null,
  chiusoDa: null,
  motivoChiusura: null,
  elencoCompletoIl: null,
})

const soggetto = (piva: string) => ({ codiceFiscale: null, partitaIva: piva })

function fir(id: string, extra: Partial<FirDelPeriodo> = {}): FirDelPeriodo {
  return {
    id,
    annullato: false,
    cerCode: '15 01 06',
    caratteristichePericolo: null,
    produttore: soggetto(IO),
    trasportatori: [soggetto(ALTRO)],
    destinatario: soggetto(ALTRO),
    ...extra,
  }
}

const candidati = (parti: Partial<CandidatiElenco>): CandidatiElenco => ({
  identificativiAzienda: [IO],
  fir: [],
  firDigitali: [],
  registri: [],
  ...parti,
})

describe('costruisciVoci (K8a, funzione pura)', () => {
  it('FIR non pericoloso dove l azienda e produttore: nessuna voce', () => {
    expect(costruisciVoci(periodo(true), candidati({ fir: [fir('f1')] }), {})).toEqual([])
  })

  it('produttore con rifiuto pericoloso: TRASMISSIONE_PERICOLOSO con scadenza dal default', () => {
    const voci = costruisciVoci(
      periodo(true),
      candidati({ fir: [fir('f1', { cerCode: '13 02 05*' })] }),
      {}
    )
    expect(voci).toEqual([
      {
        tipo: 'TRASMISSIONE_PERICOLOSO',
        oggettoTipo: 'FIR',
        oggettoId: 'f1',
        scadenza: new Date('2026-12-14T00:00:00Z'),
      },
    ])
  })

  it('pericoloso per caratteristiche HP anche senza asterisco', () => {
    const voci = costruisciVoci(
      periodo(true),
      candidati({ fir: [fir('f1', { caratteristichePericolo: 'HP4' })] }),
      {}
    )
    expect(voci.map(v => v.tipo)).toEqual(['TRASMISSIONE_PERICOLOSO'])
  })

  it('trasportatore: COPIA_CARTACEA (e, se pericoloso, anche la trasmissione), in quest ordine', () => {
    const voci = costruisciVoci(
      periodo(true),
      candidati({
        fir: [
          fir('f1', {
            cerCode: '13 02 05*',
            produttore: soggetto(ALTRO),
            trasportatori: [soggetto(IO)],
          }),
        ],
      }),
      {}
    )
    expect(voci.map(v => v.tipo)).toEqual(['TRASMISSIONE_PERICOLOSO', 'COPIA_CARTACEA'])
    expect(voci[1].scadenza).toEqual(new Date('2027-01-08T00:00:00Z'))
  })

  it('trasportatore aggiuntivo (secondo della lista) conta', () => {
    const voci = costruisciVoci(
      periodo(true),
      candidati({
        fir: [
          fir('f1', {
            produttore: soggetto(ALTRO),
            trasportatori: [soggetto(ALTRO), soggetto(IO)],
          }),
        ],
      }),
      {}
    )
    expect(voci.map(v => v.tipo)).toEqual(['COPIA_CARTACEA'])
  })

  it('FIR annullato: solo NUMERO_DA_ANNULLARE, senza scadenza, mai pericoloso ne copia', () => {
    const voci = costruisciVoci(
      periodo(true),
      candidati({
        fir: [fir('f1', { annullato: true, cerCode: '13 02 05*', trasportatori: [soggetto(IO)] })],
      }),
      {}
    )
    expect(voci).toEqual([
      { tipo: 'NUMERO_DA_ANNULLARE', oggettoTipo: 'FIR', oggettoId: 'f1', scadenza: null },
    ])
  })

  it('FIR pericoloso dove l azienda non compare fra i soggetti: nessuna voce', () => {
    const voci = costruisciVoci(
      periodo(true),
      candidati({
        fir: [
          fir('f1', {
            cerCode: '13 02 05*',
            produttore: soggetto(ALTRO),
            trasportatori: [soggetto(ALTRO)],
            destinatario: soggetto(ALTRO),
          }),
        ],
      }),
      {}
    )
    expect(voci).toEqual([])
  })

  it('FIR digitale incerto: FIR_DIGITALE_DA_VERIFICARE senza scadenza, prima dei registri', () => {
    const voci = costruisciVoci(
      periodo(true),
      candidati({
        firDigitali: ['d1'],
        registri: [{ registroId: 'r1', annotazionePiuVecchia: new Date('2026-12-02T09:00:00Z') }],
      }),
      {}
    )
    expect(voci.map(v => v.tipo)).toEqual(['FIR_DIGITALE_DA_VERIFICARE', 'TRASMISSIONE_REGISTRO'])
    expect(voci[0]).toMatchObject({ oggettoTipo: 'FIR', oggettoId: 'd1', scadenza: null })
  })

  it('registro con annotazioni in coda: una voce per registro, termine E0', () => {
    const voci = costruisciVoci(
      periodo(true),
      candidati({
        registri: [{ registroId: 'r1', annotazionePiuVecchia: new Date('2026-12-02T09:00:00Z') }],
      }),
      {}
    )
    expect(voci).toEqual([
      {
        tipo: 'TRASMISSIONE_REGISTRO',
        oggettoTipo: 'REGISTRO',
        oggettoId: 'r1',
        scadenza: new Date('2027-01-31T00:00:00Z'),
      },
    ])
  })

  it('le scadenze seguono l ambiente', () => {
    const voci = costruisciVoci(
      periodo(true),
      candidati({ fir: [fir('f1', { cerCode: '13 02 05*' })] }),
      { RENTRI_TRASMISSIONE_PERICOLOSI_GIORNI: '3' }
    )
    expect(voci[0].scadenza).toEqual(new Date('2026-12-12T00:00:00Z'))
  })

  it('periodo aperto: errore, nessuna voce', () => {
    expect(() => costruisciVoci(periodo(false), candidati({}), {})).toThrow(
      PeriodoContinuitaApertoError
    )
  })
})

describe('CostruisciElencoUseCase', () => {
  const esito = { nate: 2, totale: 2, elencoSegnato: true }
  let repo: {
    trovaPeriodo: jest.Mock
    leggiCandidati: jest.Mock
    generaElenco: jest.Mock
    periodiConAnnulliSenzaVoce: jest.Mock
  }
  let avvisi: { nascitaElenco: jest.Mock }
  let uc: CostruisciElencoUseCase

  beforeEach(() => {
    repo = {
      trovaPeriodo: jest.fn().mockResolvedValue(periodo(true)),
      leggiCandidati: jest
        .fn()
        .mockResolvedValue(candidati({ fir: [fir('f1', { cerCode: '13 02 05*' })] })),
      generaElenco: jest.fn().mockResolvedValue(esito),
      periodiConAnnulliSenzaVoce: jest.fn().mockResolvedValue([]),
    }
    avvisi = { nascitaElenco: jest.fn().mockResolvedValue(1) }
    uc = new CostruisciElencoUseCase(repo as never, avvisi as never)
  })

  it('genera le voci e avvisa gli ADMIN col totale', async () => {
    const r = await uc.execute({ tenantId: TENANT, periodoId: 'p1' })
    expect(repo.generaElenco).toHaveBeenCalledWith(
      TENANT,
      'p1',
      expect.arrayContaining([expect.objectContaining({ tipo: 'TRASMISSIONE_PERICOLOSO' })])
    )
    expect(avvisi.nascitaElenco).toHaveBeenCalledWith(TENANT, 'p1', 2)
    expect(r).toEqual({ periodoId: 'p1', ...esito })
  })

  it('periodo inesistente: errore, nessuna scrittura', async () => {
    repo.trovaPeriodo.mockResolvedValue(null)
    await expect(uc.execute({ tenantId: TENANT, periodoId: 'x' })).rejects.toBeInstanceOf(
      PeriodoContinuitaNonTrovatoError
    )
    expect(repo.generaElenco).not.toHaveBeenCalled()
  })

  it('periodo aperto: errore, nessuna scrittura', async () => {
    repo.trovaPeriodo.mockResolvedValue(periodo(false))
    await expect(uc.execute({ tenantId: TENANT, periodoId: 'p1' })).rejects.toBeInstanceOf(
      PeriodoContinuitaApertoError
    )
    expect(repo.generaElenco).not.toHaveBeenCalled()
  })

  it('ricostruisciPerAnnulliMancanti: ricostruisce solo i periodi indicati dalla query', async () => {
    repo.periodiConAnnulliSenzaVoce.mockResolvedValue(['p1', 'p1b'])
    repo.trovaPeriodo.mockResolvedValue(periodo(true))
    const esiti = await uc.ricostruisciPerAnnulliMancanti(TENANT)
    expect(esiti).toHaveLength(2)
    expect(repo.trovaPeriodo).toHaveBeenCalledWith(TENANT, 'p1b')
    repo.periodiConAnnulliSenzaVoce.mockResolvedValue([])
    expect(await uc.ricostruisciPerAnnulliMancanti(TENANT)).toEqual([])
  })

  it('un guasto dell avviso non toglie l elenco', async () => {
    avvisi.nascitaElenco.mockRejectedValue(new Error('db'))
    await expect(uc.execute({ tenantId: TENANT, periodoId: 'p1' })).resolves.toMatchObject({
      nate: 2,
    })
  })
})
