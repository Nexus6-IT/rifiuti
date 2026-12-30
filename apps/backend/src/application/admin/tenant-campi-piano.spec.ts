/**
 * Campi di piano (subscriptionTier, subscriptionStatus, firLimitPerMonth,
 * userLimitTotal, aziendeLimit, featureFlags): li imposta solo il SUPER_ADMIN.
 * Per un ADMIN, in modifica vengono ignorati; in creazione il piano resta
 * quello di default (TRIAL/TRIAL, feature derivate dal piano).
 */
import { ForbiddenException } from '@nestjs/common'
import { Prisma } from '@prisma/client'
import { TenantService } from './tenant.service'

const TENANT = 'tenant-uuid'
const ADMIN = 'utente-admin-uuid'
const ALTRO_ADMIN = 'altro-admin-uuid'

function makeService(ownerUserId: string = ADMIN) {
  const prisma: any = {
    tenant: {
      findUnique: jest
        .fn()
        .mockResolvedValue({ id: TENANT, ownerUserId, subscriptionStatus: 'ACTIVE' }),
      update: jest.fn(({ data }: any) => Promise.resolve({ id: TENANT, ...data })),
      create: jest.fn(({ data }: any) => Promise.resolve({ id: TENANT, ...data })),
      count: jest.fn().mockResolvedValue(0),
    },
    user: { findUnique: jest.fn().mockResolvedValue({ companyLimit: 5 }) },
  }
  const logger: any = { setContext: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() }
  const membership: any = { checkAccess: jest.fn().mockResolvedValue(true) }
  const service = new TenantService(prisma, prisma, logger, membership, {
    caricaContratto: jest.fn(),
    caricaContrattiRadici: jest.fn(),
  } as never)
  // Seeding ruoli e associazione del proprietario non c'entrano con il piano.
  jest.spyOn(service as any, 'seedRoles').mockResolvedValue(undefined)
  jest.spyOn(service as any, 'associateOwner').mockResolvedValue(undefined)
  jest.spyOn(service as any, 'inAzienda').mockImplementation(async (_id: any, fn: any) => fn())
  return { prisma, service }
}

const admin = { id: ADMIN, role: 'ADMIN', tenantId: TENANT } as any
const superAdmin = { id: 'super-uuid', role: 'SUPER_ADMIN', tenantId: TENANT } as any

const CAMPI_PIANO = [
  'subscriptionTier',
  'subscriptionStatus',
  'firLimitPerMonth',
  'userLimitTotal',
  'aziendeLimit',
  'featureFlags',
]

const dtoPiano = {
  subscriptionTier: 'ENTERPRISE',
  subscriptionStatus: 'ACTIVE',
  firLimitPerMonth: 9999,
  userLimitTotal: 999,
  aziendeLimit: 99,
  featureFlags: ['fir'],
}

describe('TenantService — campi di piano', () => {
  it('update: un ADMIN proprietario salva solo i campi anagrafici', async () => {
    const { service, prisma } = makeService()

    await service.update(admin, TENANT, {
      ...dtoPiano,
      telefono: '0612345678',
      reaNumber: 'RM123456',
    } as any)

    const [{ data }] = prisma.tenant.update.mock.calls[0]
    expect(data).toEqual({ telefono: '0612345678', reaNumber: 'RM123456' })
    for (const campo of CAMPI_PIANO) {
      expect(data).not.toHaveProperty(campo)
    }
  })

  it('update: null su codiceFiscale, pec, telefono e civico li azzera', async () => {
    const { service, prisma } = makeService()

    await service.update(admin, TENANT, {
      codiceFiscale: null,
      pec: null,
      telefono: null,
      civico: null,
    } as any)
    expect(prisma.tenant.update.mock.calls[0][0].data).toEqual({
      codiceFiscale: null,
      pec: null,
      telefono: null,
      civico: null,
    })
  })

  it('update: null su ATECO e REA li azzera, omessi restano invariati', async () => {
    const { service, prisma } = makeService()

    await service.update(admin, TENANT, { atecoCode: null, reaNumber: null } as any)
    expect(prisma.tenant.update.mock.calls[0][0].data).toEqual({ atecoCode: null, reaNumber: null })

    prisma.tenant.update.mockClear()
    await service.update(admin, TENANT, { telefono: '06' } as any)
    const { data } = prisma.tenant.update.mock.calls[0][0]
    expect(data).not.toHaveProperty('atecoCode')
    expect(data).not.toHaveProperty('reaNumber')
  })

  it('update: un ADMIN non proprietario riceve Forbidden e nessun update', async () => {
    const { service, prisma } = makeService(ALTRO_ADMIN)

    await expect(
      service.update(admin, TENANT, { telefono: '0612345678' } as any)
    ).rejects.toBeInstanceOf(ForbiddenException)
    expect(prisma.tenant.update).not.toHaveBeenCalled()
  })

  it('update: il SUPER_ADMIN salva anche i campi di piano', async () => {
    const { service, prisma } = makeService(ALTRO_ADMIN)

    await service.update(superAdmin, TENANT, { ...dtoPiano, telefono: '0612345678' } as any)

    const [{ data }] = prisma.tenant.update.mock.calls[0]
    // featureFlags e' la selezione completa: si salva il delta rispetto al piano ENTERPRISE
    // (tutti i moduli tranne 'fir' risultano tolti, nessuno aggiunto).
    const { featureFlags: _selezione, ...altri } = dtoPiano
    expect(data).toEqual({
      ...altri,
      telefono: '0612345678',
      featureFlags: [],
      featureTolte: expect.not.arrayContaining(['fir']),
    })
    expect(data.featureTolte.length).toBeGreaterThan(0)
  })

  it('create: per un ADMIN il piano resta TRIAL/TRIAL e le feature derivate dal piano', async () => {
    const { service, prisma } = makeService()
    prisma.tenant.findUnique.mockResolvedValue(null) // partita IVA non ancora registrata

    await service.create(admin, {
      partitaIva: '12345678901',
      ragioneSociale: 'Nuova Srl',
      address: 'Via Roma',
      city: 'Roma',
      province: 'RM',
      postalCode: '00100',
      ...dtoPiano,
    } as any)

    const [{ data }] = prisma.tenant.create.mock.calls[0]
    expect(data.subscriptionTier).toBe('TRIAL')
    expect(data.subscriptionStatus).toBe('TRIAL')
    expect(data.featureFlags).toBe(Prisma.DbNull)
    expect(data).not.toHaveProperty('firLimitPerMonth')
    expect(data).not.toHaveProperty('userLimitTotal')
    expect(data).not.toHaveProperty('aziendeLimit')
  })
})

describe('TenantService — fine della prova', () => {
  const inProva = { id: TENANT, ownerUserId: ADMIN, subscriptionStatus: 'TRIAL' }
  const nuova = {
    partitaIva: '12345678901',
    ragioneSociale: 'Nuova Srl',
    address: 'Via Roma',
    city: 'Roma',
    province: 'RM',
    postalCode: '00100',
  }

  function con(riga: Record<string, unknown> = {}) {
    const fatto = makeService()
    fatto.prisma.tenant.findUnique.mockResolvedValue({ ...inProva, ...riga })
    return fatto
  }

  it.each<[string, string]>([
    ['2027-01-15', '2027-01-15T22:59:59.999Z'],
    ['2027-07-15', '2027-07-15T21:59:59.999Z'],
  ])('il SUPER_ADMIN indica %s: vale fino a fine giornata a Roma', async (giorno, fine) => {
    const { service, prisma } = con()

    await service.update(superAdmin, TENANT, { fineProva: giorno } as any)

    const [{ data }] = prisma.tenant.update.mock.calls[0]
    expect(data).toEqual({ subscriptionEnd: new Date(fine) })
  })

  it('il SUPER_ADMIN la toglie con null', async () => {
    const { service, prisma } = con()

    await service.update(superAdmin, TENANT, { fineProva: null } as any)

    expect(prisma.tenant.update.mock.calls[0][0].data).toEqual({ subscriptionEnd: null })
  })

  it('un ADMIN non la imposta', async () => {
    const { service, prisma } = con()

    await service.update(admin, TENANT, { fineProva: '2027-01-15' } as any)

    expect(prisma.tenant.update.mock.calls[0][0].data).toEqual({})
  })

  it("fuori dalla prova la data e' rifiutata", async () => {
    const { service, prisma } = con({ subscriptionStatus: 'ACTIVE' })

    await expect(
      service.update(superAdmin, TENANT, { fineProva: '2027-01-15' } as any)
    ).rejects.toThrow('solo per un’azienda in prova')
    expect(prisma.tenant.update).not.toHaveBeenCalled()
  })

  it.each(['2027-01-15', null])(
    "con un abbonamento Stripe registrato fineProva (%s) e' rifiutata",
    async fineProva => {
      const { service, prisma } = con({ stripeSubscriptionId: 'sub_1' })

      await expect(service.update(superAdmin, TENANT, { fineProva } as any)).rejects.toThrow(
        'La scadenza la governa l’abbonamento Stripe'
      )
      expect(prisma.tenant.update).not.toHaveBeenCalled()
    }
  )

  it.each<[string, string]>([
    ['TRIAL', 'ACTIVE'],
    ['ACTIVE', 'TRIAL'],
  ])('da %s a %s a mano la data di prima non resta', async (da, a) => {
    const { service, prisma } = con({ subscriptionStatus: da })

    await service.update(superAdmin, TENANT, { subscriptionStatus: a } as any)

    expect(prisma.tenant.update.mock.calls[0][0].data).toEqual({
      subscriptionStatus: a,
      subscriptionEnd: null,
    })
  })

  it('con un abbonamento Stripe registrato la sua scadenza non si tocca', async () => {
    const { service, prisma } = con({ stripeSubscriptionId: 'sub_1' })

    await service.update(superAdmin, TENANT, { subscriptionStatus: 'ACTIVE' } as any)

    expect(prisma.tenant.update.mock.calls[0][0].data).toEqual({ subscriptionStatus: 'ACTIVE' })
  })

  it.each(['2027-01-15T22:59:59.999Z', '2026-01-15T22:59:59.999Z'])(
    'riattiva con data di prova (%s) e senza abbonamento: torna in prova, la data resta',
    async fine => {
      const { service, prisma } = con({
        subscriptionStatus: 'SUSPENDED',
        subscriptionEnd: new Date(fine),
      })

      await service.setStatus(superAdmin, TENANT, 'ACTIVE')

      expect(prisma.tenant.update.mock.calls[0][0].data).toEqual({ subscriptionStatus: 'TRIAL' })
    }
  )

  it.each<[string, Record<string, unknown>]>([
    ['senza data', {}],
    ['con abbonamento Stripe', { stripeSubscriptionId: 'sub_1', subscriptionEnd: new Date() }],
  ])("riattiva %s: torna attiva, la scadenza non si tocca se e' di Stripe", async (_c, riga) => {
    const { service, prisma } = con({ subscriptionStatus: 'SUSPENDED', ...riga })

    await service.setStatus(superAdmin, TENANT, 'ACTIVE')

    expect(prisma.tenant.update.mock.calls[0][0].data).toEqual(
      'stripeSubscriptionId' in riga
        ? { subscriptionStatus: 'ACTIVE' }
        : { subscriptionStatus: 'ACTIVE', subscriptionEnd: null }
    )
  })

  it('sospendi: la data resta', async () => {
    const { service, prisma } = con()

    await service.setStatus(superAdmin, TENANT, 'SUSPENDED')

    expect(prisma.tenant.update.mock.calls[0][0].data).toEqual({ subscriptionStatus: 'SUSPENDED' })
  })

  it('create: il SUPER_ADMIN la indica', async () => {
    const { service, prisma } = makeService()
    prisma.tenant.findUnique.mockResolvedValue(null)

    await service.create(superAdmin, { ...nuova, fineProva: '2027-01-15' } as any)

    expect(prisma.tenant.create.mock.calls[0][0].data.subscriptionEnd).toEqual(
      new Date('2027-01-15T22:59:59.999Z')
    )
  })

  it("create: l'ADMIN non la imposta", async () => {
    const { service, prisma } = makeService()
    prisma.tenant.findUnique.mockResolvedValue(null)

    await service.create(admin, { ...nuova, fineProva: '2027-01-15' } as any)

    expect(prisma.tenant.create.mock.calls[0][0].data).not.toHaveProperty('subscriptionEnd')
  })
})
