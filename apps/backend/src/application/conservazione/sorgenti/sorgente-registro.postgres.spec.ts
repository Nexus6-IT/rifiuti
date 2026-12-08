/**
 * Sorgente REGISTRO (C5) contro un Postgres reale, COME `wasteflow_app` (RLS ENABLE+FORCE): quali esportazioni
 * entrano, che cosa e' il documento, i metadati della catena. Dati sintetici.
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

import { readFileSync } from 'fs'
import { join } from 'path'
import { gzipSync } from 'zlib'
import { TenantContext } from '../../../core/context/tenant-context'
import {
  PrismaService,
  creaPrismaServiceApplicativo,
} from '../../../infrastructure/persistence/prisma.service'
import { cancellaAziendeDiProva } from '../../../test-support/cancella-azienda-di-prova'
import {
  XML_REGISTRO,
  creaAziendaRegistro,
  creaEsportazione,
  sha,
} from '../../../test-support/conservazione-di-test'
import type { ContestoSorgente } from './sorgente'
import { SorgenteRegistro, leggiContenutiRegistro } from './sorgente-registro'

describe('SorgenteRegistro — Postgres reale', () => {
  const owner = new PrismaClient({ datasourceUrl: urlProprietario })
  let app: PrismaService
  const tenantCreati: string[] = []
  const sorgente = new SorgenteRegistro()

  const ctx = (tenantId: string, dataInizio = '2026-01-01'): ContestoSorgente => ({
    tenantId,
    dataInizio: new Date(`${dataInizio}T00:00:00.000Z`),
    titolare: { partitaIva: '12345678903', codiceFiscale: null },
  })
  const nelTenant = <R>(tenantId: string, fn: (tx: PrismaService) => Promise<R>) =>
    TenantContext.run({ tenantId }, async () => await app.$transaction(async tx => fn(tx as never)))

  beforeAll(async () => {
    app = creaPrismaServiceApplicativo()
    await app.onModuleInit()
  })
  afterAll(async () => {
    if (tenantCreati.length > 0) await cancellaAziendeDiProva(owner, tenantCreati)
    await app.onModuleDestroy()
    await owner.$disconnect()
  })

  async function azienda() {
    const s = await creaAziendaRegistro(owner, { annotazioni: 6 })
    tenantCreati.push(s.tenantId)
    return s
  }

  it('T0: sha256_file e` calcolato sull`XML decompresso, non sul gzip (lo dicono i sorgenti dell`esportazione)', () => {
    const base = join(__dirname, '../../rentri/registro')
    const costruisci = readFileSync(join(base, 'costruisci-esportazione-registro.ts'), 'utf8')
    const genera = readFileSync(
      join(base, 'genera-esportazione-registro-rentri.use-case.ts'),
      'utf8'
    )
    expect(costruisci).toContain(
      "sha256File: createHash('sha256').update(firmato.xml, 'utf8').digest('hex')"
    )
    expect(genera).toContain('sha256File: costruita.sha256File')
    expect(genera).toContain('xml: comprimiXml(costruita.xml)')
  })

  it('entrano solo le esportazioni validate da RENTRI (D2) e solo dalla data di inizio (D3)', async () => {
    const s = await azienda()
    // validata ma prima della data di inizio (la catena parte da qui)
    await creaEsportazione(owner, s, {
      anno: 2025,
      da: 1,
      a: 1,
      dataCreazione: new Date('2025-12-31T22:30:00Z'),
    })
    const validata = await creaEsportazione(owner, s, { anno: 2026, da: 1, a: 2 })
    const conAvvisi = await creaEsportazione(owner, s, {
      da: 3,
      a: 4,
      stato: 'VALIDATA_CON_AVVISI',
    })
    for (const stato of [
      'GENERATA',
      'IN_VALIDAZIONE',
      'RIFIUTATA',
      'VALIDAZIONE_NON_DISPONIBILE',
    ]) {
      await creaEsportazione(owner, s, { stato })
    }
    const { candidati } = await nelTenant(s.tenantId, tx => sorgente.elenca(tx, ctx(s.tenantId)))
    expect(candidati.map(c => c.sorgenteId).sort()).toEqual([validata, conAvvisi].sort())
    expect(candidati[0].chiave).toBe(`REGISTRO:esportazione:${candidati[0].sorgenteId}`)
  })

  it('il filtro della data di inizio e` in ora italiana: le 00:30 del 1 gennaio (23:30 UTC) sono dentro (B1)', async () => {
    const s = await azienda()
    const id = await creaEsportazione(owner, s, {
      dataCreazione: new Date('2025-12-31T23:30:00Z'),
    })
    const { candidati } = await nelTenant(s.tenantId, tx => sorgente.elenca(tx, ctx(s.tenantId)))
    expect(candidati.map(c => c.sorgenteId)).toEqual([id])
  })

  it('il documento e` l`XML decompresso; l`impronta e` quella dell`XML; metadati della catena e scadenza', async () => {
    const s = await azienda()
    const prima = await creaEsportazione(owner, s, { da: 1, a: 3 })
    const seconda = await creaEsportazione(owner, s, {
      da: 4,
      a: 6,
      dataCreazione: new Date('2026-04-30T10:00:00Z'),
    })
    const esiti = await nelTenant(s.tenantId, async tx => {
      const { candidati } = await sorgente.elenca(tx, ctx(s.tenantId))
      return await sorgente.costruisci(tx, ctx(s.tenantId), candidati)
    })
    expect(esiti).toHaveLength(2)
    const e2 = esiti.find(
      e => e.tipo === 'PRONTO' && e.pacchetto.documenti[0].sorgenteId === seconda
    )
    if (e2?.tipo !== 'PRONTO') throw new Error('atteso PRONTO')
    const doc = e2.pacchetto.documenti[0]
    expect(doc.contenuto.toString('utf8')).toBe(XML_REGISTRO)
    expect(sha(doc.contenuto)).toBe(sha(Buffer.from(XML_REGISTRO, 'utf8')))
    expect(doc.tipoMime).toBe('application/xml')
    expect(doc.sorgenteTabella).toBe('esportazioni_registro_rentri')
    expect(doc.metadatiTipo).toMatchObject({
      anno: 2026,
      progressivo_da: 4,
      progressivo_a: 6,
      numero_registrazioni: 3,
      esportazione_precedente_id: prima,
    })
    expect(doc.metadatiTipo['unita_locale']).toMatch(/^OP0001EX/)
    expect(String(doc.metadatiTipo['transazione_validazione_id'])).toHaveLength(36)
    // periodo = prima e ultima registrazione dell'esportazione (le annotazioni di prova sono tutte del 1 marzo)
    expect(e2.pacchetto.periodoDa.toISOString().slice(0, 10)).toBe('2026-03-01')
    // prima registrazione dell'anno 1 marzo 2026 -> 12 mesi meno un giorno
    expect(e2.pacchetto.scadenza?.toISOString().slice(0, 10)).toBe('2027-02-28')
  })

  it('l`impronta della riga che non corrisponde all`XML decompresso non entra (SHA_NON_CORRISPONDE)', async () => {
    const s = await azienda()
    const id = await creaEsportazione(owner, s, { sha256File: sha('altro') })
    const [esito] = await nelTenant(s.tenantId, tx =>
      sorgente.costruisci(tx, ctx(s.tenantId), [
        { chiave: `REGISTRO:esportazione:${id}`, sorgenteId: id },
      ])
    )
    expect(esito).toEqual({
      tipo: 'SALTATO',
      chiave: `REGISTRO:esportazione:${id}`,
      motivo: 'SHA_NON_CORRISPONDE',
    })
  })

  it('RLS: un`altra azienda non vede le esportazioni e non ne legge i byte', async () => {
    const a = await azienda()
    const b = await azienda()
    const id = await creaEsportazione(owner, a)
    const elenco = await nelTenant(b.tenantId, tx => sorgente.elenca(tx, ctx(b.tenantId)))
    expect(elenco.candidati).toHaveLength(0)
    const byte = await nelTenant(b.tenantId, tx => leggiContenutiRegistro(tx, a.tenantId, [id]))
    expect(byte.size).toBe(0)
  })

  it('un gzip illeggibile non produce byte', async () => {
    const s = await azienda()
    const id = await creaEsportazione(owner, s)
    // il trigger di immutabilita' vieta di toccare `xml`: si prova il lettore su una riga nuova con byte non gzip
    const r = await owner.esportazioneRegistroRentri.create({
      data: {
        tenantId: s.tenantId,
        registroId: s.registroId,
        anno: 2026,
        progressivoDa: 10,
        progressivoA: 10,
        numeroRegistrazioni: 1,
        dataCreazione: new Date('2026-05-01T00:00:00Z'),
        sha256File: sha('x'),
        xml: Buffer.from('non e` un gzip'),
        firmato: true,
        digestValue: 'ZGlnZXN0',
        certificatoSha256: sha('cert'),
        precedenteId: id,
        creataDa: id,
      },
    })
    const byte = await nelTenant(s.tenantId, tx =>
      leggiContenutiRegistro(tx, s.tenantId, [r.id, id])
    )
    expect([...byte.keys()]).toEqual([id])
    expect(gzipSync(Buffer.from(XML_REGISTRO)).length).toBeGreaterThan(0)
  })
})
