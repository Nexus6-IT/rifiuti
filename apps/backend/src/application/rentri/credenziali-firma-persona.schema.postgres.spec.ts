/**
 * App campo C1 — `credenziali_firma_persona` contro un Postgres reale, collegato COME `wasteflow_app`
 * (RLS ENABLE+FORCE): isolamento fra aziende, una sola credenziale ATTIVA per utente e per
 * `credentials_id`, CHECK di lunghezza e di coerenza della revoca, chiavi esterne composte, niente
 * DELETE (la revoca e' un UPDATE) e le due colonne nuove della sessione di firma.
 */
import { PrismaClient } from '@prisma/client'
import { urlComeRuolo } from '../../infrastructure/database/client-come-ruolo'

const urlProprietario =
  process.env.DATABASE_URL ??
  'postgresql://wasteflow:wasteflow_ci@127.0.0.1:55438/wasteflow_ci?schema=public'
process.env.DATABASE_URL = urlComeRuolo(
  'wasteflow_app',
  process.env.DB_APP_PASSWORD ?? 'wasteflow_app_dev',
  urlProprietario
)

import { TenantContext } from '../../core/context/tenant-context'
import {
  PrismaService,
  creaPrismaServiceApplicativo,
} from '../../infrastructure/persistence/prisma.service'
import { cancellaAziendeDiProva } from '../../test-support/cancella-azienda-di-prova'
import { creaAziendaCampo, type AziendaCampo } from '../../test-support/campo-di-test'

describe('App campo C1 — credenziali di firma per persona, Postgres reale, ruolo wasteflow_app', () => {
  const owner = new PrismaClient({ datasourceUrl: urlProprietario })
  let app: PrismaService
  const creati: string[] = []

  const azienda = async (): Promise<AziendaCampo> => {
    const a = await creaAziendaCampo(owner)
    creati.push(a.t)
    return a
  }
  const nelTenant = <R>(t: string, fn: () => Promise<R>) =>
    TenantContext.run({ tenantId: t }, async () => await fn())

  let progressivo = 0
  const codice = () => `CRD${String(++progressivo).padStart(6, '0')}`.slice(0, 9)

  const dati = (a: AziendaCampo, utenteId: string, credentialsId = codice()) => ({
    tenantId: a.t,
    utenteId,
    credentialsId,
    verificataIl: new Date(),
    statoEnte: 'Attivo',
    sitiAbilitati: 1,
    creataDa: a.admin,
  })

  beforeAll(async () => {
    app = creaPrismaServiceApplicativo()
    await app.onModuleInit()
    const [r] = await app.$queryRaw<{ u: string }[]>`SELECT current_user AS u`
    expect(r.u).toBe('wasteflow_app')
  })

  afterAll(async () => {
    for (const t of creati) {
      try {
        await cancellaAziendeDiProva(owner, t)
      } catch (e) {
        console.error(`pulizia credenziali persona: azienda ${t} non cancellata`, e)
      }
    }
    await owner.$disconnect()
    await app.$disconnect()
  })

  it('crea una credenziale ATTIVA e la rilegge solo dentro la propria azienda', async () => {
    const a = await azienda()
    const b = await azienda()
    const c = await nelTenant(a.t, () =>
      app.credenzialeFirmaPersona.create({ data: dati(a, a.utente1) })
    )
    expect(c.stato).toBe('ATTIVA')

    expect(await nelTenant(a.t, () => app.credenzialeFirmaPersona.findMany())).toHaveLength(1)
    expect(await nelTenant(b.t, () => app.credenzialeFirmaPersona.findMany())).toHaveLength(0)
  })

  it("una sola credenziale ATTIVA per utente; dopo la revoca se ne puo creare un'altra", async () => {
    const a = await azienda()
    const prima = await nelTenant(a.t, () =>
      app.credenzialeFirmaPersona.create({ data: dati(a, a.utente1) })
    )
    await expect(
      nelTenant(a.t, () => app.credenzialeFirmaPersona.create({ data: dati(a, a.utente1) }))
    ).rejects.toThrow()

    await nelTenant(a.t, () =>
      app.credenzialeFirmaPersona.update({
        where: { id: prima.id },
        data: {
          stato: 'REVOCATA',
          revocataIl: new Date(),
          revocataDa: a.admin,
          motivoRevoca: 'prova',
        },
      })
    )
    const seconda = await nelTenant(a.t, () =>
      app.credenzialeFirmaPersona.create({
        data: { ...dati(a, a.utente1), sostituisceId: prima.id },
      })
    )
    expect(seconda.sostituisceId).toBe(prima.id)
  })

  it('un credentials_id ATTIVO non puo stare su due persone della stessa azienda', async () => {
    const a = await azienda()
    const id = codice()
    await nelTenant(a.t, () => app.credenzialeFirmaPersona.create({ data: dati(a, a.utente1, id) }))
    await expect(
      nelTenant(a.t, () => app.credenzialeFirmaPersona.create({ data: dati(a, a.utente2, id) }))
    ).rejects.toThrow()
  })

  it('lo stesso credentials_id in due aziende diverse non confligge (indice per azienda)', async () => {
    const a = await azienda()
    const b = await azienda()
    const id = codice()
    await nelTenant(a.t, () => app.credenzialeFirmaPersona.create({ data: dati(a, a.utente1, id) }))
    await expect(
      nelTenant(b.t, () => app.credenzialeFirmaPersona.create({ data: dati(b, b.utente1, id) }))
    ).resolves.toBeDefined()
  })

  it('i CHECK rifiutano un credentials_id di lunghezza errata e una revoca incoerente', async () => {
    const a = await azienda()
    await expect(
      nelTenant(a.t, () =>
        app.credenzialeFirmaPersona.create({ data: dati(a, a.utente1, 'CORTO') })
      )
    ).rejects.toThrow()
    await expect(
      nelTenant(a.t, () =>
        app.credenzialeFirmaPersona.create({
          data: { ...dati(a, a.utente1), stato: 'REVOCATA' },
        })
      )
    ).rejects.toThrow()
    await expect(
      nelTenant(a.t, () =>
        app.credenzialeFirmaPersona.create({
          data: { ...dati(a, a.utente1), revocataIl: new Date() },
        })
      )
    ).rejects.toThrow()
    await expect(
      nelTenant(a.t, () =>
        app.credenzialeFirmaPersona.create({ data: { ...dati(a, a.utente1), stato: 'ALTRO' } })
      )
    ).rejects.toThrow()
  })

  it("la chiave esterna composta rifiuta un utente di un'altra azienda", async () => {
    const a = await azienda()
    const b = await azienda()
    await expect(
      nelTenant(a.t, () => app.credenzialeFirmaPersona.create({ data: dati(a, b.utente1) }))
    ).rejects.toThrow()
  })

  it("un'altra azienda non puo scrivere con il tenant_id di un'altra (WITH CHECK)", async () => {
    const a = await azienda()
    const b = await azienda()
    await expect(
      nelTenant(b.t, () => app.credenzialeFirmaPersona.create({ data: dati(a, a.utente1) }))
    ).rejects.toThrow()
  })

  it('niente DELETE per il ruolo applicativo: la revoca e un UPDATE', async () => {
    const a = await azienda()
    const c = await nelTenant(a.t, () =>
      app.credenzialeFirmaPersona.create({ data: dati(a, a.utente1) })
    )
    await expect(
      nelTenant(a.t, () => app.credenzialeFirmaPersona.delete({ where: { id: c.id } }))
    ).rejects.toThrow()
  })

  it('la sessione di firma salva credentials_id e credenziale_persona_id; il legame e per azienda', async () => {
    const a = await azienda()
    const b = await azienda()
    const c = await nelTenant(a.t, () =>
      app.credenzialeFirmaPersona.create({ data: dati(a, a.utente1) })
    )
    const cb = await nelTenant(b.t, () =>
      app.credenzialeFirmaPersona.create({ data: dati(b, b.utente1) })
    )
    // Una FIR basta per la FK della sessione: la creiamo col client proprietario.
    const { FIR } = await import('../../domain/fir/aggregates/fir.aggregate')
    const { FIRPrismaRepository } = await import(
      '../../infrastructure/persistence/fir-prisma.repository'
    )
    const REG = '11111111-1111-4111-8111-111111111111'
    const fir = FIR.create({
      produttoreId: REG,
      rifiuto: { cerCode: '150101', quantita: 100 },
      trasportatoreId: REG,
      destinatarioId: REG,
      tenantId: a.t,
      creatoDaUserId: a.admin,
    } as any)
    await new FIRPrismaRepository(owner as any, owner as any).save(fir)

    const base = {
      tenantId: a.t,
      firId: fir.id,
      tipoOperazione: 'ACCETTAZIONE',
      scadenza: new Date(Date.now() + 120_000),
      utenteId: a.utente1,
    }
    const s = await nelTenant(a.t, () =>
      app.firSessioneFirmaRentri.create({
        data: { ...base, credentialsId: c.credentialsId, credenzialePersonaId: c.id },
      })
    )
    expect(s.credentialsId).toBe(c.credentialsId)
    expect(s.credenzialePersonaId).toBe(c.id)

    // credenziale di un'altra azienda: la FK composta lo impedisce
    await expect(
      nelTenant(a.t, () =>
        app.firSessioneFirmaRentri.create({
          data: { ...base, credentialsId: cb.credentialsId, credenzialePersonaId: cb.id },
        })
      )
    ).rejects.toThrow()
  })
})
