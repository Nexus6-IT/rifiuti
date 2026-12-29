import {
  BadRequestException,
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common'
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger'
import { ConfermaGiriService } from '../../application/giri/pianificazione/conferma-giri.service'
import { PianificazioneNonValidaError } from '../../application/giri/pianificazione/errori-pianificazione'
import { PianificazioneGiriService } from '../../application/giri/pianificazione/pianificazione-giri.service'
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard'
import { requireRequestTenantId } from '../../core/context/resolve-request-tenant'
import { RichiedeModulo } from '../../core/decorators/richiede-modulo.decorator'
import { richiediRuoloEffettivo } from '../me/richiedi-ruolo-effettivo'
import { RuoloEffettivoService } from '../me/ruolo-effettivo.service'
import { comeHttpRitiri } from '../ritiri/errori-http'
import { RUOLI_SCRITTURA_RITIRI } from '../ritiri/ruoli-ritiri'
import { ConfermaGiriDto, PropostaGiriDto, ValutaGiriDto } from './dto/pianificazione.dto'

/** Errore proprio della pianificazione; gli altri come per i ritiri. */
function comeHttp<R>(fn: () => Promise<R>): Promise<R> {
  return comeHttpRitiri(async () => {
    try {
      return await fn()
    } catch (err) {
      if (err instanceof PianificazioneNonValidaError) {
        throw new BadRequestException({
          message: err.message,
          error: 'PIANIFICAZIONE_NON_VALIDA',
          details: { messaggi: err.messaggi },
        })
      }
      throw err
    }
  })
}

/**
 * Giri di un giorno: proposta, valutazione delle correzioni, conferma. Azienda SELEZIONATA e ruolo
 * EFFETTIVO di scrittura su tutte e tre le rotte; solo la conferma scrive.
 */
@ApiTags('giri')
@Controller('giri')
@RichiedeModulo('ritiri')
@UseGuards(JwtAuthGuard)
@ApiBearerAuth()
export class PianificazioneController {
  constructor(
    private readonly pianificazione: PianificazioneGiriService,
    private readonly confermaGiri: ConfermaGiriService,
    private readonly membership: RuoloEffettivoService
  ) {}

  @Post('proposta')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Propone i giri di un giorno, senza salvare (operatori)' })
  async proponi(@Req() req: any, @Body() dto: PropostaGiriDto) {
    const tenantId = await this.puoScrivere(req)
    return comeHttp(() => this.pianificazione.proponi(tenantId, dto))
  }

  @Post('valuta')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Valuta i giri corretti a mano, senza salvare (operatori)' })
  async valuta(@Req() req: any, @Body() dto: ValutaGiriDto) {
    const tenantId = await this.puoScrivere(req)
    return comeHttp(() => this.pianificazione.valuta(tenantId, dto))
  }

  @Post('conferma')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Scrive i giri sui ritiri, tutti o nessuno (operatori)' })
  @ApiResponse({ status: 400, description: 'PIANIFICAZIONE_NON_VALIDA' })
  @ApiResponse({ status: 409, description: 'RITIRO_MODIFICATO, RITIRO_CON_FIR' })
  async conferma(@Req() req: any, @Body() dto: ConfermaGiriDto) {
    const tenantId = await this.puoScrivere(req)
    return comeHttp(() => this.confermaGiri.conferma(tenantId, dto))
  }

  private async puoScrivere(req: any): Promise<string> {
    const tenantId = requireRequestTenantId(req)
    await richiediRuoloEffettivo(this.membership, req.user, tenantId, RUOLI_SCRITTURA_RITIRI)
    return tenantId
  }
}
