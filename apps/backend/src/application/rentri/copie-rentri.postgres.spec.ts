/**
 * FIR in viaggio P10 — `fir_copie_rentri` contro un Postgres reale, collegato COME `wasteflow_app` (RLS ENABLE+FORCE):
 * isolamento fra aziende, nessuna cancellazione, chiave esterna composta, una copia per ruolo, coerenza stato/ruolo e
 * il repository Prisma (la conferma data non si ritira).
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
import { FIR } from '../../domain/fir/aggregates/fir.aggregate'
import { CopieRentriPrismaRepository } from '../../infrastructure/persistence/copie-rentri.repository'
import { FIRPrismaRepository } from '../../infrastructure/persistence/fir-prisma.repository'
import {
  PrismaService,
  creaPrismaServiceApplicativo,
} from '../../infrastructure/persistence/prisma.service'
import { partitaIvaUnica } from '../../test-support/anagrafiche-di-test'
import { NuovaCopia } from './copie-rentri.port'

describe('FIR in viaggio P10 — fir_copie_rentri, Postgres reale, ruolo wasteflow_app', () => {
  const owner = new PrismaClient({ datasourceUrl: urlProprietario })
  let app: PrismaService
  let repo: CopieRentriPrismaRepository
  const tenantCreati: string[] = []
  const REG = '11111111-1111-4111-8111-111111111111'

  interface Azienda {
    t: string
    fir: string
  }

  async function azienda(): Promise<Azienda> {
    const t = (
      await owner.tenant.create({
        data: { partitaIva: partitaIvaUnica(), ragioneSociale: 'Copie SRL', country: 'IT' },
      })
    ).id
    tenantCreati.push(t)
    const sigla = partitaIvaUnica()
    const utente = (
      await owner.user.create({
        data: {
          tenantId: t,
          keycloakId: `kc-cp-${sigla}`,
          fiscalCode: `CPU${sigla}`.slice(0, 16),
          firstName: 'Prova',
          lastName: 'Copie',
          email: `cp-${sigla}@example.test`,
          role: 'OPERATOR',
        },
      })
    ).id
    const fir = FIR.create({
      produttoreId: REG,
      rifiuto: { cerCode: '150101', quantita: 100 },
      trasportatoreId: REG,
      destinatarioId: REG,
      tenantId: t,
      creatoDaUserId: utente,
    } as any)
    await new FIRPrismaRepository(owner as any, owner as any).save(fir)
    return { t, fir: fir.id }
  }

  const nelTenant = <R>(tenantId: string, fn: () => Promise<R>) =>
    TenantContext.run({ tenantId }, async () => await fn())

  const da = (a: Azienda, extra: Partial<NuovaCopia> = {}): NuovaCopia => ({
    firId: a.fir,
    numeroFir: 'ABCD 123456 X',
    ruolo: 'PRODUTTORE',
    stato: 'DA_CONFERMARE',
    identificativoEnte: 'copia-1',
    ...extra,
  })

  beforeAll(async () => {
    app = creaPrismaServiceApplicativo()
    await app.onModuleInit()
    repo = new CopieRentriPrismaRepository(app)
    const [r] = await app.$queryRaw<{ u: string }[]>`SELECT current_user AS u`
    expect(r.u).toBe('wasteflow_app')
  })

  afterAll(async () => {
    for (const t of tenantCreati) {
      try {
        await owner.fIR.deleteMany({ where: { tenantId: t } })
        await owner.user.deleteMany({ where: { tenantId: t } })
        await owner.tenant.delete({ where: { id: t } })
      } catch (e) {
        console.error(`pulizia copie: azienda ${t} non cancellata`, e)
      }
    }
    await owner.$disconnect()
    await app.$disconnect()
  })

  it('RLS ENABLE+FORCE con isolamento_azienda e sola_lettura', async () => {
    const [t] = await owner.$queryRawUnsafe<{ rls: boolean; forzata: boolean }[]>(
      `SELECT relrowsecurity AS rls, relforcerowsecurity AS forzata FROM pg_class
       WHERE relname = 'fir_copie_rentri' AND relnamespace = 'public'::regnamespace`
    )
    expect(t).toEqual({ rls: true, forzata: true })
    const policy = await owner.$queryRawUnsafe<{ policyname: string }[]>(
      `SELECT policyname FROM pg_policies WHERE tablename = 'fir_copie_rentri' ORDER BY policyname`
    )
    expect(policy.map(p => p.policyname)).toEqual(['isolamento_azienda', 'sola_lettura'])
  })

  it('registra e rilegge una copia da confermare', async () => {
    const a = await azienda()
    const c = await nelTenant(a.t, () => repo.registra(a.t, da(a, { caricataIl: new Date() })))
    expect(c).toMatchObject({ firId: a.fir, ruolo: 'PRODUTTORE', stato: 'DA_CONFERMARE' })
    expect(await nelTenant(a.t, () => repo.elenca(a.t, a.fir))).toHaveLength(1)
    const dc = await nelTenant(a.t, () => repo.elencaDaConfermare(a.t))
    expect(dc.map(x => x.id)).toEqual([c.id])
  })

  it('una copia per ruolo: la seconda scrittura aggiorna, un altro ruolo ne crea una nuova', async () => {
    const a = await azienda()
    const c1 = await nelTenant(a.t, () => repo.registra(a.t, da(a)))
    const c2 = await nelTenant(a.t, () =>
      repo.registra(a.t, da(a, { identificativoEnte: 'copia-2' }))
    )
    expect(c2.id).toBe(c1.id)
    expect(c2.identificativoEnte).toBe('copia-2')
    await nelTenant(a.t, () => repo.registra(a.t, da(a, { ruolo: 'TRASPORTATORE' })))
    expect(await nelTenant(a.t, () => repo.elenca(a.t, a.fir))).toHaveLength(2)
  })

  it('la presa visione data non si ritira: CONFERMATA non torna DA_CONFERMARE', async () => {
    const a = await azienda()
    await nelTenant(a.t, () => repo.registra(a.t, da(a)))
    const quando = new Date()
    const conf = await nelTenant(a.t, () =>
      repo.registra(a.t, da(a, { stato: 'CONFERMATA', confermataIl: quando }))
    )
    expect(conf.stato).toBe('CONFERMATA')
    const dopo = await nelTenant(a.t, () => repo.registra(a.t, da(a)))
    expect(dopo.stato).toBe('CONFERMATA')
    expect(dopo.confermataIl).toEqual(quando)
    expect(await nelTenant(a.t, () => repo.elencaDaConfermare(a.t))).toEqual([])
  })

  it('CONFERMATA con confermataIl null esplicito (voce dell ente non confermata): CHECK conferma_coerente rispettato, data intatta', async () => {
    const a = await azienda()
    const quando = new Date()
    await nelTenant(a.t, () =>
      repo.registra(a.t, da(a, { stato: 'CONFERMATA', confermataIl: quando }))
    )
    const dopo = await nelTenant(a.t, () =>
      repo.registra(a.t, da(a, { stato: 'DA_CONFERMARE', confermataIl: null }))
    )
    expect(dopo.stato).toBe('CONFERMATA')
    expect(dopo.confermataIl).toEqual(quando)
    const [riga] = await owner.$queryRawUnsafe<{ stato: string; confermata_il: Date | null }[]>(
      `SELECT stato, confermata_il FROM fir_copie_rentri WHERE id = '${dopo.id}'::uuid`
    )
    expect(riga.stato).toBe('CONFERMATA')
    expect(riga.confermata_il).not.toBeNull()
  })

  it("il destinatario registra una copia CARICATA con l'hash dell'xFIR", async () => {
    const a = await azienda()
    const c = await nelTenant(a.t, () =>
      repo.registra(a.t, {
        firId: a.fir,
        numeroFir: 'ABCD 1 X',
        ruolo: 'DESTINATARIO',
        stato: 'CARICATA',
        identificativoEnte: 'x',
        numIscrSito: 'OP1234ABC000002-AB0002',
        xfirSha256: 'a'.repeat(64),
        caricataIl: new Date(),
      })
    )
    expect(c.xfirSha256).toBe('a'.repeat(64))
    expect(c.confermataIl).toBeNull()
  })

  it("un altro tenant non vede le copie dell'azienda, nemmeno passando il tenant giusto nel filtro", async () => {
    const a = await azienda()
    const b = await azienda()
    await nelTenant(a.t, () => repo.registra(a.t, da(a)))
    expect(await nelTenant(b.t, () => repo.elenca(a.t, a.fir))).toEqual([])
    expect(await nelTenant(b.t, () => repo.elencaDaConfermare(a.t))).toEqual([])
  })

  it("con il contesto di un'altra azienda la scrittura e' rifiutata dalla RLS", async () => {
    const a = await azienda()
    const b = await azienda()
    await expect(nelTenant(b.t, () => repo.registra(a.t, da(a)))).rejects.toThrow()
  })

  it('chiave composta, ruolo, stato e coerenza stato/ruolo/conferma: rifiutati dal database', async () => {
    const a = await azienda()
    const b = await azienda()
    const base = {
      numeroFir: 'ABCD 1 X',
      ruolo: 'PRODUTTORE',
      stato: 'DA_CONFERMARE',
      identificativoEnte: 'x',
    }
    // FIR di un altro tenant
    await expect(
      owner.firCopiaRentri.create({ data: { ...base, tenantId: b.t, firId: a.fir } })
    ).rejects.toThrow()
    await expect(
      owner.firCopiaRentri.create({ data: { ...base, tenantId: a.t, firId: a.fir, ruolo: 'BOH' } })
    ).rejects.toThrow()
    await expect(
      owner.firCopiaRentri.create({ data: { ...base, tenantId: a.t, firId: a.fir, stato: 'BOH' } })
    ).rejects.toThrow()
    // Il destinatario non ha copie «da confermare»; gli altri non ne hanno di «caricate».
    await expect(
      owner.firCopiaRentri.create({
        data: { ...base, tenantId: a.t, firId: a.fir, ruolo: 'DESTINATARIO' },
      })
    ).rejects.toThrow()
    await expect(
      owner.firCopiaRentri.create({
        data: { ...base, tenantId: a.t, firId: a.fir, stato: 'CARICATA' },
      })
    ).rejects.toThrow()
    // CONFERMATA senza data di conferma, o data senza CONFERMATA.
    await expect(
      owner.firCopiaRentri.create({
        data: { ...base, tenantId: a.t, firId: a.fir, stato: 'CONFERMATA' },
      })
    ).rejects.toThrow()
    await expect(
      owner.firCopiaRentri.create({
        data: { ...base, tenantId: a.t, firId: a.fir, confermataIl: new Date() },
      })
    ).rejects.toThrow()
    await expect(
      owner.firCopiaRentri.create({
        data: {
          ...base,
          tenantId: a.t,
          firId: a.fir,
          ruolo: 'DESTINATARIO',
          stato: 'CARICATA',
          xfirSha256: 'XYZ',
        },
      })
    ).rejects.toThrow()
  })

  it('il ruolo applicativo non cancella ne svuota la tabella, ma aggiorna', async () => {
    const a = await azienda()
    const c = await nelTenant(a.t, () => repo.registra(a.t, da(a)))
    await expect(
      nelTenant(a.t, () =>
        app.$executeRawUnsafe(`DELETE FROM fir_copie_rentri WHERE id = '${c.id}'::uuid`)
      )
    ).rejects.toThrow(/permission denied/i)
    await expect(
      nelTenant(a.t, () => app.$executeRawUnsafe(`TRUNCATE fir_copie_rentri`))
    ).rejects.toThrow(/permission denied/i)
    expect(await nelTenant(a.t, () => repo.elenca(a.t, a.fir))).toHaveLength(1)
  })
})
