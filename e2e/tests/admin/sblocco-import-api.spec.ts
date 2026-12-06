import { test, expect, type APIRequestContext } from '@playwright/test'
import type { PrismaClient } from '@prisma/client'
import { devLoginTokens } from '../../utils/api-client'
import { clientDbLocale, MOTIVO_DB_NON_LOCALE } from '../../utils/azienda-di-test'
import { getApiUrl, isProductionTarget } from '../../utils/env'
import { cancellaAziendeDiProva } from '../../../apps/backend/src/test-support/cancella-azienda-di-prova'
import {
  aziendaPerSblocco,
  concludiLotto,
  lottoConcluso,
  movimentoPerSblocco,
  rapportoChiusoDiProva,
  type AziendaSblocco,
} from '../../../apps/backend/src/test-support/migrazione/sblocco-di-test'

/**
 * E2E - Import I9: sblocco dell'invio di un lotto importato, contro il BACKEND VERO (decisione D9,
 * opzione A del piano seguiti, 2026-12-06). Completa `sblocco-invio-import.spec.ts`, che prova la
 * pagina con l'API simulata (`page.route`): qui la rotta `POST /admin/import/lotti/:id/sblocca[/anteprima]`
 * gira davvero, con la funzione `sblocca_importati` del database, e l'esito si legge dal database.
 *
 * Premesse costruite dallo spec, nessun dato preesistente: un'azienda dedicata (stessi aiuti dei test
 * `*.postgres.spec.ts` di `application/migrazione/sblocco`) con un lotto di REGISTRO concluso, tre
 * movimenti (identificativo RENTRI noto, in coda, fuori dall'obbligo) e un rapporto CHIUSO col verbale.
 * L'attore e' il SUPER_ADMIN del seed (`superadmin@test.com`, `prisma/seed-test-user.ts`), che sta in
 * un'altra azienda: la rotta indica l'azienda nel corpo (`tenantId`). Un ADMIN (quello dell'azienda di
 * prova) deve essere rifiutato.
 *
 * Pulizia: l'azienda di prova si cancella per id esatto in `afterAll`. Solo con database locale.
 */
const EMAIL_SUPER_ADMIN = 'superadmin@test.com'

test.describe.configure({ mode: 'serial' })

test.describe('Sblocco dell’invio degli importati — API reale, SUPER_ADMIN', () => {
  test.skip(isProductionTarget(), 'Crea aziende di prova nel database: mai contro produzione.')

  let owner: PrismaClient | null = null
  let az: AziendaSblocco
  let lottoId: string
  let radiceId: string
  let versione: number
  let movGiaSu: string
  let movCoda: string
  let movFuori: string
  let tokenSuper: string
  let tokenAdmin: string

  const statoDi = async (movimentoId: string) =>
    (await owner!.movimentoTrasmissioneRentri.findUniqueOrThrow({ where: { movimentoId } })).stato

  const intestazioni = (token: string) => ({ Authorization: `Bearer ${token}` })
  const corpo = (extra: Record<string, unknown> = {}) => ({
    tenantId: az.tenantId,
    rapportoId: radiceId,
    versione,
    ...extra,
  })
  const url = (coda: string) => `${getApiUrl()}/admin/import/lotti/${lottoId}/${coda}`
  const post = (request: APIRequestContext, token: string, coda: string, dati: unknown) =>
    request.post(url(coda), { headers: intestazioni(token), data: dati, failOnStatusCode: false })

  test.beforeAll(async () => {
    owner = clientDbLocale()
    test.skip(!owner, MOTIVO_DB_NON_LOCALE)
    az = await aziendaPerSblocco(owner!, { ruolo: 'ADMIN' })
    lottoId = await lottoConcluso(owner!, az.tenantId)
    const giaSu = await movimentoPerSblocco(owner!, az, lottoId, {
      identificativo: 'M0000000000000000009',
    })
    const coda = await movimentoPerSblocco(owner!, az, lottoId)
    const fuori = await movimentoPerSblocco(owner!, az, lottoId, { data: '2024-06-01T10:00:00Z' })
    movGiaSu = giaSu.movimentoId
    movCoda = coda.movimentoId
    movFuori = fuori.movimentoId
    await concludiLotto(owner!, lottoId)
    const rapporto = await rapportoChiusoDiProva(owner!, az, [lottoId])
    radiceId = rapporto.radiceId
    versione = rapporto.versione
    tokenSuper = (await devLoginTokens(EMAIL_SUPER_ADMIN)).accessToken
    // ADMIN dell'azienda di prova (creato da `aziendaPerSblocco`), NON admin@test.com: la sessione e'
    // unica per utente, un login di admin@test.com disconnetterebbe le altre spec che lo usano.
    tokenAdmin = (await devLoginTokens(`sblocco-${az.tenantId}@example.test`)).accessToken
  })

  test.afterAll(async () => {
    if (!owner) return
    try {
      if (az) await cancellaAziendeDiProva(owner, [az.tenantId])
    } finally {
      await owner.$disconnect()
    }
  })

  test('un ADMIN non puo’ sbloccare: 403, nulla cambia', async ({ request }) => {
    const anteprima = await post(request, tokenAdmin, 'sblocca/anteprima', corpo())
    expect(anteprima.status()).toBe(403)
    const sblocco = await post(request, tokenAdmin, 'sblocca', corpo({ conferma: true }))
    expect(sblocco.status()).toBe(403)
    expect(await statoDi(movCoda)).toBe('DA_RICONCILIARE')
  })

  test('l’anteprima del SUPER_ADMIN dà i conteggi e non cambia nulla', async ({ request }) => {
    const r = await post(request, tokenSuper, 'sblocca/anteprima', corpo())
    expect(r.status(), await r.text()).toBe(200)
    expect(await r.json()).toMatchObject({
      giaSuRentri: 1,
      daTrasmettere: 1,
      nonTrasmissibili: 1,
      firSbloccati: 0,
      obbligoDal: '2025-02-13',
    })
    for (const id of [movGiaSu, movCoda, movFuori])
      expect(await statoDi(id)).toBe('DA_RICONCILIARE')
    expect(await owner!.sbloccoImport.count({ where: { lottoImportId: lottoId } })).toBe(0)
  })

  test('senza la conferma esplicita lo sblocco è rifiutato (400)', async ({ request }) => {
    const r = await post(request, tokenSuper, 'sblocca', corpo({ conferma: false }))
    expect(r.status()).toBe(400)
    expect(await statoDi(movCoda)).toBe('DA_RICONCILIARE')
  })

  test('con una versione del rapporto diversa da quella letta: 409, nulla cambia', async ({
    request,
  }) => {
    const r = await post(
      request,
      tokenSuper,
      'sblocca',
      corpo({ conferma: true, versione: versione + 1 })
    )
    expect(r.status()).toBe(409)
    expect(await statoDi(movCoda)).toBe('DA_RICONCILIARE')
  })

  test('lo sblocco classifica le righe, scrive la traccia e un secondo sblocco è 409', async ({
    request,
  }) => {
    const r = await post(request, tokenSuper, 'sblocca', corpo({ conferma: true }))
    expect(r.status(), await r.text()).toBe(200)
    const esito = (await r.json()) as { sbloccoId: string }
    expect(esito).toMatchObject({
      giaSuRentri: 1,
      daTrasmettere: 1,
      nonTrasmissibili: 1,
      firSbloccati: 0,
    })
    expect(await statoDi(movGiaSu)).toBe('GIA_SU_RENTRI')
    expect(await statoDi(movCoda)).toBe('DA_TRASMETTERE')
    expect(await statoDi(movFuori)).toBe('NON_TRASMISSIBILE')

    const traccia = await owner!.sbloccoImport.findUniqueOrThrow({
      where: { lottoImportId: lottoId },
    })
    expect(traccia.id).toBe(esito.sbloccoId)
    expect(traccia.rapportoRadiceId).toBe(radiceId)
    expect(traccia.obbligoDal.toISOString().slice(0, 10)).toBe('2025-02-13')

    const ancora = await post(request, tokenSuper, 'sblocca', corpo({ conferma: true }))
    expect(ancora.status()).toBe(409)
  })
})
