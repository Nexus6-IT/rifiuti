/**
 * Schema della conservazione a norma (piano H, pezzo C1, migration `20261208100000`) contro un Postgres
 * reale. Il proprietario (superuser) prova trigger e CHECK, che valgono anche per lui; `wasteflow_app`
 * (RLS ENABLE+FORCE, dentro il `TenantContext`) prova isolamento e privilegi. Dati sintetici.
 */
import { PrismaClient } from '@prisma/client'
import { urlComeRuolo } from '../../infrastructure/database/client-come-ruolo'

const urlProprietario =
  process.env.DATABASE_URL ??
  'postgresql://wasteflow:wasteflow_ci@127.0.0.1:55438/wasteflow_ci?schema=public'
process.env.DATABASE_URL = urlComeRuolo(
  'wasteflow_app',
  process.env.DB_APP_PASSWORD ?? 'wasteflow_app_dev',
  urlProprietario
)

import { createHash, randomUUID } from 'crypto'
import { readFileSync } from 'fs'
import { join } from 'path'
import { TenantContext } from '../../core/context/tenant-context'
import {
  PrismaService,
  creaPrismaServiceApplicativo,
} from '../../infrastructure/persistence/prisma.service'
import { partitaIvaUnica } from '../../test-support/anagrafiche-di-test'
import { cancellaAziendeDiProva } from '../../test-support/cancella-azienda-di-prova'
import {
  AMBIENTI_CONSERVAZIONE,
  CODICI_CONSERVATORE,
  STATI_PACCHETTO,
  STATI_TERMINALI,
  TIPI_DOCUMENTO_CONSERVAZIONE,
  TIPI_EVENTO_PACCHETTO,
  type StatoPacchetto,
} from '../../domain/conservazione/codici'

const TABELLE_NUOVE = [
  'configurazioni_conservazione',
  'pacchetti_conservazione',
  'documenti_pacchetto_conservazione',
  'eventi_pacchetto_conservazione',
] as const

/**
 * Coppie di stato ammesse (piano §4.4, diagramma). E' la stessa tabella del trigger SQL e della funzione
 * `transizioneAmmessa` del dominio (C2): il trigger non puo' importare TypeScript, quindi l'elenco e' copiato.
 */
const TRANSIZIONI_AMMESSE: ReadonlyArray<readonly [StatoPacchetto, StatoPacchetto]> = [
  ['DA_VERSARE', 'IN_VERSAMENTO'],
  ['IN_VERSAMENTO', 'VERSATO'],
  ['IN_VERSAMENTO', 'DA_VERSARE'],
  ['IN_VERSAMENTO', 'ERRORE_VERSAMENTO'],
  ['IN_VERSAMENTO', 'RIFIUTATO'],
  ['IN_VERSAMENTO', 'INCERTO'],
  ['INCERTO', 'VERSATO'],
  ['INCERTO', 'DA_VERSARE'],
  ['VERSATO', 'CONSERVATO'],
  ['VERSATO', 'RIFIUTATO'],
]

const TRANSIZIONI_VIETATE = STATI_PACCHETTO.flatMap(da =>
  STATI_PACCHETTO.filter(a => a !== da).map(a => [da, a] as const)
).filter(([da, a]) => !TRANSIZIONI_AMMESSE.some(([x, y]) => x === da && y === a))

describe('Conservazione, schema — Postgres reale', () => {
  const owner = new PrismaClient({ datasourceUrl: urlProprietario })
  let app: PrismaService
  const tenantCreati: string[] = []
  const sha = (b: Buffer | string) => createHash('sha256').update(b).digest('hex')

  const nelTenant = <R>(tenantId: string, fn: () => Promise<R>) =>
    TenantContext.run({ tenantId }, async () => await fn())

  async function azienda(): Promise<string> {
    const t = await owner.tenant.create({
      data: { partitaIva: partitaIvaUnica(), ragioneSociale: 'Conservazione SRL', country: 'IT' },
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

  /** Dati di un pacchetto valido nello stato dato (soddisfa i CHECK di quello stato). */
  function datiPacchetto(
    tenantId: string,
    stato: StatoPacchetto = 'DA_VERSARE',
    extra: Record<string, unknown> = {}
  ) {
    const indice = Buffer.from(`<indice>${randomUUID()}</indice>`)
    const rapporto = Buffer.from('<rapporto/>')
    const base: Record<string, unknown> = {
      tenantId,
      tipoDocumento: 'REGISTRO',
      chiaveNaturale: `REGISTRO:${randomUUID()}`,
      versione: 1,
      conservatore: 'fake',
      ambiente: 'TEST',
      idArchivio: 'ARCHIVIO-1',
      periodoDa: new Date('2026-01-01'),
      periodoA: new Date('2026-01-31'),
      indice,
      indiceSha256: sha(indice),
      numeroDocumenti: 1,
      dimensioneByte: BigInt(123),
      stato,
    }
    if (stato === 'VERSATO' || stato === 'CONSERVATO') base.idVersamento = 'VERS-1'
    if (stato === 'CONSERVATO') {
      base.rapporto = rapporto
      base.rapportoSha256 = sha(rapporto)
    }
    if (stato === 'RIFIUTATO' || stato === 'ERRORE_VERSAMENTO') base.ultimoErroreCodice = 'E_PROVA'
    return { ...base, ...extra } as Parameters<
      typeof owner.pacchettoConservazione.create
    >[0]['data']
  }

  const nuovoPacchetto = (
    tenantId: string,
    stato: StatoPacchetto = 'DA_VERSARE',
    extra: Record<string, unknown> = {}
  ) => owner.pacchettoConservazione.create({ data: datiPacchetto(tenantId, stato, extra) })

  /** UPDATE della sola colonna `stato` con quanto richiesto dai CHECK dello stato di arrivo. */
  function aggiornaStato(id: string, a: StatoPacchetto) {
    return owner.$executeRawUnsafe(
      `UPDATE pacchetti_conservazione SET
         stato = $2::stato_pacchetto_conservazione,
         id_versamento = CASE WHEN $2 IN ('VERSATO','CONSERVATO') THEN COALESCE(id_versamento, 'VERS-1') ELSE id_versamento END,
         rapporto = CASE WHEN $2 = 'CONSERVATO' THEN COALESCE(rapporto, '\\x41'::bytea) ELSE rapporto END,
         rapporto_sha256 = CASE WHEN $2 = 'CONSERVATO'
           THEN COALESCE(rapporto_sha256, encode(sha256('\\x41'::bytea), 'hex')) ELSE rapporto_sha256 END,
         ultimo_errore_codice = CASE WHEN $2 IN ('RIFIUTATO','ERRORE_VERSAMENTO')
           THEN COALESCE(ultimo_errore_codice, 'E_PROVA') ELSE ultimo_errore_codice END
       WHERE id = $1::uuid`,
      id,
      a
    )
  }

  function documento(tenantId: string, pacchettoId: string, extra: Record<string, unknown> = {}) {
    return {
      tenantId,
      pacchettoId,
      ordine: 1,
      nomeFile: 'registro.xml',
      tipoMime: 'application/xml',
      sha256: sha('contenuto'),
      dimensione: BigInt(9),
      metadati: { anno: 2026 },
      sorgenteTabella: 'esportazioni_registro_rentri',
      sorgenteId: randomUUID(),
      ...extra,
    } as Parameters<typeof owner.documentoPacchettoConservazione.create>[0]['data']
  }

  function evento(tenantId: string, pacchettoId: string, extra: Record<string, unknown> = {}) {
    return { tenantId, pacchettoId, tipo: 'CREATO', statoA: 'DA_VERSARE', ...extra } as Parameters<
      typeof owner.eventoPacchettoConservazione.create
    >[0]['data']
  }

  function configurazione(tenantId: string, extra: Record<string, unknown> = {}) {
    return {
      tenantId,
      conservatore: 'fake',
      ambiente: 'TEST',
      credenzialiCifrate: 'iv:tag:ct',
      idArchivio: 'ARCHIVIO-1',
      ...extra,
    } as Parameters<typeof owner.configurazioneConservazione.create>[0]['data']
  }

  beforeAll(async () => {
    app = creaPrismaServiceApplicativo()
    await app.onModuleInit()
  })

  afterAll(async () => {
    if (tenantCreati.length > 0) await cancellaAziendeDiProva(owner, tenantCreati)
    await app.onModuleDestroy()
    await owner.$disconnect()
  })

  describe('modello e privilegi', () => {
    it('le quattro tabelle hanno RLS abilitata e forzata e le due policy standard', async () => {
      const r = await owner.$queryRaw<Array<{ relname: string; s: boolean; f: boolean }>>`
        SELECT relname, relrowsecurity AS s, relforcerowsecurity AS f FROM pg_class
        WHERE relkind = 'r' AND relnamespace = 'public'::regnamespace
          AND relname IN ('configurazioni_conservazione','pacchetti_conservazione',
                          'documenti_pacchetto_conservazione','eventi_pacchetto_conservazione')`
      expect(r).toHaveLength(4)
      for (const x of r) expect([x.relname, x.s, x.f]).toEqual([x.relname, true, true])
      const policy = await owner.$queryRaw<Array<{ t: string; p: string }>>`
        SELECT tablename AS t, policyname AS p FROM pg_policies
        WHERE schemaname = 'public' AND tablename = ANY (${[...TABELLE_NUOVE]}::text[])
        ORDER BY 1, 2`
      expect(policy).toHaveLength(8)
      for (const t of TABELLE_NUOVE)
        expect(policy.filter(x => x.t === t).map(x => x.p)).toEqual([
          'isolamento_azienda',
          'sola_lettura',
        ])
    })

    it('privilegi del ruolo applicativo: pacchetti senza DELETE/TRUNCATE, documenti ed eventi solo SELECT e INSERT', async () => {
      const attesi: Record<string, string[]> = {
        configurazioni_conservazione: ['SELECT', 'INSERT', 'UPDATE', 'DELETE'],
        pacchetti_conservazione: ['SELECT', 'INSERT', 'UPDATE'],
        documenti_pacchetto_conservazione: ['SELECT', 'INSERT'],
        eventi_pacchetto_conservazione: ['SELECT', 'INSERT'],
      }
      for (const ruolo of ['wasteflow_app', 'wasteflow_sistema']) {
        for (const t of TABELLE_NUOVE) {
          for (const p of ['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) {
            const [r] = await owner.$queryRawUnsafe<Array<{ ok: boolean }>>(
              `SELECT has_table_privilege('${ruolo}', '${t}', '${p}') AS ok`
            )
            expect([ruolo, t, p, r.ok]).toEqual([ruolo, t, p, attesi[t].includes(p)])
          }
        }
      }
    })

    it('la migration crea solo le quattro tabelle e due enum e non modifica nessuna tabella esistente', () => {
      const sql = readFileSync(
        join(
          __dirname,
          '../../../prisma/migrations/20261208100000_conservazione_pacchetti/migration.sql'
        ),
        'utf8'
      )
        .split('\n')
        .filter(r => !r.trimStart().startsWith('--'))
        .join('\n')
      const creati = [...sql.matchAll(/CREATE TABLE "([a-z_]+)"/g)].map(m => m[1]).sort()
      expect(creati).toEqual([...TABELLE_NUOVE].sort())
      const alterati = new Set([...sql.matchAll(/ALTER TABLE "([a-z_]+)"/g)].map(m => m[1]))
      for (const t of alterati) expect(TABELLE_NUOVE as readonly string[]).toContain(t)
      const enumCreati = [...sql.matchAll(/CREATE TYPE "([a-z_]+)"/g)].map(m => m[1]).sort()
      expect(enumCreati).toEqual(['stato_pacchetto_conservazione', 'tipo_documento_conservazione'])
      // Niente di distruttivo ne' di riscrittura dei dati esistenti.
      expect(sql).not.toMatch(/\bDROP\s+(TABLE|COLUMN|TYPE|INDEX|CONSTRAINT)\b/i)
      expect(sql).not.toMatch(/^\s*(UPDATE|DELETE FROM|INSERT INTO|TRUNCATE)\b/im)
      // Gli indici nuovi stanno solo sulle tabelle nuove.
      for (const m of sql.matchAll(/CREATE (?:UNIQUE )?INDEX "[a-z_0-9]+"\s+ON "([a-z_]+)"/g))
        expect(TABELLE_NUOVE as readonly string[]).toContain(m[1])
    })

    it('gli enum e i CHECK del database coincidono con i codici del dominio (C0)', async () => {
      const enumDi = async (nome: string) =>
        (
          await owner.$queryRawUnsafe<Array<{ v: string }>>(
            `SELECT e.enumlabel AS v FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid
             WHERE t.typname = '${nome}' ORDER BY e.enumsortorder`
          )
        ).map(x => x.v)
      expect(await enumDi('stato_pacchetto_conservazione')).toEqual([...STATI_PACCHETTO])
      expect(await enumDi('tipo_documento_conservazione')).toEqual([
        ...TIPI_DOCUMENTO_CONSERVAZIONE,
      ])

      const t = await azienda()
      // Ogni codice di dominio e' accettato...
      for (const c of CODICI_CONSERVATORE)
        for (const a of AMBIENTI_CONSERVAZIONE) {
          const p = await nuovoPacchetto(t, 'DA_VERSARE', { conservatore: c, ambiente: a })
          for (const tipo of TIPI_EVENTO_PACCHETTO)
            await owner.eventoPacchettoConservazione.create({
              data: evento(t, p.id, { tipo }),
            })
        }
      // ...e uno estraneo no.
      const p = await nuovoPacchetto(t)
      expect(
        await errore(
          owner.eventoPacchettoConservazione.create({ data: evento(t, p.id, { tipo: 'ALTRO' }) })
        )
      ).toMatch(/eventi_pacchetto_conservazione_tipo_check/)
      expect(await errore(nuovoPacchetto(t, 'DA_VERSARE', { conservatore: 'altro' }))).toMatch(
        /pacchetti_conservazione_conservatore_check/
      )
      expect(await errore(nuovoPacchetto(t, 'DA_VERSARE', { ambiente: 'COLLAUDO' }))).toMatch(
        /pacchetti_conservazione_ambiente_check/
      )
    })
  })

  describe('RLS (wasteflow_app)', () => {
    it('senza azienda o con un altra azienda: zero righe su tutte e quattro; con la propria: le vede', async () => {
      const a = await azienda()
      const b = await azienda()
      await owner.configurazioneConservazione.create({ data: configurazione(a) })
      const p = await nuovoPacchetto(a)
      await owner.documentoPacchettoConservazione.create({ data: documento(a, p.id) })
      await owner.eventoPacchettoConservazione.create({ data: evento(a, p.id) })

      const conta = () =>
        Promise.all([
          app.db.configurazioneConservazione.count({ where: { tenantId: a } }),
          app.db.pacchettoConservazione.count({ where: { tenantId: a } }),
          app.db.documentoPacchettoConservazione.count({ where: { tenantId: a } }),
          app.db.eventoPacchettoConservazione.count({ where: { tenantId: a } }),
        ])
      // Senza contesto la RLS nega tutto (filtro esplicito sull'azienda A, per escludere l'iniezione dell'estensione).
      expect(await conta()).toEqual([0, 0, 0, 0])
      expect(await nelTenant(b, conta)).toEqual([0, 0, 0, 0])
      expect(await nelTenant(a, conta)).toEqual([1, 1, 1, 1])
    })

    it('un altra azienda non scrive righe a nome di A (WITH CHECK) ne cita il suo pacchetto (FK composta)', async () => {
      const a = await azienda()
      const b = await azienda()
      const pA = await nuovoPacchetto(a)
      expect(
        await errore(
          nelTenant(b, () =>
            app.db.pacchettoConservazione.create({ data: datiPacchetto(a, 'DA_VERSARE') })
          )
        )
      ).toMatch(/row-level security|violates/)
      expect(
        await errore(
          nelTenant(b, () => app.db.eventoPacchettoConservazione.create({ data: evento(b, pA.id) }))
        )
      ).toMatch(/Foreign key|pacchetto_fkey/)
    })

    it('il ruolo applicativo lavora nel proprio tenant: crea, aggiorna lo stato, non cancella', async () => {
      const t = await azienda()
      const p = await nelTenant(t, () =>
        app.db.pacchettoConservazione.create({ data: datiPacchetto(t) })
      )
      const u = await nelTenant(t, () =>
        app.db.pacchettoConservazione.update({
          where: { id: p.id },
          data: { stato: 'IN_VERSAMENTO', prenotatoIl: new Date() },
        })
      )
      expect(u.stato).toBe('IN_VERSAMENTO')
      expect(
        await errore(
          nelTenant(t, () => app.db.pacchettoConservazione.delete({ where: { id: p.id } }))
        )
      ).toMatch(/permission denied/)
      expect(
        await errore(
          nelTenant(t, () =>
            app.db.documentoPacchettoConservazione.updateMany({ data: { ordine: 2 } })
          )
        )
      ).toMatch(/permission denied/)
      expect(
        await errore(nelTenant(t, () => app.db.eventoPacchettoConservazione.deleteMany({})))
      ).toMatch(/permission denied/)
    })
  })

  describe('configurazione', () => {
    it('una sola per azienda; il valore predefinito di versamento_attivo e false', async () => {
      const t = await azienda()
      const c = await nelTenant(t, () =>
        app.db.configurazioneConservazione.create({ data: configurazione(t) })
      )
      expect(c.versamentoAttivo).toBe(false)
      expect(c.tipiAttivi).toEqual([])
      expect(c.classiDocumentali).toEqual({})
      expect(c.onboarding).toEqual({})
      expect(
        await errore(
          nelTenant(t, () => app.db.configurazioneConservazione.create({ data: configurazione(t) }))
        )
      ).toMatch(/Unique|tenant_id/)
    })

    it('CHECK: versamento attivo richiede la verifica; tipi attivi solo REGISTRO/FIR/FATTURA; elenchi chiusi', async () => {
      const t = await azienda()
      expect(
        await errore(
          owner.configurazioneConservazione.create({
            data: configurazione(t, { versamentoAttivo: true }),
          })
        )
      ).toMatch(/versamento_verificato_check/)
      expect(
        await errore(
          owner.configurazioneConservazione.create({
            data: configurazione(t, { tipiAttivi: ['REGISTRO', 'XYZ'] }),
          })
        )
      ).toMatch(/tipi_attivi_check/)
      expect(
        await errore(
          owner.configurazioneConservazione.create({
            data: configurazione(t, { conservatore: 'altro' }),
          })
        )
      ).toMatch(/conservatore_check/)
      expect(
        await errore(
          owner.configurazioneConservazione.create({
            data: configurazione(t, { ambiente: 'COLLAUDO' }),
          })
        )
      ).toMatch(/ambiente_check/)
      expect(
        await errore(
          owner.configurazioneConservazione.create({
            data: configurazione(t, { credenzialiCifrate: '' }),
          })
        )
      ).toMatch(/credenziali_check/)
      // Con la verifica e un sottoinsieme valido passa.
      const ok = await owner.configurazioneConservazione.create({
        data: configurazione(t, {
          versamentoAttivo: true,
          verificataIl: new Date(),
          tipiAttivi: ['REGISTRO', 'FIR', 'FATTURA'],
          dataInizio: new Date('2026-01-01'),
        }),
      })
      expect(ok.versamentoAttivo).toBe(true)
    })
  })

  describe('pacchetti: chiave, versione, pacchetto vivo', () => {
    it('un secondo pacchetto vivo per la stessa chiave e 23505', async () => {
      const t = await azienda()
      const p = await nuovoPacchetto(t)
      expect(
        await errore(
          nuovoPacchetto(t, 'DA_VERSARE', { chiaveNaturale: p.chiaveNaturale, versione: 2 })
        )
      ).toMatch(/pacchetti_conservazione_chiave_viva_key|Unique/)
      // Stessa versione: anche l'unico completo scatta (23505 in ogni caso).
      expect(
        await errore(nuovoPacchetto(t, 'DA_VERSARE', { chiaveNaturale: p.chiaveNaturale }))
      ).toMatch(/Unique/)
    })

    it('un RIFIUTATO piu uno nuovo con versione + 1 e ammesso; lo stesso per ERRORE_VERSAMENTO', async () => {
      const t = await azienda()
      for (const stato of ['RIFIUTATO', 'ERRORE_VERSAMENTO'] as const) {
        const v1 = await nuovoPacchetto(t, stato)
        const v2 = await nuovoPacchetto(t, 'DA_VERSARE', {
          chiaveNaturale: v1.chiaveNaturale,
          versione: 2,
          sostituisceId: v1.id,
        })
        expect(v2.sostituisceId).toBe(v1.id)
      }
    })

    it('un CONSERVATO piu uno nuovo con la stessa chiave e 23505 (resta vivo, non si riversa)', async () => {
      const t = await azienda()
      const c = await nuovoPacchetto(t, 'CONSERVATO')
      expect(
        await errore(
          nuovoPacchetto(t, 'DA_VERSARE', { chiaveNaturale: c.chiaveNaturale, versione: 2 })
        )
      ).toMatch(/Unique|chiave_viva_key/)
    })

    it('chi sostituisce: stessa chiave, versione maggiore, predecessore RIFIUTATO o in errore, una sola volta', async () => {
      const t = await azienda()
      const conservato = await nuovoPacchetto(t, 'CONSERVATO')
      const rifiutato = await nuovoPacchetto(t, 'RIFIUTATO')
      // Predecessore CONSERVATO: no.
      expect(
        await errore(
          nuovoPacchetto(t, 'DA_VERSARE', {
            chiaveNaturale: conservato.chiaveNaturale,
            versione: 2,
            sostituisceId: conservato.id,
          })
        )
      ).toMatch(/solo un pacchetto RIFIUTATO/)
      // Altra chiave: no.
      expect(
        await errore(nuovoPacchetto(t, 'DA_VERSARE', { versione: 2, sostituisceId: rifiutato.id }))
      ).toMatch(/un'altra chiave|un''altra chiave|altra chiave/)
      // Versione non maggiore: no.
      expect(
        await errore(
          nuovoPacchetto(t, 'DA_VERSARE', {
            chiaveNaturale: rifiutato.chiaveNaturale,
            versione: 1,
            sostituisceId: rifiutato.id,
          })
        )
      ).toMatch(/pacchetti_conservazione_sostituisce_check|versione deve superare/)
      // Una sostituzione valida, poi una seconda sullo stesso predecessore: no (la catena non si biforca).
      await nuovoPacchetto(t, 'ERRORE_VERSAMENTO', {
        chiaveNaturale: rifiutato.chiaveNaturale,
        versione: 2,
        sostituisceId: rifiutato.id,
      })
      expect(
        await errore(
          nuovoPacchetto(t, 'DA_VERSARE', {
            chiaveNaturale: rifiutato.chiaveNaturale,
            versione: 3,
            sostituisceId: rifiutato.id,
          })
        )
      ).toMatch(/Unique|sostituisce_key/)
    })

    it('un pacchetto non sostituisce quello di un altra azienda (FK composta)', async () => {
      const a = await azienda()
      const b = await azienda()
      const pA = await nuovoPacchetto(a, 'RIFIUTATO')
      expect(
        await errore(
          nuovoPacchetto(b, 'DA_VERSARE', {
            chiaveNaturale: pA.chiaveNaturale,
            versione: 2,
            sostituisceId: pA.id,
          })
        )
      ).toMatch(/Foreign key|sostituisce_fkey/)
    })
  })

  describe('pacchetti: transizioni di stato', () => {
    it.each(TRANSIZIONI_AMMESSE.map(([da, a]) => [da, a]))('ammessa: %s -> %s', async (da, a) => {
      const t = await azienda()
      const p = await nuovoPacchetto(t, da as StatoPacchetto)
      await aggiornaStato(p.id, a as StatoPacchetto)
      const r = await owner.pacchettoConservazione.findUniqueOrThrow({ where: { id: p.id } })
      expect(r.stato).toBe(a)
    })

    it('le transizioni vietate sono tutte le altre coppie (32) e ognuna e respinta', async () => {
      expect(TRANSIZIONI_VIETATE).toHaveLength(32)
      const t = await azienda()
      for (const [da, a] of TRANSIZIONI_VIETATE) {
        const p = await nuovoPacchetto(t, da)
        expect([da, a, await errore(aggiornaStato(p.id, a))]).toEqual([
          da,
          a,
          expect.stringMatching(/transizione di stato non ammessa/),
        ])
        const r = await owner.pacchettoConservazione.findUniqueOrThrow({ where: { id: p.id } })
        expect(r.stato).toBe(da)
      }
    })

    it('le cinque coppie del piano sono fra le vietate', () => {
      for (const [da, a] of [
        ['CONSERVATO', 'DA_VERSARE'],
        ['DA_VERSARE', 'VERSATO'],
        ['RIFIUTATO', 'DA_VERSARE'],
        ['VERSATO', 'IN_VERSAMENTO'],
        ['ERRORE_VERSAMENTO', 'VERSATO'],
      ] as const)
        expect(TRANSIZIONI_VIETATE.some(([x, y]) => x === da && y === a)).toBe(true)
    })

    it('dagli stati terminali non si esce verso nessun altro stato', () => {
      for (const da of STATI_TERMINALI)
        expect(TRANSIZIONI_AMMESSE.filter(([x]) => x === da)).toEqual([])
    })

    it('uno stato terminale non cambia nemmeno id del versamento, errore o tentativi', async () => {
      const t = await azienda()
      const p = await nuovoPacchetto(t, 'RIFIUTATO')
      expect(
        await errore(
          owner.pacchettoConservazione.update({
            where: { id: p.id },
            data: { ultimoErroreCodice: 'ALTRO' },
          })
        )
      ).toMatch(/stato terminale/)
      expect(
        await errore(
          owner.pacchettoConservazione.update({ where: { id: p.id }, data: { tentativi: 9 } })
        )
      ).toMatch(/stato terminale/)
    })
  })

  describe('pacchetti: immutabilita', () => {
    it.each([
      ['indice', { indice: Buffer.from('altro') }],
      ['indiceSha256', { indiceSha256: sha('altro') }],
      ['chiaveNaturale', { chiaveNaturale: 'REGISTRO:altra' }],
      ['versione', { versione: 7 }],
      ['tipoDocumento', { tipoDocumento: 'FIR' }],
      ['sostituisceId', { sostituisceId: randomUUID() }],
      ['conservatore', { conservatore: 'aruba' }],
      ['idArchivio', { idArchivio: 'ALTRO' }],
      ['periodoA', { periodoA: new Date('2026-02-28') }],
      ['numeroDocumenti', { numeroDocumenti: 2 }],
    ])('%s non si modifica', async (_nome, data) => {
      const t = await azienda()
      const p = await nuovoPacchetto(t)
      expect(
        await errore(
          owner.pacchettoConservazione.update({
            where: { id: p.id },
            data: data as Record<string, unknown>,
          })
        )
      ).toMatch(/immutabile/)
    })

    it('id del versamento e rapporto si scrivono una volta sola', async () => {
      const t = await azienda()
      const c = await nuovoPacchetto(t, 'CONSERVATO')
      const altro = Buffer.from('<altro/>')
      expect(
        await errore(
          owner.pacchettoConservazione.update({
            where: { id: c.id },
            data: { rapporto: altro, rapportoSha256: sha(altro) },
          })
        )
      ).toMatch(/una volta sola/)
      expect(
        await errore(
          owner.pacchettoConservazione.update({
            where: { id: c.id },
            data: { idVersamento: 'ALTRO' },
          })
        )
      ).toMatch(/una volta sola/)

      // La prima scrittura (da NULL) invece passa, anche nei campi accessori del rapporto.
      const v = await nuovoPacchetto(t, 'VERSATO')
      const rapporto = Buffer.from('<rapporto/>')
      await owner.pacchettoConservazione.update({
        where: { id: v.id },
        data: {
          rapporto,
          rapportoSha256: sha(rapporto),
          rapportoTipoMime: 'application/xml',
          rapportoFirmato: false,
          rapportoRicevutoIl: new Date(),
          rapportoCorrisponde: false,
        },
      })
      expect(
        await errore(
          owner.pacchettoConservazione.update({
            where: { id: v.id },
            data: { rapportoCorrisponde: true },
          })
        )
      ).toMatch(/una volta sola/)
    })

    it('il DELETE di un pacchetto e negato, anche al proprietario; TRUNCATE pure', async () => {
      const t = await azienda()
      const p = await nuovoPacchetto(t)
      expect(await errore(owner.pacchettoConservazione.delete({ where: { id: p.id } }))).toMatch(
        /non si cancella/
      )
      // Da solo Postgres rifiuta il TRUNCATE per le chiavi esterne; insieme alle figlie scatta il trigger.
      expect(
        await errore(
          owner.$executeRawUnsafe(
            'TRUNCATE pacchetti_conservazione, documenti_pacchetto_conservazione, eventi_pacchetto_conservazione'
          )
        )
      ).toMatch(/non si svuota/)
      expect(await owner.pacchettoConservazione.count({ where: { id: p.id } })).toBe(1)
    })

    it('CHECK: VERSATO senza id_versamento, CONSERVATO senza rapporto, errore mancante, impronte incoerenti', async () => {
      const t = await azienda()
      expect(await errore(nuovoPacchetto(t, 'VERSATO', { idVersamento: null }))).toMatch(
        /versato_check/
      )
      expect(
        await errore(nuovoPacchetto(t, 'CONSERVATO', { rapporto: null, rapportoSha256: null }))
      ).toMatch(/conservato_check/)
      expect(await errore(nuovoPacchetto(t, 'RIFIUTATO', { ultimoErroreCodice: null }))).toMatch(
        /errore_check/
      )
      expect(
        await errore(nuovoPacchetto(t, 'ERRORE_VERSAMENTO', { ultimoErroreCodice: null }))
      ).toMatch(/errore_check/)
      // L'impronta dell'indice e il rapporto devono corrispondere ai loro byte.
      expect(await errore(nuovoPacchetto(t, 'DA_VERSARE', { indiceSha256: sha('x') }))).toMatch(
        /indice_check/
      )
      expect(
        await errore(
          nuovoPacchetto(t, 'VERSATO', { rapporto: Buffer.from('r'), rapportoSha256: null })
        )
      ).toMatch(/rapporto_check/)
      expect(
        await errore(
          nuovoPacchetto(t, 'VERSATO', { rapporto: Buffer.from('r'), rapportoSha256: sha('s') })
        )
      ).toMatch(/rapporto_check/)
      // Coerenza chiave/tipo e periodo.
      expect(await errore(nuovoPacchetto(t, 'DA_VERSARE', { chiaveNaturale: 'FIR:1:2' }))).toMatch(
        /chiave_check/
      )
      expect(
        await errore(
          nuovoPacchetto(t, 'DA_VERSARE', {
            periodoDa: new Date('2026-03-01'),
            periodoA: new Date('2026-02-01'),
          })
        )
      ).toMatch(/periodo_check/)
    })

    it('le chiavi naturali dei tre tipi sono accettate', async () => {
      const t = await azienda()
      await nuovoPacchetto(t, 'DA_VERSARE', {
        tipoDocumento: 'FIR',
        chiaveNaturale: `FIR:${randomUUID()}:${randomUUID()}`,
      })
      await nuovoPacchetto(t, 'DA_VERSARE', {
        tipoDocumento: 'FATTURA',
        chiaveNaturale: `FATTURA:${randomUUID()}`,
      })
      await nuovoPacchetto(t, 'DA_VERSARE')
    })
  })

  describe('documenti ed eventi: solo inserimento', () => {
    it('UPDATE e DELETE sono negati anche al proprietario; TRUNCATE pure', async () => {
      const t = await azienda()
      const p = await nuovoPacchetto(t)
      const d = await owner.documentoPacchettoConservazione.create({ data: documento(t, p.id) })
      const e = await owner.eventoPacchettoConservazione.create({ data: evento(t, p.id) })
      expect(
        await errore(
          owner.documentoPacchettoConservazione.update({ where: { id: d.id }, data: { ordine: 2 } })
        )
      ).toMatch(/solo inserimento/)
      expect(
        await errore(owner.documentoPacchettoConservazione.delete({ where: { id: d.id } }))
      ).toMatch(/solo inserimento/)
      expect(
        await errore(
          owner.eventoPacchettoConservazione.update({ where: { id: e.id }, data: { codice: 'X' } })
        )
      ).toMatch(/solo inserimento/)
      expect(
        await errore(owner.eventoPacchettoConservazione.delete({ where: { id: e.id } }))
      ).toMatch(/solo inserimento/)
      for (const tab of ['documenti_pacchetto_conservazione', 'eventi_pacchetto_conservazione'])
        expect(await errore(owner.$executeRawUnsafe(`TRUNCATE ${tab}`))).toMatch(/non si svuota/)
      expect(await owner.documentoPacchettoConservazione.count({ where: { id: d.id } })).toBe(1)
      expect(await owner.eventoPacchettoConservazione.count({ where: { id: e.id } })).toBe(1)
    })

    it('documenti: ordine e nome unici nel pacchetto, nome sicuro, impronta esadecimale, sorgente in elenco', async () => {
      const t = await azienda()
      const p = await nuovoPacchetto(t)
      await owner.documentoPacchettoConservazione.create({ data: documento(t, p.id) })
      expect(
        await errore(
          owner.documentoPacchettoConservazione.create({
            data: documento(t, p.id, { nomeFile: 'altro.xml' }),
          })
        )
      ).toMatch(/Unique|ordine_key/)
      expect(
        await errore(
          owner.documentoPacchettoConservazione.create({ data: documento(t, p.id, { ordine: 2 }) })
        )
      ).toMatch(/Unique|nome_key/)
      for (const nomeFile of ['../x.xml', 'a/b.xml', 'a\\b.xml', '..', ''])
        expect(
          await errore(
            owner.documentoPacchettoConservazione.create({
              data: documento(t, p.id, { ordine: 3, nomeFile }),
            })
          )
        ).toMatch(/nome_check/)
      expect(
        await errore(
          owner.documentoPacchettoConservazione.create({
            data: documento(t, p.id, { ordine: 3, nomeFile: 'b.xml', sha256: 'XYZ' }),
          })
        )
      ).toMatch(/sha256_check/)
      expect(
        await errore(
          owner.documentoPacchettoConservazione.create({
            data: documento(t, p.id, { ordine: 3, nomeFile: 'b.xml', sorgenteTabella: 'firs' }),
          })
        )
      ).toMatch(/sorgente_check/)
      for (const [i, sorgenteTabella] of [
        'fir_xfir_rentri',
        'documenti_fattura',
        'notifiche_sdi',
      ].entries())
        await owner.documentoPacchettoConservazione.create({
          data: documento(t, p.id, { ordine: 10 + i, nomeFile: `f${i}.xml`, sorgenteTabella }),
        })
    })

    it('un documento si aggiunge solo a un pacchetto ancora DA_VERSARE', async () => {
      const t = await azienda()
      for (const stato of ['IN_VERSAMENTO', 'VERSATO', 'CONSERVATO', 'RIFIUTATO'] as const) {
        const p = await nuovoPacchetto(t, stato)
        expect(
          await errore(owner.documentoPacchettoConservazione.create({ data: documento(t, p.id) }))
        ).toMatch(/non e'' piu'' DA_VERSARE|non e' piu' DA_VERSARE/)
      }
    })

    it('un evento si aggiunge a un pacchetto in qualunque stato', async () => {
      const t = await azienda()
      const p = await nuovoPacchetto(t, 'CONSERVATO')
      await owner.eventoPacchettoConservazione.create({
        data: evento(t, p.id, {
          tipo: 'RAPPORTO_RICEVUTO',
          statoDa: 'VERSATO',
          statoA: 'CONSERVATO',
        }),
      })
    })

    it('documenti ed eventi non citano il pacchetto di un altra azienda (FK composta)', async () => {
      const a = await azienda()
      const b = await azienda()
      const pA = await nuovoPacchetto(a)
      expect(
        await errore(owner.documentoPacchettoConservazione.create({ data: documento(b, pA.id) }))
      ).toMatch(/Foreign key|pacchetto_fkey/)
      expect(
        await errore(owner.eventoPacchettoConservazione.create({ data: evento(b, pA.id) }))
      ).toMatch(/Foreign key|pacchetto_fkey/)
    })
  })

  describe('cancellazione dell azienda', () => {
    it('la cascata dell azienda passa i trigger e toglie le righe di tutte e quattro le tabelle', async () => {
      const t = await azienda()
      await owner.configurazioneConservazione.create({ data: configurazione(t) })
      const rifiutato = await nuovoPacchetto(t, 'RIFIUTATO')
      const p = await nuovoPacchetto(t, 'DA_VERSARE', {
        chiaveNaturale: rifiutato.chiaveNaturale,
        versione: 2,
        sostituisceId: rifiutato.id,
      })
      await owner.documentoPacchettoConservazione.create({ data: documento(t, p.id) })
      await owner.eventoPacchettoConservazione.create({ data: evento(t, p.id) })
      await cancellaAziendeDiProva(owner, t)
      tenantCreati.splice(tenantCreati.indexOf(t), 1)
      for (const tab of TABELLE_NUOVE) {
        const [r] = await owner.$queryRawUnsafe<Array<{ n: bigint }>>(
          `SELECT count(*) AS n FROM ${tab} WHERE tenant_id = '${t}'::uuid`
        )
        expect([tab, Number(r.n)]).toEqual([tab, 0])
      }
    })
  })
})
