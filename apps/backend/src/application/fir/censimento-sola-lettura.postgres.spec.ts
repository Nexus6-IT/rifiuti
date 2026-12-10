/**
 * La verifica dei riferimenti sporchi non puo' scrivere NEMMENO se il codice ci provasse (H7, pila 9):
 * la sola lettura e' del database (`default_transaction_read_only`), non della sola assenza di UPDATE.
 * Ruolo `wasteflow_sistema`, lo stesso della CLI: ruolo che in scrittura potrebbe.
 */
import { PrismaClient } from '@prisma/client'
import { urlComeRuolo } from '../../infrastructure/database/client-come-ruolo'
import { eDatabaseDiTestLocale } from '../../test-support/database-di-test'

const urlProprietario =
  process.env.DATABASE_URL ??
  'postgresql://wasteflow:wasteflow_ci@127.0.0.1:55671/wasteflow_ci?schema=public'
const urlSistema = urlComeRuolo(
  'wasteflow_sistema',
  process.env.DB_SISTEMA_PASSWORD ?? 'wasteflow_sistema_dev',
  urlProprietario
)

import { cancellaAziendeDiProva } from '../../test-support/cancella-azienda-di-prova'
import { creaDittaConRuolo, partitaIvaUnica } from '../../test-support/anagrafiche-di-test'
import { correggiRiferimentiPartiFir } from './correggi-riferimenti-parti'
import { apriLetturaSolaLettura, verificaSolaLettura } from './censimento-sola-lettura'

describe('censimento in sola lettura - Postgres reale', () => {
  const owner = new PrismaClient({ datasourceUrl: urlProprietario })
  const tenantCreati: string[] = []
  let letturaRO: PrismaClient
  let tenantId: string
  let firId: string
  let userId: string

  beforeAll(async () => {
    expect(eDatabaseDiTestLocale(urlProprietario)).toBe(true)
    const suffisso = `${Date.now()}`.slice(-9)
    const t = await owner.tenant.create({
      data: { partitaIva: `SL${suffisso}`, ragioneSociale: 'Sola lettura SRL', country: 'IT' },
    })
    tenantId = t.id
    tenantCreati.push(t.id)
    const u = await owner.user.create({
      data: {
        tenantId,
        keycloakId: `kc-sl-${suffisso}`,
        fiscalCode: 'RSSMRA80A01H501U',
        firstName: 'Mario',
        lastName: 'Rossi',
        email: `sl-${suffisso}@example.com`,
        role: 'OPERATOR',
      },
    })
    userId = u.id
    const { FIR } = await import('../../domain/fir/aggregates/fir.aggregate')
    const { FIRPrismaRepository } = await import(
      '../../infrastructure/persistence/fir-prisma.repository'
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
    letturaRO = await apriLetturaSolaLettura(urlSistema)
  })

  afterAll(async () => {
    await letturaRO?.$disconnect()
    await owner.fIR.deleteMany({ where: { tenantId: { in: tenantCreati } } })
    await owner.user.deleteMany({ where: { tenantId: { in: tenantCreati } } })
    await cancellaAziendeDiProva(owner, tenantCreati)
    await owner.$disconnect()
  })

  it('il client di verifica e a sola lettura su OGNI connessione del pool', async () => {
    // Piu' query concorrenti: occupano connessioni diverse del pool.
    const stati = await Promise.all(
      Array.from({ length: 8 }, () =>
        letturaRO.$queryRawUnsafe<Array<{ transaction_read_only: string }>>(
          'SHOW transaction_read_only'
        )
      )
    )
    for (const [s] of stati) expect(s.transaction_read_only).toBe('on')
  })

  it('un UPDATE, un INSERT e un DELETE sul percorso di lettura falliscono (25006), dati invariati', async () => {
    const prima = await owner.fIR.findUniqueOrThrow({ where: { id: firId } })
    await expect(
      letturaRO.$executeRawUnsafe(`UPDATE firs SET producer_id = NULL WHERE id = '${firId}'::uuid`)
    ).rejects.toThrow(/read-only transaction/)
    await expect(
      letturaRO.$executeRawUnsafe(`DELETE FROM firs WHERE id = '${firId}'::uuid`)
    ).rejects.toThrow(/read-only transaction/)
    await expect(
      letturaRO.$executeRawUnsafe(
        `INSERT INTO activity_logs (id, tenant_id, action, description) VALUES (gen_random_uuid(), '${tenantId}'::uuid, 'X', 'x')`
      )
    ).rejects.toThrow(/read-only transaction/)
    // Anche dentro una transazione esplicita, come fa `leggiCandidatiInTx`.
    await expect(
      letturaRO.$transaction(tx =>
        tx.$executeRawUnsafe(`UPDATE firs SET versione = versione + 1 WHERE id = '${firId}'::uuid`)
      )
    ).rejects.toThrow(/read-only transaction/)
    expect(await owner.fIR.findUniqueOrThrow({ where: { id: firId } })).toEqual(prima)
  })

  it('la verifica completa gira sul client a sola lettura e non cambia nulla', async () => {
    const prima = await owner.fIR.findUniqueOrThrow({ where: { id: firId } })
    const log = await owner.activityLog.count({ where: { tenantId } })

    const r = await correggiRiferimentiPartiFir({ lettura: letturaRO, applica: false })

    const mia = r.righe.find(x => x.firId === firId)
    expect(mia?.esito).toBe('DA_AZZERARE_SOLO')
    expect(await owner.fIR.findUniqueOrThrow({ where: { id: firId } })).toEqual(prima)
    expect(await owner.activityLog.count({ where: { tenantId } })).toBe(log)
  })

  it('candidata unica: il rapporto dice DA_AZZERARE_E_RICOLLEGARE sul client a sola lettura, riferimento invariato', async () => {
    const piva = partitaIvaUnica()
    const candidata = await creaDittaConRuolo(owner, tenantId, 'PRODUTTORE', { partitaIva: piva })
    const { FIR } = await import('../../domain/fir/aggregates/fir.aggregate')
    const { FIRPrismaRepository } = await import(
      '../../infrastructure/persistence/fir-prisma.repository'
    )
    const f = FIR.create({
      produttoreId: '',
      rifiuto: { cerCode: '150101', quantita: 5 },
      trasportatoreId: '',
      destinatarioId: '',
      tenantId,
      creatoDaUserId: userId,
      produttore: { ragioneSociale: 'P unica', partitaIva: piva, indirizzo: 'Via 1' },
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
    await owner.fIR.update({
      where: { id: f.id },
      data: { status: 'AWAITING_CARRIER', producerId: tenantId },
    })
    const prima = await owner.fIR.findUniqueOrThrow({ where: { id: f.id } })

    const r = await correggiRiferimentiPartiFir({ lettura: letturaRO, applica: false })

    expect(r.righe.find(x => x.firId === f.id)).toMatchObject({
      esito: 'DA_AZZERARE_E_RICOLLEGARE',
      candidate: 1,
      candidataId: candidata.ruoloId,
    })
    // Il riferimento sporco resta com'e': l'anteprima non scrive.
    const dopo = await owner.fIR.findUniqueOrThrow({ where: { id: f.id } })
    expect(dopo).toEqual(prima)
    expect(dopo.producerId).toBe(tenantId)
  })

  it('un percorso di verifica che provasse a scrivere FALLISCE: la prova che il test vede la violazione', async () => {
    // Stesso percorso, ma con un "lettore" che dopo il censimento tenta l'azzeramento.
    const scrivente = new Proxy(letturaRO, {
      get(target, prop, ricevente) {
        if (prop === '$transaction') {
          return async (fn: (tx: PrismaClient) => Promise<unknown>) =>
            target.$transaction(async tx => {
              await (tx as PrismaClient).$executeRawUnsafe(
                `UPDATE firs SET producer_id = NULL WHERE id = '${firId}'::uuid`
              )
              return fn(tx as PrismaClient)
            })
        }
        const v = Reflect.get(target, prop, ricevente)
        return typeof v === 'function' ? v.bind(target) : v
      },
    })
    const r = await correggiRiferimentiPartiFir({ lettura: scrivente, applica: false })
    // L'errore e' registrato per riga (ERRORE), mai un azzeramento riuscito.
    expect(r.righe.find(x => x.firId === firId)?.esito).toBe('ERRORE')
    expect((await owner.fIR.findUniqueOrThrow({ where: { id: firId } })).producerId).toBe(tenantId)
  })

  it('verificaSolaLettura rifiuta un client che potrebbe scrivere', async () => {
    const scrivibile = new PrismaClient({ datasourceUrl: urlSistema })
    try {
      await expect(verificaSolaLettura(scrivibile)).rejects.toThrow(/sola lettura/)
      await expect(verificaSolaLettura(letturaRO)).resolves.toBeUndefined()
    } finally {
      await scrivibile.$disconnect()
    }
  })
})
