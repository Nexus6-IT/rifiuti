/**
 * Pezzo I12b, T1-T4: clienti, contratti, elenchi e righe di addebito (con scaglioni, scadenze e marcatori del
 * pregresso gia' fatturato) contro Postgres reale COME `wasteflow_app`. Staging SINTETICO (nessun `.bak`,
 * nessun dato di cliente). Prove: caricamento con provenienza e importi in decimale esatto, stato dei
 * contratti dal gestionale precedente (Q9), idempotenza, codici SOLO per corrispondenza (mai creati),
 * RLS e immutabilita' della provenienza, e (T4) una prima elaborazione dopo l'import che non rifattura il
 * pregresso.
 */
import { ConflictException } from '@nestjs/common'
import { PrismaClient } from '@prisma/client'
import { mkdtemp, rm } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'
import { urlComeRuolo } from '../../../infrastructure/database/client-come-ruolo'

const urlProprietario =
  process.env.DATABASE_URL ??
  'postgresql://wasteflow:wasteflow_ci@127.0.0.1:55447/wasteflow_ci?schema=public'
process.env.DATABASE_URL = urlComeRuolo(
  'wasteflow_app',
  process.env.DB_APP_PASSWORD ?? 'wasteflow_app_dev',
  urlProprietario
)

import { eseguiCli } from '../../../cli/migrazione-carica'
import { TenantContext } from '../../../core/context/tenant-context'
import { calcolaDocumento } from '../../../domain/fatturazione/calcola-documento'
import {
  PrismaService,
  creaPrismaServiceApplicativo,
} from '../../../infrastructure/persistence/prisma.service'
import { partitaIvaUnica } from '../../../test-support/anagrafiche-di-test'
import { pulisciTenantDiTest } from '../../../test-support/legami-di-test'
import { cancellaAziendeDiProva } from '../../../test-support/cancella-azienda-di-prova'
import {
  completaCedenteDiTest,
  creaTabelleFatturazione,
  impostaFatturazioneDaDiTest,
} from '../../../test-support/fatturazione-di-test'
import { mappaValida } from '../../../test-support/migrazione/mappa-di-prova'
import {
  RIGHE_ADDEBCON_PROVA,
  scriviStagingContrattiProva,
  sezioneAddebitiDiProva,
  sezioneContrattiDiProva,
  TAGLIO_DI_PROVA,
} from '../../../test-support/migrazione/staging-contratti-di-prova'
import { selezionaElaborazione } from '../../fatturazione/selezione-fatturazione'
import { creaBancoT19, PARAMETRI_T19 } from '../../../test-support/fatturazione-t19-di-test'
import type { AziendaT18 } from '../../../test-support/fatturazione-t18-di-test'
import { ElenchiAddebitiService } from '../../listino/elenchi-addebiti.service'
import { RigheAddebitoService } from '../../listino/righe-addebito.service'
import { apriPacchetto, PacchettoAperto } from '../pacchetto/lettore-pacchetto'
import { validaMappa } from '../pacchetto/mappa-import'
import { preparaPacchetto } from '../pacchetto/prepara-pacchetto'
import { CaricaPacchettoService } from './carica-pacchetto.service'
import { LottiImportService } from './lotti-import.service'

describe('Pezzo I12b T1-T4: contratti, elenchi, righe — Postgres reale, ruolo wasteflow_app', () => {
  const owner = new PrismaClient({ datasourceUrl: urlProprietario })
  let app: PrismaService
  let servizio: CaricaPacchettoService
  const logger: any = {
    setContext: jest.fn(),
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  }
  const tenantCreati: string[] = []
  const tenantConDefinitiva: string[] = []
  let radice: string
  let contatore = 0
  const seme = 7_400_000 + (Date.now() % 40_000)

  interface Az {
    tenantId: string
    registroId: string
  }

  /** Azienda con IVA, codifiche degli addebiti, condizioni, registro IVA e codifiche dei contratti. */
  async function azienda(opzioni: { senzaRegistro?: boolean } = {}): Promise<Az> {
    contatore++
    const t = await owner.tenant.create({
      data: { partitaIva: partitaIvaUnica(), ragioneSociale: 'Contratti I12b SRL', country: 'IT' },
    })
    tenantCreati.push(t.id)
    const tenantId = t.id
    await owner.codiceIva.create({
      data: { tenantId, codice: '22', descrizione: 'IVA 22%', aliquota: '22' },
    })
    await owner.codiceIva.create({
      data: { tenantId, codice: '10', descrizione: 'IVA 10%', aliquota: '10' },
    })
    const cod = (genere: string, codice: string) =>
      owner.codificaAddebito.create({
        data: { tenantId, genere: genere as never, codice, descrizione: `Codifica ${codice}` },
      })
    await cod('GRUPPO', '001')
    await cod('GRUPPO', '002')
    await cod('CATEGORIA', '010')
    await cod('CENTRO_RICAVO', '001')
    await cod('CATEGORIA_STATISTICA_1', '011')
    const tab = await creaTabelleFatturazione(owner, tenantId) // BB30, registro 01, categoria e tipo 001
    await owner.condizionePagamento.create({
      data: {
        tenantId,
        codice: 'RB60',
        descrizione: 'RiBa 60',
        modalita: 'MP12',
        giorniRate: [60],
      },
    })
    if (opzioni.senzaRegistro === true) {
      await owner.registroIva.deleteMany({ where: { tenantId, codice: '01' } })
    }
    return { tenantId, registroId: tab.registroId }
  }

  async function pacchettoPer(
    az: Az,
    opzioni: { righe?: Parameters<typeof scriviStagingContrattiProva>[2]; taglio?: string } = {}
  ): Promise<PacchettoAperto> {
    const st = await scriviStagingContrattiProva(
      await mkdtemp(join(radice, 'st-')),
      seme * 10 + contatore,
      opzioni.righe
    )
    const mappa = validaMappa({
      ...mappaValida(),
      tenantId: az.tenantId,
      dataTaglio: opzioni.taglio ?? TAGLIO_DI_PROVA,
      registri: [],
      unitaLocali: [],
      causali: [],
      agganci: [],
      addebiti: sezioneAddebitiDiProva(),
      contratti: sezioneContrattiDiProva(),
    })
    const cartella = join(await mkdtemp(join(radice, 'pk-')), 'WW00012026')
    const { apriStaging } = await import('../staging/lettore-staging')
    await preparaPacchetto(await apriStaging(st.cartella), mappa, cartella)
    return await apriPacchetto(cartella)
  }

  const uscita = () => {
    const out: string[] = []
    const err: string[] = []
    return {
      out,
      err,
      u: { scrivi: (m: string) => out.push(m), errore: (m: string) => err.push(m) },
    }
  }
  const carica = async (az: Az, p: PacchettoAperto, ambito: string, ...altri: string[]) => {
    const u = uscita()
    const codice = await eseguiCli(
      ['--tenant', az.tenantId, '--pacchetto', p.cartella, '--ambito', ambito, ...altri],
      u.u,
      servizio
    )
    return { codice, ...u }
  }
  /** ANAGRAFICHE -> ADDEBITI -> CONTRATTI, ciascuno deve riuscire. */
  const caricaTutto = async (az: Az, p: PacchettoAperto) => {
    for (const ambito of ['ANAGRAFICHE', 'ADDEBITI', 'CONTRATTI']) {
      const r = await carica(az, p, ambito)
      if (r.codice !== 0) throw new Error(`${ambito}: uscita ${r.codice} ${r.err.join(' ')}`)
    }
  }

  const q = async <T>(sql: string, tenantId: string): Promise<T[]> =>
    (await owner.$queryRawUnsafe(sql, tenantId)) as T[]
  const marcatori = (az: Az) =>
    q<{
      riga: number
      tipo: string
      chiave: string
      documento: string | null
      fonte: string | null
    }>(
      `SELECT split_part(r.legacy_key, '|', 3)::int AS riga, m.tipo::text AS tipo,
              m.chiave_competenza AS chiave,
              m.documento_id::text AS documento, m.import_source AS fonte
       FROM marcatori_addebiti_fatturati m JOIN righe_addebito r ON r.id = m.riga_addebito_id
       WHERE m.tenant_id = $1::uuid ORDER BY 1, m.chiave_competenza`,
      az.tenantId
    )
  const contaTabelle = async (az: Az) => ({
    clienti: await owner.cliente.count({ where: { tenantId: az.tenantId } }),
    contratti: await owner.contrattoCliente.count({ where: { tenantId: az.tenantId } }),
    elenchi: await owner.elencoAddebiti.count({ where: { tenantId: az.tenantId } }),
    righe: await owner.rigaAddebito.count({ where: { tenantId: az.tenantId } }),
    scaglioni: await owner.scaglioneRigaAddebito.count({ where: { tenantId: az.tenantId } }),
    scadenze: await owner.scadenzaRigaAddebito.count({ where: { tenantId: az.tenantId } }),
    marcatori: (await marcatori(az)).length,
    periodi: await owner.periodoFatturazioneCliente.count({ where: { tenantId: az.tenantId } }),
  })
  const conteggiCodici = async (az: Az) => ({
    iva: await owner.codiceIva.count({ where: { tenantId: az.tenantId } }),
    codifiche: await owner.codificaAddebito.count({ where: { tenantId: az.tenantId } }),
    condizioni: await owner.condizionePagamento.count({ where: { tenantId: az.tenantId } }),
    registri: await owner.registroIva.count({ where: { tenantId: az.tenantId } }),
    codificheContratto: await owner.codificaContratto.count({ where: { tenantId: az.tenantId } }),
  })

  beforeAll(async () => {
    app = creaPrismaServiceApplicativo()
    await app.onModuleInit()
    const lotti = new LottiImportService(app, logger)
    servizio = new CaricaPacchettoService(app, lotti, logger)
    radice = await mkdtemp(join(tmpdir(), 'carica-con-'))
    await owner.cERCode.upsert({
      where: { code: '20 03 01' },
      update: {},
      create: {
        code: '20 03 01',
        description: 'Rifiuti urbani non differenziati',
        category: '20',
        subcategory: '20 03',
      },
    })
  })
  beforeEach(() => jest.clearAllMocks())
  afterAll(async () => {
    // le aziende con una definitiva hanno documenti non cancellabili con la pulizia comune
    await pulisciTenantDiTest(owner, tenantConDefinitiva)
    await cancellaAziendeDiProva(
      owner,
      tenantCreati.filter(t => !tenantConDefinitiva.includes(t))
    )
    await app.onModuleDestroy()
    await owner.$disconnect()
    await rm(radice, { recursive: true, force: true })
  })

  it('carica clienti, contratti, elenchi e righe con provenienza; stato dei contratti dal gestionale precedente', async () => {
    const az = await azienda()
    const p = await pacchettoPer(az)
    await caricaTutto(az, p)

    expect(await contaTabelle(az)).toEqual({
      clienti: 1,
      contratti: 4,
      elenchi: 4,
      righe: 10,
      scaglioni: 3,
      scadenze: 4,
      marcatori: 10, // 5 canoni (righe 2, 7, 8, 13, 14) e 5 scadenze fatturate (riga 3)
      periodi: 16,
    })
  })

  it('i contratti hanno lo stato di partenza (Q9), la mappa applicata e la provenienza', async () => {
    const az = await azienda()
    await caricaTutto(az, await pacchettoPer(az))
    const contratti = await owner.contrattoCliente.findMany({
      where: { tenantId: az.tenantId },
      orderBy: { numero: 'asc' },
    })
    expect(contratti.map(c => [c.numero, c.stato])).toEqual([
      ['000001-001', 'ATTIVO'],
      ['000001-002', 'SOSPESO'],
      ['000001-003', 'ANNULLATO'],
      ['000001-007', 'SOSPESO_MOVIMENTI'],
    ])
    const uno = contratti[0]
    expect(uno).toMatchObject({
      rinnovoAutomatico: true,
      codiceRinnovo: 'S',
      incrementoIstat: true,
      commessa: 'COMM1',
      validitaQuantita: 12,
      validitaUnita: 'M',
      registroIvaId: az.registroId,
      importSource: 'LEGACY',
      legacyKey: '0001|CTR|000001|001',
    })
    expect(uno.dataInizio.toISOString().slice(0, 10)).toBe('2024-01-01')
    expect(uno.ritenutaPercentuale?.toString()).toBe('4')
    expect(uno.categoriaId).not.toBeNull()
    expect(uno.condizionePagamentoId).not.toBeNull()
    expect(uno.annotazioni).toEqual(['prima annotazione', 'seconda annotazione'])
    expect(contratti[2].motivoAnnullo).toBe('Annullato nel gestionale precedente')
    expect(contratti[2].annullatoIl).not.toBeNull()
    const lotto = await owner.lottoImport.findFirstOrThrow({
      where: { tenantId: az.tenantId, ambito: 'CONTRATTI' },
    })
    expect(lotto.stato).toBe('COMPLETATO')
    expect(uno.lottoImportId).toBe(lotto.id)
    // i periodi del primo contratto in ordine
    const periodi = await owner.periodoFatturazioneCliente.findMany({
      where: { contrattoId: uno.id },
      orderBy: { ordine: 'asc' },
    })
    expect(periodi.map(x => [x.giornoInizio, x.meseInizio, x.giornoFine, x.meseFine])).toEqual([
      [1, 1, 31, 3],
      [1, 4, 30, 6],
      [1, 7, 30, 9],
      [1, 10, 31, 12],
    ])
  })

  it('il cliente e la ditta delle anagrafiche; un cliente gia presente per quella ditta si riusa', async () => {
    const az = await azienda()
    const p = await pacchettoPer(az)
    for (const ambito of ['ANAGRAFICHE', 'ADDEBITI']) await carica(az, p, ambito)
    // cliente creato a mano sulla stessa ditta (sede legale importata) PRIMA del caricamento
    const sede = await owner.sedeDitta.findFirstOrThrow({
      where: { tenantId: az.tenantId, legacyKey: '0001|C|000001|SL' },
    })
    const manuale = await owner.cliente.create({
      data: { tenantId: az.tenantId, dittaId: sede.dittaId, sedeId: sede.id, codice: 'MANUALE' },
    })
    const r = await carica(az, p, 'CONTRATTI')
    expect(r.codice).toBe(0)
    const clienti = await owner.cliente.findMany({ where: { tenantId: az.tenantId } })
    expect(clienti.map(c => c.id)).toEqual([manuale.id])
    const contratti = await owner.contrattoCliente.findMany({ where: { tenantId: az.tenantId } })
    expect(contratti).toHaveLength(4)
    expect(contratti.every(c => c.clienteId === manuale.id)).toBe(true)
  })

  it('senza le anagrafiche il caricamento si ferma prima di scrivere, con un bloccante chiaro', async () => {
    const az = await azienda()
    const p = await pacchettoPer(az)
    await carica(az, p, 'ADDEBITI')
    const r = await carica(az, p, 'CONTRATTI')
    expect(r.codice).not.toBe(0)
    expect(r.err.join(' ')).toContain('SEDE_ANAGRAFICA_INESISTENTE')
    expect(
      await owner.lottoImport.count({ where: { tenantId: az.tenantId, ambito: 'CONTRATTI' } })
    ).toBe(0)
    expect((await contaTabelle(az)).contratti).toBe(0)
  })

  it('le righe citano gli addebiti importati: senza ADDEBITI il caricamento si ferma, nulla si crea', async () => {
    const az = await azienda()
    const p = await pacchettoPer(az)
    await carica(az, p, 'ANAGRAFICHE')
    const r = await carica(az, p, 'CONTRATTI')
    expect(r.codice).not.toBe(0)
    expect(r.err.join(' ')).toContain('ADDEBITO_NON_IMPORTATO')
    expect((await contaTabelle(az)).righe).toBe(0)
  })

  it('righe: CER dal catalogo, IVA dell addebito se la riga non ne ha una, importi esatti', async () => {
    const az = await azienda()
    await caricaTutto(az, await pacchettoPer(az))
    const righe = await owner.rigaAddebito.findMany({
      where: { tenantId: az.tenantId },
      include: { codiceIva: true, scaglioni: { orderBy: { ordine: 'asc' } }, scadenze: true },
      orderBy: { legacyKey: 'asc' },
    })
    const per = (n: number) => righe.find(r => r.legacyKey === `0001|RIG|${n}`)!
    expect(per(1)).toMatchObject({
      tipo: 'CER',
      cerCode: '20 03 01',
      tipoQuantita: 'PESO_NETTO',
      tipologiaRifiuto: 'URBANO',
      sconto: '5',
      statoFisico: 'S',
      operazione: 'R13',
    })
    expect(per(1).prezzo?.toString()).toBe('0.12')
    expect(per(1).codiceIva.codice).toBe('22')
    // riga 7: IVA vuota nel sorgente, presa dall'addebito 00002 (10)
    expect(per(7).codiceIva.codice).toBe('10')
    expect(per(4)).toMatchObject({ prezzoSpeciale: true, prezzo: null, applicaA: 'PERIODO' })
    expect(
      per(4).scaglioni.map(s => [
        s.ordine,
        s.finoA?.toString() ?? null,
        s.prezzo.toString(),
        s.tipoCalcolo,
      ])
    ).toEqual([
      [1, '1000', '0.1', 'A'],
      [2, '5000', '0.08', 'A'],
      [7, null, '0.05', 'A'],
    ])
    expect(per(11)).toMatchObject({ tipo: 'TS', unitaMisura: 'TON' })
    expect(per(3).scadenze).toHaveLength(4)
    expect(per(12).quantitaFissa?.toString()).toBe('0')
  })

  it('marcatori del pregresso: senza documento, con provenienza, stessa tabella dei marcatori veri', async () => {
    const az = await azienda()
    await caricaTutto(az, await pacchettoPer(az))
    const m = await marcatori(az)
    expect(m.map(x => [x.riga, x.tipo, x.chiave])).toEqual([
      [2, 'PERIODO_CANONE', '2024-01-01/2026-12-31'],
      [3, 'SCADENZA_FISSO', '2024-09-30'],
      [3, 'SCADENZA_FISSO', '2025-09-30'],
      [3, 'SCADENZA_FISSO', '2026-03-15'],
      [3, 'SCADENZA_FISSO', '2026-09-30'],
      [3, 'SCADENZA_FISSO', '2026-12-31'],
      [7, 'PERIODO_CANONE', '2024-01-01/2026-12-31'],
      [8, 'PERIODO_CANONE', '2025-03-01/2026-12-31'],
      [13, 'PERIODO_CANONE', '2024-01-01/2026-12-31'],
      [14, 'PERIODO_CANONE', '2024-01-01/2026-12-31'],
    ])
    for (const x of m) {
      expect(x.documento).toBeNull()
      expect(x.fonte).toBe('LEGACY')
    }
  })

  it('idempotenza: ricaricare lo stesso pacchetto non duplica ne riscrive nulla', async () => {
    const az = await azienda()
    const p = await pacchettoPer(az)
    await caricaTutto(az, p)
    const prima = await contaTabelle(az)
    // una correzione a mano su una riga importata non viene toccata dalla riesecuzione
    await owner.rigaAddebito.updateMany({
      where: { tenantId: az.tenantId, legacyKey: '0001|RIG|2' },
      data: { prezzo: '123.456' },
    })
    await owner.contrattoCliente.updateMany({
      where: { tenantId: az.tenantId, legacyKey: '0001|CTR|000001|001' },
      data: { descrizione: 'Modificato a mano' },
    })
    const r = await carica(az, p, 'CONTRATTI')
    expect(r.codice).toBe(0)
    expect(await contaTabelle(az)).toEqual(prima)
    const riga = await owner.rigaAddebito.findFirstOrThrow({
      where: { tenantId: az.tenantId, legacyKey: '0001|RIG|2' },
    })
    expect(riga.prezzo?.toString()).toBe('123.456')
    expect(
      (
        await owner.contrattoCliente.findFirstOrThrow({
          where: { tenantId: az.tenantId, legacyKey: '0001|CTR|000001|001' },
        })
      ).descrizione
    ).toBe('Modificato a mano')
    expect(await marcatori(az)).toHaveLength(10)
  })

  it('un registro IVA della mappa che non esiste: caricamento fermo, contratti non scritti, nessun codice creato', async () => {
    const az = await azienda({ senzaRegistro: true })
    const p = await pacchettoPer(az)
    const prima = await conteggiCodici(az)
    for (const ambito of ['ANAGRAFICHE', 'ADDEBITI']) await carica(az, p, ambito)
    const r = await carica(az, p, 'CONTRATTI')
    expect(r.codice).not.toBe(0)
    expect(r.err.join(' ')).toContain('CODICE_CONTRATTO_INESISTENTE')
    expect((await contaTabelle(az)).contratti).toBe(0)
    expect(await conteggiCodici(az)).toEqual(prima)
    expect(
      await owner.lottoImport.count({ where: { tenantId: az.tenantId, ambito: 'CONTRATTI' } })
    ).toBe(0)
  })

  it('difesa in profondita: i blocchi rifiutano da soli un codice o un padre mancante (senza passare dal controllo)', async () => {
    const az = await azienda({ senzaRegistro: true })
    const p = await pacchettoPer(az)
    for (const ambito of ['ANAGRAFICHE', 'ADDEBITI']) await carica(az, p, ambito)
    const lotto = await owner.lottoImport.create({
      data: {
        tenantId: az.tenantId,
        importSource: 'LEGACY',
        archivio: 'WW00012026',
        ambito: 'CONTRATTI',
        formatoStaging: 'legacy-staging/1',
        hashStaging: 'c'.repeat(64),
      },
    })
    const contesto = { tenantId: az.tenantId, lottoId: lotto.id, numeroBlocco: 1 }
    const nelTenant = <R>(fn: (tx: any) => Promise<R>) =>
      TenantContext.run({ tenantId: az.tenantId }, async () => app.$transaction(fn))
    const leggi = async <R>(fase: string): Promise<R[]> => {
      const out: R[] = []
      for await (const { record } of p.leggi('CONTRATTI', fase)) out.push(record as R)
      return out
    }
    const { inserisciClientiContratti, inserisciContrattiImport, inserisciRigheImport } =
      await import('./inserisci-contratti')
    const { validaRecordClienteContratto, validaRecordContrattoImport, validaRecordRigaImport } =
      await import('../pacchetto/record-contratti')
    const clienti = (await leggi('clienti')).map(r => validaRecordClienteContratto(r, p.mappa))
    const contratti = (await leggi('contratti')).map(r => validaRecordContrattoImport(r, p.mappa))
    const righe = (await leggi('righe')).map(r => validaRecordRigaImport(r, p.mappa))
    await nelTenant(tx => inserisciClientiContratti(tx, clienti, contesto))
    // il registro `01` della mappa non esiste in azienda: il blocco si ferma
    await expect(
      nelTenant(tx => inserisciContrattiImport(tx, contratti, contesto))
    ).rejects.toThrow(/registro IVA/)
    expect((await contaTabelle(az)).contratti).toBe(0)
    // un contratto non importato: le righe non trovano il loro elenco
    await expect(nelTenant(tx => inserisciRigheImport(tx, righe, contesto))).rejects.toThrow(
      /elenco/
    )
    expect((await contaTabelle(az)).righe).toBe(0)
  })

  it('--verifica segnala i riferimenti mancanti senza scrivere nulla', async () => {
    const az = await azienda({ senzaRegistro: true })
    const p = await pacchettoPer(az)
    const r = await carica(az, p, 'CONTRATTI', '--verifica')
    const testo = r.out.join('\n') + r.err.join('\n')
    expect(testo).toContain('CODICE_CONTRATTO_INESISTENTE')
    expect(testo).toContain('ADDEBITO_NON_IMPORTATO')
    expect(await contaTabelle(az)).toMatchObject({ contratti: 0, righe: 0, marcatori: 0 })
  })

  it('l import non crea mai codici IVA, codifiche, condizioni, registri o codifiche dei contratti', async () => {
    const az = await azienda()
    const prima = await conteggiCodici(az)
    await caricaTutto(az, await pacchettoPer(az))
    expect(await conteggiCodici(az)).toEqual(prima)
  })

  it('schema: provenienza (CHECK, unico parziale, chiave esterna composta, trigger) su tutte e cinque le tabelle', async () => {
    const tabelle = [
      'clienti',
      'contratti_cliente',
      'elenchi_addebiti',
      'righe_addebito',
      'marcatori_addebiti_fatturati',
    ]
    for (const t of tabelle) {
      const trovati = (await owner.$queryRawUnsafe(
        `SELECT
           (SELECT count(*) FROM pg_constraint WHERE conrelid = $1::regclass AND conname = $2) AS check,
           (SELECT count(*) FROM pg_constraint WHERE conrelid = $1::regclass AND conname = $3) AS fk,
           (SELECT count(*) FROM pg_indexes WHERE tablename = $4 AND indexname = $5
              AND indexdef LIKE '%WHERE (import_source IS NOT NULL)%') AS unico,
           (SELECT count(*) FROM pg_trigger WHERE tgrelid = $1::regclass AND tgname = $6) AS trigger`,
        t,
        `${t}_provenienza_check`,
        `${t}_lotto_import_fkey`,
        t,
        `${t}_tenant_import_legacy_key`,
        `${t}_provenienza_immutabile`
      )) as Array<Record<string, bigint>>
      expect(Object.values(trovati[0]).map(Number)).toEqual([1, 1, 1, 1])
    }
  })

  describe('RLS e integrita della provenienza', () => {
    it('un altra azienda non vede nulla, e non puo scrivere righe con la provenienza altrui', async () => {
      const az = await azienda()
      await caricaTutto(az, await pacchettoPer(az))
      const altra = await azienda()
      const visti = await TenantContext.run({ tenantId: altra.tenantId }, async () =>
        app.$transaction(async tx => ({
          contratti: await tx.contrattoCliente.count(),
          righe: await tx.rigaAddebito.count(),
          marcatori: Number(
            (
              await tx.$queryRaw<
                Array<{ n: bigint }>
              >`SELECT count(*)::bigint AS n FROM "marcatori_addebiti_fatturati"`
            )[0].n
          ),
        }))
      )
      expect(visti).toEqual({ contratti: 0, righe: 0, marcatori: 0 })
      await expect(
        TenantContext.run({ tenantId: altra.tenantId }, async () =>
          app.$transaction(async tx => {
            await tx.$executeRaw`
              INSERT INTO "elenchi_addebiti" ("tenant_id", "contratto_id", "codice", "descrizione", "updated_at")
              SELECT ${az.tenantId}::uuid, "id", 'ZZZ', 'x', now() FROM "contratti_cliente" LIMIT 1`
          })
        )
      ).resolves.toBeUndefined() // nessuna riga visibile: l'INSERT..SELECT non inserisce nulla
      expect(
        await owner.elencoAddebiti.count({ where: { tenantId: az.tenantId, codice: 'ZZZ' } })
      ).toBe(0)
    })

    it('la provenienza non si cambia dopo la scrittura', async () => {
      const az = await azienda()
      await caricaTutto(az, await pacchettoPer(az))
      for (const tabella of [
        'clienti',
        'contratti_cliente',
        'elenchi_addebiti',
        'righe_addebito',
        'marcatori_addebiti_fatturati',
      ]) {
        await expect(
          owner.$executeRawUnsafe(
            `UPDATE ${tabella} SET legacy_key = '0001|X|1' WHERE tenant_id = $1::uuid AND import_source IS NOT NULL`,
            az.tenantId
          )
        ).rejects.toThrow()
      }
    })

    it('il CHECK dei marcatori: o il documento o la provenienza, mai nessuno dei due', async () => {
      const az = await azienda()
      await caricaTutto(az, await pacchettoPer(az))
      const rigaId = (
        await owner.rigaAddebito.findFirstOrThrow({ where: { tenantId: az.tenantId, tipo: 'F' } })
      ).id
      await expect(
        owner.$executeRawUnsafe(
          `INSERT INTO marcatori_addebiti_fatturati (tenant_id, riga_addebito_id, tipo, chiave_competenza)
           VALUES ($1::uuid, $2::uuid, 'SCADENZA_FISSO', '2030-01-01')`,
          az.tenantId,
          rigaId
        )
      ).rejects.toThrow(/marcatori_documento_o_provenienza/)
    })

    it('un marcatore dello stesso giorno gia importato non si puo duplicare come marcatore vero (stesso unico)', async () => {
      const az = await azienda()
      await caricaTutto(az, await pacchettoPer(az))
      const riga3 = await owner.rigaAddebito.findFirstOrThrow({
        where: { tenantId: az.tenantId, legacyKey: '0001|RIG|3' },
      })
      await expect(
        owner.$executeRawUnsafe(
          `INSERT INTO marcatori_addebiti_fatturati (tenant_id, riga_addebito_id, tipo, chiave_competenza, import_source, legacy_key, lotto_import_id)
           SELECT tenant_id, riga_addebito_id, tipo, chiave_competenza, 'LEGACY', '0001|RIG|3|MRC|ALTRO|x', lotto_import_id
           FROM marcatori_addebiti_fatturati WHERE riga_addebito_id = $1::uuid LIMIT 1`,
          riga3.id
        )
      ).rejects.toThrow()
    })
  })

  it('annullamento: un lotto CONTRATTI e rifiutato con WS016, nulla cambia', async () => {
    const az = await azienda()
    await caricaTutto(az, await pacchettoPer(az))
    const lotto = await owner.lottoImport.findFirstOrThrow({
      where: { tenantId: az.tenantId, ambito: 'CONTRATTI' },
    })
    const errore = await owner
      .$transaction(async tx => {
        await tx.$executeRaw`SELECT set_config('app.tenant_id', ${az.tenantId}, true)`
        await tx.$queryRaw`SELECT annulla_lotto_import(${az.tenantId}::uuid, ${lotto.id}::uuid, ${az.tenantId}::uuid, 'motivo di prova abbastanza lungo')`
      })
      .then(
        () => null,
        (e: unknown) => e
      )
    expect(String((errore as Error)?.message)).toContain('WS016')
    expect((await owner.lottoImport.findUniqueOrThrow({ where: { id: lotto.id } })).stato).toBe(
      'COMPLETATO'
    )
    expect((await contaTabelle(az)).contratti).toBe(4)
  })

  describe('T4: una prima elaborazione dopo l import non rifattura il pregresso', () => {
    const periodo = (dal: string, al: string) => ({
      periodoDal: dal,
      periodoAl: al,
      dataDocumento: '2027-04-05',
      raggruppamento: 'PER_CONTRATTO' as const,
      includiArretrati: true,
      filtri: {},
    })
    const seleziona = (az: Az, dal: string, al: string) =>
      TenantContext.run({ tenantId: az.tenantId }, async () =>
        app.$transaction(async tx => selezionaElaborazione(tx, az.tenantId, periodo(dal, al)), {
          timeout: 60_000,
        })
      )
    /** Caricamento + «fatturazione da» al giorno dopo il taglio (lo imposta l'operatore, non l'import). */
    async function pronta(
      opzioni: { tutteFatturate?: boolean; taglio?: string; senzaAnnuali?: boolean } = {}
    ): Promise<Az> {
      const az = await azienda()
      const righe = RIGHE_ADDEBCON_PROVA.filter(
        r => opzioni.senzaAnnuali !== true || r.COD !== '3'
      ).map(r =>
        opzioni.tutteFatturate === true && r.COD === '3' ? { ...r, GIAF3: '000012626' } : r
      )
      const taglio = opzioni.taglio ?? TAGLIO_DI_PROVA
      await caricaTutto(az, await pacchettoPer(az, { righe: { righe }, taglio }))
      await completaCedenteDiTest(owner, az.tenantId, { registroIvaPredefinitoId: az.registroId })
      const giornoDopo = new Date(`${taglio}T00:00:00Z`)
      giornoDopo.setUTCDate(giornoDopo.getUTCDate() + 1)
      await impostaFatturazioneDaDiTest(owner, az.tenantId, giornoDopo.toISOString().slice(0, 10))
      return az
    }
    const del = (s: Awaited<ReturnType<typeof seleziona>>, numero: string) =>
      s.documenti.find(d => d.contrattoNumero === numero)
    const fisse = (c: ReturnType<typeof calcolaDocumento>) =>
      c.righe
        .filter(r => r.tipoRiga === 'FISSO')
        .map(r => `${r.marcatore?.tipo}|${r.marcatore?.chiaveCompetenza}`)
        .sort()

    it('primo trimestre dopo il taglio: solo canoni e scadenza nuovi, nessun arretrato falso', async () => {
      const az = await pronta({ tutteFatturate: true })
      const s = await seleziona(az, '2027-01-01', '2027-03-31')
      const calcolato = calcolaDocumento(del(s, '000001-001')!.input)
      // canoni delle righe 2, 7, 13 e 14 per il nuovo periodo + la scadenza del 31/03/2027 della riga 3
      expect(fisse(calcolato)).toEqual([
        'PERIODO_CANONE|2027-01-01/2027-03-31',
        'PERIODO_CANONE|2027-01-01/2027-03-31',
        'PERIODO_CANONE|2027-01-01/2027-03-31',
        'PERIODO_CANONE|2027-01-01/2027-03-31',
        'SCADENZA_FISSO|2027-03-31',
      ])
      expect(calcolato.avvisi.map(a => a.codice)).not.toContain('ARRETRATI_PRESENTI')
      expect(calcolato.errori.map(e => e.codice)).not.toContain('CANONE_PERIODO_SOVRAPPOSTO')
    })

    it('una scadenza davvero non fatturata nel gestionale precedente e un arretrato vero, uno solo', async () => {
      const az = await pronta() // 31/03 ogni anno senza GIAF
      const s = await seleziona(az, '2027-01-01', '2027-03-31')
      const calcolato = calcolaDocumento(del(s, '000001-001')!.input)
      expect(calcolato.avvisi.map(a => a.codice)).toContain('ARRETRATI_PRESENTI')
      expect(fisse(calcolato).filter(x => x.startsWith('SCADENZA_FISSO'))).toEqual([
        'SCADENZA_FISSO|2026-03-31',
        'SCADENZA_FISSO|2027-03-31',
      ])
    })

    it('senza i marcatori dell import il pregresso verrebbe rifatturato (prova del contrario)', async () => {
      const az = await pronta({ tutteFatturate: true })
      await owner.$executeRawUnsafe(
        `DELETE FROM marcatori_addebiti_fatturati WHERE tenant_id = $1::uuid`,
        az.tenantId
      )
      const s = await seleziona(az, '2027-01-01', '2027-03-31')
      const calcolato = calcolaDocumento(del(s, '000001-001')!.input)
      expect(calcolato.avvisi.map(a => a.codice)).toContain('ARRETRATI_PRESENTI')
      expect(fisse(calcolato)).toEqual(
        expect.arrayContaining([
          'SCADENZA_FISSO|2026-03-15',
          'SCADENZA_FISSO|2026-03-31',
          'SCADENZA_FISSO|2026-09-30',
        ])
      )
    })

    it('4.6 giro completo: import, definitiva, seconda elaborazione. I marcatori veri convivono con quelli importati e nulla si rifattura', async () => {
      const az = await pronta({ tutteFatturate: true })
      tenantConDefinitiva.push(az.tenantId)
      const utente = await owner.user.create({
        data: {
          tenantId: az.tenantId,
          keycloakId: `keycloak-i12b-giro-${contatore}-${Date.now()}`,
          fiscalCode: 'RSSMRA80A01H501U',
          firstName: 'Mario',
          lastName: 'Rossi',
          email: `giro-${contatore}-${Date.now()}@example.com`,
          role: 'ADMIN',
        },
      })
      await owner.$executeRawUnsafe(
        `UPDATE impostazioni_fatturazione SET definitive_attive = true WHERE tenant_id = $1::uuid`,
        az.tenantId
      )
      // L'operatore completa il contratto importato (avviso CONTRATTO_ATTIVO_DA_COMPLETARE): pagamento con
      // bonifico sul conto del cedente, nessuna ritenuta, e toglie la riga TS che il motore non calcola.
      await owner.$transaction(async tx => {
        await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = 'replica'`)
        await tx.$executeRawUnsafe(
          `UPDATE contratti_cliente SET ritenuta_percentuale = NULL,
             condizione_pagamento_id = (SELECT id FROM condizioni_pagamento WHERE tenant_id = $1::uuid AND codice = 'BB30'),
             conto_corrente_id = (SELECT id FROM conti_correnti WHERE tenant_id = $1::uuid AND codice = 'C1')
           WHERE tenant_id = $1::uuid`,
          az.tenantId
        )
        await tx.$executeRawUnsafe(
          `DELETE FROM righe_addebito WHERE tenant_id = $1::uuid AND tipo = 'TS'`,
          az.tenantId
        )
      })
      const banco = creaBancoT19({
        owner,
        app,
        tenantCreati,
        nomeApplicazione: 'carica-contratti-giro',
      })
      banco.reset()
      banco.servizio.orologio = () => new Date('2027-04-10T10:00:00.000Z')
      const aziendaT19 = { tenantId: az.tenantId, utenteId: utente.id } as AziendaT18
      const periodo = {
        ...PARAMETRI_T19,
        periodoDal: '2027-01-01',
        periodoAl: '2027-03-31',
        dataDocumento: '2027-04-05',
        includiArretrati: true,
      }

      const importati = (await marcatori(az)).filter(m => m.fonte === 'LEGACY')
      expect(importati.length).toBeGreaterThan(0)
      expect((await marcatori(az)).every(m => m.documento === null)).toBe(true)

      // definitiva sul primo trimestre dopo il taglio
      const e = await banco.pronta(aziendaT19, periodo)
      const esito = await banco.definitiva(aziendaT19, e)
      expect(esito.esito).toBe('DEFINITIVA')

      // marcatori veri (col documento) accanto a quelli importati (senza documento, con provenienza)
      const dopo = await marcatori(az)
      const veri = dopo.filter(m => m.documento !== null)
      expect(veri.map(m => `${m.tipo}|${m.chiave}`).sort()).toEqual([
        'PERIODO_CANONE|2027-01-01/2027-03-31',
        'PERIODO_CANONE|2027-01-01/2027-03-31',
        'PERIODO_CANONE|2027-01-01/2027-03-31',
        'PERIODO_CANONE|2027-01-01/2027-03-31',
        'SCADENZA_FISSO|2027-03-31',
      ])
      expect(veri.every(m => m.fonte === null)).toBe(true)
      expect(dopo.filter(m => m.fonte === 'LEGACY')).toEqual(importati)
      expect(dopo).toHaveLength(importati.length + veri.length)

      // seconda elaborazione sullo stesso periodo: nulla da fatturare di nuovo
      const seconda = await seleziona(az, '2027-01-01', '2027-03-31')
      const rifatti = seconda.documenti
        .filter(d => d.contrattoNumero === '000001-001')
        .flatMap(d => calcolaDocumento(d.input).righe.filter(r => r.tipoRiga === 'FISSO'))
      expect(rifatti).toEqual([])
      // e il trimestre successivo riparte dai soli canoni e dalla scadenza nuovi
      const successivo = await seleziona(az, '2027-04-01', '2027-06-30')
      const fisse2 = calcolaDocumento(del(successivo, '000001-001')!.input).righe.filter(
        r => r.tipoRiga === 'FISSO'
      )
      expect(fisse2.filter(r => r.marcatore?.tipo === 'PERIODO_CANONE')).toHaveLength(4)
    })

    it('4.5: un marcatore di canone fuori dalle date del contratto ferma il caricamento', async () => {
      const az = await azienda()
      const p = await pacchettoPer(az)
      await caricaTutto(az, p)
      // il contratto si accorcia e la riga 2 (canone 2024-01-01/2026-12-31) viene ricaricata
      await owner.$transaction(async tx => {
        await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = 'replica'`)
        await tx.$executeRawUnsafe(
          `DELETE FROM marcatori_addebiti_fatturati WHERE riga_addebito_id IN
             (SELECT id FROM righe_addebito WHERE tenant_id = $1::uuid AND legacy_key = '0001|RIG|2')`,
          az.tenantId
        )
        await tx.$executeRawUnsafe(
          `DELETE FROM righe_addebito WHERE tenant_id = $1::uuid AND legacy_key = '0001|RIG|2'`,
          az.tenantId
        )
        await tx.$executeRawUnsafe(
          `UPDATE contratti_cliente SET data_fine = '2025-12-31' WHERE tenant_id = $1::uuid`,
          az.tenantId
        )
      })
      const r = await carica(az, p, 'CONTRATTI')
      expect(r.codice).not.toBe(0)
      expect(r.err.join('\n')).toContain('fuori dalle date del contratto')
      expect(
        await owner.rigaAddebito.count({
          where: { tenantId: az.tenantId, legacyKey: '0001|RIG|2' },
        })
      ).toBe(0)
    })

    it('4.5: bordi del controllo sulle date del contratto (inizio anteriore rifiutato, senza fine ammesso)', async () => {
      const az = await azienda()
      const p = await pacchettoPer(az)
      await caricaTutto(az, p)
      const ricarica = async (contratto: string) => {
        await owner.$transaction(async tx => {
          await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = 'replica'`)
          await tx.$executeRawUnsafe(
            `DELETE FROM marcatori_addebiti_fatturati WHERE riga_addebito_id IN
               (SELECT id FROM righe_addebito WHERE tenant_id = $1::uuid AND legacy_key = '0001|RIG|2')`,
            az.tenantId
          )
          await tx.$executeRawUnsafe(
            `DELETE FROM righe_addebito WHERE tenant_id = $1::uuid AND legacy_key = '0001|RIG|2'`,
            az.tenantId
          )
          await tx.$executeRawUnsafe(
            `UPDATE contratti_cliente SET ${contratto} WHERE tenant_id = $1::uuid`,
            az.tenantId
          )
        })
        return await carica(az, p, 'CONTRATTI')
      }
      // il contratto comincia DOPO l'inizio del canone marcato: rifiutato
      const prima = await ricarica(`data_inizio = '2024-06-01'`)
      expect(prima.codice).not.toBe(0)
      expect(prima.err.join('\n')).toContain('fuori dalle date del contratto')
      // inizio uguale (bordo incluso) e nessuna data di fine: passa
      const dopo = await ricarica(`data_inizio = '2024-01-01', data_fine = NULL`)
      expect(dopo.codice).toBe(0)
      expect(
        await owner.rigaAddebito.count({
          where: { tenantId: az.tenantId, legacyKey: '0001|RIG|2' },
        })
      ).toBe(1)
    })

    it('periodo che attraversa davvero il taglio: il canone non e marcato oltre il periodo concluso, WasteFlow lo fattura per intero', async () => {
      // taglio a meta' del secondo trimestre; senza scadenze «ogni anno» (con un taglio infrannuale bloccherebbero)
      const az = await pronta({ taglio: '2026-05-15', senzaAnnuali: true })
      const m = await marcatori(az)
      expect(m.filter(x => x.riga === 2).map(x => x.chiave)).toEqual(['2024-01-01/2026-03-31'])
      const s = await seleziona(az, '2026-04-01', '2026-06-30') // il trimestre che contiene il taglio
      const calcolato = calcolaDocumento(del(s, '000001-001')!.input)
      expect(calcolato.errori.map(e => e.codice)).not.toContain('CANONE_PERIODO_SOVRAPPOSTO')
      expect(fisse(calcolato)).toEqual([
        'PERIODO_CANONE|2026-04-01/2026-06-30',
        'PERIODO_CANONE|2026-04-01/2026-06-30',
        'PERIODO_CANONE|2026-04-01/2026-06-30',
        'PERIODO_CANONE|2026-04-01/2026-06-30',
      ])
    })

    it('un periodo precedente al taglio non rifattura le scadenze «ogni anno» gia fatturate (L1)', async () => {
      const az = await pronta({ tutteFatturate: true })
      const s = await seleziona(az, '2025-07-01', '2025-09-30')
      const calcolato = calcolaDocumento(del(s, '000001-001')!.input)
      expect(fisse(calcolato).filter(x => x.startsWith('SCADENZA_FISSO'))).toEqual([])
    })

    it('annullato, sospeso scaduto o senza righe: nessun documento; il contratto attivo si', async () => {
      const az = await pronta({ tutteFatturate: true })
      const s = await seleziona(az, '2027-01-01', '2027-03-31')
      expect(s.documenti.map(d => d.contrattoNumero)).toEqual(['000001-001'])
    })
  })

  describe('M2: righe fisse ed elenchi importati restano eliminabili dall app', () => {
    async function conUtente(az: Az) {
      const u = await owner.user.create({
        data: {
          tenantId: az.tenantId,
          keycloakId: `keycloak-i12b-${contatore}-${Date.now()}`,
          fiscalCode: 'RSSMRA80A01H501U',
          firstName: 'Mario',
          lastName: 'Rossi',
          email: `i12b-${contatore}-${Date.now()}@example.com`,
          role: 'ADMIN',
        },
      })
      return u.id
    }
    const nel = <R>(tenantId: string, fn: () => Promise<R>) =>
      TenantContext.run({ tenantId }, async () => await fn())

    it('una riga F con il pregresso importato NON si elimina: 409 dedicato, marcatori e riga intatti', async () => {
      const az = await azienda()
      await caricaTutto(az, await pacchettoPer(az))
      const utenteId = await conUtente(az)
      const prima = (await marcatori(az)).length
      for (const n of [2, 3]) {
        const riga = await owner.rigaAddebito.findFirstOrThrow({
          where: { tenantId: az.tenantId, legacyKey: `0001|RIG|${n}` },
        })
        const e = await nel(az.tenantId, () =>
          new RigheAddebitoService(app).elimina(az.tenantId, utenteId, riga.id, riga.versione)
        ).then(
          () => null,
          (x: unknown) => x
        )
        expect(e).toBeInstanceOf(ConflictException)
        expect((e as ConflictException).getResponse()).toMatchObject({
          error: 'RIGA_CON_PREGRESSO_IMPORTATO',
          message: expect.stringContaining('gestionale precedente'),
        })
        expect(await owner.rigaAddebito.count({ where: { id: riga.id } })).toBe(1)
      }
      expect((await marcatori(az)).length).toBe(prima)
    })

    it('una riga importata senza marcatori (quantita zero) resta eliminabile', async () => {
      const az = await azienda()
      await caricaTutto(az, await pacchettoPer(az))
      const utenteId = await conUtente(az)
      const riga = await owner.rigaAddebito.findFirstOrThrow({
        where: { tenantId: az.tenantId, legacyKey: '0001|RIG|12' },
      })
      await nel(az.tenantId, () =>
        new RigheAddebitoService(app).elimina(az.tenantId, utenteId, riga.id, riga.versione)
      )
      expect(await owner.rigaAddebito.count({ where: { id: riga.id } })).toBe(0)
    })

    it('un elenco con righe che portano il pregresso NON si elimina', async () => {
      const az = await azienda()
      await caricaTutto(az, await pacchettoPer(az))
      const utenteId = await conUtente(az)
      const prima = (await marcatori(az)).length
      const elenco = await owner.elencoAddebiti.findFirstOrThrow({
        where: { tenantId: az.tenantId, legacyKey: '0001|ELE|000001|001|001' },
      })
      const e = await nel(az.tenantId, () =>
        new ElenchiAddebitiService(app).elimina(az.tenantId, utenteId, elenco.id, elenco.versione)
      ).then(
        () => null,
        (x: unknown) => x
      )
      expect((e as ConflictException).getResponse()).toMatchObject({
        error: 'ELENCO_CON_PREGRESSO_IMPORTATO',
      })
      expect(await owner.elencoAddebiti.count({ where: { id: elenco.id } })).toBe(1)
      expect((await marcatori(az)).length).toBe(prima)
    })

    it('l elenco PRE creato dall import e predefinito', async () => {
      const az = await azienda()
      await caricaTutto(az, await pacchettoPer(az))
      const pre = await owner.elencoAddebiti.findFirstOrThrow({
        where: { tenantId: az.tenantId, codice: 'PRE' },
      })
      expect(pre.predefinito).toBe(true)
      expect(
        await owner.elencoAddebiti.count({ where: { tenantId: az.tenantId, predefinito: true } })
      ).toBe(1)
    })
  })
})
