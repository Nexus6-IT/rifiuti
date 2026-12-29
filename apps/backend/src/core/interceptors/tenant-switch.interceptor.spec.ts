/**
 * TenantSwitchInterceptor — Test anti-leak e di scoping multi-tenant (WS-A)
 *
 * Scenari critici di sicurezza verificati:
 *   1. Utente normale senza header → usa tenant primario (no-op).
 *   2. SUPER_ADMIN con header → passthrough (già gestito dal middleware).
 *   3. Utente con header X-Tenant-ID di un tenant DI CUI È MEMBRO → switch corretto.
 *   4. Utente con header X-Tenant-ID di un tenant NON SUO → 403
 *      AZIENDA_SELEZIONATA_NON_ACCESSIBILE, l'handler non gira (niente ripiego sul primario,
 *      che scriverebbe nell'azienda sbagliata).
 *   5. Errore DB nella verifica → 503 VERIFICA_AZIENDA_NON_DISPONIBILE (la selezione resta).
 *   7. Rotta di recupero (@ConsentiSelezioneNonValida) → prosegue col tenant primario.
 *   8. Header che non è un UUID → stesso 403 di un'azienda inesistente, nessuna query.
 *   6. Header pari al tenant primario → autorizzato senza query DB (ottimizzazione).
 */

import {
  ExecutionContext,
  CallHandler,
  ForbiddenException,
  ServiceUnavailableException,
} from '@nestjs/common'
import { Reflector } from '@nestjs/core'
import { lastValueFrom, of } from 'rxjs'
import { TenantSwitchInterceptor } from './tenant-switch.interceptor'
import { MembershipService } from '../../api/me/membership.service'
import { TenantContext } from '../context/tenant-context'
import { ConsentiSelezioneNonValida } from '../decorators/consenti-selezione-non-valida.decorator'

/** Risposta attesa per un'azienda selezionata non accessibile (inesistente o non autorizzata). */
const RIFIUTO_ATTESO = {
  message: "L'azienda selezionata non è più accessibile: selezionane un'altra.",
  error: 'AZIENDA_SELEZIONATA_NON_ACCESSIBILE',
}

/** Rotte finte: una qualunque e una di recupero (elenco/switch delle aziende). */
class RotteFinte {
  qualunque() {}
  @ConsentiSelezioneNonValida()
  recupero() {}
}

/** Risposta attesa quando la verifica non si può fare (errore del database). */
const VERIFICA_NON_DISPONIBILE = {
  message: "Verifica dell'azienda selezionata non disponibile, riprova.",
  error: 'VERIFICA_AZIENDA_NON_DISPONIBILE',
}

// Gli id delle aziende sono UUID (colonne `@db.Uuid`): un header di altra forma si rifiuta
// prima di interrogare il database.
const TENANT_A = 'aaaaaaaa-0000-4000-8000-00000000000a' // primario
const TENANT_B = 'bbbbbbbb-0000-4000-8000-00000000000b' // autorizzato
const TENANT_C = 'cccccccc-0000-4000-8000-00000000000c' // non autorizzato
const TENANT_INESISTENTE = 'dddddddd-0000-4000-8000-00000000000d'

const USER_NORMALE = {
  id: 'user-normale-uuid',
  role: 'OPERATOR',
  tenantId: TENANT_A,
}

const USER_SUPER_ADMIN = {
  id: 'super-admin-uuid',
  role: 'SUPER_ADMIN',
  tenantId: '',
}

/** Costruisce un mock di ExecutionContext HTTP con i dati della request. */
function makeContext(
  headerTenantId: string | undefined,
  user: object | null,
  reqTenantId?: string,
  handler: () => void = RotteFinte.prototype.qualunque
): ExecutionContext {
  const req: any = {
    headers: {},
    user,
    tenantId: reqTenantId ?? (user as any)?.tenantId ?? '',
  }
  if (headerTenantId !== undefined) {
    req.headers['x-tenant-id'] = headerTenantId
  }

  return {
    getType: () => 'http',
    getHandler: () => handler,
    getClass: () => RotteFinte,
    switchToHttp: () => ({
      getRequest: () => req,
    }),
  } as unknown as ExecutionContext
}

/** Costruisce un CallHandler che emette un valore di risposta "segnale". */
function makeHandler(responseValue = 'RISPOSTA_ORIGINALE'): CallHandler {
  return { handle: () => of(responseValue) }
}

/** Helper: esegue l'interceptor e restituisce il valore emesso dall'Observable. */
async function runInterceptor(
  interceptor: TenantSwitchInterceptor,
  ctx: ExecutionContext,
  handler: CallHandler
): Promise<unknown> {
  const obs = interceptor.intercept(ctx, handler)
  return lastValueFrom(obs)
}

describe('TenantSwitchInterceptor', () => {
  let membershipMock: jest.Mocked<MembershipService>
  let interceptor: TenantSwitchInterceptor

  beforeEach(() => {
    membershipMock = {
      checkAccess: jest.fn(),
      listTenants: jest.fn(),
      switchTenant: jest.fn(),
    } as unknown as jest.Mocked<MembershipService>

    interceptor = new TenantSwitchInterceptor(membershipMock, new Reflector())
  })

  afterEach(() => {
    jest.clearAllMocks()
  })

  // ──────────────────────────────────────────────────────────────────────────
  // Scenario 1: Nessun header → passthrough
  // ──────────────────────────────────────────────────────────────────────────
  it('senza header X-Tenant-ID passa al handler senza modifiche', async () => {
    const ctx = makeContext(undefined, USER_NORMALE, TENANT_A)
    const handler = makeHandler()

    const result = await runInterceptor(interceptor, ctx, handler)

    expect(result).toBe('RISPOSTA_ORIGINALE')
    expect(membershipMock.checkAccess).not.toHaveBeenCalled()
  })

  // Token emesso dallo switch, senza header: l'azienda del token si verifica come quella dell'header.
  describe("senza header, token su un'azienda diversa da quella di casa", () => {
    it('accesso revocato: 403 e l handler non gira', async () => {
      membershipMock.checkAccess.mockResolvedValue(false)
      const handler = { handle: jest.fn(() => of('X')) }
      await expect(
        runInterceptor(interceptor, makeContext(undefined, USER_NORMALE, TENANT_C), handler)
      ).rejects.toMatchObject({ status: 403, response: RIFIUTO_ATTESO })
      expect(membershipMock.checkAccess).toHaveBeenCalledWith(USER_NORMALE.id, TENANT_C, TENANT_A)
      expect(handler.handle).not.toHaveBeenCalled()
    })

    it('accesso valido: prosegue su quell azienda', async () => {
      membershipMock.checkAccess.mockResolvedValue(true)
      let visto: string | null = null
      const handler = {
        handle: () => {
          visto = TenantContext.getStoreTenantId()
          return of('OK')
        },
      }
      await expect(
        runInterceptor(interceptor, makeContext(undefined, USER_NORMALE, TENANT_B), handler)
      ).resolves.toBe('OK')
      expect(visto).toBe(TENANT_B)
    })

    it('errore del database: 503', async () => {
      membershipMock.checkAccess.mockRejectedValue(new Error('db'))
      await expect(
        runInterceptor(interceptor, makeContext(undefined, USER_NORMALE, TENANT_B), makeHandler())
      ).rejects.toMatchObject({ status: 503, response: VERIFICA_NON_DISPONIBILE })
    })

    it('rotta di recupero: nessuna verifica, risponde', async () => {
      const ctx = makeContext(undefined, USER_NORMALE, TENANT_C, RotteFinte.prototype.recupero)
      await expect(runInterceptor(interceptor, ctx, makeHandler())).resolves.toBe(
        'RISPOSTA_ORIGINALE'
      )
      expect(membershipMock.checkAccess).not.toHaveBeenCalled()
    })
  })

  // ──────────────────────────────────────────────────────────────────────────
  // Scenario 2: SUPER_ADMIN → passthrough (middleware già gestisce)
  // ──────────────────────────────────────────────────────────────────────────
  it('SUPER_ADMIN con header → passthrough (non tocca la membership)', async () => {
    const ctx = makeContext(TENANT_B, USER_SUPER_ADMIN, '')
    const handler = makeHandler()

    const result = await runInterceptor(interceptor, ctx, handler)

    expect(result).toBe('RISPOSTA_ORIGINALE')
    expect(membershipMock.checkAccess).not.toHaveBeenCalled()
  })

  // ──────────────────────────────────────────────────────────────────────────
  // Scenario 3: Header = tenant primario → autorizzato senza query DB
  // ──────────────────────────────────────────────────────────────────────────
  it('header uguale al tenant primario → autorizzato (checkAccess restituisce true senza query aggiuntive)', async () => {
    membershipMock.checkAccess.mockResolvedValue(true)
    const ctx = makeContext(TENANT_A, USER_NORMALE, TENANT_A)
    let tenantInContesto: string | null = null

    const handler: CallHandler = {
      handle: () => {
        // Cattura il tenant attivo nel contesto al momento dell'esecuzione.
        tenantInContesto = TenantContext.getTenantId()
        return of('OK')
      },
    }

    await runInterceptor(interceptor, ctx, handler)

    // Il metodo checkAccess viene chiamato: il tenant primario è uguale → true immediato.
    // Il TenantContext viene sovrascritto con TENANT_A (che era già quello corretto).
    expect(tenantInContesto).toBe(TENANT_A)
  })

  // ──────────────────────────────────────────────────────────────────────────
  // Scenario 4 (CRITICO ANTI-LEAK): header di tenant NON autorizzato → fail-closed
  // ──────────────────────────────────────────────────────────────────────────
  it('ANTI-LEAK: header X-Tenant-ID di tenant non autorizzato → 403, handler non eseguito, req.tenantId invariato', async () => {
    membershipMock.checkAccess.mockResolvedValue(false)
    const ctx = makeContext(TENANT_C, USER_NORMALE, TENANT_A)
    const reqObj = ctx.switchToHttp().getRequest() as any
    const handle = jest.fn(() => of('OK'))

    const errore: any = await runInterceptor(interceptor, ctx, { handle }).catch(e => e)

    expect(errore).toBeInstanceOf(ForbiddenException)
    expect(errore.getResponse()).toEqual(RIFIUTO_ATTESO)
    // Niente ripiego sul tenant primario: l'handler non deve girare affatto.
    expect(handle).not.toHaveBeenCalled()
    expect(reqObj.tenantId).toBe(TENANT_A)
    expect(membershipMock.checkAccess).toHaveBeenCalledWith(USER_NORMALE.id, TENANT_C, TENANT_A)
  })

  it('azienda inesistente e azienda non autorizzata danno la stessa risposta (nessuna enumerazione)', async () => {
    // checkAccess restituisce false in entrambi i casi; la risposta non deve distinguerli.
    membershipMock.checkAccess.mockResolvedValue(false)
    const nonAutorizzata: any = await runInterceptor(
      interceptor,
      makeContext(TENANT_C, USER_NORMALE, TENANT_A),
      makeHandler()
    ).catch(e => e)
    const inesistente: any = await runInterceptor(
      interceptor,
      makeContext(TENANT_INESISTENTE, USER_NORMALE, TENANT_A),
      makeHandler()
    ).catch(e => e)

    expect(inesistente.getStatus()).toBe(403)
    expect(inesistente.getResponse()).toEqual(nonAutorizzata.getResponse())
  })

  it('header che non è un UUID → stesso 403, senza interrogare il database', async () => {
    // Su una colonna @db.Uuid Prisma rifiuterebbe il valore (P2023): non deve diventare un
    // errore del database né distinguersi da un'azienda inesistente.
    for (const header of ['tenant-che-non-esiste', "1' OR '1'='1", '12345']) {
      const handle = jest.fn(() => of('OK'))
      const errore: any = await runInterceptor(
        interceptor,
        makeContext(header, USER_NORMALE, TENANT_A),
        { handle }
      ).catch(e => e)

      expect({ header, status: errore.getStatus?.() }).toEqual({ header, status: 403 })
      expect(errore.getResponse()).toEqual(RIFIUTO_ATTESO)
      expect(handle).not.toHaveBeenCalled()
    }
    expect(membershipMock.checkAccess).not.toHaveBeenCalled()
  })

  it('rotta di recupero (@ConsentiSelezioneNonValida) con header non accessibile → prosegue col tenant primario', async () => {
    membershipMock.checkAccess.mockResolvedValue(false)
    const ctx = makeContext(TENANT_C, USER_NORMALE, TENANT_A, RotteFinte.prototype.recupero)
    const reqObj = ctx.switchToHttp().getRequest() as any
    let tenantInContesto: string | null = null

    await TenantContext.run({ tenantId: TENANT_A }, async () => {
      const result = await runInterceptor(interceptor, ctx, {
        handle: () => {
          tenantInContesto = TenantContext.getTenantId()
          return of('ELENCO_AZIENDE')
        },
      })
      expect(result).toBe('ELENCO_AZIENDE')
    })

    expect(tenantInContesto).toBe(TENANT_A)
    expect(reqObj.tenantId).toBe(TENANT_A)
  })

  // ──────────────────────────────────────────────────────────────────────────
  // Scenario 5: utente membro del tenant B → switch autorizzato
  // ──────────────────────────────────────────────────────────────────────────
  it('header X-Tenant-ID di tenant autorizzato → TenantContext sovrascritto con tenant B', async () => {
    membershipMock.checkAccess.mockResolvedValue(true)
    const ctx = makeContext(TENANT_B, USER_NORMALE, TENANT_A)
    const reqObj = ctx.switchToHttp().getRequest() as any
    let tenantInContesto: string | null = null

    const handler: CallHandler = {
      handle: () => {
        tenantInContesto = TenantContext.getTenantId()
        return of('DATI_TENANT_B')
      },
    }

    // Avvolgiamo con il contesto del middleware (TENANT_A).
    await TenantContext.run({ tenantId: TENANT_A }, async () => {
      const result = await runInterceptor(interceptor, ctx, handler)
      expect(result).toBe('DATI_TENANT_B')
    })

    // Il TenantContext durante l'esecuzione dell'handler deve essere TENANT_B.
    expect(tenantInContesto).toBe(TENANT_B)
    // req.tenantId deve essere aggiornato a TENANT_B.
    expect(reqObj.tenantId).toBe(TENANT_B)
    expect(membershipMock.checkAccess).toHaveBeenCalledWith(USER_NORMALE.id, TENANT_B, TENANT_A)
  })

  it("l'azienda di casa e' quella del DB, non req.tenantId: un token non vale come prova di accesso", async () => {
    // Token emesso quando l'utente era SUPER_ADMIN: il middleware ha messo in req.tenantId l'azienda
    // dell'header senza verificarla. Se quella valesse come azienda di casa, ogni azienda sarebbe aperta.
    membershipMock.checkAccess.mockImplementation(async (_utente, target, casa) => target === casa)
    const ctx = makeContext(TENANT_C, USER_NORMALE, TENANT_C)
    const handle = jest.fn(() => of('OK'))

    const errore: any = await runInterceptor(interceptor, ctx, { handle }).catch(e => e)

    expect(errore).toBeInstanceOf(ForbiddenException)
    expect(handle).not.toHaveBeenCalled()
    expect(membershipMock.checkAccess).toHaveBeenCalledWith(USER_NORMALE.id, TENANT_C, TENANT_A)
  })

  it('tenant-switch: checkAccess sul client di sistema prima del cambio', async () => {
    // MembershipService vero: il client dell'applicazione fallisce se toccato, quello di
    // sistema registra in quale contesto gira la verifica (deve essere quello PRIMA del cambio).
    const tenantViste: Array<string | null> = []
    const app: any = {
      tenant: { findFirst: jest.fn().mockRejectedValue(new Error('client app usato')) },
      consultantTenantAssociation: {
        findFirst: jest.fn().mockRejectedValue(new Error('client app usato')),
      },
    }
    const sistema: any = {
      tenant: {
        findFirst: jest.fn(() => {
          tenantViste.push(TenantContext.getStoreTenantId())
          return Promise.resolve({ id: TENANT_B })
        }),
      },
      consultantTenantAssociation: { findFirst: jest.fn() },
    }
    const reale = new MembershipService(app, sistema, { generateTokenPair: jest.fn() } as any)
    const conReale = new TenantSwitchInterceptor(reale, new Reflector())
    const ctx = makeContext(TENANT_B, USER_NORMALE, TENANT_A)

    let tenantHandler: string | null = null
    const handler: CallHandler = {
      handle: () => {
        tenantHandler = TenantContext.getStoreTenantId()
        return of('OK')
      },
    }
    await TenantContext.run({ tenantId: TENANT_A }, async () => {
      await runInterceptor(conReale, ctx, handler)
    })

    expect(sistema.tenant.findFirst).toHaveBeenCalled()
    expect(app.tenant.findFirst).not.toHaveBeenCalled()
    expect(tenantViste).toEqual([TENANT_A])
    expect(tenantHandler).toBe(TENANT_B)
  })

  // ──────────────────────────────────────────────────────────────────────────
  // Scenario 6: errore DB → 503 (la selezione resta valida, si riprova)
  // ──────────────────────────────────────────────────────────────────────────
  it('errore DB nella verifica → 503 VERIFICA_AZIENDA_NON_DISPONIBILE, handler non eseguito', async () => {
    membershipMock.checkAccess.mockRejectedValue(new Error('DB connection lost'))
    const ctx = makeContext(TENANT_B, USER_NORMALE, TENANT_A)
    const reqObj = ctx.switchToHttp().getRequest() as any
    const handle = jest.fn(() => of('OK'))

    const errore: any = await runInterceptor(interceptor, ctx, { handle }).catch(e => e)

    expect(errore).toBeInstanceOf(ServiceUnavailableException)
    // Il messaggio dell'errore interno non arriva al client.
    expect(errore.getResponse()).toEqual(VERIFICA_NON_DISPONIBILE)
    expect(handle).not.toHaveBeenCalled()
    expect(reqObj.tenantId).toBe(TENANT_A)
  })

  it('errore DB su una rotta di recupero → prosegue col tenant primario', async () => {
    membershipMock.checkAccess.mockRejectedValue(new Error('DB connection lost'))
    const ctx = makeContext(TENANT_B, USER_NORMALE, TENANT_A, RotteFinte.prototype.recupero)

    const result = await runInterceptor(interceptor, ctx, makeHandler('ELENCO_AZIENDE'))

    expect(result).toBe('ELENCO_AZIENDE')
    expect((ctx.switchToHttp().getRequest() as any).tenantId).toBe(TENANT_A)
  })

  // ──────────────────────────────────────────────────────────────────────────
  // Scenario 7: utente non autenticato (rotta pubblica con header) → passthrough
  // ──────────────────────────────────────────────────────────────────────────
  it('utente non autenticato con header → passthrough senza verifica', async () => {
    const ctx = makeContext(TENANT_B, null)
    const handler = makeHandler()

    const result = await runInterceptor(interceptor, ctx, handler)

    expect(result).toBe('RISPOSTA_ORIGINALE')
    expect(membershipMock.checkAccess).not.toHaveBeenCalled()
  })

  // ──────────────────────────────────────────────────────────────────────────
  // Scenario 8: contesto non HTTP (es. WebSocket/gRPC) → passthrough
  // ──────────────────────────────────────────────────────────────────────────
  it('contesto non HTTP → passthrough senza verifica', async () => {
    const nonHttpCtx = {
      getType: () => 'ws',
      switchToHttp: () => ({ getRequest: () => ({}) }),
    } as unknown as ExecutionContext
    const handler = makeHandler()

    const result = await runInterceptor(interceptor, nonHttpCtx, handler)

    expect(result).toBe('RISPOSTA_ORIGINALE')
    expect(membershipMock.checkAccess).not.toHaveBeenCalled()
  })
})
