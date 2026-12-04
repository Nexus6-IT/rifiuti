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
import {
  DataObbligoMancanteError,
  LottoGiaSbloccatoError,
  LottoNonSbloccabileError,
  LottoNonTrovatoError,
  RapportoNonChiusoError,
  RegistroNonCollegatoError,
  SbloccoNonConsentitoError,
  SbloccoSenzaConfermaError,
  VerbaleMancanteError,
} from '../../application/migrazione/sblocco/errori-sblocco'
import { SbloccaLottoUseCase } from '../../application/migrazione/sblocco/sblocca-lotto.use-case'
import {
  RapportoNonTrovatoError,
  VersioneCambiataError,
} from '../../application/migrazione/riconciliazione/errori'
import type { CurrentUserPayload } from '../../auth/decorators/current-user.decorator'
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard'
import { RolesGuard } from '../../auth/guards/roles.guard'
import { SbloccaLottoDto, AnteprimaSbloccoDto, ObbligoRentriDto } from './dto/sblocco.dto'
import { comeEccezioneSblocco, SbloccoImportController } from './sblocco-import.controller'

const T = '33333333-3333-4333-8333-333333333333'
const R = '44444444-4444-4444-8444-444444444444'
const L = '55555555-5555-4555-8555-555555555555'
const UTENTE: CurrentUserPayload = {
  id: '11111111-1111-4111-8111-111111111111',
  email: 'super@ignicraft.com',
  tenantId: '22222222-2222-4222-8222-222222222222',
  role: 'SUPER_ADMIN',
  permissions: [],
}

describe('SbloccoImportController', () => {
  let controller: SbloccoImportController
  let caso: Record<string, jest.Mock>

  beforeEach(async () => {
    caso = {
      anteprima: jest.fn().mockResolvedValue({ daTrasmettere: 1 }),
      sblocca: jest.fn().mockResolvedValue({ sbloccoId: 's' }),
    }
    const ref = await Test.createTestingModule({
      controllers: [SbloccoImportController],
      providers: [{ provide: SbloccaLottoUseCase, useValue: caso }],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue({ canActivate: () => true })
      .overrideGuard(RolesGuard)
      .useValue({ canActivate: () => true })
      .compile()
    controller = ref.get(SbloccoImportController)
  })

  it('solo SUPER_ADMIN: il decoratore sta sulla classe', () => {
    expect(Reflect.getMetadata('roles', SbloccoImportController)).toEqual(['SUPER_ADMIN'])
  })

  it('sblocca passa azienda, lotto, rapporto, versione, utente, ruolo e conferma al caso d uso', async () => {
    await controller.sblocca(L, { tenantId: T, rapportoId: R, versione: 2, conferma: true }, UTENTE)
    expect(caso.sblocca).toHaveBeenCalledWith({
      tenantId: T,
      lottoId: L,
      radiceId: R,
      versione: 2,
      utenteId: UTENTE.id,
      ruolo: 'SUPER_ADMIN',
      conferma: true,
    })
  })

  it('l anteprima passa gli stessi dati senza conferma', async () => {
    const r = await controller.anteprima(L, { tenantId: T, rapportoId: R, versione: 2 }, UTENTE)
    expect(r).toEqual({ daTrasmettere: 1 })
    expect(caso.anteprima).toHaveBeenCalledWith({
      tenantId: T,
      lottoId: L,
      radiceId: R,
      versione: 2,
      utenteId: UTENTE.id,
      ruolo: 'SUPER_ADMIN',
    })
  })

  it('gli errori del caso d uso diventano risposte HTTP', async () => {
    const casi: Array<[Error, unknown]> = [
      [new SbloccoNonConsentitoError(), ForbiddenException],
      [new SbloccoSenzaConfermaError(), BadRequestException],
      [new LottoNonTrovatoError(), NotFoundException],
      [new RapportoNonTrovatoError(), NotFoundException],
      [new LottoGiaSbloccatoError(), ConflictException],
      [new VersioneCambiataError(1, 2), ConflictException],
      [new RapportoNonChiusoError('non e chiuso'), UnprocessableEntityException],
      [new VerbaleMancanteError(), UnprocessableEntityException],
      [new DataObbligoMancanteError(), UnprocessableEntityException],
      [new RegistroNonCollegatoError(3), UnprocessableEntityException],
      [new LottoNonSbloccabileError('non ha movimenti ne FIR'), UnprocessableEntityException],
    ]
    for (const [errore, tipo] of casi) {
      caso.sblocca.mockRejectedValueOnce(errore)
      await expect(
        controller.sblocca(L, { tenantId: T, rapportoId: R, versione: 1, conferma: true }, UTENTE)
      ).rejects.toBeInstanceOf(tipo as new (...a: never[]) => Error)
    }
    const sconosciuto = new Error('guasto')
    expect(comeEccezioneSblocco(sconosciuto)).toBe(sconosciuto)
  })

  it('409 di versione cambiata riporta la versione attuale e il codice', () => {
    const e = comeEccezioneSblocco(new VersioneCambiataError(1, 3)) as ConflictException
    expect(e.getResponse()).toMatchObject({ codice: 'VERSIONE_CAMBIATA', versioneAttuale: 3 })
  })

  describe('DTO', () => {
    const valida = async (classe: new () => object, dati: object) =>
      (await validate(plainToInstance(classe, dati))).map(e => e.property)

    it('accetta una richiesta completa e rifiuta dati malformati', async () => {
      expect(
        await valida(SbloccaLottoDto, { tenantId: T, rapportoId: R, versione: 1, conferma: true })
      ).toEqual([])
      expect(
        await valida(SbloccaLottoDto, {
          tenantId: 'x',
          rapportoId: 'y',
          versione: 0,
          conferma: 'si',
        })
      ).toEqual(expect.arrayContaining(['tenantId', 'rapportoId', 'versione', 'conferma']))
      expect(await valida(ObbligoRentriDto, { obbligoDal: '2025-02-13' })).toEqual([])
      expect(await valida(ObbligoRentriDto, { obbligoDal: null })).toEqual([])
      expect(await valida(ObbligoRentriDto, { obbligoDal: '13/02/2025' })).toEqual(['obbligoDal'])
      expect(
        await valida(AnteprimaSbloccoDto, { tenantId: T, rapportoId: R, versione: 1 })
      ).toEqual([])
    })
  })
})
