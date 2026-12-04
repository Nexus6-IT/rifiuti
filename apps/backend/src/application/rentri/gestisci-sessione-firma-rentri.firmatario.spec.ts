import { FIR } from '../../domain/fir/aggregates/fir.aggregate'
import { GestisciSessioneFirmaRentriUseCase } from './gestisci-sessione-firma-rentri.use-case'
import { SessioniFirmaRentriInMemoria } from './sessioni-firma-rentri.in-memoria'

/** C1: il banner dice CHI deve confermare sul telefono, mai il codice della credenziale. */
describe('GestisciSessioneFirmaRentriUseCase - firmatario (C1)', () => {
  const TENANT = 'tenant-gs-c1'

  async function ambiente(credenzialePersonaId: string | null, conServizio = true) {
    const fir = FIR.create({
      produttoreId: 'p',
      trasportatoreId: 't',
      destinatarioId: 'd',
      tenantId: TENANT,
      rifiuto: { cerCode: '150101', quantita: 10 },
    })
    fir.emetti('FIR-GS-C1-000001', { firmatario: 'X', timestamp: new Date(), certificato: 'c' })
    fir.markRENTRISynced('BCDFGH00050ZH')
    fir.applyRentriStato('FirmaAccettazione')
    const sessioni = new SessioniFirmaRentriInMemoria()
    const logger: any = { setContext: jest.fn(), info: jest.fn(), debug: jest.fn() }
    const firmatario = jest.fn(async (_t: string, id: string | null) =>
      id
        ? { origine: 'PERSONA' as const, nome: 'Mario Rossi' }
        : { origine: 'AZIENDA' as const, nome: null }
    )
    const useCase = new GestisciSessioneFirmaRentriUseCase(
      { findById: jest.fn().mockResolvedValue(fir) } as any,
      sessioni,
      {} as any,
      logger,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      conServizio ? { firmatario } : undefined
    )
    const s = await sessioni.prenota({
      tenantId: TENANT,
      firId: fir.id,
      tipoOperazione: 'ACCETTAZIONE',
      scadenza: new Date(Date.now() + 120_000),
      credentialsId: credenzialePersonaId ? 'PERS00001' : 'AZIENDA01',
      credenzialePersonaId,
    })
    await sessioni.completaAvvio(TENANT, s.id, {
      handle: 'h-1',
      tokenAcquisizione: 't',
      digestToSign: 'd',
      scadenza: new Date(Date.now() + 120_000),
    })
    return { useCase, firId: fir.id, firmatario }
  }

  it('sessione di una persona: banner con il nome della persona', async () => {
    const { useCase, firId } = await ambiente('cred-1')
    const v = await useCase.inAttesa(firId, TENANT)
    expect(v?.firmatario).toEqual({ origine: 'PERSONA', nome: 'Mario Rossi' })
  })

  it("sessione dell'azienda (o precedente a C1): origine AZIENDA, senza nome", async () => {
    const { useCase, firId } = await ambiente(null)
    const v = await useCase.inAttesa(firId, TENANT)
    expect(v?.firmatario).toEqual({ origine: 'AZIENDA', nome: null })
  })

  it('senza il servizio delle credenziali la vista resta quella di prima', async () => {
    const { useCase, firId } = await ambiente('cred-1', false)
    const v = await useCase.inAttesa(firId, TENANT)
    expect(v).not.toHaveProperty('firmatario')
    expect(JSON.stringify(v)).not.toContain('PERS00001')
  })
})
