import { Controller, Get, Post, Body, Req, UnauthorizedException, UseGuards } from '@nestjs/common'
import type { Request } from 'express'
import { IsUUID } from 'class-validator'
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard'
import { CurrentUser } from '../../auth/decorators/current-user.decorator'
import type { CurrentUserPayload } from '../../auth/decorators/current-user.decorator'
import { MembershipService } from './membership.service'
import { RuoloEffettivoService } from './ruolo-effettivo.service'
import { RedisService } from '../../auth/services/redis.service'
import { ConsentiSelezioneNonValida } from '../../core/decorators/consenti-selezione-non-valida.decorator'

/** Durata del refresh token, la stessa del login (`auth.controller.ts`). */
const SETTE_GIORNI_IN_SECONDI = 7 * 24 * 60 * 60

class SwitchTenantDto {
  @IsUUID()
  tenantId!: string
}

/**
 * Multi-azienda dell'utente autenticato.
 * - GET  /api/v1/me/tenants        → aziende accessibili
 * - GET  /api/v1/me/company        → identità anagrafica della società attiva
 * - POST /api/v1/me/switch-tenant  → cambia azienda (nuovo JWT)
 */
@Controller('me')
@UseGuards(JwtAuthGuard)
export class MembershipController {
  constructor(
    private readonly membership: MembershipService,
    private readonly redis: RedisService,
    private readonly ruoloEffettivo: RuoloEffettivoService
  ) {}

  // Rotta di recupero: risponde anche con una selezione d'azienda non più valida.
  @ConsentiSelezioneNonValida()
  @Get('tenants')
  listTenants(@CurrentUser() user: CurrentUserPayload, @Req() req: Request) {
    return this.membership.listTenants(this.conAziendaDiCasa(user, req), user.tenantId)
  }

  /**
   * `@CurrentUser()` porta l'azienda su cui la richiesta opera: dopo uno switch e' quella del token.
   * Elenco e switch partono invece da quella di casa, altrimenti chi e' passato a un cliente non puo'
   * piu' tornare, e un'azienda revocata risulterebbe accessibile perche' e' gia' nel token.
   */
  private conAziendaDiCasa(user: CurrentUserPayload, req: Request): CurrentUserPayload {
    // azienda primaria: record utente letto dal DB (JwtStrategy), non l'azienda del token
    const casa = (req as unknown as { user?: { tenantId?: string } }).user?.tenantId
    return { ...user, tenantId: casa ?? user.tenantId }
  }

  /**
   * Identità della società attiva (ragione sociale + partita IVA), usata dal
   * registro C/S per l'auto-tipo carico/scarico e l'auto-compilazione dal FIR, e
   * `ruolo`: quello dell'utente in questa azienda, su cui il frontend filtra le azioni.
   *
   * Risolve il tenant EFFETTIVO da `req.tenantId` (impostato dal
   * `TenantContextMiddleware` e sovrascritto dal `TenantSwitchInterceptor`),
   * NON da `req.user.tenantId` (che resta sempre il tenant primario del JWT).
   */
  @Get('company')
  async getCompany(@Req() req: Request) {
    const user = (req as unknown as { user?: { id: string; role: string; tenantId?: string } }).user
    const tenantId =
      (req as unknown as { tenantId?: string }).tenantId ??
      // azienda primaria: solo ripiego se il middleware non ha impostato req.tenantId
      user?.tenantId ??
      null
    const azienda = await this.membership.getActiveCompany(tenantId)
    if (!azienda || !tenantId || !user) return azienda
    // Stessa decisione di RolesGuard: a casa il ruolo dell'utente, altrove quello dato dall'azienda.
    // azienda primaria: termine di confronto, non azienda su cui si opera
    const ruolo =
      tenantId === user.tenantId ? user.role : await this.ruoloEffettivo.accesso(user, tenantId)
    return { ...azienda, ruolo }
  }

  // Rotta di recupero: risponde anche con una selezione d'azienda non più valida.
  @ConsentiSelezioneNonValida()
  @Post('switch-tenant')
  async switchTenant(
    @CurrentUser() user: CurrentUserPayload,
    @Body() dto: SwitchTenantDto,
    @Req() req: Request
  ) {
    const tokens = await this.membership.switchTenant(
      this.conAziendaDiCasa(user, req),
      dto.tenantId
    )
    // Sessione unica: un accesso arrivato durante lo switch ha gia' alzato l'epoca. Senza questo controllo la
    // revoca qui sotto toglierebbe il refresh token della sessione NUOVA, e i token appena emessi (piu'
    // recenti dell'epoca) terrebbero in vita quella vecchia.
    const epoca = await this.redis.leggiEpocaSessione(user.id)
    if (epoca !== null && user.emessoIl !== undefined && user.emessoIl < epoca) {
      throw new UnauthorizedException("Sessione superata da un accesso piu' recente")
    }
    // Impersonificazione: nessun refresh token, e quelli dell'utente vero non si toccano.
    if (!tokens.refreshToken) return tokens
    // Il refresh token dello switch porta l'azienda scelta e va registrato come quello del
    // login (stessa durata): altrimenti `POST /auth/refresh` lo rifiuta come revocato e, con
    // il refresh token del login, l'utente tornerebbe in silenzio sull'azienda primaria.
    // I refresh token precedenti si revocano: uno vecchio (del login o di uno switch di prima)
    // rinnoverebbe la sessione su un'altra azienda.
    await this.redis.revokeAllRefreshTokens(user.id)
    await this.redis.storeRefreshToken(user.id, tokens.refreshToken, SETTE_GIORNI_IN_SECONDI)
    return tokens
  }
}
