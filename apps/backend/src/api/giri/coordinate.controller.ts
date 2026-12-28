import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common'
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger'
import { CoordinateSediService } from '../../application/giri/coordinate/coordinate-sedi.service'
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard'
import { requireRequestTenantId } from '../../core/context/resolve-request-tenant'
import { RichiedeModulo } from '../../core/decorators/richiede-modulo.decorator'
import { richiediRuoloEffettivo } from '../me/richiedi-ruolo-effettivo'
import { RuoloEffettivoService } from '../me/ruolo-effettivo.service'
import { RUOLI_SCRITTURA_RITIRI } from '../ritiri/ruoli-ritiri'
import { ElencoCoordinateQueryDto, PuntoManualeDto } from './dto/coordinate.dto'

/**
 * Coordinate delle sedi per la pianificazione dei giri. Azienda SELEZIONATA; lettura di tutti i ruoli,
 * scrittura sul ruolo EFFETTIVO come i ritiri (SUPER_ADMIN, ADMIN, OPERATOR).
 */
@ApiTags('giri')
@Controller('giri/coordinate')
@RichiedeModulo('ritiri')
@UseGuards(JwtAuthGuard)
@ApiBearerAuth()
export class CoordinateController {
  constructor(
    private readonly coordinate: CoordinateSediService,
    private readonly membership: RuoloEffettivoService
  ) {}

  @Get()
  @ApiOperation({ summary: 'Sedi dei produttori con le coordinate (predefinito: da sistemare)' })
  async elenca(@Req() req: any, @Query() query: ElencoCoordinateQueryDto) {
    const tenantId = requireRequestTenantId(req)
    return { sedi: await this.coordinate.elenca(tenantId, query.filtro ?? 'da-sistemare') }
  }

  @Put(':sedeId')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Mette o conferma a mano il punto di una sede' })
  @ApiResponse({ status: 404, description: 'SEDE_NON_TROVATA' })
  async imposta(
    @Req() req: any,
    @Param('sedeId', ParseUUIDPipe) sedeId: string,
    @Body() dto: PuntoManualeDto
  ) {
    const tenantId = requireRequestTenantId(req)
    await richiediRuoloEffettivo(this.membership, req.user, tenantId, RUOLI_SCRITTURA_RITIRI)
    return this.coordinate.impostaManuale(tenantId, sedeId, {
      lat: dto.latitudine,
      lon: dto.longitudine,
    })
  }

  @Post(':sedeId/ricalcola')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Azzera il punto di una sede: lo ricalcola il prossimo giro del job' })
  @ApiResponse({ status: 404, description: 'SEDE_NON_TROVATA' })
  async ricalcola(@Req() req: any, @Param('sedeId', ParseUUIDPipe) sedeId: string) {
    const tenantId = requireRequestTenantId(req)
    await richiediRuoloEffettivo(this.membership, req.user, tenantId, RUOLI_SCRITTURA_RITIRI)
    return this.coordinate.ricalcola(tenantId, sedeId)
  }
}
