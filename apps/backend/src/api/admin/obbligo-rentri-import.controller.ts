/** Inizio dell'obbligo RENTRI per azienda (I9, M1): solo SUPER_ADMIN, nessun default. */
import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Put,
  UseGuards,
} from '@nestjs/common'
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger'
import { ObbligoRentriService } from '../../application/migrazione/sblocco/obbligo-rentri.service'
import { CurrentUser, CurrentUserPayload } from '../../auth/decorators/current-user.decorator'
import { Roles } from '../../auth/decorators/roles.decorator'
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard'
import { RolesGuard } from '../../auth/guards/roles.guard'
import { ObbligoRentriDto } from './dto/sblocco.dto'
import { comeEccezioneSblocco } from './sblocco-import.controller'

/** Inizio dell'obbligo di trasmissione del registro a RENTRI per azienda: lo imposta il SUPER_ADMIN, nessun default. */
@ApiTags('admin-import-sblocco')
@ApiBearerAuth()
@Controller('admin/import/aziende/:tenantId/obbligo-rentri')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('SUPER_ADMIN')
export class ObbligoRentriImportController {
  constructor(private readonly obbligo: ObbligoRentriService) {}

  @Get()
  @ApiOperation({
    summary: "Giorno d'inizio dell'obbligo RENTRI dell'azienda (null se non impostato)",
  })
  async leggi(
    @Param('tenantId', ParseUUIDPipe) tenantId: string
  ): Promise<{ obbligoDal: string | null }> {
    try {
      return { obbligoDal: await this.obbligo.leggi(tenantId) }
    } catch (e) {
      throw comeEccezioneSblocco(e)
    }
  }

  @Put()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: "Imposta (o toglie, con null) il giorno d'inizio dell'obbligo RENTRI" })
  async imposta(
    @Param('tenantId', ParseUUIDPipe) tenantId: string,
    @Body() dto: ObbligoRentriDto,
    @CurrentUser() utente: CurrentUserPayload
  ): Promise<{ obbligoDal: string | null }> {
    try {
      return {
        obbligoDal: await this.obbligo.imposta(tenantId, dto.obbligoDal, utente.id, utente.role),
      }
    } catch (e) {
      throw comeEccezioneSblocco(e)
    }
  }
}
