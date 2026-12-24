import { ConfigService } from '@nestjs/config'
import { StripeService } from './stripe.service'

/** Client Stripe finto al posto dell'SDK: nessuna chiamata di rete. */
function servizio(client: unknown): StripeService {
  const s = new StripeService({ get: () => undefined } as unknown as ConfigService)
  Object.defineProperty(s, 'stripe', { value: client })
  return s
}

describe('StripeService: presidi contro il doppio abbonamento', () => {
  it.each([
    ['active', { id: 'sub', status: 'active' }],
    ['trialing', { id: 'sub', status: 'trialing' }],
    ['past_due', { id: 'sub', status: 'past_due' }],
    ['unpaid', { id: 'sub', status: 'unpaid' }],
    ['paused', { id: 'sub', status: 'paused' }],
    ['incomplete', { id: 'sub', status: 'incomplete' }],
    ['canceled', null],
    ['incomplete_expired', null],
  ])('abbonamentoVivo: stato %s', async (status, atteso) => {
    const list = jest.fn().mockResolvedValue({ data: [{ id: 'sub', status }] })
    await expect(servizio({ subscriptions: { list } }).abbonamentoVivo('cus_1')).resolves.toEqual(
      atteso
    )
    expect(list).toHaveBeenCalledWith(
      expect.objectContaining({ customer: 'cus_1' }),
      expect.objectContaining({ timeout: 10_000 })
    )
  })

  it('abbonamentoVivo: nessun abbonamento → null', async () => {
    const list = jest.fn().mockResolvedValue({ data: [] })
    await expect(servizio({ subscriptions: { list } }).abbonamentoVivo('cus_1')).resolves.toEqual(
      null
    )
  })

  it('abbonamentoVivo: fra piu abbonamenti preferisce quello attivo', async () => {
    const list = jest.fn().mockResolvedValue({
      data: [
        { id: 'sub_scaduto', status: 'past_due' },
        { id: 'sub_attivo', status: 'active' },
      ],
    })
    await expect(
      servizio({ subscriptions: { list } }).abbonamentoVivo('cus_1')
    ).resolves.toMatchObject({ id: 'sub_attivo' })
  })

  it('abbonamentoVivo: past_due prima di incomplete; a parita di stato quello registrato', async () => {
    const cerca = (data: unknown[], registrato?: string) =>
      servizio({
        subscriptions: { list: jest.fn().mockResolvedValue({ data }) },
      }).abbonamentoVivo('cus_1', registrato)
    await expect(
      cerca([
        { id: 'a', status: 'incomplete' },
        { id: 'b', status: 'past_due' },
      ])
    ).resolves.toMatchObject({ id: 'b' })
    await expect(
      cerca(
        [
          { id: 'b', status: 'active' },
          { id: 'a', status: 'active' },
        ],
        'a'
      )
    ).resolves.toMatchObject({ id: 'a' })
  })

  it('scadiCheckoutAperti: scade ogni sessione aperta del cliente', async () => {
    const list = jest.fn().mockResolvedValue({ data: [{ id: 'cs_1' }, { id: 'cs_2' }] })
    const expire = jest.fn().mockResolvedValue({})
    await servizio({ checkout: { sessions: { list, expire } } }).scadiCheckoutAperti('cus_1')
    expect(list).toHaveBeenCalledWith(
      expect.objectContaining({ customer: 'cus_1', status: 'open' }),
      expect.objectContaining({ timeout: 10_000 })
    )
    expect(expire.mock.calls.map(c => c[0])).toEqual(['cs_1', 'cs_2'])
  })

  it('scadiCheckoutAperti: se una sessione non si chiude (pagata un attimo prima) l errore esce', async () => {
    const list = jest.fn().mockResolvedValue({ data: [{ id: 'cs_1' }] })
    const expire = jest.fn().mockRejectedValue(new Error('gia completata'))
    await expect(
      servizio({ checkout: { sessions: { list, expire } } }).scadiCheckoutAperti('cus_1')
    ).rejects.toThrow('gia completata')
  })
})
