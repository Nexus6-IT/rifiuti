/**
 * Schema della pianificazione dei giri contro un Postgres reale: tabelle `zone_giro*`, colonne nuove
 * sulle anagrafiche, `indirizzo_sede_hash` e le due tabelle globali.
 *
 * Le scritture sulle tabelle per azienda si fanno col ruolo applicativo `wasteflow_app` dentro il
 * contesto dell'azienda (RLS e privilegi).
 */
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { PrismaClient } from '@prisma/client'
import { clientComeRuolo } from '../../infrastructure/database/client-come-ruolo'
import { creaDittaConRuolo, partitaIvaUnica } from '../../test-support/anagrafiche-di-test'
import { cancellaAziendeDiProva } from '../../test-support/cancella-azienda-di-prova'
import {
  creaAutista,
  creaAziendaGiri,
  creaMezzo,
  creaRitiro,
} from '../../test-support/pianificazione-di-test'

const urlProprietario =
  process.env.DATABASE_URL ??
  'postgresql://wasteflow:wasteflow_ci@127.0.0.1:55438/wasteflow_ci?schema=public'

const MIGRATION = join(
  __dirname,
  '../../../prisma/migrations/20261218130000_pianificazione_giri/migration.sql'
)

const sqlSenzaCommenti = (): string =>
  readFileSync(MIGRATION, 'utf8')
    .split('\n')
    .filter(riga => !riga.trim().startsWith('--'))
    .join('\n')

const TABELLE_ZONE = ['zone_giro', 'zone_giro_automezzi', 'zone_giro_comuni']
const TABELLE_GLOBALI = ['cache_geocodifica', 'coordinate_comuni']

/** Colonne delle tabelle esistenti toccate PRIMA di questa migration (da `information_schema`). */
const COLONNE_PRIMA: Record<string, string> = {
  sedi_ditte:
    'id,tenant_id,ditta_id,created_at,updated_at,denominazione,via,civico,cap,comune,provincia,' +
    'referente,email,telefono,pec,principale,attiva,import_source,legacy_key,lotto_import_id',
  automezzi:
    'id,tenant_id,targa,targa_rimorchio,trasportatore_id,tara_kg,tara_origine,tara_pesata_id,' +
    'tara_aggiornata_il,ultima_pesata_vuoto_il,note,attivo,creato_da,created_at,updated_at,' +
    'import_source,legacy_key,lotto_import_id',
  ritiri:
    'id,tenant_id,data_prevista,fascia,ordine_giro,produttore_id,produttore_sede_id,trasportatore_id,' +
    'destinatario_id,destinatario_sede_id,automezzo_id,cer_code,descrizione,stato_fisico,' +
    'caratteristiche_pericolo,numero_colli,quantita_presunta,unita,tipo_operazione,codice_operazione,' +
    'provenienza,tipo_tratta,annotazioni,note_interne,stato,motivo,serie_id,chiave_idempotenza,' +
    'versione,creato_da,created_at,updated_at,annullato_da,annullato_il,autista_id',
  trasportatori:
    'id,tenant_id,created_at,updated_at,ragione_sociale,partita_iva,numero_iscrizione,via,civico,cap,' +
    'comune,provincia,email,telefono,pec,scadenza_iscrizione,ditta_id,sede_id,import_source,' +
    'legacy_key,lotto_import_id',
}

/** `tabella.colonna|tipo|nullabile` delle colonne nuove. */
const COLONNE_NUOVE = [
  'automezzi.adr|bool|NO',
  'automezzi.portata_kg|numeric(10,2)|YES',
  'ritiri.pianificazione_origine|origine_pianificazione|YES',
  'sedi_ditte.coordinate_aggiornate_il|timestamptz(3)|YES',
  'sedi_ditte.coordinate_da_confermare|bool|NO',
  'sedi_ditte.coordinate_indirizzo_hash|varchar(32)|YES',
  'sedi_ditte.coordinate_origine|origine_coordinate|YES',
  'sedi_ditte.latitudine|numeric(9,6)|YES',
  'sedi_ditte.longitudine|numeric(9,6)|YES',
  'trasportatori.deposito_sede_id|uuid|YES',
]

describe('Pianificazione dei giri: schema (Postgres reale, ruolo wasteflow_app)', () => {
  const owner = new PrismaClient({ datasourceUrl: urlProprietario })
  const app = clientComeRuolo(
    'wasteflow_app',
    process.env.DB_APP_PASSWORD ?? 'wasteflow_app_dev',
    urlProprietario
  )
  const tenantCreati: string[] = []

  type Tx = Pick<PrismaClient, '$executeRawUnsafe' | '$queryRawUnsafe' | '$queryRaw'>

  async function azienda(): Promise<string> {
    const tenant = await owner.tenant.create({
      data: { partitaIva: partitaIvaUnica(), ragioneSociale: 'Giri SRL', country: 'IT' },
    })
    tenantCreati.push(tenant.id)
    return tenant.id
  }

  const comeApp = <R>(tenantId: string | null, fn: (tx: Tx) => Promise<R>) =>
    app.$transaction(async tx => {
      if (tenantId) await tx.$queryRaw`SELECT set_config('app.tenant_id', ${tenantId}, true)`
      return fn(tx)
    })

  const zona = (t: string, nome = `Zona ${randomUUID()}`, giorni?: number) =>
    comeApp(t, async tx => {
      const [r] = await tx.$queryRawUnsafe<
        { id: string; giorni_settimana: number; versione: number }[]
      >(
        `INSERT INTO zone_giro (tenant_id, nome${giorni === undefined ? '' : ', giorni_settimana'})
         VALUES ($1::uuid, $2${giorni === undefined ? '' : `, ${Number(giorni)}`})
         RETURNING id::text AS id, giorni_settimana, versione`,
        t,
        nome
      )
      return r
    })

  const comuneInZona = (t: string, zonaId: string, istat: string) =>
    comeApp(t, tx =>
      tx.$executeRawUnsafe(
        `INSERT INTO zone_giro_comuni (zona_id, tenant_id, codice_istat)
         VALUES ($1::uuid, $2::uuid, $3)`,
        zonaId,
        t,
        istat
      )
    )

  const targa = () => `GI${randomUUID().replace(/-/g, '').slice(0, 6).toUpperCase()}`

  const mezzo = (t: string) =>
    owner.automezzo.create({
      data: { tenantId: t, targa: targa(), creatoDa: randomUUID() },
    })

  const mezzoInZona = (t: string, zonaId: string, automezzoId: string) =>
    comeApp(t, tx =>
      tx.$executeRawUnsafe(
        `INSERT INTO zone_giro_automezzi (zona_id, tenant_id, automezzo_id)
         VALUES ($1::uuid, $2::uuid, $3::uuid)`,
        zonaId,
        t,
        automezzoId
      )
    )

  const conta = async (t: string | null, tabella: string): Promise<number> => {
    const [r] = await comeApp(t, tx =>
      tx.$queryRawUnsafe<{ n: number }[]>(`SELECT count(*)::int AS n FROM ${tabella}`)
    )
    return r.n
  }

  afterAll(async () => {
    await cancellaAziendeDiProva(owner, tenantCreati)
    await owner.$disconnect()
    await app.$disconnect()
  })

  describe('zone', () => {
    it('senza azienda o con un’altra azienda non si legge nulla', async () => {
      const a = await azienda()
      const b = await azienda()
      const z = await zona(a)
      await comuneInZona(a, z.id, '058091')
      await mezzoInZona(a, z.id, (await mezzo(a)).id)
      for (const tabella of TABELLE_ZONE) {
        expect({ tabella, n: await conta(a, tabella) }).toEqual({ tabella, n: 1 })
        expect({ tabella, n: await conta(b, tabella) }).toEqual({ tabella, n: 0 })
        expect({ tabella, n: await conta(null, tabella) }).toEqual({ tabella, n: 0 })
      }
      await expect(
        comeApp(b, tx =>
          tx.$executeRawUnsafe(
            `INSERT INTO zone_giro (tenant_id, nome) VALUES ($1::uuid, 'Intrusa')`,
            a
          )
        )
      ).rejects.toThrow(/row-level security|42501/i)
    })

    it('RLS ENABLE e FORCE con le due policy standard', async () => {
      const righe = await owner.$queryRawUnsafe<
        { t: string; rls: boolean; forzata: boolean; policy: string }[]
      >(
        `SELECT c.relname::text AS t, c.relrowsecurity AS rls, c.relforcerowsecurity AS forzata,
                (SELECT string_agg(p.policyname, ',' ORDER BY p.policyname) FROM pg_policies p
                  WHERE p.schemaname = 'public' AND p.tablename = c.relname) AS policy
           FROM pg_class c
          WHERE c.relname = ANY($1::text[]) AND c.relnamespace = 'public'::regnamespace
          ORDER BY 1`,
        TABELLE_ZONE
      )
      expect(righe).toEqual(
        TABELLE_ZONE.map(t => ({
          t,
          rls: true,
          forzata: true,
          policy: 'isolamento_azienda,sola_lettura',
        }))
      )
    })

    it('nasce con tutti i giorni e versione 1; i giorni stanno fra 1 e 127', async () => {
      const a = await azienda()
      await expect(zona(a)).resolves.toMatchObject({ giorni_settimana: 127, versione: 1 })
      for (const giorni of [0, 128]) {
        await expect(zona(a, undefined, giorni)).rejects.toThrow(/23514/)
      }
    })

    it('il nome è unico per azienda senza distinguere le maiuscole', async () => {
      const a = await azienda()
      const b = await azienda()
      await zona(a, 'Nord')
      await expect(zona(a, 'NORD')).rejects.toThrow(/23505/)
      await expect(zona(b, 'Nord')).resolves.toBeDefined()
    })

    it('un comune sta in al più una zona per azienda', async () => {
      const a = await azienda()
      const b = await azienda()
      await comuneInZona(a, (await zona(a)).id, '058091')
      const seconda = await zona(a)
      await expect(comuneInZona(a, seconda.id, '058091')).rejects.toThrow(/23505/)
      await expect(comuneInZona(b, (await zona(b)).id, '058091')).resolves.toBe(1)
    })

    it('zona e mezzo devono essere della stessa azienda', async () => {
      const a = await azienda()
      const b = await azienda()
      const zonaDiA = await zona(a)
      await expect(comuneInZona(b, zonaDiA.id, '058091')).rejects.toThrow(/23503/)
      await expect(mezzoInZona(a, zonaDiA.id, (await mezzo(b)).id)).rejects.toThrow(/23503/)
    })

    it('cancellando la zona spariscono comuni e mezzi; il mezzo assegnato non si cancella', async () => {
      const a = await azienda()
      const z = await zona(a)
      const m = await mezzo(a)
      await comuneInZona(a, z.id, '058091')
      await mezzoInZona(a, z.id, m.id)
      await expect(owner.automezzo.delete({ where: { id: m.id } })).rejects.toThrow()
      await comeApp(a, tx =>
        tx.$executeRawUnsafe(`DELETE FROM zone_giro WHERE id = $1::uuid`, z.id)
      )
      for (const tabella of TABELLE_ZONE) {
        expect({ tabella, n: await conta(a, tabella) }).toEqual({ tabella, n: 0 })
      }
    })
  })

  describe('cancellazione dell’azienda', () => {
    it('riesce anche con un mezzo assegnato a una zona e un deposito impostato', async () => {
      const a = await azienda()
      const z = await zona(a)
      await comuneInZona(a, z.id, '058091')
      await mezzoInZona(a, z.id, (await mezzo(a)).id)
      const t = await creaDittaConRuolo(owner, a, 'TRASPORTATORE')
      await owner.trasportatore.update({
        where: { id: t.ruoloId },
        data: { depositoSedeId: t.sedeId },
      })
      await expect(cancellaAziendeDiProva(owner, a)).resolves.toBeUndefined()
      const [r] = await owner.$queryRawUnsafe<{ n: number }[]>(
        `SELECT count(*)::int AS n FROM zone_giro_automezzi WHERE tenant_id = $1::uuid`,
        a
      )
      expect(r.n).toBe(0)
      await expect(owner.trasportatore.count({ where: { tenantId: a } })).resolves.toBe(0)
      await expect(owner.sedeDitta.count({ where: { tenantId: a } })).resolves.toBe(0)
    })
  })

  describe('colonne nuove', () => {
    const sedeDi = async (t: string, ruolo: 'PRODUTTORE' | 'TRASPORTATORE' = 'PRODUTTORE') =>
      creaDittaConRuolo(owner, t, ruolo)

    const aggiornaSede = (sedeId: string, set: string) =>
      owner.$executeRawUnsafe(`UPDATE sedi_ditte SET ${set} WHERE id = $1::uuid`, sedeId)

    it('portata: positiva o assente; adr nasce false', async () => {
      const a = await azienda()
      const m = await mezzo(a)
      const [r] = await owner.$queryRawUnsafe<{ adr: boolean; portata_kg: unknown }[]>(
        `SELECT adr, portata_kg FROM automezzi WHERE id = $1::uuid`,
        m.id
      )
      expect(r).toEqual({ adr: false, portata_kg: null })
      const portata = (v: number) =>
        owner.$executeRawUnsafe(`UPDATE automezzi SET portata_kg = ${v} WHERE id = $1::uuid`, m.id)
      await expect(portata(0)).rejects.toThrow(/23514/)
      await expect(portata(-1)).rejects.toThrow(/23514/)
      await expect(portata(3500)).resolves.toBe(1)
    })

    it('coordinate: coppia completa, con origine, dentro i limiti', async () => {
      const a = await azienda()
      const { sedeId } = await sedeDi(a)
      for (const set of [
        `latitudine = 41.9`,
        `longitudine = 12.5`,
        `coordinate_origine = 'MANUALE'`,
        `latitudine = 41.9, longitudine = 12.5`,
        `latitudine = 41.9, coordinate_origine = 'MANUALE'`,
        `latitudine = 90.000001, longitudine = 12.5, coordinate_origine = 'MANUALE'`,
        `latitudine = 41.9, longitudine = -180.000001, coordinate_origine = 'MANUALE'`,
      ]) {
        await expect(aggiornaSede(sedeId, set)).rejects.toThrow(/23514/)
      }
      for (const origine of ['GEOCODIFICA', 'CENTRO_COMUNE', 'MANUALE']) {
        await expect(
          aggiornaSede(
            sedeId,
            `latitudine = -90, longitudine = 180, coordinate_origine = '${origine}'`
          )
        ).resolves.toBe(1)
      }
    })

    it('il deposito è una sede della stessa ditta del trasportatore', async () => {
      const a = await azienda()
      const t = await sedeDi(a, 'TRASPORTATORE')
      const altra = await sedeDi(a)
      const deposito = (sedeId: string) =>
        owner.$executeRawUnsafe(
          `UPDATE trasportatori SET deposito_sede_id = $2::uuid WHERE id = $1::uuid`,
          t.ruoloId,
          sedeId
        )
      await expect(deposito(altra.sedeId)).rejects.toThrow(/23503/)
      await expect(deposito(t.sedeId)).resolves.toBe(1)
    })

    it('tabelle esistenti toccate: solo quattro, e solo con colonne nuove', async () => {
      const sql = sqlSenzaCommenti()
      const alterate = [...sql.matchAll(/ALTER TABLE\s+"?(\w+)"?\s+([^;]+);/g)]
      const toccate = new Set(alterate.map(m => m[1]).filter(t => !TABELLE_ZONE.includes(t)))
      expect([...toccate].sort()).toEqual(Object.keys(COLONNE_PRIMA).sort())
      for (const [, tabella, azioni] of alterate) {
        if (!(tabella in COLONNE_PRIMA)) continue
        expect(azioni).toMatch(/^ADD (COLUMN|CONSTRAINT)\b/)
        expect(azioni).not.toMatch(/\b(DROP|RENAME|ALTER COLUMN|SET DATA TYPE)\b/)
      }
      expect(sql).not.toMatch(/^\s*(DROP|DELETE|TRUNCATE|INSERT)\b/m)
      // Un solo UPDATE, sulla sola colonna nuova.
      expect(sql.match(/^UPDATE\b[^;]+?\bWHERE\b/gm)).toEqual([
        `UPDATE "ritiri" SET "pianificazione_origine" = 'MANUALE'\nWHERE`,
      ])

      const colonne = await owner.$queryRawUnsafe<{ t: string; c: string; descr: string }[]>(
        `SELECT table_name AS t, column_name AS c,
                table_name || '.' || column_name || '|' || udt_name ||
                CASE udt_name
                  WHEN 'numeric' THEN '(' || numeric_precision || ',' || numeric_scale || ')'
                  WHEN 'varchar' THEN '(' || character_maximum_length || ')'
                  WHEN 'timestamptz' THEN '(' || datetime_precision || ')'
                  ELSE '' END || '|' || is_nullable AS descr
           FROM information_schema.columns
          WHERE table_schema = 'public' AND table_name = ANY($1::text[])`,
        Object.keys(COLONNE_PRIMA)
      )
      const prima = new Set(
        Object.entries(COLONNE_PRIMA).flatMap(([t, c]) => c.split(',').map(x => `${t}.${x}`))
      )
      const presenti = colonne.map(x => `${x.t}.${x.c}`)
      expect(presenti).toEqual(expect.arrayContaining([...prima]))
      const nuove = colonne.filter(x => !prima.has(`${x.t}.${x.c}`)).map(x => x.descr)
      expect(nuove).toEqual(expect.arrayContaining(COLONNE_NUOVE))
    })
  })

  describe('ritiri assegnati prima della pianificazione', () => {
    /** Le istruzioni del backfill come scritte nella migration, dal controllo sulla RLS all'UPDATE. */
    const istruzioni = () => {
      const sql = sqlSenzaCommenti()
      const inizio = sql.indexOf('SET LOCAL row_security = off;')
      expect(inizio).toBeGreaterThan(sql.indexOf('ADD COLUMN "pianificazione_origine"'))
      const [rls, update] = sql.slice(inizio).split(';')
      expect(update).toContain('UPDATE "ritiri"')
      return [rls, update]
    }

    it('diventano MANUALE in ogni azienda; annullati, senza assegnazione e proposti restano', async () => {
      const aziende = [await creaAziendaGiri(owner), await creaAziendaGiri(owner)]
      tenantCreati.push(...aziende.map(a => a.t))
      const attesi = new Map<string, string | null>()
      for (const a of aziende) {
        const automezzoId = await creaMezzo(owner, a)
        const autistaId = await creaAutista(owner, a, 'Bianchi')
        const casi: Array<[Parameters<typeof creaRitiro>[2], string | null]> = [
          [{ automezzoId }, 'MANUALE'],
          [{ autistaId }, 'MANUALE'],
          [{ ordineGiro: 2 }, 'MANUALE'],
          [{ automezzoId, serieId: randomUUID(), dataPrevista: new Date('2027-11-02') }, 'MANUALE'],
          [{ automezzoId, stato: 'NON_ESEGUITO', motivo: 'chiuso' }, 'MANUALE'],
          [{ automezzoId, stato: 'ANNULLATO', motivo: 'chiuso' }, null],
          [{}, null],
        ]
        for (const [dati, atteso] of casi) attesi.set(await creaRitiro(owner, a, dati), atteso)
      }
      const ids = [...attesi.keys()]
      const prima = await owner.ritiro.findMany({ where: { id: { in: ids } } })

      const annulla = new Error('annulla la prova')
      let dopo: typeof prima = []
      await expect(
        owner.$transaction(async tx => {
          for (const s of istruzioni()) await tx.$executeRawUnsafe(s)
          dopo = await tx.ritiro.findMany({ where: { id: { in: ids } } })
          throw annulla
        })
      ).rejects.toBe(annulla)

      const perId = new Map(dopo.map(r => [r.id, r]))
      for (const r of prima) {
        // Nient'altro cambia: né la versione né `updated_at`.
        expect(perId.get(r.id)).toEqual({ ...r, pianificazioneOrigine: attesi.get(r.id) })
      }
    })

    it('un ruolo soggetto alla RLS si ferma con un errore invece di saltare le righe', async () => {
      await expect(
        app.$transaction(async tx => {
          for (const s of istruzioni()) await tx.$executeRawUnsafe(s)
        })
      ).rejects.toThrow(/row-level security/)
    })
  })

  describe('indirizzo_sede_hash', () => {
    const hash = async (...parti: (string | null)[]) => {
      const [r] = await owner.$queryRawUnsafe<{ h: string; tipo: string }[]>(
        `SELECT indirizzo_sede_hash($1, $2, $3, $4, $5) AS h,
                pg_typeof(indirizzo_sede_hash($1, $2, $3, $4, $5))::text AS tipo`,
        ...parti
      )
      return r
    }

    it('ignora maiuscole e spazi ai bordi', async () => {
      const uno = await hash(' Via Roma ', '1', '00100', 'ROMA', 'rm')
      const due = await hash('via roma', '1', '00100', 'roma', 'RM')
      expect(uno).toEqual(due)
    })

    it('è il md5 delle parti unite con |, con NULL come stringa vuota, ed è IMMUTABLE', async () => {
      const [r] = await owner.$queryRawUnsafe<{ atteso: string; v: string }[]>(
        `SELECT md5('via roma|||roma|') AS atteso,
                (SELECT provolatile::text FROM pg_proc WHERE proname = 'indirizzo_sede_hash') AS v`
      )
      await expect(hash('Via Roma', null, null, 'Roma', null)).resolves.toMatchObject({
        h: r.atteso,
        tipo: 'character varying',
      })
      expect(r.v).toBe('i')
    })
  })

  describe('catalogo', () => {
    it('le zone hanno tenant_id, le due tabelle globali no', async () => {
      const righe = await owner.$queryRawUnsafe<{ t: string; per_azienda: boolean }[]>(
        `SELECT table_name AS t, bool_or(column_name = 'tenant_id') AS per_azienda
           FROM information_schema.columns
          WHERE table_schema = 'public' AND table_name = ANY($1::text[])
          GROUP BY table_name ORDER BY table_name COLLATE "C"`,
        [...TABELLE_ZONE, ...TABELLE_GLOBALI]
      )
      expect(righe).toEqual(
        [...TABELLE_ZONE, ...TABELLE_GLOBALI]
          .sort()
          .map(t => ({ t, per_azienda: TABELLE_ZONE.includes(t) }))
      )
    })

    it('l’applicativo scrive le due tabelle globali; la cache ammette il «non trovato»', async () => {
      const hash = randomUUID().replace(/-/g, '')
      await expect(
        comeApp(null, async tx => {
          await tx.$executeRawUnsafe(
            `INSERT INTO cache_geocodifica (indirizzo_hash) VALUES ($1)`,
            hash
          )
          await tx.$executeRawUnsafe(
            `INSERT INTO coordinate_comuni (codice_istat, latitudine, longitudine, fonte)
             VALUES ('999999', 41.9, 12.5, 'test')`
          )
          await tx.$executeRawUnsafe(`DELETE FROM coordinate_comuni WHERE codice_istat = '999999'`)
          return tx.$executeRawUnsafe(
            `DELETE FROM cache_geocodifica WHERE indirizzo_hash = $1`,
            hash
          )
        })
      ).resolves.toBe(1)
    })

    it('coordinate delle due tabelle globali: coppia completa e dentro i limiti', async () => {
      const hashDiProva = randomUUID().replace(/-/g, '')
      const cache = (lat: string, lon: string) =>
        owner.$executeRawUnsafe(
          `INSERT INTO cache_geocodifica (indirizzo_hash, latitudine, longitudine)
           VALUES ($1, ${lat}, ${lon})`,
          hashDiProva
        )
      const comune = (lat: string, lon: string) =>
        owner.$executeRawUnsafe(
          `INSERT INTO coordinate_comuni (codice_istat, latitudine, longitudine, fonte)
           VALUES ('999998', ${lat}, ${lon}, 'test')`
        )
      const fuori = [
        ['90.000001', '12.5'],
        ['-90.000001', '12.5'],
        ['41.9', '180.000001'],
        ['41.9', '-180.000001'],
      ]
      try {
        for (const [lat, lon] of [['41.9', 'NULL'], ['NULL', '12.5'], ...fuori]) {
          await expect(cache(lat, lon)).rejects.toThrow(/23514/)
        }
        for (const [lat, lon] of fuori) {
          await expect(comune(lat, lon)).rejects.toThrow(/23514/)
        }
        await expect(cache('-90', '180')).resolves.toBe(1)
        await expect(comune('90', '-180')).resolves.toBe(1)
      } finally {
        await owner.cacheGeocodifica.deleteMany({ where: { indirizzoHash: hashDiProva } })
        await owner.coordinateComune.deleteMany({ where: { codiceIstat: '999998' } })
      }
    })
  })
})
