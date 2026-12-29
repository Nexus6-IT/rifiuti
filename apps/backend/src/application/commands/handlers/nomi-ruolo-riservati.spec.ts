import { BadRequestException } from '@nestjs/common'
import { CreateCustomRoleCommandHandler } from './create-custom-role.handler'
import { UpdateCustomRoleCommandHandler } from './update-custom-role.handler'

/**
 * SUPER_ADMIN e' il ruolo di piattaforma: un ruolo personalizzato con lo stesso nome, creato dall'amministratore di
 * un'azienda, negli elenchi e nell'audit si confonderebbe con quello vero.
 */
describe('Ruoli personalizzati: SUPER_ADMIN e nomi di sistema riservati', () => {
  const RISERVATI = ['SUPER_ADMIN', 'super_admin', ' SUPER_ADMIN ', 'ADMIN']
  const esistente = { id: 'r-1', tenantId: 't-1', name: 'MAGAZZINO', isSystemRole: false }

  function crea() {
    const repo: any = {
      findByName: jest.fn().mockResolvedValue(null),
      findById: jest.fn().mockResolvedValue(esistente),
      save: jest.fn(async (r: unknown) => r),
    }
    const cache: any = { invalidateTenant: jest.fn() }
    const pubSub: any = { publishTenantInvalidation: jest.fn(), publishRoleInvalidation: jest.fn() }
    return {
      repo,
      creazione: new CreateCustomRoleCommandHandler(repo, cache, pubSub),
      modifica: new UpdateCustomRoleCommandHandler(repo, cache, pubSub),
    }
  }

  it.each(RISERVATI)('creazione con nome %p: 400, nulla salvato', async name => {
    const { creazione, repo } = crea()
    await expect(
      creazione.execute({
        name,
        description: 'x',
        tenantId: 't-1',
        createdBy: 'u-1',
        permissions: ['fir:read:all'],
      } as any)
    ).rejects.toThrow(/system role names/)
    expect(repo.save).not.toHaveBeenCalled()
  })

  it.each(RISERVATI)('rinomina in %p: 400, nulla salvato', async name => {
    const { modifica, repo } = crea()
    const esito = modifica.execute({ roleId: 'r-1', tenantId: 't-1', name } as any)
    await expect(esito).rejects.toBeInstanceOf(BadRequestException)
    await expect(esito).rejects.toThrow(/system role names/)
    expect(repo.save).not.toHaveBeenCalled()
  })
})
