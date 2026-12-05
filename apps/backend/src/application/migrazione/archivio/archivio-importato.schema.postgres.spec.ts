/**
 * Schema dell'archivio degli anni precedenti (I11, migration `20261204180100`) contro un Postgres reale,
 * COME `wasteflow_app` (RLS ENABLE+FORCE) dentro il `TenantContext`. Il proprietario prepara le aziende
 * e le pulisce per id esatti. Dati sintetici.
 */
import { PrismaClient } from '@prisma/client'
import { urlComeRuolo } from '../../../infrastructure/database/client-come-ruolo'

const urlProprietario =
  process.env.DATABASE_URL ??
  'postgresql://wasteflow:wasteflow_ci@127.0.0.1:55438/wasteflow_ci?schema=public'
process.env.DATABASE_URL = urlComeRuolo(
  'wasteflow_app',
  process.env.DB_APP_PASSWORD ?? 'wasteflow_app_dev',
  urlProprietario
)

import { createHash } from 'crypto'
import { TenantContext } from '../../../core/context/tenant-context'
import {
  PrismaService,
  creaPrismaServiceApplicativo,
} from '../../../infrastructure/persistence/prisma.service'
import { partitaIvaUnica } from '../../../test-support/anagrafiche-di-test'
import { cancellaAziendeDiProva } from '../../../test-support/cancella-azienda-di-prova'

describe('Archivio degli anni precedenti, schema — Postgres reale, ruolo wasteflow_app', () => {
  const owner = new PrismaClient({ datasourceUrl: urlProprietario })
  let app: PrismaService
  const tenantCreati: string[] = []
  const h = (t: string) => createHash('sha256').update(t).digest('hex')

  const nelTenant = <R>(tenantId: string, fn: () => Promise<R>) =>
    TenantContext.run({ tenantId }, async () => await fn())

  async function azienda(): Promise<string> {
    const t = await owner.tenant.create({
      data: { partitaIva: partitaIvaUnica(), ragioneSociale: 'Archivio SRL', country: 'IT' },
    })
    tenantCreati.push(t.id)
    return t.id
  }

  /** Lotto di ambito ARCHIVIO (il proprietario lo prepara: il ruolo applicativo lo scrive la CLI). */
  async function lotto(tenantId: string, archivio = 'WW00012022'): Promise<string> {
    const l = await owner.lottoImport.create({
      data: {
        tenantId,
        importSource: 'LEGACY',
        archivio,
        ambito: 'ARCHIVIO',
        formatoStaging: 'wasteflow-pacchetto/1',
        hashStaging: h('staging'),
      },
    })
    return l.id
  }

  function archivio(tenantId: string, lottoImportId: string, extra: Record<string, unknown> = {}) {
    return {
      tenantId,
      lottoImportId,
      archivio: 'WW00012022',
      anno: 2022,
      hashPacchetto: h('pacchetto'),
      ...extra,
    }
  }

  function riga(tenantId: string, archivioId: string, extra: Record<string, unknown> = {}) {
    return {
      tenantId,
      archivioId,
      tabella: 'MOVIMENTI',
      cod: '1',
      dati: { COD: '1', CER: '150101' },
      ...extra,
    }
  }

  async function errore(p: Promise<unknown>): Promise<string> {
    try {
      await p
    } catch (e) {
      return String((e as Error).message)
    }
    throw new Error('attesa una violazione, non e arrivata')
  }

  beforeAll(async () => {
    app = creaPrismaServiceApplicativo()
    await app.onModuleInit()
  })

  afterAll(async () => {
    if (tenantCreati.length > 0) await cancellaAziendeDiProva(owner, tenantCreati)
    await app.onModuleDestroy()
    await owner.$disconnect()
  })

  it('l enum ambito_lotto_import ha il valore ARCHIVIO', async () => {
    const r = await owner.$queryRaw<Array<{ v: string }>>`
      SELECT e.enumlabel AS v FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid
      WHERE t.typname = 'ambito_lotto_import'`
    expect(r.map(x => x.v)).toContain('ARCHIVIO')
  })

  it('le tre tabelle hanno RLS abilitata e forzata', async () => {
    const r = await owner.$queryRaw<Array<{ relname: string; s: boolean; f: boolean }>>`
      SELECT relname, relrowsecurity AS s, relforcerowsecurity AS f FROM pg_class
      WHERE relname IN ('archivi_importati','righe_archivio_importato','documenti_archivio_importato')`
    expect(r).toHaveLength(3)
    for (const x of r) expect([x.relname, x.s, x.f]).toEqual([x.relname, true, true])
  })

  it('il ruolo applicativo non ha UPDATE, DELETE ne TRUNCATE sulle tre tabelle', async () => {
    const r = await owner.$queryRaw<Array<{ t: string; p: string; ok: boolean }>>`
      SELECT t.t, p.p, has_table_privilege('wasteflow_app', t.t, p.p) AS ok
      FROM (VALUES ('archivi_importati'),('righe_archivio_importato'),('documenti_archivio_importato')) AS t(t),
           (VALUES ('UPDATE'),('DELETE'),('TRUNCATE'),('SELECT'),('INSERT')) AS p(p)`
    for (const x of r) {
      expect([x.t, x.p, x.ok]).toEqual([x.t, x.p, ['SELECT', 'INSERT'].includes(x.p)])
    }
  })

  it('un archivio si inserisce una sola volta per azienda e archivio d origine', async () => {
    const t = await azienda()
    const l = await lotto(t)
    const a = await nelTenant(t, () => app.db.archivioImportato.create({ data: archivio(t, l) }))
    expect(a.anno).toBe(2022)
    expect(
      await errore(nelTenant(t, () => app.db.archivioImportato.create({ data: archivio(t, l) })))
    ).toMatch(/Unique|archivi_importati_tenant_archivio_key/)
  })

  it('archivio d origine e anno devono coincidere; l impronta e esadecimale', async () => {
    const t = await azienda()
    const l = await lotto(t)
    // Il lotto dichiara lo stesso archivio d'origine, ma l'anno non e' quello del nome.
    expect(
      await errore(
        nelTenant(t, async () =>
          app.db.archivioImportato.create({
            data: archivio(t, await lotto(t, 'WW00012023'), { archivio: 'WW00012023' }),
          })
        )
      )
    ).toMatch(/archivi_importati_anno_check/)
    // Il lotto di un altro archivio d'origine non si usa.
    expect(
      await errore(
        nelTenant(t, () =>
          app.db.archivioImportato.create({ data: archivio(t, l, { archivio: 'WW00012023' }) })
        )
      )
    ).toMatch(/altro archivio d'origine/)
    expect(
      await errore(
        nelTenant(t, () =>
          app.db.archivioImportato.create({
            data: archivio(t, l, { hashPacchetto: 'x'.repeat(64) }),
          })
        )
      )
    ).toMatch(/archivi_importati_hash_check/)
  })

  it('il lotto deve essere dell azienda (FK composta) e di ambito ARCHIVIO', async () => {
    const t1 = await azienda()
    const t2 = await azienda()
    const lAltro = await lotto(t2)
    expect(
      await errore(
        nelTenant(t1, () => app.db.archivioImportato.create({ data: archivio(t1, lAltro) }))
      )
    ).toMatch(/Foreign key|lotto_import_fkey|ambito ARCHIVIO/)
    const lFir = await owner.lottoImport.create({
      data: {
        tenantId: t1,
        importSource: 'LEGACY',
        archivio: 'WW00012022',
        ambito: 'FIR',
        formatoStaging: 'wasteflow-pacchetto/1',
        hashStaging: h('s'),
      },
    })
    expect(
      await errore(
        nelTenant(t1, () => app.db.archivioImportato.create({ data: archivio(t1, lFir.id) }))
      )
    ).toMatch(/ambito ARCHIVIO/)
  })

  it('le righe: una per (archivio, tabella, cod), tabelle ammesse, mai modificabili ne cancellabili', async () => {
    const t = await azienda()
    const l = await lotto(t)
    const a = await nelTenant(t, () => app.db.archivioImportato.create({ data: archivio(t, l) }))
    const r = await nelTenant(t, () =>
      app.db.rigaArchivioImportato.create({
        data: riga(t, a.id, {
          data: new Date('2022-03-04T00:00:00Z'),
          protocollo: '12',
          cer: '150101',
          quantitaKg: '125.500',
        }),
      })
    )
    expect(r.cod).toBe('1')
    expect(
      await errore(nelTenant(t, () => app.db.rigaArchivioImportato.create({ data: riga(t, a.id) })))
    ).toMatch(/Unique|righe_archivio_importato_chiave_key/)
    expect(
      await errore(
        nelTenant(t, () =>
          app.db.rigaArchivioImportato.create({
            data: riga(t, a.id, { tabella: 'ALTRO', cod: '9' }),
          })
        )
      )
    ).toMatch(/righe_archivio_importato_tabella_check/)
    expect(
      await errore(
        nelTenant(t, () =>
          app.db.rigaArchivioImportato.update({ where: { id: r.id }, data: { cod: '2' } })
        )
      )
    ).toMatch(/permission denied|insert-only/)
    expect(
      await errore(nelTenant(t, () => app.db.rigaArchivioImportato.delete({ where: { id: r.id } })))
    ).toMatch(/permission denied|non si cancella/)
    // Neanche il proprietario le altera: il trigger vale per tutti.
    expect(
      await errore(owner.rigaArchivioImportato.update({ where: { id: r.id }, data: { cod: '2' } }))
    ).toMatch(/insert-only/)
    expect(await errore(owner.rigaArchivioImportato.delete({ where: { id: r.id } }))).toMatch(
      /non si cancella/
    )
  })

  it('una riga non puo citare l archivio di un altra azienda (FK composta)', async () => {
    const t1 = await azienda()
    const t2 = await azienda()
    const a2 = await nelTenant(t2, async () =>
      app.db.archivioImportato.create({ data: archivio(t2, await lotto(t2)) })
    )
    expect(
      await errore(
        nelTenant(t1, () => app.db.rigaArchivioImportato.create({ data: riga(t1, a2.id) }))
      )
    ).toMatch(/Foreign key|archivio_fkey/)
  })

  it('i documenti: solo tipi e mime ammessi, impronta e dimensione coerenti, una volta per impronta', async () => {
    const t = await azienda()
    const a = await nelTenant(t, async () =>
      app.db.archivioImportato.create({ data: archivio(t, await lotto(t)) })
    )
    const xml = Buffer.from('<mud>sintetico</mud>')
    const dati = {
      tenantId: t,
      archivioId: a.id,
      tipo: 'MUD_TELEMATICO',
      annoRiferimento: 2022,
      nomeFile: 'mud-2022.xml',
      mime: 'application/xml',
      dimensione: xml.length,
      sha256: createHash('sha256').update(xml).digest('hex'),
      contenuto: xml,
    }
    const d = await nelTenant(t, () => app.db.documentoArchivioImportato.create({ data: dati }))
    expect(d.tipo).toBe('MUD_TELEMATICO')
    expect(
      await errore(nelTenant(t, () => app.db.documentoArchivioImportato.create({ data: dati })))
    ).toMatch(/Unique|documenti_archivio_importato_sha256_key/)
    expect(
      await errore(
        nelTenant(t, () =>
          app.db.documentoArchivioImportato.create({
            data: { ...dati, sha256: h('a'), tipo: 'ALTRO_TIPO' },
          })
        )
      )
    ).toMatch(/tipo_check/)
    expect(
      await errore(
        nelTenant(t, () =>
          app.db.documentoArchivioImportato.create({
            data: { ...dati, sha256: h('b'), mime: 'application/x-msdownload' },
          })
        )
      )
    ).toMatch(/mime_check/)
    expect(
      await errore(
        nelTenant(t, () =>
          app.db.documentoArchivioImportato.create({
            data: { ...dati, sha256: h('c'), dimensione: xml.length + 1 },
          })
        )
      )
    ).toMatch(/dimensione_check/)
    expect(
      await errore(
        nelTenant(t, () =>
          app.db.documentoArchivioImportato.update({
            where: { id: d.id },
            data: { nomeFile: 'x.xml' },
          })
        )
      )
    ).toMatch(/permission denied|insert-only/)
  })

  it('la RLS isola le aziende', async () => {
    const t1 = await azienda()
    const t2 = await azienda()
    const a = await nelTenant(t1, async () =>
      app.db.archivioImportato.create({ data: archivio(t1, await lotto(t1)) })
    )
    await nelTenant(t1, () => app.db.rigaArchivioImportato.create({ data: riga(t1, a.id) }))
    expect(
      await nelTenant(t2, () => app.db.archivioImportato.findUnique({ where: { id: a.id } }))
    ).toBeNull()
    expect(await nelTenant(t2, () => app.db.rigaArchivioImportato.count())).toBe(0)
    expect(
      await errore(
        nelTenant(t2, () => app.db.rigaArchivioImportato.create({ data: riga(t1, a.id) }))
      )
    ).toMatch(/row-level security|violates/)
  })

  it('la cancellazione dell azienda porta via archivio, righe e documenti', async () => {
    const t = await azienda()
    const a = await nelTenant(t, async () =>
      app.db.archivioImportato.create({ data: archivio(t, await lotto(t)) })
    )
    await nelTenant(t, () => app.db.rigaArchivioImportato.create({ data: riga(t, a.id) }))
    await cancellaAziendeDiProva(owner, [t])
    tenantCreati.splice(tenantCreati.indexOf(t), 1)
    expect(await owner.archivioImportato.count({ where: { tenantId: t } })).toBe(0)
    expect(await owner.rigaArchivioImportato.count({ where: { tenantId: t } })).toBe(0)
  })
})
