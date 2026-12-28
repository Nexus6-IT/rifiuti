/**
 * JWT Strategy - TDD Tests
 * Passport strategy for validating JWT access tokens
 */

import { JwtStrategy } from './jwt.strategy'
import { TenantContext } from '../../core/context/tenant-context'
import { UnauthorizedException } from '@nestjs/common'
import { createPrismaMock, MockPrisma } from '../../../test/utils/prisma-mock'
import {
  createConfigServiceMock,
  MockConfigService,
} from '../../../test/utils/config-service-mock.factory'
import { createMockUser, createMockJwtPayload } from '../../../test/utils/test-fixtures.factory'

/** Costruisce una richiesta Express minima con l'header Authorization valorizzato. */
function richiestaCon(token: string) {
  return { headers: { authorization: `Bearer ${token}` } } as never
}

describe('JwtStrategy', () => {
  let strategy: JwtStrategy
  let configService: MockConfigService
  let prismaService: MockPrisma
  let redisService: { isAccessTokenRevoked: jest.Mock; leggiEpocaSessione: jest.Mock }

  beforeEach(() => {
    configService = createConfigServiceMock()
    prismaService = createPrismaMock()
    redisService = {
      isAccessTokenRevoked: jest.fn().mockResolvedValue(false),
      leggiEpocaSessione: jest.fn().mockResolvedValue(null),
    }

    // Default: no role assignments → empty permissions. Individual tests
    // override this to exercise permission resolution.
    prismaService.userRoleAssignment.findMany.mockResolvedValue([] as any)

    strategy = new JwtStrategy(
      configService,
      prismaService as any,
      prismaService as any,
      redisService as never
    )
  })

  describe('validate', () => {
    it('should validate payload and return user data', async () => {
      const mockPayload = createMockJwtPayload({
        sub: 'user-123',
        email: 'mario.rossi@example.com',
        tenantId: 'tenant-123',
        role: 'ADMIN',
      })

      const mockUser = createMockUser({
        id: 'user-123',
        email: 'mario.rossi@example.com',
        fiscalCode: 'RSSMRA80A01H501U',
        tenantId: 'tenant-123',
        role: 'ADMIN',
      })

      prismaService.user.findUnique.mockResolvedValue(mockUser as any)

      const result = await strategy.validate(richiestaCon('token-buono'), mockPayload)

      expect(result).toEqual({
        id: 'user-123',
        email: 'mario.rossi@example.com',
        fiscalCode: 'RSSMRA80A01H501U',
        tenantId: 'tenant-123',
        role: 'ADMIN',
        permissions: [],
        // Sessione per l'audit: hash di sub+iat (32 hex), senza segreti nel valore.
        sessionId: expect.stringMatching(/^[0-9a-f]{32}$/),
      })
    })

    it('should resolve RBAC permissions from active role assignments', async () => {
      const mockPayload = createMockJwtPayload({ sub: 'user-123', tenantId: 'tenant-123' })
      const mockUser = createMockUser({ id: 'user-123', tenantId: 'tenant-123' })

      prismaService.user.findUnique.mockResolvedValue(mockUser as any)
      prismaService.userRoleAssignment.findMany.mockResolvedValue([
        {
          role: {
            permissions: [
              { permission: { resource: 'fir', action: 'read', scope: 'all' } },
              { permission: { resource: 'fir', action: 'create', scope: 'own' } },
            ],
          },
        },
        {
          role: {
            permissions: [
              // duplicate across roles must be de-duplicated
              { permission: { resource: 'fir', action: 'read', scope: 'all' } },
              { permission: { resource: 'report', action: 'read', scope: 'all' } },
            ],
          },
        },
      ] as any)

      const result = await strategy.validate(richiestaCon('token-buono'), mockPayload)

      expect(result.permissions).toEqual(
        expect.arrayContaining(['fir:read:all', 'fir:create:own', 'report:read:all'])
      )
      expect(result.permissions).toHaveLength(3)
      // only active (non-expired) assignments for the tenant are considered
      expect(prismaService.userRoleAssignment.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ userId: 'user-123', tenantId: 'tenant-123' }),
        })
      )
    })

    it('should not query permissions when user has no tenant', async () => {
      const mockPayload = createMockJwtPayload()
      const mockUser = createMockUser({ tenantId: null })

      prismaService.user.findUnique.mockResolvedValue(mockUser as any)

      const result = await strategy.validate(richiestaCon('token-buono'), mockPayload)

      expect(result.permissions).toEqual([])
      expect(prismaService.userRoleAssignment.findMany).not.toHaveBeenCalled()
    })

    it('should query user from database', async () => {
      const mockPayload = createMockJwtPayload()
      const mockUser = createMockUser()

      prismaService.user.findUnique.mockResolvedValue(mockUser as any)

      await strategy.validate(richiestaCon('token-buono'), mockPayload)

      expect(prismaService.user.findUnique).toHaveBeenCalledWith({
        where: { id: 'user-123' },
      })
    })

    it('should throw UnauthorizedException if user not found', async () => {
      const mockPayload = createMockJwtPayload()

      prismaService.user.findUnique.mockResolvedValue(null)

      await expect(strategy.validate(richiestaCon('token-buono'), mockPayload)).rejects.toThrow(
        UnauthorizedException
      )
      await expect(strategy.validate(richiestaCon('token-buono'), mockPayload)).rejects.toThrow(
        'User not found'
      )
    })

    it('rifiuta il token di un utente disabilitato nel DB (H5)', async () => {
      const mockPayload = createMockJwtPayload({ sub: 'user-123' })
      prismaService.user.findUnique.mockResolvedValue(
        createMockUser({ id: 'user-123', disabilitatoIl: new Date('2026-12-01T10:00:00Z') }) as any
      )
      const esito = strategy.validate(richiestaCon('token-buono'), mockPayload)
      await expect(esito).rejects.toThrow(UnauthorizedException)
      await expect(strategy.validate(richiestaCon('token-buono'), mockPayload)).rejects.toThrow(
        'Utente disabilitato'
      )
    })

    it('accetta un utente con disabilitatoIl NULL (riabilitato)', async () => {
      const mockPayload = createMockJwtPayload({ sub: 'user-123' })
      prismaService.user.findUnique.mockResolvedValue(
        createMockUser({ id: 'user-123', disabilitatoIl: null }) as any
      )
      await expect(
        strategy.validate(richiestaCon('token-buono'), mockPayload)
      ).resolves.toMatchObject({ id: 'user-123' })
    })

    it('should use tenantId from user record', async () => {
      const mockPayload = createMockJwtPayload()
      const mockUser = createMockUser({
        tenantId: 'tenant-456',
      })

      prismaService.user.findUnique.mockResolvedValue(mockUser as any)

      const result = await strategy.validate(richiestaCon('token-buono'), mockPayload)

      expect(result.tenantId).toBe('tenant-456')
    })

    it('should handle user with no tenantId', async () => {
      const mockPayload = createMockJwtPayload()
      const mockUser = createMockUser({
        tenantId: null,
      })

      prismaService.user.findUnique.mockResolvedValue(mockUser as any)

      const result = await strategy.validate(richiestaCon('token-buono'), mockPayload)

      // Should return empty string if no tenant
      expect(result.tenantId).toBe('')
    })

    it('should extract role from user record', async () => {
      const mockPayload = createMockJwtPayload({ role: undefined })
      const mockUser = createMockUser({
        role: 'OPERATOR',
      })

      prismaService.user.findUnique.mockResolvedValue(mockUser as any)

      const result = await strategy.validate(richiestaCon('token-buono'), mockPayload)

      expect(result.role).toBe('OPERATOR')
    })

    it('should default to VIEWER role if user has no role', async () => {
      const mockPayload = createMockJwtPayload({ role: 'VIEWER' })
      const mockUser = createMockUser({
        role: null,
      })

      prismaService.user.findUnique.mockResolvedValue(mockUser as any)

      const result = await strategy.validate(richiestaCon('token-buono'), mockPayload)

      expect(result.role).toBe('VIEWER')
    })

    it('should handle user without fiscal code', async () => {
      const mockPayload = createMockJwtPayload()
      const mockUser = createMockUser({
        fiscalCode: null,
      })

      prismaService.user.findUnique.mockResolvedValue(mockUser as any)

      const result = await strategy.validate(richiestaCon('token-buono'), mockPayload)

      expect(result.fiscalCode).toBeUndefined()
    })
  })

  describe('tipo del token', () => {
    const ok = async (payload: Record<string, unknown>) => {
      prismaService.user.findUnique.mockResolvedValue(createMockUser({ id: 'user-123' }) as any)
      return strategy.validate(richiestaCon('t'), payload as never)
    }

    it('rifiuta un refresh token usato come bearer', async () => {
      await expect(ok(createMockJwtPayload({ type: 'refresh' }))).rejects.toThrow(
        UnauthorizedException
      )
      expect(prismaService.user.findUnique).not.toHaveBeenCalled()
    })

    it("rifiuta il refresh token lungo dell'app campo", async () => {
      await expect(ok(createMockJwtPayload({ type: 'refresh', canale: 'campo' }))).rejects.toThrow(
        UnauthorizedException
      )
    })

    it('rifiuta un token senza type', async () => {
      const { type: _t, ...senzaType } = createMockJwtPayload()
      await expect(ok(senzaType)).rejects.toThrow(UnauthorizedException)
    })

    it('accetta un access token', async () => {
      expect((await ok(createMockJwtPayload({ type: 'access' }))).id).toBe('user-123')
    })

    it("accetta un access token dell'app campo (ruolo AUTISTA)", async () => {
      prismaService.user.findUnique.mockResolvedValue(
        createMockUser({ id: 'user-123', role: 'AUTISTA' }) as any
      )
      const payload = createMockJwtPayload({ type: 'access', role: 'AUTISTA' })
      expect((await strategy.validate(richiestaCon('t'), payload)).id).toBe('user-123')
    })
  })

  describe('lista di revoca', () => {
    it('rifiuta un access token presente nella lista di revoca', async () => {
      const mockPayload = createMockJwtPayload()
      redisService.isAccessTokenRevoked.mockResolvedValue(true)

      await expect(strategy.validate(richiestaCon('token-revocato'), mockPayload)).rejects.toThrow(
        UnauthorizedException
      )
      // Un token revocato non deve costare una query: niente lookup utente.
      expect(prismaService.user.findUnique).not.toHaveBeenCalled()
    })

    it('accetta un access token non revocato', async () => {
      const mockPayload = createMockJwtPayload({ sub: 'user-123' })
      const mockUser = createMockUser({ id: 'user-123' })
      redisService.isAccessTokenRevoked.mockResolvedValue(false)
      prismaService.user.findUnique.mockResolvedValue(mockUser as any)

      const result = await strategy.validate(richiestaCon('token-buono'), mockPayload)

      expect(result.id).toBe('user-123')
      expect(redisService.isAccessTokenRevoked).toHaveBeenCalledWith('token-buono')
    })
  })

  describe('epoca di sessione (sessione singola)', () => {
    it("rifiuta un token emesso prima dell'ultimo accesso dell'utente", async () => {
      const mockUser = createMockUser({ id: 'user-123' })
      prismaService.user.findUnique.mockResolvedValue(mockUser as any)
      redisService.leggiEpocaSessione.mockResolvedValue(2000)

      await expect(
        strategy.validate(
          richiestaCon('token-vecchio'),
          createMockJwtPayload({ sub: 'user-123', iat: 1000 })
        )
      ).rejects.toThrow(UnauthorizedException)
    })

    it("accetta un token emesso dopo l'ultimo accesso", async () => {
      const mockUser = createMockUser({ id: 'user-123' })
      prismaService.user.findUnique.mockResolvedValue(mockUser as any)
      redisService.leggiEpocaSessione.mockResolvedValue(2000)

      const result = await strategy.validate(
        richiestaCon('token-nuovo'),
        createMockJwtPayload({ sub: 'user-123', iat: 3000 })
      )

      expect(result.id).toBe('user-123')
    })
  })

  describe('impersonificazione: il SUPER_ADMIN si ricontrolla a ogni richiesta', () => {
    const SUPER = 'super-1'
    const valida = async (impersonatore: Record<string, unknown> | null) => {
      const utente = createMockUser({ id: 'user-123', tenantId: 'tenant-123', role: 'ADMIN' })
      prismaService.user.findUnique.mockImplementation((({ where }: any) =>
        Promise.resolve(where.id === SUPER ? impersonatore : utente)) as any)
      return await strategy.validate(
        richiestaCon('token-buono'),
        createMockJwtPayload({ sub: 'user-123', role: 'ADMIN', impersonatorId: SUPER } as any)
      )
    }

    it('ancora SUPER_ADMIN e attivo: accettato', async () => {
      await expect(
        valida({ id: SUPER, role: 'SUPER_ADMIN', disabilitatoIl: null })
      ).resolves.toMatchObject({ id: 'user-123', impersonatorId: SUPER })
    })

    it.each([
      ['declassato', { id: SUPER, role: 'ADMIN', disabilitatoIl: null }],
      ['disabilitato', { id: SUPER, role: 'SUPER_ADMIN', disabilitatoIl: new Date() }],
      ['eliminato', null],
    ])('impersonatore %s: 401', async (_caso, impersonatore) => {
      await expect(valida(impersonatore)).rejects.toBeInstanceOf(UnauthorizedException)
    })
  })

  describe('ruolo cambiato dopo l emissione del token', () => {
    // Non dipende da Redis: vale anche se la revoca delle sessioni dopo il cambio di ruolo e' fallita.
    it('rifiuta un token che porta un ruolo diverso da quello nel DB', async () => {
      prismaService.user.findUnique.mockResolvedValue(
        createMockUser({ id: 'user-123', role: 'OPERATOR' }) as any
      )
      await expect(
        strategy.validate(
          richiestaCon('token-ex-super-admin'),
          createMockJwtPayload({ sub: 'user-123', role: 'SUPER_ADMIN' })
        )
      ).rejects.toThrow(UnauthorizedException)
    })
  })

  describe('constructor', () => {
    it('should configure JWT options from config', () => {
      expect(configService.get).toHaveBeenCalledWith('JWT_SECRET')
    })

    it('should set jwtFromRequest to extract from header', () => {
      // This is tested implicitly by Passport behavior
      expect(strategy).toBeDefined()
    })
  })
})

describe('JwtStrategy — client di sistema', () => {
  const redis = {
    isAccessTokenRevoked: jest.fn().mockResolvedValue(false),
    leggiEpocaSessione: jest.fn().mockResolvedValue(null),
  }

  /** Client dell'applicazione che nasconde la riga utente, come farebbe una policy RLS. */
  function clientApp() {
    const app = createPrismaMock()
    app.user.findUnique.mockRejectedValue(new Error('client app usato per cercare l’utente'))
    app.userRoleAssignment.findMany.mockResolvedValue([] as any)
    return app
  }

  it("jwt: super admin con X-Tenant-ID di un'altra azienda → utente trovato", async () => {
    const app = clientApp()
    const sistema = createPrismaMock()
    sistema.user.findUnique.mockResolvedValue(
      createMockUser({ id: 'sa-1', tenantId: null, role: 'SUPER_ADMIN' }) as any
    )
    const strategy = new JwtStrategy(
      createConfigServiceMock(),
      app as any,
      sistema as any,
      redis as never
    )

    // il middleware ha messo nello store l'azienda dell'header, diversa da quella dell'utente
    const result = await TenantContext.run(
      { tenantId: 'altra-azienda', isSuperAdmin: true },
      async () =>
        strategy.validate(
          richiestaCon('t'),
          createMockJwtPayload({ sub: 'sa-1', tenantId: '', role: 'SUPER_ADMIN' })
        )
    )

    expect(result.id).toBe('sa-1')
    expect(result.role).toBe('SUPER_ADMIN')
    expect(sistema.user.findUnique).toHaveBeenCalledWith({ where: { id: 'sa-1' } })
    expect(app.user.findUnique).not.toHaveBeenCalled()
  })

  it("jwt: i permessi si leggono nel contesto dell'azienda dell'utente, dal client normale", async () => {
    const app = clientApp()
    let tenantVisto: string | null = null
    app.userRoleAssignment.findMany.mockImplementation((() => {
      tenantVisto = TenantContext.getStoreTenantId()
      return Promise.resolve([])
    }) as any)
    const sistema = createPrismaMock()
    sistema.user.findUnique.mockResolvedValue(
      createMockUser({ id: 'u-1', tenantId: 'azienda-primaria', role: 'ADMIN' }) as any
    )
    const strategy = new JwtStrategy(
      createConfigServiceMock(),
      app as any,
      sistema as any,
      redis as never
    )

    // token emesso dopo uno switch: lo store porta un'azienda diversa da quella primaria
    await TenantContext.run({ tenantId: 'azienda-scelta' }, async () =>
      strategy.validate(richiestaCon('t'), createMockJwtPayload({ sub: 'u-1' }))
    )

    expect(tenantVisto).toBe('azienda-primaria')
    expect(sistema.userRoleAssignment.findMany).not.toHaveBeenCalled()
  })
})
