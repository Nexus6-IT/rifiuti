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
  MOTIVI_ANNULLAMENTO,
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
  ['DA_VERSARE', 'ANNULLATO'],
  // B1 (C8): dopo SORGENTE_ALTERATA l'ADMIN annulla un ERRORE_VERSAMENTO.
  ['ERRORE_VERSAMENTO', 'ANNULLATO'],
  ['RIFIUTATO', 'ANNULLATO'],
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

  /** Dati di un pacchetto nuovo: nasce sempre DA_VERSARE e senza esiti (trigger BEFORE INSERT). */
  function datiPacchetto(tenantId: string, extra: Record<string, unknown> = {}) {
    const indice = Buffer.from(`<indice>${randomUUID()}</indice>`)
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
      stato: 'DA_VERSARE',
    }
    return { ...base, ...extra } as Parameters<
      typeof owner.pacchettoConservazione.create
    >[0]['data']
  }

  /** Percorso di transizioni ammesse da DA_VERSARE a ogni stato. */
  const PERCORSO: Record<StatoPacchetto, StatoPacchetto[]> = {
    DA_VERSARE: [],
    IN_VERSAMENTO: ['IN_VERSAMENTO'],
    INCERTO: ['IN_VERSAMENTO', 'INCERTO'],
    VERSATO: ['IN_VERSAMENTO', 'VERSATO'],
    CONSERVATO: ['IN_VERSAMENTO', 'VERSATO', 'CONSERVATO'],
    RIFIUTATO: ['IN_VERSAMENTO', 'RIFIUTATO'],
    ERRORE_VERSAMENTO: ['IN_VERSAMENTO', 'ERRORE_VERSAMENTO'],
    ANNULLATO: ['ANNULLATO'],
  }

  /** Crea il pacchetto DA_VERSARE (con i suoi documenti) e lo porta allo stato voluto passando dalle transizioni. */
  async function nuovoPacchetto(
    tenantId: string,
    stato: StatoPacchetto = 'DA_VERSARE',
    extra: Record<string, unknown> = {}
  ) {
    const p = await owner.pacchettoConservazione.create({ data: datiPacchetto(tenantId, extra) })
    if (stato === 'DA_VERSARE') return p
    for (let i = 1; i <= p.numeroDocumenti; i++)
      await owner.documentoPacchettoConservazione.create({
        data: documento(tenantId, p.id, { ordine: i, nomeFile: `d${i}.xml` }),
      })
    for (const passo of PERCORSO[stato]) await aggiornaStato(p.id, passo)
    return owner.pacchettoConservazione.findUniqueOrThrow({ where: { id: p.id } })
  }

  /** UPDATE della sola colonna `stato` con quanto richiesto dai CHECK dello stato di arrivo. */
  function aggiornaStato(id: string, a: StatoPacchetto) {
    return owner.$executeRawUnsafe(
      `UPDATE pacchetti_conservazione SET
         stato = $2::stato_pacchetto_conservazione,
         id_versamento = CASE WHEN $2 IN ('VERSATO','CONSERVATO') THEN COALESCE(id_versamento, 'VERS-1') ELSE id_versamento END,
         rapporto = CASE WHEN $2 = 'CONSERVATO' THEN COALESCE(rapporto, '\\x41'::bytea) ELSE rapporto END,
         rapporto_sha256 = CASE WHEN $2 = 'CONSERVATO'
           THEN COALESCE(rapporto_sha256, encode(sha256('\\x41'::bytea), 'hex')) ELSE rapporto_sha256 END,
         motivo_annullamento = CASE WHEN $2 = 'ANNULLATO' THEN COALESCE(motivo_annullamento, CASE WHEN stato IN ('ERRORE_VERSAMENTO','RIFIUTATO') THEN 'SORGENTE_ALTERATA' ELSE 'MANUALE' END) ELSE motivo_annullamento END,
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
          nelTenant(b, () => app.db.pacchettoConservazione.create({ data: datiPacchetto(a) }))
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
      await nelTenant(t, () =>
        app.db.documentoPacchettoConservazione.create({ data: documento(t, p.id) })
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
      // Una versione > 1 senza `sostituisce_id` non esiste (M2): il pacchetto vivo si duplica solo con la v1.
      expect(
        await errore(nuovoPacchetto(t, 'DA_VERSARE', { chiaveNaturale: p.chiaveNaturale }))
      ).toMatch(/pacchetti_conservazione_chiave_versione_key|Unique/)
      expect(
        await errore(nuovoPacchetto(t, 'DA_VERSARE', { chiaveNaturale: p.chiaveNaturale }))
      ).toMatch(/Unique/)
    })

    it('un RIFIUTATO piu uno nuovo con versione + 1 e ammesso; lo stesso per ERRORE_VERSAMENTO', async () => {
      const t = await azienda()
      for (const stato of ['RIFIUTATO', 'ERRORE_VERSAMENTO', 'ANNULLATO'] as const) {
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
        await errore(nuovoPacchetto(t, 'DA_VERSARE', { chiaveNaturale: c.chiaveNaturale }))
      ).toMatch(/Unique|chiave_versione_key/)
    })

    it('la versione 1 non ha predecessore e una versione > 1 lo ha sempre (CHECK nei due versi)', async () => {
      const t = await azienda()
      const rifiutato = await nuovoPacchetto(t, 'RIFIUTATO')
      // Versione > 1 senza `sostituisce_id`: il job non puo' riversare da solo un RIFIUTATO.
      expect(
        await errore(
          nuovoPacchetto(t, 'DA_VERSARE', { chiaveNaturale: rifiutato.chiaveNaturale, versione: 2 })
        )
      ).toMatch(/pacchetti_conservazione_sostituisce_check/)
      // Versione 1 con `sostituisce_id`.
      expect(
        await errore(
          nuovoPacchetto(t, 'DA_VERSARE', {
            chiaveNaturale: rifiutato.chiaveNaturale,
            versione: 1,
            sostituisceId: rifiutato.id,
          })
        )
      ).toMatch(/pacchetti_conservazione_sostituisce_check|deve essere quella successiva/)
      // La versione 2 con predecessore e' ammessa; la 4 no (deve essere pred + 1).
      expect(
        await errore(
          nuovoPacchetto(t, 'DA_VERSARE', {
            chiaveNaturale: rifiutato.chiaveNaturale,
            versione: 4,
            sostituisceId: rifiutato.id,
          })
        )
      ).toMatch(/deve essere quella successiva/)
      const v2 = await nuovoPacchetto(t, 'DA_VERSARE', {
        chiaveNaturale: rifiutato.chiaveNaturale,
        versione: 2,
        sostituisceId: rifiutato.id,
      })
      expect(v2.versione).toBe(2)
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
      ).toMatch(/pacchetti_conservazione_sostituisce_check|deve essere quella successiva/)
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
            versione: 2,
            sostituisceId: rifiutato.id,
          })
        )
      ).toMatch(/Unique|sostituisce_key/)
    })

    it('P1: l ambiente fa parte dell identita: un CONSERVATO in TEST non blocca la stessa chiave in PRODUZIONE', async () => {
      const t = await azienda()
      const test = await nuovoPacchetto(t, 'CONSERVATO')
      const prod = await nuovoPacchetto(t, 'DA_VERSARE', {
        chiaveNaturale: test.chiaveNaturale,
        ambiente: 'PRODUZIONE',
      })
      expect([prod.ambiente, prod.versione, prod.sostituisceId]).toEqual(['PRODUZIONE', 1, null])
      // Due pacchetti vivi nello stesso ambiente: no (23505), in TEST come in PRODUZIONE.
      for (const ambiente of ['TEST', 'PRODUZIONE'])
        expect(
          await errore(
            nuovoPacchetto(t, 'DA_VERSARE', { chiaveNaturale: test.chiaveNaturale, ambiente })
          )
        ).toMatch(/Unique|chiave_versione_key/)
      // Un pacchetto vivo in PRODUZIONE non blocca nemmeno un annullato in TEST che riparte.
      const annTest = await nuovoPacchetto(t, 'ANNULLATO')
      await nuovoPacchetto(t, 'DA_VERSARE', {
        chiaveNaturale: annTest.chiaveNaturale,
        ambiente: 'PRODUZIONE',
      })
      const v2 = await nuovoPacchetto(t, 'DA_VERSARE', {
        chiaveNaturale: annTest.chiaveNaturale,
        versione: 2,
        sostituisceId: annTest.id,
      })
      expect([v2.ambiente, v2.versione]).toEqual(['TEST', 2])
    })

    it('P1: la catena di sostituzione non attraversa gli ambienti', async () => {
      const t = await azienda()
      const ann = await nuovoPacchetto(t, 'ANNULLATO')
      expect(
        await errore(
          nuovoPacchetto(t, 'DA_VERSARE', {
            chiaveNaturale: ann.chiaveNaturale,
            versione: 2,
            sostituisceId: ann.id,
            ambiente: 'PRODUZIONE',
          })
        )
      ).toMatch(/altro ambiente/)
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
      if (da === 'DA_VERSARE')
        await owner.documentoPacchettoConservazione.create({ data: documento(t, p.id) })
      await aggiornaStato(p.id, a as StatoPacchetto)
      const r = await owner.pacchettoConservazione.findUniqueOrThrow({ where: { id: p.id } })
      expect(r.stato).toBe(a)
    })

    it('le transizioni vietate sono tutte le altre coppie (43) e ognuna e respinta', async () => {
      expect(TRANSIZIONI_VIETATE).toHaveLength(43)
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

    it('dagli stati terminali non si esce verso nessun altro stato (uniche eccezioni: ERRORE_VERSAMENTO e RIFIUTATO -> ANNULLATO)', () => {
      for (const da of STATI_TERMINALI)
        expect(TRANSIZIONI_AMMESSE.filter(([x]) => x === da)).toEqual(
          da === 'ERRORE_VERSAMENTO'
            ? [['ERRORE_VERSAMENTO', 'ANNULLATO']]
            : da === 'RIFIUTATO'
              ? [['RIFIUTATO', 'ANNULLATO']]
              : []
        )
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
      ['ambiente', { ambiente: 'PRODUZIONE' }],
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
      const inCorso = async () => (await nuovoPacchetto(t, 'IN_VERSAMENTO')).id
      const versato = async () => (await nuovoPacchetto(t, 'VERSATO')).id
      const rawStato = (id: string, a: string) =>
        owner.$executeRawUnsafe(
          `UPDATE pacchetti_conservazione SET stato = '${a}'::stato_pacchetto_conservazione WHERE id = $1::uuid`,
          id
        )
      expect(await errore(rawStato(await inCorso(), 'VERSATO'))).toMatch(/versato_check/)
      expect(await errore(rawStato(await versato(), 'CONSERVATO'))).toMatch(/conservato_check/)
      expect(await errore(rawStato(await inCorso(), 'RIFIUTATO'))).toMatch(/errore_check/)
      expect(await errore(rawStato(await inCorso(), 'ERRORE_VERSAMENTO'))).toMatch(/errore_check/)
      // Il rapporto e la sua impronta vanno insieme e l'impronta e' quella dei byte.
      expect(
        await errore(
          owner.pacchettoConservazione.update({
            where: { id: await versato() },
            data: { rapporto: Buffer.from('r') },
          })
        )
      ).toMatch(/rapporto_check/)
      expect(
        await errore(
          owner.pacchettoConservazione.update({
            where: { id: await versato() },
            data: { rapporto: Buffer.from('r'), rapportoSha256: sha('s') },
          })
        )
      ).toMatch(/impronta del rapporto/)
      // L'impronta dell'indice e' esadecimale e coincide con i byte (controllo all'inserimento).
      expect(
        await errore(
          owner.pacchettoConservazione.create({ data: datiPacchetto(t, { indiceSha256: 'XYZ' }) })
        )
      ).toMatch(/indice_check|impronta dell'indice/)
      expect(
        await errore(
          owner.pacchettoConservazione.create({
            data: datiPacchetto(t, { indiceSha256: sha('x') }),
          })
        )
      ).toMatch(/impronta dell'indice/)
      // Coerenza chiave/tipo, periodo, numero di documenti.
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
      expect(await errore(nuovoPacchetto(t, 'DA_VERSARE', { numeroDocumenti: 0 }))).toMatch(
        /numeri_check/
      )
    })

    it('ANNULLATO: motivo obbligatorio e in elenco, solo su un pacchetto ANNULLATO, scritto una volta sola', async () => {
      const t = await azienda()
      const raw = (id: string, set: string) =>
        owner.$executeRawUnsafe(`UPDATE pacchetti_conservazione SET ${set} WHERE id = $1::uuid`, id)
      // Senza motivo: no. Con un codice estraneo: no.
      expect(await errore(raw((await nuovoPacchetto(t)).id, "stato = 'ANNULLATO'"))).toMatch(
        /motivo_check/
      )
      expect(
        await errore(
          raw((await nuovoPacchetto(t)).id, "stato = 'ANNULLATO', motivo_annullamento = 'A_CASO'")
        )
      ).toMatch(/motivo_check|motivo_annullamento/)
      // Il motivo senza lo stato ANNULLATO: no (neppure su un pacchetto vivo).
      expect(
        await errore(raw((await nuovoPacchetto(t)).id, "motivo_annullamento = 'MANUALE'"))
      ).toMatch(/motivo_check/)
      // Ogni codice del dominio e' accettato da DA_VERSARE, tranne SORGENTE_ALTERATA (solo da ERRORE_VERSAMENTO).
      for (const motivo of MOTIVI_ANNULLAMENTO.filter(m => m !== 'SORGENTE_ALTERATA')) {
        const p = await nuovoPacchetto(t)
        await raw(p.id, `stato = 'ANNULLATO', motivo_annullamento = '${motivo}'`)
        const r = await owner.pacchettoConservazione.findUniqueOrThrow({ where: { id: p.id } })
        expect([r.stato, r.motivoAnnullamento]).toEqual(['ANNULLATO', motivo])
      }
      // Dopo l'annullamento nulla cambia: motivo, errori, tentativi, prenotazioni.
      const a = await nuovoPacchetto(t, 'ANNULLATO')
      for (const data of [
        { motivoAnnullamento: 'CAMBIO_AMBIENTE' },
        { ultimoErroreCodice: 'E' },
        { tentativi: 1 },
        { prenotatoIl: new Date() },
      ])
        expect([
          Object.keys(data),
          await errore(owner.pacchettoConservazione.update({ where: { id: a.id }, data })),
        ]).toEqual([Object.keys(data), expect.stringMatching(/stato terminale|una volta sola/)])
      // Alla nascita il motivo e' vuoto.
      expect(
        await errore(
          owner.pacchettoConservazione.create({
            data: datiPacchetto(t, { motivoAnnullamento: 'MANUALE' }),
          })
        )
      ).toMatch(/nasce DA_VERSARE|motivo_check/)
    })

    it.each(['ERRORE_VERSAMENTO', 'RIFIUTATO'] as const)(
      'B1: %s -> ANNULLATO solo con motivo SORGENTE_ALTERATA (con qualunque codice di errore); SORGENTE_ALTERATA solo da quegli stati',
      async da => {
        const t = await azienda()
        const raw = (id: string, set: string) =>
          owner.$executeRawUnsafe(
            `UPDATE pacchetti_conservazione SET ${set} WHERE id = $1::uuid`,
            id
          )
        // Da RIFIUTATO e da ERRORE_VERSAMENTO (migration 20261209100000) valgono anche SORGENTE_SUPERATA e TIPO_DISATTIVATO (riconciliazione, estensione di D5).
        const ammessi: readonly string[] = [
          'SORGENTE_ALTERATA',
          'SORGENTE_SUPERATA',
          'TIPO_DISATTIVATO',
        ]
        for (const motivo of MOTIVI_ANNULLAMENTO.filter(m => !ammessi.includes(m))) {
          const e = await nuovoPacchetto(t, da)
          expect([
            motivo,
            await errore(raw(e.id, `stato = 'ANNULLATO', motivo_annullamento = '${motivo}'`)),
          ]).toEqual([
            motivo,
            expect.stringMatching(/si annulla solo con (il motivo|i motivi) SORGENTE_ALTERATA/),
          ])
          expect(
            (await owner.pacchettoConservazione.findUniqueOrThrow({ where: { id: e.id } })).stato
          ).toBe(da)
        }
        // Con il codice di errore del helper (E_PROVA, non SORGENTE_ALTERATA): il trigger non verifica le impronte,
        // che controlla il service; il trigger fissa solo stati e motivo.
        {
          const e = await nuovoPacchetto(t, da)
          await owner.$executeRawUnsafe(
            `UPDATE pacchetti_conservazione SET stato = 'ANNULLATO', motivo_annullamento = 'SORGENTE_ALTERATA' WHERE id = $1::uuid`,
            e.id
          )
          const r = await owner.pacchettoConservazione.findUniqueOrThrow({ where: { id: e.id } })
          // Il codice dell'ultimo errore resta (e' la prova del perche').
          expect([r.stato, r.motivoAnnullamento, r.ultimoErroreCodice]).toEqual([
            'ANNULLATO',
            'SORGENTE_ALTERATA',
            'E_PROVA',
          ])
          // E' terminale: da ANNULLATO non si esce.
          expect(await errore(aggiornaStato(e.id, 'DA_VERSARE'))).toMatch(
            /transizione di stato non ammessa/
          )
        }
      }
    )

    it.each(['SORGENTE_SUPERATA', 'TIPO_DISATTIVATO'])(
      'RIFIUTATO e ERRORE_VERSAMENTO -> ANNULLATO con %s e` ammesso',
      async motivo => {
        const t = await azienda()
        const r = await nuovoPacchetto(t, 'RIFIUTATO')
        await owner.$executeRawUnsafe(
          `UPDATE pacchetti_conservazione SET stato = 'ANNULLATO', motivo_annullamento = '${motivo}' WHERE id = $1::uuid`,
          r.id
        )
        expect(
          (await owner.pacchettoConservazione.findUniqueOrThrow({ where: { id: r.id } })).stato
        ).toBe('ANNULLATO')
        const e = await nuovoPacchetto(t, 'ERRORE_VERSAMENTO')
        await owner.$executeRawUnsafe(
          `UPDATE pacchetti_conservazione SET stato = 'ANNULLATO', motivo_annullamento = '${motivo}' WHERE id = $1::uuid`,
          e.id
        )
        expect(
          (await owner.pacchettoConservazione.findUniqueOrThrow({ where: { id: e.id } })).stato
        ).toBe('ANNULLATO')
      }
    )

    it.each(['SORGENTE_SUPERATA', 'TIPO_DISATTIVATO'])(
      'B-b: ERRORE_VERSAMENTO con ultimo errore SORGENTE_ALTERATA non passa ad ANNULLATO con %s (solo con SORGENTE_ALTERATA, da un ADMIN)',
      async motivo => {
        const t = await azienda()
        const e = await nuovoPacchetto(t, 'ERRORE_VERSAMENTO')
        // ultimo errore = SORGENTE_ALTERATA: si scrive con la transizione verso ERRORE (stato terminale: non si ritocca dopo)
        const manomesso = await nuovoPacchetto(t, 'DA_VERSARE', {
          chiaveNaturale: `REGISTRO:esportazione:bb-${motivo}`,
        })
        for (let i = 1; i <= manomesso.numeroDocumenti; i++)
          await owner.documentoPacchettoConservazione.create({
            data: documento(t, manomesso.id, { ordine: i, nomeFile: `d${i}.xml` }),
          })
        await owner.$executeRawUnsafe(
          `UPDATE pacchetti_conservazione SET stato = 'IN_VERSAMENTO', prenotato_il = now() WHERE id = $1::uuid`,
          manomesso.id
        )
        await owner.$executeRawUnsafe(
          `UPDATE pacchetti_conservazione SET stato = 'ERRORE_VERSAMENTO', ultimo_errore_codice = 'SORGENTE_ALTERATA' WHERE id = $1::uuid`,
          manomesso.id
        )
        expect(
          await errore(
            owner.$executeRawUnsafe(
              `UPDATE pacchetti_conservazione SET stato = 'ANNULLATO', motivo_annullamento = '${motivo}' WHERE id = $1::uuid`,
              manomesso.id
            )
          )
        ).toMatch(/SORGENTE_ALTERATA/)
        // con un altro codice e` ammesso; con SORGENTE_ALTERATA come motivo (ADMIN) anche per il manomesso
        await owner.$executeRawUnsafe(
          `UPDATE pacchetti_conservazione SET stato = 'ANNULLATO', motivo_annullamento = '${motivo}' WHERE id = $1::uuid`,
          e.id
        )
        await owner.$executeRawUnsafe(
          `UPDATE pacchetti_conservazione SET stato = 'ANNULLATO', motivo_annullamento = 'SORGENTE_ALTERATA' WHERE id = $1::uuid`,
          manomesso.id
        )
      }
    )

    it('B1: SORGENTE_ALTERATA non vale da DA_VERSARE (la sorgente non e ancora stata letta)', async () => {
      const t = await azienda()
      expect(
        await errore(
          owner.$executeRawUnsafe(
            `UPDATE pacchetti_conservazione SET stato = 'ANNULLATO', motivo_annullamento = 'SORGENTE_ALTERATA' WHERE id = $1::uuid`,
            (await nuovoPacchetto(t)).id
          )
        )
      ).toMatch(/SORGENTE_ALTERATA vale solo/)
    })

    it('ANNULLATO libera la chiave: la catena riparte con la versione successiva e il predecessore ANNULLATO', async () => {
      const t = await azienda()
      const a = await nuovoPacchetto(t, 'ANNULLATO')
      // La v1 non si rifa' (l'unico (chiave, versione) resta): serve la v2 che sostituisce l'annullato.
      expect(
        await errore(nuovoPacchetto(t, 'DA_VERSARE', { chiaveNaturale: a.chiaveNaturale }))
      ).toMatch(/Unique|chiave_versione_key/)
      expect(
        await errore(
          nuovoPacchetto(t, 'DA_VERSARE', { chiaveNaturale: a.chiaveNaturale, versione: 2 })
        )
      ).toMatch(/sostituisce_check/)
      const v2 = await nuovoPacchetto(t, 'DA_VERSARE', {
        chiaveNaturale: a.chiaveNaturale,
        versione: 2,
        sostituisceId: a.id,
      })
      expect(v2.stato).toBe('DA_VERSARE')
      // Un solo pacchetto vivo per chiave: l'annullato non conta, il nuovo si.
      const [{ n }] = await owner.$queryRaw<Array<{ n: bigint }>>`
        SELECT count(*) AS n FROM pacchetti_conservazione
        WHERE tenant_id = ${t}::uuid AND chiave_naturale = ${a.chiaveNaturale}
          AND stato NOT IN ('RIFIUTATO', 'ERRORE_VERSAMENTO', 'ANNULLATO')`
      expect(Number(n)).toBe(1)
      // Il nuovo, a sua volta, si puo' annullare e rifare (v3).
      await aggiornaStato(v2.id, 'ANNULLATO')
      await nuovoPacchetto(t, 'DA_VERSARE', {
        chiaveNaturale: a.chiaveNaturale,
        versione: 3,
        sostituisceId: v2.id,
      })
    })

    it('ANNULLATO: l evento ANNULLATO si scrive, anche con il ruolo applicativo nel suo tenant', async () => {
      const t = await azienda()
      const p = await nelTenant(t, () =>
        app.db.pacchettoConservazione.create({ data: datiPacchetto(t) })
      )
      await nelTenant(t, async () => {
        await app.db.pacchettoConservazione.update({
          where: { id: p.id },
          data: { stato: 'ANNULLATO', motivoAnnullamento: 'CAMBIO_AMBIENTE' },
        })
        await app.db.eventoPacchettoConservazione.create({
          data: evento(t, p.id, {
            tipo: 'ANNULLATO',
            statoDa: 'DA_VERSARE',
            statoA: 'ANNULLATO',
            codice: 'CAMBIO_AMBIENTE',
          }),
        })
      })
      expect(
        await owner.eventoPacchettoConservazione.count({
          where: { pacchettoId: p.id, tipo: 'ANNULLATO' },
        })
      ).toBe(1)
    })

    it('M1: un pacchetto nasce DA_VERSARE e senza esiti, qualunque ruolo lo inserisca', async () => {
      const t = await azienda()
      const rapporto = Buffer.from('<rapporto/>')
      const casi: Array<Record<string, unknown>> = [
        { stato: 'IN_VERSAMENTO' },
        { stato: 'INCERTO' },
        { stato: 'VERSATO', idVersamento: 'V' },
        { stato: 'CONSERVATO', idVersamento: 'V', rapporto, rapportoSha256: sha(rapporto) },
        { stato: 'RIFIUTATO', ultimoErroreCodice: 'E' },
        { stato: 'ERRORE_VERSAMENTO', ultimoErroreCodice: 'E' },
        { idVersamento: 'V' },
        { rapporto, rapportoSha256: sha(rapporto) },
        { rapportoCorrisponde: true },
        { tentativi: 1 },
        { prenotatoIl: new Date() },
        { presoInCaricoIl: new Date() },
        { prossimoTentativoIl: new Date() },
        { ultimoErroreCodice: 'E' },
      ]
      for (const extra of casi)
        expect([
          Object.keys(extra),
          await errore(owner.pacchettoConservazione.create({ data: datiPacchetto(t, extra) })),
        ]).toEqual([Object.keys(extra), expect.stringMatching(/nasce DA_VERSARE/)])
      // Lo stesso per il ruolo applicativo, dentro il suo tenant.
      expect(
        await errore(
          nelTenant(t, () =>
            app.db.pacchettoConservazione.create({
              data: datiPacchetto(t, {
                stato: 'CONSERVATO',
                idVersamento: 'V',
                rapporto,
                rapportoSha256: sha(rapporto),
              }),
            })
          )
        )
      ).toMatch(/nasce DA_VERSARE/)
      // Il predecessore di una sostituzione non si fabbrica con un insert: resta uno stato raggiunto per transizioni.
      expect(await owner.pacchettoConservazione.count({ where: { tenantId: t } })).toBe(0)
    })

    it('B3: il rapporto si scrive solo in VERSATO o CONSERVATO, mai su stati che non lo prevedono', async () => {
      const t = await azienda()
      const rapporto = Buffer.from('<rapporto/>')
      for (const stato of [
        'IN_VERSAMENTO',
        'INCERTO',
        'RIFIUTATO',
        'ERRORE_VERSAMENTO',
        'ANNULLATO',
      ] as const) {
        const p = await nuovoPacchetto(t, stato)
        for (const data of [
          { rapporto, rapportoSha256: sha(rapporto) },
          { rapportoCorrisponde: true },
          { rapportoFirmato: false },
          { rapportoTipoMime: 'application/xml' },
          { rapportoRicevutoIl: new Date() },
        ])
          expect([
            stato,
            await errore(owner.pacchettoConservazione.update({ where: { id: p.id }, data })),
          ]).toEqual([stato, expect.stringMatching(/rapporto/)])
      }
      // VERSATO -> RIFIUTATO non porta con se' un rapporto.
      const v = await nuovoPacchetto(t, 'VERSATO')
      expect(
        await errore(
          owner.pacchettoConservazione.update({
            where: { id: v.id },
            data: {
              stato: 'RIFIUTATO',
              ultimoErroreCodice: 'E',
              rapporto,
              rapportoSha256: sha(rapporto),
            },
          })
        )
      ).toMatch(/rapporto/)
    })

    it('B6: si prenota solo con tanti documenti quanti ne dichiara numero_documenti', async () => {
      const t = await azienda()
      const vuoto = await nuovoPacchetto(t, 'DA_VERSARE')
      expect(await errore(aggiornaStato(vuoto.id, 'IN_VERSAMENTO'))).toMatch(/documenti/)
      const due = await nuovoPacchetto(t, 'DA_VERSARE', { numeroDocumenti: 2 })
      await owner.documentoPacchettoConservazione.create({ data: documento(t, due.id) })
      expect(await errore(aggiornaStato(due.id, 'IN_VERSAMENTO'))).toMatch(/documenti/)
      await owner.documentoPacchettoConservazione.create({
        data: documento(t, due.id, { ordine: 2, nomeFile: 'b.xml' }),
      })
      await aggiornaStato(due.id, 'IN_VERSAMENTO')
      const r = await owner.pacchettoConservazione.findUniqueOrThrow({ where: { id: due.id } })
      expect(r.stato).toBe('IN_VERSAMENTO')
    })

    it('B1/B2: le funzioni trigger fissano il search_path e il controllo dei documenti blocca la riga (FOR SHARE)', async () => {
      const f = await owner.$queryRaw<
        Array<{ proname: string; cfg: string[] | null; src: string }>
      >`
        SELECT p.proname, p.proconfig AS cfg, p.prosrc AS src FROM pg_proc p
        WHERE p.pronamespace = 'public'::regnamespace AND p.proname = ANY (${[
          'pacchetti_conservazione_inserimento',
          'pacchetti_conservazione_transizione',
          'pacchetti_conservazione_sostituzione',
          'pacchetti_conservazione_no_delete',
          'documenti_pacchetto_conservazione_pacchetto_aperto',
          'conservazione_solo_inserimento_no_modifica',
          'conservazione_solo_inserimento_no_delete',
          'conservazione_no_truncate',
        ]}::text[])`
      expect(f).toHaveLength(8)
      for (const x of f)
        expect([x.proname, x.cfg]).toEqual([
          x.proname,
          expect.arrayContaining(['search_path=pg_catalog, public, pg_temp']),
        ])
      const aperto = f.find(x => x.proname === 'documenti_pacchetto_conservazione_pacchetto_aperto')
      expect(aperto?.src).toMatch(/FOR SHARE/)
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
    it('eventi: `ordine` e` un identity monotono, unico, non modificabile ne` assegnabile; creato_il ha precisione al microsecondo', async () => {
      const t = await azienda()
      const p = await nuovoPacchetto(t)
      // piu' eventi nella stessa transazione condividono `creato_il`: `ordine` fissa comunque la sequenza
      const eventi = await owner.$transaction([
        owner.eventoPacchettoConservazione.create({ data: evento(t, p.id, { codice: 'A' }) }),
        owner.eventoPacchettoConservazione.create({ data: evento(t, p.id, { codice: 'B' }) }),
        owner.eventoPacchettoConservazione.create({ data: evento(t, p.id, { codice: 'C' }) }),
      ])
      const ordini = eventi.map(e => e.ordine)
      expect(ordini[0]).toBeLessThan(ordini[1])
      expect(ordini[1]).toBeLessThan(ordini[2])
      const [col] = await owner.$queryRawUnsafe<{ p: number; gen: string }[]>(
        `SELECT datetime_precision AS p, is_generated || '/' || identity_generation AS gen
           FROM information_schema.columns
          WHERE table_name = 'eventi_pacchetto_conservazione' AND column_name = 'creato_il'`
      )
      expect(col.p).toBe(6)
      expect(
        await errore(
          owner.$executeRawUnsafe(
            `UPDATE eventi_pacchetto_conservazione SET ordine = 0 WHERE id = $1::uuid`,
            eventi[0].id
          )
        )
      ).toMatch(/identity|solo inserimento/)
      // anche con DEFAULT (consentito dall'identity) il trigger solo-inserimento nega l'UPDATE
      expect(
        await errore(
          owner.$executeRawUnsafe(
            `UPDATE eventi_pacchetto_conservazione SET ordine = DEFAULT WHERE id = $1::uuid`,
            eventi[0].id
          )
        )
      ).toMatch(/solo inserimento/)
      expect(
        await errore(
          owner.$executeRawUnsafe(
            `INSERT INTO eventi_pacchetto_conservazione (tenant_id, pacchetto_id, tipo, ordine)
             VALUES ($1::uuid, $2::uuid, 'CREATO', 1)`,
            t,
            p.id
          )
        )
      ).toMatch(/identity|ordine/)
      const [id] = await owner.$queryRawUnsafe<
        { identity_generation: string; is_nullable: string }[]
      >(
        `SELECT identity_generation, is_nullable FROM information_schema.columns
          WHERE table_name = 'eventi_pacchetto_conservazione' AND column_name = 'ordine'`
      )
      expect(id).toEqual({ identity_generation: 'ALWAYS', is_nullable: 'NO' })
    })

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
      for (const stato of [
        'IN_VERSAMENTO',
        'VERSATO',
        'CONSERVATO',
        'RIFIUTATO',
        'ANNULLATO',
      ] as const) {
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
