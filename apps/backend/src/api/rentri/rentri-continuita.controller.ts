/**
 * Continuita' RENTRI per azienda (K6, piano §3.5): quando l'ente non e' disponibile l'ADMIN accende la
 * modalita' «FIR cartacei vidimati» e, a ente tornato, la spegne. La gestione stessa NON e' mai bloccata in
 * continuita' (si deve poter spegnere). Lo stato dell'ente e le dichiarazioni del SUPER_ADMIN sono di K5.
 */
import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  UnauthorizedException,
  UseGuards,
  Req,
} from '@nestjs/common'
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger'
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard'
import { RolesGuard } from '../../auth/guards/roles.guard'
import { Roles } from '../../auth/decorators/roles.decorator'
import { requireRequestTenantId } from '../../core/context/resolve-request-tenant'
import { RichiedeModulo } from '../../core/decorators/richiede-modulo.decorator'
import { AttivaContinuitaUseCase } from '../../application/rentri/continuita/attiva-continuita.use-case'
import { DisattivaContinuitaUseCase } from '../../application/rentri/continuita/disattiva-continuita.use-case'
import {
  LeggiContinuitaUseCase,
  StatoContinuita,
} from '../../application/rentri/continuita/leggi-continuita.use-case'
import { PeriodoContinuita } from '../../application/rentri/continuita/periodi-continuita.repository'
import { MotivoContinuitaDto } from './dto/continuita-rentri.dto'

/** `aperto_da`/`chiuso_da` sono l'evidenza legale del cambio: mai un cambio «del sistema» per un utente senza id. */
function utenteRichiesto(req: { user?: { id?: string } }): string {
  const id = req.user?.id
  if (!id) throw new UnauthorizedException()
  return id
}

@ApiTags('rentri')
@ApiBearerAuth()
@Controller('rentri/continuita')
@RichiedeModulo('rentri')
@UseGuards(JwtAuthGuard, RolesGuard)
// Leggere lo stato serve a tutti (banner); accendere e spegnere e dell'ADMIN dell'azienda.
@Roles('SUPER_ADMIN', 'ADMIN', 'OPERATOR', 'VIEWER')
export class RentriContinuitaController {
  constructor(
    private readonly leggi: LeggiContinuitaUseCase,
    private readonly attiva: AttivaContinuitaUseCase,
    private readonly disattiva: DisattivaContinuitaUseCase
  ) {}

  @Get()
  @ApiOperation({ summary: 'Periodo di continuità RENTRI in corso e ultimi periodi' })
  @ApiResponse({ status: 200, description: 'Stato della continuità per l’azienda selezionata' })
  async stato(@Req() req: unknown): Promise<StatoContinuita> {
    return this.leggi.execute(requireRequestTenantId(req))
  }

  @Post('attiva')
  @HttpCode(HttpStatus.OK)
  @Roles('ADMIN')
  @ApiOperation({
    summary: 'Attiva la continuità RENTRI (FIR cartacei vidimati)',
    description:
      'Solo ADMIN. Motivo facoltativo solo se FORMULARI o CA_RENTRI risultano non disponibili; altrimenti obbligatorio. Le rotte che chiamano ' +
      "l'ente rispondono 409 RENTRI_IN_CONTINUITA finche' la continuità resta accesa.",
  })
  @ApiResponse({ status: 200, description: 'Periodo aperto' })
  @ApiResponse({ status: 400, description: 'MOTIVO_CONTINUITA_OBBLIGATORIO' })
  @ApiResponse({ status: 403, description: 'Richiede il ruolo ADMIN' })
  @ApiResponse({ status: 409, description: 'CONTINUITA_GIA_ATTIVA' })
  async attivaContinuita(
    @Body() dto: MotivoContinuitaDto,
    @Req() req: { user?: { id?: string } }
  ): Promise<PeriodoContinuita> {
    return this.attiva.execute({
      tenantId: requireRequestTenantId(req),
      userId: utenteRichiesto(req),
      motivo: dto.motivo,
    })
  }

  @Post('disattiva')
  @HttpCode(HttpStatus.OK)
  @Roles('ADMIN')
  @ApiOperation({
    summary: 'Disattiva la continuità RENTRI',
    description:
      'Solo ADMIN. I FIR già emessi nel periodo restano cartacei; le emissioni successive tornano digitali.',
  })
  @ApiResponse({ status: 200, description: 'Periodo chiuso' })
  @ApiResponse({ status: 403, description: 'Richiede il ruolo ADMIN' })
  @ApiResponse({ status: 409, description: 'CONTINUITA_NON_ATTIVA' })
  async disattivaContinuita(
    @Body() dto: MotivoContinuitaDto,
    @Req() req: { user?: { id?: string } }
  ): Promise<PeriodoContinuita> {
    return this.disattiva.execute({
      tenantId: requireRequestTenantId(req),
      userId: utenteRichiesto(req),
      motivo: dto.motivo,
    })
  }
}
