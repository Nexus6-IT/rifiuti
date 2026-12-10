import { EmailService } from './email.service'

const sendMail = jest.fn().mockResolvedValue({ messageId: 'm-1' })
const verify = jest.fn().mockResolvedValue(true)
jest.mock('nodemailer', () => ({
  createTransport: jest.fn(() => ({ sendMail, verify })),
}))

/** Interruttore globale `EMAIL_INVII_SOSPESI` (H5): solo il letterale `true` sospende ogni invio. */
describe('EmailService: EMAIL_INVII_SOSPESI', () => {
  const ambiente = { ...process.env }
  const logger: any = {
    setContext: jest.fn(),
    info: jest.fn(),
    debug: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  }
  const param = {
    to: 'mario.rossi@esempio.it',
    subject: 'Oggetto riservato',
    html: '<p>x</p>',
  }

  beforeEach(() => {
    jest.clearAllMocks()
    process.env = { ...ambiente, NODE_ENV: 'production' }
  })
  afterAll(() => {
    process.env = ambiente
  })

  function messaggiDelLog(): string {
    return JSON.stringify(Object.values(logger).flatMap((f: any) => f.mock?.calls ?? []))
  }

  it("con l'interruttore a 'true' sendEmail non chiama il transporter e non solleva", async () => {
    process.env.EMAIL_INVII_SOSPESI = 'true'
    const service = new EmailService(logger)
    await expect(service.sendEmail(param)).resolves.toBeUndefined()
    expect(sendMail).not.toHaveBeenCalled()
    expect(service.inviiSospesi).toBe(true)
  })

  it('anche la variante senzaDatiNeiLog e sospesa', async () => {
    process.env.EMAIL_INVII_SOSPESI = 'true'
    const service = new EmailService(logger)
    await expect(service.sendEmail({ ...param, senzaDatiNeiLog: true })).resolves.toBeUndefined()
    expect(sendMail).not.toHaveBeenCalled()
  })

  it('il log dice «invio sospeso» senza destinatario ne oggetto', async () => {
    process.env.EMAIL_INVII_SOSPESI = 'true'
    const service = new EmailService(logger)
    await service.sendEmail(param)
    await service.sendEmail({ ...param, senzaDatiNeiLog: true })
    const log = messaggiDelLog()
    expect(log).toMatch(/invio sospeso/i)
    expect(log).not.toContain('mario.rossi@esempio.it')
    expect(log).not.toContain('Oggetto riservato')
  })

  it.each([undefined, '', 'false', '1', 'TRUE', 'yes'])(
    "con EMAIL_INVII_SOSPESI=%p l'invio parte (solo il letterale 'true' sospende)",
    async valore => {
      if (valore === undefined) delete process.env.EMAIL_INVII_SOSPESI
      else process.env.EMAIL_INVII_SOSPESI = valore
      const service = new EmailService(logger)
      await service.sendEmail(param)
      expect(service.inviiSospesi).toBe(false)
      expect(sendMail).toHaveBeenCalledTimes(1)
    }
  )

  it("l'interruttore e letto a ogni invio: si spegne senza riavvio del servizio", async () => {
    process.env.EMAIL_INVII_SOSPESI = 'true'
    const service = new EmailService(logger)
    await service.sendEmail(param)
    process.env.EMAIL_INVII_SOSPESI = 'false'
    await service.sendEmail(param)
    expect(sendMail).toHaveBeenCalledTimes(1)
  })
})
