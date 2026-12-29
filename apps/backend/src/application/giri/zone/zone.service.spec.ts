import { Prisma } from '@prisma/client'
import { ZoneService } from './zone.service'

const T = '5a5a5a5a-0000-4000-8000-00000000000a'
const dati = { nome: 'Nord', giorni: [1], codiciIstat: ['997001'], automezziIds: [] }
const vista = { id: 'z', nome: 'Nord' }

const unicita = (modelName: string) =>
  new Prisma.PrismaClientKnownRequestError('x', {
    code: 'P2002',
    clientVersion: '5',
    meta: { modelName },
  })

describe('ZoneService - violazioni di unicità', () => {
  const servizio = (...esiti: jest.Mock[]) => {
    const $transaction = jest.fn()
    for (const e of esiti) $transaction.mockImplementationOnce(e)
    return { $transaction, zone: new ZoneService({ $transaction } as any) }
  }
  const fallisce = (modello: string) => jest.fn().mockRejectedValue(unicita(modello))
  const riesce = (valore?: unknown) => jest.fn().mockResolvedValue(valore)

  it('comune preso e subito liberato da un altro: si riprova, non è un nome duplicato', async () => {
    const { zone, $transaction } = servizio(fallisce('ZonaGiroComune'), riesce(), riesce(vista))
    await expect(zone.crea(T, dati)).resolves.toBe(vista)
    expect($transaction).toHaveBeenCalledTimes(3)
  })

  it('una violazione che non è né nome né comune resta un guasto', async () => {
    const { zone, $transaction } = servizio(fallisce('ZonaGiroAutomezzo'))
    await expect(zone.crea(T, dati)).rejects.toMatchObject({ code: 'P2002' })
    expect($transaction).toHaveBeenCalledTimes(1)
  })
})
