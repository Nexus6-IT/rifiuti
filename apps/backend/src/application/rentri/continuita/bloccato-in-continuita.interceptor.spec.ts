import {
  CallHandler,
  ConflictException,
  ExecutionContext,
  ServiceUnavailableException,
} from '@nestjs/common'
import { Reflector } from '@nestjs/core'
import { firstValueFrom, of } from 'rxjs'
import { BloccatoInContinuita } from './bloccato-in-continuita.decorator'
import { BloccatoInContinuitaInterceptor } from './bloccato-in-continuita.interceptor'

const TENANT = '11111111-1111-4111-8111-111111111111'

class Bloccata {
  @BloccatoInContinuita()
  bloccato() {}
  libero() {}
  @BloccatoInContinuita('Usa la procedura X.')
  conIstruzioni() {}
}

@BloccatoInContinuita()
class TuttaBloccata {
  metodo() {}
}

function contesto(
  classe: new () => unknown,
  metodo: string,
  req: Record<string, unknown>
): ExecutionContext {
  const proto = (classe as { prototype: Record<string, () => void> }).prototype
  return {
    getType: () => 'http',
    getHandler: () => proto[metodo],
    getClass: () => classe,
    switchToHttp: () => ({ getRequest: () => req }),
  } as unknown as ExecutionContext
}

describe('BloccatoInContinuitaInterceptor', () => {
  let servizio: { perTenant: jest.Mock }
  let interceptor: BloccatoInContinuitaInterceptor
  const next: CallHandler = { handle: () => of('ok') }
  const req = { user: { id: 'u', tenantId: TENANT, role: 'ADMIN' }, tenantId: TENANT }

  beforeEach(() => {
    servizio = { perTenant: jest.fn().mockResolvedValue(null) }
    interceptor = new BloccatoInContinuitaInterceptor(new Reflector(), servizio as never)
  })

  const esegui = (classe: new () => unknown, metodo: string, r: Record<string, unknown> = req) =>
    firstValueFrom(interceptor.intercept(contesto(classe, metodo, r), next))

  it('una rotta senza decoratore passa e non legge nulla', async () => {
    servizio.perTenant.mockResolvedValue({ id: 'p' })
    await expect(esegui(Bloccata, 'libero')).resolves.toBe('ok')
    expect(servizio.perTenant).not.toHaveBeenCalled()
  })

  it('rotta decorata, nessun periodo aperto: passa', async () => {
    await expect(esegui(Bloccata, 'bloccato')).resolves.toBe('ok')
    expect(servizio.perTenant).toHaveBeenCalledWith(TENANT)
  })

  it('rotta decorata in continuita: 409 RENTRI_IN_CONTINUITA con il messaggio che dice cosa fare', async () => {
    servizio.perTenant.mockResolvedValue({ id: 'p', apertoIl: new Date() })
    const err: any = await esegui(Bloccata, 'bloccato').catch((e: any) => e)
    expect(err).toBeInstanceOf(ConflictException)
    const corpo = err.getResponse()
    expect(corpo.error).toBe('RENTRI_IN_CONTINUITA')
    expect(corpo.message).toMatch(/continuità/i)
    expect(corpo.message).toMatch(/FIR cartaceo/i)
    expect(corpo.message).toMatch(/amministratore/i)
  })

  it('il decoratore puo portare un messaggio specifico', async () => {
    servizio.perTenant.mockResolvedValue({ id: 'p' })
    const err: any = await esegui(Bloccata, 'conIstruzioni').catch((e: any) => e)
    expect(err.getResponse().message).toContain('Usa la procedura X.')
  })

  it('il decoratore sulla classe vale per tutti i metodi', async () => {
    servizio.perTenant.mockResolvedValue({ id: 'p' })
    await expect(esegui(TuttaBloccata, 'metodo')).rejects.toBeInstanceOf(ConflictException)
  })

  it('usa l azienda selezionata (req.tenantId), non quella primaria del token', async () => {
    const altra = '99999999-9999-4999-8999-999999999999'
    await esegui(Bloccata, 'bloccato', { ...req, tenantId: altra })
    expect(servizio.perTenant).toHaveBeenCalledWith(altra)
  })

  it('senza azienda (SUPER_ADMIN globale) o senza utente passa: ci pensano i guard', async () => {
    await expect(
      esegui(Bloccata, 'bloccato', { user: { id: 'u', role: 'SUPER_ADMIN' } })
    ).resolves.toBe('ok')
    await expect(esegui(Bloccata, 'bloccato', { tenantId: TENANT })).resolves.toBe('ok')
    expect(servizio.perTenant).not.toHaveBeenCalled()
  })

  it('se il database non risponde: 503, mai via libera', async () => {
    servizio.perTenant.mockRejectedValue(new Error('db giu'))
    await expect(esegui(Bloccata, 'bloccato')).rejects.toBeInstanceOf(ServiceUnavailableException)
  })

  it('un contesto non http passa', async () => {
    const ctx = { ...contesto(Bloccata, 'bloccato', req), getType: () => 'rpc' } as ExecutionContext
    await expect(firstValueFrom(interceptor.intercept(ctx, next))).resolves.toBe('ok')
  })
})
