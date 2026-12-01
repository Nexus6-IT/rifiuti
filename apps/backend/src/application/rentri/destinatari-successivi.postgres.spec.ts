/**
 * FIR in viaggio P8 — `fir_destinatari_successivi` contro un Postgres reale, collegato COME `wasteflow_app` (RLS
 * ENABLE+FORCE): isolamento fra aziende, nessuna cancellazione, chiavi esterne composte, ordine, idempotenza per
 * invio e annullamento, e il repository Prisma.
 */
import { PrismaClient } from '@prisma/client'
import { randomUUID } from 'crypto'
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
import { DestinatariSuccessiviPrismaRepository } from '../../infrastructure/persistence/destinatari-successivi.repository'
import { FIRPrismaRepository } from '../../infrastructure/persistence/fir-prisma.repository'
import {
  PrismaService,
  creaPrismaServiceApplicativo,
} from '../../infrastructure/persistence/prisma.service'
import { partitaIvaUnica } from '../../test-support/anagrafiche-di-test'
import { NuovoDestinatarioSuccessivo } from './destinatari-successivi.port'

describe('FIR in viaggio P8 — fir_destinatari_successivi, Postgres reale, ruolo wasteflow_app', () => {
  const owner = new PrismaClient({ datasourceUrl: urlProprietario })
  let app: PrismaService
  let repo: DestinatariSuccessiviPrismaRepository
  const tenantCreati: string[] = []
  const REG = '11111111-1111-4111-8111-111111111111'

  interface Azienda {
    t: string
    fir: string
  }

  async function azienda(): Promise<Azienda> {
    const t = (
      await owner.tenant.create({
        data: { partitaIva: partitaIvaUnica(), ragioneSociale: 'Successivi SRL', country: 'IT' },
      })
    ).id
    tenantCreati.push(t)
    const sigla = partitaIvaUnica()
    const utente = (
      await owner.user.create({
        data: {
          tenantId: t,
          keycloakId: `kc-ds-${sigla}`,
          fiscalCode: `DSU${sigla}`.slice(0, 16),
          firstName: 'Prova',
          lastName: 'Successivi',
          email: `ds-${sigla}@example.test`,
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

  const dati = (extra: Partial<NuovoDestinatarioSuccessivo> = {}): NuovoDestinatarioSuccessivo => ({
    destinatarioId: REG,
    sedeId: null,
    denominazione: 'Recuperi Nord Srl',
    codiceFiscale: '01234567890',
    numIscrSito: null,
    indirizzo: 'Via Roma 1, Milano',
    corpo: { codice_fiscale: '01234567890', denominazione: 'Recuperi Nord Srl' },
    eventoInvioId: randomUUID(),
    ...extra,
  })

  beforeAll(async () => {
    app = creaPrismaServiceApplicativo()
    await app.onModuleInit()
    repo = new DestinatariSuccessiviPrismaRepository(app)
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
        console.error(`pulizia destinatari successivi: azienda ${t} non cancellata`, e)
      }
    }
    await owner.$disconnect()
    await app.$disconnect()
  })

  it('RLS ENABLE+FORCE con isolamento_azienda e sola_lettura', async () => {
    const [t] = await owner.$queryRawUnsafe<{ rls: boolean; forzata: boolean }[]>(
      `SELECT relrowsecurity AS rls, relforcerowsecurity AS forzata FROM pg_class
       WHERE relname = 'fir_destinatari_successivi' AND relnamespace = 'public'::regnamespace`
    )
    expect(t).toEqual({ rls: true, forzata: true })
    const policy = await owner.$queryRawUnsafe<{ policyname: string }[]>(
      `SELECT policyname FROM pg_policies WHERE tablename = 'fir_destinatari_successivi' ORDER BY policyname`
    )
    expect(policy.map(p => p.policyname)).toEqual(['isolamento_azienda', 'sola_lettura'])
  })

  it('aggiunge e rilegge un destinatario: ordine 1, non annullato, corpo conservato', async () => {
    const a = await azienda()
    const d = dati()
    const { creato, destinatario } = await nelTenant(a.t, () => repo.aggiungi(a.t, a.fir, d))
    expect(creato).toBe(true)
    expect(destinatario).toMatchObject({
      tenantId: a.t,
      firId: a.fir,
      ordine: 1,
      denominazione: 'Recuperi Nord Srl',
      codiceFiscale: '01234567890',
      annullato: false,
      eventoInvioId: d.eventoInvioId,
    })
    expect(destinatario.corpo).toEqual(d.corpo)
    expect(await nelTenant(a.t, () => repo.elenca(a.t, a.fir))).toHaveLength(1)
  })

  it('i destinatari successivi si accumulano in ordine: il FIR li conserva tutti', async () => {
    const a = await azienda()
    await nelTenant(a.t, () => repo.aggiungi(a.t, a.fir, dati({ denominazione: 'Primo' })))
    await nelTenant(a.t, () =>
      repo.aggiungi(
        a.t,
        a.fir,
        dati({
          denominazione: 'Secondo',
          codiceFiscale: null,
          numIscrSito: 'OP1234ABC000002-AB0002',
        })
      )
    )
    const lista = await nelTenant(a.t, () => repo.elenca(a.t, a.fir))
    expect(lista.map(x => [x.ordine, x.denominazione])).toEqual([
      [1, 'Primo'],
      [2, 'Secondo'],
    ])
  })

  it('idempotente per invio: lo stesso evento non crea una seconda riga', async () => {
    const a = await azienda()
    const d = dati()
    const prima = await nelTenant(a.t, () => repo.aggiungi(a.t, a.fir, d))
    const seconda = await nelTenant(a.t, () => repo.aggiungi(a.t, a.fir, d))
    expect(seconda.creato).toBe(false)
    expect(seconda.destinatario.id).toBe(prima.destinatario.id)
    expect(await nelTenant(a.t, () => repo.elenca(a.t, a.fir))).toHaveLength(1)
  })

  it('due scritture concorrenti dello stesso invio producono una sola riga', async () => {
    const a = await azienda()
    const d = dati()
    const esiti = await Promise.all([
      nelTenant(a.t, () => repo.aggiungi(a.t, a.fir, d)),
      nelTenant(a.t, () => repo.aggiungi(a.t, a.fir, d)),
    ])
    expect(esiti.filter(e => e.creato)).toHaveLength(1)
    expect(await nelTenant(a.t, () => repo.elenca(a.t, a.fir))).toHaveLength(1)
  })

  it('due invii diversi concorrenti non collidono sull ordine', async () => {
    const a = await azienda()
    await Promise.all([
      nelTenant(a.t, () => repo.aggiungi(a.t, a.fir, dati())),
      nelTenant(a.t, () => repo.aggiungi(a.t, a.fir, dati())),
    ])
    const lista = await nelTenant(a.t, () => repo.elenca(a.t, a.fir))
    expect(lista.map(x => x.ordine)).toEqual([1, 2])
  })

  it("annullaUltimo segna l'ultimo non annullato, mai una cancellazione; un nuovo invio prende l'ordine dopo", async () => {
    const a = await azienda()
    await nelTenant(a.t, () => repo.aggiungi(a.t, a.fir, dati({ denominazione: 'Primo' })))
    expect(await nelTenant(a.t, () => repo.annullaUltimo(a.t, a.fir))).toBe(true)
    expect(await nelTenant(a.t, () => repo.annullaUltimo(a.t, a.fir))).toBe(false)
    await nelTenant(a.t, () => repo.aggiungi(a.t, a.fir, dati({ denominazione: 'Secondo' })))
    const lista = await nelTenant(a.t, () => repo.elenca(a.t, a.fir))
    expect(lista.map(x => [x.ordine, x.denominazione, x.annullato])).toEqual([
      [1, 'Primo', true],
      [2, 'Secondo', false],
    ])
  })

  it("un altro tenant non vede i destinatari dell'azienda, nemmeno passando il tenant giusto nel filtro", async () => {
    const a = await azienda()
    const b = await azienda()
    await nelTenant(a.t, () => repo.aggiungi(a.t, a.fir, dati()))
    expect(await nelTenant(b.t, () => repo.elenca(b.t, a.fir))).toEqual([])
    expect(await nelTenant(b.t, () => repo.elenca(a.t, a.fir))).toEqual([])
  })

  it("con il contesto di un'altra azienda la scrittura e' rifiutata dalla RLS", async () => {
    const a = await azienda()
    const b = await azienda()
    await expect(nelTenant(b.t, () => repo.aggiungi(a.t, a.fir, dati()))).rejects.toThrow()
    expect(await nelTenant(a.t, () => repo.elenca(a.t, a.fir))).toEqual([])
  })

  it('chiave composta: un FIR di un altro tenant e un ordine non positivo rifiutati dal database', async () => {
    const a = await azienda()
    const b = await azienda()
    await expect(
      owner.$executeRawUnsafe(
        `INSERT INTO fir_destinatari_successivi (tenant_id, fir_id, ordine, denominazione, codice_fiscale, corpo, evento_invio_id)
         VALUES ('${a.t}', '${b.fir}', 1, 'X', '01234567890', '{}', gen_random_uuid())`
      )
    ).rejects.toThrow(/fir_destinatari_successivi_fir_fkey/)
    await expect(
      owner.$executeRawUnsafe(
        `INSERT INTO fir_destinatari_successivi (tenant_id, fir_id, ordine, denominazione, codice_fiscale, corpo, evento_invio_id)
         VALUES ('${a.t}', '${a.fir}', 0, 'X', '01234567890', '{}', gen_random_uuid())`
      )
    ).rejects.toThrow(/fir_destinatari_successivi_ordine_positivo/)
  })

  it('senza codice fiscale ne sito iscritto il destinatario non e identificabile: rifiutato', async () => {
    const a = await azienda()
    await expect(
      nelTenant(a.t, () =>
        repo.aggiungi(a.t, a.fir, dati({ codiceFiscale: null, numIscrSito: null }))
      )
    ).rejects.toThrow(/fir_destinatari_successivi_identita/)
  })

  it('il ruolo applicativo non cancella ne svuota la tabella, ma aggiorna (annullamento)', async () => {
    const a = await azienda()
    const { destinatario } = await nelTenant(a.t, () => repo.aggiungi(a.t, a.fir, dati()))
    for (const sql of [
      `DELETE FROM fir_destinatari_successivi WHERE id = '${destinatario.id}'`,
      `TRUNCATE fir_destinatari_successivi`,
    ]) {
      await expect(nelTenant(a.t, () => app.$executeRawUnsafe(sql))).rejects.toThrow(
        /permission denied/
      )
    }
    expect(await nelTenant(a.t, () => repo.elenca(a.t, a.fir))).toHaveLength(1)
  })
})
