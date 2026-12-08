/**
 * Script di correzione dei riferimenti sporchi (G9, pila 7) contro un Postgres reale. Lettura COME
 * proprietario (vede tutte le aziende), scrittura COME `wasteflow_app` dentro il `TenantContext`.
 *
 * Questa spec sta accanto allo script, fuori da `src`: il suo `rootDir` non la raccoglie, quindi la
 * suite `test:postgres` non la lancia. Si esegue a mano, da apps/backend:
 *   npx jest -c jest.postgres.config.js --rootDir . --forceExit scripts/correggi-riferimenti-parti-fir
 */
import { PrismaClient } from '@prisma/client'
import { urlComeRuolo } from '../src/infrastructure/database/client-come-ruolo'
import { eDatabaseDiTestLocale } from '../src/test-support/database-di-test'

const urlProprietario =
  process.env.DATABASE_URL ??
  'postgresql://wasteflow:wasteflow_ci@127.0.0.1:55671/wasteflow_ci?schema=public'
const urlApp = urlComeRuolo(
  'wasteflow_app',
  process.env.DB_APP_PASSWORD ?? 'wasteflow_app_dev',
  urlProprietario
)
process.env.DATABASE_URL = urlApp

import { FIR } from '../src/domain/fir/aggregates/fir.aggregate'
import { FIRPrismaRepository } from '../src/infrastructure/persistence/fir-prisma.repository'
import {
  creaPrismaServiceApplicativo,
  PrismaService,
} from '../src/infrastructure/persistence/prisma.service'
import { cancellaAziendeDiProva } from '../src/test-support/cancella-azienda-di-prova'
import {
  CF_PERSONA_VALIDO,
  creaDittaConRuolo,
  partitaIvaUnica,
} from '../src/test-support/anagrafiche-di-test'
import {
  censisci,
  correggiRiferimentiPartiFir,
  leggiArgomenti,
} from './correggi-riferimenti-parti-fir'

describe('correggi-riferimenti-parti-fir - Postgres reale', () => {
  const owner = new PrismaClient({ datasourceUrl: urlProprietario })
  const clientApp = new PrismaClient({ datasourceUrl: urlApp })
  let app: PrismaService
  const tenantCreati: string[] = []
  let n = 0

  async function azienda() {
    const suffisso = `${Date.now()}${++n}`.slice(-9)
    const t = await owner.tenant.create({
      data: { partitaIva: `CR${suffisso}`, ragioneSociale: 'Correzione SRL', country: 'IT' },
    })
    tenantCreati.push(t.id)
    const u = await owner.user.create({
      data: {
        tenantId: t.id,
        keycloakId: `kc-cr-${suffisso}`,
        fiscalCode: 'RSSMRA80A01H501U',
        firstName: 'Mario',
        lastName: 'Rossi',
        email: `cr-${suffisso}@example.com`,
        role: 'OPERATOR',
      },
    })
    return { tenantId: t.id, userId: u.id }
  }

  async function fir(
    az: { tenantId: string; userId: string },
    o: { piva: string; cf?: string; status?: 'DRAFT' | 'AWAITING_CARRIER' | 'CANCELLED' }
  ): Promise<string> {
    const f = FIR.create({
      produttoreId: '',
      rifiuto: { cerCode: '150101', quantita: 5 },
      trasportatoreId: '',
      destinatarioId: '',
      tenantId: az.tenantId,
      creatoDaUserId: az.userId,
      produttore: {
        ragioneSociale: 'Produttore firmato',
        partitaIva: o.piva,
        codiceFiscale: o.cf,
        indirizzo: 'Via 1',
      },
      trasportatore: {
        ragioneSociale: 'Trasp',
        partitaIva: partitaIvaUnica(),
        targaVeicolo: 'AB123CD',
      },
      destinatario: { ragioneSociale: 'Dest', partitaIva: partitaIvaUnica(), indirizzo: 'Via 2' },
    })
    await new FIRPrismaRepository(
      Object.create(owner, { db: { value: owner } }) as never,
      owner as never
    ).save(f)
    await owner.fIR.update({
      where: { id: f.id },
      data: { status: o.status ?? 'AWAITING_CARRIER' },
    })
    return f.id
  }

  const riga = (id: string) => owner.fIR.findUniqueOrThrow({ where: { id } })
  const sporcheDi = async (ids: string[]) =>
    (await censisci(owner)).filter(r => ids.includes(r.tenantId))

  beforeAll(() => {
    expect(eDatabaseDiTestLocale(urlProprietario)).toBe(true)
    app = creaPrismaServiceApplicativo()
  })

  afterAll(async () => {
    if (tenantCreati.length > 0) {
      const where = { tenantId: { in: tenantCreati } }
      await owner.fIR.deleteMany({ where })
      await owner.user.deleteMany({ where })
      await cancellaAziendeDiProva(owner, tenantCreati)
    }
    await owner.$disconnect()
    await clientApp.$disconnect()
  })

  /** Quattro FIR sporchi nei casi che contano e uno pulito. */
  async function scenario() {
    const az = await azienda()
    const pivaUnica = partitaIvaUnica()
    const pivaDoppia = partitaIvaUnica()
    const unica = await creaDittaConRuolo(owner, az.tenantId, 'PRODUTTORE', {
      partitaIva: pivaUnica,
    })
    // Due candidate valide per lo stesso snapshot: una per partita IVA, una per codice fiscale.
    await creaDittaConRuolo(owner, az.tenantId, 'PRODUTTORE', { partitaIva: pivaDoppia })
    await creaDittaConRuolo(owner, az.tenantId, 'PRODUTTORE', {
      partitaIva: null,
      codiceFiscale: CF_PERSONA_VALIDO,
    })
    const sporcoUnico = await fir(az, { piva: pivaUnica })
    const sporcoDoppio = await fir(az, { piva: pivaDoppia, cf: CF_PERSONA_VALIDO })
    const sporcoNessuno = await fir(az, { piva: partitaIvaUnica() })
    const sporcoBozza = await fir(az, { piva: pivaUnica, status: 'DRAFT' })
    const pulito = await fir(az, { piva: pivaUnica })
    await owner.fIR.update({ where: { id: pulito }, data: { producerId: unica.ruoloId } })
    // Riferimenti sporchi: id di azienda e id di utente, come scriveva il codice vecchio.
    await owner.fIR.update({ where: { id: sporcoUnico }, data: { producerId: az.tenantId } })
    await owner.fIR.update({ where: { id: sporcoDoppio }, data: { producerId: az.userId } })
    await owner.fIR.update({ where: { id: sporcoNessuno }, data: { producerId: az.tenantId } })
    await owner.fIR.update({ where: { id: sporcoBozza }, data: { producerId: az.userId } })
    return { az, unica, sporcoUnico, sporcoDoppio, sporcoNessuno, sporcoBozza, pulito }
  }

  it('di default non scrive nulla e riporta cosa farebbe', async () => {
    const s = await scenario()
    const ids = [s.sporcoUnico, s.sporcoDoppio, s.sporcoNessuno, s.sporcoBozza, s.pulito]
    const prima = await Promise.all(ids.map(riga))
    const logPrima = await owner.activityLog.count({ where: { tenantId: s.az.tenantId } })

    const r = await correggiRiferimentiPartiFir({ lettura: owner, applica: false })

    expect(r.applicato).toBe(false)
    expect(await Promise.all(ids.map(riga))).toEqual(prima)
    expect(await owner.activityLog.count({ where: { tenantId: s.az.tenantId } })).toBe(logPrima)
    const mie = r.righe.filter(x => x.tenantId === s.az.tenantId)
    expect(mie).toHaveLength(4)
    expect(mie.every(x => x.esito === 'DA_AZZERARE')).toBe(true)
    expect(mie.find(x => x.firId === s.sporcoUnico)).toMatchObject({
      riferimentoE: 'tenant_id',
      candidate: 1,
      candidataId: s.unica.ruoloId,
    })
    expect(mie.find(x => x.firId === s.sporcoDoppio)).toMatchObject({
      riferimentoE: 'users.id',
      candidate: 2,
      candidataId: null,
    })
    expect(mie.find(x => x.firId === s.pulito)).toBeUndefined()
  })

  it('con --applica azzera, ricollega solo la corrispondenza unica e il censimento dopo da 0', async () => {
    const s = await scenario()
    const prima = {
      unico: await riga(s.sporcoUnico),
      pulito: await riga(s.pulito),
    }

    const r = await correggiRiferimentiPartiFir({ lettura: owner, scrittura: app, applica: true })

    const per = (id: string) => r.righe.find(x => x.firId === id)?.esito
    expect(per(s.sporcoUnico)).toBe('AZZERATO_E_RICOLLEGATO')
    expect(per(s.sporcoDoppio)).toBe('AZZERATO_PIU_CANDIDATE')
    expect(per(s.sporcoNessuno)).toBe('AZZERATO_NESSUNA_CANDIDATA')
    expect(per(s.sporcoBozza)).toBe('AZZERATO_STATO_NON_AMMESSO')
    expect(per(s.pulito)).toBeUndefined()

    expect((await riga(s.sporcoUnico)).producerId).toBe(s.unica.ruoloId)
    expect((await riga(s.sporcoDoppio)).producerId).toBeNull()
    expect((await riga(s.sporcoNessuno)).producerId).toBeNull()
    expect((await riga(s.sporcoBozza)).producerId).toBeNull()
    // Il FIR pulito e lo snapshot di quello ricollegato non cambiano.
    expect(await riga(s.pulito)).toEqual(prima.pulito)
    const dopoUnico = await riga(s.sporcoUnico)
    expect(dopoUnico.producerName).toBe(prima.unico.producerName)
    expect(dopoUnico.producerPartitaIva).toBe(prima.unico.producerPartitaIva)
    expect(dopoUnico.versione).toBe(prima.unico.versione + 2) // azzeramento + collegamento

    const azioni = (
      await owner.activityLog.findMany({
        where: { firId: s.sporcoUnico },
        orderBy: { createdAt: 'asc' },
      })
    ).map(a => a.action)
    expect(azioni).toEqual(['FIR_RIFERIMENTO_PARTE_AZZERATO', 'FIR_PARTE_COLLEGATA_ANAGRAFICA'])

    expect(await sporcheDi([s.az.tenantId])).toHaveLength(0)

    // Idempotente: una seconda esecuzione non trova piu' nulla in queste aziende.
    const di_nuovo = await correggiRiferimentiPartiFir({
      lettura: owner,
      scrittura: app,
      applica: true,
    })
    expect(di_nuovo.righe.filter(x => x.tenantId === s.az.tenantId)).toHaveLength(0)
  })

  it('con un ruolo che non vede le aziende (RLS) si ferma invece di dichiarare 0 sporchi', async () => {
    await expect(
      correggiRiferimentiPartiFir({ lettura: clientApp, applica: false })
    ).rejects.toThrow(/plausibilita/)
  })

  describe('argomenti', () => {
    it('senza argomenti e in sola verifica', () => {
      expect(leggiArgomenti([])).toEqual({ applica: false, rapporto: null })
      expect(leggiArgomenti(['--verifica'])).toEqual({ applica: false, rapporto: null })
    })
    it('--applica e esplicito, il rapporto e opzionale', () => {
      expect(leggiArgomenti(['--applica', '--rapporto=/tmp/r.json'])).toEqual({
        applica: true,
        rapporto: '/tmp/r.json',
      })
    })
    it('rifiuta combinazioni e argomenti sconosciuti', () => {
      expect(() => leggiArgomenti(['--applica', '--verifica'])).toThrow()
      expect(() => leggiArgomenti(['--force'])).toThrow()
      expect(() => leggiArgomenti(['--rapporto='])).toThrow()
    })
  })
})
