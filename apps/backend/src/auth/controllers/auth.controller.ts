/**
 * Auth Controller
 * Handles authentication endpoints (SPID login, token refresh, logout)
 */

import {
  Controller,
  Get,
  Post,
  UseGuards,
  Request,
  Res,
  Body,
  UnauthorizedException,
  ForbiddenException,
  ServiceUnavailableException,
  Logger,
} from '@nestjs/common'
import { Response } from 'express'
import { AuthGuard } from '@nestjs/passport'
import { JwtAuthGuard } from '../guards/jwt-auth.guard'
import { Public } from '../decorators/public.decorator'
import { JwtPayload, JwtTokensService } from '../services/jwt-tokens.service'
import { RedisService } from '../services/redis.service'
import { PrismaSistemaService } from '../../infrastructure/persistence/prisma-sistema.service'
import { RefreshTokenDto } from '../dto/refresh-token.dto'
import { LogoutDto } from '../dto/logout.dto'
import { ConfigService } from '@nestjs/config'
import { RuoloEffettivoService } from '../../api/me/ruolo-effettivo.service'
import {
  AZIENDA_SELEZIONATA_NON_ACCESSIBILE,
  VERIFICA_AZIENDA_NON_DISPONIBILE,
} from '../../core/context/azienda-selezionata-errori'
import { ConsentiSelezioneNonValida } from '../../core/decorators/consenti-selezione-non-valida.decorator'
import { ConsentitoAutista } from '../../core/decorators/consentito-autista.decorator'
import {
  DESTINAZIONI_ACCESSO,
  PERCORSO_ACCESSO_PREDEFINITO,
  REFRESH_GIORNI_PREDEFINITO,
  leggiRelayState,
} from '../destinazioni-accesso'

// Sessione (login, refresh, logout, profilo): non dipende dall'azienda selezionata e deve
// funzionare anche con una selezione non più valida, altrimenti l'utente resta bloccato.
@ConsentiSelezioneNonValida()
@Controller('auth')
export class AuthController {
  private readonly logger = new Logger(AuthController.name)

  constructor(
    private readonly jwtTokensService: JwtTokensService,
    private readonly redisService: RedisService,
    // Client di sistema: spid/callback e refresh cercano l'utente prima di conoscerne l'azienda.
    private readonly sistema: PrismaSistemaService,
    private readonly configService: ConfigService,
    private readonly ruoloEffettivo: RuoloEffettivoService
  ) {}

  /**
   * Initiate SPID login
   * Redirects to SPID Identity Provider
   */
  @Get('spid/login')
  @Public()
  @UseGuards(AuthGuard('spid'))
  spidLogin() {
    // Passport will handle the redirect to SPID IdP
  }

  /**
   * SPID callback endpoint
   * Receives SAML response and generates JWT tokens
   */
  // Keycloak invia la SAMLResponse via binding HTTP-POST all'ACS.
  @Post('spid/callback')
  @Public()
  @UseGuards(AuthGuard('spid'))
  async spidCallback(@Request() req: any, @Res() res: Response) {
    const spidUser = req.user

    // Fetch user with tenant information
    // Client di sistema: il callback SAML arriva senza contesto azienda.
    const user = await this.sistema.user.findUnique({
      where: { id: spidUser.id },
      include: {
        tenant: true, // User belongs to one tenant (not tenants)
      },
    })

    if (!user) {
      throw new UnauthorizedException('User not found')
    }

    // Utente disabilitato: rifiuto PRIMA di emettere token, revocare sessioni o scrivere in Redis
    // (un accesso rifiutato non deve buttare fuori la sessione valida di nessuno). Il browser torna
    // alla SPA con un codice d'errore dell'elenco chiuso nel fragment, cosi' mostra il perche'
    // invece di un giro a vuoto su /login. Il nonce torna indietro: senza, la SPA direbbe
    // «accesso non verificato».
    if (user.disabilitatoIl) {
      this.logger.warn(`Accesso SAML rifiutato: utente ${user.id} disabilitato`)
      const relayRifiuto = leggiRelayState(req.body?.RelayState)
      const parametriRifiuto: Record<string, string> = { errore: 'utente_disabilitato' }
      if (relayRifiuto.nonce !== null) parametriRifiuto.nonce = relayRifiuto.nonce
      const frontendRifiuto =
        this.configService.get<string>('FRONTEND_URL') || 'https://rifiuti.ignicraft.com'
      const percorsoRifiuto = relayRifiuto.destinazione?.percorso ?? PERCORSO_ACCESSO_PREDEFINITO
      return res.redirect(
        302,
        `${frontendRifiuto}${percorsoRifiuto}#${new URLSearchParams(parametriRifiuto).toString()}`
      )
    }

    // Get tenant and role (User schema has single tenant relationship)
    // azienda primaria: record utente letto dal DB, con cui si emette il token (login)
    const tenantId = user.tenantId || ''
    const role = user.role || 'VIEWER'

    // Sessione singola (regola trasversale): un nuovo accesso invalida il
    // precedente. Si revocano i refresh token gia' emessi e si sposta in
    // avanti l'epoca di sessione, che rende non validi anche gli access
    // token ancora vivi della sessione precedente. PRIMA di emettere i token nuovi: emessi prima
    // dell'epoca nascerebbero gia' superati. Il loro `iat` E' questa epoca: se un altro accesso la
    // alza prima dell'emissione, restano validi solo i suoi.
    await this.redisService.revokeAllRefreshTokens(spidUser.id)
    const epoca = await this.redisService.impostaEpocaSessione(spidUser.id)

    // Generate JWT token pair
    const tokens = this.jwtTokensService.generateTokenPair(
      {
        id: spidUser.id,
        email: spidUser.email,
        fiscalCode: spidUser.fiscalCode,
        tenantId,
        role,
      },
      undefined,
      epoca
    )

    // Canale di ritorno: il RelayState SAML porta o la CHIAVE di un elenco chiuso (canale campo)
    // o un percorso interno rivalidato qui (`percorsoRitornoValido`): mai un URL, quindi non c'e'
    // open redirect (il redirect resta sempre su FRONTEND_URL). Il refresh lungo vale solo per il canale che lo prevede E
    // solo per il ruolo indicato (app campo: AUTISTA, 30 giorni); tutti gli altri restano a 7.
    const relay = leggiRelayState(req.body?.RelayState)
    const destinazione = relay.destinazione
    const refreshLungo = destinazione !== null && role === destinazione.ruoloRefreshLungo
    const refreshGiorni = refreshLungo ? destinazione.refreshGiorni : REFRESH_GIORNI_PREDEFINITO
    if (refreshLungo) {
      tokens.refreshToken = this.jwtTokensService.generateRefreshToken(
        spidUser.id,
        tenantId,
        `${refreshGiorni}d`,
        'campo',
        epoca
      )
    }

    // Store refresh token in Redis (TTL = durata del refresh token: 7 giorni, 30 per campo/AUTISTA)
    await this.redisService.storeRefreshToken(
      spidUser.id,
      tokens.refreshToken,
      refreshGiorni * 24 * 60 * 60
    )

    // Il callback SAML e' una navigazione del browser: si reindirizza alla SPA
    // passando i token nel fragment (#) per non finire in log/referer lato server.
    const frontendUrl =
      this.configService.get<string>('FRONTEND_URL') || 'https://rifiuti.ignicraft.com'
    const parametri: Record<string, string> = {
      accessToken: tokens.accessToken,
      refreshToken: tokens.refreshToken,
      expiresIn: String(tokens.expiresIn),
    }
    // Il nonce del browser torna indietro cosi' com'e': l'app accetta i token solo se coincide.
    if (relay.nonce !== null) parametri.nonce = relay.nonce
    // Pagina richiesta prima del login: gia' validata come percorso interno, la SPA la rivalida.
    if (destinazione === null && relay.percorsoRitorno !== null) {
      parametri.returnUrl = relay.percorsoRitorno
    }
    const fragment = new URLSearchParams(parametri).toString()
    const percorso = destinazione?.percorso ?? PERCORSO_ACCESSO_PREDEFINITO
    return res.redirect(302, `${frontendUrl}${percorso}#${fragment}`)
  }

  /**
   * Refresh access token using refresh token
   */
  @Post('refresh')
  @Public()
  async refresh(@Body() dto: RefreshTokenDto) {
    // Verify refresh token
    const payload = this.jwtTokensService.verifyRefreshToken(dto.refreshToken)
    if (!payload) {
      throw new UnauthorizedException('Invalid refresh token')
    }

    // Check if refresh token is valid in Redis
    const isValid = await this.redisService.isRefreshTokenValid(payload.sub, dto.refreshToken)
    if (!isValid) {
      throw new UnauthorizedException('Refresh token has been revoked')
    }
    await this.rifiutaSeSuperata(payload)

    // Fetch user with tenant information
    // Client di sistema: il refresh è pubblico, nessuna azienda nel contesto.
    const user = await this.sistema.user.findUnique({
      where: { id: payload.sub },
      include: {
        tenant: true,
      },
    })

    if (!user) {
      throw new UnauthorizedException('User not found')
    }

    // Utente disabilitato (H5): niente nuovo access token e il refresh token si butta, cosi' il frontend
    // fa il logout invece di riprovare e una riabilitazione non lo fa rivivere.
    if (user.disabilitatoIl) {
      await this.redisService.revokeRefreshToken(payload.sub, dto.refreshToken)
      throw new UnauthorizedException('Utente disabilitato')
    }

    const role = user.role || 'VIEWER'

    // Refresh lungo del canale campo: vale solo finche' l'utente (letto dal DB, non dal token) e'
    // ancora AUTISTA. Se il ruolo e' cambiato si revoca il token e si rifiuta: il telefono (o uno
    // perso) non rinnova per 30 giorni con un ruolo d'ufficio.
    if (payload.canale === 'campo' && role !== DESTINAZIONI_ACCESSO.campo.ruoloRefreshLungo) {
      await this.redisService.revokeRefreshToken(payload.sub, dto.refreshToken)
      throw new UnauthorizedException('Sessione del canale campo non piu valida per il ruolo')
    }
    // azienda primaria: record utente letto dal DB, base per ricontrollare l'accesso all'azienda del refresh
    const tenantPrimario = user.tenantId || ''
    // Azienda del token che si rinnova: quella scelta con lo switch, se il refresh token la
    // porta; altrimenti (token del login, o emessi prima di questa modifica) la primaria.
    const tenantId = payload.tenantId || tenantPrimario

    // Un'azienda diversa dalla primaria si ricontrolla a ogni refresh (associazione scaduta o
    // revocata nel frattempo), con la stessa regola dello switch. Se non è più accessibile si
    // rifiuta: mai rinnovare in silenzio sull'azienda primaria, dove una richiesta ripetuta
    // dopo il refresh scriverebbe nell'azienda sbagliata. Il SUPER_ADMIN, come nello switch,
    // non ha vincoli di appartenenza.
    if (tenantId !== tenantPrimario && role !== 'SUPER_ADMIN') {
      // Un errore del database non dice niente sull'accesso: 503 come il
      // TenantSwitchInterceptor, così il frontend riprova e non cancella la selezione.
      const accesso = await this.ruoloEffettivo
        .accesso({ id: user.id, role, tenantId: tenantPrimario }, tenantId)
        .catch(() => {
          throw new ServiceUnavailableException({ ...VERIFICA_AZIENDA_NON_DISPONIBILE })
        })
      if (accesso === null) {
        throw new ForbiddenException({ ...AZIENDA_SELEZIONATA_NON_ACCESSIBILE })
      }
    }

    // Generate new access token
    const accessToken = this.jwtTokensService.generateAccessToken({
      id: payload.sub,
      email: user.email,
      fiscalCode: user.fiscalCode || undefined,
      tenantId,
      role,
    })
    // Un altro accesso puo' essere arrivato durante il rinnovo: il token appena emesso ha un `iat`
    // successivo alla sua epoca e terrebbe aperta la sessione vecchia per altri 15 minuti.
    await this.rifiutaSeSuperata(payload)

    return {
      accessToken,
      expiresIn: 900, // 15 minutes
    }
  }

  /** Sessione unica: 401 se il refresh token e' precedente all'ultimo accesso (come JwtStrategy). */
  private async rifiutaSeSuperata(payload: JwtPayload): Promise<void> {
    const epoca = await this.redisService.leggiEpocaSessione(payload.sub)
    if (epoca !== null && typeof payload.iat === 'number' && payload.iat < epoca) {
      throw new UnauthorizedException("Sessione superata da un accesso piu' recente")
    }
  }

  /**
   * Logout - revoke tokens
   */
  @Post('logout')
  @ConsentitoAutista('chiude la sessione sul telefono')
  @UseGuards(JwtAuthGuard)
  async logout(@Request() req: any, @Body() dto: LogoutDto) {
    const userId = req.user.id

    // Revoke refresh token
    await this.redisService.revokeRefreshToken(userId, dto.refreshToken)

    // Revoke access token (if present)
    const accessToken = this.jwtTokensService.extractTokenFromHeader(req.headers.authorization)
    if (accessToken) {
      await this.redisService.revokeAccessToken(accessToken, 900) // 15 minutes TTL
    }

    return { message: 'Logged out successfully' }
  }

  /**
   * Get current user profile
   */
  @Get('profile')
  @ConsentitoAutista("l'app legge il proprio profilo")
  @UseGuards(JwtAuthGuard)
  getProfile(@Request() req: any) {
    return req.user
  }
}
