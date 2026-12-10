import { UserAdminService } from './user-admin.service'

/**
 * Disabilitazione di un utente: prima Keycloak, poi la revoca della credenziale CA-RENTRI personale in transazione.
 * Se la transazione fallisce dopo `disableUser` l'incoerenza (utente disabilitato, credenziale ancora attiva) si
 * logga con i soli id e si rilancia, cosi' l'operatore la vede e puo' ripetere (la revoca e' idempotente).
 */
describe('UserAdminService.setEnabled(false): incoerenza dopo disableUser', () => {
  const TENANT = 'tenant-1'
  const utente = { id: 'utente-1', tenantId: TENANT, keycloakId: 'kc-1', email: 'mario@esempio.it' }
  const admin = { id: 'admin-1', role: 'ADMIN', tenantId: TENANT } as any

  function crea(revoca: jest.Mock) {
    const tx: any = {
      user: { update: jest.fn().mockResolvedValue({ ...utente, disabilitatoIl: new Date() }) },
      activityLog: { create: jest.fn().mockResolvedValue({}) },
    }
    const prisma: any = {
      user: { findUnique: jest.fn().mockResolvedValue(utente) },
      $transaction: jest.fn(async (fn: any) => await fn(tx)),
    }
    const keycloak: any = {
      disableUser: jest.fn().mockResolvedValue(undefined),
      enableUser: jest.fn().mockResolvedValue(undefined),
    }
    const logger: any = {
      setContext: jest.fn(),
      info: jest.fn(),
      warn: jest.fn(),
      error: jest.fn(),
    }
    const redis: any = {
      revokeAllRefreshTokens: jest.fn().mockResolvedValue(undefined),
      impostaEpocaSessione: jest.fn().mockResolvedValue(1),
    }
    const service = new UserAdminService(
      prisma,
      prisma,
      keycloak,
      logger,
      {} as any,
      {
        revocaPerUtente: revoca,
      } as any,
      redis
    )
    return { service, keycloak, logger, tx, redis }
  }

  it('percorso felice: nessun log di errore', async () => {
    const { service, keycloak, logger } = crea(jest.fn().mockResolvedValue(undefined))
    await service.setEnabled(admin, utente.id, false)
    expect(keycloak.disableUser).toHaveBeenCalledWith('kc-1')
    expect(logger.error).not.toHaveBeenCalled()
  })

  it('transazione di revoca fallita: logger.error con i soli id, poi rilancio', async () => {
    const guasto = new Error('connessione persa')
    const { service, keycloak, logger } = crea(jest.fn().mockRejectedValue(guasto))
    await expect(service.setEnabled(admin, utente.id, false)).rejects.toBe(guasto)
    expect(keycloak.disableUser).toHaveBeenCalledTimes(1)
    expect(logger.error).toHaveBeenCalledTimes(1)
    const [messaggio, errore, contesto] = logger.error.mock.calls[0]
    expect(messaggio).toMatch(/disabilitato su Keycloak/)
    // Del guasto si loggano solo nome e codice, mai il messaggio (puo' contenere valori della query).
    expect(errore).toMatchObject({ name: 'Error' })
    expect((errore as Error).message).not.toContain('connessione persa')
    expect(contesto).toEqual({ userId: 'utente-1', tenantId: TENANT, keycloakId: 'kc-1' })
    // Nessun dato personale.
    expect(JSON.stringify(logger.error.mock.calls[0])).not.toContain('mario@esempio.it')
  })

  it('disableUser fallito: nessun log di incoerenza (la revoca non e partita)', async () => {
    const { service, keycloak, logger } = crea(jest.fn())
    keycloak.disableUser.mockRejectedValue(new Error('KC giu'))
    await expect(service.setEnabled(admin, utente.id, false)).rejects.toThrow('KC giu')
    expect(logger.error).not.toHaveBeenCalled()
  })

  it('disabilitare valorizza disabilitatoIl nella stessa transazione della revoca, con audit', async () => {
    const { service, tx } = crea(jest.fn().mockResolvedValue(undefined))
    const risultato = await service.setEnabled(admin, utente.id, false)
    expect(tx.user.update).toHaveBeenCalledWith({
      where: { id: utente.id },
      data: { disabilitatoIl: expect.any(Date) },
    })
    expect(tx.activityLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        tenantId: TENANT,
        userId: admin.id,
        action: 'UTENTE_DISABILITATO',
      }),
    })
    expect(risultato.disabilitatoIl).toBeInstanceOf(Date)
  })

  it('riabilitare: prima Keycloak enableUser, poi disabilitatoIl torna NULL, con audit', async () => {
    const ordine: string[] = []
    const { service, keycloak, tx } = crea(jest.fn())
    keycloak.enableUser.mockImplementation(async () => void ordine.push('keycloak'))
    tx.user.update.mockImplementation(async () => {
      ordine.push('db')
      return { ...utente, disabilitatoIl: null }
    })
    const risultato = await service.setEnabled(admin, utente.id, true)
    expect(ordine).toEqual(['keycloak', 'db'])
    expect(keycloak.enableUser).toHaveBeenCalledWith('kc-1')
    expect(tx.user.update).toHaveBeenCalledWith({
      where: { id: utente.id },
      data: { disabilitatoIl: null },
    })
    expect(tx.activityLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ action: 'UTENTE_RIABILITATO' }),
    })
    expect(risultato.disabilitatoIl).toBeNull()
  })

  it('riabilitare con Keycloak giu: nessuna scrittura nel DB, errore rilanciato', async () => {
    const { service, keycloak, tx } = crea(jest.fn())
    keycloak.enableUser.mockRejectedValue(new Error('KC giu'))
    await expect(service.setEnabled(admin, utente.id, true)).rejects.toThrow('KC giu')
    expect(tx.user.update).not.toHaveBeenCalled()
  })

  it('disabilitare revoca TUTTI i refresh token e alza l epoca di sessione, dopo il commit', async () => {
    const ordine: string[] = []
    const { service, redis, tx } = crea(jest.fn().mockResolvedValue(undefined))
    tx.activityLog.create.mockImplementation(async () => void ordine.push('commit'))
    redis.revokeAllRefreshTokens.mockImplementation(async () => void ordine.push('refresh'))
    redis.impostaEpocaSessione.mockImplementation(async () => void ordine.push('epoca'))
    await service.setEnabled(admin, utente.id, false)
    expect(redis.revokeAllRefreshTokens).toHaveBeenCalledWith(utente.id)
    expect(redis.impostaEpocaSessione).toHaveBeenCalledWith(utente.id)
    expect(ordine).toEqual(['commit', 'refresh', 'epoca'])
  })

  it('Redis giu dopo il commit: log con i soli id e rilancio', async () => {
    const { service, redis, logger } = crea(jest.fn().mockResolvedValue(undefined))
    redis.revokeAllRefreshTokens.mockRejectedValue(new Error('redis giu mario@esempio.it'))
    await expect(service.setEnabled(admin, utente.id, false)).rejects.toThrow('redis giu')
    expect(logger.error).toHaveBeenCalledTimes(1)
    expect(JSON.stringify(logger.error.mock.calls[0])).not.toContain('mario@esempio.it')
  })

  it('riabilitare non tocca le sessioni: i vecchi refresh token restano revocati', async () => {
    const { service, redis } = crea(jest.fn())
    await service.setEnabled(admin, utente.id, true)
    expect(redis.revokeAllRefreshTokens).not.toHaveBeenCalled()
  })

  it('riabilitazione con DB fallito dopo enableUser: log con i soli id e rilancio', async () => {
    const { service, tx, logger } = crea(jest.fn())
    tx.user.update.mockRejectedValue(
      Object.assign(new Error('valori della query'), { code: 'P2034' })
    )
    await expect(service.setEnabled(admin, utente.id, true)).rejects.toThrow('valori della query')
    const [messaggio, errore, contesto] = logger.error.mock.calls[0]
    expect(messaggio).toMatch(/riabilitato su Keycloak/)
    expect((errore as Error).message).not.toContain('valori della query')
    expect(contesto).toEqual({ userId: 'utente-1', tenantId: TENANT, keycloakId: 'kc-1' })
  })
})
