/**
 * `LetturaConservazioneService` (C7) contro un Postgres reale, COME `wasteflow_app` (RLS FORCE): elenco con filtri,
 * paginazione e numero di query costante, dettaglio, download di indice e rapporto, riepilogo, isolamento fra aziende.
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

import { createHash } from 'crypto'
import { Test } from '@nestjs/testing'
import { TenantContext } from '../../core/context/tenant-context'
import type { StatoPacchetto } from '../../domain/conservazione/codici'
import {
  PrismaService,
  creaPrismaServiceApplicativo,
} from '../../infrastructure/persistence/prisma.service'
import { cancellaAziendeDiProva } from '../../test-support/cancella-azienda-di-prova'
import {
  creaAziendaRegistro,
  creaEsportazione,
  creaFir,
  creaXfir,
} from '../../test-support/conservazione-di-test'
import { LetturaConservazioneService, tipoMimeRapporto } from './lettura-conservazione.service'
import { PreparaPacchettiService, VERIFICA_MODULO_CONSERVAZIONE } from './prepara-pacchetti.service'
import { RiprovaPacchettoService } from './riprova-pacchetto.service'

const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex')

describe('LetturaConservazioneService — Postgres reale', () => {
  const owner = new PrismaClient({ datasourceUrl: urlProprietario })
  let app: PrismaService
  let lettura: LetturaConservazioneService
  let prepara: PreparaPacchettiService
  let riprova: RiprovaPacchettoService
  const tenantCreati: string[] = []

  beforeAll(async () => {
    app = creaPrismaServiceApplicativo()
    await app.onModuleInit()
    const modulo = await Test.createTestingModule({
      providers: [
        LetturaConservazioneService,
        PreparaPacchettiService,
        RiprovaPacchettoService,
        { provide: PrismaService, useValue: app },
        { provide: VERIFICA_MODULO_CONSERVAZIONE, useValue: { attivo: async () => true } },
      ],
    }).compile()
    lettura = modulo.get(LetturaConservazioneService)
    prepara = modulo.get(PreparaPacchettiService)
    riprova = modulo.get(RiprovaPacchettoService)
  })
  afterAll(async () => {
    if (tenantCreati.length > 0) await cancellaAziendeDiProva(owner, tenantCreati)
    await app.onModuleDestroy()
    await owner.$disconnect()
  })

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

  async function portaA(id: string, stato: StatoPacchetto, rapporto?: Buffer): Promise<void> {
    for (const a of PERCORSO[stato]) {
      await owner.$executeRawUnsafe(
        `UPDATE pacchetti_conservazione SET
           stato = $2::stato_pacchetto_conservazione,
           id_versamento = CASE WHEN $2 IN ('VERSATO','CONSERVATO') THEN COALESCE(id_versamento, 'VERS-1') ELSE id_versamento END,
           rapporto = CASE WHEN $2 = 'CONSERVATO' THEN COALESCE(rapporto, $3::bytea, '\\x41'::bytea) ELSE rapporto END,
           rapporto_sha256 = CASE WHEN $2 = 'CONSERVATO' THEN COALESCE(rapporto_sha256, $4, encode(sha256('\\x41'::bytea), 'hex')) ELSE rapporto_sha256 END,
           rapporto_tipo_mime = CASE WHEN $2 = 'CONSERVATO' THEN 'application/xml' ELSE rapporto_tipo_mime END,
           rapporto_corrisponde = CASE WHEN $2 = 'CONSERVATO' THEN true ELSE rapporto_corrisponde END,
           motivo_annullamento = CASE WHEN $2 = 'ANNULLATO' THEN 'MANUALE' ELSE motivo_annullamento END,
           ultimo_errore_codice = CASE WHEN $2 IN ('RIFIUTATO','ERRORE_VERSAMENTO') THEN 'E_PROVA' ELSE ultimo_errore_codice END,
           ultimo_errore_messaggio = CASE WHEN $2 IN ('RIFIUTATO','ERRORE_VERSAMENTO') THEN 'Metadato non valido' ELSE ultimo_errore_messaggio END
         WHERE id = $1::uuid`,
        id,
        a,
        rapporto ?? null,
        rapporto ? sha(rapporto) : null
      )
    }
  }

  async function scenario() {
    const s = await creaAziendaRegistro(owner, { annotazioni: 3 })
    tenantCreati.push(s.tenantId)
    await creaEsportazione(owner, s)
    const f = await creaFir(owner, s.tenantId, s.userId)
    await creaXfir(owner, s.tenantId, f.firId)
    const esito = await prepara.preparaAzienda(s.tenantId, { creatoDa: null })
    const id = (tipo: string) => esito.pacchetti.find(p => p.tipo === tipo)?.id as string
    return { s, registro: id('REGISTRO'), fir: id('FIR') }
  }

  const conta = async <T>(fn: () => Promise<T>): Promise<number> => {
    const spia = jest.spyOn(app, '$queryRaw')
    try {
      await fn()
      return spia.mock.calls.length
    } finally {
      spia.mockRestore()
    }
  }

  it('lista: righe senza byte, con i campi di §4.8', async () => {
    const { s, registro } = await scenario()
    const r = await lettura.lista(s.tenantId)
    expect(r.totale).toBe(2)
    expect(r.elementi).toHaveLength(2)
    const riga = r.elementi.find(e => e.id === registro)!
    expect(riga).toMatchObject({
      tipo: 'REGISTRO',
      versione: 1,
      stato: 'DA_VERSARE',
      tentativi: 0,
      sostituisceId: null,
      rapportoPresente: false,
      rapportoCorrisponde: null,
      ultimoErroreCodice: null,
    })
    expect(riga.chiaveNaturale).toMatch(/^REGISTRO:/)
    expect(riga.periodoDa <= riga.periodoA).toBe(true)
    // Nessun campo con byte, in nessun punto della risposta.
    const json = JSON.stringify(r)
    expect(json).not.toContain('"indice"')
    expect(json).not.toContain('"rapporto"')
    expect(json).not.toContain('"type":"Buffer"')
  })

  it('lista: filtri per tipo, stato e periodo; paginazione', async () => {
    const { s, registro, fir } = await scenario()
    await portaA(registro, 'RIFIUTATO')
    expect((await lettura.lista(s.tenantId, { tipo: 'FIR' })).elementi.map(e => e.id)).toEqual([
      fir,
    ])
    expect(
      (await lettura.lista(s.tenantId, { stato: 'RIFIUTATO' })).elementi.map(e => e.id)
    ).toEqual([registro])
    expect((await lettura.lista(s.tenantId, { stato: 'CONSERVATO' })).totale).toBe(0)
    const [p] = (await lettura.lista(s.tenantId, { tipo: 'REGISTRO' })).elementi
    // Periodo: il pacchetto entra se il suo periodo si sovrappone all'intervallo.
    expect(
      (await lettura.lista(s.tenantId, { tipo: 'REGISTRO', da: p.periodoA, a: p.periodoA })).totale
    ).toBe(1)
    expect((await lettura.lista(s.tenantId, { tipo: 'REGISTRO', a: '1990-01-01' })).totale).toBe(0)
    expect((await lettura.lista(s.tenantId, { tipo: 'REGISTRO', da: '2099-01-01' })).totale).toBe(0)
    const p1 = await lettura.lista(s.tenantId, { dimensione: 1, pagina: 1 })
    const p2 = await lettura.lista(s.tenantId, { dimensione: 1, pagina: 2 })
    const p3 = await lettura.lista(s.tenantId, { dimensione: 1, pagina: 3 })
    expect(p1.totale).toBe(2)
    expect([...p1.elementi, ...p2.elementi].map(e => e.id).sort()).toEqual([registro, fir].sort())
    expect(p3.elementi).toEqual([])
    await expect(lettura.lista(s.tenantId, { da: '2026-13-45' })).rejects.toMatchObject({
      response: { error: 'DATA_NON_VALIDA' },
    })
  })

  it('lista: numero di query costante con 1 e con 100 pacchetti', async () => {
    const { s, registro } = await scenario()
    const unoSolo = await conta(() => lettura.lista(s.tenantId, { dimensione: 100 }))
    // 100 pacchetti in piu`: copie del registro con chiave diversa (stesso indice, quindi stessa impronta).
    await owner.$executeRawUnsafe(
      `INSERT INTO pacchetti_conservazione
         (id, tenant_id, tipo_documento, chiave_naturale, versione, conservatore, ambiente, id_archivio, periodo_da,
          periodo_a, scadenza_versamento, indice, indice_sha256, numero_documenti, dimensione_byte, updated_at)
       SELECT gen_random_uuid(), tenant_id, tipo_documento, chiave_naturale || ':copia' || g, 1, conservatore,
              ambiente, id_archivio, periodo_da, periodo_a, scadenza_versamento, indice, indice_sha256,
              numero_documenti, dimensione_byte, now()
       FROM pacchetti_conservazione, generate_series(1, 100) AS g WHERE id = $1::uuid`,
      registro
    )
    const cento = await conta(() => lettura.lista(s.tenantId, { dimensione: 100 }))
    expect(unoSolo).toBe(1)
    expect(cento).toBe(unoSolo)
    const r = await lettura.lista(s.tenantId, { dimensione: 100 })
    expect(r.totale).toBe(102)
    expect(r.elementi).toHaveLength(100)
    // Il riepilogo e il dettaglio non dipendono dal numero di pacchetti.
    expect(await conta(() => lettura.riepilogo(s.tenantId))).toBe(3)
  })

  it('sostituito: vero solo per il pacchetto che ha una versione successiva (elenco e dettaglio)', async () => {
    const { s, registro } = await scenario()
    expect((await lettura.dettaglio(s.tenantId, registro)).sostituito).toBe(false)
    await owner.$executeRawUnsafe(
      `UPDATE pacchetti_conservazione SET stato = 'IN_VERSAMENTO', prenotato_il = now() WHERE id = $1::uuid`,
      registro
    )
    await owner.$executeRawUnsafe(
      `UPDATE pacchetti_conservazione SET stato = 'RIFIUTATO', ultimo_errore_codice = 'E' WHERE id = $1::uuid`,
      registro
    )
    const nuovo = await riprova.riprova(
      s.tenantId,
      '5a5a5a5a-0000-4000-8000-0000000000aa',
      registro
    )
    expect((await lettura.dettaglio(s.tenantId, registro)).sostituito).toBe(true)
    expect((await lettura.dettaglio(s.tenantId, nuovo.id)).sostituito).toBe(false)
    const lista = await lettura.lista(s.tenantId, {})
    expect(Object.fromEntries(lista.elementi.map(e => [e.id, e.sostituito]))).toMatchObject({
      [registro]: true,
      [nuovo.id]: false,
    })
  })

  it('dettaglio: documenti (senza byte) ed eventi nell ordine di scrittura (`ordine`), anche se `creato_il` dice altro (M2)', async () => {
    const { s, registro } = await scenario()
    await owner.$executeRawUnsafe(
      `INSERT INTO eventi_pacchetto_conservazione (tenant_id, pacchetto_id, tipo, codice, creato_il)
       VALUES ($1::uuid, $2::uuid, 'TRANSITORIO', 'E0', now() + interval '1 minute'),
              ($1::uuid, $2::uuid, 'ERRORE', 'E1', now() + interval '30 seconds')`,
      s.tenantId,
      registro
    )
    const d = await lettura.dettaglio(s.tenantId, registro)
    expect(d.id).toBe(registro)
    expect(d.documenti).toHaveLength(d.numeroDocumenti)
    expect(d.documenti[0]).toMatchObject({ ordine: 1, tipoMime: 'application/xml' })
    expect(d.documenti[0].sha256).toMatch(/^[0-9a-f]{64}$/)
    expect(d.documenti[0].metadati['classe_documentale']).toBe('CL-REG')
    expect(d.conservatore).toBe('fake')
    expect(d.eventi.map(e => e.tipo)).toEqual(['CREATO', 'TRANSITORIO', 'ERRORE'])
    const json = JSON.stringify(d)
    expect(json).not.toContain('"contenuto"')
    expect(json).not.toContain('"type":"Buffer"')
  })

  it('dettaglio, indice e rapporto di un id inesistente: 404 PACCHETTO_NON_TROVATO', async () => {
    const { s } = await scenario()
    const falso = '5a5a5a5a-0000-4000-8000-0000000000ff'
    for (const fn of [
      (t: string, i: string) => lettura.dettaglio(t, i),
      (t: string, i: string) => lettura.indice(t, i),
      (t: string, i: string) => lettura.rapporto(t, i),
    ]) {
      await expect(fn(s.tenantId, falso)).rejects.toMatchObject({
        response: { error: 'PACCHETTO_NON_TROVATO' },
        status: 404,
      })
    }
  })

  it('indice: byte, impronta uguale a quella salvata, tipo MIME e nome file', async () => {
    const { s, registro } = await scenario()
    const f = await lettura.indice(s.tenantId, registro)
    const [riga] = await owner.$queryRawUnsafe<
      { indice: Buffer; indice_sha256: string; versione: number }[]
    >(
      `SELECT indice, indice_sha256, versione FROM pacchetti_conservazione WHERE id = $1::uuid`,
      registro
    )
    expect(f.contenuto.equals(Buffer.from(riga.indice))).toBe(true)
    expect(sha(f.contenuto)).toBe(riga.indice_sha256)
    expect(f.tipoMime).toContain('application/xml')
    expect(f.nomeFile).toBe(`indice-${registro}-v1.xml`)
    expect(f.contenuto.toString('utf8')).toContain('<indicePacchetto>')
  })

  it('rapporto: assente -> 404 RAPPORTO_ASSENTE; presente -> byte, MIME, nome e impronta uguale', async () => {
    const { s, registro } = await scenario()
    await expect(lettura.rapporto(s.tenantId, registro)).rejects.toMatchObject({
      response: { error: 'RAPPORTO_ASSENTE' },
      status: 404,
    })
    const xml = Buffer.from('<rapporto esito="OK"/>', 'utf8')
    await portaA(registro, 'CONSERVATO', xml)
    const f = await lettura.rapporto(s.tenantId, registro)
    expect(f.contenuto.equals(xml)).toBe(true)
    expect(sha(f.contenuto)).toBe(sha(xml))
    expect(f.tipoMime).toBe('application/xml')
    expect(tipoMimeRapporto('text/html; charset=x')).toBe('application/octet-stream')
    expect(tipoMimeRapporto('Application/PDF; q=1')).toBe('application/pdf')
    expect(f.nomeFile).toBe(`rapporto-${registro}-v1.xml`)
    const d = await lettura.dettaglio(s.tenantId, registro)
    expect(d).toMatchObject({
      stato: 'CONSERVATO',
      rapportoPresente: true,
      rapportoCorrisponde: true,
    })
  })

  it('riepilogo: conteggi per stato e tipo, prossima scadenza del registro', async () => {
    const { s, registro, fir } = await scenario()
    const vuoto = await lettura.riepilogo(s.tenantId)
    expect(vuoto.totale).toBe(2)
    expect(vuoto.perStato.DA_VERSARE).toBe(2)
    expect(vuoto.perTipo.REGISTRO.DA_VERSARE).toBe(1)
    expect(vuoto.perTipo.FIR.DA_VERSARE).toBe(1)
    expect(vuoto.perTipo.FATTURA.DA_VERSARE).toBe(0)
    expect(Object.keys(vuoto.perStato).sort()).toEqual(
      [
        'ANNULLATO',
        'CONSERVATO',
        'DA_VERSARE',
        'ERRORE_VERSAMENTO',
        'INCERTO',
        'IN_VERSAMENTO',
        'RIFIUTATO',
        'VERSATO',
      ].sort()
    )
    expect(vuoto.prossimaScadenzaRegistro?.pacchettoId).toBe(registro)
    expect(vuoto.prossimaScadenzaRegistro?.scadenza).toMatch(/^\d{4}-\d{2}-\d{2}$/)

    await portaA(fir, 'RIFIUTATO')
    await portaA(registro, 'VERSATO')
    const dopo = await lettura.riepilogo(s.tenantId)
    expect(dopo.perStato).toMatchObject({ DA_VERSARE: 0, RIFIUTATO: 1, VERSATO: 1 })
    expect(dopo.perTipo.FIR.RIFIUTATO).toBe(1)
    expect(dopo.perTipo.REGISTRO.VERSATO).toBe(1)
    // Il registro versato non ha piu` una scadenza da rispettare.
    expect(dopo.prossimaScadenzaRegistro).toBeNull()
  })

  it('R2-M1: RIFIUTATO e ANNULLATO non definiscono la prossima scadenza del registro', async () => {
    const { s, registro } = await scenario()
    await portaA(registro, 'RIFIUTATO')
    expect((await lettura.riepilogo(s.tenantId)).prossimaScadenzaRegistro).toBeNull()
    const altro = await scenario()
    await portaA(altro.registro, 'ANNULLATO')
    const r = await lettura.riepilogo(altro.s.tenantId)
    expect(r.perStato.ANNULLATO).toBe(1)
    expect(r.prossimaScadenzaRegistro).toBeNull()
  })

  it('R2-M1: il riepilogo vale solo per l`ambiente corrente della configurazione', async () => {
    const { s, registro } = await scenario()
    await portaA(registro, 'RIFIUTATO')
    expect((await lettura.riepilogo(s.tenantId)).ambiente).toBe('TEST')
    await owner.$executeRawUnsafe(
      `UPDATE configurazioni_conservazione SET ambiente = 'PRODUZIONE' WHERE tenant_id = $1::uuid`,
      s.tenantId
    )
    const r = await lettura.riepilogo(s.tenantId)
    expect(r.ambiente).toBe('PRODUZIONE')
    expect(r.totale).toBe(0)
    expect(r.prossimaScadenzaRegistro).toBeNull()
    // I pacchetti di TEST restano nell'elenco, con il loro ambiente, e si filtrano.
    const tutti = await lettura.lista(s.tenantId)
    expect(tutti.totale).toBe(2)
    expect(tutti.elementi.every(e => e.ambiente === 'TEST')).toBe(true)
    expect((await lettura.lista(s.tenantId, { ambiente: 'PRODUZIONE' })).totale).toBe(0)
    expect((await lettura.lista(s.tenantId, { ambiente: 'TEST' })).totale).toBe(2)
    // Un registro DA_VERSARE nell'ambiente corrente definisce la scadenza.
    await owner.$executeRawUnsafe(
      `INSERT INTO pacchetti_conservazione
         (id, tenant_id, tipo_documento, chiave_naturale, versione, conservatore, ambiente, id_archivio, periodo_da,
          periodo_a, scadenza_versamento, indice, indice_sha256, numero_documenti, dimensione_byte, updated_at)
       SELECT gen_random_uuid(), tenant_id, tipo_documento, chiave_naturale, 1, conservatore, 'PRODUZIONE',
              id_archivio, periodo_da, periodo_a, scadenza_versamento, indice, indice_sha256, numero_documenti,
              dimensione_byte, now()
       FROM pacchetti_conservazione WHERE id = $1::uuid`,
      registro
    )
    const dopo = await lettura.riepilogo(s.tenantId)
    expect(dopo.totale).toBe(1)
    expect(dopo.perStato.DA_VERSARE).toBe(1)
    expect(dopo.prossimaScadenzaRegistro).not.toBeNull()
  })

  it('RLS: un`altra azienda vede elenco e riepilogo vuoti e non scarica nulla', async () => {
    const { s, registro } = await scenario()
    await portaA(registro, 'CONSERVATO')
    const b = await creaAziendaRegistro(owner, { annotazioni: 1 })
    tenantCreati.push(b.tenantId)
    expect((await lettura.lista(b.tenantId)).totale).toBe(0)
    expect((await lettura.lista(b.tenantId, { tipo: 'REGISTRO' })).elementi).toEqual([])
    const r = await lettura.riepilogo(b.tenantId)
    expect(r.totale).toBe(0)
    expect(r.prossimaScadenzaRegistro).toBeNull()
    for (const fn of [
      (t: string, i: string) => lettura.dettaglio(t, i),
      (t: string, i: string) => lettura.indice(t, i),
      (t: string, i: string) => lettura.rapporto(t, i),
    ]) {
      await expect(fn(b.tenantId, registro)).rejects.toMatchObject({ status: 404 })
    }
    // B7: la policy isola da sola, anche senza il filtro `tenant_id` scritto nelle query.
    const grezzo = await TenantContext.run(
      { tenantId: b.tenantId },
      () => app.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM pacchetti_conservazione`
    )
    expect(grezzo[0].n).toBe(0)
    const rls = await owner.$queryRawUnsafe<{ relname: string; relforcerowsecurity: boolean }[]>(
      `SELECT relname, relforcerowsecurity FROM pg_class
       WHERE relname IN ('pacchetti_conservazione','documenti_pacchetto_conservazione','eventi_pacchetto_conservazione')`
    )
    expect(rls).toHaveLength(3)
    expect(rls.every(r => r.relforcerowsecurity)).toBe(true)
    // L'azienda proprietaria li vede ancora.
    expect((await lettura.lista(s.tenantId)).totale).toBe(2)
    expect((await lettura.dettaglio(s.tenantId, registro)).id).toBe(registro)
  })
})
