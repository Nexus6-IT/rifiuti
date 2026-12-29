/**
 * Roles Guard
 * Checks if authenticated user has required roles for the route
 *
 * Il ruolo che conta è quello EFFETTIVO nell'azienda della richiesta: un consulente ADMIN
 * nel proprio studio e solo VIEWER presso un cliente non deve superare `@Roles('ADMIN')`
 * sulle rotte del cliente. Il guard gira prima del `TenantSwitchInterceptor` globale, quindi
 * l'azienda selezionata la ricava da sé: header `X-Tenant-ID` (`aziendaCandidataDaHeader`) o, se
 * manca, azienda del token emesso dallo switch (`aziendaCandidataDaToken`).
 */

import {
  Injectable,
  Logger,
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  ServiceUnavailableException,
} from '@nestjs/common'
import { Reflector } from '@nestjs/core'
import { ROLES_KEY } from '../decorators/roles.decorator'
import { RUOLO_DEL_TOKEN } from '../../core/decorators/ruolo-del-token.decorator'
import {
  aziendaCandidataDaHeader,
  aziendaCandidataDaToken,
} from '../../core/context/azienda-da-header'
import { CONSENTI_SELEZIONE_NON_VALIDA } from '../../core/decorators/consenti-selezione-non-valida.decorator'
import { RuoloEffettivoService } from '../../api/me/ruolo-effettivo.service'
import {
  AZIENDA_SELEZIONATA_NON_ACCESSIBILE,
  VERIFICA_AZIENDA_NON_DISPONIBILE,
} from '../../core/context/azienda-selezionata-errori'

@Injectable()
export class RolesGuard implements CanActivate {
  private readonly logger = new Logger(RolesGuard.name)

  constructor(
    private reflector: Reflector,
    private readonly ruoloEffettivo: RuoloEffettivoService
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    // Get required roles from route metadata
    const requiredRoles = this.reflector.getAllAndOverride<string[]>(ROLES_KEY, [
      context.getHandler(),
      context.getClass(),
    ])

    // If no roles are required, allow access
    if (!requiredRoles || requiredRoles.length === 0) {
      return true
    }

    // Get user from request (populated by JWT auth guard)
    const request = context.switchToHttp().getRequest()
    const user = request.user

    // If no user, deny access
    if (!user) {
      return false
    }

    let ruolo: string = user.role
    // Rotte dell'account di casa (`@RuoloDelToken`): si decide sul ruolo del token.
    const sulToken = this.reflector.getAllAndOverride<boolean>(RUOLO_DEL_TOKEN, [
      context.getHandler(),
      context.getClass(),
    ])
    // Token emesso dallo switch e nessun header: la richiesta opera sull'azienda del token. Le rotte di
    // recupero restano fuori: servono proprio a chi ha scelto un'azienda non piu' accessibile.
    const recupero =
      this.reflector.getAllAndOverride<boolean>(CONSENTI_SELEZIONE_NON_VALIDA, [
        context.getHandler(),
        context.getClass(),
      ]) === true
    const daToken = sulToken || recupero ? null : aziendaCandidataDaToken(request)
    const candidata = sulToken ? null : (aziendaCandidataDaHeader(request) ?? daToken)
    if (candidata) {
      let accesso: string | null
      try {
        accesso = await this.ruoloEffettivo.accesso(user, candidata)
      } catch (error) {
        // Il dettaglio resta nel log, mai nel corpo della risposta.
        this.logger.warn(
          `Verifica azienda non riuscita per user ${user.id}: ${(error as Error)?.message}`
        )
        // Fail-closed, stesso corpo dell'interceptor: mai 500, mai via libera.
        throw new ServiceUnavailableException({ ...VERIFICA_AZIENDA_NON_DISPONIBILE })
      }
      // `null` = nessun legame con l'azienda. Dal token: 403 qui, perche' senza header l'interceptor
      // non interviene. Dall'header: si decide sul token, poi l'interceptor respinge con 403 (o la
      // rotta prosegue sull'azienda primaria, dove il token vale).
      if (accesso === null && daToken) {
        throw new ForbiddenException({ ...AZIENDA_SELEZIONATA_NON_ACCESSIBILE })
      }
      ruolo = accesso ?? ruolo
    }

    // Check if user has any of the required roles
    return requiredRoles.includes(ruolo)
  }
}
