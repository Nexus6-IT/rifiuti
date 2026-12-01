import { PrismaClient } from '@prisma/client'
import { execFileSync } from 'child_process'
import { randomUUID } from 'crypto'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { eDatabaseDiTestLocale } from '../../test-support/database-di-test'

/**
 * Migration `20261201100000_import_source_legacy` contro un Postgres reale: crea un database vuoto,
 * applica le migration PRECEDENTI con `prisma migrate deploy`, inserisce record con il VECCHIO valore
 * di `import_source` (lo accettava il vincolo di allora), applica la migration nuova e verifica che
 * i record passino a 'LEGACY', che il vincolo rifiuti il vecchio valore e che il trigger di
 * provenienza immutabile sia tornato attivo.
 *
 * Il vecchio valore e' scritto in due pezzi: il nome del gestionale precedente non deve piu'
 * comparire per esteso nel repository (fanno eccezione le migration gia' applicate).
 */
const MIGRATION = '20261201100000_import_source_legacy'
const VECCHIO = 'WIN' + 'WASTE'
const VECCHIO_FORMATO = VECCHIO.toLowerCase() + '-staging/1'
const BACKEND = path.resolve(__dirname, '..', '..', '..')
const MIGRAZIONI = path.join(BACKEND, 'prisma', 'migrations')
const URL_PROPRIETARIO =
  process.env.DATABASE_URL ??
  'postgresql://wasteflow:wasteflow_ci@127.0.0.1:55432/wasteflow_ci?schema=public'
const BASE_URL = URL_PROPRIETARIO.replace(/\/[^/?]*(\?.*)?$/, '')
const PRISMA_CLI = require.resolve('prisma/build/index.js')
const HASH = 'a'.repeat(64)

function prismaCli(args: string[], url: string): string {
  return execFileSync(process.execPath, [PRISMA_CLI, ...args], {
    cwd: BACKEND,
    env: { ...process.env, DATABASE_URL: url },
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  })
}

describe('Migration import_source LEGACY (Postgres reale)', () => {
  const nomeDb = `wasteflow_legacy_${Date.now()}`
  const urlDb = `${BASE_URL}/${nomeDb}?schema=public`
  const cartellaTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mig-legacy-'))
  const schemaTmp = path.join(cartellaTmp, 'schema.prisma')
  const mig = path.join(cartellaTmp, 'migrations')
  let admin: PrismaClient
  let db: PrismaClient

  const tenant = randomUUID()
  const lotto = randomUUID()
  const lottoSenza = randomUUID()
  const ditteImportata = randomUUID()
  const dittaNativa = randomUUID()
  const sedeImportata = randomUUID()

  let contatorePiva = 0
  const piva = () => String(10_000_000_000 + ++contatorePiva)
  const q = (sql: string) => db.$executeRawUnsafe(sql)
  const sel = <R>(sql: string) => db.$queryRawUnsafe<R[]>(sql)
  const errore = async (sql: string): Promise<string> => {
    try {
      await q(sql)
    } catch (e) {
      return String((e as Error).message)
    }
    return ''
  }

  beforeAll(async () => {
    if (!eDatabaseDiTestLocale(URL_PROPRIETARIO)) {
      throw new Error('DATABASE_URL non punta a un database di test locale: fermo')
    }
    admin = new PrismaClient({ datasources: { db: { url: `${BASE_URL}/postgres` } } })
    await admin.$executeRawUnsafe(`CREATE DATABASE ${nomeDb}`)

    // schema + migration precedenti a quella nuova + lock, in una cartella temporanea
    fs.copyFileSync(path.join(BACKEND, 'prisma', 'schema.prisma'), schemaTmp)
    fs.mkdirSync(mig)
    fs.copyFileSync(
      path.join(MIGRAZIONI, 'migration_lock.toml'),
      path.join(mig, 'migration_lock.toml')
    )
    for (const nome of fs.readdirSync(MIGRAZIONI)) {
      if (nome === 'migration_lock.toml' || nome >= MIGRATION) continue
      fs.cpSync(path.join(MIGRAZIONI, nome), path.join(mig, nome), { recursive: true })
    }
    prismaCli(['migrate', 'deploy', '--schema', schemaTmp], urlDb)

    db = new PrismaClient({ datasources: { db: { url: urlDb } } })
    await db.$connect()

    // Stato "prima": record con il vecchio valore (il vincolo di allora lo ammette).
    await q(
      `INSERT INTO tenants (id, updated_at, partita_iva, ragione_sociale) VALUES ('${tenant}', now(), 'LEG00000001', 'Azienda legacy')`
    )
    const lottoSql = (id: string, ambito: string) =>
      `INSERT INTO lotti_import (id, tenant_id, import_source, archivio, ambito, formato_staging, hash_staging, stato, updated_at)
       VALUES ('${id}', '${tenant}', '${VECCHIO}', 'WW00012026', '${ambito}', '${VECCHIO_FORMATO}', '${HASH}', 'COMPLETATO', now())`
    await q(lottoSql(lotto, 'ANAGRAFICHE'))
    await q(lottoSql(lottoSenza, 'REGISTRO'))
    await q(
      `INSERT INTO ditte (id, tenant_id, updated_at, ragione_sociale, partita_iva, import_source, legacy_key, lotto_import_id)
       VALUES ('${ditteImportata}', '${tenant}', now(), 'Ditta importata', '${piva()}', '${VECCHIO}', '0001|D1|1', '${lotto}')`
    )
    await q(
      `INSERT INTO ditte (id, tenant_id, updated_at, ragione_sociale, partita_iva) VALUES ('${dittaNativa}', '${tenant}', now(), 'Ditta nata qui', '${piva()}')`
    )
    await q(
      `INSERT INTO sedi_ditte (id, tenant_id, ditta_id, updated_at, via, civico, cap, comune, provincia, import_source, legacy_key, lotto_import_id)
       VALUES ('${sedeImportata}', '${tenant}', '${ditteImportata}', now(), 'Via Roma', '1', '00100', 'Roma', 'RM', '${VECCHIO}', '0001|S1|1', '${lotto}')`
    )

    // Prima della migration il valore nuovo e' rifiutato (il vincolo ammette solo il vecchio).
    expect(
      await errore(
        `INSERT INTO ditte (id, tenant_id, updated_at, ragione_sociale, partita_iva, import_source, legacy_key, lotto_import_id)
         VALUES ('${randomUUID()}', '${tenant}', now(), 'X', '${piva()}', 'LEGACY', '0001|PRIMA|1', '${lotto}')`
      )
    ).toMatch(/ditte_provenienza_check/)

    // Applica la migration nuova.
    fs.cpSync(path.join(MIGRAZIONI, MIGRATION), path.join(mig, MIGRATION), { recursive: true })
    prismaCli(['migrate', 'deploy', '--schema', schemaTmp], urlDb)
  }, 600_000)

  afterAll(async () => {
    await db?.$disconnect()
    if (admin) {
      await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS ${nomeDb} WITH (FORCE)`)
      await admin.$disconnect()
    }
    fs.rmSync(cartellaTmp, { recursive: true, force: true })
  })

  it('i record creati prima della migration con il vecchio valore diventano LEGACY', async () => {
    const lotti = await sel<{ import_source: string; formato_staging: string }>(
      `SELECT import_source, formato_staging FROM lotti_import WHERE tenant_id = '${tenant}'`
    )
    expect(lotti).toHaveLength(2)
    for (const l of lotti) {
      expect(l.import_source).toBe('LEGACY')
      expect(l.formato_staging).toBe('legacy-staging/1')
    }
    const [d] = await sel<{ import_source: string; legacy_key: string; lotto_import_id: string }>(
      `SELECT import_source, legacy_key, lotto_import_id::text AS lotto_import_id FROM ditte WHERE id = '${ditteImportata}'`
    )
    expect(d).toEqual({ import_source: 'LEGACY', legacy_key: '0001|D1|1', lotto_import_id: lotto })
    const [s] = await sel<{ import_source: string }>(
      `SELECT import_source FROM sedi_ditte WHERE id = '${sedeImportata}'`
    )
    expect(s.import_source).toBe('LEGACY')
  })

  it('i record non importati restano senza provenienza e nessuna riga ha piu il vecchio valore', async () => {
    const [n] = await sel<{ import_source: string | null }>(
      `SELECT import_source FROM ditte WHERE id = '${dittaNativa}'`
    )
    expect(n.import_source).toBeNull()
    const [{ c }] = await sel<{ c: number }>(
      `SELECT (SELECT count(*) FROM lotti_import WHERE import_source = '${VECCHIO}')::int
            + (SELECT count(*) FROM ditte WHERE import_source = '${VECCHIO}')::int
            + (SELECT count(*) FROM sedi_ditte WHERE import_source = '${VECCHIO}')::int AS c`
    )
    expect(c).toBe(0)
  })

  it('il vincolo rifiuta il vecchio valore e ammette LEGACY', async () => {
    expect(
      await errore(
        `INSERT INTO ditte (id, tenant_id, updated_at, ragione_sociale, partita_iva, import_source, legacy_key, lotto_import_id)
         VALUES ('${randomUUID()}', '${tenant}', now(), 'X', '${piva()}', '${VECCHIO}', '0001|DOPO|1', '${lotto}')`
      )
    ).toMatch(/ditte_provenienza_check/)
    expect(
      await errore(
        `INSERT INTO lotti_import (tenant_id, import_source, archivio, ambito, formato_staging, hash_staging, updated_at)
         VALUES ('${tenant}', '${VECCHIO}', 'WW00012026', 'FIR', 'legacy-staging/1', '${HASH}', now())`
      )
    ).toMatch(/lotti_import_import_source_check/)
    expect(
      await errore(
        `INSERT INTO ditte (id, tenant_id, updated_at, ragione_sociale, partita_iva, import_source, legacy_key, lotto_import_id)
         VALUES ('${randomUUID()}', '${tenant}', now(), 'Y', '${piva()}', 'LEGACY', '0001|OK|1', '${lotto}')`
      )
    ).toBe('')
  })

  it('il trigger di provenienza immutabile e di nuovo attivo su tutte le tabelle', async () => {
    const attivi = await sel<{ relname: string; tgenabled: string }>(
      `SELECT c.relname, t.tgenabled::text AS tgenabled
         FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
        WHERE t.tgname LIKE '%\\_provenienza\\_immutabile' AND NOT t.tgisinternal`
    )
    expect(attivi).toHaveLength(9)
    for (const t of attivi) expect(t.tgenabled).toBe('O')
    expect(
      await errore(
        `UPDATE ditte SET import_source = 'LEGACY', legacy_key = '0001|ALTRA|1' WHERE id = '${ditteImportata}'`
      )
    ).toMatch(/provenienza di import/)
  })

  it('il trigger delle transizioni dei lotti e di nuovo attivo: un lotto concluso non si modifica', async () => {
    expect(
      await errore(`UPDATE lotti_import SET conteggi = '{"x":1}' WHERE id = '${lotto}'`)
    ).toMatch(/gia' concluso/)
  })
})
