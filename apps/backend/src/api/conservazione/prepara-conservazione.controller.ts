/**
 * «Prepara ora» della conservazione (C6, piano §4.7 e §4.8): la stessa preparazione del job orario, ma solo per
 * l'azienda SELEZIONATA e a nome dell'utente. Solo ADMIN e SUPER_ADMIN, con controllo del ruolo EFFETTIVO
 * nell'azienda scelta. Funziona anche con l'interruttore `CONSERVAZIONE_VERSAMENTI_ATTIVI` spento: prepara, non versa.
 */
import { Controller, HttpCode, HttpStatus, Post, Req, UseGuards } from '@nestjs/common'
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger'
import { PreparaPacchettiService } from '../../application/conservazione/prepara-pacchetti.service'
import { Roles } from '../../auth/decorators/roles.decorator'
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard'
import { RolesGuard } from '../../auth/guards/roles.guard'
import { requireRequestTenantId } from '../../core/context/resolve-request-tenant'
import { RichiedeModulo } from '../../core/decorators/richiede-modulo.decorator'
import { RUOLI_AMMINISTRATORI } from '../legami-movimento/ruoli'
import { RUOLI_AMMINISTRATIVI, richiediRuoloEffettivo } from '../me/richiedi-ruolo-effettivo'
import { RuoloEffettivoService } from '../me/ruolo-effettivo.service'

@ApiTags('conservazione')
@ApiBearerAuth()
@Controller('conservazione/pacchetti')
@RichiedeModulo('conservazione')
@UseGuards(JwtAuthGuard, RolesGuard)
export class PreparaConservazioneController {
  constructor(
    private readonly prepara: PreparaPacchettiService,
    private readonly membership: RuoloEffettivoService
  ) {}

  @Post('prepara')
  @HttpCode(HttpStatus.OK)
  @Roles(...RUOLI_AMMINISTRATORI)
  @ApiOperation({
    summary:
      'Prepara ora i pacchetti da versare dell azienda selezionata (stessa preparazione del job orario)',
  })
  @ApiResponse({
    status: 200,
    description:
      '{ creati, saltati }: pacchetti creati e motivi per cui non se ne sono creati altri (motivo -> quanti)',
  })
  async preparaOra(@Req() req: any): Promise<{ creati: number; saltati: Record<string, number> }> {
    const tenantId = requireRequestTenantId(req)
    await richiediRuoloEffettivo(this.membership, req.user, tenantId, RUOLI_AMMINISTRATIVI)
    const esito = await this.prepara.preparaAzienda(tenantId, { creatoDa: req.user.id })
    return { creati: esito.creati, saltati: esito.saltati }
  }
}
