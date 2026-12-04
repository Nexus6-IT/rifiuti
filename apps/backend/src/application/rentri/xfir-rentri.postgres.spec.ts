/**
 * FIR in viaggio P9 — `fir_xfir_rentri` contro un Postgres reale, collegato COME `wasteflow_app` (RLS ENABLE+FORCE):
 * isolamento fra aziende, nessuna cancellazione, chiave esterna composta, versioni, dedup sull'hash e esito della
 * validazione, e il repository Prisma.
 */
import { PrismaClient } from '@prisma/client'
import { createHash } from 'crypto'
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
import { XfirRentriPrismaRepository } from '../../infrastructure/persistence/xfir-rentri.repository'
import { FIRPrismaRepository } from '../../infrastructure/persistence/fir-prisma.repository'
import {
  PrismaService,
  creaPrismaServiceApplicativo,
} from '../../infrastructure/persistence/prisma.service'
import { partitaIvaUnica } from '../../test-support/anagrafiche-di-test'
import { NuovoXfir } from './xfir-rentri.port'

describe('FIR in viaggio P9 — fir_xfir_rentri, Postgres reale, ruolo wasteflow_app', () => {
  const owner = new PrismaClient({ datasourceUrl: urlProprietario })
  let app: PrismaService
  let repo: XfirRentriPrismaRepository
  const tenantCreati: string[] = []
  const REG = '11111111-1111-4111-8111-111111111111'

  interface Azienda {
    t: string
    fir: string
  }

  async function azienda(): Promise<Azienda> {
    const t = (
      await owner.tenant.create({
        data: { partitaIva: partitaIvaUnica(), ragioneSociale: 'Xfir SRL', country: 'IT' },
      })
    ).id
    tenantCreati.push(t)
    const sigla = partitaIvaUnica()
    const utente = (
      await owner.user.create({
        data: {
          tenantId: t,
          keycloakId: `kc-xf-${sigla}`,
          fiscalCode: `XFU${sigla}`.slice(0, 16),
          firstName: 'Prova',
          lastName: 'Xfir',
          email: `xf-${sigla}@example.test`,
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

  const dati = (testo: string, extra: Partial<NuovoXfir> = {}): NuovoXfir => {
    const contenuto = Buffer.from(`PK-fake-${testo}`, 'utf8')
    return {
      numeroFir: 'ABCD 123456 X',
      contenuto,
      sha256: createHash('sha256').update(contenuto).digest('hex'),
      nomeFile: 'fir.zip',
      statoFormulario: 'Accettato',
      origine: 'AUTOMATICO',
      ...extra,
    }
  }

  beforeAll(async () => {
    app = creaPrismaServiceApplicativo()
    await app.onModuleInit()
    repo = new XfirRentriPrismaRepository(app)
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
        console.error(`pulizia xFIR: azienda ${t} non cancellata`, e)
      }
    }
    await owner.$disconnect()
    await app.$disconnect()
  })

  it('RLS ENABLE+FORCE con isolamento_azienda e sola_lettura', async () => {
    const [t] = await owner.$queryRawUnsafe<{ rls: boolean; forzata: boolean }[]>(
      `SELECT relrowsecurity AS rls, relforcerowsecurity AS forzata FROM pg_class
       WHERE relname = 'fir_xfir_rentri' AND relnamespace = 'public'::regnamespace`
    )
    expect(t).toEqual({ rls: true, forzata: true })
    const policy = await owner.$queryRawUnsafe<{ policyname: string }[]>(
      `SELECT policyname FROM pg_policies WHERE tablename = 'fir_xfir_rentri' ORDER BY policyname`
    )
    expect(policy.map(p => p.policyname)).toEqual(['isolamento_azienda', 'sola_lettura'])
  })

  it('salva e rilegge una versione: contenuto identico byte per byte, dimensione e hash', async () => {
    const a = await azienda()
    const d = dati('uno')
    const { creato, xfir } = await nelTenant(a.t, () => repo.salva(a.t, a.fir, d))
    expect(creato).toBe(true)
    expect(xfir).toMatchObject({ firId: a.fir, dimensione: d.contenuto.length, sha256: d.sha256 })
    expect(xfir).not.toHaveProperty('contenuto')
    const letto = await nelTenant(a.t, () => repo.ultimo(a.t, a.fir))
    expect(letto?.contenuto.equals(d.contenuto)).toBe(true)
    expect(letto?.esitoValidazione).toBeNull()
  })

  it('stesso hash: nessuna seconda riga, ma si rinfresca stato e data; hash nuovo: seconda versione, ultimo = piu recente', async () => {
    const a = await azienda()
    const v1 = dati('v1', { statoFormulario: 'InserimentoAccettazione' })
    const v2 = dati('v2')
    const r1 = await nelTenant(a.t, () => repo.salva(a.t, a.fir, v1))
    const r2 = await nelTenant(a.t, () => repo.salva(a.t, a.fir, v2))
    expect(r2.creato).toBe(true)
    const rip = await nelTenant(a.t, () =>
      repo.salva(a.t, a.fir, { ...v1, statoFormulario: 'Accettato' })
    )
    expect(rip.creato).toBe(false)
    expect(rip.xfir.id).toBe(r1.xfir.id)
    expect(rip.xfir.statoFormulario).toBe('Accettato')
    const elenco = await nelTenant(a.t, () => repo.elenca(a.t, a.fir))
    expect(elenco).toHaveLength(2)
    expect(elenco[0].id).toBe(r1.xfir.id) // ripresentato per ultimo: e' lui l'ultimo scaricato
    const ultimo = await nelTenant(a.t, () => repo.ultimo(a.t, a.fir))
    expect(ultimo?.id).toBe(r1.xfir.id)
  })

  it('due salvataggi concorrenti dello stesso contenuto producono una sola riga', async () => {
    const a = await azienda()
    const d = dati('concorrente')
    const esiti = await Promise.all([
      nelTenant(a.t, () => repo.salva(a.t, a.fir, d)),
      nelTenant(a.t, () => repo.salva(a.t, a.fir, d)),
    ])
    expect(esiti.filter(e => e.creato)).toHaveLength(1)
    expect(await nelTenant(a.t, () => repo.elenca(a.t, a.fir))).toHaveLength(1)
  })

  it('haVersioneConStato e leggi: vero solo con righe del proprio FIR e tenant e dello stato chiesto; leggi per id rispetta tenant e FIR', async () => {
    const a = await azienda()
    const b = await azienda()
    expect(await nelTenant(a.t, () => repo.haVersioneConStato(a.t, a.fir, ['Accettato']))).toBe(
      false
    )
    const d = dati('leggi', { statoFormulario: 'Accettato' })
    const { xfir } = await nelTenant(a.t, () => repo.salva(a.t, a.fir, d))
    expect(await nelTenant(a.t, () => repo.haVersioneConStato(a.t, a.fir, ['Accettato']))).toBe(
      true
    )
    expect(await nelTenant(a.t, () => repo.haVersioneConStato(a.t, a.fir, ['Annullato']))).toBe(
      false
    )
    expect(await nelTenant(b.t, () => repo.haVersioneConStato(b.t, b.fir, ['Accettato']))).toBe(
      false
    )
    const letto = await nelTenant(a.t, () => repo.leggi(a.t, a.fir, xfir.id))
    expect(letto?.contenuto.equals(d.contenuto)).toBe(true)
    // Un altro tenant non la legge, nemmeno dichiarando il tenant giusto nel filtro (RLS).
    expect(await nelTenant(b.t, () => repo.leggi(a.t, a.fir, xfir.id))).toBeNull()
    expect(await nelTenant(a.t, () => repo.leggi(a.t, b.fir, xfir.id))).toBeNull()
  })

  it("registra l'esito della validazione sulla versione, solo se e' di quel FIR e di quell'azienda", async () => {
    const a = await azienda()
    const b = await azienda()
    const { xfir } = await nelTenant(a.t, () => repo.salva(a.t, a.fir, dati('val')))
    const esito = {
      errore: true,
      validazione: [{ campo: 'xfir', tipo: 'Errore', codice_messaggio: 'x' }],
      transazioneId: 't-1',
    }
    expect(await nelTenant(a.t, () => repo.registraEsito(a.t, a.fir, xfir.id, esito))).toBe(true)
    const letto = await nelTenant(a.t, () => repo.ultimo(a.t, a.fir))
    expect(letto?.esitoValidazione).toEqual(esito)
    expect(letto?.validatoIl).toBeInstanceOf(Date)
    // FIR di un altro tenant: nessuna riga toccata
    expect(await nelTenant(b.t, () => repo.registraEsito(b.t, b.fir, xfir.id, esito))).toBe(false)
  })

  it("un altro tenant non vede gli xFIR dell'azienda, nemmeno passando il tenant giusto nel filtro", async () => {
    const a = await azienda()
    const b = await azienda()
    await nelTenant(a.t, () => repo.salva(a.t, a.fir, dati('privato')))
    expect(await nelTenant(b.t, () => repo.elenca(a.t, a.fir))).toEqual([])
    expect(await nelTenant(b.t, () => repo.ultimo(a.t, a.fir))).toBeNull()
  })

  it("con il contesto di un'altra azienda la scrittura e' rifiutata dalla RLS", async () => {
    const a = await azienda()
    const b = await azienda()
    await expect(nelTenant(b.t, () => repo.salva(a.t, a.fir, dati('intruso')))).rejects.toThrow()
  })

  it('chiave composta, hash malformato, dimensione e origine: rifiutati dal database', async () => {
    const a = await azienda()
    const b = await azienda()
    const base = {
      numeroFir: 'ABCD 1 X',
      contenuto: Buffer.from('z'),
      sha256: 'a'.repeat(64),
      dimensione: 1,
      origine: 'MANUALE',
    }
    // FIR di un altro tenant
    await expect(
      owner.firXfirRentri.create({ data: { ...base, tenantId: b.t, firId: a.fir } })
    ).rejects.toThrow()
    await expect(
      owner.firXfirRentri.create({ data: { ...base, tenantId: a.t, firId: a.fir, sha256: 'XYZ' } })
    ).rejects.toThrow()
    await expect(
      owner.firXfirRentri.create({ data: { ...base, tenantId: a.t, firId: a.fir, dimensione: 0 } })
    ).rejects.toThrow()
    await expect(
      owner.firXfirRentri.create({ data: { ...base, tenantId: a.t, firId: a.fir, origine: 'BOH' } })
    ).rejects.toThrow()
  })

  it('il ruolo applicativo non cancella ne svuota la tabella, ma aggiorna (esito)', async () => {
    const a = await azienda()
    const { xfir } = await nelTenant(a.t, () => repo.salva(a.t, a.fir, dati('nodelete')))
    await expect(
      nelTenant(a.t, () =>
        app.$executeRawUnsafe(`DELETE FROM fir_xfir_rentri WHERE id = '${xfir.id}'::uuid`)
      )
    ).rejects.toThrow(/permission denied/i)
    await expect(
      nelTenant(a.t, () => app.$executeRawUnsafe(`TRUNCATE fir_xfir_rentri`))
    ).rejects.toThrow(/permission denied/i)
    expect(await nelTenant(a.t, () => repo.elenca(a.t, a.fir))).toHaveLength(1)
  })
})
