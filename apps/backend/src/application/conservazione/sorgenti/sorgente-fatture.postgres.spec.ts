/**
 * Sorgente FATTURA (C5) contro un Postgres reale, COME `wasteflow_app`: solo le DEFINITIVE emesse con esito fiscale
 * definitivo, l'XML piu' le notifiche in ordine di ricezione, il canale ESTERNO per le emesse a mano. Dati sintetici.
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
import {
  creaFattura,
  creaScenarioFatturazione,
  partitaIvaUnica,
  sha,
} from '../../../test-support/conservazione-di-test'
import { pulisciTenantDiTest } from '../../../test-support/legami-di-test'
import type { ContestoSorgente } from './sorgente'
import { SorgenteFatture, leggiContenutiFattura, leggiContenutiNotifica } from './sorgente-fatture'

describe('SorgenteFatture — Postgres reale', () => {
  const owner = new PrismaClient({ datasourceUrl: urlProprietario })
  let app: PrismaService
  const tenantCreati: string[] = []
  const sorgente = new SorgenteFatture()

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
    await pulisciTenantDiTest(owner, tenantCreati)
    await app.onModuleDestroy()
    await owner.$disconnect()
  })

  async function azienda() {
    const t = await owner.tenant.create({
      data: {
        partitaIva: partitaIvaUnica(),
        ragioneSociale: 'Fatture Conservazione SRL',
        country: 'IT',
      },
    })
    tenantCreati.push(t.id)
    const sc = await creaScenarioFatturazione(owner, t.id)
    return { tenantId: t.id, registroIvaId: sc.registroIvaId }
  }

  const elencaECostruisci = (tenantId: string) =>
    nelTenant(tenantId, async tx => {
      const elenco = await sorgente.elenca(tx, ctx(tenantId))
      const esiti = await sorgente.costruisci(tx, ctx(tenantId), elenco.candidati)
      return { elenco, esiti }
    })

  it('entrano solo le DEFINITIVE emesse; BOZZA, ANNULLATO e DEFINITIVO non emesso restano fuori', async () => {
    const az = await azienda()
    const ok = await creaFattura(owner, az.tenantId, az.registroIvaId)
    await creaFattura(owner, az.tenantId, az.registroIvaId, { stato: 'BOZZA' })
    await creaFattura(owner, az.tenantId, az.registroIvaId, { stato: 'ANNULLATO' })
    await creaFattura(owner, az.tenantId, az.registroIvaId, { emessa: false })
    const { elenco } = await elencaECostruisci(az.tenantId)
    expect(elenco.candidati.map(c => c.sorgenteId)).toEqual([ok.documentoId])
  })

  it('solo dalla data di inizio (data del documento)', async () => {
    const az = await azienda()
    await creaFattura(owner, az.tenantId, az.registroIvaId, { dataDocumento: '2025-12-31' })
    const { elenco } = await elencaECostruisci(az.tenantId)
    expect(elenco.candidati).toHaveLength(0)
  })

  it('emessa a mano (nessuna trasmissione): solo l`XML, canale ESTERNO', async () => {
    const az = await azienda()
    const f = await creaFattura(owner, az.tenantId, az.registroIvaId)
    const { esiti } = await elencaECostruisci(az.tenantId)
    const e = esiti[0]
    if (e?.tipo !== 'PRONTO') throw new Error('atteso PRONTO')
    expect(e.pacchetto.documenti).toHaveLength(1)
    const d = e.pacchetto.documenti[0]
    expect(d.contenuto.equals(f.xml)).toBe(true)
    expect(d.sorgenteTabella).toBe('documenti_fattura')
    expect(d.metadatiTipo).toMatchObject({
      canale: 'ESTERNO',
      tipo_documento_td: 'TD01',
      cedente_piva: '01234567897',
      cessionario_piva: '09876543210',
      data: '2026-03-15',
    })
    expect(d.metadatiTipo['nome_file_sdi']).toBeUndefined()
    // 3 mesi dopo il 31/10/2027
    expect(e.pacchetto.scadenza?.toISOString().slice(0, 10)).toBe('2028-01-31')
  })

  it('con SDI: XML piu` notifiche con file, in ordine di ricezione, e i metadati SDI', async () => {
    const az = await azienda()
    await creaFattura(owner, az.tenantId, az.registroIvaId, {
      trasmissioni: [
        {
          stato: 'ACCETTATA',
          idSdi: '777',
          notifiche: [
            { tipo: 'RC', testo: '<RC>prima</RC>' },
            { tipo: 'NE', testo: '<NE>seconda</NE>' },
          ],
        },
      ],
    })
    const { esiti } = await elencaECostruisci(az.tenantId)
    const e = esiti[0]
    if (e?.tipo !== 'PRONTO') throw new Error('atteso PRONTO')
    const docs = e.pacchetto.documenti
    expect(docs.map(d => d.sorgenteTabella)).toEqual([
      'documenti_fattura',
      'notifiche_sdi',
      'notifiche_sdi',
    ])
    expect(docs.slice(1).map(d => d.contenuto.toString())).toEqual([
      '<RC>prima</RC>',
      '<NE>seconda</NE>',
    ])
    expect(docs[0].metadatiTipo).toMatchObject({ canale: 'SDI', esito: 'EMESSA', id_sdi: '777' })
    expect(String(docs[0].metadatiTipo['nome_file_sdi'])).toMatch(/^IT01234567897_/)
    expect(new Set(docs.map(d => d.nomeFile)).size).toBe(3)
  })

  it('rifiutata dal committente: esito RIFIUTATA_DAL_COMMITTENTE', async () => {
    const az = await azienda()
    await creaFattura(owner, az.tenantId, az.registroIvaId, {
      trasmissioni: [{ stato: 'RIFIUTATA' }],
    })
    const { esiti } = await elencaECostruisci(az.tenantId)
    const e = esiti[0]
    if (e?.tipo !== 'PRONTO') throw new Error('atteso PRONTO')
    expect(e.pacchetto.documenti[0].metadatiTipo['esito']).toBe('RIFIUTATA_DAL_COMMITTENTE')
  })

  it('esito in corso o non emessa: niente, con il conteggio degli esclusi', async () => {
    const az = await azienda()
    await creaFattura(owner, az.tenantId, az.registroIvaId, {
      trasmissioni: [{ stato: 'INVIATA' }],
    })
    await creaFattura(owner, az.tenantId, az.registroIvaId, {
      trasmissioni: [{ stato: 'SCARTATA' }],
    })
    const { elenco } = await elencaECostruisci(az.tenantId)
    expect(elenco.candidati).toHaveLength(0)
    expect(elenco.esclusi).toEqual({ ESITO_FISCALE_NON_DEFINITIVO: 2 })
  })

  it('conta l`ULTIMA trasmissione: scartata e poi consegnata -> entra', async () => {
    const az = await azienda()
    const f = await creaFattura(owner, az.tenantId, az.registroIvaId, {
      trasmissioni: [{ stato: 'SCARTATA' }, { stato: 'CONSEGNATA' }],
    })
    const { elenco } = await elencaECostruisci(az.tenantId)
    expect(elenco.candidati.map(c => c.sorgenteId)).toEqual([f.documentoId])
  })

  it('finestra di 24 h: senza trasmissione e emessa da poco non e` ancora pronta (ne` pacchetto ne` esclusione)', async () => {
    const az = await azienda()
    await creaFattura(owner, az.tenantId, az.registroIvaId, { emessaOreFa: 1 })
    const dentro = await elencaECostruisci(az.tenantId)
    expect(dentro.elenco.candidati).toHaveLength(0)
    expect(dentro.elenco.esclusi).toEqual({})
    const vecchia = await creaFattura(owner, az.tenantId, az.registroIvaId, { emessaOreFa: 25 })
    const fuori = await elencaECostruisci(az.tenantId)
    expect(fuori.elenco.candidati.map(c => c.sorgenteId)).toEqual([vecchia.documentoId])
  })

  it('con una trasmissione la finestra non conta: entra anche se emessa da pochi minuti', async () => {
    const az = await azienda()
    const f = await creaFattura(owner, az.tenantId, az.registroIvaId, {
      emessaOreFa: 0,
      trasmissioni: [{ stato: 'CONSEGNATA' }],
    })
    const { elenco } = await elencaECostruisci(az.tenantId)
    expect(elenco.candidati.map(c => c.sorgenteId)).toEqual([f.documentoId])
  })

  it('PA (FPA12): CONSEGNATA non basta, servono l`esito del committente o la decorrenza dei termini (M2)', async () => {
    const az = await azienda()
    await creaFattura(owner, az.tenantId, az.registroIvaId, {
      formato: 'FPA12',
      trasmissioni: [{ stato: 'CONSEGNATA' }],
    })
    await creaFattura(owner, az.tenantId, az.registroIvaId, {
      formato: 'FPA12',
      trasmissioni: [{ stato: 'NON_CONSEGNATA' }],
    })
    const accettata = await creaFattura(owner, az.tenantId, az.registroIvaId, {
      formato: 'FPA12',
      trasmissioni: [{ stato: 'ACCETTATA' }],
    })
    const rifiutata = await creaFattura(owner, az.tenantId, az.registroIvaId, {
      formato: 'FPA12',
      trasmissioni: [{ stato: 'RIFIUTATA' }],
    })
    const dt = await creaFattura(owner, az.tenantId, az.registroIvaId, {
      formato: 'FPA12',
      trasmissioni: [{ stato: 'DECORSI_TERMINI' }],
    })
    // B2B: CONSEGNATA e` gia` definitiva
    const b2b = await creaFattura(owner, az.tenantId, az.registroIvaId, {
      trasmissioni: [{ stato: 'CONSEGNATA' }],
    })
    const { elenco } = await elencaECostruisci(az.tenantId)
    expect(elenco.candidati.map(c => c.sorgenteId).sort()).toEqual(
      [accettata, rifiutata, dt, b2b].map(f => f.documentoId).sort()
    )
    expect(elenco.esclusi).toEqual({ ESITO_FISCALE_NON_DEFINITIVO: 2 })
  })

  it('un XML con impronta diversa da quella registrata non entra (SHA_NON_CORRISPONDE)', async () => {
    const az = await azienda()
    const f = await creaFattura(owner, az.tenantId, az.registroIvaId)
    // Superutente con i trigger spenti per la sola transazione: simula una riga alterata fuori dall'applicazione.
    await owner.$transaction(async tx => {
      await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = replica`)
      await tx.$executeRawUnsafe(
        `UPDATE documenti_fattura SET xml_sha256 = $2 WHERE id = $1::uuid`,
        f.documentoId,
        sha('altro')
      )
    })
    const { esiti } = await elencaECostruisci(az.tenantId)
    expect(esiti[0]).toMatchObject({ tipo: 'SALTATO', motivo: 'SHA_NON_CORRISPONDE' })
  })

  it('RLS: un`altra azienda non vede ne` legge le fatture', async () => {
    const a = await azienda()
    const b = await azienda()
    const f = await creaFattura(owner, a.tenantId, a.registroIvaId, {
      trasmissioni: [{ stato: 'CONSEGNATA', notifiche: [{ tipo: 'RC', testo: '<RC/>' }] }],
    })
    expect((await elencaECostruisci(b.tenantId)).elenco.candidati).toHaveLength(0)
    expect(
      (await nelTenant(b.tenantId, tx => leggiContenutiFattura(tx, a.tenantId, [f.documentoId])))
        .size
    ).toBe(0)
    const [n] = await owner.$queryRawUnsafe<{ id: string }[]>(
      `SELECT id::text FROM notifiche_sdi WHERE tenant_id = $1::uuid`,
      a.tenantId
    )
    expect(
      (await nelTenant(b.tenantId, tx => leggiContenutiNotifica(tx, a.tenantId, [n.id]))).size
    ).toBe(0)
  })
})
