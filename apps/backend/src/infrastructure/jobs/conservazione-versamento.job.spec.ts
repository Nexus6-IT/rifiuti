import { Test } from '@nestjs/testing'
import { ModuliAttiviService } from '../../application/admin/moduli-attivi.service'
import {
  ElaboraVersamentoService,
  type EsitoGiroVersamento,
} from '../../application/conservazione/elabora-versamento.service'
import { PrismaService } from '../persistence/prisma.service'
import { PrismaSistemaService } from '../persistence/prisma-sistema.service'
import { ConservazioneVersamentoJob } from './conservazione-versamento.job'

jest.mock('@sentry/node', () => ({ captureException: jest.fn() }))

const VUOTO: EsitoGiroVersamento = {
  stalli: 0,
  versati: 0,
  rifiutati: 0,
  ritentati: 0,
  incerti: 0,
  falliti: 0,
  annullati: 0,
  rilasciati: 0,
  errori: 0,
}

describe('ConservazioneVersamentoJob', () => {
  const originale = process.env.CONSERVAZIONE_VERSAMENTI_ATTIVI
  let giroAzienda: jest.Mock
  let tenantConModulo: jest.Mock
  let findMany: jest.Mock
  let segnaStalli: jest.Mock
  let job: ConservazioneVersamentoJob

  beforeEach(() => {
    delete process.env.CONSERVAZIONE_VERSAMENTI_ATTIVI
    giroAzienda = jest.fn().mockResolvedValue(VUOTO)
    segnaStalli = jest.fn().mockResolvedValue(0)
    tenantConModulo = jest.fn().mockResolvedValue(new Set(['a', 'c']))
    findMany = jest.fn().mockResolvedValue([{ id: 'a' }, { id: 'b' }, { id: 'c' }])
    job = new ConservazioneVersamentoJob(
      { tenant: { findMany } } as never,
      { tenantConModulo } as never,
      { giroAzienda, segnaStalli } as never
    )
  })
  afterEach(() => {
    if (originale === undefined) delete process.env.CONSERVAZIONE_VERSAMENTI_ATTIVI
    else process.env.CONSERVAZIONE_VERSAMENTI_ATTIVI = originale
  })

  it('senza CONSERVAZIONE_VERSAMENTI_ATTIVI il giro passa versamenti=false (default spento)', async () => {
    await job.eseguiVersamento()
    expect(giroAzienda).toHaveBeenCalledTimes(2)
    for (const chiamata of giroAzienda.mock.calls)
      expect(chiamata[2]).toEqual({ versamenti: false })
  })

  it('con CONSERVAZIONE_VERSAMENTI_ATTIVI=true passa versamenti=true; l interruttore si rilegge a ogni giro', async () => {
    process.env.CONSERVAZIONE_VERSAMENTI_ATTIVI = 'true'
    await job.eseguiVersamento()
    expect(giroAzienda.mock.calls[0][2]).toEqual({ versamenti: true })
    process.env.CONSERVAZIONE_VERSAMENTI_ATTIVI = 'TRUE'
    await job.eseguiVersamento()
    expect(giroAzienda.mock.calls[2][2]).toEqual({ versamenti: false })
  })

  it('elabora solo le aziende con configurazione e modulo conservazione, con UNA query sui moduli', async () => {
    await job.eseguiVersamento()
    expect(findMany).toHaveBeenCalledTimes(2)
    expect(JSON.stringify(findMany.mock.calls[1][0].where)).toContain('configurazioneConservazione')
    expect(tenantConModulo).toHaveBeenCalledTimes(1)
    expect(tenantConModulo).toHaveBeenCalledWith(['a', 'b', 'c'], 'conservazione')
    expect(giroAzienda.mock.calls.map(c => c[0])).toEqual(['a', 'c'])
  })

  it('un errore su un azienda non ferma le altre e si conta', async () => {
    giroAzienda
      .mockRejectedValueOnce(new Error('guasto'))
      .mockResolvedValueOnce({ ...VUOTO, versati: 2 })
    const esito = await job.eseguiVersamento()
    expect(esito).toMatchObject({ aziende: 2, aziendeInErrore: 1, versati: 2 })
  })

  it('due giri sovrapposti nello stesso processo: il secondo salta', async () => {
    let sblocca!: () => void
    giroAzienda.mockImplementationOnce(
      () => new Promise<EsitoGiroVersamento>(r => (sblocca = () => r(VUOTO)))
    )
    const primo = job.eseguiVersamento()
    await new Promise(r => setImmediate(r))
    expect(await job.eseguiVersamento()).toBeNull()
    sblocca()
    await primo
    expect(giroAzienda).toHaveBeenCalledTimes(2)
  })

  it('un guasto della lettura delle aziende non lancia (si segnala) e il flag si libera', async () => {
    findMany.mockRejectedValueOnce(new Error('db giu'))
    await expect(job.eseguiVersamento()).resolves.toBeNull()
    await expect(job.eseguiVersamento()).resolves.toMatchObject({ aziende: 2 })
  })

  it('B7: nei log solo id e conteggi, mai altri campi dell esito ne` messaggi', async () => {
    const { Logger } = await import('@nestjs/common')
    const righe: string[] = []
    const spie = (['log', 'warn', 'error', 'debug'] as const).map(m =>
      jest.spyOn(Logger.prototype, m).mockImplementation((...a: unknown[]) => {
        righe.push(a.map(String).join(' '))
      })
    )
    giroAzienda.mockResolvedValue({ ...VUOTO, versati: 1, segreto: 'SEGRETO-XYZ <?xml' })
    await job.eseguiVersamento()
    spie.forEach(x => x.mockRestore())
    const testo = righe.join('\n')
    expect(testo).toContain('Conservazione azienda a: versati 1, rifiutati 0')
    expect(testo).toContain('Conservazione azienda c: versati 1')
    expect(testo).not.toContain('SEGRETO-XYZ')
    expect(testo).not.toContain('<?xml')
  })

  it('B6: gli stalli si segnano anche per le aziende con configurazione ma senza modulo o abbonamento', async () => {
    findMany
      .mockResolvedValueOnce([{ id: 'a' }, { id: 'b' }, { id: 'c' }, { id: 'd' }]) // tutte con configurazione
      .mockResolvedValueOnce([{ id: 'a' }, { id: 'b' }, { id: 'c' }]) // con abbonamento operativo
    await job.eseguiVersamento()
    expect(giroAzienda.mock.calls.map(c => c[0])).toEqual(['a', 'c'])
    expect(segnaStalli.mock.calls.map(c => c[0]).sort()).toEqual(['b', 'd'])
  })

  it('B6: un guasto negli stalli di un azienda non ferma le altre', async () => {
    findMany.mockResolvedValueOnce([{ id: 'b' }, { id: 'd' }]).mockResolvedValueOnce([])
    tenantConModulo.mockResolvedValue(new Set())
    segnaStalli.mockRejectedValueOnce(new Error('guasto')).mockResolvedValueOnce(0)
    const esito = await job.eseguiVersamento()
    expect(segnaStalli).toHaveBeenCalledTimes(2)
    expect(esito).toMatchObject({ aziende: 0, aziendeInErrore: 1 })
  })

  it('il client applicativo NON e` iniettato: per costruzione il job riceve solo il client di sistema', async () => {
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
        ConservazioneVersamentoJob,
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
          provide: ElaboraVersamentoService,
          useValue: { giroAzienda: jest.fn().mockResolvedValue(VUOTO), segnaStalli: jest.fn() },
        },
      ],
    }).compile()
    await expect(modulo.get(ConservazioneVersamentoJob).eseguiVersamento()).resolves.toMatchObject({
      aziende: 1,
    })
  })
})
