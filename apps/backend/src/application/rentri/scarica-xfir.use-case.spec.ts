import { createHash } from 'crypto'
import { FIR } from '../../domain/fir/aggregates/fir.aggregate'
import { DomainException } from '../../domain/shared/domain-exception'
import { RentriApiError } from '../../infrastructure/rentri/rentri-http-resilienza'
import { ScaricaXfirUseCase, LIMITE_XFIR_BYTE } from './scarica-xfir.use-case'
import { XfirRentriInMemoria } from './xfir-rentri.in-memoria'

/** Unitario di `ScaricaXfirUseCase` (FIR in viaggio P9): ente e archivio simulati, nessuna rete. */
describe('ScaricaXfirUseCase', () => {
  const TENANT = 'tenant-1'
  const ZIP = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.from('contenuto')])

  function firLegato(tenantId = TENANT, numeroFir = 'BCDFG000001BC'): FIR {
    const fir = FIR.create({
      produttoreId: 'p',
      trasportatoreId: 't',
      destinatarioId: 'd',
      tenantId,
      rifiuto: { cerCode: '150101', quantita: 100 },
    })
    fir.emetti('FIR-TEST-000001', {
      firmatario: 'Produttore SRL',
      timestamp: new Date(),
      certificato: 'c',
    })
    fir.markRENTRISynced(numeroFir)
    return fir
  }

  const logger: any = {
    setContext: jest.fn(),
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  }

  function costruisci(fir: FIR | null, risposta: unknown) {
    const firRepo = { findById: jest.fn().mockResolvedValue(fir) }
    const client = {
      scaricaXfir: jest.fn(),
    }
    if (risposta instanceof Error) client.scaricaXfir.mockRejectedValue(risposta)
    else client.scaricaXfir.mockResolvedValue(risposta)
    const archivio = new XfirRentriInMemoria()
    const uc = new ScaricaXfirUseCase(firRepo as any, client as any, archivio, logger)
    return { uc, client, archivio, firRepo }
  }

  const rispostaZip = (zip = ZIP) => ({
    nomeFile: 'xfir.zip',
    mime: 'application/zip',
    contenutoBase64: zip.toString('base64'),
  })

  it('B2: risposta HTTP oltre il tetto di axios: XFIR_TROPPO_GRANDE, nulla archiviato', async () => {
    const fir = firLegato()
    const errore = Object.assign(new Error('maxContentLength size of 6291456 exceeded'), {
      code: 'ERR_BAD_RESPONSE',
    })
    const { uc, archivio } = costruisci(fir, errore)
    await expect(
      uc.execute({ firId: fir.id, tenantId: TENANT, origine: 'MANUALE' })
    ).rejects.toMatchObject({ metadata: { rule: 'XFIR_TROPPO_GRANDE' } })
    expect(archivio.righe).toHaveLength(0)
  })

  it('scarica dall ente, archivia lo ZIP tale e quale con hash e stato del FIR', async () => {
    const fir = firLegato()
    const { uc, client, archivio } = costruisci(fir, rispostaZip())
    const esito = await uc.execute({ firId: fir.id, tenantId: TENANT, origine: 'MANUALE' })
    expect(client.scaricaXfir).toHaveBeenCalledWith(TENANT, 'BCDFG000001BC', undefined)
    expect(esito.creato).toBe(true)
    expect(esito.xfir?.sha256).toBe(createHash('sha256').update(ZIP).digest('hex'))
    expect(esito.contenuto.equals(ZIP)).toBe(true)
    expect(archivio.righe).toHaveLength(1)
    expect(archivio.righe[0].origine).toBe('MANUALE')
  })

  it('stesso contenuto scaricato due volte: una sola riga in archivio', async () => {
    const fir = firLegato()
    const { uc, archivio } = costruisci(fir, rispostaZip())
    await uc.execute({ firId: fir.id, tenantId: TENANT, origine: 'AUTOMATICO' })
    const secondo = await uc.execute({ firId: fir.id, tenantId: TENANT, origine: 'MANUALE' })
    expect(secondo.creato).toBe(false)
    expect(archivio.righe).toHaveLength(1)
  })

  it('passa identificativo_destinatario all ente quando indicato', async () => {
    const fir = firLegato()
    const { uc, client } = costruisci(fir, rispostaZip())
    await uc.execute({
      firId: fir.id,
      tenantId: TENANT,
      origine: 'MANUALE',
      identificativoDestinatario: '01234567890',
    })
    expect(client.scaricaXfir).toHaveBeenCalledWith(TENANT, 'BCDFG000001BC', '01234567890')
  })

  it('un xFIR filtrato per destinatario NON entra nell archivio del FIR intero', async () => {
    const fir = firLegato()
    const { uc, archivio } = costruisci(fir, rispostaZip())
    const esito = await uc.execute({
      firId: fir.id,
      tenantId: TENANT,
      origine: 'MANUALE',
      identificativoDestinatario: '01234567890',
    })
    expect(esito.archiviato).toBe(false)
    expect(esito.contenuto.equals(ZIP)).toBe(true)
    expect(archivio.righe).toHaveLength(0)
  })

  it('FIR di un altro tenant o inesistente: stesso errore NOT_FOUND, nessuna chiamata all ente', async () => {
    const fir = firLegato('altro')
    const { uc, client } = costruisci(fir, rispostaZip())
    await expect(
      uc.execute({ firId: fir.id, tenantId: TENANT, origine: 'MANUALE' })
    ).rejects.toMatchObject({ code: 'NOT_FOUND' })
    const { uc: uc2 } = costruisci(null, rispostaZip())
    await expect(
      uc2.execute({ firId: 'x', tenantId: TENANT, origine: 'MANUALE' })
    ).rejects.toMatchObject({ code: 'NOT_FOUND' })
    expect(client.scaricaXfir).not.toHaveBeenCalled()
  })

  it('FIR non legato a RENTRI: FIR_NON_LEGATO_RENTRI prima di chiamare l ente', async () => {
    const fir = FIR.create({
      produttoreId: 'p',
      trasportatoreId: 't',
      destinatarioId: 'd',
      tenantId: TENANT,
      rifiuto: { cerCode: '150101', quantita: 100 },
    })
    const { uc, client } = costruisci(fir, rispostaZip())
    await expect(
      uc.execute({ firId: fir.id, tenantId: TENANT, origine: 'MANUALE' })
    ).rejects.toMatchObject({ metadata: { rule: 'FIR_NON_LEGATO_RENTRI' } })
    expect(client.scaricaXfir).not.toHaveBeenCalled()
  })

  it.each([
    ['senza contenuto', { nomeFile: 'x' }, 'XFIR_NON_DISPONIBILE'],
    ['base64 vuoto', { contenutoBase64: '' }, 'XFIR_NON_DISPONIBILE'],
    [
      'non e uno ZIP',
      { contenutoBase64: Buffer.from('hello world').toString('base64') },
      'XFIR_NON_VALIDO',
    ],
    [
      'oltre il limite',
      { contenutoBase64: Buffer.concat([ZIP, Buffer.alloc(LIMITE_XFIR_BYTE)]).toString('base64') },
      'XFIR_TROPPO_GRANDE',
    ],
  ])('risposta dell ente %s: errore di dominio, nulla in archivio', async (_n, risposta, rule) => {
    const fir = firLegato()
    const { uc, archivio } = costruisci(fir, risposta)
    await expect(
      uc.execute({ firId: fir.id, tenantId: TENANT, origine: 'MANUALE' })
    ).rejects.toMatchObject({ metadata: { rule } })
    expect(archivio.righe).toHaveLength(0)
  })

  it('404 dell ente: XFIR_NON_TROVATO; 403: XFIR_NON_CONSENTITO; altri errori propagano', async () => {
    const fir = firLegato()
    const e404 = new RentriApiError(404, 'Non trovato', undefined, false)
    await expect(
      costruisci(fir, e404).uc.execute({ firId: fir.id, tenantId: TENANT, origine: 'MANUALE' })
    ).rejects.toMatchObject({ metadata: { rule: 'XFIR_NON_TROVATO' } })
    const e403 = new RentriApiError(403, 'No', undefined, false)
    await expect(
      costruisci(fir, e403).uc.execute({ firId: fir.id, tenantId: TENANT, origine: 'MANUALE' })
    ).rejects.toMatchObject({ metadata: { rule: 'XFIR_NON_CONSENTITO' } })
    const e500 = new RentriApiError(500, 'Boom', undefined, true)
    await expect(
      costruisci(fir, e500).uc.execute({ firId: fir.id, tenantId: TENANT, origine: 'MANUALE' })
    ).rejects.toBe(e500)
  })

  it('DomainException di NOT_FOUND e una DomainException vera', async () => {
    const { uc } = costruisci(null, rispostaZip())
    await expect(
      uc.execute({ firId: 'x', tenantId: TENANT, origine: 'MANUALE' })
    ).rejects.toBeInstanceOf(DomainException)
  })

  it('il log dell archiviazione non riporta id del FIR ne numero del formulario', async () => {
    const fir = firLegato()
    logger.info.mockClear()
    const { uc } = costruisci(fir, rispostaZip())
    await uc.execute({ firId: fir.id, tenantId: TENANT, origine: 'MANUALE' })
    expect(logger.info).toHaveBeenCalledTimes(1)
    const dati = JSON.stringify(logger.info.mock.calls[0])
    expect(dati).not.toContain(fir.id)
    expect(dati).not.toContain('BCDFG000001BC')
    expect(logger.info.mock.calls[0][1]).not.toHaveProperty('firId')
    expect(logger.info.mock.calls[0][1]).not.toHaveProperty('numeroFir')
  })

  describe('riscaricoDopoAlterazione', () => {
    const riscarica = (fir: FIR) => ({
      firId: fir.id,
      tenantId: TENANT,
      origine: 'MANUALE' as const,
      riscaricoDopoAlterazione: true,
    })

    it('riga archiviata alterata: nasce una riga nuova con riscarico 1 e i byte dell ente, la vecchia resta', async () => {
      const fir = firLegato()
      const { uc, archivio } = costruisci(fir, rispostaZip())
      await uc.execute({ firId: fir.id, tenantId: TENANT, origine: 'AUTOMATICO' })
      archivio.righe[0].contenuto = Buffer.from('byte manomessi')
      const esito = await uc.execute(riscarica(fir))
      expect(esito.creato).toBe(true)
      expect(esito.archiviato).toBe(true)
      expect(esito.xfir?.riscarico).toBe(1)
      expect(archivio.righe).toHaveLength(2)
      expect(archivio.righe[0].contenuto.toString()).toBe('byte manomessi')
      expect(archivio.righe[1].contenuto.equals(ZIP)).toBe(true)
      expect(archivio.righe[1].origine).toBe('MANUALE')
    })

    it('riga archiviata integra: 409 XFIR_INTEGRO e nulla di nuovo', async () => {
      const fir = firLegato()
      const { uc, archivio } = costruisci(fir, rispostaZip())
      await uc.execute({ firId: fir.id, tenantId: TENANT, origine: 'AUTOMATICO' })
      await expect(uc.execute(riscarica(fir))).rejects.toMatchObject({
        metadata: { rule: 'XFIR_INTEGRO' },
      })
      expect(archivio.righe).toHaveLength(1)
    })

    it('ente giu: l errore tradotto arriva e l archivio non cambia', async () => {
      const fir = firLegato()
      const { uc, archivio } = costruisci(
        fir,
        new RentriApiError(404, 'Non trovato', undefined, false)
      )
      await expect(uc.execute(riscarica(fir))).rejects.toMatchObject({
        metadata: { rule: 'XFIR_NON_TROVATO' },
      })
      expect(archivio.righe).toHaveLength(0)
    })

    it('un xFIR filtrato per destinatario non si riscarica: richiesta incoerente', async () => {
      const fir = firLegato()
      const { uc, client } = costruisci(fir, rispostaZip())
      await expect(
        uc.execute({ ...riscarica(fir), identificativoDestinatario: 'ABC' })
      ).rejects.toMatchObject({ metadata: { rule: 'RISCARICO_NON_FILTRABILE' } })
      expect(client.scaricaXfir).not.toHaveBeenCalled()
    })

    it('senza l opzione il comportamento resta quello di sempre: stesso hash, nessuna riga nuova', async () => {
      const fir = firLegato()
      const { uc, archivio } = costruisci(fir, rispostaZip())
      await uc.execute({ firId: fir.id, tenantId: TENANT, origine: 'AUTOMATICO' })
      archivio.righe[0].contenuto = Buffer.from('byte manomessi')
      const esito = await uc.execute({ firId: fir.id, tenantId: TENANT, origine: 'MANUALE' })
      expect(esito.creato).toBe(false)
      expect(archivio.righe).toHaveLength(1)
    })
  })
})
