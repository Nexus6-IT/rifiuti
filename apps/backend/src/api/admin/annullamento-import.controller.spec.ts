import 'reflect-metadata'
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common'
import { Test } from '@nestjs/testing'
import { plainToInstance } from 'class-transformer'
import { validate } from 'class-validator'
import { AnnullaLottoUseCase } from '../../application/migrazione/annullamento/annulla-lotto.use-case'
import {
  AnnullamentoNonConsentitoError,
  AnnullamentoSenzaConfermaError,
  LottoConDipendenzeError,
  LottoNonAnnullabileError,
  LottoSbloccatoError,
  MotivoAnnullamentoMancanteError,
} from '../../application/migrazione/annullamento/errori-annullamento'
import { LottoNonTrovatoError } from '../../application/migrazione/sblocco/errori-sblocco'
import type { CurrentUserPayload } from '../../auth/decorators/current-user.decorator'
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard'
import { RolesGuard } from '../../auth/guards/roles.guard'
import { AnnullaLottoDto, AnteprimaAnnullamentoDto } from './dto/annullamento.dto'
import {
  AnnullamentoImportController,
  comeEccezioneAnnullamento,
} from './annullamento-import.controller'

const T = '33333333-3333-4333-8333-333333333333'
const L = '55555555-5555-4555-8555-555555555555'
const MOTIVO = 'Archivio sbagliato: ricaricare'
const UTENTE: CurrentUserPayload = {
  id: '11111111-1111-4111-8111-111111111111',
  email: 'super@ignicraft.com',
  tenantId: '22222222-2222-4222-8222-222222222222',
  role: 'SUPER_ADMIN',
  permissions: [],
}

describe('AnnullamentoImportController', () => {
  let controller: AnnullamentoImportController
  let caso: Record<string, jest.Mock>

  beforeEach(async () => {
    caso = {
      anteprima: jest.fn().mockResolvedValue({ cancellate: { waste_movements: 2 } }),
      annulla: jest.fn().mockResolvedValue({ annullamentoId: 'a', cancellate: {} }),
      elencaFalliti: jest.fn().mockResolvedValue([{ id: L }]),
    }
    const ref = await Test.createTestingModule({
      controllers: [AnnullamentoImportController],
      providers: [{ provide: AnnullaLottoUseCase, useValue: caso }],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue({ canActivate: () => true })
      .overrideGuard(RolesGuard)
      .useValue({ canActivate: () => true })
      .compile()
    controller = ref.get(AnnullamentoImportController)
  })

  it('solo SUPER_ADMIN: il decoratore sta sulla classe', () => {
    expect(Reflect.getMetadata('roles', AnnullamentoImportController)).toEqual(['SUPER_ADMIN'])
  })

  it('annulla passa azienda, lotto, utente, ruolo, motivo e conferma al caso d uso', async () => {
    await controller.annulla(L, { tenantId: T, motivo: MOTIVO, conferma: true }, UTENTE)
    expect(caso.annulla).toHaveBeenCalledWith({
      tenantId: T,
      lottoId: L,
      utenteId: UTENTE.id,
      ruolo: 'SUPER_ADMIN',
      motivo: MOTIVO,
      conferma: true,
    })
  })

  it('elenca i lotti falliti dell azienda col ruolo dell utente', async () => {
    expect(await controller.falliti(T, UTENTE)).toEqual([{ id: L }])
    expect(caso.elencaFalliti).toHaveBeenCalledWith(T, 'SUPER_ADMIN')
  })

  it('l anteprima passa gli stessi dati senza conferma', async () => {
    const r = await controller.anteprima(L, { tenantId: T, motivo: MOTIVO }, UTENTE)
    expect(r).toEqual({ cancellate: { waste_movements: 2 } })
    expect(caso.anteprima).toHaveBeenCalledWith({
      tenantId: T,
      lottoId: L,
      utenteId: UTENTE.id,
      ruolo: 'SUPER_ADMIN',
      motivo: MOTIVO,
    })
  })

  it('gli errori del caso d uso diventano risposte HTTP', async () => {
    const casi: Array<[Error, unknown]> = [
      [new AnnullamentoNonConsentitoError(), ForbiddenException],
      [new AnnullamentoSenzaConfermaError(), BadRequestException],
      [new MotivoAnnullamentoMancanteError(), BadRequestException],
      [new LottoNonTrovatoError(), NotFoundException],
      [new LottoSbloccatoError(), ConflictException],
      [new LottoConDipendenzeError({ ricopie: 1 }), ConflictException],
      [new LottoNonAnnullabileError('il lotto e gia annullato', true), ConflictException],
      [new LottoNonAnnullabileError('il lotto non e concluso'), UnprocessableEntityException],
    ]
    for (const [errore, tipo] of casi) {
      caso.annulla.mockRejectedValueOnce(errore)
      await expect(
        controller.annulla(L, { tenantId: T, motivo: MOTIVO, conferma: true }, UTENTE)
      ).rejects.toBeInstanceOf(tipo as new (...a: never[]) => Error)
    }
    const sconosciuto = new Error('guasto')
    expect(comeEccezioneAnnullamento(sconosciuto)).toBe(sconosciuto)
  })

  it('il 409 delle dipendenze porta il codice e l elenco per categoria', () => {
    const e = comeEccezioneAnnullamento(
      new LottoConDipendenzeError({ correzioni: 2, legami: 1 })
    ) as ConflictException
    expect(e.getResponse()).toMatchObject({
      codice: 'LOTTO_CON_DIPENDENZE',
      dipendenze: { correzioni: 2, legami: 1 },
    })
  })

  describe('DTO', () => {
    const valida = async (classe: new () => object, dati: object) =>
      (await validate(plainToInstance(classe, dati))).map(e => e.property)

    it('accetta una richiesta completa e rifiuta dati malformati', async () => {
      expect(
        await valida(AnnullaLottoDto, { tenantId: T, motivo: MOTIVO, conferma: true })
      ).toEqual([])
      expect(
        await valida(AnnullaLottoDto, { tenantId: 'x', motivo: 'corto', conferma: 'si' })
      ).toEqual(expect.arrayContaining(['tenantId', 'motivo', 'conferma']))
      expect(
        await valida(AnteprimaAnnullamentoDto, { tenantId: T, motivo: 'x'.repeat(501) })
      ).toEqual(['motivo'])
      expect(await valida(AnteprimaAnnullamentoDto, { tenantId: T, motivo: MOTIVO })).toEqual([])
    })
  })
})
