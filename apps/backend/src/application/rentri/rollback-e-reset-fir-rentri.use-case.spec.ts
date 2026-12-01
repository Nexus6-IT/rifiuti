import { DestinatariSuccessiviInMemoria } from './destinatari-successivi.in-memoria'
import { FIR } from '../../domain/fir/aggregates/fir.aggregate'
import { RollbackEResetFirRentriUseCase } from './rollback-e-reset-fir-rentri.use-case'
import { EventiFirRentriInMemoria } from './eventi-fir-rentri.in-memoria'
import { SessioniFirmaRentriInMemoria } from './sessioni-firma-rentri.in-memoria'

/**
 * FIR in viaggio P1, T3 — rollback e reset: guardia `/azioni`, esito dell'ente, stato RILETTO,
 * sessione chiusa solo a operazione riuscita.
 */
describe('RollbackEResetFirRentriUseCase', () => {
  const TENANT = 'tenant-rr-1'
  const NUMERO_FIR = 'BCDFGH00030ZH'

  function creaFir(): FIR {
    const fir = FIR.create({
      produttoreId: 'p',
      trasportatoreId: 't',
      destinatarioId: 'd',
      tenantId: TENANT,
      rifiuto: { cerCode: '150101', quantita: 10 },
    })
    fir.emetti('FIR-RR-000001', { firmatario: 'X', timestamp: new Date(), certificato: 'c' })
    fir.markRENTRISynced(NUMERO_FIR)
    return fir
  }

  async function ambiente(azioni: string[] = ['Reset', 'RollbackFirma']) {
    const fir = creaFir()
    const sessioni = new SessioniFirmaRentriInMemoria()
    const eventi = new EventiFirRentriInMemoria()
    const apply = jest.spyOn(fir, 'applyRentriStato')
    const firRepository = {
      findById: jest.fn().mockResolvedValue(fir),
      save: jest.fn().mockResolvedValue(undefined),
    }
    const getAzioni = {
      execute: jest.fn().mockResolvedValue({ azioni: azioni.map(operazione => ({ operazione })) }),
    }
    const client = {
      resetStato: jest.fn().mockResolvedValue({ errore: false, validazione: [] }),
      rollbackFirma: jest.fn().mockResolvedValue({ errore: false, validazione: [] }),
      leggiStato: jest.fn().mockResolvedValue({
        versione: 3,
        stato_formulario: 'FirmaProduttoreTrasportatoreIniziale',
      }),
    }
    const logger: any = {
      setContext: jest.fn(),
      info: jest.fn(),
      debug: jest.fn(),
      warn: jest.fn(),
    }
    const useCase = new RollbackEResetFirRentriUseCase(
      firRepository as any,
      getAzioni as any,
      client as any,
      sessioni,
      logger,
      eventi
    )
    const sessione = await sessioni.apriInAttesa({
      tenantId: TENANT,
      firId: 'fir-1',
      tipoOperazione: 'ACCETTAZIONE',
      handle: 'h',
      tokenAcquisizione: 't',
      digestToSign: 'd',
      scadenza: new Date(Date.now() + 60_000),
    })
    return { useCase, client, firRepository, getAzioni, sessioni, sessione, apply, eventi }
  }

  const comando = (operazione: 'Reset' | 'RollbackFirma') => ({
    firId: 'fir-1',
    tenantId: TENANT,
    operazione,
    utenteId: 'u1',
  })

  it('Reset: chiama l ente, rilegge lo stato, lo applica e annulla la sessione aperta', async () => {
    const { useCase, client, firRepository, sessioni, sessione, apply } = await ambiente()

    const r = await useCase.execute(comando('Reset'))

    expect(r).toEqual({
      operazione: 'Reset',
      statoFormulario: 'FirmaProduttoreTrasportatoreIniziale',
      sessioneAnnullataId: sessione.id,
    })
    expect(client.resetStato).toHaveBeenCalledWith(TENANT, NUMERO_FIR)
    expect(client.rollbackFirma).not.toHaveBeenCalled()
    expect(apply).toHaveBeenCalledWith('FirmaProduttoreTrasportatoreIniziale', undefined)
    expect(firRepository.save).toHaveBeenCalledTimes(1)
    expect(sessioni.righe[0].stato).toBe('ANNULLATA')
  })

  it('Reset riuscito: evento ACCETTATA nello storico, con utente e stato dopo', async () => {
    const { useCase, eventi } = await ambiente()
    await useCase.execute(comando('Reset'))
    expect(eventi.righe).toHaveLength(1)
    expect(eventi.righe[0]).toMatchObject({
      tenantId: TENANT,
      firId: 'fir-1',
      operazione: 'Reset',
      esito: 'ACCETTATA',
      statoFormularioDopo: 'FirmaProduttoreTrasportatoreIniziale',
      utenteId: 'u1',
    })
  })

  it('rifiuto dell ente: evento RIFIUTATA, errore leggibile', async () => {
    const { useCase, client, eventi } = await ambiente()
    client.rollbackFirma.mockResolvedValueOnce({ errore: true, validazione: [{ campo: 'x' }] })
    await expect(useCase.execute(comando('RollbackFirma'))).rejects.toMatchObject({
      metadata: { rule: 'ROLLBACK_FIRMA_RIFIUTATO' },
    })
    expect(eventi.righe).toHaveLength(1)
    expect(eventi.righe[0]).toMatchObject({ operazione: 'RollbackFirma', esito: 'RIFIUTATA' })
  })

  it("operazione non disponibile: nessun evento (non e' partito nulla verso l'ente)", async () => {
    const { useCase, eventi } = await ambiente(['Accettazione'])
    await expect(useCase.execute(comando('Reset'))).rejects.toBeDefined()
    expect(eventi.righe).toHaveLength(0)
  })

  it('RollbackFirma: usa rollback-firma e non reset', async () => {
    const { useCase, client } = await ambiente()
    const r = await useCase.execute(comando('RollbackFirma'))
    expect(r.operazione).toBe('RollbackFirma')
    expect(client.rollbackFirma).toHaveBeenCalledWith(TENANT, NUMERO_FIR)
    expect(client.resetStato).not.toHaveBeenCalled()
  })

  it('operazione assente da /azioni: 409 OPERAZIONE_NON_DISPONIBILE e NESSUNA chiamata all ente', async () => {
    const { useCase, client, firRepository, sessioni } = await ambiente(['Accettazione'])

    await expect(useCase.execute(comando('Reset'))).rejects.toMatchObject({
      metadata: { rule: 'OPERAZIONE_NON_DISPONIBILE' },
    })
    expect(client.resetStato).not.toHaveBeenCalled()
    expect(client.leggiStato).not.toHaveBeenCalled()
    expect(firRepository.save).not.toHaveBeenCalled()
    expect(sessioni.righe[0].stato).toBe('IN_ATTESA')
  })

  it('l ente rifiuta: errore leggibile, stato locale e sessione invariati', async () => {
    const { useCase, client, firRepository, sessioni, apply } = await ambiente()
    client.rollbackFirma.mockResolvedValue({ errore: true, validazione: ['troppo tardi'] })

    await expect(useCase.execute(comando('RollbackFirma'))).rejects.toMatchObject({
      metadata: { rule: 'ROLLBACK_FIRMA_RIFIUTATO' },
    })
    expect(client.leggiStato).not.toHaveBeenCalled()
    expect(apply).not.toHaveBeenCalled()
    expect(firRepository.save).not.toHaveBeenCalled()
    expect(sessioni.righe[0].stato).toBe('IN_ATTESA')
  })

  it('FIR di un altro tenant: UNAUTHORIZED prima di qualunque chiamata', async () => {
    const { useCase, getAzioni, client } = await ambiente()
    await expect(useCase.execute({ ...comando('Reset'), tenantId: 'altro' })).rejects.toMatchObject(
      {
        code: 'UNAUTHORIZED',
      }
    )
    expect(getAzioni.execute).not.toHaveBeenCalled()
    expect(client.resetStato).not.toHaveBeenCalled()
  })

  describe('destinatari successivi (FIR in viaggio P8): il reset annulla solo il nostro in attesa di firma', () => {
    async function conDestinatari(eventiPrima: Array<[string, 'ACCETTATA' | 'RIFIUTATA']>) {
      const fir = creaFir()
      const eventi = new EventiFirRentriInMemoria()
      const destinatari = new DestinatariSuccessiviInMemoria()
      await destinatari.aggiungi(TENANT, fir.id, {
        destinatarioId: null,
        sedeId: null,
        denominazione: 'Primo',
        codiceFiscale: '01234567890',
        numIscrSito: null,
        indirizzo: null,
        corpo: {},
        eventoInvioId: 'e1',
      })
      for (const [operazione, esito] of eventiPrima) {
        await eventi.registra({
          tenantId: TENANT,
          firId: fir.id,
          operazione,
          payload: null,
          transazioneId: null,
          esito,
          dettaglioEnte: null,
          statoFormularioDopo: null,
          utenteId: 'u1',
        })
      }
      const client = {
        resetStato: jest.fn().mockResolvedValue({ errore: false, validazione: [] }),
        leggiStato: jest
          .fn()
          .mockResolvedValue({ versione: 3, stato_formulario: 'RespintoAccettatoParzialmente' }),
      }
      const logger: any = {
        setContext: jest.fn(),
        info: jest.fn(),
        debug: jest.fn(),
        warn: jest.fn(),
      }
      const useCase = new RollbackEResetFirRentriUseCase(
        { findById: jest.fn().mockResolvedValue(fir), save: jest.fn() } as any,
        {
          execute: jest
            .fn()
            .mockResolvedValue({
              stato: 'FirmaDestinatarioSuccessivo',
              azioni: [{ operazione: 'Reset' }],
            }),
        } as any,
        client as any,
        new SessioniFirmaRentriInMemoria(),
        logger,
        eventi,
        destinatari
      )
      return { useCase, fir, destinatari }
    }

    it('il nostro destinatario accettato e non firmato: il reset lo segna annullato', async () => {
      const { useCase, fir, destinatari } = await conDestinatari([
        ['NuovoDestinatario', 'ACCETTATA'],
      ])
      await useCase.execute({ firId: fir.id, tenantId: TENANT, operazione: 'Reset' })
      expect(destinatari.righe.map(r => r.annullato)).toEqual([true])
    })

    it('destinatario indicato da un altro soggetto (nessun nostro invio in attesa): il nostro, gia firmato, NON si annulla', async () => {
      const { useCase, fir, destinatari } = await conDestinatari([
        ['NuovoDestinatario', 'ACCETTATA'],
        ['AcquisizioneFirmaDestinatarioSuccessivo', 'ACCETTATA'],
      ])
      await useCase.execute({ firId: fir.id, tenantId: TENANT, operazione: 'Reset' })
      expect(destinatari.righe.map(r => r.annullato)).toEqual([false])
    })

    it('un nostro invio gia azzerato da un reset precedente non si annulla una seconda volta', async () => {
      const { useCase, fir, destinatari } = await conDestinatari([
        ['NuovoDestinatario', 'ACCETTATA'],
        ['Reset', 'ACCETTATA'],
      ])
      await useCase.execute({ firId: fir.id, tenantId: TENANT, operazione: 'Reset' })
      expect(destinatari.righe.map(r => r.annullato)).toEqual([false])
    })
  })
})
