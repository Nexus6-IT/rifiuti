import { PrismaClient } from '@prisma/client'
import { execFileSync } from 'child_process'
import { randomUUID } from 'crypto'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { eDatabaseDiTestLocale } from '../../test-support/database-di-test'
import { partitaIvaValida } from '../../test-support/anagrafiche-di-test'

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

const TABELLE = [
  'waste_movements',
  'firs',
  'ditte',
  'sedi_ditte',
  'produttori',
  'trasportatori',
  'destinatari',
  'automezzi',
  'giacenze_iniziali',
]

describe('Migration import_source LEGACY (Postgres reale)', () => {
  const nomeDb = `wasteflow_legacy_${Date.now()}`
  const urlDb = `${BASE_URL}/${nomeDb}?schema=public`
  const cartellaTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mig-legacy-'))
  const schemaTmp = path.join(cartellaTmp, 'schema.prisma')
  const mig = path.join(cartellaTmp, 'migrations')
  let admin: PrismaClient
  let db: PrismaClient

  const tenant = randomUUID()
  let tenantId = ''
  let userId = ''
  let registroId = ''
  let lotto = ''
  let lottoSenza = ''
  let dittaImportata = ''
  let dittaNativa = ''
  let n = 0
  const seme = 9_000_000 + (Date.now() % 1_000_000)
  const chiavi: Record<string, string> = {}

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
  const prov = (tabella: string) => {
    chiavi[tabella] = `0001|2026|PROVA|${++n}`
    return { importSource: VECCHIO, legacyKey: chiavi[tabella], lottoImportId: lotto }
  }
  const piva = () => partitaIvaValida(seme + ++n * 17)

  async function creaLotto(ambito: 'ANAGRAFICHE' | 'REGISTRO' | 'GIACENZE' | 'FIR') {
    return (
      await db.lottoImport.create({
        data: {
          tenantId,
          importSource: VECCHIO,
          archivio: 'WW00012026',
          ambito,
          formatoStaging: VECCHIO_FORMATO,
          hashStaging: HASH,
          stato: 'COMPLETATO',
        },
      })
    ).id
  }

  async function dittaConSede(importata: boolean) {
    const d = await db.ditta.create({
      data: {
        tenantId,
        ragioneSociale: `Ditta ${++n}`,
        partitaIva: piva(),
        ...(importata ? prov('ditte') : {}),
      },
    })
    // SQL diretto: `create` di Prisma scriverebbe anche il valore predefinito delle colonne aggiunte dopo
    // questa migration (coordinate_da_confermare), che in questo database non esistono ancora.
    const sedeId = randomUUID()
    const p = importata ? prov('sedi_ditte') : null
    await q(
      `INSERT INTO sedi_ditte (id, tenant_id, ditta_id, via, civico, cap, comune, provincia, principale, updated_at, import_source, legacy_key, lotto_import_id)
       VALUES ('${sedeId}', '${tenantId}', '${d.id}', 'Via Roma', '1', '00100', 'Roma', 'RM', true, now(),
               ${p ? `'${p.importSource}', '${p.legacyKey}', '${p.lottoImportId}'` : 'NULL, NULL, NULL'})`
    )
    return { dittaId: d.id, sedeId }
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

    // Stato "prima": una riga con il vecchio valore in OGNUNA delle 10 tabelle con import_source
    // (il vincolo di allora lo ammette).
    tenantId = (
      await db.tenant.create({
        data: { id: tenant, partitaIva: piva(), ragioneSociale: 'Azienda legacy', country: 'IT' },
        // Il database e' fermo alla migration prima di questa: si restituisce solo l'id (le colonne
        // aggiunte dopo, come l'inizio dell'obbligo RENTRI, non esistono ancora).
        select: { id: true },
      })
    ).id
    userId = (
      await db.user.create({
        data: {
          tenantId,
          keycloakId: `kc-legacy-${seme}`,
          fiscalCode: `LEG${seme}`.slice(0, 16),
          firstName: 'Prova',
          lastName: 'Legacy',
          email: `legacy-${seme}@example.test`,
        },
        // Solo l'id: le colonne aggiunte dopo questa migration (users.disabilitato_il) non esistono ancora.
        select: { id: true },
      })
    ).id
    registroId = (
      await db.registroRifiuti.create({ data: { tenantId, descrizione: 'Registro A' } })
    ).id
    lotto = await creaLotto('ANAGRAFICHE')
    lottoSenza = await creaLotto('REGISTRO')

    const d = await dittaConSede(true)
    dittaImportata = d.dittaId
    const nativa = await dittaConSede(false)
    dittaNativa = nativa.dittaId

    const altra = await dittaConSede(false)
    await db.produttore.create({ data: { tenantId, ...altra, ...prov('produttori') } })
    await db.trasportatore.create({
      data: { tenantId, ...altra, numeroIscrizione: `ALBO-${++n}`, ...prov('trasportatori') },
      // Solo l'id: deposito_sede_id non esiste ancora.
      select: { id: true },
    })
    await db.destinatario.create({
      data: { tenantId, ...altra, numeroAutorizzazione: `AUT-${++n}`, ...prov('destinatari') },
    })
    // SQL diretto come per le sedi: `adr` ha un valore predefinito e qui non esiste ancora.
    const mezzo = prov('automezzi')
    await q(
      `INSERT INTO automezzi (tenant_id, targa, creato_da, updated_at, import_source, legacy_key, lotto_import_id)
       VALUES ('${tenantId}', '${`LG${seme}`.slice(0, 15)}', '${userId}', now(), '${mezzo.importSource}', '${mezzo.legacyKey}', '${mezzo.lottoImportId}')`
    )
    await db.giacenzaIniziale.create({
      data: {
        tenantId,
        registroId,
        cerCode: '15 01 01',
        quantita: 10,
        unita: 'KG',
        dataRiferimento: new Date('2026-12-31T00:00:00.000Z'),
        impostatoDa: userId,
        provenienza: 'IMPORTAZIONE',
        ...prov('giacenze_iniziali'),
      },
    })
    // Un movimento importato nasce con la sua riga di blocco, nella stessa transazione.
    await db.$transaction(async tx => {
      const m = await tx.wasteMovement.create({
        data: {
          tenantId,
          registroId,
          progressiveYear: 2026,
          progressiveNumber: 1,
          type: 'CARICO',
          movementDate: new Date('2026-03-01T10:00:00Z'),
          registrationDate: new Date('2026-03-01T10:00:00Z'),
          causale: 'PRODUZIONE_INTERNA',
          cerCode: '15 01 01',
          quantity: 10,
          unit: 'KG',
          tipoAnnotazione: 'ORDINARIA',
          ...prov('waste_movements'),
        },
      })
      await tx.movimentoTrasmissioneRentri.create({
        data: {
          tenantId,
          movimentoId: m.id,
          registroId,
          tipo: 'CARICO',
          origine: 'IMPORTAZIONE',
          stato: 'DA_RICONCILIARE',
          bloccatoInvio: true,
          motivoBlocco: 'Importato: in attesa di riconciliazione',
        },
      })
    })
    await db.fIR.create({
      data: {
        tenantId,
        producerUserId: userId,
        producerPartitaIva: '00000000000',
        producerName: 'Produttore',
        producerAddress: 'Via Roma 1',
        carrierPartitaIva: '00000000001',
        carrierName: 'Trasportatore',
        carrierVehiclePlate: 'AB123CD',
        receiverPartitaIva: '00000000002',
        receiverName: 'Destinatario',
        receiverAddress: 'Via Roma 2',
        cerCode: '15 01 01',
        wasteDescription: 'Imballaggi',
        wasteCategory: 'Non pericoloso',
        quantity: 5,
        transportDate: new Date('2026-03-05T08:00:00Z'),
        provenienza: 'SPECIALE',
        firNumber: `FIR/LEG/${seme}/1`,
        bloccatoInvio: true,
        motivoBloccoInvio: 'Importato: invio bloccato',
        ...prov('firs'),
      },
      // Solo l'id: le colonne aggiunte dopo questa migration (continuita_periodo_id) non esistono ancora.
      select: { id: true },
    })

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

  it.each(TABELLE)(
    '%s: la riga con il vecchio valore diventa LEGACY, con la chiave intatta',
    async t => {
      const righe = await sel<{
        import_source: string
        legacy_key: string
        lotto_import_id: string
      }>(
        `SELECT import_source, legacy_key, lotto_import_id::text AS lotto_import_id FROM ${t}
        WHERE tenant_id = '${tenant}' AND legacy_key = '${chiavi[t]}'`
      )
      expect(righe).toEqual([
        { import_source: 'LEGACY', legacy_key: chiavi[t], lotto_import_id: lotto },
      ])
    }
  )

  it('lotti_import: import_source e formato_staging passano al nuovo valore', async () => {
    const lotti = await sel<{ import_source: string; formato_staging: string }>(
      `SELECT import_source, formato_staging FROM lotti_import WHERE tenant_id = '${tenant}'`
    )
    expect(lotti).toHaveLength(2)
    for (const l of lotti) {
      expect(l.import_source).toBe('LEGACY')
      expect(l.formato_staging).toBe('legacy-staging/1')
    }
    expect(lottoSenza).not.toBe(lotto)
  })

  it('i record non importati restano senza provenienza e nessuna riga ha piu il vecchio valore', async () => {
    const [nativo] = await sel<{ import_source: string | null }>(
      `SELECT import_source FROM ditte WHERE id = '${dittaNativa}'`
    )
    expect(nativo.import_source).toBeNull()
    const conteggi = [...TABELLE, 'lotti_import'].map(
      t => `(SELECT count(*) FROM ${t} WHERE import_source = '${VECCHIO}')::int`
    )
    const [{ c }] = await sel<{ c: number }>(`SELECT ${conteggi.join(' + ')} AS c`)
    expect(c).toBe(0)
    expect(dittaImportata).not.toBe(dittaNativa)
  })

  it.each([...TABELLE, 'lotti_import'])('%s: il vincolo rifiuta il vecchio valore', async t => {
    // Un UPDATE che rimette il vecchio valore deve fallire sul CHECK (o prima sul trigger di
    // provenienza, che vale come secondo sbarramento).
    const msg = await errore(
      `UPDATE ${t} SET import_source = '${VECCHIO}' WHERE tenant_id = '${tenant}'`
    )
    expect(msg).toMatch(/check|provenienza|concluso/i)
  })

  it('il vincolo ammette LEGACY su un inserimento nuovo', async () => {
    expect(
      await errore(
        `INSERT INTO ditte (id, tenant_id, updated_at, ragione_sociale, partita_iva, import_source, legacy_key, lotto_import_id)
         VALUES ('${randomUUID()}', '${tenant}', now(), 'Y', '${piva()}', 'LEGACY', '0001|OK|1', '${lotto}')`
      )
    ).toBe('')
    expect(
      await errore(
        `INSERT INTO ditte (id, tenant_id, updated_at, ragione_sociale, partita_iva, import_source, legacy_key, lotto_import_id)
         VALUES ('${randomUUID()}', '${tenant}', now(), 'Z', '${piva()}', '${VECCHIO}', '0001|DOPO|1', '${lotto}')`
      )
    ).toMatch(/ditte_provenienza_check/)
    expect(
      await errore(
        `INSERT INTO lotti_import (tenant_id, import_source, archivio, ambito, formato_staging, hash_staging, updated_at)
         VALUES ('${tenant}', '${VECCHIO}', 'WW00012026', 'FIR', 'legacy-staging/1', '${HASH}', now())`
      )
    ).toMatch(/lotti_import_import_source_check/)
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
      await errore(`UPDATE ditte SET legacy_key = '0001|ALTRA|1' WHERE id = '${dittaImportata}'`)
    ).toMatch(/provenienza di import/)
  })

  it('il trigger delle transizioni dei lotti e di nuovo attivo: un lotto concluso non si modifica', async () => {
    expect(
      await errore(`UPDATE lotti_import SET conteggi = '{"x":1}' WHERE id = '${lotto}'`)
    ).toMatch(/gia' concluso/)
  })
})
