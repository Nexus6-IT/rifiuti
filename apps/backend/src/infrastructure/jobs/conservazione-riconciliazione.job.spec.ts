import { Test } from '@nestjs/testing'
import { ModuliAttiviService } from '../../application/admin/moduli-attivi.service'
import {
  RiconciliaVersamentiService,
  type EsitoRiconciliazione,
} from '../../application/conservazione/riconcilia-versamenti.service'
import { PrismaService } from '../persistence/prisma.service'
import { PrismaSistemaService } from '../persistence/prisma-sistema.service'
import {
  CRON_RICONCILIAZIONE_PREDEFINITO,
  ConservazioneRiconciliazioneJob,
  espressioneCronRiconciliazione,
} from './conservazione-riconciliazione.job'

describe('espressioneCronRiconciliazione', () => {
  const avvisa = jest.fn()
  beforeEach(() => avvisa.mockClear())

  it.each([undefined, '', '   '])('assente (%j): default, senza avviso', v => {
    expect(espressioneCronRiconciliazione(v, avvisa)).toBe(CRON_RICONCILIAZIONE_PREDEFINITO)
    expect(avvisa).not.toHaveBeenCalled()
  })
  it('il default e` ogni 15 minuti', () => {
    expect(CRON_RICONCILIAZIONE_PREDEFINITO).toBe('0 */15 * * * *')
  })
  it('un valore valido a sei campi si usa', () => {
    expect(espressioneCronRiconciliazione(' */10 * * * * * ', avvisa)).toBe('*/10 * * * * *')
    expect(avvisa).not.toHaveBeenCalled()
  })
  it.each(['*/10 * * * *', 'ogni minuto', '*/10 * * * * * *', '*/x * * * * *', '$(rm) * * * * *'])(
    'non valido (%j): default con avviso',
    v => {
      expect(espressioneCronRiconciliazione(v, avvisa)).toBe(CRON_RICONCILIAZIONE_PREDEFINITO)
      expect(avvisa).toHaveBeenCalledTimes(1)
    }
  )
})

jest.mock('@sentry/node', () => ({ captureException: jest.fn() }))

const VUOTO: EsitoRiconciliazione = {
  superati: 0,
  disattivati: 0,
  ancoraInElaborazione: 0,
  conservati: 0,
  nonCorrispondenti: 0,
  rifiutati: 0,
  trovati: 0,
  nonTrovati: 0,
  inAttesaMargine: 0,
  saltati: 0,
  errori: 0,
}

describe('ConservazioneRiconciliazioneJob', () => {
  const originale = process.env.CONSERVAZIONE_VERSAMENTI_ATTIVI
  let giroAzienda: jest.Mock
  let tenantConModulo: jest.Mock
  let findMany: jest.Mock
  let conAbbonamento: { id: string }[]
  let conPacchetti: { id: string }[]
  let job: ConservazioneRiconciliazioneJob

  beforeEach(() => {
    delete process.env.CONSERVAZIONE_VERSAMENTI_ATTIVI
    giroAzienda = jest.fn().mockResolvedValue(VUOTO)
    tenantConModulo = jest.fn().mockResolvedValue(new Set(['a', 'c']))
    // Due letture: aziende con abbonamento operativo e aziende con pacchetti VERSATO o INCERTO (qualunque modulo).
    conAbbonamento = [{ id: 'a' }, { id: 'b' }, { id: 'c' }]
    conPacchetti = []
    findMany = jest.fn(async (arg: { where: unknown }) =>
      JSON.stringify(arg.where).includes('VERSATO') ? conPacchetti : conAbbonamento
    )
    job = new ConservazioneRiconciliazioneJob(
      { tenant: { findMany } } as never,
      { tenantConModulo } as never,
      { giroAzienda } as never
    )
  })
  afterEach(() => {
    if (originale === undefined) delete process.env.CONSERVAZIONE_VERSAMENTI_ATTIVI
    else process.env.CONSERVAZIONE_VERSAMENTI_ATTIVI = originale
  })

  it('gira con l interruttore spento (default) e anche con quello acceso: non lo legge', async () => {
    await job.eseguiRiconciliazione()
    expect(giroAzienda).toHaveBeenCalledTimes(2)
    process.env.CONSERVAZIONE_VERSAMENTI_ATTIVI = 'true'
    await job.eseguiRiconciliazione()
    expect(giroAzienda).toHaveBeenCalledTimes(4)
  })

  it('elabora solo le aziende con configurazione e modulo conservazione, con UNA query sui moduli', async () => {
    await job.eseguiRiconciliazione()
    expect(findMany).toHaveBeenCalledTimes(2)
    expect(JSON.stringify(findMany.mock.calls[0][0].where)).toContain('configurazioneConservazione')
    expect(tenantConModulo).toHaveBeenCalledTimes(1)
    expect(tenantConModulo).toHaveBeenCalledWith(['a', 'b', 'c'], 'conservazione')
    expect(giroAzienda.mock.calls.map(c => c[0])).toEqual(['a', 'c'])
  })

  it('M4: un azienda SENZA modulo (o senza abbonamento) ma con pacchetti VERSATO o INCERTO si riconcilia lo stesso', async () => {
    conPacchetti = [{ id: 'b' }, { id: 'd' }]
    await job.eseguiRiconciliazione()
    const seconda = JSON.stringify(findMany.mock.calls[1][0].where)
    expect(seconda).toContain('VERSATO')
    expect(seconda).toContain('INCERTO')
    expect(seconda).toContain('configurazioneConservazione')
    // a, c: col modulo; b e d: con pacchetti avviati, senza modulo; nessun doppione
    expect(giroAzienda.mock.calls.map(c => c[0]).sort()).toEqual(['a', 'b', 'c', 'd'])
  })

  it('un errore su un azienda non ferma le altre, si conta e si segnala', async () => {
    const sentry = jest.requireMock('@sentry/node') as { captureException: jest.Mock }
    giroAzienda
      .mockRejectedValueOnce(new Error('guasto'))
      .mockResolvedValueOnce({ ...VUOTO, conservati: 2, nonCorrispondenti: 1 })
    const esito = await job.eseguiRiconciliazione()
    expect(esito).toMatchObject({
      aziende: 2,
      aziendeInErrore: 1,
      conservati: 2,
      nonCorrispondenti: 1,
    })
    expect(sentry.captureException).toHaveBeenCalled()
  })

  it('le aziende con errori nel giro (guasti del conservatore) si contano fra quelle in errore', async () => {
    giroAzienda.mockResolvedValue({ ...VUOTO, errori: 1 })
    expect(await job.eseguiRiconciliazione()).toMatchObject({ aziende: 2, aziendeInErrore: 2 })
  })

  it('due giri sovrapposti nello stesso processo: il secondo salta', async () => {
    let sblocca!: () => void
    giroAzienda.mockImplementationOnce(
      () => new Promise<EsitoRiconciliazione>(r => (sblocca = () => r(VUOTO)))
    )
    const primo = job.eseguiRiconciliazione()
    await new Promise(r => setImmediate(r))
    expect(await job.eseguiRiconciliazione()).toBeNull()
    sblocca()
    await primo
    expect(giroAzienda).toHaveBeenCalledTimes(2)
  })

  it('un guasto della lettura delle aziende non lancia (si segnala) e il flag si libera', async () => {
    findMany.mockRejectedValueOnce(new Error('db giu'))
    await expect(job.eseguiRiconciliazione()).resolves.toBeNull()
    await expect(job.eseguiRiconciliazione()).resolves.toMatchObject({ aziende: 2 })
  })

  it('un giro che salta pacchetti (altro ambiente, conservatore o archivio) lo scrive nel log', async () => {
    const { Logger } = await import('@nestjs/common')
    const righe: string[] = []
    const spia = jest.spyOn(Logger.prototype, 'log').mockImplementation((...a: unknown[]) => {
      righe.push(a.map(String).join(' '))
    })
    giroAzienda.mockResolvedValue({ ...VUOTO, saltati: 2 })
    await job.eseguiRiconciliazione()
    spia.mockRestore()
    expect(righe.join('\n')).toContain('saltati 2')
  })

  it('nei log solo id e conteggi, mai altri campi dell esito ne messaggi', async () => {
    const { Logger } = await import('@nestjs/common')
    const righe: string[] = []
    const spie = (['log', 'warn', 'error', 'debug'] as const).map(m =>
      jest.spyOn(Logger.prototype, m).mockImplementation((...a: unknown[]) => {
        righe.push(a.map(String).join(' '))
      })
    )
    giroAzienda.mockResolvedValue({ ...VUOTO, conservati: 1, segreto: 'SEGRETO-XYZ <?xml' })
    await job.eseguiRiconciliazione()
    spie.forEach(x => x.mockRestore())
    const testo = righe.join('\n')
    expect(testo).toContain('Riconciliazione conservazione azienda a: conservati 1')
    expect(testo).toContain('saltati')
    expect(testo).not.toContain('SEGRETO-XYZ')
    expect(testo).not.toContain('<?xml')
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
        ConservazioneRiconciliazioneJob,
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
          provide: RiconciliaVersamentiService,
          useValue: { giroAzienda: jest.fn().mockResolvedValue(VUOTO) },
        },
      ],
    }).compile()
    await expect(
      modulo.get(ConservazioneRiconciliazioneJob).eseguiRiconciliazione()
    ).resolves.toMatchObject({ aziende: 1 })
  })
})
