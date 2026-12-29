import { RisoluzioneTenantSdiService } from './risoluzione-tenant-sdi.service'

describe('RisoluzioneTenantSdiService', () => {
  function sistemaFinto(risultato: unknown, precedente: unknown = null) {
    const findUnique = jest.fn().mockResolvedValue(risultato)
    const findPrecedente = jest.fn().mockResolvedValue(precedente)
    const altro = jest.fn()
    // Qualunque altro accesso al client di sistema fa fallire il test.
    const sistema = new Proxy(
      {
        configurazioneSdi: { findUnique },
        tokenWebhookSdiPrecedente: { findUnique: findPrecedente },
      },
      {
        get: (t, k) => (k in t ? (t as never)[k] : altro),
      }
    )
    return { sistema: sistema as never, findUnique, findPrecedente, altro }
  }

  it('token sconosciuto -> null', async () => {
    const { sistema, findUnique } = sistemaFinto(null)
    await expect(
      new RisoluzioneTenantSdiService(sistema).daToken('a'.repeat(64))
    ).resolves.toBeNull()
    expect(findUnique).toHaveBeenCalledWith({
      where: { webhookTokenSha256: 'a'.repeat(64) },
      select: { tenantId: true, provider: true, ambiente: true },
    })
  })

  it('token noto -> azienda, provider e ambiente, con UNA sola query di sistema', async () => {
    const { sistema, findUnique, findPrecedente, altro } = sistemaFinto({
      tenantId: 't-1',
      provider: 'fake',
      ambiente: 'SANDBOX',
    })
    await expect(new RisoluzioneTenantSdiService(sistema).daToken('b'.repeat(64))).resolves.toEqual(
      {
        tenantId: 't-1',
        provider: 'fake',
        ambiente: 'SANDBOX',
        precedenteId: null,
      }
    )
    expect(findUnique).toHaveBeenCalledTimes(1)
    expect(findPrecedente).not.toHaveBeenCalled()
    expect(altro).not.toHaveBeenCalled()
  })

  it('token di prima di un cambio -> provider e ambiente di allora, senza leggere il segreto', async () => {
    const { sistema, findPrecedente } = sistemaFinto(null, {
      id: 'p-1',
      tenantId: 't-1',
      provider: 'fake',
      ambiente: 'PRODUZIONE',
    })
    await expect(new RisoluzioneTenantSdiService(sistema).daToken('c'.repeat(64))).resolves.toEqual(
      { tenantId: 't-1', provider: 'fake', ambiente: 'PRODUZIONE', precedenteId: 'p-1' }
    )
    expect(findPrecedente).toHaveBeenCalledWith({
      where: { tokenSha256: 'c'.repeat(64) },
      select: { id: true, tenantId: true, provider: true, ambiente: true },
    })
  })
})
