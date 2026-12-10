import {
  consumaNonceLogin,
  generaNonceLogin,
  storageDisponibile,
  urlAvvioLoginConNonce,
} from './nonce-login'

describe('nonce del login (difesa dal login CSRF)', () => {
  beforeEach(() => sessionStorage.clear())

  it('genera 22 caratteri base64url, diversi a ogni chiamata', () => {
    const a = generaNonceLogin()
    const b = generaNonceLogin()
    expect(a).toMatch(/^[A-Za-z0-9_-]{22}$/)
    expect(b).toMatch(/^[A-Za-z0-9_-]{22}$/)
    expect(a).not.toBe(b)
  })

  it("urlAvvioLoginConNonce salva il nonce e lo manda nel RelayState d'ufficio", () => {
    const url = new URL(urlAvvioLoginConNonce('/api/v1', 'spid'), 'http://x')
    const relay = url.searchParams.get('RelayState') ?? ''
    expect(relay).toMatch(/^ufficio\.[A-Za-z0-9_-]{22}$/)
    expect(sessionStorage.getItem('loginNonce')).toBe(relay.split('.')[1])
  })

  it('con ritorno valido il RelayState e «ritorno.<base64url>.<nonce>»', () => {
    const url = new URL(urlAvvioLoginConNonce('/api/v1', 'cie', '/fir?x=1'), 'http://x')
    const relay = url.searchParams.get('RelayState') ?? ''
    const [prefisso, percorso, nonce] = relay.split('.')
    expect(prefisso).toBe('ritorno')
    expect(atob(percorso.replace(/-/g, '+').replace(/_/g, '/'))).toBe('/fir?x=1')
    expect(sessionStorage.getItem('loginNonce')).toBe(nonce)
  })

  it('nonce uguale a quello salvato: accettato e cancellato (monouso)', () => {
    sessionStorage.setItem('loginNonce', 'AbC_def-1234567890xyz')
    expect(consumaNonceLogin('AbC_def-1234567890xyz')).toBeTrue()
    expect(sessionStorage.getItem('loginNonce')).toBeNull()
    expect(consumaNonceLogin('AbC_def-1234567890xyz')).toBeFalse()
  })

  it('nonce diverso, assente o senza nonce salvato: rifiutato, e quello salvato si cancella', () => {
    sessionStorage.setItem('loginNonce', 'AbC_def-1234567890xyz')
    expect(consumaNonceLogin('altro-nonce-0123456789')).toBeFalse()
    expect(sessionStorage.getItem('loginNonce')).toBeNull()

    sessionStorage.setItem('loginNonce', 'AbC_def-1234567890xyz')
    expect(consumaNonceLogin(null)).toBeFalse()
    expect(consumaNonceLogin('')).toBeFalse()

    expect(consumaNonceLogin('AbC_def-1234567890xyz')).toBeFalse()
  })
})

describe('storageDisponibile (avviso prima di partire per SPID/CIE)', () => {
  beforeEach(() => sessionStorage.clear())

  it('vero con sessionStorage funzionante, e non lascia chiavi di prova', () => {
    expect(storageDisponibile()).toBeTrue()
    expect(sessionStorage.length).toBe(0)
  })

  it('falso se la scrittura lancia (storage bloccato)', () => {
    spyOn(Storage.prototype, 'setItem').and.throwError('QuotaExceededError')
    expect(storageDisponibile()).toBeFalse()
  })

  it("falso, senza eccezioni, se perfino l'accesso a sessionStorage lancia", () => {
    spyOnProperty(window, 'sessionStorage', 'get').and.throwError('SecurityError')
    expect(() => storageDisponibile()).not.toThrow()
    expect(storageDisponibile()).toBeFalse()
  })
})
