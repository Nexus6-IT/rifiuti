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
    const userLegacy = randomUUID()
    const idLegacy = randomUUID()
    const quandoLegacy = new Date('2026-01-01T00:00:00Z')
    // L'hash del contenuto e' quello vero: la validazione lo ricalcola per ogni anello.
    const hashLegacy = PermissionAuditLog.fromPersistence({
      id: idLegacy,
      userId: userLegacy,
      tenantId: conNull,
      actionAttempted: 'storico',
      resourceType: 'fir',
      decision: 'ALLOW',
      spidFiscalCode: 'RSSMRA80A01H501U',
      sessionId: 's',
      timestamp: quandoLegacy,
      previousHash: null,
    }).calculateHash()
    await owner.permissionAuditLog.create({
      data: {
        id: idLegacy,
        tenantId: conNull,
        userId: userLegacy,
        spidFiscalCode: 'RSSMRA80A01H501U',
        actionAttempted: 'storico',
        resourceType: 'fir',
        decision: 'ALLOW',
        sessionId: 's',
        previousEntryHash: null,
        currentHash: hashLegacy,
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

  /** Inserisce a mano (owner) un anello con hash di contenuto corretto; `hashOverride` lo altera. */
  const inserisciAnello = async (
    tenantId: string,
    opzioni: {
      previous: string | null
      timestamp: Date
      azione?: string
      hashOverride?: string
      azioneNelHash?: string
    }
  ) => {
    const id = randomUUID()
    const userId = randomUUID()
    const base = {
      id,
      userId,
      tenantId,
      resourceType: 'fir',
      decision: 'ALLOW' as const,
      spidFiscalCode: 'RSSMRA80A01H501U',
      sessionId: 's',
      timestamp: opzioni.timestamp,
      previousHash: opzioni.previous,
    }
    const hash = PermissionAuditLog.fromPersistence({
      ...base,
      actionAttempted: opzioni.azioneNelHash ?? opzioni.azione ?? 'a',
    }).calculateHash()
    await owner.permissionAuditLog.create({
      data: {
        id,
        tenantId,
        userId,
        spidFiscalCode: base.spidFiscalCode,
        actionAttempted: opzioni.azione ?? 'a',
        resourceType: 'fir',
        decision: 'ALLOW',
        sessionId: 's',
        timestamp: opzioni.timestamp,
        previousEntryHash: opzioni.previous,
        currentHash: opzioni.hashOverride ?? hash,
      },
    })
    return { id, hash }
  }

  it("un '0' a meta' catena e' un anello rotto", async () => {
    const tenantId = nuovaAzienda()
    const primo = await inserisciAnello(tenantId, {
      previous: '0',
      timestamp: new Date('2026-02-01T00:00:00Z'),
    })
    const secondo = await inserisciAnello(tenantId, {
      previous: '0',
      timestamp: new Date('2026-02-02T00:00:00Z'),
    })
    expect(primo.id).not.toBe(secondo.id)
    const esito = await valida(tenantId)
    expect(esito.isValid).toBe(false)
    expect(esito.firstInvalidLogId).toBe(secondo.id)
  })

  it('il contenuto alterato di un anello (hash non ricalcolabile) invalida la catena', async () => {
    const tenantId = nuovaAzienda()
    const primo = await inserisciAnello(tenantId, {
      previous: '0',
      timestamp: new Date('2026-03-01T00:00:00Z'),
    })
    // Collegamento corretto, ma l'azione salvata non e' quella usata per calcolare l'hash.
    const manomesso = await inserisciAnello(tenantId, {
      previous: primo.hash,
      timestamp: new Date('2026-03-02T00:00:00Z'),
      azione: 'azione-riscritta',
      azioneNelHash: 'azione-originale',
    })
    const esito = await valida(tenantId)
    expect(esito.isValid).toBe(false)
    expect(esito.firstInvalidLogId).toBe(manomesso.id)
    expect(esito.error).toContain('alterato')
    expect(esito.error).not.toContain('azione-riscritta')
  })

  it("anche il primo anello con contenuto alterato e' invalido", async () => {
    const tenantId = nuovaAzienda()
    const primo = await inserisciAnello(tenantId, {
      previous: '0',
      timestamp: new Date('2026-03-01T00:00:00Z'),
      azione: 'x',
      azioneNelHash: 'y',
    })
    const esito = await valida(tenantId)
    expect(esito).toMatchObject({ isValid: false, firstInvalidLogId: primo.id })
  })

  it("con startDate il primo anello dell'intervallo si aggancia alla riga precedente", async () => {
    const tenantId = nuovaAzienda()
    await accoda(tenantId, 0)
    for (let n = 1; n < 5; n++) await accoda(tenantId, n)
    const righe = await owner.permissionAuditLog.findMany({
      where: { tenantId },
      orderBy: { timestamp: 'asc' },
    })
    expect(righe).toHaveLength(5)
    const startDate = new Date((righe[1].timestamp.getTime() + righe[2].timestamp.getTime()) / 2)
    const esito = await TenantContext.run({ tenantId }, () =>
      repo.validateChainIntegrity(tenantId, { startDate })
    )
    expect(esito).toEqual({ isValid: true, totalLogs: 3 })
  })

  it("con startDate un primo anello orfano (previousHash inesistente) e' invalido", async () => {
    const tenantId = nuovaAzienda()
    await accoda(tenantId, 0)
    const orfano = await inserisciAnello(tenantId, {
      previous: 'f'.repeat(64),
      timestamp: new Date(Date.now() + 60_000),
    })
    const esito = await TenantContext.run({ tenantId }, () =>
      repo.validateChainIntegrity(tenantId, { startDate: new Date(Date.now() + 30_000) })
    )
    expect(esito.isValid).toBe(false)
    expect(esito.firstInvalidLogId).toBe(orfano.id)
    expect(esito.error).toContain('non si aggancia')
  })

  it('accodaInCatena rifiuta una riga costruita con previousHash o timestamp diversi, senza insert', async () => {
    const tenantId = nuovaAzienda()
    const costruisciDiverso = (timestamp: Date) =>
      TenantContext.run({ tenantId }, () =>
        repo.accodaInCatena(tenantId, (_previousHash, ts) =>
          PermissionAuditLog.create({
            userId: randomUUID(),
            tenantId,
            actionAttempted: 'x',
            decision: 'ALLOW',
            timestamp: timestamp ?? ts,
            previousHash: 'deadbeef',
          })
        )
      )
    await expect(costruisciDiverso(new Date())).rejects.toThrow(/previousHash/)
    await expect(
      TenantContext.run({ tenantId }, () =>
        repo.accodaInCatena(tenantId, previousHash =>
          PermissionAuditLog.create({
            userId: randomUUID(),
            tenantId,
            actionAttempted: 'x',
            decision: 'ALLOW',
            timestamp: new Date('2001-01-01T00:00:00Z'),
            previousHash,
          })
        )
      )
    ).rejects.toThrow(/timestamp/)
    expect(await owner.permissionAuditLog.count({ where: { tenantId } })).toBe(0)
  })

  it("con startDate un anello di genesi a meta' catena (esistono righe precedenti) e' rotto", async () => {
    const tenantId = nuovaAzienda()
    await accoda(tenantId, 0)
    await accoda(tenantId, 1)
    const riscritto = await inserisciAnello(tenantId, {
      previous: '0',
      timestamp: new Date(Date.now() + 60_000),
    })
    const esito = await TenantContext.run({ tenantId }, () =>
      repo.validateChainIntegrity(tenantId, { startDate: new Date(Date.now() + 30_000) })
    )
    expect(esito.isValid).toBe(false)
    expect(esito.firstInvalidLogId).toBe(riscritto.id)
    expect(esito.error).toContain('genesi')
  })
})
