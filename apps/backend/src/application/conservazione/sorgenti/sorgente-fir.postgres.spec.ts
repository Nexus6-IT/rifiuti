/**
 * Sorgente FIR (C5) contro un Postgres reale, COME `wasteflow_app`: l'xFIR dei formulari in stato finale (D4: i
 * cartacei restano fuori), l'ultima versione AUTOMATICA, la chiave per xFIR. Dati sintetici.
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

import { TenantContext } from '../../../core/context/tenant-context'
import {
  PrismaService,
  creaPrismaServiceApplicativo,
} from '../../../infrastructure/persistence/prisma.service'
import { cancellaAziendeDiProva } from '../../../test-support/cancella-azienda-di-prova'
import { creaAziendaRegistro, creaFir, creaXfir } from '../../../test-support/conservazione-di-test'
import type { ContestoSorgente } from './sorgente'
import { SorgenteFir, chiaveFir, leggiContenutiFir } from './sorgente-fir'

describe('SorgenteFir — Postgres reale', () => {
  const owner = new PrismaClient({ datasourceUrl: urlProprietario })
  let app: PrismaService
  const tenantCreati: string[] = []
  const sorgente = new SorgenteFir()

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
    const s = await creaAziendaRegistro(owner, { annotazioni: 1 })
    tenantCreati.push(s.tenantId)
    return s
  }

  it('solo i formulari in stato finale con un xFIR finale (anche MANUALE); un FIR senza xFIR non produce nulla', async () => {
    const s = await azienda()
    const finale = await creaFir(owner, s.tenantId, s.userId, { stato: 'Accettato' })
    const parziale = await creaFir(owner, s.tenantId, s.userId, {
      stato: 'RespintoAccettatoParzialmente',
    })
    const inCorso = await creaFir(owner, s.tenantId, s.userId, { stato: 'FirmaProduttore' })
    const senzaXfir = await creaFir(owner, s.tenantId, s.userId, { stato: 'Accettato' })
    const soloManuale = await creaFir(owner, s.tenantId, s.userId, { stato: 'Accettato' })
    const x1 = await creaXfir(owner, s.tenantId, finale.firId)
    const x2 = await creaXfir(owner, s.tenantId, parziale.firId)
    await creaXfir(owner, s.tenantId, inCorso.firId)
    const xm = await creaXfir(owner, s.tenantId, soloManuale.firId, { origine: 'MANUALE' })
    expect(senzaXfir.firId).toBeDefined()
    const { candidati } = await nelTenant(s.tenantId, tx => sorgente.elenca(tx, ctx(s.tenantId)))
    expect(candidati.map(c => c.sorgenteId).sort()).toEqual([x1.id, x2.id, xm.id].sort())
    expect(candidati.find(c => c.sorgenteId === x1.id)?.chiave).toBe(chiaveFir(finale.firId, x1.id))
  })

  it('di un formulario conta l`ultima versione in stato finale, qualunque sia l`origine (A1)', async () => {
    const s = await azienda()
    const f = await creaFir(owner, s.tenantId, s.userId)
    await creaXfir(owner, s.tenantId, f.firId, {
      testo: 'vecchia',
      scaricatoIl: new Date('2026-02-01T00:00:00Z'),
    })
    const manuale = await creaXfir(owner, s.tenantId, f.firId, {
      testo: 'manuale',
      origine: 'MANUALE',
      scaricatoIl: new Date('2026-04-01T00:00:00Z'),
    })
    // una versione piu` recente ma NON finale non sostituisce quella finale
    await creaXfir(owner, s.tenantId, f.firId, {
      testo: 'parziale',
      stato: 'FirmaProduttore',
      scaricatoIl: new Date('2026-05-01T00:00:00Z'),
    })
    const { candidati } = await nelTenant(s.tenantId, tx => sorgente.elenca(tx, ctx(s.tenantId)))
    expect(candidati.map(c => c.sorgenteId)).toEqual([manuale.id])
  })

  it('G2: due righe con lo stesso hash (riscarico 0 e 1): candidata quella con il riscarico piu alto, anche se la vecchia e` piu recente per data', async () => {
    const s = await azienda()
    const f = await creaFir(owner, s.tenantId, s.userId, { stato: 'Accettato' })
    const vecchia = await creaXfir(owner, s.tenantId, f.firId, {
      testo: 'riscarico',
      scaricatoIl: new Date('2026-12-05T10:00:00Z'),
    })
    const [nuova] = await owner.$queryRawUnsafe<{ id: string }[]>(
      `INSERT INTO fir_xfir_rentri
         (tenant_id, fir_id, numero_fir, contenuto, sha256, dimensione, nome_file, stato_formulario, origine,
          riscarico, scaricato_il, created_at)
       SELECT tenant_id, fir_id, numero_fir, $3, sha256, dimensione, nome_file, stato_formulario, 'MANUALE', 1,
              '2026-12-01T10:00:00Z', '2026-12-01T10:00:00Z'
       FROM fir_xfir_rentri WHERE id = $1::uuid AND tenant_id = $2::uuid
       RETURNING id::text AS id`,
      vecchia.id,
      s.tenantId,
      vecchia.contenuto
    )
    const { candidati } = await nelTenant(s.tenantId, tx => sorgente.elenca(tx, ctx(s.tenantId)))
    expect(candidati).toHaveLength(1)
    expect(candidati[0].sorgenteId).toBe(nuova.id)
    expect(candidati[0].chiave).toBe(chiaveFir(f.firId, nuova.id))
    // Un hash DIVERSO e piu recente (l'ente ha cambiato l'xFIR) vince come prima, anche contro un riscarico piu alto.
    const ultima = await creaXfir(owner, s.tenantId, f.firId, {
      scaricatoIl: new Date('2026-12-07T10:00:00Z'),
    })
    const dopo = await nelTenant(s.tenantId, tx => sorgente.elenca(tx, ctx(s.tenantId)))
    expect(dopo.candidati.map(c => c.sorgenteId)).toEqual([ultima.id])
  })

  it('un xFIR finale solo MANUALE si conserva (A1)', async () => {
    const s = await azienda()
    const f = await creaFir(owner, s.tenantId, s.userId)
    const x = await creaXfir(owner, s.tenantId, f.firId, { origine: 'MANUALE' })
    const { candidati, esclusi } = await nelTenant(s.tenantId, tx =>
      sorgente.elenca(tx, ctx(s.tenantId))
    )
    expect(candidati.map(c => c.sorgenteId)).toEqual([x.id])
    expect(esclusi).toEqual({})
  })

  it('un FIR in stato finale senza xFIR versabile finisce fra gli esclusi (FIR_SENZA_XFIR)', async () => {
    const s = await azienda()
    await creaFir(owner, s.tenantId, s.userId) // finale, nessun xFIR
    const parziale = await creaFir(owner, s.tenantId, s.userId)
    await creaXfir(owner, s.tenantId, parziale.firId, { stato: 'FirmaProduttore' }) // xFIR non finale
    const ok = await creaFir(owner, s.tenantId, s.userId)
    await creaXfir(owner, s.tenantId, ok.firId)
    await creaFir(owner, s.tenantId, s.userId, { stato: 'FirmaProduttore' }) // non finale: non e` un buco
    const { candidati, esclusi } = await nelTenant(s.tenantId, tx =>
      sorgente.elenca(tx, ctx(s.tenantId))
    )
    expect(candidati).toHaveLength(1)
    expect(esclusi).toEqual({ FIR_SENZA_XFIR: 2 })
  })

  it('il filtro della data di inizio e` in ora italiana (B1)', async () => {
    const s = await azienda()
    const f = await creaFir(owner, s.tenantId, s.userId)
    // 00:30 italiane del 1 gennaio = 23:30 UTC del 31 dicembre: dentro
    const x = await creaXfir(owner, s.tenantId, f.firId, {
      creatoIl: new Date('2025-12-31T23:30:00Z'),
    })
    const { candidati } = await nelTenant(s.tenantId, tx => sorgente.elenca(tx, ctx(s.tenantId)))
    expect(candidati.map(c => c.sorgenteId)).toEqual([x.id])
  })

  it('solo gli xFIR creati dalla data di inizio (D3)', async () => {
    const s = await azienda()
    const f = await creaFir(owner, s.tenantId, s.userId)
    await creaXfir(owner, s.tenantId, f.firId, { creatoIl: new Date('2025-12-31T10:00:00Z') })
    const { candidati } = await nelTenant(s.tenantId, tx => sorgente.elenca(tx, ctx(s.tenantId)))
    expect(candidati).toHaveLength(0)
  })

  it('il documento e` lo ZIP byte per byte, con i metadati del formulario e il ruolo dell`azienda', async () => {
    const s = await azienda()
    const f = await creaFir(owner, s.tenantId, s.userId, {
      produttorePiva: '12345678903',
      trasportatorePiva: '22222222222',
      destinatarioPiva: '33333333333',
    })
    const x = await creaXfir(owner, s.tenantId, f.firId, { stato: 'Accettato' })
    const esiti = await nelTenant(s.tenantId, async tx => {
      const { candidati } = await sorgente.elenca(tx, ctx(s.tenantId))
      return await sorgente.costruisci(tx, ctx(s.tenantId), candidati)
    })
    const e = esiti[0]
    if (e?.tipo !== 'PRONTO') throw new Error('atteso PRONTO')
    const doc = e.pacchetto.documenti[0]
    expect(doc.contenuto.equals(x.contenuto)).toBe(true)
    expect(doc.tipoMime).toBe('application/zip')
    expect(doc.sorgenteTabella).toBe('fir_xfir_rentri')
    expect(doc.metadatiTipo).toMatchObject({
      numero_fir: f.numero,
      produttore_id_fiscale: '12345678903',
      trasportatore_id_fiscale: '22222222222',
      destinatario_id_fiscale: '33333333333',
      stato_ente: 'Accettato',
      ruolo_azienda: 'PRODUTTORE',
    })
    expect(e.pacchetto.scadenza).toBeNull()
  })

  it('RLS: un`altra azienda non vede gli xFIR', async () => {
    const a = await azienda()
    const b = await azienda()
    const f = await creaFir(owner, a.tenantId, a.userId)
    const x = await creaXfir(owner, a.tenantId, f.firId)
    expect(
      (await nelTenant(b.tenantId, tx => sorgente.elenca(tx, ctx(b.tenantId)))).candidati
    ).toHaveLength(0)
    expect(
      (await nelTenant(b.tenantId, tx => leggiContenutiFir(tx, a.tenantId, [x.id]))).size
    ).toBe(0)
  })
})
