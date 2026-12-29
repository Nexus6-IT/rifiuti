/**
 * SPID SAML Strategy
 * Passport strategy for SPID authentication via SAML 2.0
 */

import { Injectable, Logger, UnauthorizedException } from '@nestjs/common'
import { PassportStrategy } from '@nestjs/passport'
import { Strategy, Profile } from 'passport-saml'
import { ConfigService } from '@nestjs/config'
import { PrismaSistemaService } from '../../infrastructure/persistence/prisma-sistema.service'
import { confrontaIdentita, rifiutiPrevisti } from './osservazione-saml'

export interface SpidProfile extends Profile {
  fiscalCode: string
  email: string
  name?: string
  familyName?: string
}

export interface SpidUser {
  id: string
  email: string
  fiscalCode: string
  firstName?: string
  lastName?: string
  isNewUser: boolean
}

/** Identificativo di WasteFlow presso l'IdP: emittente delle richieste e destinatario atteso delle asserzioni. */
function entityId(config: ConfigService): string {
  return (
    config.get<string>('SPID_ENTITY_ID') || config.get<string>('SPID_ISSUER') || 'wasteflow-dev'
  )
}

@Injectable()
export class SpidStrategy extends PassportStrategy(Strategy, 'spid') {
  private readonly logger = new Logger(SpidStrategy.name)

  constructor(
    private readonly configService: ConfigService,
    // Client di sistema: il codice fiscale si cerca su tutte le aziende, prima di sapere a quale appartiene l'utente.
    private readonly sistema: PrismaSistemaService
  ) {
    // Get certificate with fallback for development
    const idpCert =
      configService.get<string>('SPID_IDP_CERT') ||
      configService.get<string>('SPID_PUBLIC_CERT') ||
      // Mock certificate for development only
      '-----BEGIN CERTIFICATE-----\nMIIDMock=\n-----END CERTIFICATE-----'

    super({
      // Service Provider (SP) configuration
      entryPoint:
        configService.get<string>('SPID_IDP_ENTRY_POINT') ||
        configService.get<string>('SPID_ENTRY_POINT') ||
        'http://localhost:8080/samlsso',
      issuer: entityId(configService),
      callbackUrl:
        configService.get<string>('SPID_CALLBACK_URL') ||
        'http://localhost:3000/auth/spid/callback',

      // Identity Provider (IdP) configuration
      cert: idpCert,

      // SP certificate for signing requests
      privateCert: configService.get<string>('SPID_PRIVATE_KEY'),
      decryptionPvk: configService.get<string>('SPID_PRIVATE_KEY'),

      // SPID-specific SAML attributes
      identifierFormat: 'urn:oasis:names:tc:SAML:2.0:nameid-format:transient',
      authnContext: [
        'https://www.spid.gov.it/SpidL1',
        'https://www.spid.gov.it/SpidL2',
        'https://www.spid.gov.it/SpidL3',
      ],

      // Attribute mapping
      attributeConsumingServiceIndex: '0',
      acceptedClockSkewMs: -1,
      // Keycloak (IdP) non e' un IdP SPID: non inviare l'AuthnContext SPID
      // (L1/L2/L3), altrimenti la richiesta verrebbe rifiutata/ignorata.
      disableRequestedAuthnContext: true,

      // Security
      signatureAlgorithm: 'sha256',
      digestAlgorithm: 'sha256',
    })
  }

  /**
   * Validate SPID profile and create/update user
   */
  async validate(profile: SpidProfile): Promise<SpidUser> {
    // 1. Extract SPID attributes
    const fiscalCode = profile.fiscalCode
    const email = profile.email
    const _firstName = profile.name
    const _lastName = profile.familyName

    if (!fiscalCode || !email) {
      throw new UnauthorizedException('Missing required SPID attributes: fiscalCode or email')
    }

    // 2. Find user by fiscalCode (need to search across tenantId combinations)
    // Client di sistema: al login non c'è ancora un'azienda nel contesto.
    const users = await this.sistema.user.findMany({
      where: { fiscalCode },
      take: 2,
    })

    // Lo stesso codice fiscale in due aziende: non si sa chi sta entrando, e sceglierne uno a caso potrebbe aprire
    // l'accesso di un altro utente. La creazione utenti non ammette doppioni: qui si arriva solo con dati anomali.
    if (users.length > 1) {
      throw new UnauthorizedException(
        'Accesso non disponibile per questo codice fiscale. Contattare il supporto.'
      )
    }

    const user = users.length > 0 ? users[0] : null

    const isNewUser = false

    if (!user) {
      // User does not exist - SPID login should only work for existing users
      // In production, users must be created by admin first
      throw new UnauthorizedException(
        'User not found. Please contact your administrator to set up your account.'
      )
    }

    // Il callback rifiuta l'utente disabilitato: quel login non e' accettato e non va osservato.
    if (!user.disabilitatoIl) {
      this.osservaAsserzione(profile)
      this.osservaIdentita(profile, user)
    }

    return {
      id: user.id,
      email: user.email,
      fiscalCode: user.fiscalCode,
      firstName: user.firstName || undefined,
      lastName: user.lastName || undefined,
      isNewUser,
    }
  }

  /** Registra se scadenza e destinatario farebbero rifiutare un login che oggi passa. */
  private osservaAsserzione(profile: SpidProfile): void {
    this.osserva('saml_osservazione_asserzione', evento => {
      const motivi = rifiutiPrevisti(
        profile.getAssertion?.(),
        entityId(this.configService),
        Date.now()
      )
      if (motivi.length > 0) {
        this.logger.warn(JSON.stringify({ evento, esito: 'verrebbe-rifiutata', motivi }))
      }
    })
  }

  /**
   * Registra se l'id Keycloak dell'asserzione e' quello dell'utente trovato per codice fiscale.
   * L'attributo arriva solo dopo aver aggiunto il mapper sul client SAML: fino ad allora l'esito e' «mancante».
   */
  private osservaIdentita(profile: SpidProfile, user: { id: string; keycloakId: string }): void {
    this.osserva('saml_osservazione_identita', evento => {
      const attributo = this.configService.get<string>('SPID_KEYCLOAK_ID_ATTRIBUTE') || 'keycloakId'
      const attributi = profile.attributes as Record<string, unknown> | undefined
      const esito = confrontaIdentita(attributi?.[attributo], user.keycloakId)
      const riga = JSON.stringify({ evento, esito, utenteId: user.id })
      if (esito === 'diverso') this.logger.warn(riga)
      else this.logger.log(riga)
    })
  }

  /**
   * Esegue un'osservazione senza mai cambiare l'esito del login: ogni errore, anche del log, si ferma qui.
   * Dell'errore si registra solo il tipo: il messaggio potrebbe contenere parti dell'asserzione.
   */
  private osserva(evento: string, verifica: (evento: string) => void): void {
    try {
      verifica(evento)
    } catch (errore) {
      try {
        this.logger.warn(
          JSON.stringify({
            evento,
            esito: 'verifica-non-riuscita',
            errore: errore instanceof Error ? errore.name : 'sconosciuto',
          })
        )
      } catch {
        // Nemmeno il log e' disponibile: il login prosegue comunque.
      }
    }
  }
}
