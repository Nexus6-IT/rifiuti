import { UserRole } from '@prisma/client'
import { UserAdminService } from './user-admin.service'

/**
 * SUPER_ADMIN governa tutte le aziende della piattaforma: solo un SUPER_ADMIN puo' assegnarlo o toccare un utente che
 * lo ha. Un ADMIN d'azienda, che pure gestisce i propri utenti, non puo' promuovere nessuno (ne' se stesso).
 */
describe('UserAdminService: ruolo SUPER_ADMIN riservato ai SUPER_ADMIN', () => {
  const TENANT = 'tenant-1'
  const admin = { id: 'admin-1', role: 'ADMIN', tenantId: TENANT } as any
  const superAdmin = { id: 'super-1', role: 'SUPER_ADMIN', tenantId: TENANT } as any

  function crea(ruoloUtente: UserRole = 'OPERATOR') {
    const utente = { id: 'utente-1', tenantId: TENANT, keycloakId: 'kc-1', role: ruoloUtente }
    const prisma: any = {
      user: {
        findUnique: jest.fn().mockResolvedValue(utente),
        update: jest.fn(async ({ data }: any) => ({ ...utente, ...data })),
      },
      $transaction: jest.fn(),
    }
    const keycloak: any = { createUser: jest.fn(), disableUser: jest.fn(), enableUser: jest.fn() }
    const logger: any = {
      setContext: jest.fn(),
      info: jest.fn(),
      warn: jest.fn(),
      error: jest.fn(),
    }
    const enforcement: any = { assertNotSuspended: jest.fn(), assertUserLimitNotReached: jest.fn() }
    const service = new UserAdminService(
      prisma,
      prisma,
      keycloak,
      logger,
      enforcement,
      {} as any,
      {} as any
    )
    return { service, prisma, keycloak }
  }

  const nuovo = (role: string) =>
    ({
      fiscalCode: 'RSSMRA80A01H501U',
      firstName: 'Mario',
      lastName: 'Rossi',
      email: 'mario@esempio.it',
      role,
      tenantId: TENANT,
    }) as any

  it('un ADMIN non promuove se stesso ne altri a SUPER_ADMIN', async () => {
    const { service, prisma } = crea()
    for (const id of [admin.id, 'utente-1']) {
      await expect(service.updateRole(admin, id, 'SUPER_ADMIN')).rejects.toMatchObject({
        status: 403,
      })
    }
    expect(prisma.user.update).not.toHaveBeenCalled()
  })

  it('un ADMIN non crea un utente SUPER_ADMIN: 403 prima di toccare Keycloak', async () => {
    const { service, keycloak } = crea()
    await expect(service.createUser(admin, nuovo('SUPER_ADMIN'))).rejects.toMatchObject({
      status: 403,
    })
    expect(keycloak.createUser).not.toHaveBeenCalled()
  })

  it('un ADMIN non cambia ruolo ne stato a un SUPER_ADMIN della propria azienda', async () => {
    const { service, prisma, keycloak } = crea('SUPER_ADMIN')
    await expect(service.updateRole(admin, 'utente-1', 'VIEWER')).rejects.toMatchObject({
      status: 403,
    })
    for (const abilitato of [true, false]) {
      await expect(service.setEnabled(admin, 'utente-1', abilitato)).rejects.toMatchObject({
        status: 403,
      })
    }
    expect(prisma.user.update).not.toHaveBeenCalled()
    expect(keycloak.disableUser).not.toHaveBeenCalled()
    expect(keycloak.enableUser).not.toHaveBeenCalled()
  })

  it.each(['ADMIN', 'OPERATOR', 'VIEWER'] as UserRole[])(
    'un ADMIN assegna ancora il ruolo %s nella propria azienda',
    async ruolo => {
      const { service } = crea()
      expect((await service.updateRole(admin, 'utente-1', ruolo)).role).toBe(ruolo)
    }
  )

  it('un SUPER_ADMIN assegna e toglie il ruolo SUPER_ADMIN', async () => {
    expect((await crea().service.updateRole(superAdmin, 'utente-1', 'SUPER_ADMIN')).role).toBe(
      'SUPER_ADMIN'
    )
    expect(
      (await crea('SUPER_ADMIN').service.updateRole(superAdmin, 'utente-1', 'ADMIN')).role
    ).toBe('ADMIN')
  })
})
