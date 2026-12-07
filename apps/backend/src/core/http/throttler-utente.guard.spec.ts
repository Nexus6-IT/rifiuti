import { ConfigService } from '@nestjs/config'
import { Reflector } from '@nestjs/core'
import { ThrottlerStorageService } from '@nestjs/throttler'
import { sign } from 'jsonwebtoken'
import { ThrottlerUtenteGuard } from './throttler-utente.guard'

const SEGRETO = process.env.JWT_SECRET ?? 'test-secret-ci-0123456789abcdef0123456789abcdef'
const ISS = 'wasteflow.it'
const AUD = 'wasteflow-api'

function guardCon(env: Record<string, string> = { JWT_SECRET: SEGRETO }) {
  const guard = new ThrottlerUtenteGuard(
    [{ name: 'medium', ttl: 60_000, limit: 100 }],
    new ThrottlerStorageService(),
    new Reflector()
  )
  ;(guard as unknown as { config: ConfigService }).config = {
    get: (k: string, d?: string) => env[k] ?? d,
  } as ConfigService
  return guard
}

const tracker = (g: ThrottlerUtenteGuard, req: Record<string, unknown>) =>
  (g as unknown as { getTracker(r: Record<string, unknown>): Promise<string> }).getTracker(req)

const token = (
  claim: Record<string, unknown>,
  chiave = SEGRETO,
  opz: Record<string, unknown> = {}
) => sign(claim, chiave, { issuer: ISS, audience: AUD, expiresIn: '15m', ...opz })

const conBearer = (t: string, ip = '10.0.0.1') => ({
  ip,
  headers: { authorization: `Bearer ${t}` },
})

describe('ThrottlerUtenteGuard.getTracker', () => {
  it("token valido: conta sull'utente", async () => {
    expect(await tracker(guardCon(), conBearer(token({ sub: 'u1', type: 'access' })))).toBe(
      'utente:u1'
    )
  })

  it('due utenti sullo stesso IP hanno tracker diversi', async () => {
    const g = guardCon()
    const a = await tracker(g, conBearer(token({ sub: 'u1', type: 'access' })))
    const b = await tracker(g, conBearer(token({ sub: 'u2', type: 'access' })))
    expect(a).not.toBe(b)
  })

  it("token scaduto: conta sull'IP", async () => {
    const t = token({ sub: 'u1', type: 'access' }, SEGRETO, { expiresIn: -10 })
    expect(await tracker(guardCon(), conBearer(t))).toBe('ip:10.0.0.1')
  })

  it("firmato con un'altra chiave: conta sull'IP", async () => {
    const t = token({ sub: 'u1', type: 'access' }, 'un-altra-chiave-0123456789abcdef0123456789')
    expect(await tracker(guardCon(), conBearer(t))).toBe('ip:10.0.0.1')
  })

  it("token non firmato (alg none) con sub inventato: conta sull'IP", async () => {
    const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url')
    const t = `${b64({ alg: 'none', typ: 'JWT' })}.${b64({ sub: 'inventato', iss: ISS, aud: AUD })}.`
    expect(await tracker(guardCon(), conBearer(t))).toBe('ip:10.0.0.1')
  })

  it("algoritmo diverso da HS256 (HS512 con la stessa chiave): conta sull'IP", async () => {
    const t = token({ sub: 'u1', type: 'access' }, SEGRETO, { algorithm: 'HS512' })
    expect(await tracker(guardCon(), conBearer(t))).toBe('ip:10.0.0.1')
  })

  it("emittente o destinatario sbagliati: conta sull'IP", async () => {
    expect(
      await tracker(
        guardCon(),
        conBearer(token({ sub: 'u1', type: 'access' }, SEGRETO, { issuer: 'altro' }))
      )
    ).toBe('ip:10.0.0.1')
    expect(
      await tracker(
        guardCon(),
        conBearer(token({ sub: 'u1', type: 'access' }, SEGRETO, { audience: 'altro' }))
      )
    ).toBe('ip:10.0.0.1')
  })

  it("token senza sub: conta sull'IP", async () => {
    expect(await tracker(guardCon(), conBearer(token({ email: 'a@b.it', type: 'access' })))).toBe(
      'ip:10.0.0.1'
    )
  })

  it("senza intestazione, con schema diverso o spazzatura: conta sull'IP", async () => {
    const g = guardCon()
    expect(await tracker(g, { ip: '10.0.0.1', headers: {} })).toBe('ip:10.0.0.1')
    expect(await tracker(g, { ip: '10.0.0.1', headers: { authorization: 'Basic abc' } })).toBe(
      'ip:10.0.0.1'
    )
    expect(await tracker(g, conBearer('non.un.token'))).toBe('ip:10.0.0.1')
  })

  it('senza JWT_SECRET configurato non si fida di nessun token', async () => {
    expect(await tracker(guardCon({}), conBearer(token({ sub: 'u1', type: 'access' })))).toBe(
      'ip:10.0.0.1'
    )
  })

  it('senza IP: ripiega su un valore fisso', async () => {
    expect(await tracker(guardCon(), { headers: {} })).toBe('ip:ignoto')
  })

  it("refresh token o token senza type: conta sull'IP", async () => {
    const g = guardCon()
    expect(await tracker(g, conBearer(token({ sub: 'u1', type: 'refresh' })))).toBe('ip:10.0.0.1')
    expect(await tracker(g, conBearer(token({ sub: 'u1' })))).toBe('ip:10.0.0.1')
  })
})
