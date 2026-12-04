import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common'
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger'
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard'
import { requireRequestTenantId } from '../../core/context/resolve-request-tenant'
import { RichiedeModulo } from '../../core/decorators/richiede-modulo.decorator'
import { CredenzialiFirmaPersonaService } from '../../application/rentri/credenziali-firma-persona.service'
import { RuoloEffettivoService } from '../me/ruolo-effettivo.service'
import { RUOLI_AMMINISTRATIVI, richiediRuoloEffettivo } from '../me/richiedi-ruolo-effettivo'
import {
  CollegaCredenzialePersonaDto,
  RevocaCredenzialePersonaDto,
  SostituisciCredenzialePersonaDto,
} from './dto/credenziale-persona.dto'
import { comeHttpCredenziali } from './credenziali-persona-errori-http'

/**
 * Credenziale CA-RENTRI per persona (app campo, C1). Azienda SELEZIONATA, gestione sul ruolo EFFETTIVO
 * (SUPER_ADMIN, ADMIN): chi non puo' operare non vede nemmeno l'elenco. `mia` e' per qualunque ruolo
 * d'ufficio. Un utente `AUTISTA` non entra: `RuoloAutistaInterceptor` lo respinge (la sua scheda e'
 * `GET /campo/credenziale-firma`). Il backend non riceve mai un PIN: un campo `pin` e' un 400.
 */
@ApiTags('rentri')
@Controller('rentri/credenziali-persona')
@RichiedeModulo('rentri')
@UseGuards(JwtAuthGuard)
@ApiBearerAuth()
export class CredenzialiPersonaController {
  constructor(
    private readonly credenziali: CredenzialiFirmaPersonaService,
    private readonly membership: RuoloEffettivoService
  ) {}

  @Get()
  @ApiOperation({ summary: 'Credenziali di firma collegate alle persone (solo ADMIN)' })
  async elenca(@Req() req: any) {
    const tenantId = requireRequestTenantId(req)
    await richiediRuoloEffettivo(this.membership, req.user, tenantId, RUOLI_AMMINISTRATIVI)
    const righe = await comeHttpCredenziali(() => this.credenziali.elenca(tenantId))
    return { righe, puoOperare: true }
  }

  /** Dichiarata PRIMA di `:id`, altrimenti `mia` verrebbe letto come un id. */
  @Get('mia')
  @ApiOperation({ summary: 'Con quale credenziale firmo (la mia, quella dell’azienda o nessuna)' })
  mia(@Req() req: any) {
    const tenantId = requireRequestTenantId(req)
    return comeHttpCredenziali(() => this.credenziali.mia(tenantId, req.user.id))
  }

  @Get(':id')
  @ApiOperation({ summary: 'Dettaglio di una credenziale, con il codice completo (solo ADMIN)' })
  @ApiResponse({ status: 404, description: 'Credenziale non trovata in questa azienda' })
  async dettaglio(@Req() req: any, @Param('id', ParseUUIDPipe) id: string) {
    const tenantId = requireRequestTenantId(req)
    await richiediRuoloEffettivo(this.membership, req.user, tenantId, RUOLI_AMMINISTRATIVI)
    return comeHttpCredenziali(() => this.credenziali.dettaglio(tenantId, id))
  }

  @Post()
  @ApiOperation({
    summary: 'Collega la credenziale di una persona, dopo la verifica presso l’ente',
  })
  @ApiResponse({
    status: 409,
    description: 'CREDENZIALE_PERSONA_GIA_ATTIVA o CREDENZIALE_PERSONA_IN_USO',
  })
  @ApiResponse({
    status: 422,
    description: 'CREDENZIALE_PERSONA_DIFFORME, _NON_ATTIVA o _NON_TROVATA',
  })
  @ApiResponse({ status: 503, description: 'CREDENZIALE_PERSONA_ENTE_NON_RAGGIUNGIBILE' })
  async collega(@Req() req: any, @Body() dto: CollegaCredenzialePersonaDto) {
    const tenantId = requireRequestTenantId(req)
    await richiediRuoloEffettivo(this.membership, req.user, tenantId, RUOLI_AMMINISTRATIVI)
    return comeHttpCredenziali(() =>
      this.credenziali.registra(tenantId, req.user.id, {
        utenteId: dto.utenteId,
        credentialsId: dto.credentialsId,
      })
    )
  }

  @Post(':id/sostituisci')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Sostituisce la credenziale con un’altra (la vecchia viene revocata)' })
  async sostituisci(
    @Req() req: any,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: SostituisciCredenzialePersonaDto
  ) {
    const tenantId = requireRequestTenantId(req)
    await richiediRuoloEffettivo(this.membership, req.user, tenantId, RUOLI_AMMINISTRATIVI)
    return comeHttpCredenziali(() =>
      this.credenziali.sostituisci(tenantId, req.user.id, id, { credentialsId: dto.credentialsId })
    )
  }

  @Post(':id/revoca')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Revoca la credenziale (idempotente, non chiama l’ente)' })
  async revoca(
    @Req() req: any,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: RevocaCredenzialePersonaDto
  ) {
    const tenantId = requireRequestTenantId(req)
    await richiediRuoloEffettivo(this.membership, req.user, tenantId, RUOLI_AMMINISTRATIVI)
    return comeHttpCredenziali(() => this.credenziali.revoca(tenantId, req.user.id, id, dto.motivo))
  }

  @Post(':id/verifica')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Rilegge lo stato presso l’ente (la revoca da sola se non e’ piu’ attiva)',
  })
  async verifica(@Req() req: any, @Param('id', ParseUUIDPipe) id: string) {
    const tenantId = requireRequestTenantId(req)
    await richiediRuoloEffettivo(this.membership, req.user, tenantId, RUOLI_AMMINISTRATIVI)
    return comeHttpCredenziali(() => this.credenziali.verificaOra(tenantId, req.user.id, id))
  }
}
