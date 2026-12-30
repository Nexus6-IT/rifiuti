/**
 * Annullamento di un lotto di import (I10): anteprima e annullamento, solo SUPER_ADMIN (Q6). L'azienda si
 * indica sempre (`tenantId`) e l'operazione gira nel suo contesto con il client applicativo (RLS). Si annulla
 * solo se NULLA dipende dal lotto e nessuna riga e' stata sbloccata: altrimenti 409 con l'elenco delle
 * dipendenze. Le righe importate le cancella solo la funzione `annulla_lotto_import` del database.
 *
 * Prefix globale `api/v1` applicato dall'app (NON ripetuto qui).
 */
import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Get,
  ForbiddenException,
  HttpCode,
  HttpStatus,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Query,
  Post,
  UnprocessableEntityException,
  UseGuards,
} from '@nestjs/common'
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger'
import {
  AnnullaLottoUseCase,
  AnteprimaAnnullamento,
  EsitoAnnullamento,
  LottoFallito,
} from '../../application/migrazione/annullamento/annulla-lotto.use-case'
import {
  AnnullamentoNonConsentitoError,
  AnnullamentoSenzaConfermaError,
  LottoConDipendenzeError,
  LottoNonAnnullabileError,
  LottoSbloccatoError,
  MotivoAnnullamentoMancanteError,
} from '../../application/migrazione/annullamento/errori-annullamento'
import { LottoNonTrovatoError } from '../../application/migrazione/sblocco/errori-sblocco'
import { CurrentUser, CurrentUserPayload } from '../../auth/decorators/current-user.decorator'
import { Roles } from '../../auth/decorators/roles.decorator'
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard'
import { RolesGuard } from '../../auth/guards/roles.guard'
import { AnnullaLottoDto, AnteprimaAnnullamentoDto } from './dto/annullamento.dto'

/** Traduce gli errori dell'annullamento in risposte HTTP; il resto passa invariato (500 generico). */
export function comeEccezioneAnnullamento(e: unknown): unknown {
  if (e instanceof AnnullamentoNonConsentitoError) return new ForbiddenException(e.message)
  if (e instanceof AnnullamentoSenzaConfermaError || e instanceof MotivoAnnullamentoMancanteError)
    return new BadRequestException(e.message)
  if (e instanceof LottoNonTrovatoError) return new NotFoundException(e.message)
  if (e instanceof LottoConDipendenzeError)
    return new ConflictException({
      message: e.message,
      codice: 'LOTTO_CON_DIPENDENZE',
      error: 'LOTTO_CON_DIPENDENZE',
      dipendenze: e.dipendenze,
      details: { dipendenze: e.dipendenze },
    })
  if (e instanceof LottoSbloccatoError)
    return new ConflictException({
      message: e.message,
      codice: 'LOTTO_SBLOCCATO',
      error: 'LOTTO_SBLOCCATO',
    })
  if (e instanceof LottoNonAnnullabileError)
    return e.giaAnnullato
      ? new ConflictException({
          message: e.message,
          codice: 'LOTTO_GIA_ANNULLATO',
          error: 'LOTTO_GIA_ANNULLATO',
        })
      : new UnprocessableEntityException(e.message)
  return e
}

@ApiTags('admin-import-annullamento')
@ApiBearerAuth()
@Controller('admin/import/lotti')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('SUPER_ADMIN')
export class AnnullamentoImportController {
  constructor(private readonly annullaLotto: AnnullaLottoUseCase) {}

  @Get('falliti')
  @ApiOperation({
    summary: "I lotti FALLITO dell'azienda (non stanno in nessun rapporto): si annullano da qui",
  })
  async falliti(
    @Query('tenantId', ParseUUIDPipe) tenantId: string,
    @CurrentUser() utente: CurrentUserPayload
  ): Promise<LottoFallito[]> {
    try {
      return await this.annullaLotto.elencaFalliti(tenantId, utente.role)
    } catch (e) {
      throw comeEccezioneAnnullamento(e)
    }
  }

  @Post(':id/annulla/anteprima')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Righe che l annullamento cancellerebbe, per tabella, o le dipendenze che lo impediscono: non cambia nulla',
  })
  @ApiResponse({ status: 409, description: 'Lotto con dipendenze, sbloccato o gia annullato' })
  @ApiResponse({ status: 422, description: 'Lotto non concluso' })
  async anteprima(
    @Param('id', ParseUUIDPipe) lottoId: string,
    @Body() dto: AnteprimaAnnullamentoDto,
    @CurrentUser() utente: CurrentUserPayload
  ): Promise<AnteprimaAnnullamento> {
    try {
      return await this.annullaLotto.anteprima({
        tenantId: dto.tenantId,
        lottoId,
        utenteId: utente.id,
        ruolo: utente.role,
        motivo: dto.motivo,
      })
    } catch (e) {
      throw comeEccezioneAnnullamento(e)
    }
  }

  @Post(':id/annulla')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Annulla il lotto: cancella le righe importate, porta il lotto ANNULLATO e scrive la traccia',
  })
  @ApiResponse({ status: 400, description: 'Conferma o motivo mancanti' })
  @ApiResponse({ status: 409, description: 'Lotto con dipendenze, sbloccato o gia annullato' })
  @ApiResponse({ status: 422, description: 'Lotto non concluso' })
  async annulla(
    @Param('id', ParseUUIDPipe) lottoId: string,
    @Body() dto: AnnullaLottoDto,
    @CurrentUser() utente: CurrentUserPayload
  ): Promise<EsitoAnnullamento> {
    try {
      return await this.annullaLotto.annulla({
        tenantId: dto.tenantId,
        lottoId,
        utenteId: utente.id,
        ruolo: utente.role,
        motivo: dto.motivo,
        conferma: dto.conferma,
      })
    } catch (e) {
      throw comeEccezioneAnnullamento(e)
    }
  }
}
