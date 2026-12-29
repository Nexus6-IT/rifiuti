/**
 * RedisService — TDD tests per l'epoca di sessione (sessione singola per utente)
 */

import { JwtService } from '@nestjs/jwt'
import { createConfigServiceMock } from '../../../test/utils/config-service-mock.factory'
import { JwtTokensService } from './jwt-tokens.service'
import { RedisService } from './redis.service'

describe('RedisService — epoca di sessione', () => {
  function servizioConFinta() {
    const archivio = new Map<string, string>()
    const servizio = Object.create(RedisService.prototype) as RedisService
    ;(servizio as unknown as { client: unknown }).client = {
      set: async (chiave: string, valore: string) => {
        archivio.set(chiave, valore)
        return 'OK'
      },
      get: async (chiave: string) => archivio.get(chiave) ?? null,
    }
    return servizio
  }

  it("registra e rilegge l'epoca di sessione di un utente", async () => {
    const servizio = servizioConFinta()

    const epoca = await servizio.impostaEpocaSessione('utente-1')
    const riletta = await servizio.leggiEpocaSessione('utente-1')

    expect(typeof epoca).toBe('number')
    expect(riletta).toBe(epoca)
  })

  it('restituisce null per un utente senza epoca registrata', async () => {
    const servizio = servizioConFinta()

    expect(await servizio.leggiEpocaSessione('mai-visto')).toBeNull()
  })

  // Con l'epoca e l'iat troncati al secondo, un token emesso nello stesso secondo PRIMA della revoca restava valido.
  describe('precisione sotto il secondo', () => {
    afterEach(() => jest.useRealTimers())

    const emetti = (tokens: JwtTokensService) => {
      const token = tokens.generateAccessToken({
        id: 'utente-1',
        email: 'utente@example.it',
        tenantId: 'azienda-1',
        role: 'ADMIN',
      })
      return tokens.verifyAccessToken(token)!
    }

    it("un token emesso nello stesso secondo ma prima dell'epoca e' precedente, uno emesso dopo no", async () => {
      const servizio = servizioConFinta()
      const jwt = new JwtService({ secret: 'segreto-di-prova' })
      const tokens = new JwtTokensService(jwt, createConfigServiceMock())
      const secondo = Date.UTC(2026, 11, 28, 12, 0, 0)
      jest.useFakeTimers({ now: secondo + 100 })
      const prima = emetti(tokens)
      jest.setSystemTime(secondo + 500)
      await servizio.impostaEpocaSessione('utente-1')
      jest.setSystemTime(secondo + 900)
      const dopo = emetti(tokens)

      const epoca = (await servizio.leggiEpocaSessione('utente-1'))!
      expect(prima.iat!).toBeLessThan(epoca)
      expect(dopo.iat!).toBeGreaterThanOrEqual(epoca)
      // Durata invariata: 15 minuti dall'emissione.
      expect(dopo.exp! - dopo.iat!).toBeGreaterThan(899)
      expect(dopo.exp! - dopo.iat!).toBeLessThanOrEqual(900)
    })
  })
})
