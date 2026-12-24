/**
 * Ambiente SANDBOX: l'invio rende emesso il documento come in produzione, quindi una fattura vera non
 * deve partire per sbaglio. Senza conferma l'accodamento si ferma prima di leggere i documenti; una
 * riprova non cambia ambiente. Prova senza database.
 */
import { InvioSdiService } from './invio-sdi.service'

const T = 'aaaaaaaa-0000-4000-8000-000000000001'
const D = 'bbbbbbbb-0000-4000-8000-000000000002'
const U = 'cccccccc-0000-4000-8000-000000000003'

function banco(ambiente: 'SANDBOX' | 'PRODUZIONE', righe: unknown[][] = []) {
  const queryRaw = jest.fn()
  for (const r of righe) queryRaw.mockResolvedValueOnce(r)
  queryRaw.mockResolvedValue([])
  const xml = { xml: jest.fn() }
  const config = {
    leggiPerInvio: jest
      .fn()
      .mockResolvedValue({ provider: 'fake', ambiente, verificata: true, invioAttivo: true }),
  }
  const s = new InvioSdiService(
    { $queryRaw: queryRaw } as never,
    config as never,
    { trova: jest.fn() } as never,
    xml as never
  )
  return { s, queryRaw, xml }
}

const DOCUMENTO = {
  id: D,
  stato: 'DEFINITIVO',
  tipoDocumento: 'TD01',
  formato: 'FPR12',
  dataDocumento: '2026-01-10',
  emessoIl: new Date('2026-01-11T10:00:00Z'),
  canaleEmissione: 'SDI',
  haTrasmissione: true,
  viva: false,
}

describe('InvioSdiService: ambiente SANDBOX', () => {
  const invii = process.env.SDI_INVII_ATTIVI
  beforeEach(() => (process.env.SDI_INVII_ATTIVI = 'true'))
  afterAll(() => {
    if (invii === undefined) delete process.env.SDI_INVII_ATTIVI
    else process.env.SDI_INVII_ATTIVI = invii
  })

  it('senza conferma: 409 AMBIENTE_SANDBOX, nessun documento letto ne emesso', async () => {
    const { s, queryRaw, xml } = banco('SANDBOX')
    await expect(s.accoda(T, U, { ids: [D] })).rejects.toMatchObject({
      status: 409,
      response: { error: 'AMBIENTE_SANDBOX' },
    })
    expect(queryRaw).not.toHaveBeenCalled()
    expect(xml.xml).not.toHaveBeenCalled()
  })

  it('con la conferma prosegue', async () => {
    const { s } = banco('SANDBOX')
    await expect(s.accoda(T, U, { ids: [D], confermaSandbox: true })).resolves.toEqual({
      accodate: [],
      saltate: [{ documentoId: D, motivo: 'NON_TROVATO' }],
    })
  })

  it('in PRODUZIONE la conferma non serve', async () => {
    const { s } = banco('PRODUZIONE')
    await expect(s.accoda(T, U, { ids: [D] })).resolves.toMatchObject({ accodate: [] })
  })

  it.each(['SANDBOX', 'PRODUZIONE'] as const)(
    'riprova in %s di un invio fallito nell altro ambiente: 409 AMBIENTE_CAMBIATO',
    async ambiente => {
      const { s, xml } = banco(ambiente, [
        [DOCUMENTO],
        [{ ambiente: ambiente === 'SANDBOX' ? 'PRODUZIONE' : 'SANDBOX' }],
      ])
      await expect(s.riprova(T, U, D)).rejects.toMatchObject({
        status: 409,
        response: { error: 'AMBIENTE_CAMBIATO' },
      })
      expect(xml.xml).not.toHaveBeenCalled()
    }
  )
})
