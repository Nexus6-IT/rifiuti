import { Controller, Get, Query, Req, UseGuards, HttpCode, HttpStatus } from '@nestjs/common'
import { ApiTags, ApiOperation, ApiResponse, ApiBearerAuth } from '@nestjs/swagger'
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard'
import { requireRequestTenantId } from '../../core/context/resolve-request-tenant'
import { EsgService } from './esg.service'
import { RichiedeModulo } from '../../core/decorators/richiede-modulo.decorator'
import { aIstanteDelPeriodo, daIstanteDelPeriodo } from '../../core/time/anno-italiano'

/**
 * ESG Controller — report ambientale (CO₂ evitata, % recupero) dal dato RENTRI.
 */
@ApiTags('esg')
@Controller('esg')
@RichiedeModulo('esg')
@UseGuards(JwtAuthGuard)
@ApiBearerAuth()
export class EsgController {
  constructor(private readonly esgService: EsgService) {}

  @Get('report')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Report ESG ambientale del tenant',
    description:
      'Indicatori derivati dai FIR: tasso di recupero, kg deviati da discarica e CO₂ evitata stimata. ' +
      'I fattori CO₂ sono indicativi (vedi emission-factors).',
  })
  @ApiResponse({ status: 200, description: 'Report ESG' })
  async getReport(
    @Req() req: any,
    @Query('startDate') startDate?: string,
    @Query('endDate') endDate?: string
  ) {
    return this.esgService.getEnvironmentalReport(requireRequestTenantId(req), {
      startDate: startDate ? daIstanteDelPeriodo(startDate) : undefined,
      endDate: endDate ? aIstanteDelPeriodo(endDate) : undefined,
    })
  }
}
