import { ConflictException } from '@nestjs/common'
import { DichiaraDisservizioUseCase } from './dichiara-disservizio.use-case'

function crea(ultimi: Record<string, any> = {}, lockOccupato = false) {
  const inseriti: any[] = []
  const eventi: any = {
    ultimoPerServizio: jest.fn(async (s: string) => ultimi[s] ?? null),
    inserisci: jest.fn(async (e: any) => {
      inseriti.push(e)
      return { id: `ev-${inseriti.length}`, ...e }
    }),
  }
  const stato: any = {
    conLockValutazione: jest.fn(async (fn: () => Promise<unknown>) => (lockOccupato ? null : fn())),
    avvisaSeNonDisponibile: jest.fn(async () => undefined),
  }
  const disp: any = { scriviStato: jest.fn(async () => undefined) }
  return { uc: new DichiaraDisservizioUseCase(stato, eventi, disp), inseriti, stato, disp }
}

describe('DichiaraDisservizioUseCase', () => {
  it('scrive stato ed evento DICHIARAZIONE con l utente, e avvisa', async () => {
    const { uc, inseriti, disp, stato } = crea()
    const esiti = await uc.execute({
      servizi: ['FORMULARI'],
      stato: 'NON_DISPONIBILE',
      messaggio: ' Avviso\n ufficiale ',
      utenteId: 'su-1',
    })
    expect(disp.scriviStato).toHaveBeenCalledWith(
      'FORMULARI',
      'NON_DISPONIBILE',
      expect.any(Date),
      'SCONOSCIUTO'
    )
    expect(inseriti[0]).toMatchObject({
      servizio: 'FORMULARI',
      statoDa: 'SCONOSCIUTO',
      statoA: 'NON_DISPONIBILE',
      fonte: 'DICHIARAZIONE',
      dichiaratoDa: 'su-1',
      messaggioEnte: 'Avviso ufficiale',
    })
    expect(stato.avvisaSeNonDisponibile).toHaveBeenCalledTimes(1)
    expect(esiti[0].evento).not.toBeNull()
  })

  it('senza servizi vale per tutti e sei', async () => {
    const { uc, inseriti } = crea()
    await uc.execute({ stato: 'NON_DISPONIBILE', utenteId: 'u' })
    expect(inseriti).toHaveLength(6)
  })

  it('servizio gia in quello stato: nessuna transizione e nessun evento', async () => {
    const { uc, inseriti } = crea({ FORMULARI: { statoA: 'NON_DISPONIBILE' } })
    const esiti = await uc.execute({
      servizi: ['FORMULARI'],
      stato: 'NON_DISPONIBILE',
      utenteId: 'u',
    })
    expect(inseriti).toHaveLength(0)
    expect(esiti[0].evento).toBeNull()
  })

  it('dichiarare OPERATIVO non avvisa nessuno', async () => {
    const { uc, stato } = crea({ FORMULARI: { statoA: 'NON_DISPONIBILE' } })
    await uc.execute({ servizi: ['FORMULARI'], stato: 'OPERATIVO', utenteId: 'u' })
    // l'avviso e' filtrato dal servizio (solo NON_DISPONIBILE): qui si verifica che l'evento sia OPERATIVO
    expect(stato.avvisaSeNonDisponibile.mock.calls[0][0]).toMatchObject({ statoA: 'OPERATIVO' })
  })

  it('valutazione in corso: 409, nessuna scrittura', async () => {
    const { uc, inseriti } = crea({}, true)
    await expect(uc.execute({ stato: 'NON_DISPONIBILE', utenteId: 'u' })).rejects.toBeInstanceOf(
      ConflictException
    )
    expect(inseriti).toHaveLength(0)
  })

  it('Redis non risponde: l errore si propaga e non resta nessun evento', async () => {
    const { uc, inseriti, disp } = crea()
    disp.scriviStato.mockRejectedValueOnce(new Error('timeout'))
    await expect(
      uc.execute({ servizi: ['FORMULARI'], stato: 'NON_DISPONIBILE', utenteId: 'u' })
    ).rejects.toThrow('timeout')
    expect(inseriti).toHaveLength(0)
  })
})
