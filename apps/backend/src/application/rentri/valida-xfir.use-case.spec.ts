import { FIR } from '../../domain/fir/aggregates/fir.aggregate'
import { RentriApiError } from '../../infrastructure/rentri/rentri-http-resilienza'
import { XfirPollingScadutoError } from '../../infrastructure/rentri/xfir/rentri-xfir.client'
import { ScaricaXfirUseCase } from './scarica-xfir.use-case'
import { ValidaXfirUseCase } from './valida-xfir.use-case'
import { XfirRentriInMemoria } from './xfir-rentri.in-memoria'

/** Unitario di `ValidaXfirUseCase` (FIR in viaggio P9): ente simulato, archivio in memoria. */
describe('ValidaXfirUseCase', () => {
  const TENANT = 'tenant-1'
  const ZIP = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.from('contenuto')])
  const logger: any = {
    setContext: jest.fn(),
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  }

  function firLegato(tenantId = TENANT): FIR {
    const fir = FIR.create({
      produttoreId: 'p',
      trasportatoreId: 't',
      destinatarioId: 'd',
      tenantId,
      rifiuto: { cerCode: '150101', quantita: 100 },
    })
    fir.emetti('FIR-TEST-000001', { firmatario: 'P', timestamp: new Date(), certificato: 'c' })
    fir.markRENTRISynced('BCDFG000001BC')
    return fir
  }

  function costruisci(fir: FIR | null, opzioni: { esito?: unknown; erroreValida?: Error } = {}) {
    const firRepo = { findById: jest.fn().mockResolvedValue(fir) }
    const client = {
      scaricaXfir: jest.fn().mockResolvedValue({ contenutoBase64: ZIP.toString('base64') }),
      validaXfir: jest.fn(),
      attendiEsitoValidazione: jest.fn(),
    }
    if (opzioni.erroreValida) client.validaXfir.mockRejectedValue(opzioni.erroreValida)
    else client.validaXfir.mockResolvedValue({ transazioneId: 'tr-1' })
    client.attendiEsitoValidazione.mockResolvedValue(
      opzioni.esito ?? { transazione_id: 'tr-1', errore: false, validazione: [] }
    )
    const archivio = new XfirRentriInMemoria()
    const scarica = new ScaricaXfirUseCase(firRepo as any, client as any, archivio, logger)
    const uc = new ValidaXfirUseCase(firRepo as any, client as any, archivio, scarica, logger)
    return { uc, client, archivio }
  }

  it("valida l'ultima versione archiviata e salva l'esito dell'ente", async () => {
    const fir = firLegato()
    const { uc, client, archivio } = costruisci(fir)
    await archivio.salva(TENANT, fir.id, {
      numeroFir: 'BCDFG000001BC',
      contenuto: ZIP,
      sha256: 'a'.repeat(64),
      nomeFile: 'x.zip',
      statoFormulario: 'Accettato',
      origine: 'AUTOMATICO',
    })
    const esito = await uc.execute({ firId: fir.id, tenantId: TENANT })
    expect(client.scaricaXfir).not.toHaveBeenCalled()
    expect(client.validaXfir).toHaveBeenCalledWith(TENANT, ZIP.toString('base64'))
    expect(esito).toMatchObject({
      valido: true,
      errore: false,
      validazione: [],
      scaricatoOra: false,
    })
    expect(archivio.righe[0].esitoValidazione).toEqual({
      errore: false,
      validazione: [],
      transazioneId: 'tr-1',
    })
  })

  it('esito con errori: valido=false e i messaggi dell ente conservati', async () => {
    const fir = firLegato()
    const messaggi = [{ campo: 'xfir', tipo: 'Errore', codice_messaggio: 'firma non valida' }]
    const { uc, archivio } = costruisci(fir, {
      esito: { transazione_id: 'tr-1', errore: true, validazione: messaggi },
    })
    const esito = await uc.execute({ firId: fir.id, tenantId: TENANT })
    expect(esito).toMatchObject({ valido: false, errore: true, validazione: messaggi })
    expect(archivio.righe[0].esitoValidazione?.errore).toBe(true)
  })

  it('senza xFIR in archivio lo scarica prima (una sola richiesta dell utente)', async () => {
    const fir = firLegato()
    const { uc, client, archivio } = costruisci(fir)
    const esito = await uc.execute({ firId: fir.id, tenantId: TENANT })
    expect(client.scaricaXfir).toHaveBeenCalledTimes(1)
    expect(esito.scaricatoOra).toBe(true)
    expect(archivio.righe).toHaveLength(1)
    expect(archivio.righe[0].esitoValidazione).not.toBeNull()
  })

  it('FIR di un altro tenant: NOT_FOUND e nessuna chiamata all ente', async () => {
    const fir = firLegato('altro')
    const { uc, client } = costruisci(fir)
    await expect(uc.execute({ firId: fir.id, tenantId: TENANT })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    })
    expect(client.validaXfir).not.toHaveBeenCalled()
  })

  it('polling oltre il limite: XFIR_VALIDAZIONE_NON_CONCLUSA, esito non scritto', async () => {
    const fir = firLegato()
    const { uc, client, archivio } = costruisci(fir)
    client.attendiEsitoValidazione.mockRejectedValue(new XfirPollingScadutoError('t', 30))
    await expect(uc.execute({ firId: fir.id, tenantId: TENANT })).rejects.toMatchObject({
      metadata: { rule: 'XFIR_VALIDAZIONE_NON_CONCLUSA' },
    })
    expect(archivio.righe[0].esitoValidazione).toBeNull()
  })

  it('esaurimento dei ritentativi su /status NON e un polling scaduto: l errore propaga', async () => {
    const fir = firLegato()
    const { uc, client } = costruisci(fir)
    client.attendiEsitoValidazione.mockRejectedValue(
      new Error('Superato il numero massimo di tentativi (5) interrogando /status')
    )
    await expect(uc.execute({ firId: fir.id, tenantId: TENANT })).rejects.toThrow('interrogando')
  })

  it('404 sulla validazione: XFIR_VALIDAZIONE_NON_TROVATA (riprova), non «non consentito»', async () => {
    const fir = firLegato()
    const { uc, client } = costruisci(fir)
    client.attendiEsitoValidazione.mockRejectedValue(
      new RentriApiError(404, 'No', undefined, false)
    )
    await expect(uc.execute({ firId: fir.id, tenantId: TENANT })).rejects.toMatchObject({
      metadata: { rule: 'XFIR_VALIDAZIONE_NON_TROVATA' },
    })
  })

  it('rifiuto dell ente sulla richiesta (403/404): errore di dominio; altri errori propagano', async () => {
    const fir = firLegato()
    const e403 = new RentriApiError(403, 'No', undefined, false)
    await expect(
      costruisci(fir, { erroreValida: e403 }).uc.execute({ firId: fir.id, tenantId: TENANT })
    ).rejects.toMatchObject({ metadata: { rule: 'XFIR_NON_CONSENTITO' } })
    const e500 = new RentriApiError(500, 'Boom', undefined, true)
    await expect(
      costruisci(fir, { erroreValida: e500 }).uc.execute({ firId: fir.id, tenantId: TENANT })
    ).rejects.toBe(e500)
  })

  it('esito dell ente malformato (senza il campo errore): non si salva niente, errore leggibile', async () => {
    const fir = firLegato()
    const { uc, archivio } = costruisci(fir, { esito: { transazione_id: 'tr-1' } })
    await expect(uc.execute({ firId: fir.id, tenantId: TENANT })).rejects.toMatchObject({
      metadata: { rule: 'XFIR_VALIDAZIONE_ESITO_ILLEGGIBILE' },
    })
    expect(archivio.righe[0].esitoValidazione).toBeNull()
  })
})
