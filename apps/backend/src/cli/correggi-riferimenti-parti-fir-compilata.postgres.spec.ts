/**
 * J6 (pila 10), CLI dei riferimenti sporchi PROVATA DA COMPILATA: `node dist/cli/correggi-riferimenti-parti-fir.js`,
 * senza ts-node, come nell'immagine del backend. Finora nessun test eseguiva `main()`.
 *
 * Opt-in: serve `npm run build` prima. Lancio:
 *   WASTEFLOW_TEST_CLI_COMPILATA=1 npx jest -c jest.postgres.config.js correggi-riferimenti-parti-fir-compilata
 */
import { PrismaClient } from '@prisma/client'
import { execFile } from 'child_process'
import { chmodSync, existsSync, statSync, writeFileSync } from 'fs'
import { mkdtemp, rm } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'
import { promisify } from 'util'
import { urlComeRuolo } from '../infrastructure/database/client-come-ruolo'
import { cancellaAziendeDiProva } from '../test-support/cancella-azienda-di-prova'
import { partitaIvaUnica } from '../test-support/anagrafiche-di-test'
import { eDatabaseDiTestLocale } from '../test-support/database-di-test'

const eseguiCompilata = process.env.WASTEFLOW_TEST_CLI_COMPILATA === '1'
const urlProprietario =
  process.env.DATABASE_URL ??
  'postgresql://wasteflow:wasteflow_ci@127.0.0.1:55447/wasteflow_ci?schema=public'
const urlSistema = urlComeRuolo(
  'wasteflow_sistema',
  process.env.DB_SISTEMA_PASSWORD ?? 'wasteflow_sistema_dev',
  urlProprietario
)
const CLI = join(__dirname, '..', '..', 'dist', 'cli', 'correggi-riferimenti-parti-fir.js')
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i
const run = promisify(execFile)

interface Esito {
  codice: number
  stdout: string
  stderr: string
}

/** Lancia la CLI compilata e restituisce codice di uscita e flussi (anche se esce con errore). */
async function lancia(args: string[], databaseUrl: string): Promise<Esito> {
  try {
    const r = await run('node', [CLI, ...args], {
      env: { ...process.env, NODE_ENV: 'production', DATABASE_URL: databaseUrl },
    })
    return { codice: 0, stdout: r.stdout, stderr: r.stderr }
  } catch (e) {
    const err = e as { code?: number; stdout?: string; stderr?: string }
    return { codice: err.code ?? -1, stdout: err.stdout ?? '', stderr: err.stderr ?? '' }
  }
}

;(eseguiCompilata ? describe : describe.skip)(
  'CLI compilata (dist/cli) - correggi-riferimenti-parti-fir',
  () => {
    const owner = new PrismaClient({ datasourceUrl: urlProprietario })
    let radice: string
    let tenantId: string
    let firId: string

    beforeAll(async () => {
      expect(eDatabaseDiTestLocale(urlProprietario)).toBe(true)
      expect(existsSync(CLI)).toBe(true)
      radice = await mkdtemp(join(tmpdir(), 'cli-riferimenti-'))
      const suffisso = `${Date.now()}`.slice(-9)
      tenantId = (
        await owner.tenant.create({
          data: {
            partitaIva: partitaIvaUnica(),
            ragioneSociale: 'CLI riferimenti SRL',
            country: 'IT',
          },
          select: { id: true },
        })
      ).id
      const u = await owner.user.create({
        data: {
          tenantId,
          keycloakId: `kc-clic-${suffisso}`,
          fiscalCode: 'RSSMRA80A01H501U',
          firstName: 'Mario',
          lastName: 'Rossi',
          email: `clic-${suffisso}@example.com`,
          role: 'OPERATOR',
        },
        select: { id: true },
      })
      const { FIR } = await import('../domain/fir/aggregates/fir.aggregate')
      const { FIRPrismaRepository } = await import(
        '../infrastructure/persistence/fir-prisma.repository'
      )
      const f = FIR.create({
        produttoreId: '',
        rifiuto: { cerCode: '150101', quantita: 5 },
        trasportatoreId: '',
        destinatarioId: '',
        tenantId,
        creatoDaUserId: u.id,
        produttore: { ragioneSociale: 'P', partitaIva: partitaIvaUnica(), indirizzo: 'Via 1' },
        trasportatore: {
          ragioneSociale: 'T',
          partitaIva: partitaIvaUnica(),
          targaVeicolo: 'AB123CD',
        },
        destinatario: { ragioneSociale: 'D', partitaIva: partitaIvaUnica(), indirizzo: 'Via 2' },
      })
      await new FIRPrismaRepository(
        Object.create(owner, { db: { value: owner } }) as never,
        owner as never
      ).save(f)
      firId = f.id
      // Riferimento sporco: l'id dell'azienda al posto di una anagrafica.
      await owner.fIR.update({
        where: { id: firId },
        data: { status: 'AWAITING_CARRIER', producerId: tenantId },
      })
    })

    afterAll(async () => {
      if (tenantId) {
        await owner.fIR.deleteMany({ where: { tenantId } })
        await owner.user.deleteMany({ where: { tenantId } })
        await cancellaAziendeDiProva(owner, tenantId)
      }
      await owner.$disconnect()
      if (radice) await rm(radice, { recursive: true, force: true })
    })

    it('--verifica --riepilogo: esce 0, stampa solo conteggi senza id, non cambia i dati, sessione in sola lettura', async () => {
      const prima = await owner.fIR.findUniqueOrThrow({ where: { id: firId } })
      const logPrima = await owner.activityLog.count({ where: { tenantId } })
      const file = join(radice, 'riepilogo.json')
      // File preesistente a 644: deve diventare 600.
      writeFileSync(file, 'x')
      chmodSync(file, 0o644)

      const r = await lancia(['--verifica', '--riepilogo', `--rapporto=${file}`], urlSistema)

      expect(r.codice).toBe(0)
      const sintesi = JSON.parse(r.stdout.slice(0, r.stdout.lastIndexOf('}') + 1)) as {
        applicato: boolean
        sporche: number
        perEsito: Record<string, number>
      }
      expect(sintesi.applicato).toBe(false)
      expect(sintesi.sporche).toBeGreaterThanOrEqual(1)
      // Nessun identificativo nell'output ne' sulla riga di stato.
      expect(r.stdout).not.toMatch(UUID)
      expect(r.stderr).not.toMatch(UUID)
      // La sola lettura, che dall'esterno non si vede, e' dichiarata dalla CLI con cio' che il database ha risposto.
      expect(r.stderr).toContain('sessione di verifica in sola lettura: on')
      // Il rapporto, anche se preesistente a 644, finisce a 600.
      expect(statSync(file).mode & 0o777).toBe(0o600)
      expect(await owner.fIR.findUniqueOrThrow({ where: { id: firId } })).toEqual(prima)
      expect(await owner.activityLog.count({ where: { tenantId } })).toBe(logPrima)
    }, 60_000)

    it('--verifica --applica insieme: uso errato, uscita 64', async () => {
      const r = await lancia(['--verifica', '--applica'], urlSistema)
      expect(r.codice).toBe(64)
      expect(r.stderr).toContain('si escludono')
    }, 30_000)

    it('con il ruolo proprietario si rifiuta di partire: uscita 64, dati invariati', async () => {
      const prima = await owner.fIR.findUniqueOrThrow({ where: { id: firId } })
      const r = await lancia(['--verifica', '--riepilogo'], urlProprietario)
      expect(r.codice).toBe(64)
      expect(r.stderr).toContain('wasteflow_sistema')
      expect(await owner.fIR.findUniqueOrThrow({ where: { id: firId } })).toEqual(prima)
    }, 30_000)
  }
)
