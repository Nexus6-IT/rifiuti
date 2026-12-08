import { Inject, Injectable } from '@nestjs/common'
import { ConfigService } from '@nestjs/config'
import { ThrottlerGuard } from '@nestjs/throttler'
import { verify } from 'jsonwebtoken'

/**
 * Limite di frequenza globale PER UTENTE (decisione Q4 = A): il contatore e' legato all'utente
 * autenticato; solo le rotte senza utente restano limitate per IP. Un ufficio dietro un solo IP
 * (NAT) non condivide piu' un unico contatore fra tutti i suoi utenti.
 *
 * Sicurezza. Il guard globale gira PRIMA del guard JWT, quindi `req.user` non esiste ancora e il
 * chiamante e' identificabile solo dal bearer. Il `sub` si usa SOLO se la firma del token e'
 * verificata con la stessa chiave della strategia JWT (`JWT_SECRET`), con scadenza, emittente e
 * destinatario (gli stessi con cui `JwtModule` firma). Un token falso, scaduto, firmato con un'altra
 * chiave, di un altro emittente, o l'assenza di token contano sull'IP: leggere il `sub` da un token
 * non verificato darebbe a chi inventa `sub` un contatore nuovo a ogni richiesta, cioe' nessun limite.
 * La verifica e' solo crittografica (HMAC), senza query: revoca e sessione singola restano compito
 * della strategia JWT, che per un token revocato risponde 401 (gia' contato sull'utente).
 */
@Injectable()
export class ThrottlerUtenteGuard extends ThrottlerGuard {
  // Iniezione per proprieta': il costruttore della classe base ha parametri propri.
  @Inject(ConfigService)
  private readonly config!: ConfigService

  // firma imposta dalla classe base (`Record<string, any>`)
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  protected override async getTracker(req: Record<string, any>): Promise<string> {
    const sub = this.subVerificato(req.headers?.authorization)
    return sub ? `utente:${sub}` : `ip:${(req.ip as string | undefined) ?? 'ignoto'}`
  }

  /** `sub` del bearer se (e solo se) la firma e i claim sono validi; altrimenti `null`. */
  private subVerificato(intestazione: unknown): string | null {
    if (typeof intestazione !== 'string') return null
    const m = /^Bearer\s+(\S+)$/i.exec(intestazione.trim())
    if (!m) return null
    const secret = this.config.get<string>('JWT_SECRET')
    if (!secret) return null
    try {
      const payload = verify(m[1], secret, {
        algorithms: ['HS256'],
        issuer: this.config.get<string>('JWT_ISSUER', 'wasteflow.it'),
        audience: this.config.get<string>('JWT_AUDIENCE', 'wasteflow-api'),
      })
      if (typeof payload === 'string') return null
      // Solo gli access token (15 minuti): un refresh token rubato non deve consumare i contatori
      // dell'utente per settimane.
      if (payload.type !== 'access') return null
      const sub = payload.sub
      return typeof sub === 'string' && sub.length > 0 ? sub : null
    } catch {
      return null
    }
  }
}
