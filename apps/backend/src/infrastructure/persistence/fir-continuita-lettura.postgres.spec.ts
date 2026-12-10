import { PrismaClient } from '@prisma/client'
import { urlComeRuolo } from '../database/client-come-ruolo'
import { eDatabaseDiTestLocale } from '../../test-support/database-di-test'

const urlProprietario =
  process.env.DATABASE_URL ??
  'postgresql://wasteflow:wasteflow_ci@127.0.0.1:55801/wasteflow_ci?schema=public'
process.env.DATABASE_URL = urlComeRuolo(
  'wasteflow_app',
  process.env.DB_APP_PASSWORD ?? 'wasteflow_app_dev',
  urlProprietario
)

import { TenantContext } from '../../core/context/tenant-context'
import { partitaIvaUnica } from '../../test-support/anagrafiche-di-test'
import { cancellaAziendeDiProva } from '../../test-support/cancella-azienda-di-prova'
import { FIRPrismaRepository } from './fir-prisma.repository'
import { PrismaService, creaPrismaServiceApplicativo } from './prisma.service'

/**
 * Letture K10 del repository FIR (`continuita` e `numeroVidimatoConsumato`) su Postgres reale, col ruolo
 * applicativo `wasteflow_app` (RLS): valori giusti nel dettaglio, nell'elenco e per id, nessun dato di
 * un'altra azienda, e la lettura del numero usa l'indice unico parziale di K3.
 */
describe('FIRPrismaRepository: continuita e numero vidimato in lettura (Postgres reale, wasteflow_app)', () => {
  const owner = new PrismaClient({ datasourceUrl: urlProprietario })
  let app: PrismaService
  let repo: FIRPrismaRepository
  const tenantCreati: string[] = []
  let n = 0

  beforeAll(() => {
    expect(eDatabaseDiTestLocale(urlProprietario)).toBe(true)
    app = creaPrismaServiceApplicativo()
    repo = new FIRPrismaRepository(app, owner as never)
  })

  afterAll(async () => {
    if (tenantCreati.length > 0) {
      const filtro = { tenantId: { in: tenantCreati } }
      await owner.rentriNumeroVidimato.deleteMany({ where: filtro })
      await owner.fIR.deleteMany({ where: filtro })
      await owner.rentriContinuitaPeriodo.deleteMany({ where: filtro })
      await owner.user.deleteMany({ where: filtro })
      await cancellaAziendeDiProva(owner, tenantCreati)
    }
    await owner.$disconnect()
    await app?.$disconnect()
  })

  async function azienda() {
    const k = `${Date.now()}${++n}`
    const t = await owner.tenant.create({
      data: { partitaIva: partitaIvaUnica(), ragioneSociale: 'K10 SRL', country: 'IT' },
    })
    tenantCreati.push(t.id)
    const user = await owner.user.create({
      data: {
        tenantId: t.id,
        keycloakId: `keycloak-k10-${k}`,
        fiscalCode: 'RSSMRA80A01H501U',
        firstName: 'Mario',
        lastName: 'Rossi',
        email: `k10-${k}@example.com`,
        role: 'OPERATOR',
      },
    })
    const periodo = await owner.rentriContinuitaPeriodo.create({
      data: {
        tenantId: t.id,
        apertoIl: new Date('2026-12-09T08:30:00Z'),
        motivoApertura: 'prova',
        statoEnteAllApertura: {},
      },
    })
    const nuovoFir = (extra: Record<string, unknown>) =>
      owner.fIR.create({
        data: {
          tenantId: t.id,
          producerUserId: user.id,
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
          quantity: 10,
          transportDate: new Date('2026-12-09T08:00:00Z'),
          provenienza: 'SPECIALE',
          firNumber: `FIR/K10/${k}/${++n}`,
          ...extra,
        } as never,
      })
    const consumaNumero = (firId: string, numeroFir: string, progressivo: number) =>
      owner.rentriNumeroVidimato.create({
        data: {
          tenantId: t.id,
          numIscrSito: 'SITO-K10',
          codiceBlocco: `BLK-${k}`,
          progressivo,
          numeroFir,
          qrCodeBytes: 'cXI=',
          stato: 'USATO',
          firId,
          dataVidimazione: new Date(),
          dataConsumo: new Date(),
        },
      })
    // Un FIR in continuita' (con numero), uno cartaceo fuori continuita' (solo numero), uno normale.
    const bozzaInContinuita = await nuovoFir({})
    // Il periodo si scrive solo con la transizione da bozza a emesso (trigger K3).
    const inContinuita = await owner.fIR.update({
      where: { id: bozzaInContinuita.id },
      data: { continuitaPeriodoId: periodo.id, status: 'AWAITING_CARRIER' },
    })
    const soloNumero = await nuovoFir({ status: 'AWAITING_CARRIER' })
    const normale = await nuovoFir({})
    await consumaNumero(inContinuita.id, `NUM-${k}-A`, 1)
    await consumaNumero(soloNumero.id, `NUM-${k}-B`, 2)
    return {
      tenantId: t.id,
      periodoId: periodo.id,
      ids: { inContinuita: inContinuita.id, soloNumero: soloNumero.id, normale: normale.id },
      k,
    }
  }

  const nel = <R>(tenantId: string, fn: () => Promise<R>) =>
    TenantContext.run({ tenantId }, async () => await fn())

  it('findById: periodo e numero giusti per ciascun tipo di FIR', async () => {
    const a = await azienda()
    const dentro = await nel(a.tenantId, () => repo.findById(a.ids.inContinuita))
    expect(dentro?.continuita).toEqual({
      periodoId: a.periodoId,
      dal: new Date('2026-12-09T08:30:00Z'),
    })
    expect(dentro?.numeroVidimatoConsumato).toBe(`NUM-${a.k}-A`)

    const solo = await nel(a.tenantId, () => repo.findById(a.ids.soloNumero))
    expect(solo?.continuita).toBeNull()
    expect(solo?.numeroVidimatoConsumato).toBe(`NUM-${a.k}-B`)

    const norm = await nel(a.tenantId, () => repo.findById(a.ids.normale))
    expect(norm?.continuita).toBeNull()
    expect(norm?.numeroVidimatoConsumato).toBeNull()
  })

  it('findByTenant e findByIds: valori giusti e nessun dato dell altra azienda', async () => {
    const a = await azienda()
    const b = await azienda()
    const elenco = await nel(a.tenantId, () => repo.findByTenant(a.tenantId))
    expect(elenco).toHaveLength(3)
    const perId = new Map(elenco.map(f => [f.id, f]))
    expect(perId.get(a.ids.inContinuita)?.numeroVidimatoConsumato).toBe(`NUM-${a.k}-A`)
    expect(perId.get(a.ids.inContinuita)?.continuita?.periodoId).toBe(a.periodoId)
    expect(perId.get(a.ids.soloNumero)?.numeroVidimatoConsumato).toBe(`NUM-${a.k}-B`)
    expect(perId.get(a.ids.normale)?.numeroVidimatoConsumato).toBeNull()
    for (const f of elenco) {
      expect(f.numeroVidimatoConsumato ?? '').not.toContain(b.k)
      expect(f.continuita?.periodoId ?? a.periodoId).not.toBe(b.periodoId)
    }

    const tre = await nel(a.tenantId, () => repo.findByIds(Object.values(a.ids), a.tenantId))
    expect(tre.map(f => f.numeroVidimatoConsumato).sort()).toEqual(
      [null, `NUM-${a.k}-A`, `NUM-${a.k}-B`].sort()
    )
  })

  it('un FIR dell altra azienda non si legge: ne FIR ne numero ne periodo', async () => {
    const a = await azienda()
    const b = await azienda()
    expect(await nel(a.tenantId, () => repo.findById(b.ids.inContinuita))).toBeNull()
    expect(await nel(a.tenantId, () => repo.findByIds([b.ids.inContinuita], a.tenantId))).toEqual(
      []
    )
  })

  it('la lettura del numero usa l indice unico parziale (tenant_id, fir_id) WHERE stato = USATO', async () => {
    const a = await azienda()
    const piano = await owner.$transaction(async tx => {
      await tx.$executeRawUnsafe('SET LOCAL enable_seqscan = off')
      return tx.$queryRawUnsafe<Array<{ 'QUERY PLAN': string }>>(
        `EXPLAIN SELECT fir_id, numero_fir FROM rentri_numeri_vidimati
         WHERE tenant_id = $1::uuid AND fir_id = ANY($2::uuid[]) AND stato = 'USATO'`,
        a.tenantId,
        Object.values(a.ids)
      )
    })
    expect(piano.map(r => r['QUERY PLAN']).join('\n')).toContain(
      'rentri_numeri_vidimati_fir_usato_key'
    )
  })
})
