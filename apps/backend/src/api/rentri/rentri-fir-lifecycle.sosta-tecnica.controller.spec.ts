import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common'
import { validate } from 'class-validator'
import { RentriFirLifecycleController } from './rentri-fir-lifecycle.controller'
import { SostaTecnicaFirRentriDto } from './dto/sosta-tecnica-fir-rentri.dto'
import { FirmaPartenzaFirRentriDto } from './dto/firma-partenza-fir-rentri.dto'
import { DomainException } from '../../domain/shared/domain-exception'
import { HttpExceptionFilter } from '../../core/filters/http-exception.filter'
import { richiestaDiConferma } from '../../application/rentri/richiesta-di-conferma'

/**
 * FIR in viaggio P5 — rotte `POST rentri/fir/:id/sosta-tecnica` e `.../firma-sosta-tecnica`: ruolo effettivo,
 * azienda selezionata, utente, DTO (luogo 1..1000, due date) e mappatura degli errori con `codice` stabile.
 */
describe('RentriFirLifecycleController — sosta tecnica', () => {
  const REQ = { user: { id: 'u1', role: 'ADMIN', tenantId: 'A' } }
  const ruolo = { ruoloEffettivo: jest.fn() }
  const sosta = { invia: jest.fn(), firma: jest.fn(), verifica: jest.fn() }
  let controller: RentriFirLifecycleController

  const dto = (extra: Record<string, unknown> = {}) =>
    Object.assign(new SostaTecnicaFirRentriDto(), {
      luogoStazionamento: 'Area di servizio A1',
      dataOraSospensione: '2026-11-18T10:00:00Z',
      dataOraRipresa: '2026-11-18T12:00:00Z',
      ...extra,
    })

  beforeEach(() => {
    jest.resetAllMocks()
    ruolo.ruoloEffettivo.mockResolvedValue('OPERATOR')
    controller = new RentriFirLifecycleController(
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      { setContext: jest.fn(), debug: jest.fn(), error: jest.fn() } as any,
      ruolo as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any, // AnnotazioneRentriUseCase
      sosta as any,
      {} as any // TrasbordoTotaleRentriUseCase
    )
  })

  describe('POST :id/sosta-tecnica', () => {
    it('passa azienda selezionata, utente, luogo, date e correlationId allo use case', async () => {
      const esito = {
        operazione: 'SostaTecnica',
        statoFormulario: 'FirmaSostaTecnica',
        firma: { esito: 'COMPLETATA', statoFormulario: 'InserimentoAccettazione' },
      }
      sosta.invia.mockResolvedValue(esito)

      const r = await controller.dichiaraSostaTecnica(
        'f',
        dto({ correlationId: 'c1' }),
        'B',
        'u1',
        REQ
      )

      expect(r).toBe(esito)
      expect(sosta.invia).toHaveBeenCalledWith({
        firId: 'f',
        tenantId: 'B',
        luogoStazionamento: 'Area di servizio A1',
        dataOraSospensione: '2026-11-18T10:00:00Z',
        dataOraRipresa: '2026-11-18T12:00:00Z',
        utenteId: 'u1',
        correlationId: 'c1',
      })
    })

    it('consulente VIEWER nell azienda selezionata: 403 e nessuna sosta', async () => {
      ruolo.ruoloEffettivo.mockResolvedValue('VIEWER')

      await expect(
        controller.dichiaraSostaTecnica('f', dto(), 'B', 'u1', REQ)
      ).rejects.toBeInstanceOf(ForbiddenException)

      expect(ruolo.ruoloEffettivo).toHaveBeenCalledWith(REQ.user, 'B')
      expect(sosta.invia).not.toHaveBeenCalled()
    })

    it.each([
      'OPERAZIONE_NON_DISPONIBILE',
      'SOSTA_TECNICA_SOGGETTO_NON_NEL_FIR',
      'SOSTA_TECNICA_DA_FIRMARE',
      'SOSTA_TECNICA_DI_ALTRO_SOGGETTO',
      'SOSTA_TECNICA_IN_VERIFICA',
      'SOSTA_TECNICA_ESITO_INCERTO',
      'SOSTA_TECNICA_REINVIO_DA_CONFERMARE',
      'SOSTA_TECNICA_GIA_REGISTRATA',
      'SESSIONE_FIRMA_IN_CORSO',
    ])('%s: 409 con codice stabile e messaggio per l utente', async codice => {
      sosta.invia.mockRejectedValue(
        DomainException.businessRuleViolation(codice, 'Spiegazione per l utente.')
      )

      const errore = await controller.dichiaraSostaTecnica('f', dto(), 'B', 'u1', REQ).catch(e => e)

      expect(errore).toBeInstanceOf(ConflictException)
      expect(errore.getResponse()).toEqual({
        statusCode: 409,
        codice,
        error: codice,
        message: 'Spiegazione per l utente.',
      })
    })

    it.each(['SOSTA_TECNICA_NON_VALIDA', 'SOSTA_TECNICA_RENTRI_RIFIUTATA'])(
      '%s: 400 con codice stabile',
      async codice => {
        sosta.invia.mockRejectedValue(DomainException.businessRuleViolation(codice, 'Spiegazione.'))

        const errore = await controller
          .dichiaraSostaTecnica('f', dto(), 'B', 'u1', REQ)
          .catch(e => e)

        expect(errore).toBeInstanceOf(BadRequestException)
        expect(errore.getResponse()).toEqual({
          statusCode: 400,
          codice,
          error: codice,
          message: 'Spiegazione.',
        })
      }
    )

    it('FIR inesistente: 404', async () => {
      sosta.invia.mockRejectedValue(DomainException.notFound('FIR', 'f'))
      expect(
        await controller.dichiaraSostaTecnica('f', dto(), 'B', 'u1', REQ).catch(e => e)
      ).toBeInstanceOf(NotFoundException)
    })
  })

  it('la domanda attraversa il filtro globale con `error` e `details.conferma`', async () => {
    const conferma = {
      tentativo: '6b1f8f9e-1111-4222-8333-444455556666',
      pressoEnte: 'a'.repeat(64),
    }
    sosta.invia.mockRejectedValue(
      richiestaDiConferma('SOSTA_TECNICA_REINVIO_DA_CONFERMARE', 'Confermi?', conferma)
    )
    const errore = await controller.dichiaraSostaTecnica('f', dto(), 'B', 'u1', REQ).catch(e => e)
    const res = { status: jest.fn().mockReturnThis(), json: jest.fn() }
    new HttpExceptionFilter({
      setContext: jest.fn(),
      error: jest.fn(),
      warn: jest.fn(),
    } as any).catch(errore, {
      switchToHttp: () => ({
        getResponse: () => res,
        getRequest: () => ({ url: '/x', method: 'POST' }),
      }),
    } as any)
    expect(res.json.mock.calls[0][0]).toMatchObject({
      statusCode: 409,
      error: 'SOSTA_TECNICA_REINVIO_DA_CONFERMARE',
      message: 'Confermi?',
      details: { conferma },
    })
  })

  it('reinvioConfermato passa dal DTO allo use case; il contenuto si valida', async () => {
    const { ValidationPipe } = await import('@nestjs/common')
    const pipe = new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    })
    const valida = (reinvioConfermato: unknown) =>
      pipe.transform(
        { ...dto(), reinvioConfermato },
        { type: 'body', metatype: SostaTecnicaFirRentriDto }
      )
    const conferma = {
      tentativo: '6b1f8f9e-1111-4222-8333-444455556666',
      pressoEnte: 'a'.repeat(64),
    }

    const corpo = await valida(conferma)
    await controller.dichiaraSostaTecnica('f', corpo, 'B', 'u1', REQ)
    expect(sosta.invia.mock.calls[0][0].reinvioConfermato).toEqual(conferma)

    await expect(valida({ ...conferma, tentativo: 'x' })).rejects.toThrow()
    await expect(valida({ ...conferma, pressoEnte: 'a'.repeat(65) })).rejects.toThrow()
    await expect(valida({ tentativo: conferma.tentativo })).rejects.toThrow()
    await expect(valida('si')).rejects.toThrow()
  })

  describe('DTO', () => {
    it('accetta luogo da 1 a 1000 caratteri con le due date', async () => {
      expect(await validate(dto())).toHaveLength(0)
      expect(await validate(dto({ luogoStazionamento: 'x'.repeat(1000) }))).toHaveLength(0)
    })

    it('rifiuta luogo vuoto, mancante o di 1001 caratteri, e date mancanti o non testuali', async () => {
      expect(await validate(dto({ luogoStazionamento: '' }))).not.toHaveLength(0)
      expect(await validate(dto({ luogoStazionamento: undefined }))).not.toHaveLength(0)
      const troppo = await validate(dto({ luogoStazionamento: 'x'.repeat(1001) }))
      expect(troppo).not.toHaveLength(0)
      expect(JSON.stringify(troppo)).toContain('1000')
      expect(await validate(dto({ dataOraSospensione: undefined }))).not.toHaveLength(0)
      expect(await validate(dto({ dataOraRipresa: 42 }))).not.toHaveLength(0)
    })
  })

  describe('POST :id/sosta-tecnica/verifica', () => {
    it('ruolo effettivo nell azienda selezionata, poi solo la verifica con l ente', async () => {
      const esito = { operazione: 'SostaTecnica', esito: 'ASSENTE', richiedeConferma: true }
      sosta.verifica.mockResolvedValue(esito)

      const r = await controller.verificaSostaTecnica('f', { correlationId: 'c1' }, 'B', 'u1', REQ)

      expect(r).toBe(esito)
      expect(ruolo.ruoloEffettivo).toHaveBeenCalledWith(REQ.user, 'B')
      expect(sosta.verifica).toHaveBeenCalledWith({
        firId: 'f',
        tenantId: 'B',
        utenteId: 'u1',
        correlationId: 'c1',
      })
      expect(sosta.invia).not.toHaveBeenCalled()
      expect(sosta.firma).not.toHaveBeenCalled()
    })

    it('VIEWER: 403 e nessuna verifica; IN_VERIFICA e SESSIONE_FIRMA_IN_CORSO: 409 con codice', async () => {
      ruolo.ruoloEffettivo.mockResolvedValueOnce('VIEWER')
      await expect(controller.verificaSostaTecnica('f', {}, 'B', 'u1', REQ)).rejects.toBeInstanceOf(
        ForbiddenException
      )
      expect(sosta.verifica).not.toHaveBeenCalled()

      for (const codice of ['SOSTA_TECNICA_IN_VERIFICA', 'SESSIONE_FIRMA_IN_CORSO']) {
        sosta.verifica.mockRejectedValue(DomainException.businessRuleViolation(codice, 'No.'))
        const errore = await controller.verificaSostaTecnica('f', {}, 'B', 'u1', REQ).catch(e => e)
        expect(errore).toBeInstanceOf(ConflictException)
        expect(errore.getResponse()).toMatchObject({ codice })
      }
    })
  })

  describe('POST :id/firma-sosta-tecnica', () => {
    it('passa nuovaSessione e restituisce l esito della firma', async () => {
      const esito = { esito: 'IN_ATTESA', handle: 'h' }
      sosta.firma.mockResolvedValue(esito)
      const corpo = Object.assign(new FirmaPartenzaFirRentriDto(), {
        nuovaSessione: true,
        correlationId: 'c1',
      })

      const r = await controller.firmaSostaTecnica('f', corpo, 'B', 'u1', REQ)

      expect(r).toBe(esito)
      expect(sosta.firma).toHaveBeenCalledWith({
        firId: 'f',
        tenantId: 'B',
        utenteId: 'u1',
        nuovaSessione: true,
        correlationId: 'c1',
      })
    })

    it('VIEWER: 403; FIRMA_SOSTA_TECNICA_NON_DISPONIBILE: 409 con codice', async () => {
      ruolo.ruoloEffettivo.mockResolvedValueOnce('VIEWER')
      await expect(controller.firmaSostaTecnica('f', {}, 'B', 'u1', REQ)).rejects.toBeInstanceOf(
        ForbiddenException
      )
      expect(sosta.firma).not.toHaveBeenCalled()

      sosta.firma.mockRejectedValue(
        DomainException.businessRuleViolation(
          'FIRMA_SOSTA_TECNICA_NON_DISPONIBILE',
          'Nessuna sosta.'
        )
      )
      const errore = await controller.firmaSostaTecnica('f', {}, 'B', 'u1', REQ).catch(e => e)
      expect(errore).toBeInstanceOf(ConflictException)
      expect(errore.getResponse()).toMatchObject({ codice: 'FIRMA_SOSTA_TECNICA_NON_DISPONIBILE' })
    })

    it('firma rifiutata dall ente: 400 con il messaggio tradotto per la sosta tecnica', async () => {
      sosta.firma.mockRejectedValue(
        DomainException.businessRuleViolation(
          'FIRMA_RENTRI_RIFIUTATA',
          "L'ente ha rifiutato la firma del formulario 1: l'operazione SOSTA_TECNICA NON è stata completata."
        )
      )
      const errore = await controller.firmaSostaTecnica('f', {}, 'B', 'u1', REQ).catch(e => e)
      expect(errore).toBeInstanceOf(BadRequestException)
      expect(String(errore.message)).toContain('sosta tecnica')
    })
  })
})
