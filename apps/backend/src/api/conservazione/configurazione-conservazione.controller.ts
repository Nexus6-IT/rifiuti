/**
 * Configurazione della conservazione a norma dell'azienda (C4, §4.8). Azienda SELEZIONATA
 * (`requireRequestTenantId`); `@Roles` esplicito su ogni rotta, lettura compresa: solo ADMIN e
 * SUPER_ADMIN, con controllo del ruolo EFFETTIVO nell'azienda scelta. Le credenziali non escono mai.
 */
import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Patch,
  Post,
  Put,
  Req,
  UseGuards,
} from '@nestjs/common'
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger'
import { ConfigurazioneConservazioneService } from '../../application/conservazione/configurazione-conservazione.service'
import { Roles } from '../../auth/decorators/roles.decorator'
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard'
import { RolesGuard } from '../../auth/guards/roles.guard'
import { requireRequestTenantId } from '../../core/context/resolve-request-tenant'
import { RichiedeModulo } from '../../core/decorators/richiede-modulo.decorator'
import { RUOLI_AMMINISTRATORI } from '../legami-movimento/ruoli'
import { RUOLI_AMMINISTRATIVI, richiediRuoloEffettivo } from '../me/richiedi-ruolo-effettivo'
import { RuoloEffettivoService } from '../me/ruolo-effettivo.service'
import {
  ImpostaConfigurazioneConservazioneDto,
  ImpostaVersamentoAttivoDto,
} from './dto/configurazione-conservazione.dto'

@ApiTags('conservazione')
@ApiBearerAuth()
@Controller('conservazione/configurazione')
@RichiedeModulo('conservazione')
@UseGuards(JwtAuthGuard, RolesGuard)
export class ConfigurazioneConservazioneController {
  constructor(
    private readonly configurazione: ConfigurazioneConservazioneService,
    private readonly membership: RuoloEffettivoService
  ) {}

  private async amministratore(req: any): Promise<string> {
    const tenantId = requireRequestTenantId(req)
    await richiediRuoloEffettivo(this.membership, req.user, tenantId, RUOLI_AMMINISTRATIVI)
    return tenantId
  }

  @Get()
  @Roles(...RUOLI_AMMINISTRATORI)
  @ApiOperation({ summary: 'Legge la configurazione della conservazione (senza credenziali)' })
  @ApiResponse({ status: 404, description: 'CONFIGURAZIONE_ASSENTE' })
  async leggi(@Req() req: any) {
    return this.configurazione.leggi(await this.amministratore(req))
  }

  @Put()
  @Roles(...RUOLI_AMMINISTRATORI)
  @ApiOperation({
    summary:
      'Crea o aggiorna la configurazione. Annulla i pacchetti DA_VERSARE se cambiano ambiente, conservatore, archivio o tipi attivi',
  })
  @ApiResponse({
    status: 400,
    description: 'CONFIGURAZIONE_CONSERVAZIONE_NON_VALIDA o CREDENZIALI_OBBLIGATORIE',
  })
  @ApiResponse({
    status: 409,
    description:
      'VERSIONE_SUPERATA, CONSERVATORE_NON_DISPONIBILE o CONSERVAZIONE_CHIAVE_CIFRATURA_ASSENTE',
  })
  async imposta(@Req() req: any, @Body() dto: ImpostaConfigurazioneConservazioneDto) {
    return this.configurazione.imposta(await this.amministratore(req), req.user.id, dto)
  }

  @Post('verifica')
  @HttpCode(HttpStatus.OK)
  @Roles(...RUOLI_AMMINISTRATORI)
  @ApiOperation({
    summary: 'Verifica credenziali e archivio con il conservatore (nessun versamento)',
  })
  @ApiResponse({ status: 409, description: 'CONSERVATORE_NON_DISPONIBILE o VERSIONE_SUPERATA' })
  async verifica(@Req() req: any) {
    return this.configurazione.verifica(await this.amministratore(req), req.user.id)
  }

  @Patch('versamento-attivo')
  @Roles(...RUOLI_AMMINISTRATORI)
  @ApiOperation({
    summary: 'Accende o spegne il versamento (esige verifica riuscita e onboarding completo)',
  })
  @ApiResponse({
    status: 409,
    description:
      'NON_VERIFICATA, ONBOARDING_INCOMPLETO, CLASSI_MANCANTI, VERSIONE_SUPERATA o OPERAZIONE_CONCORRENTE; 422 DATA_INIZIO_OBBLIGATORIA',
  })
  async impostaVersamentoAttivo(@Req() req: any, @Body() dto: ImpostaVersamentoAttivoDto) {
    return this.configurazione.impostaVersamentoAttivo(
      await this.amministratore(req),
      req.user.id,
      dto
    )
  }
}
