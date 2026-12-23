import { AvvisiStatoEnteService } from './avvisi-stato-ente.service'
import type { EventoStatoEnte } from './eventi-stato-ente.repository'

jest.mock('@sentry/node', () => ({ captureException: jest.fn() }))

const T1 = '11111111-2222-4333-8444-555555555551'
const T2 = '11111111-2222-4333-8444-555555555552'
const EVENTO: EventoStatoEnte = {
  id: 'ev1',
  servizio: 'FORMULARI',
  statoDa: 'OPERATIVO',
  statoA: 'NON_DISPONIBILE',
  fonte: 'SONDA',
  riepilogo: {},
  messaggioEnte: null,
  dichiaratoDa: null,
  createdAt: new Date('2026-12-09T09:30:00Z'),
}

/** Avvisi in app gia' consegnati o no, a seconda di `inAppGiaFatti`. */
function costruisci(inAppGiaFatti: boolean) {
  const sistema: any = {
    tenant: { findMany: jest.fn().mockResolvedValue([{ id: T1 }, { id: T2 }]) },
    user: {
      findMany: jest.fn().mockResolvedValue([
        { id: 'u1', tenantId: T1 },
        { id: 'u2', tenantId: T2 },
      ]),
    },
    notification: {
      findMany: jest
        .fn()
        .mockResolvedValue(inAppGiaFatti ? [{ userId: 'u1' }, { userId: 'u2' }] : []),
    },
    rentriContinuitaPeriodo: {
      findMany: jest.fn().mockResolvedValue([
        { id: 'p1', tenantId: T1, apertoIl: new Date(0) },
        { id: 'p2', tenantId: T2, apertoIl: new Date(0) },
      ]),
    },
  }
  const prisma: any = {
    user: { findMany: jest.fn().mockResolvedValue([{ id: 'u1' }]) },
    notification: {
      findMany: jest.fn().mockResolvedValue([]),
      createMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
  }
  const moduli: any = { tenantConModulo: jest.fn().mockResolvedValue(new Set([T1, T2])) }
  const avvisiEmail = {
    avvisaTransizione: jest.fn().mockResolvedValue({ esito: 'INVIATA' }),
    promemoriaContinuita: jest.fn().mockResolvedValue({ esito: 'INVIATA' }),
  }
  const service = new AvvisiStatoEnteService(sistema, prisma, moduli, avvisiEmail as any)
  jest.spyOn((service as any).logger, 'error').mockImplementation()
  return { service, prisma, avvisiEmail }
}

describe('AvvisiStatoEnteService: avvisi email (RENTRI_AVVISI_EMAIL_ATTIVI)', () => {
  const originale = process.env.RENTRI_AVVISI_EMAIL_ATTIVI
  afterEach(() => {
    if (originale === undefined) delete process.env.RENTRI_AVVISI_EMAIL_ATTIVI
    else process.env.RENTRI_AVVISI_EMAIL_ATTIVI = originale
  })

  it('flag spento: gli avvisi in app sono quelli di prima e il servizio email non e mai chiamato', async () => {
    delete process.env.RENTRI_AVVISI_EMAIL_ATTIVI
    const { service, prisma, avvisiEmail } = costruisci(false)
    const r = await service.avvisaNonDisponibile(EVENTO)
    expect(r).toEqual({ aziende: 2, avvisiCreati: 2 })
    expect(prisma.notification.createMany).toHaveBeenCalledTimes(2)
    await service.promemoriaContinuita(new Date('2026-12-10T10:00:00Z'))
    expect(avvisiEmail.avvisaTransizione).not.toHaveBeenCalled()
    expect(avvisiEmail.promemoriaContinuita).not.toHaveBeenCalled()
  })

  it('flag acceso: email per ogni azienda col modulo, dopo gli avvisi in app', async () => {
    process.env.RENTRI_AVVISI_EMAIL_ATTIVI = 'true'
    const { service, avvisiEmail } = costruisci(false)
    await service.avvisaNonDisponibile(EVENTO)
    expect(avvisiEmail.avvisaTransizione.mock.calls.map(c => c[0])).toEqual([T1, T2])
    expect(avvisiEmail.avvisaTransizione.mock.calls[0][1]).toBe(EVENTO)
  })

  it('flag acceso, avvisi in app gia fatti: l email si tenta comunque (un SMTP fallito si riprova)', async () => {
    process.env.RENTRI_AVVISI_EMAIL_ATTIVI = 'true'
    const { service, prisma, avvisiEmail } = costruisci(true)
    const r = await service.avvisaNonDisponibile(EVENTO)
    expect(r).toEqual({ aziende: 0, avvisiCreati: 0 })
    expect(prisma.notification.createMany).not.toHaveBeenCalled()
    expect(avvisiEmail.avvisaTransizione).toHaveBeenCalledTimes(2)
  })

  it('un errore email non fa fallire gli avvisi in app ne le altre aziende, e non si propaga', async () => {
    process.env.RENTRI_AVVISI_EMAIL_ATTIVI = 'true'
    const { service, prisma, avvisiEmail } = costruisci(false)
    avvisiEmail.avvisaTransizione.mockRejectedValueOnce(new Error('smtp'))
    const r = await service.avvisaNonDisponibile(EVENTO)
    expect(r).toEqual({ aziende: 2, avvisiCreati: 2 })
    expect(prisma.notification.createMany).toHaveBeenCalledTimes(2)
    expect(avvisiEmail.avvisaTransizione).toHaveBeenCalledTimes(2)
  })

  it('l email non parte da dentro un contesto tenant (la lettura dei destinatari apre il proprio)', async () => {
    process.env.RENTRI_AVVISI_EMAIL_ATTIVI = 'true'
    const { TenantContext } = await import('../../../core/context/tenant-context')
    const { service, avvisiEmail } = costruisci(false)
    const contesti: Array<string | null> = []
    avvisiEmail.avvisaTransizione.mockImplementation(async () => {
      contesti.push(TenantContext.getStoreTenantId())
      return { esito: 'INVIATA' }
    })
    await service.avvisaNonDisponibile(EVENTO)
    expect(contesti).toEqual([null, null])
  })

  it('promemoria con flag acceso: un tentativo per periodo; errore email isolato', async () => {
    process.env.RENTRI_AVVISI_EMAIL_ATTIVI = 'true'
    const { service, avvisiEmail } = costruisci(false)
    avvisiEmail.promemoriaContinuita.mockRejectedValueOnce(new Error('smtp'))
    const ora = new Date('2026-12-10T10:00:00Z')
    const r = await service.promemoriaContinuita(ora)
    expect(r.aziende).toBe(2)
    expect(avvisiEmail.promemoriaContinuita.mock.calls).toEqual([
      [T1, 'p1'],
      [T2, 'p2'],
    ])
  })

  it('Redis giu: un solo warn per giro (senza id azienda) e il giro si ferma', async () => {
    process.env.RENTRI_AVVISI_EMAIL_ATTIVI = 'true'
    const { service, avvisiEmail } = costruisci(false)
    const warn = jest.spyOn((service as any).logger, 'warn').mockImplementation()
    avvisiEmail.promemoriaContinuita.mockResolvedValue({ esito: 'REDIS_NON_DISPONIBILE' })
    avvisiEmail.avvisaTransizione.mockResolvedValue({ esito: 'REDIS_NON_DISPONIBILE' })
    await service.promemoriaContinuita(new Date('2026-12-10T10:00:00Z'))
    await service.avvisaNonDisponibile(EVENTO)
    expect(avvisiEmail.promemoriaContinuita).toHaveBeenCalledTimes(1)
    expect(avvisiEmail.avvisaTransizione).toHaveBeenCalledTimes(1)
    const redisWarn = warn.mock.calls.filter(([m]) => String(m).includes('Redis non disponibile'))
    expect(redisWarn).toHaveLength(2)
    for (const [m] of redisWarn) expect(String(m)).not.toContain(T1)
  })
})
