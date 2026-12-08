import { ConfigService } from '@nestjs/config'
import { JwtModule, JwtService } from '@nestjs/jwt'
import { Reflector } from '@nestjs/core'
import { ThrottlerStorageService } from '@nestjs/throttler'
import { AuthModule } from '../../auth/auth.module'
import { JwtTokensService } from '../../auth/services/jwt-tokens.service'
import { ThrottlerUtenteGuard } from './throttler-utente.guard'

/**
 * Contratto fra chi firma i token (`JwtTokensService` con la config REALE di `JwtModule`, quella di
 * `AuthModule`) e chi li legge nel limitatore. Se cambiano emittente, destinatario, algoritmo o
 * `type`, il limitatore per utente si spegnerebbe in silenzio (tutto sull'IP): qui diventa rosso.
 */
describe('contratto token reali -> ThrottlerUtenteGuard', () => {
  const env: Record<string, string> = {
    JWT_SECRET: 'test-secret-ci-0123456789abcdef0123456789abcdef',
  }
  const config = { get: (k: string, d?: string) => env[k] ?? d } as ConfigService

  /** Opzioni del `JwtModule.registerAsync` dichiarato in `AuthModule`, senza avviare l'app. */
  async function opzioniReali() {
    const imports = Reflect.getMetadata('imports', AuthModule) as unknown[]
    const dinamico = imports.find(
      (m): m is { module: unknown; providers: { useFactory: (c: ConfigService) => unknown }[] } =>
        typeof m === 'object' && m !== null && (m as { module?: unknown }).module === JwtModule
    )
    const fabbrica = dinamico?.providers.find(p => typeof p.useFactory === 'function')
    if (!fabbrica) throw new Error('JwtModule.registerAsync non trovato in AuthModule')
    return (await fabbrica.useFactory(config)) as ConstructorParameters<typeof JwtService>[0]
  }

  async function firmatario() {
    const jwt = new JwtService(await opzioniReali())
    return new JwtTokensService(jwt, config)
  }

  const guard = () => {
    const g = new ThrottlerUtenteGuard(
      [{ name: 'medium', ttl: 60_000, limit: 100 }],
      new ThrottlerStorageService(),
      new Reflector()
    )
    ;(g as unknown as { config: ConfigService }).config = config
    return g
  }
  const tracker = (g: ThrottlerUtenteGuard, token: string) =>
    (g as unknown as { getTracker(r: Record<string, unknown>): Promise<string> }).getTracker({
      ip: '10.0.0.9',
      headers: { authorization: `Bearer ${token}` },
    })

  const utente = { id: 'u-42', email: 'a@b.it', tenantId: 't-1', role: 'ADMIN' }

  it('access token reale -> utente:<sub>', async () => {
    const { accessToken } = (await firmatario()).generateTokenPair(utente)
    expect(await tracker(guard(), accessToken)).toBe('utente:u-42')
  })

  it("access token reale dell'impersonificazione -> utente:<sub>", async () => {
    const t = (await firmatario()).generateAccessToken(utente, 'super-1')
    expect(await tracker(guard(), t)).toBe('utente:u-42')
  })

  it("refresh token reale (anche dell'app campo) -> ip", async () => {
    const f = await firmatario()
    expect(await tracker(guard(), f.generateRefreshToken('u-42', 't-1'))).toBe('ip:10.0.0.9')
    expect(await tracker(guard(), f.generateRefreshToken('u-42', 't-1', '30d', 'campo'))).toBe(
      'ip:10.0.0.9'
    )
  })
})
