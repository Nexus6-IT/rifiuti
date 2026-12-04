import { eventoDaEsitoFirma } from './evento-da-esito-firma'
import { registraEventoFirRentri } from './registra-evento-fir-rentri'

const logger: any = { error: jest.fn() }
const base: any = {
  tenantId: 't',
  firId: 'f',
  operazione: 'FirmaPartenza',
  transazioneId: null,
  utenteId: 'u',
}

describe('storico delle firme: credenziale personale (C1)', () => {
  it('la firma con credenziale personale porta origine e id persona nel payload', async () => {
    const registra = jest.fn().mockResolvedValue({})
    const firma = {
      esito: 'COMPLETATA' as const,
      statoFormulario: 'Accettato' as any,
      credenziale: { origine: 'PERSONA' as const, credenzialePersonaId: 'cred-1' },
    }

    await registraEventoFirRentri({ registra } as any, logger, {
      ...base,
      payload: null,
      ...eventoDaEsitoFirma(firma),
    })

    expect(registra.mock.calls[0][0].payload).toEqual({
      origineCredenziale: 'PERSONA',
      credenzialePersonaId: 'cred-1',
    })
    expect(registra.mock.calls[0][0]).not.toHaveProperty('credenziale')
  })

  it('un payload di dominio esistente resta e riceve i due campi', async () => {
    const registra = jest.fn().mockResolvedValue({})

    await registraEventoFirRentri({ registra } as any, logger, {
      ...base,
      payload: { testoSha256: 'abc' },
      ...eventoDaEsitoFirma({
        esito: 'IN_ATTESA',
        handle: 'h',
        scadenzaAutorizzazione: new Date(),
        credenziale: { origine: 'PERSONA', credenzialePersonaId: 'cred-2' },
      }),
    })

    expect(registra.mock.calls[0][0].payload).toEqual({
      testoSha256: 'abc',
      origineCredenziale: 'PERSONA',
      credenzialePersonaId: 'cred-2',
    })
  })

  it("credenziale dell'azienda: l'evento e il payload restano invariati", async () => {
    const registra = jest.fn().mockResolvedValue({})

    await registraEventoFirRentri({ registra } as any, logger, {
      ...base,
      payload: null,
      ...eventoDaEsitoFirma({ esito: 'COMPLETATA', statoFormulario: 'Accettato' as any }),
    })

    expect(registra.mock.calls[0][0].payload).toBeNull()
  })
})
