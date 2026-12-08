import { Test } from '@nestjs/testing'
import { ModuliAttiviService } from '../../application/admin/moduli-attivi.service'
import {
  PreparaPacchettiService,
  type EsitoPreparazione,
} from '../../application/conservazione/prepara-pacchetti.service'
import { EsclusioniConservazioneStore } from '../../application/conservazione/esclusioni-conservazione.store'
import { PrismaService } from '../persistence/prisma.service'
import { PrismaSistemaService } from '../persistence/prisma-sistema.service'
import {
  ConservazionePreparazioneJob,
  LIMITE_PREPARAZIONE_JOB_PER_TIPO,
} from './conservazione-preparazione.job'

jest.mock('@sentry/node', () => ({ captureException: jest.fn() }))

const VUOTO: EsitoPreparazione = {
  creati: 0,
  creatiPerTipo: { REGISTRO: 0, FIR: 0, FATTURA: 0 },
  saltati: {},
  pacchetti: [],
}

describe('ConservazionePreparazioneJob', () => {
  const originale = process.env.CONSERVAZIONE_VERSAMENTI_ATTIVI
  let preparaAzienda: jest.Mock
  let tenantConModulo: jest.Mock
  let findMany: jest.Mock
  let job: ConservazionePreparazioneJob
  let salva: jest.Mock

  beforeEach(() => {
    preparaAzienda = jest.fn().mockResolvedValue(VUOTO)
    tenantConModulo = jest.fn().mockResolvedValue(new Set(['a', 'c']))
    findMany = jest.fn().mockResolvedValue([{ id: 'a' }, { id: 'b' }, { id: 'c' }])
    salva = jest.fn().mockResolvedValue(undefined)
    job = new ConservazionePreparazioneJob(
      { tenant: { findMany } } as never,
      { tenantConModulo } as never,
      { preparaAzienda } as never,
      { salva } as never
    )
  })
  afterEach(() => {
    if (originale === undefined) delete process.env.CONSERVAZIONE_VERSAMENTI_ATTIVI
    else process.env.CONSERVAZIONE_VERSAMENTI_ATTIVI = originale
  })

  it('prepara solo le aziende con configurazione e modulo, con UNA query sui moduli, una alla volta', async () => {
    let inCorso = 0
    let massimo = 0
    preparaAzienda.mockImplementation(async () => {
      massimo = Math.max(massimo, ++inCorso)
      await new Promise(r => setImmediate(r))
      inCorso--
      return VUOTO
    })
    const esito = await job.eseguiPreparazione()
    expect(tenantConModulo).toHaveBeenCalledTimes(1)
    expect(tenantConModulo).toHaveBeenCalledWith(['a', 'b', 'c'], 'conservazione')
    expect(preparaAzienda.mock.calls.map(c => c[0])).toEqual(['a', 'c'])
    expect(massimo).toBe(1)
    expect(esito).toMatchObject({ aziende: 2, aziendeInErrore: 0, creati: 0 })
  })

  it('creatoDa = null (job) e un tetto ridotto di pacchetti per tipo: il lock FOR SHARE sulla configurazione dura meno (B7)', async () => {
    await job.eseguiPreparazione()
    expect(preparaAzienda.mock.calls[0][1]).toEqual({
      creatoDa: null,
      limitePerTipo: LIMITE_PREPARAZIONE_JOB_PER_TIPO,
    })
    expect(LIMITE_PREPARAZIONE_JOB_PER_TIPO).toBeLessThanOrEqual(50)
  })

  it('prosegue con l interruttore dei versamenti SPENTO (la preparazione non versa nulla)', async () => {
    delete process.env.CONSERVAZIONE_VERSAMENTI_ATTIVI
    await job.eseguiPreparazione()
    expect(preparaAzienda).toHaveBeenCalledTimes(2)
  })

  it('un errore su un azienda non ferma le altre e si conta; i pacchetti creati si sommano', async () => {
    preparaAzienda
      .mockRejectedValueOnce(new Error('guasto'))
      .mockResolvedValueOnce({ ...VUOTO, creati: 3 })
    const esito = await job.eseguiPreparazione()
    expect(esito).toMatchObject({ aziende: 2, aziendeInErrore: 1, creati: 3 })
  })

  it('due giri sovrapposti nello stesso processo: il secondo salta', async () => {
    let sblocca!: () => void
    preparaAzienda.mockImplementationOnce(
      () => new Promise<EsitoPreparazione>(r => (sblocca = () => r(VUOTO)))
    )
    const primo = job.eseguiPreparazione()
    await new Promise(r => setImmediate(r))
    expect(await job.eseguiPreparazione()).toBeNull()
    sblocca()
    await primo
  })

  it('un guasto della lettura delle aziende non lancia e il flag si libera', async () => {
    findMany.mockRejectedValueOnce(new Error('db giu'))
    await expect(job.eseguiPreparazione()).resolves.toBeNull()
    await expect(job.eseguiPreparazione()).resolves.toMatchObject({ aziende: 2 })
  })

  it('M2: consegna agli avvisi i conteggi `saltati` di ogni azienda preparata', async () => {
    preparaAzienda.mockResolvedValue({
      ...VUOTO,
      saltati: { METADATO_MANCANTE: 2, GIA_PREPARATO: 7 },
    })
    await job.eseguiPreparazione()
    expect(salva.mock.calls.map(c => c[0])).toEqual(['a', 'c'])
    expect(salva.mock.calls[0][1]).toEqual({ METADATO_MANCANTE: 2, GIA_PREPARATO: 7 })
  })

  it('M2: se la preparazione di un azienda fallisce non si salva nulla per lei; se Redis fallisce il giro prosegue', async () => {
    preparaAzienda.mockRejectedValueOnce(new Error('guasto')).mockResolvedValueOnce(VUOTO)
    salva.mockRejectedValue(new Error('redis giu'))
    const esito = await job.eseguiPreparazione()
    expect(salva.mock.calls.map(c => c[0])).toEqual(['c'])
    expect(esito).toMatchObject({ aziende: 2, aziendeInErrore: 1 })
  })

  it('il client applicativo NON e` iniettato (Proxy che lancia)', async () => {
    const applicativoVietato = new Proxy(
      {},
      {
        get: () => {
          throw new Error('client applicativo non ammesso per la scansione di tutte le aziende')
        },
      }
    )
    const modulo = await Test.createTestingModule({
      providers: [
        ConservazionePreparazioneJob,
        { provide: PrismaService, useValue: applicativoVietato },
        {
          provide: PrismaSistemaService,
          useValue: { tenant: { findMany: jest.fn().mockResolvedValue([{ id: 't1' }]) } },
        },
        {
          provide: ModuliAttiviService,
          useValue: { tenantConModulo: async () => new Set(['t1']) },
        },
        { provide: EsclusioniConservazioneStore, useValue: { salva: jest.fn() } },
        {
          provide: PreparaPacchettiService,
          useValue: { preparaAzienda: jest.fn().mockResolvedValue(VUOTO) },
        },
      ],
    }).compile()
    await expect(
      modulo.get(ConservazionePreparazioneJob).eseguiPreparazione()
    ).resolves.toMatchObject({
      aziende: 1,
    })
  })
})
