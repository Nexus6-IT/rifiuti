import { percorsoInterno, urlAvvioLogin } from './percorso-interno'

const codifica = (p: string) =>
  `ritorno.${btoa(String.fromCharCode(...new TextEncoder().encode(p)))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '')}`

describe('percorsoInterno (solo percorsi interni all app)', () => {
  for (const p of ['/fir', '/fir/abc?tab=2', '/dashboard#x']) {
    it(`accetta ${JSON.stringify(p)}`, () => {
      expect(percorsoInterno(p)).toBe(p)
    })
  }

  const rifiutati: Array<string | null | undefined> = [
    undefined,
    null,
    '',
    '/',
    'fir',
    '//evil.example',
    '/\\evil.example',
    'https://evil.example',
    'javascript:alert(1)',
    '/fir con spazio',
    '/fir\n',
    '/fir\u0000',
    '/login',
    '/auth/callback',
    '/a'.padEnd(300, 'a'),
  ]
  for (const p of rifiutati) {
    it(`rifiuta ${JSON.stringify(p)}`, () => {
      expect(percorsoInterno(p)).toBeNull()
    })
  }
})

describe('urlAvvioLogin', () => {
  const NONCE = 'AbC_def-1234567890xyz'

  it('senza ritorno valido manda RelayState «ufficio.<nonce>»', () => {
    const atteso = `/api/v1/auth/spid/login?provider=spid&RelayState=ufficio.${NONCE}`
    expect(urlAvvioLogin('/api/v1', 'spid', NONCE)).toBe(atteso)
    expect(urlAvvioLogin('/api/v1', 'spid', NONCE, '//evil.example')).toBe(atteso)
  })

  it('con ritorno valido manda RelayState «ritorno.<base64url>.<nonce>»', () => {
    const url = new URL(urlAvvioLogin('/api/v1', 'cie', NONCE, '/fir?x=1'), 'http://x')
    expect(url.searchParams.get('provider')).toBe('cie')
    expect(url.searchParams.get('RelayState')).toBe(`${codifica('/fir?x=1')}.${NONCE}`)
    expect(url.searchParams.has('returnUrl')).toBe(false)
  })
})
