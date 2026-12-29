/**
 * Schema delle fatture ricevute (4.5p) contro un Postgres reale: `file_fatture_ricevute` e
 * `fatture_ricevute`.
 *
 * Le scritture di prova si fanno col ruolo applicativo `wasteflow_app` dentro il contesto
 * dell'azienda (RLS e privilegi); i trigger si provano anche col proprietario, che i privilegi
 * non fermano.
 */
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { PrismaClient } from '@prisma/client'
import { clientComeRuolo } from '../../../infrastructure/database/client-come-ruolo'
import { partitaIvaUnica } from '../../../test-support/anagrafiche-di-test'
import { cancellaAziendeDiProva } from '../../../test-support/cancella-azienda-di-prova'

const urlProprietario =
  process.env.DATABASE_URL ??
  'postgresql://wasteflow:wasteflow_ci@127.0.0.1:55438/wasteflow_ci?schema=public'

const DUE_TABELLE = ['fatture_ricevute', 'file_fatture_ricevute']

const sha = (b: string | Buffer) => createHash('sha256').update(b).digest('hex')

describe('Fatture ricevute: schema (Postgres reale, ruolo wasteflow_app)', () => {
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
      data: { partitaIva: partitaIvaUnica(), ragioneSociale: 'Passive SRL', country: 'IT' },
    })
    tenantCreati.push(tenant.id)
    return tenant.id
  }

  const comeApp = <R>(tenantId: string, fn: (tx: Tx) => Promise<R>) =>
    app.$transaction(async tx => {
      await tx.$queryRaw`SELECT set_config('app.tenant_id', ${tenantId}, true)`
      return fn(tx)
    })

  interface OpzioniFile {
    contenuto?: Buffer
    origine?: 'PROVIDER' | 'CARICAMENTO'
    provider?: string | null
    idProvider?: string | null
    sha256?: string
    dimensione?: number
  }

  async function inserisciFile(tx: Tx, t: string, over: OpzioniFile = {}): Promise<string> {
    const contenuto = over.contenuto ?? Buffer.from(`<xml>${randomUUID()}</xml>`)
    const [r] = await tx.$queryRawUnsafe<{ id: string }[]>(
      `INSERT INTO file_fatture_ricevute
         (tenant_id, nome_file, contenuto, sha256, dimensione, firmato, origine, provider, id_provider)
       VALUES ($1::uuid, 'IT01234567890_00001.xml', $2, $3, $4::int, false,
          $5::origine_fattura_ricevuta, $6, $7)
       RETURNING id::text AS id`,
      t,
      contenuto,
      over.sha256 ?? sha(contenuto),
      over.dimensione ?? contenuto.length,
      over.origine ?? 'CARICAMENTO',
      over.provider ?? null,
      over.idProvider ?? null
    )
    return r.id
  }

  interface OpzioniFattura {
    indiceBody?: number
    numero?: string
    tipoDocumento?: string
    origine?: 'PROVIDER' | 'CARICAMENTO'
    daProvider?: boolean
    daCaricamento?: boolean
    ambiente?: string | null
  }

  async function inserisciFattura(
    tx: Tx,
    t: string,
    fileId: string,
    over: OpzioniFattura = {}
  ): Promise<string> {
    const origine = over.origine ?? 'CARICAMENTO'
    const [r] = await tx.$queryRawUnsafe<{ id: string }[]>(
      `INSERT INTO fatture_ricevute
         (tenant_id, file_id, indice_body, cedente_id, cedente_denominazione, tipo_documento,
          numero, data, totale, divisa, cessionario_id, dati, origine, da_provider, da_caricamento,
          ambiente)
       VALUES ($1::uuid, $2::uuid, $3::smallint, 'IT01234567890', 'Trasporti SRL', $4, $5,
          '2026-03-15'::date, 122.00, 'EUR', 'IT09876543210', '{}'::jsonb,
          $6::origine_fattura_ricevuta, $7::boolean, $8::boolean, $9)
       RETURNING id::text AS id`,
      t,
      fileId,
      over.indiceBody ?? 0,
      over.tipoDocumento ?? 'TD01',
      over.numero ?? '1',
      origine,
      over.daProvider ?? origine === 'PROVIDER',
      over.daCaricamento ?? origine === 'CARICAMENTO',
      over.ambiente ?? null
    )
    return r.id
  }

  const nuovaFattura = (t: string, over: OpzioniFattura = {}) =>
    comeApp(t, async tx => {
      const fileId = await inserisciFile(tx, t)
      return { fileId, id: await inserisciFattura(tx, t, fileId, over) }
    })

  const esegui = (t: string, sql: string, id: string) =>
    comeApp(t, tx => tx.$executeRawUnsafe(sql, id))

  afterAll(async () => {
    await cancellaAziendeDiProva(owner, tenantCreati)
    await owner.$disconnect()
    await app.$disconnect()
  })

  it('eventi SDI: la ricerca per id della fattura del provider usa il suo indice', async () => {
    const piano = await owner.$transaction(async tx => {
      await tx.$executeRawUnsafe('SET LOCAL enable_seqscan = off')
      return tx.$queryRawUnsafe<{ 'QUERY PLAN': string }[]>(
        `EXPLAIN SELECT 1 FROM eventi_sdi_ricevuti
          WHERE tenant_id = gen_random_uuid() AND provider = 'fake'
            AND corpo->>'tipoEvento' = 'FATTURA_RICEVUTA'
            AND left(corpo->>'idFatturaProvider', 200) = ANY(ARRAY(
              SELECT left(x, 200) FROM unnest(ARRAY['a','b']) x))`
      )
    })
    expect(piano.map(r => r['QUERY PLAN']).join('\n')).toContain(
      'eventi_sdi_ricevuti_id_fattura_idx'
    )
  })

  it('eventi SDI: un id di fattura lunghissimo si salva lo stesso', async () => {
    const t = await azienda()
    // Casuale: un testo ripetuto si comprime e starebbe comunque nel limite di una voce di indice.
    const id = randomBytes(20_000).toString('hex')
    await owner.eventoSdiRicevuto.create({
      data: {
        tenantId: t,
        provider: 'fake',
        idEventoProvider: 'lungo',
        corpo: { tipoEvento: 'FATTURA_RICEVUTA', idFatturaProvider: id },
      },
    })
    expect(await owner.eventoSdiRicevuto.count({ where: { tenantId: t } })).toBe(1)
  })

  it('le due tabelle hanno RLS e FORCE', async () => {
    const righe = await owner.$queryRawUnsafe<
      { relname: string; relrowsecurity: boolean; relforcerowsecurity: boolean }[]
    >(
      `SELECT relname, relrowsecurity, relforcerowsecurity FROM pg_class
       WHERE relname = ANY($1::text[]) AND relkind = 'r' ORDER BY relname`,
      DUE_TABELLE
    )
    expect(righe).toEqual(
      DUE_TABELLE.map(relname => ({
        relname,
        relrowsecurity: true,
        relforcerowsecurity: true,
      }))
    )
  })

  it("un'azienda non vede le fatture di un'altra", async () => {
    const a = await azienda()
    const b = await azienda()
    await nuovaFattura(a)
    for (const tabella of DUE_TABELLE) {
      const conteggio = async (t: string) => {
        const [r] = await comeApp(t, tx =>
          tx.$queryRawUnsafe<{ n: number }[]>(
            `SELECT count(*)::int AS n FROM ${tabella} WHERE tenant_id = $1::uuid`,
            a
          )
        )
        return r.n
      }
      expect({ tabella, n: await conteggio(b) }).toEqual({ tabella, n: 0 })
      expect({ tabella, n: await conteggio(a) }).toEqual({ tabella, n: 1 })
    }
    await expect(comeApp(b, tx => inserisciFile(tx, a))).rejects.toThrow(
      /row-level security|42501/i
    )
  })

  it('una fattura non può puntare al file di un’altra azienda', async () => {
    const a = await azienda()
    const b = await azienda()
    const fileDiA = await comeApp(a, tx => inserisciFile(tx, a))
    await expect(comeApp(b, tx => inserisciFattura(tx, b, fileDiA))).rejects.toThrow(
      /23503|foreign key/i
    )
  })

  it('il file archiviato non si modifica né si cancella', async () => {
    const t = await azienda()
    const fileId = await comeApp(t, tx => inserisciFile(tx, t))
    const modifica = `UPDATE file_fatture_ricevute SET nome_file = 'x' WHERE id = $1::uuid`
    const cancella = `DELETE FROM file_fatture_ricevute WHERE id = $1::uuid`
    // Il ruolo applicativo non ha il privilegio; il proprietario e' fermato dal trigger.
    await expect(esegui(t, modifica, fileId)).rejects.toThrow(/42501|permission denied/i)
    await expect(esegui(t, cancella, fileId)).rejects.toThrow(/42501|permission denied/i)
    await expect(owner.$executeRawUnsafe(modifica, fileId)).rejects.toThrow(/non si modifica/)
    await expect(owner.$executeRawUnsafe(cancella, fileId)).rejects.toThrow(/non si cancella/)
  })

  it('la fattura archiviata non si cancella', async () => {
    const t = await azienda()
    const { id } = await nuovaFattura(t)
    const cancella = `DELETE FROM fatture_ricevute WHERE id = $1::uuid`
    await expect(esegui(t, cancella, id)).rejects.toThrow(/42501|permission denied/i)
    await expect(owner.$executeRawUnsafe(cancella, id)).rejects.toThrow(/non si cancella/)
  })

  it('le due tabelle non si svuotano, neppure dal proprietario', async () => {
    // Insieme: da solo il TRUNCATE dei file si ferma prima, sulla chiave esterna.
    for (const sql of [
      'TRUNCATE fatture_ricevute',
      'TRUNCATE file_fatture_ricevute, fatture_ricevute',
    ]) {
      await expect(owner.$executeRawUnsafe(sql)).rejects.toThrow(/non si svuota/)
    }
  })

  it('la chiave (cedente, tipo, numero, data) è unica per azienda', async () => {
    const a = await azienda()
    const b = await azienda()
    await nuovaFattura(a)
    await expect(nuovaFattura(a)).rejects.toThrow(/23505|unique/i)
    await expect(nuovaFattura(a, { tipoDocumento: 'TD04' })).resolves.toBeDefined()
    await expect(nuovaFattura(b)).resolves.toBeDefined()
  })

  it('una fattura di prova e una vera con la stessa chiave convivono, una per tipo', async () => {
    const t = await azienda()
    const prova = { origine: 'PROVIDER' as const, ambiente: 'SANDBOX' }
    const { fileId } = await nuovaFattura(t, prova)
    // Anche dallo stesso file: il contenuto e' lo stesso byte per byte.
    await comeApp(t, tx =>
      inserisciFattura(tx, t, fileId, { origine: 'PROVIDER', ambiente: 'PRODUZIONE' })
    )
    await expect(nuovaFattura(t, prova)).rejects.toThrow(/23505|unique/i)
    await expect(nuovaFattura(t)).rejects.toThrow(/23505|unique/i)
  })

  it('ambiente: solo quelli noti, e solo per una fattura arrivata dal provider', async () => {
    const t = await azienda()
    await expect(nuovaFattura(t, { origine: 'PROVIDER', ambiente: 'ALTRO' })).rejects.toThrow(
      'fatture_ricevute_ambiente_ammesso'
    )
    await expect(nuovaFattura(t, { ambiente: 'SANDBOX' })).rejects.toThrow(
      'fatture_ricevute_ambiente_solo_provider'
    )
  })

  it('un body di un file si archivia una volta sola', async () => {
    const t = await azienda()
    const { fileId } = await nuovaFattura(t)
    await expect(
      comeApp(t, tx => inserisciFattura(tx, t, fileId, { numero: '2' }))
    ).rejects.toThrow(/23505|unique/i)
    await expect(
      comeApp(t, tx => inserisciFattura(tx, t, fileId, { numero: '2', indiceBody: 1 }))
    ).resolves.toBeDefined()
  })

  it('i canali passano solo da false a true', async () => {
    const t = await azienda()
    const { id } = await nuovaFattura(t, { origine: 'PROVIDER', ambiente: 'SANDBOX' })
    await expect(
      esegui(
        t,
        `UPDATE fatture_ricevute SET da_caricamento = true, updated_at = now() WHERE id = $1::uuid`,
        id
      )
    ).resolves.toBe(1)
    for (const assegnazione of [
      'da_provider = false',
      'da_caricamento = false',
      `numero = '9'`,
      `dati = '{"a":1}'::jsonb`,
      `origine = 'CARICAMENTO'`,
      'caricata_da = gen_random_uuid()',
      `ambiente = 'PRODUZIONE'`,
      'ambiente = NULL',
    ]) {
      await expect(
        esegui(t, `UPDATE fatture_ricevute SET ${assegnazione} WHERE id = $1::uuid`, id)
      ).rejects.toThrow(/solo i canali/)
    }
  })

  it('un file oltre 5 MB è rifiutato', async () => {
    const t = await azienda()
    await expect(
      comeApp(t, tx => inserisciFile(tx, t, { contenuto: Buffer.alloc(5_242_880) }))
    ).resolves.toBeDefined()
    await expect(
      comeApp(t, tx => inserisciFile(tx, t, { contenuto: Buffer.alloc(5_242_881) }))
    ).rejects.toThrow(/file_fatture_ricevute_contenuto_massimo/)
  })

  it('impronta, dimensione e provenienza del file sono coerenti', async () => {
    const t = await azienda()
    const rifiuta = (over: OpzioniFile, vincolo: string) =>
      expect(comeApp(t, tx => inserisciFile(tx, t, over))).rejects.toThrow(vincolo)
    await rifiuta({ sha256: 'z'.repeat(64) }, 'file_fatture_ricevute_sha256_hex')
    await rifiuta({ sha256: sha('altro contenuto') }, 'file_fatture_ricevute_sha256_verificato')
    await rifiuta({ dimensione: 1 }, 'file_fatture_ricevute_dimensione_coerente')
    await rifiuta({ provider: 'fake' }, 'file_fatture_ricevute_provider_in_coppia')
    await rifiuta({ idProvider: 'p-1' }, 'file_fatture_ricevute_provider_in_coppia')
    await rifiuta({ origine: 'PROVIDER' }, 'file_fatture_ricevute_origine_provider')
    await rifiuta({ provider: 'fake', idProvider: 'p-1' }, 'file_fatture_ricevute_origine_provider')
    await rifiuta(
      { origine: 'PROVIDER', provider: 'altro', idProvider: 'p-1' },
      'file_fatture_ricevute_provider_ammesso'
    )
  })

  it('lo stesso file o lo stesso id del provider entrano una volta sola per azienda', async () => {
    const t = await azienda()
    const contenuto = Buffer.from('<uguale/>')
    const daProvider = { origine: 'PROVIDER' as const, provider: 'fake', idProvider: 'p-1' }
    await comeApp(t, tx => inserisciFile(tx, t, { ...daProvider, contenuto }))
    await expect(comeApp(t, tx => inserisciFile(tx, t, { contenuto }))).rejects.toThrow(
      /23505|unique/i
    )
    await expect(comeApp(t, tx => inserisciFile(tx, t, daProvider))).rejects.toThrow(
      /23505|unique/i
    )
  })

  it('tipo documento e canale di origine sono controllati', async () => {
    const t = await azienda()
    await expect(nuovaFattura(t, { tipoDocumento: 'XX01' })).rejects.toThrow(
      'fatture_ricevute_tipo_documento'
    )
    await expect(nuovaFattura(t, { origine: 'PROVIDER', daProvider: false })).rejects.toThrow(
      /fatture_ricevute_(almeno_un_canale|origine_coerente)/
    )
    await expect(
      nuovaFattura(t, { origine: 'CARICAMENTO', daCaricamento: false, daProvider: true })
    ).rejects.toThrow('fatture_ricevute_origine_coerente')
  })

  it("la cancellazione dell'azienda porta via file e fatture", async () => {
    const t = await azienda()
    await nuovaFattura(t)
    await cancellaAziendeDiProva(owner, t)
    for (const tabella of DUE_TABELLE) {
      const [r] = await owner.$queryRawUnsafe<{ n: number }[]>(
        `SELECT count(*)::int AS n FROM ${tabella} WHERE tenant_id = $1::uuid`,
        t
      )
      expect({ tabella, n: r.n }).toEqual({ tabella, n: 0 })
    }
  })
})
