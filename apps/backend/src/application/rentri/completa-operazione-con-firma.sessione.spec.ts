import { CompletaOperazioneConFirmaUseCase } from './completa-operazione-con-firma.use-case'
import { SessioniFirmaRentriInMemoria } from './sessioni-firma-rentri.in-memoria'
import { FIR } from '../../domain/fir/aggregates/fir.aggregate'
import { CertificatoFirmaRemotaNonValidoError } from '../../infrastructure/rentri/rentri-api.client'
import { RentriApiError } from '../../infrastructure/rentri/rentri-http-resilienza'

/**
 * FIR in viaggio P1, T1-T2 — la firma remota e' RIPRENDIBILE: due invocazioni sullo stesso FIR e
 * stessa operazione fanno UNA sola `authorize` (una sola richiesta sul telefono), e una sessione
 * scaduta non ne apre una nuova senza richiesta esplicita.
 */
describe('CompletaOperazioneConFirmaUseCase — sessione di firma riprendibile', () => {
  const TENANT = 'tenant-sess-1'
  const NUMERO_FIR = 'BCDFGH00020ZH'
  const CERT = Buffer.from('cert').toString('base64')
  const DIGEST = Buffer.from('digest-originale').toString('base64')
  const TOKEN = 'token-originale'

  function creaFir(): FIR {
    const fir = FIR.create({
      produttoreId: 'p',
      trasportatoreId: 't',
      destinatarioId: 'd',
      tenantId: TENANT,
      rifiuto: { cerCode: '150101', quantita: 10 },
    })
    fir.emetti('FIR-SESS-000001', { firmatario: 'X', timestamp: new Date(), certificato: 'c' })
    fir.markRENTRISynced(NUMERO_FIR)
    return fir
  }

  const logger = (): any => ({
    setContext: jest.fn(),
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  })

  function ambiente(clientExtra: Record<string, unknown> = {}) {
    const fir = creaFir()
    const sessioni = new SessioniFirmaRentriInMemoria()
    const client: any = {
      leggiCertificatoFirmaRemota: jest.fn().mockResolvedValue(CERT),
      richiediHashPerFirma: jest.fn().mockResolvedValue({ digestToSign: DIGEST, token: TOKEN }),
      autorizzaFirmaRemota: jest.fn().mockResolvedValue({ handle: 'handle-1' }),
      verificaAutorizzazioneFirma: jest.fn().mockResolvedValue({ stato: 'IN_ATTESA' }),
      firmaHashRemoto: jest.fn().mockResolvedValue('firma'),
      inviaAcquisizioneFirma: jest.fn().mockResolvedValue({ errore: false, validazione: [] }),
      leggiStato: jest.fn().mockResolvedValue({ versione: 2, stato_formulario: 'InViaggio' }),
      ...clientExtra,
    }
    const firRepository = {
      findById: jest.fn().mockResolvedValue(fir),
      save: jest.fn().mockResolvedValue(undefined),
    }
    const rilascia = jest.fn().mockResolvedValue(undefined)
    const useCase = new CompletaOperazioneConFirmaUseCase(
      firRepository as any,
      { getCredentialsIdFirmaRemota: jest.fn().mockResolvedValue('CRED00001') } as any,
      client,
      { acquisisci: jest.fn().mockResolvedValue({ rilascia }) } as any,
      sessioni,
      logger()
    )
    return { useCase, client, sessioni, firRepository, fir }
  }

  const comando = {
    firId: 'fir-1',
    tenantId: TENANT,
    tipoOperazione: 'ACCETTAZIONE',
    intervalloPollingMs: 1,
    attesaMassimaMs: 10,
  }

  it('due invocazioni: UNA sola authorize e UN solo /hash; la seconda riprende lo stesso handle', async () => {
    const { useCase, client, sessioni } = ambiente()

    const prima = await useCase.execute({ ...comando, utenteId: 'utente-1' })
    expect(prima).toMatchObject({ esito: 'IN_ATTESA', handle: 'handle-1' })
    expect(sessioni.righe).toHaveLength(1)
    expect(sessioni.righe[0]).toMatchObject({
      stato: 'IN_ATTESA',
      handle: 'handle-1',
      tipoOperazione: 'ACCETTAZIONE',
      utenteId: 'utente-1',
    })

    // L'utente ha confermato sul telefono: il polling dello STESSO handle ora risponde 200.
    client.verificaAutorizzazioneFirma.mockResolvedValue({ stato: 'AUTORIZZATA', sad: 'sad-1' })
    const seconda = await useCase.execute(comando)

    expect(seconda).toEqual({ esito: 'COMPLETATA', statoFormulario: 'InViaggio' })
    expect(client.autorizzaFirmaRemota).toHaveBeenCalledTimes(1)
    expect(client.richiediHashPerFirma).toHaveBeenCalledTimes(1)
    expect(client.verificaAutorizzazioneFirma).toHaveBeenLastCalledWith(TENANT, 'handle-1')
    // La firma e l'acquisizione usano digest e token SALVATI nella sessione.
    expect(client.firmaHashRemoto).toHaveBeenCalledWith(TENANT, {
      credentialsId: 'CRED00001',
      sad: 'sad-1',
      digestToSign: DIGEST,
    })
    expect(client.inviaAcquisizioneFirma).toHaveBeenCalledWith(TENANT, NUMERO_FIR, {
      certificato: CERT,
      token: TOKEN,
      firma: 'firma',
    })
    expect(sessioni.righe[0].stato).toBe('COMPLETATA')
  })

  it('la sessione IN_ATTESA porta nell esito il sessioneId da riprendere', async () => {
    const { useCase, sessioni } = ambiente()
    const r = await useCase.execute(comando)
    expect(r).toMatchObject({ esito: 'IN_ATTESA', sessioneId: sessioni.righe[0].id })
  })

  it('con il sad gia nella risposta di authorize la sessione si chiude COMPLETATA senza attese', async () => {
    const { useCase, sessioni } = ambiente({
      autorizzaFirmaRemota: jest.fn().mockResolvedValue({ handle: 'h', sad: 'sad-subito' }),
    })
    const r = await useCase.execute(comando)
    expect(r.esito).toBe('COMPLETATA')
    expect(sessioni.righe.map(s => s.stato)).toEqual(['COMPLETATA'])
  })

  it('I1: due execute concorrenti con authorize lenta fanno UNA sola authorize; l altra riceve 409', async () => {
    const { useCase, client, sessioni } = ambiente({
      autorizzaFirmaRemota: jest
        .fn()
        .mockImplementation(
          () => new Promise(resolve => setTimeout(() => resolve({ handle: 'handle-1' }), 50))
        ),
    })

    const esiti = await Promise.allSettled([useCase.execute(comando), useCase.execute(comando)])

    expect(client.autorizzaFirmaRemota).toHaveBeenCalledTimes(1)
    expect(client.richiediHashPerFirma).toHaveBeenCalledTimes(1)
    const rifiutata = esiti.filter(e => e.status === 'rejected') as PromiseRejectedResult[]
    expect(rifiutata).toHaveLength(1)
    expect(rifiutata[0].reason.metadata.rule).toBe('SESSIONE_FIRMA_IN_CORSO')
    expect(sessioni.righe).toHaveLength(1)
    expect(sessioni.righe[0].stato).toBe('IN_ATTESA')
  })

  it('I1: se /hash o authorize falliscono la riga prenotata si chiude ANNULLATA e il FIR non resta bloccato', async () => {
    const { useCase, client, sessioni } = ambiente({
      richiediHashPerFirma: jest.fn().mockRejectedValue(new Error('ente giu')),
    })
    await expect(useCase.execute(comando)).rejects.toThrow('ente giu')
    expect(sessioni.righe.map(s => s.stato)).toEqual(['ANNULLATA'])
    expect(client.autorizzaFirmaRemota).not.toHaveBeenCalled()
    // Si puo riprovare subito.
    client.richiediHashPerFirma.mockResolvedValue({ digestToSign: DIGEST, token: TOKEN })
    expect((await useCase.execute(comando)).esito).toBe('IN_ATTESA')
  })

  it('I1: una sessione IN_AVVIO rimasta a meta e scaduta viene chiusa e si riparte', async () => {
    const { useCase, sessioni, client } = ambiente()
    const morta = await sessioni.prenota({
      tenantId: TENANT,
      firId: 'fir-1',
      tipoOperazione: 'ACCETTAZIONE',
      scadenza: new Date(Date.now() - 1000),
    })
    const r = await useCase.execute(comando)
    expect(r.esito).toBe('IN_ATTESA')
    expect(morta.stato).toBe('ANNULLATA')
    expect(client.autorizzaFirmaRemota).toHaveBeenCalledTimes(1)
  })

  it('I2: due riprese concorrenti dopo la conferma firmano UNA sola volta', async () => {
    const { useCase, client, sessioni } = ambiente()
    await useCase.execute(comando)
    client.verificaAutorizzazioneFirma.mockResolvedValue({ stato: 'AUTORIZZATA', sad: 'sad-1' })
    client.firmaHashRemoto.mockImplementation(
      () => new Promise(resolve => setTimeout(() => resolve('firma'), 30))
    )

    const [a, b] = await Promise.all([useCase.execute(comando), useCase.execute(comando)])

    expect(client.firmaHashRemoto).toHaveBeenCalledTimes(1)
    expect(client.inviaAcquisizioneFirma).toHaveBeenCalledTimes(1)
    expect([a.esito, b.esito].sort()).toEqual(['COMPLETATA', 'IN_ATTESA'])
    // Nessun rifiuto spurio e la sessione risulta COMPLETATA.
    expect(sessioni.righe.map(s => s.stato)).toEqual(['COMPLETATA'])
  })

  it('M2: chiusa la sessione il token in chiaro non c e piu', async () => {
    const { useCase, client, sessioni } = ambiente()
    await useCase.execute(comando)
    expect(sessioni.righe[0].tokenAcquisizione).toBe(TOKEN)
    client.verificaAutorizzazioneFirma.mockResolvedValue({ stato: 'AUTORIZZATA', sad: 's' })
    await useCase.execute(comando)
    expect(sessioni.righe[0].tokenAcquisizione).toBeNull()
  })

  it('M4: se la rilettura dello stato fallisce dopo l acquisizione la sessione resta COMPLETATA', async () => {
    const { useCase, client, sessioni } = ambiente()
    await useCase.execute(comando)
    client.verificaAutorizzazioneFirma.mockResolvedValue({ stato: 'AUTORIZZATA', sad: 's' })
    client.leggiStato.mockRejectedValue(new Error('stato non letto'))
    await expect(useCase.execute(comando)).rejects.toThrow('stato non letto')
    expect(sessioni.righe[0].stato).toBe('COMPLETATA')
  })

  it('T2: sessione scaduta per orologio → SCADUTA, nessuna chiamata all ente, nessuna nuova sessione', async () => {
    const { useCase, client, sessioni } = ambiente()
    await useCase.execute(comando)
    sessioni.righe[0].scadenza = new Date(Date.now() - 1000)
    client.autorizzaFirmaRemota.mockClear()
    client.richiediHashPerFirma.mockClear()
    client.verificaAutorizzazioneFirma.mockClear()

    const r = await useCase.execute(comando)

    expect(r).toMatchObject({
      esito: 'SCADUTA',
      handle: 'handle-1',
      rilevataDa: 'orologio-locale',
    })
    expect(sessioni.righe).toHaveLength(1)
    expect(sessioni.righe[0].stato).toBe('SCADUTA')
    expect(client.autorizzaFirmaRemota).not.toHaveBeenCalled()
    expect(client.richiediHashPerFirma).not.toHaveBeenCalled()
    expect(client.verificaAutorizzazioneFirma).not.toHaveBeenCalled()
  })

  it('T2: dopo la scadenza una nuova sessione parte solo su richiesta esplicita', async () => {
    const { useCase, client, sessioni } = ambiente()
    await useCase.execute(comando)
    sessioni.righe[0].scadenza = new Date(Date.now() - 1000)
    client.autorizzaFirmaRemota.mockResolvedValue({ handle: 'handle-2' })

    const r = await useCase.execute({ ...comando, nuovaSessione: true })

    expect(r).toMatchObject({ esito: 'IN_ATTESA', handle: 'handle-2' })
    expect(client.autorizzaFirmaRemota).toHaveBeenCalledTimes(2)
    expect(sessioni.righe.map(s => s.stato)).toEqual(['SCADUTA', 'IN_ATTESA'])
  })

  it('l ente dichiara morta l autorizzazione (400) durante la ripresa: sessione SCADUTA', async () => {
    const { useCase, client, sessioni } = ambiente()
    await useCase.execute(comando)
    client.verificaAutorizzazioneFirma.mockResolvedValue({
      stato: 'SCADUTA',
      dettaglioEnte: 'morta',
    })

    const r = await useCase.execute(comando)

    expect(r).toMatchObject({ esito: 'SCADUTA', rilevataDa: 'ente', dettaglioEnte: 'morta' })
    expect(sessioni.righe[0]).toMatchObject({ stato: 'SCADUTA', dettaglioEnte: 'morta' })
  })

  it('rifiuto (403): sessione RIFIUTATA', async () => {
    const { useCase, client, sessioni } = ambiente()
    await useCase.execute(comando)
    client.verificaAutorizzazioneFirma.mockResolvedValue({
      stato: 'RIFIUTATA',
      dettaglioEnte: 'no',
    })
    const r = await useCase.execute(comando)
    expect(r).toMatchObject({ esito: 'RIFIUTATA' })
    expect(sessioni.righe[0].stato).toBe('RIFIUTATA')
  })

  it('sessione aperta per un altra operazione: SESSIONE_FIRMA_IN_CORSO e nessuna chiamata all ente', async () => {
    const { useCase, client } = ambiente()
    await useCase.execute(comando)
    client.autorizzaFirmaRemota.mockClear()
    client.richiediHashPerFirma.mockClear()

    await expect(
      useCase.execute({ ...comando, tipoOperazione: 'ANNULLAMENTO' })
    ).rejects.toMatchObject({
      metadata: { rule: 'SESSIONE_FIRMA_IN_CORSO' },
    })
    expect(client.autorizzaFirmaRemota).not.toHaveBeenCalled()
    expect(client.richiediHashPerFirma).not.toHaveBeenCalled()
  })

  it('un errore dopo l autorizzazione (sign-hash) chiude la sessione ANNULLATA: il FIR non resta bloccato', async () => {
    const { useCase, client, sessioni, firRepository } = ambiente()
    await useCase.execute(comando)
    client.verificaAutorizzazioneFirma.mockResolvedValue({ stato: 'AUTORIZZATA', sad: 's' })
    client.firmaHashRemoto.mockRejectedValue(new Error('HSM giu'))

    await expect(useCase.execute(comando)).rejects.toThrow('HSM giu')

    expect(sessioni.righe[0].stato).toBe('ANNULLATA')
    expect(firRepository.save).not.toHaveBeenCalled()
  })

  it('acquisizione rifiutata dall ente: sessione RIFIUTATA e FIRMA_RENTRI_RIFIUTATA', async () => {
    const { useCase, client, sessioni } = ambiente()
    await useCase.execute(comando)
    client.verificaAutorizzazioneFirma.mockResolvedValue({ stato: 'AUTORIZZATA', sad: 's' })
    client.inviaAcquisizioneFirma.mockResolvedValue({ errore: true, validazione: ['x'] })

    await expect(useCase.execute(comando)).rejects.toMatchObject({
      metadata: { rule: 'FIRMA_RENTRI_RIFIUTATA' },
    })
    expect(sessioni.righe[0].stato).toBe('RIFIUTATA')
  })

  it('R3: la prenotazione ha la scadenza lunga di recupero, poi l attesa dell utente riparte da 120 s', async () => {
    let scadenzaPrenotata = 0
    const { useCase, sessioni } = ambiente({
      autorizzaFirmaRemota: jest.fn().mockImplementation(async () => {
        scadenzaPrenotata = sessioni.righe[0].scadenza.getTime() - Date.now()
        return { handle: 'handle-1' }
      }),
    })
    await useCase.execute(comando)
    expect(scadenzaPrenotata).toBeGreaterThan(10 * 60 * 1000)
    const attesa = sessioni.righe[0].scadenza.getTime() - Date.now()
    expect(attesa).toBeLessThanOrEqual(120_000)
    expect(attesa).toBeGreaterThan(100_000)
  })

  it('R2: la presa IN_FIRMA ha la scadenza lunga di recupero', async () => {
    const { useCase, client, sessioni } = ambiente()
    await useCase.execute(comando)
    client.verificaAutorizzazioneFirma.mockResolvedValue({ stato: 'AUTORIZZATA', sad: 's' })
    let durante = 0
    client.firmaHashRemoto.mockImplementation(async () => {
      durante = sessioni.righe[0].scadenza.getTime() - Date.now()
      return 'firma'
    })
    await useCase.execute(comando)
    expect(durante).toBeGreaterThan(10 * 60 * 1000)
  })
  it('M1: in ripresa vale la credenziale della sessione anche se il risolutore non trova nulla', async () => {
    const { client, sessioni, firRepository } = ambiente()
    const risolvi = jest
      .fn()
      .mockResolvedValueOnce({
        credentialsId: 'PERSONA01',
        origine: 'PERSONA',
        credenzialePersonaId: 'cp-1',
      })
      .mockResolvedValue(null)
    const useCase = new CompletaOperazioneConFirmaUseCase(
      firRepository as any,
      { getCredentialsIdFirmaRemota: jest.fn().mockResolvedValue(null) } as any,
      client,
      { acquisisci: jest.fn().mockResolvedValue({ rilascia: jest.fn() }) } as any,
      sessioni,
      logger(),
      undefined,
      { risolvi, credenzialePersonaAttiva: jest.fn().mockResolvedValue(true) } as any
    )
    const prima = await useCase.execute({ ...comando, utenteId: 'autista-1' })
    expect(prima.esito).toBe('IN_ATTESA')

    client.verificaAutorizzazioneFirma.mockResolvedValue({ stato: 'AUTORIZZATA', sad: 'sad-1' })
    const seconda = await useCase.execute({ ...comando, utenteId: 'ufficio-1' })

    expect(seconda.esito).toBe('COMPLETATA')
    expect(risolvi).toHaveBeenCalledTimes(1)
    expect(client.firmaHashRemoto).toHaveBeenCalledWith(
      TENANT,
      expect.objectContaining({ credentialsId: 'PERSONA01' })
    )
  })

  /** Nessuna chiamata all'ente deve usare la credenziale dell'azienda (mai ricaduta dopo un rifiuto o una revoca). */
  function nessunaChiamataAzienda(client: any): void {
    for (const nome of ['leggiCertificatoFirmaRemota', 'autorizzaFirmaRemota', 'firmaHashRemoto']) {
      for (const chiamata of client[nome].mock.calls) {
        expect(JSON.stringify(chiamata)).not.toContain('AZIENDA01')
      }
    }
  }

  describe('D4: ripresa dopo la revoca della credenziale personale', () => {
    function conPersonale(attiva: boolean) {
      const base = ambiente()
      const credenzialePersonaAttiva = jest.fn().mockResolvedValue(attiva)
      const risolvi = jest.fn().mockResolvedValue({
        credentialsId: 'PERSONA01',
        origine: 'PERSONA',
        credenzialePersonaId: 'cp-1',
      })
      const useCase = new CompletaOperazioneConFirmaUseCase(
        base.firRepository as any,
        { getCredentialsIdFirmaRemota: jest.fn().mockResolvedValue('AZIENDA01') } as any,
        base.client,
        { acquisisci: jest.fn().mockResolvedValue({ rilascia: jest.fn() }) } as any,
        base.sessioni,
        logger(),
        undefined,
        { risolvi, credenzialePersonaAttiva } as any
      )
      return { ...base, useCase, credenzialePersonaAttiva }
    }

    it('credenziale personale REVOCATA: 422 CREDENZIALE_PERSONA_NON_ATTIVA, nessuna chiamata all ente, sessione chiusa', async () => {
      const { useCase, client, sessioni, credenzialePersonaAttiva } = conPersonale(true)
      const prima = await useCase.execute({ ...comando, utenteId: 'autista-1' })
      expect(prima.esito).toBe('IN_ATTESA')
      client.leggiCertificatoFirmaRemota.mockClear()
      client.verificaAutorizzazioneFirma.mockClear()

      credenzialePersonaAttiva.mockResolvedValue(false)
      const ripresa = useCase.execute({ ...comando, utenteId: 'autista-1' })
      await expect(ripresa).rejects.toMatchObject({
        metadata: { rule: 'CREDENZIALE_PERSONA_NON_ATTIVA' },
      })
      expect(client.leggiCertificatoFirmaRemota).not.toHaveBeenCalled()
      expect(client.verificaAutorizzazioneFirma).toHaveBeenCalledTimes(0)
      expect(client.firmaHashRemoto).not.toHaveBeenCalled()
      expect(sessioni.righe[0].stato).toBe('ANNULLATA')
      nessunaChiamataAzienda(client)
    })

    it('M1: revocata DURANTE l attesa della conferma: niente sign-hash, sessione ANNULLATA, nessuna ricaduta sull azienda', async () => {
      const { useCase, client, sessioni, credenzialePersonaAttiva } = conPersonale(true)
      const prima = await useCase.execute({ ...comando, utenteId: 'autista-1' })
      expect(prima.esito).toBe('IN_ATTESA')
      // Attiva al controllo d'ingresso della ripresa, revocata subito prima della firma.
      credenzialePersonaAttiva.mockReset()
      credenzialePersonaAttiva.mockResolvedValueOnce(true).mockResolvedValue(false)
      client.verificaAutorizzazioneFirma.mockResolvedValue({ stato: 'AUTORIZZATA', sad: 'sad-1' })

      await expect(useCase.execute({ ...comando, utenteId: 'autista-1' })).rejects.toMatchObject({
        metadata: { rule: 'CREDENZIALE_PERSONA_NON_ATTIVA' },
      })
      expect(client.firmaHashRemoto).not.toHaveBeenCalled()
      expect(sessioni.righe[0].stato).toBe('ANNULLATA')
      nessunaChiamataAzienda(client)
    })

    it('M1 sessione NUOVA: revocata durante l attesa della conferma: niente sign-hash, ANNULLATA, nessuna ricaduta sull azienda', async () => {
      const { useCase, client, sessioni, credenzialePersonaAttiva } = conPersonale(false)
      client.verificaAutorizzazioneFirma.mockResolvedValue({ stato: 'AUTORIZZATA', sad: 'sad-1' })

      await expect(useCase.execute({ ...comando, utenteId: 'autista-1' })).rejects.toMatchObject({
        metadata: { rule: 'CREDENZIALE_PERSONA_NON_ATTIVA' },
      })
      expect(credenzialePersonaAttiva).toHaveBeenCalledWith(TENANT, 'cp-1')
      expect(client.autorizzaFirmaRemota).toHaveBeenCalledTimes(1)
      expect(client.firmaHashRemoto).not.toHaveBeenCalled()
      expect(sessioni.righe[0].stato).toBe('ANNULLATA')
      nessunaChiamataAzienda(client)
    })

    it('credenziale personale ancora attiva: la ripresa prosegue', async () => {
      const { useCase, client, credenzialePersonaAttiva } = conPersonale(true)
      await useCase.execute({ ...comando, utenteId: 'autista-1' })
      client.verificaAutorizzazioneFirma.mockResolvedValue({ stato: 'AUTORIZZATA', sad: 'sad-1' })
      const seconda = await useCase.execute({ ...comando, utenteId: 'autista-1' })
      expect(seconda.esito).toBe('COMPLETATA')
      expect(credenzialePersonaAttiva).toHaveBeenCalledWith(TENANT, 'cp-1')
    })
  })

  describe('2.3: rifiuti dell ente sulla credenziale personale', () => {
    function conPersonale(clientExtra: Record<string, unknown>) {
      const base = ambiente(clientExtra)
      const useCase = new CompletaOperazioneConFirmaUseCase(
        base.firRepository as any,
        { getCredentialsIdFirmaRemota: jest.fn().mockResolvedValue('AZIENDA01') } as any,
        base.client,
        { acquisisci: jest.fn().mockResolvedValue({ rilascia: jest.fn() }) } as any,
        base.sessioni,
        logger(),
        undefined,
        {
          risolvi: jest.fn().mockResolvedValue({
            credentialsId: 'PERSONA01',
            origine: 'PERSONA',
            credenzialePersonaId: 'cp-1',
          }),
          credenzialePersonaAttiva: jest.fn().mockResolvedValue(true),
        } as any
      )
      return { useCase, client: base.client }
    }
    const comandoPersona = { ...comando, utenteId: 'autista-1' }

    it('certificato non valido (errore tipizzato, non il testo): CREDENZIALE_PERSONA_NON_ATTIVA', async () => {
      const { useCase, client } = conPersonale({
        leggiCertificatoFirmaRemota: jest
          .fn()
          .mockRejectedValue(new CertificatoFirmaRemotaNonValidoError('Revoked')),
      })
      await expect(useCase.execute(comandoPersona)).rejects.toMatchObject({
        metadata: { rule: 'CREDENZIALE_PERSONA_NON_ATTIVA' },
      })
      expect(client.autorizzaFirmaRemota).not.toHaveBeenCalled()
      nessunaChiamataAzienda(client)
    })

    it('un Error con lo stesso testo ma non tipizzato passa invariato (niente confronto sul testo)', async () => {
      const { useCase, client } = conPersonale({
        leggiCertificatoFirmaRemota: jest
          .fn()
          .mockRejectedValue(
            new Error('Il certificato di firma remota non è valido (stato: Revoked)')
          ),
      })
      await expect(useCase.execute(comandoPersona)).rejects.toThrow(/non è valido/)
      nessunaChiamataAzienda(client)
    })

    it('403 su credentials/info NON vale come credenziale non attiva', async () => {
      const errore = new RentriApiError(403, 'Forbidden', undefined, false)
      const { useCase, client } = conPersonale({
        leggiCertificatoFirmaRemota: jest.fn().mockRejectedValue(errore),
      })
      await expect(useCase.execute(comandoPersona)).rejects.toBe(errore)
      nessunaChiamataAzienda(client)
    })

    it('403 su authorize: CREDENZIALE_PERSONA_NON_ATTIVA con messaggio neutro', async () => {
      const { useCase, client } = conPersonale({
        autorizzaFirmaRemota: jest
          .fn()
          .mockRejectedValue(new RentriApiError(403, 'Forbidden', undefined, false)),
      })
      const errore = await useCase.execute(comandoPersona).catch((e: unknown) => e)
      expect(errore).toMatchObject({
        metadata: { rule: 'CREDENZIALE_PERSONA_NON_ATTIVA' },
      })
      expect((errore as Error).message).not.toMatch(/non risulta attiva/)
      nessunaChiamataAzienda(client)
    })

    it('403 su sign-hash: CREDENZIALE_PERSONA_NON_ATTIVA', async () => {
      const { useCase, client } = conPersonale({
        autorizzaFirmaRemota: jest.fn().mockResolvedValue({ handle: 'h', sad: 'sad-1' }),
        firmaHashRemoto: jest
          .fn()
          .mockRejectedValue(new RentriApiError(403, 'Forbidden', undefined, false)),
      })
      await expect(useCase.execute(comandoPersona)).rejects.toMatchObject({
        metadata: { rule: 'CREDENZIALE_PERSONA_NON_ATTIVA' },
      })
      nessunaChiamataAzienda(client)
    })
  })
})
