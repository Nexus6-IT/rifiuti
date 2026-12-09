/**
 * Elenco di riallineamento dopo la continuita' RENTRI (K8a, piano §5): le voci nate alla chiusura del periodo, con
 * scadenze INDICATIVE (`scadenzaIndicativa: true`, §7 L4). L'esecuzione automatica delle voci e' di K8b.
 */
import {
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Body,
  Req,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common'
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger'
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard'
import { RolesGuard } from '../../auth/guards/roles.guard'
import { Roles } from '../../auth/decorators/roles.decorator'
import { requireRequestTenantId } from '../../core/context/resolve-request-tenant'
import { RichiedeModulo } from '../../core/decorators/richiede-modulo.decorator'
import {
  RiprovaVoceRiallineamentoUseCase,
  SegnaVoceNonDovutaUseCase,
} from '../../application/rentri/continuita/riallineamento/gestisci-voce-riallineamento.use-case'
import {
  comeVoceElenco,
  ElencoRiallineamento,
  LeggiElencoRiallineamentoUseCase,
  VoceElenco,
} from '../../application/rentri/continuita/riallineamento/leggi-elenco.use-case'
import { ElencoRiallineamentoQueryDto, NonDovutaDto } from './dto/riallineamento-rentri.dto'

function utenteRichiesto(req: { user?: { id?: string } }): string {
  const id = req.user?.id
  if (!id) throw new UnauthorizedException()
  return id
}

@ApiTags('rentri')
@ApiBearerAuth()
@Controller('rentri/riallineamento')
@RichiedeModulo('rentri')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('SUPER_ADMIN', 'ADMIN', 'OPERATOR', 'VIEWER')
export class RentriRiallineamentoController {
  constructor(
    private readonly leggi: LeggiElencoRiallineamentoUseCase,
    private readonly nonDovuta: SegnaVoceNonDovutaUseCase,
    private readonly riprova: RiprovaVoceRiallineamentoUseCase
  ) {}

  @Get()
  @ApiOperation({
    summary: 'Elenco di riallineamento di un periodo di continuità',
    description:
      'Le voci del periodo (il più recente se non indicato) più quelle ancora aperte dei periodi precedenti, ' +
      'in ordine di lavorazione, con i conteggi per stato. Le scadenze sono INDICATIVE (`scadenzaIndicativa: true`).',
  })
  @ApiResponse({ status: 200, description: 'Elenco e conteggi' })
  @ApiResponse({ status: 404, description: 'PERIODO_CONTINUITA_NON_TROVATO' })
  async elenco(
    @Query() query: ElencoRiallineamentoQueryDto,
    @Req() req: unknown
  ): Promise<ElencoRiallineamento> {
    return this.leggi.execute(requireRequestTenantId(req), query.periodo)
  }

  @Post(':id/non-dovuta')
  @HttpCode(HttpStatus.OK)
  @Roles('ADMIN')
  @ApiOperation({
    summary: 'Segna una voce come non dovuta',
    description: 'Solo ADMIN, motivo obbligatorio. Da ogni stato non terminale.',
  })
  @ApiResponse({ status: 200, description: 'Voce chiusa come non dovuta' })
  @ApiResponse({ status: 400, description: 'MOTIVO_RIALLINEAMENTO_OBBLIGATORIO' })
  @ApiResponse({ status: 404, description: 'VOCE_RIALLINEAMENTO_NON_TROVATA' })
  @ApiResponse({
    status: 409,
    description: 'RIALLINEAMENTO_STATO_NON_AMMESSO o RIALLINEAMENTO_VOCE_IN_ESECUZIONE',
  })
  async segnaNonDovuta(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: NonDovutaDto,
    @Req() req: { user?: { id?: string } }
  ): Promise<VoceElenco> {
    const voce = await this.nonDovuta.execute({
      tenantId: requireRequestTenantId(req),
      userId: utenteRichiesto(req),
      voceId: id,
      motivo: dto.motivo,
    })
    return comeVoceElenco(voce, voce.periodoId)
  }

  @Post(':id/riprova')
  @HttpCode(HttpStatus.OK)
  @Roles('ADMIN', 'OPERATOR')
  @ApiOperation({
    summary: 'Riprova una voce in errore',
    description: 'La voce in errore torna da fare con i tentativi azzerati.',
  })
  @ApiResponse({ status: 200, description: 'Voce rimessa in coda' })
  @ApiResponse({ status: 404, description: 'VOCE_RIALLINEAMENTO_NON_TROVATA' })
  @ApiResponse({ status: 409, description: 'RIALLINEAMENTO_STATO_NON_AMMESSO' })
  async riprovaVoce(
    @Param('id', ParseUUIDPipe) id: string,
    @Req() req: { user?: { id?: string } }
  ): Promise<VoceElenco> {
    const voce = await this.riprova.execute({
      tenantId: requireRequestTenantId(req),
      userId: utenteRichiesto(req),
      voceId: id,
    })
    return comeVoceElenco(voce, voce.periodoId)
  }
}
