/**
 * MembershipController — switch di azienda.
 *
 * Il refresh token emesso dallo switch porta l'azienda scelta e va registrato come quelli del
 * login: senza registrazione `POST /auth/refresh` lo rifiuta come revocato, e se il frontend
 * usasse ancora quello del login il refresh riporterebbe l'utente sull'azienda primaria.
 */

import { MembershipController } from './membership.controller'

describe('MembershipController.switchTenant', () => {
  const utente = {
    id: 'user-1',
    email: 'c@studio.it',
    tenantId: 'tenant-studio',
    role: 'ADMIN',
    permissions: [],
  }

  it('registra il refresh token dello switch (7 giorni) e restituisce i token', async () => {
    const tokens = {
      accessToken: 'a',
      refreshToken: 'r-switch',
      expiresIn: 900,
      tenantId: 'tenant-cliente',
    }
    const membership = { switchTenant: jest.fn().mockResolvedValue(tokens) }
    const ordine: string[] = []
    const redis = {
      revokeAllRefreshTokens: jest.fn(async () => void ordine.push('revoca')),
      storeRefreshToken: jest.fn(async () => void ordine.push('registra')),
      leggiEpocaSessione: jest.fn().mockResolvedValue(null),
    }
    const controller = new MembershipController(membership as any, redis as any, {} as any)

    await expect(
      controller.switchTenant(utente, { tenantId: 'tenant-cliente' }, { user: utente } as any)
    ).resolves.toEqual(tokens)

    expect(membership.switchTenant).toHaveBeenCalledWith(utente, 'tenant-cliente')
    expect(redis.storeRefreshToken).toHaveBeenCalledWith('user-1', 'r-switch', 7 * 24 * 60 * 60)
    // I refresh token precedenti (login, switch di prima) non devono più rinnovare la sessione
    // su un'altra azienda: si revocano, poi si registra solo quello nuovo.
    expect(redis.revokeAllRefreshTokens).toHaveBeenCalledWith('user-1')
    expect(ordine).toEqual(['revoca', 'registra'])
  })

  it('se lo switch è rifiutato non registra nulla', async () => {
    const membership = { switchTenant: jest.fn().mockRejectedValue(new Error('403')) }
    const redis = { storeRefreshToken: jest.fn(), revokeAllRefreshTokens: jest.fn() }
    const controller = new MembershipController(membership as any, redis as any, {} as any)

    await expect(
      controller.switchTenant(utente, { tenantId: 'x' }, { user: utente } as any)
    ).rejects.toThrow('403')
    expect(redis.storeRefreshToken).not.toHaveBeenCalled()
    expect(redis.revokeAllRefreshTokens).not.toHaveBeenCalled()
  })

  it('durante un impersonificazione non registra e non revoca i refresh token dell utente vero', async () => {
    const tokens = { accessToken: 'a', expiresIn: 900, tenantId: 'tenant-cliente' }
    const membership = { switchTenant: jest.fn().mockResolvedValue(tokens) }
    const redis = {
      storeRefreshToken: jest.fn(),
      revokeAllRefreshTokens: jest.fn(),
      leggiEpocaSessione: jest.fn().mockResolvedValue(null),
    }
    const controller = new MembershipController(membership as any, redis as any, {} as any)

    await expect(
      controller.switchTenant(
        { ...utente, impersonatorId: 'super-1' },
        { tenantId: 'tenant-cliente' },
        { user: utente } as any
      )
    ).resolves.toEqual(tokens)
    expect(redis.revokeAllRefreshTokens).not.toHaveBeenCalled()
    expect(redis.storeRefreshToken).not.toHaveBeenCalled()
  })

  it('un accesso piu recente durante lo switch: 401, la sessione nuova non si tocca', async () => {
    const tokens = { accessToken: 'a', refreshToken: 'r', expiresIn: 900, tenantId: 't' }
    const membership = { switchTenant: jest.fn().mockResolvedValue(tokens) }
    const redis = {
      storeRefreshToken: jest.fn(),
      revokeAllRefreshTokens: jest.fn(),
      leggiEpocaSessione: jest.fn().mockResolvedValue(1000.5),
    }
    const controller = new MembershipController(membership as any, redis as any, {} as any)

    await expect(
      controller.switchTenant({ ...utente, emessoIl: 1000.4 }, { tenantId: 't' }, {
        user: utente,
      } as any)
    ).rejects.toMatchObject({ status: 401 })
    expect(redis.revokeAllRefreshTokens).not.toHaveBeenCalled()
    expect(redis.storeRefreshToken).not.toHaveBeenCalled()
    // L'epoca si legge DOPO l'emissione: un accesso ancora successivo supera i token appena nati.
    expect(membership.switchTenant.mock.invocationCallOrder[0]).toBeLessThan(
      redis.leggiEpocaSessione.mock.invocationCallOrder[0]
    )

    await expect(
      controller.switchTenant({ ...utente, emessoIl: 1000.5 }, { tenantId: 't' }, {
        user: utente,
      } as any)
    ).resolves.toEqual(tokens)
  })
})

/**
 * `@CurrentUser()` porta l'azienda su cui la richiesta OPERA: dopo uno switch e' quella del token. Per
 * uscire da un'azienda (anche revocata) l'accesso va misurato dall'azienda di CASA.
 */
describe('MembershipController: dopo uno switch si parte sempre dall azienda di casa', () => {
  const CASA = 'tenant-studio'
  const SCELTA = 'tenant-cliente'
  const effettivo = {
    id: 'user-1',
    email: 'c@studio.it',
    tenantId: SCELTA,
    role: 'ADMIN',
    permissions: [],
  }
  const req = { tenantId: SCELTA, user: { ...effettivo, tenantId: CASA } } as any
  const redis = {
    storeRefreshToken: jest.fn(),
    revokeAllRefreshTokens: jest.fn(),
    leggiEpocaSessione: jest.fn().mockResolvedValue(null),
  }

  it('switch: accesso verificato dall azienda di casa, non da quella del token', async () => {
    const membership = { switchTenant: jest.fn().mockResolvedValue({ accessToken: 'a' }) }
    const controller = new MembershipController(membership as any, redis as any, {} as any)
    await controller.switchTenant(effettivo, { tenantId: CASA }, req)
    expect(membership.switchTenant).toHaveBeenCalledWith({ ...effettivo, tenantId: CASA }, CASA)
  })

  it('elenco: parte dall azienda di casa e indica come corrente quella scelta', async () => {
    const membership = { listTenants: jest.fn().mockResolvedValue({ tenants: [] }) }
    const controller = new MembershipController(membership as any, redis as any, {} as any)
    await controller.listTenants(effettivo, req)
    expect(membership.listTenants).toHaveBeenCalledWith({ ...effettivo, tenantId: CASA }, SCELTA)
  })
})

describe('MembershipController.getCompany: ruolo nell azienda attiva', () => {
  const azienda = { id: 'tenant-cliente', ragioneSociale: 'Cliente', partitaIva: '1' }
  const chiama = async (user: object, tenantId: string | undefined, accesso: string | null) => {
    const membership = { getActiveCompany: jest.fn(async (id: any) => (id ? azienda : null)) }
    const ruoli = { accesso: jest.fn().mockResolvedValue(accesso) }
    const controller = new MembershipController(membership as any, {} as any, ruoli as any)
    return { esito: await controller.getCompany({ tenantId, user } as any), ruoli }
  }
  const utente = { id: 'user-1', role: 'VIEWER', tenantId: 'tenant-studio' }

  it('presso un cliente: il ruolo dato dal cliente, non quello di casa', async () => {
    const { esito, ruoli } = await chiama(utente, 'tenant-cliente', 'OPERATOR')
    expect(esito).toEqual({ ...azienda, ruolo: 'OPERATOR' })
    expect(ruoli.accesso).toHaveBeenCalledWith(utente, 'tenant-cliente')
  })

  it('nell azienda di casa: il ruolo dell utente cosi com e, come fa RolesGuard', async () => {
    const autista = { ...utente, role: 'AUTISTA' }
    const { esito, ruoli } = await chiama(autista, 'tenant-studio', null)
    expect(esito).toEqual({ ...azienda, ruolo: 'AUTISTA' })
    expect(ruoli.accesso).not.toHaveBeenCalled()
  })

  it('senza legami con l azienda: nessun ruolo', async () => {
    const { esito } = await chiama(utente, 'tenant-cliente', null)
    expect(esito).toEqual({ ...azienda, ruolo: null })
  })

  it('SUPER_ADMIN senza azienda scelta: null come prima', async () => {
    const { esito } = await chiama({ id: 's', role: 'SUPER_ADMIN' }, undefined, 'SUPER_ADMIN')
    expect(esito).toBeNull()
  })
})
