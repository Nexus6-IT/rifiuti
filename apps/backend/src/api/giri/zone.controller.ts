import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common'
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger'
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard'
import { requireRequestTenantId } from '../../core/context/resolve-request-tenant'
import { RichiedeModulo } from '../../core/decorators/richiede-modulo.decorator'
import { ComuniService } from '../../application/giri/zone/comuni.service'
import { DepositiService } from '../../application/giri/zone/depositi.service'
import { ZoneService } from '../../application/giri/zone/zone.service'
import {
  ComuneGiaInZonaError,
  DepositoDatiNonValidiError,
  TrasportatoreSenzaDepositoError,
  ZonaDatiNonValidiError,
  ZonaModificataError,
  ZonaNomeDuplicatoError,
  ZonaNonTrovataError,
} from '../../application/giri/zone/zone.tipi'
import { RuoloEffettivoService } from '../me/ruolo-effettivo.service'
import { richiediRuoloEffettivo } from '../me/richiedi-ruolo-effettivo'
import { RUOLI_SCRITTURA_RITIRI } from '../ritiri/ruoli-ritiri'
import { CercaComuniQueryDto, DepositoDto, ModificaZonaDto, ZonaDto } from './dto/zone.dto'

/** Errori di dominio di zone e depositi tradotti in HTTP. */
async function comeHttp<R>(fn: () => Promise<R>): Promise<R> {
  try {
    return await fn()
  } catch (err) {
    if (err instanceof ZonaNonTrovataError || err instanceof TrasportatoreSenzaDepositoError) {
      throw new NotFoundException(err.message)
    }
    if (err instanceof ZonaDatiNonValidiError) {
      throw new BadRequestException({
        message: err.message,
        error: 'ZONA_DATI_NON_VALIDI',
        details: { messaggi: err.messaggi },
      })
    }
    if (err instanceof DepositoDatiNonValidiError) {
      throw new BadRequestException({ message: err.message, error: 'DEPOSITO_NON_VALIDO' })
    }
    if (err instanceof ZonaModificataError) {
      throw new ConflictException({ message: err.message, error: 'ZONA_MODIFICATA' })
    }
    if (err instanceof ComuneGiaInZonaError) {
      throw new ConflictException({ message: err.message, error: 'COMUNE_GIA_IN_ZONA' })
    }
    if (err instanceof ZonaNomeDuplicatoError) {
      throw new ConflictException({ message: err.message, error: 'ZONA_DUPLICATA' })
    }
    throw err
  }
}

/**
 * Zone di raccolta e depositi per la pianificazione dei giri. Azienda SELEZIONATA, lettura di tutti
 * i ruoli d'ufficio, scrittura sul ruolo EFFETTIVO come i ritiri.
 */
@ApiTags('giri')
@Controller('giri')
@RichiedeModulo('ritiri')
@UseGuards(JwtAuthGuard)
@ApiBearerAuth()
export class ZoneController {
  constructor(
    private readonly zone: ZoneService,
    private readonly depositi: DepositiService,
    private readonly comuni: ComuniService,
    private readonly membership: RuoloEffettivoService
  ) {}

  @Get('comuni')
  @ApiOperation({ summary: 'Ricerca comuni per comporre le zone (al massimo 20)' })
  cercaComuni(@Query() query: CercaComuniQueryDto) {
    return this.comuni.cerca(query.q)
  }

  @Get('zone')
  @ApiOperation({ summary: 'Zone di raccolta, in ordine di nome' })
  async elencaZone(@Req() req: any) {
    return { zone: await this.zone.elenca(requireRequestTenantId(req)) }
  }

  @Post('zone')
  @ApiOperation({ summary: 'Crea una zona (operatori)' })
  @ApiResponse({ status: 409, description: 'COMUNE_GIA_IN_ZONA, ZONA_DUPLICATA' })
  async creaZona(@Req() req: any, @Body() dto: ZonaDto) {
    const tenantId = await this.puoScrivere(req)
    return comeHttp(() => this.zone.crea(tenantId, dto))
  }

  @Put('zone/:id')
  @ApiOperation({ summary: 'Modifica una zona (operatori)' })
  @ApiResponse({ status: 409, description: 'ZONA_MODIFICATA, COMUNE_GIA_IN_ZONA, ZONA_DUPLICATA' })
  async aggiornaZona(
    @Req() req: any,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ModificaZonaDto
  ) {
    const tenantId = await this.puoScrivere(req)
    return comeHttp(() => this.zone.aggiorna(tenantId, id, dto))
  }

  @Delete('zone/:id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Elimina una zona (operatori)' })
  async eliminaZona(@Req() req: any, @Param('id', ParseUUIDPipe) id: string) {
    const tenantId = await this.puoScrivere(req)
    await comeHttp(() => this.zone.elimina(tenantId, id))
  }

  @Get('depositi')
  @ApiOperation({ summary: 'Deposito di partenza dei trasportatori dell’azienda' })
  async elencaDepositi(@Req() req: any) {
    return { depositi: await this.depositi.elenca(requireRequestTenantId(req)) }
  }

  @Put('depositi/:trasportatoreId')
  @ApiOperation({ summary: 'Sceglie il deposito di un trasportatore (operatori)' })
  async impostaDeposito(
    @Req() req: any,
    @Param('trasportatoreId', ParseUUIDPipe) trasportatoreId: string,
    @Body() dto: DepositoDto
  ) {
    const tenantId = await this.puoScrivere(req)
    return comeHttp(() => this.depositi.imposta(tenantId, trasportatoreId, dto.sedeId))
  }

  private async puoScrivere(req: any): Promise<string> {
    const tenantId = requireRequestTenantId(req)
    await richiediRuoloEffettivo(this.membership, req.user, tenantId, RUOLI_SCRITTURA_RITIRI)
    return tenantId
  }
}
