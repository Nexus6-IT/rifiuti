import { Test } from '@nestjs/testing'
import { ModuliAttiviService } from '../../application/admin/moduli-attivi.service'
import {
  AvvisiConservazioneService,
  type EsitoGiroAvvisi,
} from '../../application/conservazione/avvisi-conservazione.service'
import { PrismaService } from '../persistence/prisma.service'
import { PrismaSistemaService } from '../persistence/prisma-sistema.service'
import { ConservazioneAvvisiJob } from './conservazione-avvisi.job'

jest.mock('@sentry/node', () => ({ captureException: jest.fn() }))

const VUOTO: EsitoGiroAvvisi = { avvisiPacchetto: 0, avvisiScadenza: 0, avvisiEsclusioni: 0 }

describe('ConservazioneAvvisiJob', () => {
  const originale = process.env.CONSERVAZIONE_VERSAMENTI_ATTIVI
  let giroAzienda: jest.Mock
  let tenantConModulo: jest.Mock
  let findMany: jest.Mock
  let job: ConservazioneAvvisiJob

  beforeEach(() => {
    giroAzienda = jest.fn().mockResolvedValue(VUOTO)
    tenantConModulo = jest.fn().mockResolvedValue(new Set(['a', 'c']))
    findMany = jest.fn().mockResolvedValue([{ id: 'a' }, { id: 'b' }, { id: 'c' }])
    job = new ConservazioneAvvisiJob(
      { tenant: { findMany } } as never,
      { tenantConModulo } as never,
      { giroAzienda } as never
    )
  })
  afterEach(() => {
    if (originale === undefined) delete process.env.CONSERVAZIONE_VERSAMENTI_ATTIVI
    else process.env.CONSERVAZIONE_VERSAMENTI_ATTIVI = originale
  })

  it('avvisa solo le aziende con configurazione e modulo, UNA query sui moduli, una azienda alla volta', async () => {
    let inCorso = 0
    let massimo = 0
    giroAzienda.mockImplementation(async () => {
      massimo = Math.max(massimo, ++inCorso)
      await new Promise(r => setImmediate(r))
      inCorso--
      return VUOTO
    })
    const esito = await job.eseguiAvvisi()
    expect(tenantConModulo).toHaveBeenCalledTimes(1)
    expect(tenantConModulo).toHaveBeenCalledWith(['a', 'b', 'c'], 'conservazione')
    expect(giroAzienda.mock.calls.map(c => c[0])).toEqual(['a', 'c'])
    expect(giroAzienda.mock.calls[0][1]).toBeInstanceOf(Date)
    expect(massimo).toBe(1)
    expect(esito).toMatchObject({ aziende: 2, aziendeInErrore: 0 })
  })

  it('gli avvisi non dipendono dall interruttore dei versamenti (anche spento si segnala)', async () => {
    delete process.env.CONSERVAZIONE_VERSAMENTI_ATTIVI
    await job.eseguiAvvisi()
    expect(giroAzienda).toHaveBeenCalledTimes(2)
  })

  it('un errore su un azienda non ferma le altre e si conta; gli avvisi si sommano', async () => {
    giroAzienda
      .mockRejectedValueOnce(new Error('guasto'))
      .mockResolvedValueOnce({ avvisiPacchetto: 2, avvisiScadenza: 1, avvisiEsclusioni: 1 })
    const esito = await job.eseguiAvvisi()
    expect(esito).toMatchObject({
      aziende: 2,
      aziendeInErrore: 1,
      avvisiPacchetto: 2,
      avvisiScadenza: 1,
      avvisiEsclusioni: 1,
    })
  })

  it('due giri sovrapposti nello stesso processo: il secondo salta', async () => {
    let sblocca!: () => void
    giroAzienda.mockImplementationOnce(
      () => new Promise<EsitoGiroAvvisi>(r => (sblocca = () => r(VUOTO)))
    )
    const primo = job.eseguiAvvisi()
    await new Promise(r => setImmediate(r))
    expect(await job.eseguiAvvisi()).toBeNull()
    sblocca()
    await primo
  })

  it('un guasto della lettura delle aziende non lancia e il flag si libera', async () => {
    findMany.mockRejectedValueOnce(new Error('db giu'))
    await expect(job.eseguiAvvisi()).resolves.toBeNull()
    await expect(job.eseguiAvvisi()).resolves.toMatchObject({ aziende: 2 })
  })

  it('il client applicativo NON e` iniettato nel job (Proxy che lancia)', async () => {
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
        ConservazioneAvvisiJob,
        { provide: PrismaService, useValue: applicativoVietato },
        {
          provide: PrismaSistemaService,
          useValue: { tenant: { findMany: jest.fn().mockResolvedValue([{ id: 't1' }]) } },
        },
        {
          provide: ModuliAttiviService,
          useValue: { tenantConModulo: async () => new Set(['t1']) },
        },
        {
          provide: AvvisiConservazioneService,
          useValue: { giroAzienda: jest.fn().mockResolvedValue(VUOTO) },
        },
      ],
    }).compile()
    await expect(modulo.get(ConservazioneAvvisiJob).eseguiAvvisi()).resolves.toMatchObject({
      aziende: 1,
    })
  })
})
