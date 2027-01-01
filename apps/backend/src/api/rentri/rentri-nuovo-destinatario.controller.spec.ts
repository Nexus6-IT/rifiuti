import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common'
import { validate } from 'class-validator'
import { ValidationPipe } from '@nestjs/common'
import { RentriNuovoDestinatarioController } from './rentri-nuovo-destinatario.controller'
import { NuovoDestinatarioFirRentriDto } from './dto/nuovo-destinatario-fir-rentri.dto'
import { DomainException } from '../../domain/shared/domain-exception'

/**
 * FIR in viaggio P8 — rotte del nuovo destinatario: ruolo effettivo, azienda selezionata, utente, DTO e mappatura
 * degli errori con `codice` stabile. Un esito incerto e una firma non disponibile hanno il loro codice (409), mai un
 * 500 generico.
 */
describe('RentriNuovoDestinatarioController', () => {
  const REQ = { user: { id: 'u1', role: 'ADMIN', tenantId: 'A', email: 'mario@azienda.it' } }
  const ruolo = { ruoloEffettivo: jest.fn() }
  const useCase = { invia: jest.fn(), firma: jest.fn(), verifica: jest.fn(), elenca: jest.fn() }
  let controller: RentriNuovoDestinatarioController

  const dto = (extra: Record<string, unknown> = {}) =>
    Object.assign(new NuovoDestinatarioFirRentriDto(), {
      destinatarioId: '11111111-1111-4111-8111-111111111111',
      ...extra,
    })

  beforeEach(() => {
    jest.resetAllMocks()
    ruolo.ruoloEffettivo.mockResolvedValue('OPERATOR')
    controller = new RentriNuovoDestinatarioController(
      useCase as any,
      { setContext: jest.fn(), debug: jest.fn(), error: jest.fn() } as any,
      ruolo as any
    )
  })

  describe('POST :id/destinatario-successivo', () => {
    it('reinvioConfermato passa dal DTO allo use case e il 409 porta details.conferma', async () => {
      const conferma = {
        tentativo: '6b1f8f9e-1111-4222-8333-444455556666',
        pressoEnte: 'a'.repeat(64),
      }
      const corpo = await new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }).transform(
        { ...{ ...dto() }, reinvioConfermato: conferma },
        { type: 'body', metatype: NuovoDestinatarioFirRentriDto }
      )
      useCase.invia.mockRejectedValue(
        new DomainException('Domanda.', 'BUSINESS_RULE_VIOLATION', {
          rule: 'NUOVO_DESTINATARIO_REINVIO_DA_CONFERMARE',
          details: 'Domanda.',
          conferma,
        })
      )

      const errore = await controller
        .indicaNuovoDestinatario('f', corpo, 'B', 'u1', REQ)
        .catch(e => e)

      expect(useCase.invia.mock.calls[0][0].reinvioConfermato).toEqual(conferma)
      expect(errore).toBeInstanceOf(ConflictException)
      expect(errore.getResponse()).toMatchObject({ details: { conferma } })
    })

    it('passa azienda selezionata, utente e dati allo use case', async () => {
      const esito = { operazione: 'NuovoDestinatario' }
      useCase.invia.mockResolvedValue(esito)

      const r = await controller.indicaNuovoDestinatario(
        'f',
        dto({ sedeId: '22222222-2222-4222-8222-222222222222', correlationId: 'c1' }),
        'B',
        'u1',
        REQ
      )

      expect(r).toBe(esito)
      expect(useCase.invia).toHaveBeenCalledWith({
        firId: 'f',
        tenantId: 'B',
        destinatarioId: '11111111-1111-4111-8111-111111111111',
        sedeId: '22222222-2222-4222-8222-222222222222',
        utenteId: 'u1',
        correlationId: 'c1',
      })
    })

    it('consulente VIEWER nell azienda selezionata: 403 e nessun invio', async () => {
      ruolo.ruoloEffettivo.mockResolvedValue('VIEWER')
      await expect(
        controller.indicaNuovoDestinatario('f', dto(), 'B', 'u1', REQ)
      ).rejects.toBeInstanceOf(ForbiddenException)
      expect(ruolo.ruoloEffettivo).toHaveBeenCalledWith(REQ.user, 'B')
      expect(useCase.invia).not.toHaveBeenCalled()
    })

    it.each([
      'OPERAZIONE_NON_DISPONIBILE',
      'NUOVO_DESTINATARIO_SOGGETTO_NON_NEL_FIR',
      'NUOVO_DESTINATARIO_DA_FIRMARE',
      'NUOVO_DESTINATARIO_DI_ALTRO_SOGGETTO',
      'NUOVO_DESTINATARIO_IN_VERIFICA',
      'NUOVO_DESTINATARIO_REINVIO_DA_CONFERMARE',
      'NUOVO_DESTINATARIO_GIA_REGISTRATO',
      'NUOVO_DESTINATARIO_ESITO_INCERTO',
      'SESSIONE_FIRMA_IN_CORSO',
    ])('%s: 409 con codice stabile e messaggio per l utente', async codice => {
      useCase.invia.mockRejectedValue(
        DomainException.businessRuleViolation(codice, 'Spiegazione per l utente.')
      )
      const errore = await controller
        .indicaNuovoDestinatario('f', dto(), 'B', 'u1', REQ)
        .catch(e => e)
      expect(errore).toBeInstanceOf(ConflictException)
      expect(errore.getResponse()).toEqual({
        statusCode: 409,
        codice,
        error: codice,
        message: 'Spiegazione per l utente.',
      })
    })

    it.each(['NUOVO_DESTINATARIO_NON_VALIDO', 'NUOVO_DESTINATARIO_RENTRI_RIFIUTATO'])(
      '%s: 400 con codice stabile',
      async codice => {
        useCase.invia.mockRejectedValue(
          DomainException.businessRuleViolation(codice, 'Spiegazione.')
        )
        const errore = await controller
          .indicaNuovoDestinatario('f', dto(), 'B', 'u1', REQ)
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

    it('FIR o destinatario inesistente: 404', async () => {
      useCase.invia.mockRejectedValue(DomainException.notFound('Destinatario', 'd'))
      expect(
        await controller.indicaNuovoDestinatario('f', dto(), 'B', 'u1', REQ).catch(e => e)
      ).toBeInstanceOf(NotFoundException)
    })

    it('DTO: serve un id di destinatario valido; sede e correlationId opzionali', async () => {
      expect(await validate(dto())).toHaveLength(0)
      expect(await validate(dto({ destinatarioId: 'non-un-uuid' }))).not.toHaveLength(0)
      expect(await validate(dto({ destinatarioId: undefined }))).not.toHaveLength(0)
      expect(await validate(dto({ sedeId: 'x' }))).not.toHaveLength(0)
    })
  })

  describe('POST :id/firma-destinatario-successivo', () => {
    it('passa utente, nuovaSessione e correlationId', async () => {
      useCase.firma.mockResolvedValue({ esito: 'IN_ATTESA' })
      await controller.firmaNuovoDestinatario(
        'f',
        { nuovaSessione: true, correlationId: 'c1' },
        'B',
        'u1',
        REQ
      )
      expect(useCase.firma).toHaveBeenCalledWith({
        firId: 'f',
        tenantId: 'B',
        utenteId: 'u1',
        nuovaSessione: true,
        correlationId: 'c1',
      })
    })

    it('VIEWER: 403; firma non disponibile: 409 con codice', async () => {
      ruolo.ruoloEffettivo.mockResolvedValue('VIEWER')
      await expect(
        controller.firmaNuovoDestinatario('f', {}, 'B', 'u1', REQ)
      ).rejects.toBeInstanceOf(ForbiddenException)
      expect(useCase.firma).not.toHaveBeenCalled()

      ruolo.ruoloEffettivo.mockResolvedValue('OPERATOR')
      useCase.firma.mockRejectedValue(
        DomainException.businessRuleViolation('FIRMA_DESTINATARIO_SUCCESSIVO_NON_DISPONIBILE', 'x')
      )
      const errore = await controller.firmaNuovoDestinatario('f', {}, 'B', 'u1', REQ).catch(e => e)
      expect(errore).toBeInstanceOf(ConflictException)
      expect(errore.getResponse()).toMatchObject({
        codice: 'FIRMA_DESTINATARIO_SUCCESSIVO_NON_DISPONIBILE',
      })
    })
  })

  describe('POST :id/destinatario-successivo/verifica', () => {
    it('passa azienda, utente e correlationId; VIEWER: 403', async () => {
      useCase.verifica.mockResolvedValue({ esito: 'PRESENTE' })
      await controller.verificaNuovoDestinatario('f', { correlationId: 'c1' }, 'B', 'u1', REQ)
      expect(useCase.verifica).toHaveBeenCalledWith({
        firId: 'f',
        tenantId: 'B',
        utenteId: 'u1',
        correlationId: 'c1',
      })

      ruolo.ruoloEffettivo.mockResolvedValue('VIEWER')
      useCase.verifica.mockClear()
      await expect(
        controller.verificaNuovoDestinatario('f', {}, 'B', 'u1', REQ)
      ).rejects.toBeInstanceOf(ForbiddenException)
      expect(useCase.verifica).not.toHaveBeenCalled()
    })

    it('ancora in verifica: 409 con codice', async () => {
      useCase.verifica.mockRejectedValue(
        DomainException.businessRuleViolation('NUOVO_DESTINATARIO_IN_VERIFICA', 'Riprova.')
      )
      const errore = await controller
        .verificaNuovoDestinatario('f', {}, 'B', 'u1', REQ)
        .catch(e => e)
      expect(errore).toBeInstanceOf(ConflictException)
    })
  })

  describe('GET :id/destinatari-successivi', () => {
    it('restituisce la vista senza corpo ne ids interni; nessuna chiamata all ente', async () => {
      useCase.elenca.mockResolvedValue([
        {
          id: 'x',
          tenantId: 'B',
          firId: 'f',
          ordine: 1,
          destinatarioId: 'dest',
          sedeId: 'sede',
          denominazione: 'Recuperi Nord Srl',
          codiceFiscale: '01234567890',
          numIscrSito: null,
          indirizzo: 'Via Roma 1',
          corpo: { segreto: true },
          eventoInvioId: 'e',
          annullato: false,
          createdAt: new Date('2026-12-01T10:00:00Z'),
        },
      ])
      const r = await controller.elencaDestinatariSuccessivi('f', 'B')
      expect(useCase.elenca).toHaveBeenCalledWith('f', 'B')
      expect(r).toEqual({
        destinatari: [
          {
            ordine: 1,
            denominazione: 'Recuperi Nord Srl',
            codiceFiscale: '01234567890',
            numIscrSito: null,
            indirizzo: 'Via Roma 1',
            annullato: false,
            creatoIl: new Date('2026-12-01T10:00:00Z'),
          },
        ],
      })
    })

    it('FIR di un altro tenant: non autorizzato; inesistente: 404', async () => {
      useCase.elenca.mockRejectedValue(new DomainException('no', 'UNAUTHORIZED'))
      await expect(controller.elencaDestinatariSuccessivi('f', 'B')).rejects.toBeDefined()
      useCase.elenca.mockRejectedValue(DomainException.notFound('FIR', 'f'))
      expect(await controller.elencaDestinatariSuccessivi('f', 'B').catch(e => e)).toBeInstanceOf(
        NotFoundException
      )
    })
  })
})
