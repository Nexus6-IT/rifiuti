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
    const prisma: any = {
      user: { findUnique: jest.fn().mockResolvedValue(utente) },
      $transaction: jest.fn(async (fn: any) => await fn({})),
    }
    const keycloak: any = { disableUser: jest.fn().mockResolvedValue(undefined) }
    const logger: any = {
      setContext: jest.fn(),
      info: jest.fn(),
      warn: jest.fn(),
      error: jest.fn(),
    }
    const service = new UserAdminService(
      prisma,
      prisma,
      keycloak,
      logger,
      {} as any,
      {
        revocaPerUtente: revoca,
      } as any
    )
    return { service, keycloak, logger }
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
})
