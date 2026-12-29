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
        findFirst: jest.fn().mockResolvedValue(null),
        create: jest.fn(async ({ data }: any) => ({ id: 'nuovo', ...data })),
        update: jest.fn(async ({ data }: any) => ({ ...utente, ...data })),
      },
      activityLog: { create: jest.fn().mockResolvedValue({}) },
    }
    prisma.$transaction = jest.fn(async (fn: any) => await fn(prisma))
    const keycloak: any = {
      createUser: jest.fn().mockResolvedValue('kc-nuovo'),
      disableUser: jest.fn(),
      enableUser: jest.fn(),
    }
    const logger: any = {
      setContext: jest.fn(),
      info: jest.fn(),
      warn: jest.fn(),
      error: jest.fn(),
    }
    const enforcement: any = { assertNotSuspended: jest.fn(), assertUserLimitNotReached: jest.fn() }
    const redis: any = {
      revokeAllRefreshTokens: jest.fn().mockResolvedValue(undefined),
      impostaEpocaSessione: jest.fn().mockResolvedValue(1),
    }
    const service = new UserAdminService(
      prisma,
      prisma,
      keycloak,
      logger,
      enforcement,
      {} as any,
      redis
    )
    return { service, prisma, keycloak, redis, logger }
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

  it('un SUPER_ADMIN crea un utente SUPER_ADMIN', async () => {
    const { service } = crea()
    expect((await service.createUser(superAdmin, nuovo('SUPER_ADMIN'))).role).toBe('SUPER_ADMIN')
  })

  // Il login cerca per codice fiscale su tutte le aziende: un doppione aprirebbe l'accesso di un altro utente.
  it('codice fiscale gia usato in un altra azienda: 409 prima di toccare Keycloak', async () => {
    const { service, prisma, keycloak } = crea()
    prisma.user.findFirst.mockResolvedValue({ id: 'altrove' })
    await expect(service.createUser(admin, nuovo('OPERATOR'))).rejects.toMatchObject({
      status: 409,
    })
    expect(prisma.user.findFirst).toHaveBeenCalledWith({
      where: { fiscalCode: 'RSSMRA80A01H501U' },
      select: { id: true },
    })
    expect(keycloak.createUser).not.toHaveBeenCalled()
  })

  it('cambio di ruolo: audit nella stessa transazione, poi sessioni e token vecchi non valgono piu', async () => {
    const { service, prisma, redis } = crea('ADMIN')
    await service.updateRole(admin, 'utente-1', 'VIEWER')
    expect(prisma.$transaction).toHaveBeenCalledTimes(1)
    expect(prisma.activityLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        tenantId: TENANT,
        userId: admin.id,
        action: 'UTENTE_RUOLO_CAMBIATO',
        metadata: { utenteId: 'utente-1', da: 'ADMIN', a: 'VIEWER' },
      }),
    })
    expect(redis.revokeAllRefreshTokens).toHaveBeenCalledWith('utente-1')
    expect(redis.impostaEpocaSessione).toHaveBeenCalledWith('utente-1')
  })

  it('Redis giu dopo il cambio di ruolo: il cambio resta riuscito e la mancata revoca finisce nel log', async () => {
    const { service, redis, logger } = crea('ADMIN')
    redis.revokeAllRefreshTokens.mockRejectedValue(new Error('redis giu mario@esempio.it'))
    // Il ruolo e' gia' nel DB: rispondere errore farebbe credere all'amministratore che non e' cambiato.
    expect((await service.updateRole(admin, 'utente-1', 'VIEWER')).role).toBe('VIEWER')
    // L'epoca si prova comunque: una revoca fallita non deve far saltare l'altra.
    expect(redis.impostaEpocaSessione).toHaveBeenCalledWith('utente-1')
    expect(logger.error).toHaveBeenCalledTimes(1)
    const [messaggio, , contesto] = logger.error.mock.calls[0]
    expect(messaggio).toMatch(/revoca delle sessioni fallita/)
    expect(contesto).toEqual({ userId: 'utente-1', tenantId: TENANT })
    expect(JSON.stringify(logger.error.mock.calls[0])).not.toContain('mario@esempio.it')
    expect(logger.error.mock.calls[0][1].message).not.toContain('mario@esempio.it')
  })

  it.each(['ADMIN', 'OPERATOR', 'VIEWER', 'AUTISTA'] as UserRole[])(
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
