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
    ['active', true],
    ['trialing', true],
    ['past_due', true],
    ['unpaid', true],
    ['paused', true],
    ['incomplete', true],
    ['canceled', false],
    ['incomplete_expired', false],
  ])('haAbbonamentoVivo: stato %s → %s', async (status, atteso) => {
    const list = jest.fn().mockResolvedValue({ data: [{ id: 'sub', status }] })
    await expect(servizio({ subscriptions: { list } }).haAbbonamentoVivo('cus_1')).resolves.toBe(
      atteso
    )
    expect(list).toHaveBeenCalledWith(expect.objectContaining({ customer: 'cus_1' }))
  })

  it('haAbbonamentoVivo: nessun abbonamento → false', async () => {
    const list = jest.fn().mockResolvedValue({ data: [] })
    await expect(servizio({ subscriptions: { list } }).haAbbonamentoVivo('cus_1')).resolves.toBe(
      false
    )
  })

  it('scadiCheckoutAperti: scade ogni sessione aperta del cliente', async () => {
    const list = jest.fn().mockResolvedValue({ data: [{ id: 'cs_1' }, { id: 'cs_2' }] })
    const expire = jest.fn().mockResolvedValue({})
    await servizio({ checkout: { sessions: { list, expire } } }).scadiCheckoutAperti('cus_1')
    expect(list).toHaveBeenCalledWith(
      expect.objectContaining({ customer: 'cus_1', status: 'open' })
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
