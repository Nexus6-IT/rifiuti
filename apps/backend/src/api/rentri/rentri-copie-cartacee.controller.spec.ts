import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common'
import { RentriCopieCartaceeController } from './rentri-copie-cartacee.controller'
import { richiestaDiConferma } from '../../application/rentri/richiesta-di-conferma'
import { DomainException } from '../../domain/shared/domain-exception'
import { FirBloccatoAllInvioError } from '../../domain/fir/guardia-invio-rentri'

/** FIR in viaggio P11 — rotte delle copie cartacee: ruolo effettivo, viste senza dati interni, upload e download. */
describe('RentriCopieCartaceeController', () => {
  const REQ = { user: { id: 'u1', role: 'ADMIN', tenantId: 'A', email: 'mario@azienda.it' } }
  const ID = '11111111-1111-4111-8111-111111111111'
  const ruolo = { ruoloEffettivo: jest.fn() }
  const carica = { execute: jest.fn() }
  const aggiorna = { execute: jest.fn() }
  const conferma = { execute: jest.fn() }
  const scarica = { execute: jest.fn(), daRiconoscere: jest.fn() }
  const copie = { elenca: jest.fn() }
  const salvaDiff = { execute: jest.fn() }
  const caricaDiff = { execute: jest.fn() }
  const annullaDiff = { execute: jest.fn() }
  const repoDiff = { elenca: jest.fn(), leggi: jest.fn() }
  const logger = { setContext: jest.fn(), debug: jest.fn(), warn: jest.fn(), error: jest.fn() }
  let controller: RentriCopieCartaceeController

  const PDF = Buffer.from('%PDF-1.4 scansione')
  const file = (over: Record<string, unknown> = {}) => ({
    originalname: 'scansione.pdf',
    mimetype: 'application/pdf',
    size: PDF.length,
    buffer: PDF,
    ...over,
  })
  const dati = JSON.stringify({
    numeroFir: 'BCDFG000001BC',
    dataEmissione: '2026-11-20T00:00:00.000Z',
    produttore: { codiceFiscale: '12345678903', denominazione: 'Produttore SRL' },
    trasportatori: [{ codiceFiscale: '01234567897', denominazione: 'Trasporti SRL' }],
  })

  const copia = (over: Record<string, unknown> = {}) => ({
    id: ID,
    tenantId: 'B',
    firId: null,
    numeroFir: 'BCDFG000001BC',
    verso: 'RICEVUTA',
    ruolo: 'PRODUTTORE',
    stato: 'DA_CONFERMARE',
    identificativoEnte: 'ente-1',
    numIscrSito: 'OP',
    nomeFile: null,
    mime: null,
    dimensioneByte: null,
    sha256: 'a'.repeat(64),
    dataEmissione: new Date('2026-11-20'),
    produttoreDenominazione: 'Noi SRL',
    caricataIl: null,
    confermataIl: null,
    rilevataIl: new Date('2026-12-01'),
    aggiornataIl: new Date('2026-12-01'),
    ...over,
  })

  beforeEach(() => {
    jest.resetAllMocks()
    ruolo.ruoloEffettivo.mockResolvedValue('OPERATOR')
    controller = new RentriCopieCartaceeController(
      carica as any,
      aggiorna as any,
      conferma as any,
      scarica as any,
      copie as any,
      logger as any,
      ruolo as any,
      salvaDiff as any,
      caricaDiff as any,
      annullaDiff as any,
      repoDiff as any
    )
  })

  it('GET: vista senza tenant, impronta ne identificativo dell ente; con i filtri', async () => {
    copie.elenca.mockResolvedValue([copia()])
    const r = await controller.elenco('B', 'RICEVUTA', 'DA_CONFERMARE')
    expect(copie.elenca).toHaveBeenCalledWith('B', { verso: 'RICEVUTA', stato: 'DA_CONFERMARE' })
    expect(r[0]).not.toHaveProperty('tenantId')
    expect(r[0]).not.toHaveProperty('identificativoEnte')
    expect(r[0]).not.toHaveProperty('sha256')
    expect(r[0]).toMatchObject({ id: ID, firId: null, stato: 'DA_CONFERMARE' })
  })

  it('GET: filtri non validi = 400', async () => {
    await expect(controller.elenco('B', 'BOH')).rejects.toBeInstanceOf(BadRequestException)
    await expect(controller.elenco('B', undefined, 'BOH')).rejects.toBeInstanceOf(
      BadRequestException
    )
  })

  it('POST aggiorna: ruolo effettivo, lettura dall ente, elenco aggiornato', async () => {
    aggiorna.execute.mockResolvedValue({ lette: 2, daConfermare: [copia()] })
    copie.elenca.mockResolvedValue([copia()])
    const r = await controller.aggiorna('B', REQ)
    expect(aggiorna.execute).toHaveBeenCalledWith('B')
    expect(r).toMatchObject({ lette: 2, daConfermare: 1 })
    expect(r.copie).toHaveLength(1)
  })

  describe('POST carica (multipart)', () => {
    it('legge i dati, passa il file allo use case con il tipo dichiarato ammesso', async () => {
      carica.execute.mockResolvedValue({ copia: copia({ verso: 'CARICATA' }), giaPresente: false })
      const r = await controller.carica('B', REQ, dati, file() as any)
      expect(carica.execute).toHaveBeenCalledTimes(1)
      const cmd = carica.execute.mock.calls[0][0]
      expect(cmd).toMatchObject({
        tenantId: 'B',
        numeroFir: 'BCDFG000001BC',
        dataEmissione: new Date('2026-11-20T00:00:00.000Z'),
        file: { nomeFile: 'scansione.pdf', mimeDichiarato: 'application/pdf' },
        produttore: { codiceFiscale: '12345678903' },
      })
      expect(cmd.file.contenuto.equals(PDF)).toBe(true)
      expect(r).toMatchObject({ giaPresente: false })
      expect(r.copia).not.toHaveProperty('sha256')
    })

    it('un tipo dichiarato strano (octet-stream) non blocca: decide il contenuto', async () => {
      carica.execute.mockResolvedValue({ copia: copia(), giaPresente: false })
      await controller.carica('B', REQ, dati, file({ mimetype: 'application/octet-stream' }) as any)
      expect(carica.execute.mock.calls[0][0].file.mimeDichiarato).toBeNull()
    })

    it('senza file o con dati non validi: 400, nessuna chiamata', async () => {
      await expect(controller.carica('B', REQ, dati, undefined)).rejects.toBeInstanceOf(
        BadRequestException
      )
      await expect(controller.carica('B', REQ, 'non json', file() as any)).rejects.toBeInstanceOf(
        BadRequestException
      )
      await expect(
        controller.carica('B', REQ, JSON.stringify({ numeroFir: 'X' }), file() as any)
      ).rejects.toBeInstanceOf(BadRequestException)
      await expect(
        controller.carica(
          'B',
          REQ,
          JSON.stringify({ ...JSON.parse(dati), extra: 1 }),
          file() as any
        )
      ).rejects.toBeInstanceOf(BadRequestException)
      expect(carica.execute).not.toHaveBeenCalled()
    })

    it('il file non finisce nei log, nemmeno quando lo use case fallisce', async () => {
      carica.execute.mockRejectedValue(
        DomainException.businessRuleViolation('COPIA_CARTACEA_TIPO_NON_AMMESSO', 'No')
      )
      await controller.carica('B', REQ, dati, file() as any).catch(() => undefined)
      const testo = JSON.stringify([
        logger.debug.mock.calls,
        logger.error.mock.calls.map(c => c[2]),
      ])
      expect(testo).not.toContain('scansione.pdf')
      expect(testo).not.toContain(PDF.toString('base64'))
      expect(testo).not.toContain('12345678903')
    })
  })

  it('POST conferma: passa copia e respingi; senza corpo conferma', async () => {
    conferma.execute.mockResolvedValue({ copia: copia({ stato: 'CONFERMATA' }), giaDecisa: false })
    await controller.conferma(ID, 'B', REQ, {})
    expect(conferma.execute).toHaveBeenLastCalledWith({
      tenantId: 'B',
      copiaId: ID,
      respingi: false,
    })
    await controller.conferma(ID, 'B', REQ, { respingi: true })
    expect(conferma.execute).toHaveBeenLastCalledWith({
      tenantId: 'B',
      copiaId: ID,
      respingi: true,
    })
  })

  describe('GET documento', () => {
    function risposta() {
      const res: any = { set: jest.fn(), send: jest.fn() }
      return res
    }

    it('consegna in allegato con il tipo riconosciuto, nosniff e senza cache', async () => {
      scarica.execute.mockResolvedValue({
        nomeFile: 'a "b".pdf',
        mime: 'application/pdf',
        contenuto: PDF,
      })
      const res = risposta()
      await controller.documento(ID, 'B', REQ, res)
      const h = res.set.mock.calls[0][0]
      expect(h['Content-Type']).toBe('application/pdf')
      expect(h['Content-Disposition']).toMatch(/^attachment; filename="/)
      expect(h['Content-Disposition']).not.toContain('"b"')
      expect(h['X-Content-Type-Options']).toBe('nosniff')
      expect(h['Cache-Control']).toMatch(/no-store/)
      expect(res.send).toHaveBeenCalledWith(PDF)
    })

    it('copia non trovata 404; documento non valido 409', async () => {
      scarica.execute.mockRejectedValue(DomainException.notFound('Copia cartacea', ID))
      await expect(controller.documento(ID, 'B', REQ, risposta())).rejects.toBeInstanceOf(
        NotFoundException
      )
      scarica.execute.mockRejectedValue(
        DomainException.businessRuleViolation('COPIA_CARTACEA_DOCUMENTO_NON_VALIDO', 'No')
      )
      await expect(controller.documento(ID, 'B', REQ, risposta())).rejects.toBeInstanceOf(
        ConflictException
      )
    })
  })

  it('consulente VIEWER nell azienda selezionata: 403 e nessuna chiamata', async () => {
    ruolo.ruoloEffettivo.mockResolvedValue('VIEWER')
    await expect(controller.aggiorna('B', REQ)).rejects.toBeInstanceOf(ForbiddenException)
    await expect(controller.carica('B', REQ, dati, file() as any)).rejects.toBeInstanceOf(
      ForbiddenException
    )
    await expect(controller.conferma(ID, 'B', REQ, {})).rejects.toBeInstanceOf(ForbiddenException)
    await expect(controller.documento(ID, 'B', REQ, {} as any)).rejects.toBeInstanceOf(
      ForbiddenException
    )
    for (const m of [aggiorna, carica, conferma, scarica]) expect(m.execute).not.toHaveBeenCalled()
  })

  it.each([
    'COPIA_CARTACEA_FILE_TROPPO_GRANDE',
    'COPIA_CARTACEA_TIPO_NON_AMMESSO',
    'COPIA_CARTACEA_DATI_NON_VALIDI',
    'COPIA_CARTACEA_SOLO_TRASPORTATORE',
    'COPIA_CARTACEA_DIGITALE_GIA_CARICATA',
    'COPIA_CARTACEA_RIFIUTATA_DALL_ENTE',
    'COPIA_CARTACEA_NON_CONSENTITA',
    'COPIA_CARTACEA_NON_RICEVUTA',
    'UNITA_LOCALE_MANCANTE',
  ])('%s: 409 con codice stabile', async codice => {
    carica.execute.mockRejectedValue(DomainException.businessRuleViolation(codice, 'Spiegazione'))
    const e: any = await controller.carica('B', REQ, dati, file() as any).catch(x => x)
    expect(e).toBeInstanceOf(ConflictException)
    expect(e.getResponse()).toMatchObject({ codice, message: 'Spiegazione' })
  })

  it('FIR bloccato all invio: 409 col codice dedicato', async () => {
    conferma.execute.mockRejectedValue(new FirBloccatoAllInvioError('f', 'importato'))
    const e: any = await controller.conferma(ID, 'B', REQ, {}).catch(x => x)
    expect(e).toBeInstanceOf(ConflictException)
    expect(e.getResponse().codice).toBe(FirBloccatoAllInvioError.CODICE)
  })

  it('503 solo per 5xx, 423/429, timeout e rete; un 400 dell ente resta 4xx col suo messaggio', async () => {
    for (const errore of [
      Object.assign(new Error('x'), { status: 423 }),
      Object.assign(new Error('x'), { status: 429 }),
      Object.assign(new Error('x'), { status: 500 }),
      Object.assign(new Error('timeout of 30000ms exceeded'), { code: 'ECONNABORTED' }),
      Object.assign(new Error('boom'), { code: 'ECONNRESET' }),
      Object.assign(new Error('Network Error'), { code: 'ERR_NETWORK' }),
    ]) {
      aggiorna.execute.mockRejectedValue(errore)
      await expect(controller.aggiorna('B', REQ)).rejects.toBeInstanceOf(
        ServiceUnavailableException
      )
    }
    aggiorna.execute.mockRejectedValue(
      Object.assign(new Error('rifiutato'), { status: 400, problemDetail: 'Dati non validi' })
    )
    const e: any = await controller.aggiorna('B', REQ).catch(x => x)
    expect(e).toBeInstanceOf(BadRequestException)
    expect(e.message).toBe('Dati non validi')
  })
  describe('scansioni salvate in continuita (pila 14, P3a)', () => {
    const FIR_ID = '22222222-2222-4222-8222-222222222222'
    const datiDiff = JSON.stringify({ ...JSON.parse(dati), firId: FIR_ID })
    const salvata = (over: Record<string, unknown> = {}) => ({
      id: ID,
      firId: FIR_ID,
      periodoId: 'p1',
      numeroFir: 'BCDFG000001BC',
      nomeFile: 'scansione.pdf',
      mime: 'application/pdf',
      dimensioneByte: PDF.length,
      stato: 'DA_CARICARE',
      copiaId: null,
      erroreCodice: null,
      salvataIl: new Date('2026-12-10'),
      caricataIl: null,
      ...over,
    })

    it('POST salva: passa file e dati (con firId) al caso d uso e risponde con la vista senza file', async () => {
      salvaDiff.execute.mockResolvedValue(salvata())
      const r = await controller.salvaScansione('B', REQ, datiDiff, file() as any)
      expect(ruolo.ruoloEffettivo).toHaveBeenCalled()
      const cmd = salvaDiff.execute.mock.calls[0][0]
      expect(cmd).toMatchObject({
        tenantId: 'B',
        userId: 'u1',
        firId: FIR_ID,
        numeroFir: 'BCDFG000001BC',
        file: { nomeFile: 'scansione.pdf', mimeDichiarato: 'application/pdf' },
      })
      expect(cmd.file.contenuto.equals(PDF)).toBe(true)
      expect(r.scansione).toMatchObject({ id: ID, firId: FIR_ID, stato: 'DA_CARICARE' })
      expect(r.scansione).not.toHaveProperty('file')
      expect(r.scansione).not.toHaveProperty('dati')
      expect(r.scansione).not.toHaveProperty('sha256')
      expect(r.scansione).not.toHaveProperty('periodoId')
    })

    it('POST salva senza firId: il FIR lo ricava il caso d uso dal numero', async () => {
      salvaDiff.execute.mockResolvedValue(salvata())
      await controller.salvaScansione('B', REQ, dati, file() as any)
      expect(salvaDiff.execute.mock.calls[0][0].firId).toBeUndefined()
    })

    it('POST salva senza file o con dati non validi: 400, nessuna chiamata', async () => {
      await expect(controller.salvaScansione('B', REQ, datiDiff, undefined)).rejects.toBeInstanceOf(
        BadRequestException
      )
      await expect(
        controller.salvaScansione(
          'B',
          REQ,
          JSON.stringify({ ...JSON.parse(dati), firId: 'x' }),
          file() as any
        )
      ).rejects.toBeInstanceOf(BadRequestException)
      await expect(
        controller.salvaScansione('B', REQ, 'non json', file() as any)
      ).rejects.toBeInstanceOf(BadRequestException)
      expect(salvaDiff.execute).not.toHaveBeenCalled()
    })

    it('POST salva: 409 col codice per continuita non attiva, FIR non idoneo e doppione', async () => {
      for (const regola of [
        'CONTINUITA_NON_ATTIVA',
        'COPIA_DIFFERITA_FIR_NON_IDONEO',
        'COPIA_DIFFERITA_GIA_SALVATA',
      ]) {
        salvaDiff.execute.mockRejectedValueOnce(
          DomainException.businessRuleViolation(regola, 'messaggio per l utente')
        )
        const errore = await controller
          .salvaScansione('B', REQ, datiDiff, file() as any)
          .catch(e => e)
        expect(errore).toBeInstanceOf(ConflictException)
        expect(errore.getResponse()).toMatchObject({ codice: regola })
      }
    })

    it('il file non finisce nei log, nemmeno quando il caso d uso fallisce', async () => {
      salvaDiff.execute.mockRejectedValue(new Error('boom con JVBERi0x'))
      await controller.salvaScansione('B', REQ, datiDiff, file() as any).catch(() => undefined)
      const testo = JSON.stringify([
        logger.debug.mock.calls,
        logger.warn.mock.calls,
        logger.error.mock.calls.map(c => c[2]),
      ])
      expect(testo).not.toContain('scansione.pdf')
      expect(testo).not.toContain('12345678903')
      expect(testo).not.toContain('%PDF')
    })

    it('GET differite: metadati senza file, con filtro per stato; stato non valido = 400', async () => {
      repoDiff.elenca.mockResolvedValue([salvata()])
      const r = await controller.elencoDifferite('B', 'DA_CARICARE')
      expect(repoDiff.elenca).toHaveBeenCalledWith('B', { stati: ['DA_CARICARE'] })
      expect(r).toHaveLength(1)
      expect(r[0]).not.toHaveProperty('file')
      await expect(controller.elencoDifferite('B', 'BOH')).rejects.toBeInstanceOf(
        BadRequestException
      )
    })

    it('POST carica: ruolo effettivo, caso d uso, vista aggiornata; errori di dominio 409, mancante 404', async () => {
      caricaDiff.execute.mockResolvedValue({ copiaId: 'c9', giaPresente: false })
      repoDiff.leggi.mockResolvedValue(salvata({ stato: 'CARICATA' }))
      const r = await controller.caricaScansione(ID, 'B', REQ)
      expect(caricaDiff.execute).toHaveBeenCalledWith('B', ID, undefined)
      expect(r).toMatchObject({ giaPresente: false, scansione: { stato: 'CARICATA' } })

      caricaDiff.execute.mockRejectedValueOnce(
        DomainException.businessRuleViolation('COPIA_DIFFERITA_NON_CARICABILE', 'gia caricata')
      )
      expect(await controller.caricaScansione(ID, 'B', REQ).catch(e => e)).toBeInstanceOf(
        ConflictException
      )
      caricaDiff.execute.mockRejectedValueOnce(
        DomainException.notFound('CopiaCartaceaDifferita', ID)
      )
      expect(await controller.caricaScansione(ID, 'B', REQ).catch(e => e)).toBeInstanceOf(
        NotFoundException
      )
    })

    it('conferma dell utente: arriva col suo id ai due casi d uso; il 409 porta il codice in `error`', async () => {
      const conferma = { doppioneConfermato: { nonVerificate: ['A'], principale: 'B' } }
      caricaDiff.execute.mockResolvedValue({ copiaId: 'c9', giaPresente: false })
      await controller.caricaScansione(ID, 'B', REQ, { conferma })
      expect(caricaDiff.execute).toHaveBeenCalledWith('B', ID, { userId: 'u1', ...conferma })

      const mostrata = { nonVerificate: ['A'], principale: 'B' }
      carica.execute.mockRejectedValue(
        richiestaDiConferma('COPIA_CARTACEA_POSSIBILE_DOPPIONE', 'testo', mostrata)
      )
      const corpo = JSON.stringify({ ...JSON.parse(dati), conferma })
      const e = await controller.carica('B', REQ, corpo, file() as any).catch(x => x)
      expect(carica.execute.mock.calls[0][0].conferma).toEqual({ userId: 'u1', ...conferma })
      expect(e).toBeInstanceOf(ConflictException)
      // Il filtro globale espone `error`, non `codice`: senza, l'interfaccia vedrebbe solo «CONFLICT».
      expect(e.getResponse()).toMatchObject({
        error: 'COPIA_CARTACEA_POSSIBILE_DOPPIONE',
        codice: 'COPIA_CARTACEA_POSSIBILE_DOPPIONE',
        message: 'testo',
        details: { conferma: mostrata },
      })
    })

    it('409 «da verificare»: le copie da riconoscere viaggiano in `details`; le risposte si validano', async () => {
      const copie = [{ identificativo: 'fuori-1', caricataDa: 'Trasporti SRL' }]
      caricaDiff.execute.mockRejectedValueOnce(
        new DomainException('testo', 'BUSINESS_RULE_VIOLATION', {
          rule: 'COPIA_CARTACEA_DA_VERIFICARE',
          details: 'testo',
          copie,
        })
      )
      const e = await controller.caricaScansione(ID, 'B', REQ, {}).catch(x => x)
      expect(e.getResponse()).toMatchObject({
        error: 'COPIA_CARTACEA_DA_VERIFICARE',
        details: { copie },
      })
      const con = (conferma: unknown) => JSON.stringify({ ...JSON.parse(dati), conferma })
      carica.execute.mockResolvedValue({ copia: copia(), giaPresente: true })
      const buona = { copiaRiconosciuta: 'fuori-1', copieEscluse: ['a'], ancheSeRegistrata: true }
      await controller.carica('B', REQ, con(buona), file() as any)
      expect(carica.execute.mock.calls[0][0].conferma).toEqual({ userId: 'u1', ...buona })
      for (const cattiva of [
        { copiaRiconosciuta: 'a'.repeat(201) },
        { copiaRiconosciuta: '' },
        { copieEscluse: [''] },
        { copieEscluse: Array(101).fill('a') },
        { altro: true },
      ]) {
        await expect(
          controller.carica('B', REQ, con(cattiva), file() as any)
        ).rejects.toBeInstanceOf(BadRequestException)
      }
    })

    it('GET documento da riconoscere: scarica la copia dell ente non ancora registrata; identificativo non valido = 400', async () => {
      scarica.daRiconoscere.mockResolvedValue({
        nomeFile: 'x.pdf',
        mime: 'application/pdf',
        contenuto: PDF,
      })
      const res = { set: jest.fn(), send: jest.fn() }
      await controller.documentoDaRiconoscere('fuori-1', 'B', REQ, res as any)
      expect(scarica.daRiconoscere).toHaveBeenCalledWith('B', 'fuori-1')
      expect(res.send).toHaveBeenCalledWith(PDF)
      for (const id of ['../x', '..', '', undefined]) {
        await expect(
          controller.documentoDaRiconoscere(id as string, 'B', REQ, res as any)
        ).rejects.toBeInstanceOf(BadRequestException)
      }
      expect(scarica.daRiconoscere).toHaveBeenCalledTimes(1)
    })

    it('salvare in continuita non accetta la conferma: 400', async () => {
      const corpo = JSON.stringify({ ...JSON.parse(datiDiff), conferma: { nuovoInvio: true } })
      await expect(
        controller.salvaScansione('B', REQ, corpo, file() as any)
      ).rejects.toBeInstanceOf(BadRequestException)
    })

    it('DELETE: annulla la scansione; non trovata 404', async () => {
      annullaDiff.execute.mockResolvedValue(undefined)
      expect(await controller.eliminaScansione(ID, 'B', REQ)).toEqual({ eliminata: true })
      expect(annullaDiff.execute).toHaveBeenCalledWith('B', ID)
      annullaDiff.execute.mockRejectedValueOnce(
        DomainException.notFound('CopiaCartaceaDifferita', ID)
      )
      expect(await controller.eliminaScansione(ID, 'B', REQ).catch(e => e)).toBeInstanceOf(
        NotFoundException
      )
    })

    it('consulente VIEWER nell azienda selezionata: 403 su salva, carica ed elimina', async () => {
      ruolo.ruoloEffettivo.mockResolvedValue('VIEWER')
      const chiamate = [
        () => controller.salvaScansione('B', REQ, datiDiff, file() as any),
        () => controller.caricaScansione(ID, 'B', REQ),
        () => controller.eliminaScansione(ID, 'B', REQ),
      ]
      for (const f of chiamate) {
        expect(await f().catch(e => e)).toBeInstanceOf(ForbiddenException)
      }
      expect(salvaDiff.execute).not.toHaveBeenCalled()
      expect(caricaDiff.execute).not.toHaveBeenCalled()
      expect(annullaDiff.execute).not.toHaveBeenCalled()
    })
  })
})
