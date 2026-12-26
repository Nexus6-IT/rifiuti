import { WebhookSdiService } from './webhook-sdi.service'

describe('WebhookSdiService: evento «fattura ricevuta»', () => {
  it('risponde RICEVUTO senza scrivere eventi (la presa in carico non c’è ancora)', async () => {
    const executeRaw = jest.fn()
    const servizio = new WebhookSdiService(
      { daToken: async () => ({ tenantId: 't', provider: 'fake' }) } as never,
      { moduliAttivi: async () => ['sdi'] } as never,
      { leggiSegretoWebhook: async () => 's' } as never,
      {
        trova: () => ({
          interpretaWebhook: () => ({
            tipo: 'FATTURA_RICEVUTA',
            idEvento: 'evt-1',
            fattura: { idProvider: 'x', nomeFile: 'a.xml' },
          }),
        }),
      } as never,
      { $executeRaw: executeRaw } as never
    )
    await expect(servizio.ricevi('fake', 'a'.repeat(43), {}, Buffer.from('{}'))).resolves.toEqual({
      tipo: 'RICEVUTO',
    })
    expect(executeRaw).not.toHaveBeenCalled()
  })
})
