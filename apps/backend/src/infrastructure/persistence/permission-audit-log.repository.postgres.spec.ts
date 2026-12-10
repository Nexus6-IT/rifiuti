/**
 * Catena hash di `permission_audit_logs`: scritture concorrenti sulla stessa azienda
 * (worker `audit-logging` con concurrency 10, piu' istanze) su Postgres reale, collegati come
 * `wasteflow_app` con la RLS attiva. Senza il lock per azienda in `accodaInCatena` due scrittori
 * leggono lo stesso ultimo anello e la catena biforca.
 *
 * Eseguire con `npm run test:postgres`.
 */
import { randomUUID } from 'node:crypto'
import { PrismaClient } from '@prisma/client'
import { urlComeRuolo } from '../database/client-come-ruolo'

const urlProprietario =
  process.env.DATABASE_URL ??
  'postgresql://wasteflow:wasteflow_ci@127.0.0.1:55432/wasteflow_ci?schema=public'
process.env.DATABASE_URL = urlComeRuolo(
  'wasteflow_app',
  process.env.DB_APP_PASSWORD ?? 'wasteflow_app_dev',
  urlProprietario
)

import { PermissionAuditLog } from '../../domain/identity-access/permission-audit-log.entity'
import { TenantContext } from '../../core/context/tenant-context'
import { PrismaService, creaPrismaServiceApplicativo } from './prisma.service'
import { PrismaPermissionAuditLogRepository } from './permission-audit-log.repository'

describe('PermissionAuditLog: catena hash serializzata per azienda (Postgres reale, ruolo app)', () => {
  const owner = new PrismaClient({ datasourceUrl: urlProprietario })
  let app: PrismaService
  let repo: PrismaPermissionAuditLogRepository
  const aziende: string[] = []

  const nuovaAzienda = () => {
    const id = randomUUID()
    aziende.push(id)
    return id
  }

  /** Come fa il processor: dentro il contesto dell'azienda, costruisce la riga sull'ultimo anello. */
  const accoda = (tenantId: string, n: number) =>
    TenantContext.run({ tenantId }, () =>
      repo.accodaInCatena(tenantId, (previousHash, timestamp) =>
        PermissionAuditLog.create({
          userId: randomUUID(),
          tenantId,
          actionAttempted: `azione-${n}`,
          resourceType: 'fir',
          decision: 'ALLOW',
          spidFiscalCode: 'RSSMRA80A01H501U',
          sessionId: `sessione-${n}`,
          timestamp,
          previousHash,
        })
      )
    )

  const valida = (tenantId: string) =>
    TenantContext.run({ tenantId }, () => repo.validateChainIntegrity(tenantId))

  beforeAll(async () => {
    app = creaPrismaServiceApplicativo()
    await app.$connect()
    const [{ u }] = await app.$queryRaw<{ u: string }[]>`SELECT current_user::text AS u`
    expect(u).toBe('wasteflow_app')
    repo = new PrismaPermissionAuditLogRepository(app)
  })

  afterAll(async () => {
    await owner.permissionAuditLog.deleteMany({ where: { tenantId: { in: aziende } } })
    await app.$disconnect()
    await owner.$disconnect()
  })

  it('20 accodamenti concorrenti sulla stessa azienda: catena lineare e valida', async () => {
    const tenantId = nuovaAzienda()

    await Promise.all(Array.from({ length: 20 }, (_, n) => accoda(tenantId, n)))

    const righe = await owner.permissionAuditLog.findMany({ where: { tenantId } })
    expect(righe).toHaveLength(20)
    // Nessun anello figlio di due padri: nessun hash precedente duplicato.
    const precedenti = righe.map(r => r.previousEntryHash)
    expect(new Set(precedenti).size).toBe(20)
    // Un solo primo anello (genesi) e ogni altro anello punta a un hash realmente esistente.
    const hash = new Set(righe.map(r => r.currentHash))
    expect(precedenti.filter(p => p === '0')).toHaveLength(1)
    for (const p of precedenti.filter(p => p !== '0')) expect(hash.has(p as string)).toBe(true)

    const esito = await valida(tenantId)
    expect(esito).toEqual({ isValid: true, totalLogs: 20 })
  })

  it("il timestamp e' strettamente crescente lungo la catena anche con scritture ravvicinate", async () => {
    const tenantId = nuovaAzienda()
    await Promise.all(Array.from({ length: 10 }, (_, n) => accoda(tenantId, n)))

    const righe = await owner.permissionAuditLog.findMany({
      where: { tenantId },
      orderBy: { timestamp: 'asc' },
    })
    const tempi = righe.map(r => r.timestamp.getTime())
    expect(new Set(tempi).size).toBe(10)
  })

  it('due aziende in parallelo non si bloccano a vicenda; la stessa azienda aspetta il lock', async () => {
    const a = nuovaAzienda()
    const b = nuovaAzienda()

    // Tiene il lock dell'azienda A su un'altra connessione, come un altro worker a meta' scrittura.
    let rilascia!: () => void
    const rilasciato = new Promise<void>(r => (rilascia = r))
    let bloccoPreso!: () => void
    const preso = new Promise<void>(r => (bloccoPreso = r))
    const occupante = owner.$transaction(
      async tx => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'audit:' + a}))`
        bloccoPreso()
        await rilasciato
      },
      { timeout: 30_000 }
    )
    await preso

    let aFinita = false
    const inA = accoda(a, 1).then(() => (aFinita = true))
    // L'azienda B completa nonostante A sia occupata.
    await accoda(b, 1)
    await new Promise(r => setTimeout(r, 300))
    expect(aFinita).toBe(false)

    rilascia()
    await occupante
    await inA
    expect(aFinita).toBe(true)
    expect(await valida(a)).toEqual({ isValid: true, totalLogs: 1 })
    expect(await valida(b)).toEqual({ isValid: true, totalLogs: 1 })
  })

  it("primo anello: valido sia con '0' (scritto finora) sia con null (dati storici); non si riscrive nulla", async () => {
    const conZero = nuovaAzienda()
    await accoda(conZero, 1)
    const primoZero = await owner.permissionAuditLog.findFirstOrThrow({
      where: { tenantId: conZero },
    })
    expect(primoZero.previousEntryHash).toBe('0')
    expect(await valida(conZero)).toEqual({ isValid: true, totalLogs: 1 })

    // Un primo anello con previous null, inserito a mano come farebbe un dato legacy.
    const conNull = nuovaAzienda()
    await owner.permissionAuditLog.create({
      data: {
        tenantId: conNull,
        userId: randomUUID(),
        spidFiscalCode: 'RSSMRA80A01H501U',
        actionAttempted: 'storico',
        resourceType: 'fir',
        decision: 'ALLOW',
        sessionId: 's',
        previousEntryHash: null,
        currentHash: 'a'.repeat(64),
        timestamp: new Date('2026-01-01T00:00:00Z'),
      },
    })
    expect(await valida(conNull)).toEqual({ isValid: true, totalLogs: 1 })
    // La riga successiva si aggancia all'hash storico e la catena resta valida.
    await accoda(conNull, 2)
    expect(await valida(conNull)).toEqual({ isValid: true, totalLogs: 2 })

    // Un primo anello con un hash precedente qualunque resta invalido.
    const sporca = nuovaAzienda()
    await owner.permissionAuditLog.create({
      data: {
        tenantId: sporca,
        userId: randomUUID(),
        spidFiscalCode: 'RSSMRA80A01H501U',
        actionAttempted: 'x',
        resourceType: 'fir',
        decision: 'ALLOW',
        sessionId: 's',
        previousEntryHash: 'b'.repeat(64),
        currentHash: 'c'.repeat(64),
      },
    })
    expect((await valida(sporca)).isValid).toBe(false)
  })
})
