import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common'
import { validate } from 'class-validator'
import { ValidationPipe } from '@nestjs/common'
import { RiprendiTrasbordoParzialeDto } from './dto/riprendi-trasbordo-parziale.dto'
import { RentriTrasbordoParzialeController } from './rentri-trasbordo-parziale.controller'
import { TrasbordoParzialeFirRentriDto } from './dto/trasbordo-parziale-fir-rentri.dto'
import { DomainException } from '../../domain/shared/domain-exception'

/**
 * FIR in viaggio P7 — rotte del trasbordo parziale: ruolo effettivo, azienda selezionata, utente, DTO e mappatura
 * degli errori con `codice` stabile. Un figlio rimasto a meta' e un esito incerto hanno il loro codice (409), mai
 * un 500 generico.
 */
describe('RentriTrasbordoParzialeController', () => {
  const REQ = { user: { id: 'u1', role: 'ADMIN', tenantId: 'A', email: 'mario@azienda.it' } }
  const ruolo = { ruoloEffettivo: jest.fn() }
  const useCase = { invia: jest.fn(), riprendi: jest.fn(), firma: jest.fn(), legami: jest.fn() }
  let controller: RentriTrasbordoParzialeController

  const dto = (extra: Record<string, unknown> = {}) =>
    Object.assign(new TrasbordoParzialeFirRentriDto(), {
      trasportatoreId: '11111111-1111-4111-8111-111111111111',
      quantitaTrasbordata: 400,
      causale: 'Guasto al mezzo',
      ...extra,
    })

  beforeEach(() => {
    jest.resetAllMocks()
    ruolo.ruoloEffettivo.mockResolvedValue('OPERATOR')
    controller = new RentriTrasbordoParzialeController(
      useCase as any,
      { setContext: jest.fn(), debug: jest.fn(), error: jest.fn() } as any,
      ruolo as any
    )
  })

  describe('POST :id/trasbordo-parziale', () => {
    it('passa azienda selezionata, utente, firmatario e tutti i dati allo use case', async () => {
      const esito = { operazione: 'TrasbordoParziale', figlio: { firId: 'g', numeroFir: 'N' } }
      useCase.invia.mockResolvedValue(esito)

      const r = await controller.dichiaraTrasbordoParziale(
        'f',
        dto({
          rinfusa: false,
          numeroColli: 3,
          verificatoInPartenza: true,
          targaAutomezzo: 'FG456HI',
          conducenteNome: 'Luca',
          conducenteCognome: 'Bianchi',
          targaRimorchio: 'AB123CD',
          percorso: 'A1',
          correlationId: 'c1',
        }),
        'B',
        'u1',
        REQ
      )

      expect(r).toBe(esito)
      expect(useCase.invia).toHaveBeenCalledWith({
        firId: 'f',
        tenantId: 'B',
        trasportatoreId: '11111111-1111-4111-8111-111111111111',
        quantitaTrasbordata: 400,
        causale: 'Guasto al mezzo',
        numeroColli: 3,
        datiViaggio: {
          rinfusa: false,
          verificatoInPartenza: true,
          targaAutomezzo: 'FG456HI',
          conducenteNome: 'Luca',
          conducenteCognome: 'Bianchi',
          targaRimorchio: 'AB123CD',
          percorso: 'A1',
        },
        utenteId: 'u1',
        firmatario: 'mario@azienda.it',
        correlationId: 'c1',
      })
    })

    it('reinvioConfermato passa dal DTO (whitelist) allo use case', async () => {
      const conferma = {
        tentativo: '6b1f8f9e-1111-4222-8333-444455556666',
        pressoEnte: 'a'.repeat(64),
      }
      const corpo = await new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }).transform(
        { ...dto(), reinvioConfermato: conferma },
        { type: 'body', metatype: TrasbordoParzialeFirRentriDto }
      )
      await controller.dichiaraTrasbordoParziale('f', corpo, 'B', 'u1', REQ)
      expect(useCase.invia.mock.calls[0][0].reinvioConfermato).toEqual(conferma)
    })

    it('consulente VIEWER nell azienda selezionata: 403 e nessun trasbordo', async () => {
      ruolo.ruoloEffettivo.mockResolvedValue('VIEWER')
      await expect(
        controller.dichiaraTrasbordoParziale('f', dto(), 'B', 'u1', REQ)
      ).rejects.toBeInstanceOf(ForbiddenException)
      expect(ruolo.ruoloEffettivo).toHaveBeenCalledWith(REQ.user, 'B')
      expect(useCase.invia).not.toHaveBeenCalled()
    })

    it.each([
      'OPERAZIONE_NON_DISPONIBILE',
      'TRASBORDO_PARZIALE_SOGGETTO_NON_NEL_FIR',
      'TRASBORDO_PARZIALE_SENZA_NUMERO_VIDIMATO',
      'TRASBORDO_PARZIALE_DA_FIRMARE',
      'TRASBORDO_PARZIALE_IN_VERIFICA',
      'TRASBORDO_PARZIALE_REINVIO_DA_CONFERMARE',
      'TRASBORDO_PARZIALE_GIA_REGISTRATO',
      'TRASBORDO_PARZIALE_FIGLIO_NON_DICHIARATO',
      'TRASBORDO_PARZIALE_FIGLIO_NON_EMESSO',
      'TRASBORDO_PARZIALE_FIGLIO_NON_TRASMESSO',
      'TRASBORDO_PARZIALE_FIGLIO_ANNULLATO',
      'TRASBORDO_PARZIALE_ESITO_INCERTO',
      'SESSIONE_FIRMA_IN_CORSO',
    ])('%s: 409 con codice stabile e messaggio per l utente', async codice => {
      useCase.invia.mockRejectedValue(
        DomainException.businessRuleViolation(codice, 'Spiegazione per l utente.')
      )
      const errore = await controller
        .dichiaraTrasbordoParziale('f', dto(), 'B', 'u1', REQ)
        .catch(e => e)
      expect(errore).toBeInstanceOf(ConflictException)
      expect(errore.getResponse()).toEqual({
        statusCode: 409,
        codice,
        error: codice,
        message: 'Spiegazione per l utente.',
      })
    })

    it.each([
      'TRASBORDO_PARZIALE_NON_VALIDO',
      'TRASBORDO_PARZIALE_RENTRI_RIFIUTATO',
      'TRASBORDO_PARZIALE_FIGLIO_NON_CREATO',
    ])('%s: 400 con codice stabile', async codice => {
      useCase.invia.mockRejectedValue(DomainException.businessRuleViolation(codice, 'Spiegazione.'))
      const errore = await controller
        .dichiaraTrasbordoParziale('f', dto(), 'B', 'u1', REQ)
        .catch(e => e)
      expect(errore).toBeInstanceOf(BadRequestException)
      expect(errore.getResponse()).toEqual({
        statusCode: 400,
        codice,
        error: codice,
        message: 'Spiegazione.',
      })
    })

    it('FIR o trasportatore inesistente: 404', async () => {
      useCase.invia.mockRejectedValue(DomainException.notFound('Trasportatore', 't'))
      expect(
        await controller.dichiaraTrasbordoParziale('f', dto(), 'B', 'u1', REQ).catch(e => e)
      ).toBeInstanceOf(NotFoundException)
    })
  })

  describe('POST :id/trasbordo-parziale/:figlioId/riprendi', () => {
    it('reinvioConfermato passa dal DTO allo use case e il 409 porta details.conferma', async () => {
      const pipe = new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      })
      const conferma = {
        tentativo: '6b1f8f9e-1111-4222-8333-444455556666',
        pressoEnte: 'a'.repeat(64),
      }
      const valida = (corpo: unknown) =>
        pipe.transform(corpo, { type: 'body', metatype: RiprendiTrasbordoParzialeDto })
      useCase.riprendi.mockRejectedValue(
        new DomainException('Domanda.', 'BUSINESS_RULE_VIOLATION', {
          rule: 'TRASBORDO_PARZIALE_REINVIO_DA_CONFERMARE',
          details: 'Domanda.',
          conferma,
        })
      )

      const corpo = await valida({ reinvioConfermato: conferma, nuovaSessione: true })
      const errore = await controller
        .riprendiTrasbordoParziale('f', 'g', corpo, 'B', 'u1', REQ)
        .catch(e => e)

      expect(useCase.riprendi.mock.calls[0][0].reinvioConfermato).toEqual(conferma)
      expect(errore).toBeInstanceOf(ConflictException)
      expect(errore.getResponse()).toMatchObject({ details: { conferma } })
      await expect(valida({ reinvioConfermato: { tentativo: 'x' } })).rejects.toThrow()
    })

    it('riprende LO STESSO figlio, con azienda selezionata, utente e firmatario', async () => {
      useCase.riprendi.mockResolvedValue({ operazione: 'TrasbordoParziale' })
      await controller.riprendiTrasbordoParziale('f', 'g', { correlationId: 'c1' }, 'B', 'u1', REQ)
      expect(useCase.riprendi).toHaveBeenCalledWith({
        firId: 'f',
        tenantId: 'B',
        figlioFirId: 'g',
        utenteId: 'u1',
        firmatario: 'mario@azienda.it',
        correlationId: 'c1',
      })
    })

    it('VIEWER: 403 e nessuna ripresa', async () => {
      ruolo.ruoloEffettivo.mockResolvedValue('VIEWER')
      await expect(
        controller.riprendiTrasbordoParziale('f', 'g', {}, 'B', 'u1', REQ)
      ).rejects.toBeInstanceOf(ForbiddenException)
      expect(useCase.riprendi).not.toHaveBeenCalled()
    })

    it('un figlio non di questo FIR: 404', async () => {
      useCase.riprendi.mockRejectedValue(DomainException.notFound('FIR figlio', 'g'))
      expect(
        await controller.riprendiTrasbordoParziale('f', 'g', {}, 'B', 'u1', REQ).catch(e => e)
      ).toBeInstanceOf(NotFoundException)
    })
  })

  describe('POST :id/firma-trasbordo-parziale', () => {
    it('passa utente, nuovaSessione e correlationId', async () => {
      useCase.firma.mockResolvedValue({ esito: 'IN_ATTESA' })
      await controller.firmaTrasbordoParziale(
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

    it.each([
      'FIRMA_TRASBORDO_PARZIALE_NON_DISPONIBILE',
      'TRASBORDO_PARZIALE_DI_ALTRO_SOGGETTO',
      'SESSIONE_FIRMA_IN_CORSO',
    ])('%s: 409', async codice => {
      useCase.firma.mockRejectedValue(DomainException.businessRuleViolation(codice, 'x'))
      const errore = await controller.firmaTrasbordoParziale('f', {}, 'B', 'u1', REQ).catch(e => e)
      expect(errore).toBeInstanceOf(ConflictException)
      expect(errore.getResponse()).toMatchObject({ codice })
    })
  })

  describe('GET :id/trasbordi-parziali', () => {
    it('legge i legami per l azienda selezionata', async () => {
      useCase.legami.mockResolvedValue({ origine: null, figli: [] })
      expect(await controller.legami('f', 'B')).toEqual({ origine: null, figli: [] })
      expect(useCase.legami).toHaveBeenCalledWith('f', 'B')
    })

    it('FIR inesistente: 404', async () => {
      useCase.legami.mockRejectedValue(DomainException.notFound('FIR', 'f'))
      expect(await controller.legami('f', 'B').catch(e => e)).toBeInstanceOf(NotFoundException)
    })
  })

  describe('DTO', () => {
    it('accetta i dati minimi e i limiti', async () => {
      expect(await validate(dto())).toHaveLength(0)
      expect(
        await validate(
          dto({
            quantitaTrasbordata: 0.01,
            causale: 'x'.repeat(1000),
            numeroColli: 99999,
            conducenteNome: 'x'.repeat(50),
            targaRimorchio: 'x'.repeat(10),
            percorso: 'x'.repeat(250),
          })
        )
      ).toHaveLength(0)
    })

    it('rifiuta trasportatore non UUID, quantita non positiva o con troppi decimali, causale vuota o troppo lunga', async () => {
      expect(await validate(dto({ trasportatoreId: 'abc' }))).not.toHaveLength(0)
      expect(await validate(dto({ trasportatoreId: undefined }))).not.toHaveLength(0)
      expect(await validate(dto({ quantitaTrasbordata: 0 }))).not.toHaveLength(0)
      expect(await validate(dto({ quantitaTrasbordata: -1 }))).not.toHaveLength(0)
      expect(await validate(dto({ quantitaTrasbordata: 1.234 }))).not.toHaveLength(0)
      expect(await validate(dto({ quantitaTrasbordata: '400' }))).not.toHaveLength(0)
      expect(await validate(dto({ causale: '' }))).not.toHaveLength(0)
      expect(await validate(dto({ causale: 'x'.repeat(1001) }))).not.toHaveLength(0)
      expect(await validate(dto({ numeroColli: 1.5 }))).not.toHaveLength(0)
      expect(await validate(dto({ targaAutomezzo: 'x'.repeat(11) }))).not.toHaveLength(0)
    })
  })
})
