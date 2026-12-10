/**
 * Migration `20261213100000_utenti_disabilitati` applicata a un database con DATI PRIMA della migration (H5):
 * crea un database temporaneo, applica le migration precedenti, inserisce utenti, applica la migration con
 * `prisma db execute` e verifica che la colonna sia solo metadati (nessuna riscrittura della tabella), nullable,
 * senza default, e che gli utenti esistenti restino abilitati (NULL).
 *
 * Sul database VECCHIO (prima della migration) le letture di `users` col client Prisma generato dal nuovo schema
 * usano `select: { id: true }`: un `findMany()` pieno chiederebbe `disabilitato_il`, che li' non esiste.
 */
import { PrismaClient } from '@prisma/client'
import { execFileSync } from 'child_process'
import { randomUUID } from 'crypto'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'

const MIGRATION = '20261213100000_utenti_disabilitati'
const BACKEND = path.resolve(__dirname, '..', '..', '..')
const MIGRAZIONI = path.join(BACKEND, 'prisma', 'migrations')
const BASE_URL = (
  process.env.DATABASE_URL ??
  'postgresql://wasteflow:wasteflow_ci@127.0.0.1:55438/wasteflow_ci?schema=public'
).replace(/\/[^/?]*(\?.*)?$/, '')
const PRISMA_CLI = require.resolve('prisma/build/index.js')

function prismaCli(args: string[], url: string): string {
  return execFileSync(process.execPath, [PRISMA_CLI, ...args], {
    cwd: BACKEND,
    env: { ...process.env, DATABASE_URL: url },
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  })
}

describe('Migration utenti_disabilitati su dati preesistenti (Postgres reale)', () => {
  const nomeDb = `wasteflow_mig_utenti_${Date.now()}`
  const urlDb = `${BASE_URL}/${nomeDb}?schema=public`
  const cartellaTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mig-utenti-'))
  const tenantId = randomUUID()
  const utenteVecchio = randomUUID()
  let admin: PrismaClient
  let db: PrismaClient
  let filenodePrima = ''

  const q = (sql: string, ...p: unknown[]) => db.$executeRawUnsafe(sql, ...p)
  const sel = <R>(sql: string, ...p: unknown[]) => db.$queryRawUnsafe<R[]>(sql, ...p)
  const insertUtente = (id: string, kc: string, cf: string) =>
    q(
      `INSERT INTO users (id, tenant_id, keycloak_id, fiscal_code, first_name, last_name, email, role, updated_at)
       VALUES ($1::uuid, $2::uuid, $3, $4, 'Prova', 'Vecchio', $5, 'ADMIN', now())`,
      id,
      tenantId,
      kc,
      cf,
      `${kc}@esempio.test`
    )

  beforeAll(async () => {
    admin = new PrismaClient({ datasources: { db: { url: `${BASE_URL}/postgres` } } })
    await admin.$executeRawUnsafe(`CREATE DATABASE ${nomeDb}`)
    fs.copyFileSync(
      path.join(BACKEND, 'prisma', 'schema.prisma'),
      path.join(cartellaTmp, 'schema.prisma')
    )
    const mig = path.join(cartellaTmp, 'migrations')
    fs.mkdirSync(mig)
    fs.copyFileSync(
      path.join(MIGRAZIONI, 'migration_lock.toml'),
      path.join(mig, 'migration_lock.toml')
    )
    for (const nome of fs.readdirSync(MIGRAZIONI)) {
      if (nome === 'migration_lock.toml' || nome >= MIGRATION) continue
      fs.cpSync(path.join(MIGRAZIONI, nome), path.join(mig, nome), { recursive: true })
    }
    prismaCli(['migrate', 'deploy', '--schema', path.join(cartellaTmp, 'schema.prisma')], urlDb)

    db = new PrismaClient({ datasources: { db: { url: urlDb } } })
    await db.$connect()

    await q(
      `INSERT INTO tenants (id, partita_iva, ragione_sociale, country, updated_at)
       VALUES ($1::uuid, '12345670017', 'Azienda vecchia', 'IT', now())`,
      tenantId
    )
    await insertUtente(utenteVecchio, 'kc-vecchio-1', 'VCCPRV80A01H501U')
    filenodePrima = (
      await sel<{ f: string }>(
        `SELECT relfilenode::text AS f FROM pg_class WHERE relname = 'users'`
      )
    )[0].f

    prismaCli(
      [
        'db',
        'execute',
        '--file',
        path.join(MIGRAZIONI, MIGRATION, 'migration.sql'),
        '--schema',
        path.join(cartellaTmp, 'schema.prisma'),
      ],
      urlDb
    )
  })

  afterAll(async () => {
    await db?.$disconnect()
    if (admin) {
      await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS ${nomeDb} WITH (FORCE)`)
      await admin.$disconnect()
    }
    fs.rmSync(cartellaTmp, { recursive: true, force: true })
  })

  it('la colonna e nullable, senza default, timestamptz', async () => {
    const [c] = await sel<{
      is_nullable: string
      column_default: string | null
      data_type: string
    }>(
      `SELECT is_nullable, column_default, data_type FROM information_schema.columns
       WHERE table_name = 'users' AND column_name = 'disabilitato_il'`
    )
    expect(c).toEqual({
      is_nullable: 'YES',
      column_default: null,
      data_type: 'timestamp with time zone',
    })
  })

  it('e solo metadati: la tabella degli utenti non viene riscritta (stesso file fisico)', async () => {
    const [{ f }] = await sel<{ f: string }>(
      `SELECT relfilenode::text AS f FROM pg_class WHERE relname = 'users'`
    )
    expect(f).toBe(filenodePrima)
  })

  it('gli utenti esistenti restano abilitati (NULL); lettura col client nuovo con select: { id: true }', async () => {
    const righe = await db.user.findMany({ select: { id: true } })
    expect(righe.map(r => r.id)).toContain(utenteVecchio)
    const [{ n }] = await sel<{ n: number }>(
      `SELECT count(*)::int AS n FROM users WHERE disabilitato_il IS NOT NULL`
    )
    expect(n).toBe(0)
  })

  it('il backend VECCHIO continua a inserire utenti senza la colonna nuova', async () => {
    await insertUtente(randomUUID(), 'kc-vecchio-2', 'VCCPRV80A01H502V')
    const [{ n }] = await sel<{ n: number }>(`SELECT count(*)::int AS n FROM users`)
    expect(n).toBe(2)
  })

  it('la migration imposta lock_timeout e ha il rollback in testa', () => {
    const sql = fs.readFileSync(path.join(MIGRAZIONI, MIGRATION, 'migration.sql'), 'utf8')
    expect(sql).toMatch(/SET LOCAL lock_timeout = '5s'/)
    expect(sql).toMatch(/Rollback/)
    expect(sql).toMatch(/ALTER TABLE "users" ADD COLUMN "disabilitato_il" TIMESTAMPTZ\(3\);/)
  })
})
