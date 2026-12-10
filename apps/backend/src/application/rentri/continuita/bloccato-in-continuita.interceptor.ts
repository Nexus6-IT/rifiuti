import {
  CallHandler,
  ConflictException,
  ExecutionContext,
  Injectable,
  Logger,
  NestInterceptor,
  ServiceUnavailableException,
} from '@nestjs/common'
import { Reflector } from '@nestjs/core'
import { Observable, from, switchMap } from 'rxjs'
import { resolveRequestTenantId } from '../../../core/context/resolve-request-tenant'
import {
  BLOCCATO_IN_CONTINUITA,
  OpzioniBloccatoInContinuita,
} from './bloccato-in-continuita.decorator'
import { ContinuitaAttivaService } from './continuita-attiva.service'

export const CODICE_RENTRI_IN_CONTINUITA = 'RENTRI_IN_CONTINUITA'

export const MESSAGGIO_RENTRI_IN_CONTINUITA =
  'Il RENTRI è in continuità operativa: questa operazione richiede l’ente e al momento non è ' +
  'disponibile. Emetti il FIR cartaceo vidimato (numero e QR dalla scorta) e, quando l’ente torna ' +
  'disponibile, l’amministratore chiude la continuità dalla pagina «Continuità RENTRI».'

/**
 * Blocca le rotte `@BloccatoInContinuita()` (409 `RENTRI_IN_CONTINUITA`) per le aziende con un periodo aperto.
 *
 * Interceptor globale (`APP_INTERCEPTOR`), registrato DOPO `TenantSwitchInterceptor` come `ModuloAttivoInterceptor`:
 * un guard girerebbe prima del JWT e sull'azienda candidata non validata. Senza utente o senza azienda (SUPER_ADMIN
 * globale) lascia passare: ci pensano guard e controller. Se il database non risponde, 503 (mai via libera).
 */
@Injectable()
export class BloccatoInContinuitaInterceptor implements NestInterceptor {
  private readonly logger = new Logger(BloccatoInContinuitaInterceptor.name)

  constructor(
    private readonly reflector: Reflector,
    private readonly continuita: ContinuitaAttivaService
  ) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (context.getType() !== 'http') return next.handle()
    const opzioni = this.opzioni(context)
    if (!opzioni) return next.handle()

    const req = context.switchToHttp().getRequest<Record<string, unknown>>()
    if (!req.user) return next.handle()
    const tenantId = resolveRequestTenantId(req)
    if (!tenantId) return next.handle()

    return from(
      this.continuita.perTenant(tenantId).then(
        p => ({ p }),
        (e: Error) => ({ e })
      )
    ).pipe(
      switchMap(esito => {
        if ('e' in esito) {
          this.logger.warn(
            `Lettura della continuità non riuscita (azienda=${tenantId}): ${esito.e.message}`
          )
          throw new ServiceUnavailableException({
            message:
              'Non è stato possibile verificare lo stato di continuità RENTRI. Riprova tra poco.',
            error: 'VERIFICA_CONTINUITA_NON_DISPONIBILE',
          })
        }
        if (!esito.p) return next.handle()
        throw new ConflictException({
          message: opzioni.cosaFare
            ? `${MESSAGGIO_RENTRI_IN_CONTINUITA} ${opzioni.cosaFare}`
            : MESSAGGIO_RENTRI_IN_CONTINUITA,
          error: CODICE_RENTRI_IN_CONTINUITA,
        })
      })
    )
  }

  /** Il metodo prevale sulla classe. */
  private opzioni(context: ExecutionContext): OpzioniBloccatoInContinuita | undefined {
    for (const bersaglio of [context.getHandler(), context.getClass()]) {
      const valore = this.reflector.get<OpzioniBloccatoInContinuita | undefined>(
        BLOCCATO_IN_CONTINUITA,
        bersaglio
      )
      if (valore) return valore
    }
    return undefined
  }
}
