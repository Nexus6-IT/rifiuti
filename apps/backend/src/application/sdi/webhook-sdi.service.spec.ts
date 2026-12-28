import { createHash } from 'node:crypto'
import * as Sentry from '@sentry/node'
import { WebhookSdiService } from './webhook-sdi.service'

jest.mock('@sentry/node', () => ({ captureMessage: jest.fn() }))
const captureMessage = Sentry.captureMessage as unknown as jest.Mock

describe('WebhookSdiService: evento «fattura ricevuta»', () => {
  let executeRaw: jest.Mock

  beforeEach(() => {
    captureMessage.mockClear()
    executeRaw = jest.fn().mockResolvedValue(1)
  })

  function ricevi(idEvento: string, idProvider = 'x', nomeFile = 'a.xml', ambiente = 'SANDBOX') {
    const servizio = new WebhookSdiService(
      { daToken: async () => ({ tenantId: 't', provider: 'fake', ambiente }) } as never,
      { moduliAttivi: async () => ['sdi'] } as never,
      { leggiSegretoWebhook: async () => 's' } as never,
      {
        trova: () => ({
          interpretaWebhook: () => ({
            tipo: 'FATTURA_RICEVUTA',
            idEvento,
            fattura: { idProvider, nomeFile },
          }),
        }),
      } as never,
      { $executeRaw: executeRaw } as never
    )
    return servizio.ricevi('fake', 'a'.repeat(43), {}, Buffer.from('{}'))
  }
  /** Valori passati alla INSERT: tenant, provider, id evento, corpo. */
  const inserito = () => {
    const [, tenantId, provider, idEvento, corpo] = executeRaw.mock.calls[0]
    return { tenantId, provider, idEvento, corpo: JSON.parse(corpo) }
  }
  const sha = (v: string) => `sha:${createHash('sha256').update(v, 'utf8').digest('hex')}`

  it('salva l’evento con il solo id e nome del file', async () => {
    await expect(ricevi('evt-1')).resolves.toEqual({ tipo: 'RICEVUTO' })
    expect(inserito()).toEqual({
      tenantId: 't',
      provider: 'fake',
      idEvento: 'SANDBOX:evt-1',
      corpo: {
        tipoEvento: 'FATTURA_RICEVUTA',
        idFatturaProvider: 'x',
        nomeFile: 'a.xml',
        ambiente: 'SANDBOX',
        canale: 'WEBHOOK',
      },
    })
  })

  it('l’ambiente della configurazione entra nel corpo e nella chiave', async () => {
    await ricevi('evt-1', 'x', 'a.xml', 'PRODUZIONE')
    expect(inserito().idEvento).toBe('PRODUZIONE:evt-1')
    expect(inserito().corpo.ambiente).toBe('PRODUZIONE')
  })

  it('id evento vuoto: rifiutato senza scritture', async () => {
    await expect(ricevi('  ')).resolves.toEqual({ tipo: 'NON_AUTENTICO' })
    expect(executeRaw).not.toHaveBeenCalled()
  })

  it.each([
    ['oltre 100 caratteri con l’ambiente', 'e'.repeat(93)],
    ['con un NUL', 'evt\u0000'],
    ['con un surrogato isolato', 'evt\ud800'],
  ])('id evento %s: SHA-256', async (_caso, idEvento) => {
    await ricevi(idEvento)
    expect(inserito().idEvento).toBe(sha(`SANDBOX:${idEvento}`))
  })

  it.each([
    ['con un NUL', 'x\u0000y'],
    ['con un surrogato isolato', 'x\udc00'],
    ['vuoto', ' '],
  ])(
    'id del provider %s: evento inserito già chiuso, senza il valore',
    async (_caso, idProvider) => {
      await expect(ricevi('evt-1', idProvider)).resolves.toEqual({ tipo: 'RICEVUTO' })

      const [sql, ...valori] = executeRaw.mock.calls[0]
      expect((sql as string[]).join('')).toContain('elaborato_il')
      expect(valori[2]).toBe(sha('SANDBOX:evt-1'))
      expect(JSON.parse(valori[3])).toEqual({
        tipoEvento: 'FATTURA_RICEVUTA',
        nomeFile: 'a.xml',
        ambiente: 'SANDBOX',
        canale: 'WEBHOOK',
      })
      expect(valori).toContain('SCARTATA:ID_PROVIDER_NON_VALIDO')
      expect(captureMessage).toHaveBeenCalledTimes(1)
    }
  )

  it('evento già chiuso consegnato di nuovo: nessuna seconda segnalazione', async () => {
    executeRaw.mockResolvedValue(0)
    await ricevi('evt-1', '')
    expect(captureMessage).not.toHaveBeenCalled()
  })

  it('nome del file con NUL e oltre 255 caratteri: ripulito prima di salvarlo', async () => {
    await ricevi('evt-1', 'x', `${'a'.repeat(300)}\u0000.xml`)
    const { nomeFile } = inserito().corpo
    expect(nomeFile).toHaveLength(255)
    expect(nomeFile).not.toContain('\u0000')
    expect(nomeFile.endsWith('.xml')).toBe(true)
  })
})
