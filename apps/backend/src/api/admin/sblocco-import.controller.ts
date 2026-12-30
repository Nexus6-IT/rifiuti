/**
 * Sblocco dell'invio di un lotto importato (I9): anteprima e sblocco, solo SUPER_ADMIN (Q5), solo con
 * rapporto `CHIUSO` e verbale firmato. L'azienda si indica sempre (`tenantId`) e l'operazione gira nel suo
 * contesto con il client applicativo (RLS). Nessun invio parte da qui: i movimenti sbloccati restano
 * in coda e partono solo col giro di trasmissione, con l'interruttore `RENTRI_REGISTRO_INVII_ATTIVI`.
 *
 * Prefix globale `api/v1` applicato dall'app (NON ripetuto qui).
 */
import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  ForbiddenException,
  HttpCode,
  HttpStatus,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  UnprocessableEntityException,
  UseGuards,
} from '@nestjs/common'
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger'
import {
  RapportoNonTrovatoError,
  VersioneCambiataError,
} from '../../application/migrazione/riconciliazione/errori'
import {
  DataObbligoMancanteError,
  LottoGiaSbloccatoError,
  LottoNonSbloccabileError,
  LottoNonTrovatoError,
  RapportoNonChiusoError,
  VerbaleDecadutoError,
  RegistroNonCollegatoError,
  SbloccoNonConsentitoError,
  SbloccoSenzaConfermaError,
  VerbaleMancanteError,
} from '../../application/migrazione/sblocco/errori-sblocco'
import {
  EsitoSblocco,
  SbloccaLottoUseCase,
} from '../../application/migrazione/sblocco/sblocca-lotto.use-case'
import { DataObbligoNonValidaError } from '../../application/migrazione/sblocco/obbligo-rentri.service'
import { CurrentUser, CurrentUserPayload } from '../../auth/decorators/current-user.decorator'
import { Roles } from '../../auth/decorators/roles.decorator'
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard'
import { RolesGuard } from '../../auth/guards/roles.guard'
import { AnteprimaSbloccoDto, SbloccaLottoDto } from './dto/sblocco.dto'

/** Traduce gli errori dello sblocco in risposte HTTP; il resto passa invariato (500 generico). */
export function comeEccezioneSblocco(e: unknown): unknown {
  if (e instanceof SbloccoNonConsentitoError) return new ForbiddenException(e.message)
  if (e instanceof SbloccoSenzaConfermaError) return new BadRequestException(e.message)
  if (e instanceof LottoNonTrovatoError || e instanceof RapportoNonTrovatoError)
    return new NotFoundException(e.message)
  if (e instanceof LottoGiaSbloccatoError) return new ConflictException(e.message)
  if (e instanceof VerbaleDecadutoError)
    return new ConflictException({
      message: e.message,
      codice: 'VERBALE_DECADUTO',
      error: 'VERBALE_DECADUTO',
    })
  if (e instanceof VersioneCambiataError)
    return new ConflictException({
      message: e.message,
      codice: 'VERSIONE_CAMBIATA',
      error: 'VERSIONE_CAMBIATA',
      versioneAttuale: e.attuale,
    })
  if (
    e instanceof RapportoNonChiusoError ||
    e instanceof VerbaleMancanteError ||
    e instanceof DataObbligoMancanteError ||
    e instanceof RegistroNonCollegatoError ||
    e instanceof DataObbligoNonValidaError ||
    e instanceof LottoNonSbloccabileError
  )
    return new UnprocessableEntityException(e.message)
  return e
}

@ApiTags('admin-import-sblocco')
@ApiBearerAuth()
@Controller('admin/import/lotti')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('SUPER_ADMIN')
export class SbloccoImportController {
  constructor(private readonly sbloccaLotto: SbloccaLottoUseCase) {}

  @Post(':id/sblocca/anteprima')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Conteggi che lo sblocco produrrebbe (GIA_SU_RENTRI, DA_TRASMETTERE, NON_TRASMISSIBILE, FIR): non cambia nulla',
  })
  @ApiResponse({ status: 409, description: 'Versione del rapporto cambiata o lotto gia sbloccato' })
  @ApiResponse({
    status: 422,
    description: 'Rapporto non chiuso, verbale mancante o lotto non sbloccabile',
  })
  async anteprima(
    @Param('id', ParseUUIDPipe) lottoId: string,
    @Body() dto: AnteprimaSbloccoDto,
    @CurrentUser() utente: CurrentUserPayload
  ): Promise<Omit<EsitoSblocco, 'sbloccoId'>> {
    try {
      return await this.sbloccaLotto.anteprima({
        tenantId: dto.tenantId,
        lottoId,
        radiceId: dto.rapportoId,
        versione: dto.versione,
        utenteId: utente.id,
        ruolo: utente.role,
      })
    } catch (e) {
      throw comeEccezioneSblocco(e)
    }
  }

  @Post(':id/sblocca')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "Sblocca l'invio del lotto: classifica le righe, sblocca i FIR e scrive la traccia",
  })
  @ApiResponse({ status: 400, description: 'Conferma esplicita mancante' })
  @ApiResponse({ status: 409, description: 'Versione del rapporto cambiata o lotto gia sbloccato' })
  @ApiResponse({
    status: 422,
    description: 'Rapporto non chiuso, verbale mancante o lotto non sbloccabile',
  })
  async sblocca(
    @Param('id', ParseUUIDPipe) lottoId: string,
    @Body() dto: SbloccaLottoDto,
    @CurrentUser() utente: CurrentUserPayload
  ): Promise<EsitoSblocco> {
    try {
      return await this.sbloccaLotto.sblocca({
        tenantId: dto.tenantId,
        lottoId,
        radiceId: dto.rapportoId,
        versione: dto.versione,
        utenteId: utente.id,
        ruolo: utente.role,
        conferma: dto.conferma,
      })
    } catch (e) {
      throw comeEccezioneSblocco(e)
    }
  }
}
