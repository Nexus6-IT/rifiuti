/**
 * Schema della continuita' RENTRI (pila 8, pezzo K3, migration `20261212100000`) contro un Postgres reale.
 * Il proprietario (superuser) prova trigger e CHECK, che valgono anche per lui; `wasteflow_app` (RLS ENABLE+FORCE,
 * dentro il `TenantContext`) prova isolamento e privilegi; `wasteflow_sistema` prova la scrittura dello storico
 * dell'ente. Dati sintetici.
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

import { randomUUID } from 'crypto'
import { readFileSync } from 'fs'
import { join } from 'path'
import { TenantContext } from '../../../core/context/tenant-context'
import {
  PrismaService,
  creaPrismaServiceApplicativo,
} from '../../../infrastructure/persistence/prisma.service'
import { FIR } from '../../../domain/fir/aggregates/fir.aggregate'
import { FIRPrismaRepository } from '../../../infrastructure/persistence/fir-prisma.repository'
import { partitaIvaUnica } from '../../../test-support/anagrafiche-di-test'
import { cancellaAziendeDiProva } from '../../../test-support/cancella-azienda-di-prova'

const REG = '11111111-1111-4111-8111-111111111111'

const SERVIZI = [
  'FORMULARI',
  'CA_RENTRI',
  'VIDIMAZIONE_FORMULARI',
  'DATI_REGISTRI',
  'ANAGRAFICHE',
  'CODIFICHE',
] as const
const STATI_ENTE = ['SCONOSCIUTO', 'OPERATIVO', 'LENTO', 'NON_DISPONIBILE', 'IN_RIPRESA'] as const
const FONTI = ['PASSIVO', 'SONDA', 'DICHIARAZIONE'] as const
const TIPI = [
  'TRASMISSIONE_PERICOLOSO',
  'COPIA_CARTACEA',
  'TRASMISSIONE_REGISTRO',
  'OPERAZIONE_SOSPESA',
  'NUMERO_DA_ANNULLARE',
  'FIR_DIGITALE_DA_VERIFICARE',
] as const
const STATI = ['DA_FARE', 'IN_CORSO', 'FATTA', 'IN_ERRORE', 'NON_DOVUTA', 'FATTA_ALTROVE'] as const
type Stato = (typeof STATI)[number]

/** Stessa tabella del trigger SQL `rentri_riallineamenti_transizione()` (piano §5.3). */
const TRANSIZIONI_AMMESSE: ReadonlyArray<readonly [Stato, Stato]> = [
  ['DA_FARE', 'IN_CORSO'],
  ['DA_FARE', 'FATTA'],
  ['DA_FARE', 'NON_DOVUTA'],
  ['DA_FARE', 'FATTA_ALTROVE'],
  ['IN_CORSO', 'DA_FARE'],
  ['IN_CORSO', 'FATTA'],
  ['IN_CORSO', 'IN_ERRORE'],
  ['IN_CORSO', 'NON_DOVUTA'],
  ['IN_CORSO', 'FATTA_ALTROVE'],
  ['IN_ERRORE', 'DA_FARE'],
  ['IN_ERRORE', 'IN_CORSO'],
  ['IN_ERRORE', 'FATTA'],
  ['IN_ERRORE', 'NON_DOVUTA'],
  ['IN_ERRORE', 'FATTA_ALTROVE'],
]
const PERCORSO: Record<Stato, Stato[]> = {
  DA_FARE: [],
  IN_CORSO: ['IN_CORSO'],
  IN_ERRORE: ['IN_CORSO', 'IN_ERRORE'],
  FATTA: ['FATTA'],
  NON_DOVUTA: ['NON_DOVUTA'],
  FATTA_ALTROVE: ['FATTA_ALTROVE'],
}
const VIETATE = STATI.flatMap(da => STATI.filter(a => a !== da).map(a => [da, a] as const)).filter(
  ([da, a]) => !TRANSIZIONI_AMMESSE.some(([x, y]) => x === da && y === a)
)

describe('Continuita RENTRI, schema — Postgres reale', () => {
  const owner = new PrismaClient({ datasourceUrl: urlProprietario })
  const sistema = new PrismaClient({
    datasourceUrl: urlComeRuolo(
      'wasteflow_sistema',
      process.env.DB_SISTEMA_PASSWORD ?? 'wasteflow_sistema_dev',
      urlProprietario
    ),
  })
  let app: PrismaService
  const tenantCreati: string[] = []
  const nelTenant = <R>(tenantId: string, fn: () => Promise<R>) =>
    TenantContext.run({ tenantId }, async () => await fn())

  async function azienda(): Promise<string> {
    const t = await owner.tenant.create({
      data: { partitaIva: partitaIvaUnica(), ragioneSociale: 'Continuita SRL', country: 'IT' },
    })
    tenantCreati.push(t.id)
    return t.id
  }

  async function errore(p: Promise<unknown>): Promise<string> {
    try {
      await p
    } catch (e) {
      return String((e as Error).message)
    }
    throw new Error('attesa una violazione, non e arrivata')
  }

  const apri = (tenantId: string, extra: Record<string, unknown> = {}) =>
    owner.rentriContinuitaPeriodo.create({
      data: {
        tenantId,
        motivoApertura: 'ente non disponibile',
        statoEnteAllApertura: { FORMULARI: 'NON_DISPONIBILE' },
        ...extra,
      },
    })

  const voce = (tenantId: string, periodoId: string, extra: Record<string, unknown> = {}) =>
    owner.rentriRiallineamento.create({
      data: {
        tenantId,
        periodoId,
        tipo: 'COPIA_CARTACEA',
        oggettoTipo: 'FIR',
        oggettoId: randomUUID(),
        ...extra,
      } as never,
    })

  async function nuovaVoce(tenantId: string, periodoId: string, stato: Stato) {
    const v = await voce(tenantId, periodoId)
    let corrente: Stato = 'DA_FARE'
    for (const prossimo of PERCORSO[stato]) {
      if (prossimo === corrente) continue
      await owner.rentriRiallineamento.update({ where: { id: v.id }, data: { stato: prossimo } })
      corrente = prossimo
    }
    return v
  }

  async function fir(tenantId: string): Promise<string> {
    const sigla = partitaIvaUnica()
    const utente = await owner.user.create({
      data: {
        tenantId,
        keycloakId: `kc-k3-${sigla}`,
        fiscalCode: `K3U${sigla}`.slice(0, 16),
        firstName: 'Prova',
        lastName: 'Continuita',
        email: `k3-${sigla}@example.test`,
        role: 'OPERATOR',
      },
    })
    const f = FIR.create({
      produttoreId: REG,
      rifiuto: { cerCode: '150101', quantita: 100 },
      trasportatoreId: REG,
      destinatarioId: REG,
      tenantId,
      creatoDaUserId: utente.id,
    } as any)
    await new FIRPrismaRepository(owner as any, owner as any).save(f)
    return f.id
  }

  beforeAll(async () => {
    app = creaPrismaServiceApplicativo()
    await app.onModuleInit()
  })

  afterAll(async () => {
    if (tenantCreati.length > 0) await cancellaAziendeDiProva(owner, tenantCreati)
    await app.onModuleDestroy()
    await sistema.$disconnect()
    await owner.$disconnect()
  })

  describe('modello e privilegi', () => {
    it('periodi e voci hanno RLS abilitata e forzata e le due policy standard', async () => {
      const r = await owner.$queryRaw<Array<{ relname: string; s: boolean; f: boolean }>>`
        SELECT relname, relrowsecurity AS s, relforcerowsecurity AS f FROM pg_class
        WHERE relkind = 'r' AND relnamespace = 'public'::regnamespace
          AND relname IN ('rentri_continuita_periodi','rentri_riallineamenti')`
      expect(r).toHaveLength(2)
      for (const x of r) expect([x.relname, x.s, x.f]).toEqual([x.relname, true, true])
      const policy = await owner.$queryRaw<Array<{ t: string; p: string }>>`
        SELECT tablename AS t, policyname AS p FROM pg_policies
        WHERE schemaname = 'public' AND tablename IN ('rentri_continuita_periodi','rentri_riallineamenti')
        ORDER BY 1, 2`
      expect(policy).toEqual([
        { t: 'rentri_continuita_periodi', p: 'isolamento_azienda' },
        { t: 'rentri_continuita_periodi', p: 'sola_lettura' },
        { t: 'rentri_riallineamenti', p: 'isolamento_azienda' },
        { t: 'rentri_riallineamenti', p: 'sola_lettura' },
      ])
    })

    it('lo storico dell ente e globale: nessun tenant_id, nessuna RLS', async () => {
      const col = await owner.$queryRaw<Array<{ n: bigint }>>`
        SELECT count(*) AS n FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'rentri_stato_ente_eventi' AND column_name = 'tenant_id'`
      expect(Number(col[0].n)).toBe(0)
      const rls = await owner.$queryRaw<Array<{ s: boolean }>>`
        SELECT relrowsecurity AS s FROM pg_class
        WHERE relname = 'rentri_stato_ente_eventi' AND relnamespace = 'public'::regnamespace`
      expect(rls).toEqual([{ s: false }])
    })

    it('privilegi: periodi e voci senza DELETE/TRUNCATE; storico solo SELECT all app, SELECT+INSERT al sistema', async () => {
      const priv = async (ruolo: string, tabella: string) => {
        const r = await owner.$queryRawUnsafe<Array<Record<string, boolean>>>(
          `SELECT has_table_privilege('${ruolo}','${tabella}','SELECT') AS s,
                  has_table_privilege('${ruolo}','${tabella}','INSERT') AS i,
                  has_table_privilege('${ruolo}','${tabella}','UPDATE') AS u,
                  has_table_privilege('${ruolo}','${tabella}','DELETE') AS d,
                  has_table_privilege('${ruolo}','${tabella}','TRUNCATE') AS t`
        )
        return r[0]
      }
      for (const ruolo of ['wasteflow_app', 'wasteflow_sistema'])
        for (const t of ['rentri_continuita_periodi', 'rentri_riallineamenti'])
          expect([ruolo, t, await priv(ruolo, t)]).toEqual([
            ruolo,
            t,
            { s: true, i: true, u: true, d: false, t: false },
          ])
      expect(await priv('wasteflow_app', 'rentri_stato_ente_eventi')).toEqual({
        s: true,
        i: false,
        u: false,
        d: false,
        t: false,
      })
      expect(await priv('wasteflow_sistema', 'rentri_stato_ente_eventi')).toEqual({
        s: true,
        i: true,
        u: false,
        d: false,
        t: false,
      })
      expect((await priv('wasteflow_lettura', 'rentri_stato_ente_eventi')).s).toBe(true)
    })

    it('la migration tocca solo `firs` fra le tabelle esistenti (e l enum delle notifiche)', () => {
      const dir = join(__dirname, '../../../../prisma/migrations')
      const sql = readFileSync(
        join(dir, '20261212100000_continuita_rentri', 'migration.sql'),
        'utf8'
      )
      const codice = sql
        .split('\n')
        .filter(r => !r.trim().startsWith('--'))
        .join('\n')
      const alterate = [...codice.matchAll(/ALTER TABLE\s+(?:ONLY\s+)?"?([a-z_]+)"?/gi)].map(
        m => m[1]
      )
      const nuove = [...codice.matchAll(/CREATE TABLE\s+"?([a-z_]+)"?/gi)].map(m => m[1])
      const esterne = [...new Set(alterate)].filter(t => !nuove.includes(t))
      expect(esterne).toEqual(['firs'])
      expect([...codice.matchAll(/ALTER TYPE\s+"?([a-z_]+)"?/gi)].map(m => m[1])).toEqual([
        'notification_type',
        'notification_type',
      ])
    })

    it('i valori dei cinque enum e dei due tipi di notifica sono quelli del piano (§6)', async () => {
      const valori = async (tipo: string) =>
        (
          await owner.$queryRawUnsafe<Array<{ e: string }>>(
            `SELECT e.enumlabel AS e FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid
             WHERE t.typname = '${tipo}' ORDER BY e.enumsortorder`
          )
        ).map(x => x.e)
      expect(await valori('rentri_servizio')).toEqual([...SERVIZI])
      expect(await valori('rentri_stato_ente')).toEqual([...STATI_ENTE])
      expect(await valori('rentri_fonte_stato_ente')).toEqual([...FONTI])
      expect(await valori('rentri_riallineamento_tipo')).toEqual([...TIPI])
      expect(await valori('rentri_riallineamento_stato')).toEqual([...STATI])
      const n = await valori('notification_type')
      expect(n).toEqual(
        expect.arrayContaining(['RENTRI_ENTE_NON_DISPONIBILE', 'RENTRI_CONTINUITA_RIALLINEAMENTO'])
      )
    })
  })

  describe('isolamento fra aziende (RLS)', () => {
    it('senza tenant e con un altro tenant: 0 righe su periodi e voci; con il proprio: le vede', async () => {
      const a = await azienda()
      const b = await azienda()
      const p = await apri(a)
      await voce(a, p.id)
      const conta = () =>
        Promise.all([app.db.rentriContinuitaPeriodo.count(), app.db.rentriRiallineamento.count()])
      expect(await nelTenant(a, conta)).toEqual([1, 1])
      expect(await nelTenant(b, conta)).toEqual([0, 0])
      const senza = await app.db.rentriContinuitaPeriodo.findMany({ where: { tenantId: a } })
      expect(senza).toHaveLength(0)
    })

    it('un periodo di un altro tenant non si scrive (WITH CHECK) e una voce non punta al periodo altrui (FK composta)', async () => {
      const a = await azienda()
      const b = await azienda()
      const pa = await apri(a)
      expect(
        await errore(
          nelTenant(b, () =>
            app.db.rentriContinuitaPeriodo.create({
              data: {
                tenantId: a,
                motivoApertura: 'x',
                statoEnteAllApertura: {},
              },
            })
          )
        )
      ).toMatch(/row-level security/i)
      expect(await errore(voce(b, pa.id))).toMatch(
        /rentri_riallineamenti_periodo_fkey|Foreign key/i
      )
    })
  })

  describe('periodi', () => {
    it('un secondo periodo aperto per la stessa azienda e respinto (23505); dopo la chiusura se ne apre un altro', async () => {
      const a = await azienda()
      const p1 = await apri(a)
      expect(await errore(apri(a))).toMatch(
        /rentri_continuita_periodi_aperto_key|Unique constraint/i
      )
      await owner.rentriContinuitaPeriodo.update({
        where: { id: p1.id },
        data: { chiusoIl: new Date(), motivoChiusura: 'ente tornato' },
      })
      await expect(apri(a)).resolves.toBeDefined()
      // un'altra azienda ha il suo periodo aperto indipendente
      await expect(apri(await azienda())).resolves.toBeDefined()
    })

    it('chiusura prima dell apertura respinta (CHECK); chiusura doppia o riscritta respinta', async () => {
      const a = await azienda()
      const p = await apri(a)
      expect(
        await errore(
          owner.rentriContinuitaPeriodo.update({
            where: { id: p.id },
            data: { chiusoIl: new Date(p.apertoIl.getTime() - 60_000) },
          })
        )
      ).toMatch(/check|chiuso_il/i)
      const chiuso = await owner.rentriContinuitaPeriodo.update({
        where: { id: p.id },
        data: { chiusoIl: new Date(), chiusoDa: randomUUID(), motivoChiusura: 'ok' },
      })
      expect(
        await errore(
          owner.rentriContinuitaPeriodo.update({
            where: { id: p.id },
            data: { chiusoIl: new Date(chiuso.chiusoIl!.getTime() + 1000) },
          })
        )
      ).toMatch(/chiusura/i)
      expect(
        await errore(
          owner.rentriContinuitaPeriodo.update({
            where: { id: p.id },
            data: { motivoChiusura: 'altro' },
          })
        )
      ).toMatch(/chiusura/i)
    })

    it('non nasce gia chiuso; i dati di apertura sono immutabili; l elenco completo si scrive una volta, solo dopo la chiusura', async () => {
      const a = await azienda()
      expect(await errore(apri(a, { chiusoIl: new Date() }))).toMatch(/nasce|chius/i)
      const p = await apri(a)
      for (const data of [
        { motivoApertura: 'diverso' },
        { apertoIl: new Date(p.apertoIl.getTime() + 1000) },
        { statoEnteAllApertura: { FORMULARI: 'OPERATIVO' } },
        { apertoDa: randomUUID() },
      ])
        expect(
          await errore(owner.rentriContinuitaPeriodo.update({ where: { id: p.id }, data }))
        ).toMatch(/immutabile|apertura/i)
      expect(
        await errore(
          owner.rentriContinuitaPeriodo.update({
            where: { id: p.id },
            data: { elencoCompletoIl: new Date() },
          })
        )
      ).toMatch(/elenco|chius/i)
      await owner.rentriContinuitaPeriodo.update({
        where: { id: p.id },
        data: { chiusoIl: new Date(), motivoChiusura: 'ok' },
      })
      await owner.rentriContinuitaPeriodo.update({
        where: { id: p.id },
        data: { elencoCompletoIl: new Date() },
      })
      expect(
        await errore(
          owner.rentriContinuitaPeriodo.update({
            where: { id: p.id },
            data: { elencoCompletoIl: new Date(Date.now() + 5000) },
          })
        )
      ).toMatch(/elenco/i)
    })

    it('il ruolo applicativo non cancella un periodo (privilegio)', async () => {
      const a = await azienda()
      const p = await apri(a)
      expect(
        await errore(
          nelTenant(a, () => app.db.rentriContinuitaPeriodo.deleteMany({ where: { id: p.id } }))
        )
      ).toMatch(/permission denied|privilegi|denied/i)
    })
  })

  describe('firs.continuita_periodo_id', () => {
    it('si scrive solo all emissione (DRAFT -> altro stato) e poi e immutabile', async () => {
      const a = await azienda()
      const p = await apri(a)
      const f = await fir(a)
      // su una bozza senza cambio di stato: respinto
      expect(
        await errore(
          owner.$executeRaw`UPDATE firs SET continuita_periodo_id = ${p.id}::uuid WHERE id = ${f}::uuid`
        )
      ).toMatch(/emissione|continuita/i)
      // all'emissione (stesso UPDATE): ammesso
      await owner.$executeRaw`UPDATE firs SET status = 'AWAITING_CARRIER', continuita_periodo_id = ${p.id}::uuid WHERE id = ${f}::uuid`
      const r = await owner.$queryRaw<Array<{ c: string }>>`
        SELECT continuita_periodo_id::text AS c FROM firs WHERE id = ${f}::uuid`
      expect(r[0].c).toBe(p.id)
      // poi immutabile: cambiare o azzerare e respinto
      const p2 = await owner.rentriContinuitaPeriodo.update({
        where: { id: p.id },
        data: { chiusoIl: new Date() },
      })
      const altro = await apri(a)
      expect(
        await errore(
          owner.$executeRaw`UPDATE firs SET continuita_periodo_id = ${altro.id}::uuid WHERE id = ${f}::uuid`
        )
      ).toMatch(/immutabile|continuita/i)
      expect(
        await errore(
          owner.$executeRaw`UPDATE firs SET continuita_periodo_id = NULL WHERE id = ${f}::uuid`
        )
      ).toMatch(/immutabile|continuita/i)
      expect(p2.id).toBe(p.id)
    })

    it('emissione anche da AWAITING_PRODUCER (bozza); DRAFT -> AWAITING_PRODUCER col periodo non e un emissione', async () => {
      const a = await azienda()
      const p = await apri(a)
      const f = await fir(a)
      expect(
        await errore(
          owner.$executeRaw`UPDATE firs SET status = 'AWAITING_PRODUCER', continuita_periodo_id = ${p.id}::uuid WHERE id = ${f}::uuid`
        )
      ).toMatch(/emissione|continuita/i)
      await owner.$executeRaw`UPDATE firs SET status = 'AWAITING_PRODUCER' WHERE id = ${f}::uuid`
      await owner.$executeRaw`UPDATE firs SET status = 'AWAITING_CARRIER', continuita_periodo_id = ${p.id}::uuid WHERE id = ${f}::uuid`
      const r = await owner.$queryRaw<Array<{ c: string }>>`
        SELECT continuita_periodo_id::text AS c FROM firs WHERE id = ${f}::uuid`
      expect(r[0].c).toBe(p.id)
      // da uno stato gia emesso: respinto
      const g = await fir(a)
      await owner.$executeRaw`UPDATE firs SET status = 'AWAITING_CARRIER' WHERE id = ${g}::uuid`
      expect(
        await errore(
          owner.$executeRaw`UPDATE firs SET status = 'COMPLETED', continuita_periodo_id = ${p.id}::uuid WHERE id = ${g}::uuid`
        )
      ).toMatch(/emissione|continuita/i)
    })

    it('un FIR annullato dalla bozza non prende il periodo; un FIR non nasce col periodo; il periodo e dello stesso tenant', async () => {
      const a = await azienda()
      const b = await azienda()
      const p = await apri(a)
      const f = await fir(a)
      expect(
        await errore(
          owner.$executeRaw`UPDATE firs SET status = 'CANCELLED', continuita_periodo_id = ${p.id}::uuid WHERE id = ${f}::uuid`
        )
      ).toMatch(/emissione|continuita/i)
      const fb = await fir(b)
      expect(
        await errore(
          owner.$executeRaw`UPDATE firs SET status = 'AWAITING_CARRIER', continuita_periodo_id = ${p.id}::uuid WHERE id = ${fb}::uuid`
        )
      ).toMatch(/firs_continuita_periodo_fkey|foreign key/i)
      const id = randomUUID()
      expect(
        await errore(
          owner.$executeRaw`
            INSERT INTO firs SELECT (jsonb_populate_record(NULL::firs, to_jsonb(f) ||
              jsonb_build_object('id', ${id}::text, 'fir_number', ${'K3-' + id.slice(0, 8)}::text,
                                 'continuita_periodo_id', ${p.id}::text))).*
            FROM firs f WHERE f.id = ${f}::uuid`
        )
      ).toMatch(/nasce|continuita/i)
    })
  })

  describe('voci di riallineamento', () => {
    it('stesso periodo rigenerato: respinto (23505) anche dopo FATTA; un altro tipo o un altro tenant no', async () => {
      const a = await azienda()
      const b = await azienda()
      const p = await apri(a)
      const pb = await apri(b)
      const oggetto = randomUUID()
      const v = await voce(a, p.id, { oggettoId: oggetto })
      expect(await errore(voce(a, p.id, { oggettoId: oggetto }))).toMatch(/Unique constraint/i)
      await owner.rentriRiallineamento.update({ where: { id: v.id }, data: { stato: 'FATTA' } })
      expect(await errore(voce(a, p.id, { oggettoId: oggetto }))).toMatch(/Unique constraint/i)
      await expect(
        voce(a, p.id, { oggettoId: oggetto, tipo: 'NUMERO_DA_ANNULLARE' })
      ).resolves.toBeDefined()
      await expect(voce(b, pb.id, { oggettoId: oggetto })).resolves.toBeDefined()
    })

    it('periodo successivo con la voce precedente chiusa: ammessa, per ognuno dei tre stati terminali', async () => {
      const a = await azienda()
      for (const terminale of ['FATTA', 'NON_DOVUTA', 'FATTA_ALTROVE'] as const) {
        const p1 = await apri(a)
        const oggetto = randomUUID()
        const v = await voce(a, p1.id, { oggettoId: oggetto })
        await owner.rentriRiallineamento.update({ where: { id: v.id }, data: { stato: terminale } })
        await owner.rentriContinuitaPeriodo.update({
          where: { id: p1.id },
          data: { chiusoIl: new Date(), motivoChiusura: 'ok' },
        })
        const p2 = await apri(a)
        await expect(voce(a, p2.id, { oggettoId: oggetto })).resolves.toBeDefined()
        await owner.rentriContinuitaPeriodo.update({
          where: { id: p2.id },
          data: { chiusoIl: new Date(), motivoChiusura: 'ok' },
        })
      }
    })

    it('mai due voci aperte sullo stesso oggetto, nemmeno in periodi diversi (23505); chiusa la prima, la seconda nasce', async () => {
      const a = await azienda()
      const p1 = await apri(a)
      const oggetto = randomUUID()
      const v1 = await voce(a, p1.id, { oggettoId: oggetto })
      await owner.rentriContinuitaPeriodo.update({
        where: { id: p1.id },
        data: { chiusoIl: new Date(), motivoChiusura: 'ok' },
      })
      const p2 = await apri(a)
      expect(await errore(voce(a, p2.id, { oggettoId: oggetto }))).toMatch(/Unique constraint/i)
      // anche una voce IN_ERRORE e aperta
      await owner.rentriRiallineamento.update({ where: { id: v1.id }, data: { stato: 'IN_CORSO' } })
      await owner.rentriRiallineamento.update({
        where: { id: v1.id },
        data: { stato: 'IN_ERRORE' },
      })
      expect(await errore(voce(a, p2.id, { oggettoId: oggetto }))).toMatch(/Unique constraint/i)
      await owner.rentriRiallineamento.update({
        where: { id: v1.id },
        data: { stato: 'NON_DOVUTA' },
      })
      await expect(voce(a, p2.id, { oggettoId: oggetto })).resolves.toBeDefined()
    })

    it('una voce di un altro tenant non si aggiorna dal ruolo applicativo (0 righe); il sistema aggiorna senza contesto', async () => {
      const a = await azienda()
      const b = await azienda()
      const p = await apri(a)
      const v = await voce(a, p.id)
      const r = await nelTenant(b, () =>
        app.db.rentriRiallineamento.updateMany({ where: { id: v.id }, data: { tentativi: 1 } })
      )
      expect(r.count).toBe(0)
      const s = await sistema.rentriRiallineamento.update({
        where: { id: v.id },
        data: { tentativi: 1 },
      })
      expect(s.tentativi).toBe(1)
    })

    it('nasce DA_FARE con zero tentativi', async () => {
      const a = await azienda()
      const p = await apri(a)
      expect(await errore(voce(a, p.id, { stato: 'FATTA' }))).toMatch(/nasce|DA_FARE/i)
    })

    it.each(TRANSIZIONI_AMMESSE.map(([da, a]) => [da, a] as const))(
      'transizione ammessa %s -> %s',
      async (da, a) => {
        const t = await azienda()
        const p = await apri(t)
        const v = await nuovaVoce(t, p.id, da)
        const dopo = await owner.rentriRiallineamento.update({
          where: { id: v.id },
          data: { stato: a },
        })
        expect(dopo.stato).toBe(a)
      }
    )

    it.each(VIETATE.map(([da, a]) => [da, a] as const))(
      'transizione vietata %s -> %s',
      async (da, a) => {
        const t = await azienda()
        const p = await apri(t)
        const v = await nuovaVoce(t, p.id, da)
        expect(
          await errore(
            owner.rentriRiallineamento.update({ where: { id: v.id }, data: { stato: a } })
          )
        ).toMatch(/transizione/i)
      }
    )

    it('FATTA -> DA_FARE, NON_DOVUTA -> IN_CORSO e FATTA_ALTROVE -> DA_FARE sono fra le vietate', () => {
      for (const [da, a] of [
        ['FATTA', 'DA_FARE'],
        ['NON_DOVUTA', 'IN_CORSO'],
        ['FATTA_ALTROVE', 'DA_FARE'],
        ['DA_FARE', 'IN_ERRORE'],
      ] as const)
        expect(VIETATE.some(([x, y]) => x === da && y === a)).toBe(true)
      expect(VIETATE.length).toBeGreaterThanOrEqual(4)
    })

    it('identita immutabile; una voce terminale non cambia piu nulla', async () => {
      const a = await azienda()
      const p = await apri(a)
      const v = await voce(a, p.id)
      for (const data of [
        { oggettoId: randomUUID() },
        { tipo: 'TRASMISSIONE_REGISTRO' },
        { oggettoTipo: 'ALTRO' },
      ])
        expect(
          await errore(
            owner.rentriRiallineamento.update({ where: { id: v.id }, data: data as never })
          )
        ).toMatch(/immutabile/i)
      await owner.rentriRiallineamento.update({
        where: { id: v.id },
        data: { stato: 'FATTA', chiusaDa: randomUUID() },
      })
      expect(
        await errore(
          owner.rentriRiallineamento.update({ where: { id: v.id }, data: { tentativi: 9 } })
        )
      ).toMatch(/terminale|transizione/i)
    })

    it('motivo_chiusura: si scrive nello stesso UPDATE della chiusura e poi e immutabile (K8a I7)', async () => {
      const a = await azienda()
      const p = await apri(a)
      const v = await voce(a, p.id)
      const chiusa = await owner.rentriRiallineamento.update({
        where: { id: v.id },
        data: { stato: 'NON_DOVUTA', chiusaDa: randomUUID(), motivoChiusura: 'fatto dal portale' },
      })
      expect(chiusa.motivoChiusura).toBe('fatto dal portale')
      expect(
        await errore(
          owner.rentriRiallineamento.update({
            where: { id: v.id },
            data: { motivoChiusura: 'altro' },
          })
        )
      ).toMatch(/terminale/i)
    })

    it('tentativi non negativi (CHECK)', async () => {
      const a = await azienda()
      const p = await apri(a)
      expect(await errore(voce(a, p.id, { tentativi: -1 }))).toMatch(/check|tentativi/i)
    })

    it('il ruolo applicativo scrive e aggiorna nel proprio tenant ma non cancella', async () => {
      const a = await azienda()
      const p = await apri(a)
      const v = await nelTenant(a, () =>
        app.db.rentriRiallineamento.create({
          data: {
            tenantId: a,
            periodoId: p.id,
            tipo: 'OPERAZIONE_SOSPESA',
            oggettoTipo: 'FIR',
            oggettoId: randomUUID(),
          },
        })
      )
      const dopo = await nelTenant(a, () =>
        app.db.rentriRiallineamento.update({ where: { id: v.id }, data: { stato: 'IN_CORSO' } })
      )
      expect(dopo.stato).toBe('IN_CORSO')
      expect(
        await errore(
          nelTenant(a, () => app.db.rentriRiallineamento.deleteMany({ where: { id: v.id } }))
        )
      ).toMatch(/permission denied|denied/i)
    })
  })

  describe('rentri_stato_ente_eventi', () => {
    const marcatore = () => `k3-${randomUUID()}`
    const evento = (messaggio: string, extra: Record<string, unknown> = {}) => ({
      servizio: 'FORMULARI',
      statoDa: 'OPERATIVO',
      statoA: 'NON_DISPONIBILE',
      fonte: 'PASSIVO',
      riepilogo: { esiti: 8, quota: 0.75, aziende: 2 },
      messaggioEnte: messaggio,
      ...extra,
    })

    it('il sistema inserisce; l app no; nessuno aggiorna o cancella, nemmeno il proprietario', async () => {
      const m = marcatore()
      const e = await sistema.rentriStatoEnteEvento.create({ data: evento(m) as never })
      expect(e.servizio).toBe('FORMULARI')
      expect(
        await errore(app.db.rentriStatoEnteEvento.create({ data: evento(marcatore()) as never }))
      ).toMatch(/permission denied|denied/i)
      expect((await app.db.rentriStatoEnteEvento.findMany({ where: { id: e.id } })).length).toBe(1)
      for (const client of [owner, sistema])
        expect(
          await errore(
            client.rentriStatoEnteEvento.update({
              where: { id: e.id },
              data: { messaggioEnte: 'x' },
            })
          )
        ).toMatch(/solo inserimento|permission denied/i)
      expect(
        await errore(
          owner.rentriStatoEnteEvento.update({ where: { id: e.id }, data: { fonte: 'SONDA' } })
        )
      ).toMatch(/solo inserimento/i)
      expect(await errore(owner.rentriStatoEnteEvento.delete({ where: { id: e.id } }))).toMatch(
        /solo inserimento/i
      )
      expect(await errore(owner.$executeRawUnsafe('TRUNCATE rentri_stato_ente_eventi'))).toMatch(
        /non si svuota/i
      )
    })

    it('stato_da diverso da stato_a; dichiarato_da solo (e sempre) per la DICHIARAZIONE', async () => {
      expect(
        await errore(
          owner.rentriStatoEnteEvento.create({
            data: evento(marcatore(), { statoDa: 'LENTO', statoA: 'LENTO' }) as never,
          })
        )
      ).toMatch(/check|stato/i)
      expect(
        await errore(
          owner.rentriStatoEnteEvento.create({
            data: evento(marcatore(), { dichiaratoDa: randomUUID() }) as never,
          })
        )
      ).toMatch(/check|dichiarato/i)
      expect(
        await errore(
          owner.rentriStatoEnteEvento.create({
            data: evento(marcatore(), { fonte: 'DICHIARAZIONE' }) as never,
          })
        )
      ).toMatch(/check|dichiarato/i)
      await expect(
        owner.rentriStatoEnteEvento.create({
          data: evento(marcatore(), {
            fonte: 'DICHIARAZIONE',
            dichiaratoDa: randomUUID(),
          }) as never,
        })
      ).resolves.toBeDefined()
    })

    it('ammette ogni coppia di stati diversi, anche SCONOSCIUTO -> NON_DISPONIBILE', async () => {
      await expect(
        owner.rentriStatoEnteEvento.create({
          data: evento(marcatore(), { statoDa: 'SCONOSCIUTO', statoA: 'NON_DISPONIBILE' }) as never,
        })
      ).resolves.toBeDefined()
    })

    it('il riepilogo non contiene id di azienda: e un oggetto e non un array', async () => {
      expect(
        await errore(
          owner.$executeRawUnsafe(
            `INSERT INTO rentri_stato_ente_eventi (servizio, stato_da, stato_a, fonte, riepilogo)
             VALUES ('FORMULARI','OPERATIVO','LENTO','PASSIVO','[1,2]'::jsonb)`
          )
        )
      ).toMatch(/check|riepilogo/i)
    })
  })

  describe('rentri_numeri_vidimati: un solo numero USATO per FIR (K2, M3)', () => {
    let prog = 0
    const numero = (tenantId: string, stato: 'DISPONIBILE' | 'USATO', firId: string | null) =>
      owner.rentriNumeroVidimato.create({
        data: {
          tenantId,
          numIscrSito: 'SITO-1',
          codiceBlocco: `BLK-${randomUUID().slice(0, 8)}`,
          progressivo: ++prog,
          numeroFir: `NUM-${randomUUID()}`,
          qrCodeBytes: 'QR',
          stato,
          firId,
          dataVidimazione: new Date(),
        },
      })

    it('un secondo numero USATO sullo stesso FIR e respinto (23505); due FIR diversi sono ammessi', async () => {
      const a = await azienda()
      const f1 = await fir(a)
      const f2 = await fir(a)
      await numero(a, 'USATO', f1)
      expect(await errore(numero(a, 'USATO', f1))).toMatch(/Unique constraint/i)
      await expect(numero(a, 'USATO', f2)).resolves.toBeDefined()
    })

    it('i numeri DISPONIBILI senza fir_id non sono toccati: se ne possono avere quanti si vuole', async () => {
      const a = await azienda()
      await expect(numero(a, 'DISPONIBILE', null)).resolves.toBeDefined()
      await expect(numero(a, 'DISPONIBILE', null)).resolves.toBeDefined()
      await expect(numero(a, 'DISPONIBILE', null)).resolves.toBeDefined()
    })
  })

  describe('catalogo', () => {
    it('periodi e voci sono nel catalogo RLS (tabelle con tenant_id), lo storico no', async () => {
      const r = await owner.$queryRaw<Array<{ t: string }>>`
        SELECT table_name AS t FROM information_schema.columns
        WHERE table_schema = 'public' AND column_name = 'tenant_id'
          AND table_name IN ('rentri_continuita_periodi','rentri_riallineamenti','rentri_stato_ente_eventi')
        ORDER BY 1`
      expect(r.map(x => x.t)).toEqual(['rentri_continuita_periodi', 'rentri_riallineamenti'])
    })
  })
})
