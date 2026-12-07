/**
 * Pezzo I12a, T1-T2: catalogo addebiti (sei listini) contro Postgres reale COME `wasteflow_app`.
 * Staging SINTETICO (nessun `.bak`, nessun dato di cliente). Prove: caricamento con provenienza e
 * prezzi in decimale esatto, idempotenza (ricaricare lo stesso lotto non duplica ne' riscrive),
 * codici IVA, condizioni e codifiche SOLO per corrispondenza (mai creati), codice mancante = blocco
 * con errore chiaro, addebito manuale con lo stesso codice mai sovrascritto, RLS e immutabilita'
 * della provenienza.
 */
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
import {
  PrismaService,
  creaPrismaServiceApplicativo,
} from '../../../infrastructure/persistence/prisma.service'
import { partitaIvaUnica } from '../../../test-support/anagrafiche-di-test'
import { cancellaAziendeDiProva } from '../../../test-support/cancella-azienda-di-prova'
import { mappaValida } from '../../../test-support/migrazione/mappa-di-prova'
import {
  CampiAddebitoProva,
  scriviStagingAddebitiProva,
  sezioneAddebitiDiProva,
} from '../../../test-support/migrazione/staging-addebiti-di-prova'
import { apriPacchetto, PacchettoAperto } from '../pacchetto/lettore-pacchetto'
import { validaMappa } from '../pacchetto/mappa-import'
import { preparaPacchetto } from '../pacchetto/prepara-pacchetto'
import { validaRecordAddebito } from '../pacchetto/record-addebiti'
import { apriStaging } from '../staging/lettore-staging'
import { caricaAmbito, FaseCaricamentoFallitaError } from './carica-ambito'
import { CaricaPacchettoService } from './carica-pacchetto.service'
import { inserisciAddebiti } from './inserisci-addebiti'
import { LottiImportService } from './lotti-import.service'

describe('Pezzo I12a T1-T2: catalogo addebiti — Postgres reale, ruolo wasteflow_app', () => {
  const owner = new PrismaClient({ datasourceUrl: urlProprietario })
  let app: PrismaService
  let servizio: CaricaPacchettoService
  let lotti: LottiImportService
  const logger: any = {
    setContext: jest.fn(),
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  }
  const tenantCreati: string[] = []
  let radice: string
  let contatore = 0
  const seme = 7_200_000 + (Date.now() % 40_000)

  interface Az {
    tenantId: string
  }

  /** Azienda con i codici IVA, le codifiche e le condizioni che la mappa di prova richiede. */
  async function azienda(opzioni: { senzaIva10?: boolean; senzaCondizioneRb60?: boolean } = {}) {
    contatore++
    const t = await owner.tenant.create({
      data: { partitaIva: partitaIvaUnica(), ragioneSociale: 'Addebiti I12a SRL', country: 'IT' },
    })
    tenantCreati.push(t.id)
    const tenantId = t.id
    await owner.codiceIva.create({
      data: { tenantId, codice: '22', descrizione: 'IVA 22%', aliquota: '22' },
    })
    if (opzioni.senzaIva10 !== true) {
      await owner.codiceIva.create({
        data: { tenantId, codice: '10', descrizione: 'IVA 10%', aliquota: '10' },
      })
    }
    const cod = (genere: string, codice: string) =>
      owner.codificaAddebito.create({
        data: { tenantId, genere: genere as never, codice, descrizione: `Codifica ${codice}` },
      })
    await cod('GRUPPO', '001')
    await cod('GRUPPO', '002')
    await cod('CATEGORIA', '010')
    await cod('CENTRO_RICAVO', '001')
    await cod('CATEGORIA_STATISTICA_1', '011')
    await owner.condizionePagamento.create({
      data: {
        tenantId,
        codice: 'BB30',
        descrizione: 'Bonifico 30',
        modalita: 'MP05',
        giorniRate: [30],
      },
    })
    if (opzioni.senzaCondizioneRb60 !== true) {
      await owner.condizionePagamento.create({
        data: {
          tenantId,
          codice: 'RB60',
          descrizione: 'RiBa 60',
          modalita: 'MP12',
          giorniRate: [60],
        },
      })
    }
    return { tenantId } as Az
  }

  async function pacchettoPer(
    az: Az,
    opzioni: { righe?: readonly CampiAddebitoProva[]; sezione?: Record<string, unknown> } = {}
  ): Promise<PacchettoAperto> {
    const st = await scriviStagingAddebitiProva(
      await mkdtemp(join(radice, 'st-')),
      seme * 10 + contatore,
      { righe: opzioni.righe }
    )
    const mappa = validaMappa({
      ...mappaValida(),
      tenantId: az.tenantId,
      registri: [],
      unitaLocali: [],
      causali: [],
      agganci: [],
      addebiti: opzioni.sezione ?? sezioneAddebitiDiProva(),
    })
    const cartella = join(await mkdtemp(join(radice, 'pk-')), 'WW00012026')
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
  const argomenti = (az: Az, p: PacchettoAperto, ...altri: string[]): string[] => [
    '--tenant',
    az.tenantId,
    '--pacchetto',
    p.cartella,
    '--ambito',
    'ADDEBITI',
    ...altri,
  ]
  const carica = async (az: Az, p: PacchettoAperto, ...altri: string[]) => {
    const u = uscita()
    const codice = await eseguiCli(argomenti(az, p, ...altri), u.u, servizio)
    return { codice, ...u }
  }
  const addebitiDi = (az: Az) =>
    owner.addebito.findMany({ where: { tenantId: az.tenantId }, orderBy: { codice: 'asc' } })
  const prezziDi = async (az: Az, codice: string) =>
    await owner.$queryRaw<
      Array<{
        numero: number
        prezzo: string | null
        sconto: string | null
        provvigione: string | null
      }>
    >`SELECT p."numero", p."prezzo"::text AS prezzo, p."sconto", p."provvigione"
      FROM "prezzi_listino_addebito" p JOIN "addebiti" a ON a."id" = p."addebito_id"
      WHERE a."tenant_id" = ${az.tenantId}::uuid AND a."codice" = ${codice} ORDER BY p."numero"`
  const conteggiCodici = async (az: Az) => ({
    iva: await owner.codiceIva.count({ where: { tenantId: az.tenantId } }),
    codifiche: await owner.codificaAddebito.count({ where: { tenantId: az.tenantId } }),
    condizioni: await owner.condizionePagamento.count({ where: { tenantId: az.tenantId } }),
  })

  beforeAll(async () => {
    app = creaPrismaServiceApplicativo()
    await app.onModuleInit()
    lotti = new LottiImportService(app, logger)
    servizio = new CaricaPacchettoService(app, lotti, logger)
    radice = await mkdtemp(join(tmpdir(), 'carica-add-'))
  })
  beforeEach(() => jest.clearAllMocks())
  afterAll(async () => {
    await cancellaAziendeDiProva(owner, tenantCreati)
    await app.onModuleDestroy()
    await owner.$disconnect()
    await rm(radice, { recursive: true, force: true })
  })

  it('carica gli addebiti con provenienza, codifiche risolte e sei listini in decimale esatto', async () => {
    const az = await azienda()
    const p = await pacchettoPer(az)
    expect(
      p.manifest.file.filter(f => f.ambito === 'ADDEBITI').map(f => `${f.fase}:${f.righe}`)
    ).toEqual(['addebiti:3'])
    const prima = await conteggiCodici(az)
    const r = await carica(az, p)
    expect(r.err).toEqual([])
    expect(r.codice).toBe(0)
    expect(r.out.join('\n')).toContain('lette: 3; inserite: 3; saltate: 0')

    const righe = await addebitiDi(az)
    expect(righe.map(x => x.codice)).toEqual(['00001', '00002', '00003'])
    for (const x of righe) {
      expect(x).toMatchObject({ importSource: 'LEGACY', attivo: true, versione: 1 })
      expect(x.lottoImportId).not.toBeNull()
      expect(x.legacyKey).toBe(`0001|ADD|${x.codice}`)
    }
    const [a1, a2, a3] = righe
    expect(a1).toMatchObject({
      descrizione: 'Ritiro rifiuti speciali',
      unitaMisura: 'KG',
      tipo: 'V',
      tipoProvvigione: 'SCONTATO',
      appunti: 'primo appunto\nsecondo appunto',
      notaUsoInterno: 'nota interna',
    })
    expect(a2).toMatchObject({ tipo: 'F', tipoProvvigione: 'LORDO', unitaMisura: 'NR' })
    expect(a3).toMatchObject({ tipo: 'TS', unitaMisura: 'TON', codiceIvaId: null })

    // le codifiche sono quelle dell'azienda, col genere giusto
    const iva22 = await owner.codiceIva.findFirstOrThrow({
      where: { tenantId: az.tenantId, codice: '22' },
    })
    const iva10 = await owner.codiceIva.findFirstOrThrow({
      where: { tenantId: az.tenantId, codice: '10' },
    })
    expect(a1.codiceIvaId).toBe(iva22.id)
    expect(a2.codiceIvaId).toBe(iva10.id)
    const cod = async (genere: string, codice: string) =>
      (
        await owner.codificaAddebito.findFirstOrThrow({
          where: { tenantId: az.tenantId, genere: genere as never, codice },
        })
      ).id
    expect(a1.gruppoId).toBe(await cod('GRUPPO', '001'))
    expect(a2.gruppoId).toBe(await cod('GRUPPO', '002'))
    expect(a1.categoriaId).toBe(await cod('CATEGORIA', '010'))
    expect(a1.centroRicavoId).toBe(await cod('CENTRO_RICAVO', '001'))
    expect(a1.categoriaStatistica1Id).toBe(await cod('CATEGORIA_STATISTICA_1', '011'))
    expect(a1.categoriaStatistica2Id).toBeNull()

    // prezzi: sei per addebito, decimale esatto (numeric(14,6) letto come testo)
    expect(await prezziDi(az, '00001')).toEqual([
      { numero: 1, prezzo: '0.150000', sconto: '10+5', provvigione: '2' },
      { numero: 2, prezzo: '1234.500000', sconto: '10.5', provvigione: '1+1' },
      { numero: 3, prezzo: '12.000000', sconto: null, provvigione: null },
      { numero: 4, prezzo: '0.000001', sconto: null, provvigione: null },
      { numero: 5, prezzo: '12345678.123456', sconto: null, provvigione: null },
      { numero: 6, prezzo: null, sconto: null, provvigione: null },
    ])
    const p3 = await prezziDi(az, '00003')
    expect(p3).toHaveLength(6)
    expect(p3[0].prezzo).toBe('0.123457') // 0,1234565 arrotondato meta' per eccesso
    expect(p3.slice(1).every(x => x.prezzo === null)).toBe(true)
    expect(await prezziDi(az, '00002')).toHaveLength(6)

    // nessun codice IVA, codifica o condizione creato dall'import
    expect(await conteggiCodici(az)).toEqual(prima)

    // nessun valore dei record nei log e nelle uscite
    const tutto = JSON.stringify([r, logger.info.mock.calls, logger.warn.mock.calls])
    for (const v of ['Ritiro', 'appunto', '1234', 'nota interna']) expect(tutto).not.toContain(v)
  })

  it('idempotenza: ricaricare lo stesso lotto non duplica ne riscrive nulla', async () => {
    const az = await azienda()
    const p = await pacchettoPer(az)
    expect((await carica(az, p)).codice).toBe(0)
    const prima = await addebitiDi(az)
    const idPrima = prima.map(x => x.id)
    const prezziPrima = await owner.prezzoListinoAddebito.count({
      where: { tenantId: az.tenantId },
    })
    expect(prezziPrima).toBe(18)

    // Un utente corregge a mano un addebito importato: la riesecuzione non lo tocca.
    await owner.addebito.update({
      where: { id: prima[0].id },
      data: { descrizione: 'Descrizione corretta a mano' },
    })
    await owner.prezzoListinoAddebito.updateMany({
      where: { addebitoId: prima[0].id, numero: 1 },
      data: { prezzo: '9.99' },
    })

    const secondo = await carica(az, p)
    expect(secondo.codice).toBe(0)
    expect(secondo.out.join('\n')).toContain('lette: 3; inserite: 0; saltate: 3')
    const dopo = await addebitiDi(az)
    expect(dopo.map(x => x.id)).toEqual(idPrima)
    expect(dopo[0].descrizione).toBe('Descrizione corretta a mano')
    expect(await owner.prezzoListinoAddebito.count({ where: { tenantId: az.tenantId } })).toBe(18)
    expect((await prezziDi(az, '00001'))[0].prezzo).toBe('9.990000')
    const lotto = await owner.lottoImport.findMany({
      where: { tenantId: az.tenantId, ambito: 'ADDEBITI' },
    })
    expect(lotto.map(l => l.stato)).toEqual(['COMPLETATO', 'COMPLETATO'])

    // una terza volta con blocchi da una riga: stesso risultato
    const terzo = await carica(az, p, '--dimensione-blocco', '1')
    expect(terzo.out.join('\n')).toContain('inserite: 0; saltate: 3')
    expect(await addebitiDi(az)).toHaveLength(3)
  })

  it('lo stesso pacchetto su due aziende: ciascuna ha i suoi addebiti (chiave unica per azienda)', async () => {
    const a = await azienda()
    const b = await azienda()
    expect((await carica(a, await pacchettoPer(a))).codice).toBe(0)
    expect((await carica(b, await pacchettoPer(b))).codice).toBe(0)
    expect(await addebitiDi(a)).toHaveLength(3)
    expect(await addebitiDi(b)).toHaveLength(3)
  })

  it('--verifica e di sola lettura e non crea lotti', async () => {
    const az = await azienda()
    const p = await pacchettoPer(az)
    const v = await carica(az, p, '--verifica')
    expect(v.codice).toBe(0)
    expect(v.out.join('\n')).toContain('righe.addebiti: 3')
    expect(await addebitiDi(az)).toHaveLength(0)
    expect(await owner.lottoImport.count({ where: { tenantId: az.tenantId } })).toBe(0)
  })

  describe('codici IVA, condizioni e codifiche: solo per corrispondenza', () => {
    it('un codice IVA della mappa che non esiste in azienda blocca la verifica e non ne crea uno', async () => {
      const az = await azienda({ senzaIva10: true })
      const p = await pacchettoPer(az)
      const prima = await conteggiCodici(az)
      const r = await carica(az, p)
      expect(r.codice).toBe(2)
      expect(r.err.join('\n')).toContain('BLOCCANTE CODICE_IVA_O_CODIFICA_INESISTENTE: 1')
      expect(await addebitiDi(az)).toHaveLength(0)
      expect(await owner.lottoImport.count({ where: { tenantId: az.tenantId } })).toBe(0)
      expect(await conteggiCodici(az)).toEqual(prima)
    })

    it('un codice IVA o una codifica DISATTIVATI non bloccano: --verifica li segnala come avviso', async () => {
      const az = await azienda()
      await owner.codiceIva.updateMany({
        where: { tenantId: az.tenantId, codice: '22' },
        data: { attivo: false },
      })
      await owner.codificaAddebito.updateMany({
        where: { tenantId: az.tenantId, genere: 'GRUPPO', codice: '001' },
        data: { attiva: false },
      })
      const p = await pacchettoPer(az)
      const v = await carica(az, p, '--verifica')
      expect(v.codice).toBe(0)
      expect(v.out.join('\n')).toContain('avviso.CODICE_IVA_O_CODIFICA_DISATTIVATA: 2')
      expect(v.err.join('\n')).not.toContain('BLOCCANTE')
      // l'avviso non impedisce il caricamento
      expect((await carica(az, p)).codice).toBe(0)
      expect(await addebitiDi(az)).toHaveLength(3)
    })

    it('con codici tutti attivi nessun avviso', async () => {
      const az = await azienda()
      const v = await carica(az, await pacchettoPer(az), '--verifica')
      expect(v.out.join('\n')).not.toContain('CODICE_IVA_O_CODIFICA_DISATTIVATA')
    })

    it('anche saltando la verifica il blocco FALLISCE con un errore chiaro e non scrive nulla', async () => {
      const az = await azienda({ senzaIva10: true })
      const p = await pacchettoPer(az)
      const righe: ReturnType<typeof validaRecordAddebito>[] = []
      for await (const { record } of p.leggi('ADDEBITI', 'addebiti')) {
        righe.push(validaRecordAddebito(record, p.mappa))
      }
      let errore: unknown
      try {
        await caricaAmbito(
          { prisma: app, lotti, logger },
          az.tenantId,
          {
            importSource: 'LEGACY',
            archivio: 'WW00012026',
            ambito: 'ADDEBITI',
            formatoStaging: 'wasteflow-pacchetto/1',
            hashStaging: p.hashManifest,
            avviatoDa: null,
          },
          [
            {
              nome: 'addebiti',
              righe: async () => righe,
              opzioni: { inserisciBlocco: inserisciAddebiti },
            },
          ]
        )
      } catch (e) {
        errore = e
      }
      expect(errore).toBeInstanceOf(FaseCaricamentoFallitaError)
      expect((errore as FaseCaricamentoFallitaError).causa).toContain(
        "un codice IVA o una codifica dell'addebito della mappa non esiste nell'azienda"
      )
      // il blocco e' una transazione sola: nemmeno gli addebiti che precedono quello difettoso restano
      expect(await addebitiDi(az)).toHaveLength(0)
      expect(await owner.prezzoListinoAddebito.count({ where: { tenantId: az.tenantId } })).toBe(0)
      expect(await owner.codiceIva.count({ where: { tenantId: az.tenantId, codice: '10' } })).toBe(
        0
      )
      const lotto = await owner.lottoImport.findFirstOrThrow({ where: { tenantId: az.tenantId } })
      expect(lotto.stato).toBe('FALLITO')
    })

    it('una codifica della mappa che non esiste in azienda blocca (genere sbagliato compreso)', async () => {
      const az = await azienda()
      // la categoria `010` esiste solo come CATEGORIA: dichiararla come CENTRO_RICAVO non basta
      const sezione = sezioneAddebitiDiProva() as { codifiche: Array<Record<string, string>> }
      sezione.codifiche = sezione.codifiche.map(c =>
        c.genere === 'CENTRO_RICAVO' ? { ...c, codice: '010' } : c
      )
      const p = await pacchettoPer(az, { sezione: sezione as never })
      const r = await carica(az, p)
      expect(r.codice).toBe(2)
      expect(r.err.join('\n')).toContain('BLOCCANTE CODICE_IVA_O_CODIFICA_INESISTENTE: 1')
      expect(await addebitiDi(az)).toHaveLength(0)
    })

    it('una condizione di pagamento della mappa che non esiste in azienda blocca la verifica', async () => {
      const az = await azienda({ senzaCondizioneRb60: true })
      const p = await pacchettoPer(az)
      const r = await carica(az, p, '--verifica')
      expect(r.codice).toBe(2)
      expect(r.err.join('\n')).toContain('BLOCCANTE CONDIZIONE_PAGAMENTO_INESISTENTE: 1')
      const c = await carica(az, p)
      expect(c.codice).toBe(2)
      expect(await addebitiDi(az)).toHaveLength(0)
    })

    it('un codice IVA della mappa non usato dagli addebiti non e mai creato', async () => {
      const az = await azienda()
      const sezione = sezioneAddebitiDiProva() as { codiciIva: Array<Record<string, string>> }
      sezione.codiciIva.push({ legacy: '04', codice: '04' })
      const prima = await conteggiCodici(az)
      expect((await carica(az, await pacchettoPer(az, { sezione: sezione as never }))).codice).toBe(
        0
      )
      expect(await conteggiCodici(az)).toEqual(prima)
    })
  })

  it('un addebito manuale con lo stesso codice e bloccante e non si sovrascrive', async () => {
    const az = await azienda()
    const gruppo = await owner.codificaAddebito.findFirstOrThrow({
      where: { tenantId: az.tenantId, genere: 'GRUPPO', codice: '001' },
    })
    const manuale = await owner.addebito.create({
      data: {
        tenantId: az.tenantId,
        codice: '00002',
        descrizione: 'Manuale',
        gruppoId: gruppo.id,
        unitaMisura: 'NR',
      },
    })
    const p = await pacchettoPer(az)
    const r = await carica(az, p)
    expect(r.codice).toBe(2)
    expect(r.err.join('\n')).toContain('BLOCCANTE CODICE_ADDEBITO_GIA_PRESENTE_NON_IMPORTATO: 1')
    const dopo = await addebitiDi(az)
    expect(dopo).toHaveLength(1)
    expect(dopo[0]).toMatchObject({ id: manuale.id, descrizione: 'Manuale', importSource: null })

    // saltando la verifica il blocco fallisce per l'unico (tenant, codice): nessun addebito scritto
    const righe: ReturnType<typeof validaRecordAddebito>[] = []
    for await (const { record } of p.leggi('ADDEBITI', 'addebiti')) {
      righe.push(validaRecordAddebito(record, p.mappa))
    }
    await expect(
      caricaAmbito(
        { prisma: app, lotti, logger },
        az.tenantId,
        {
          importSource: 'LEGACY',
          archivio: 'WW00012026',
          ambito: 'ADDEBITI',
          formatoStaging: 'wasteflow-pacchetto/1',
          hashStaging: p.hashManifest,
          avviatoDa: null,
        },
        [
          {
            nome: 'addebiti',
            righe: async () => righe,
            opzioni: { inserisciBlocco: inserisciAddebiti },
          },
        ]
      )
    ).rejects.toBeInstanceOf(FaseCaricamentoFallitaError)
    expect(await addebitiDi(az)).toHaveLength(1)
    expect(await owner.prezzoListinoAddebito.count({ where: { tenantId: az.tenantId } })).toBe(0)
  })

  it('mappa di un altra azienda: TENANT_DIVERSO, nessuna scrittura', async () => {
    const a = await azienda()
    const b = await azienda()
    const p = await pacchettoPer(a)
    const r = await carica(b, p)
    expect(r.codice).toBe(2)
    expect(r.err.join('\n')).toContain('BLOCCANTE TENANT_DIVERSO')
    expect(await addebitiDi(b)).toHaveLength(0)
    expect(await addebitiDi(a)).toHaveLength(0)
  })

  describe('RLS e provenienza', () => {
    it('un altra azienda non vede nessun addebito ne prezzo importato', async () => {
      const a = await azienda()
      const b = await azienda()
      expect((await carica(a, await pacchettoPer(a))).codice).toBe(0)
      const viste = await TenantContext.run({ tenantId: b.tenantId }, () =>
        app.$transaction(async tx => ({
          addebiti: await tx.addebito.count(),
          prezzi: await tx.prezzoListinoAddebito.count(),
        }))
      )
      expect(viste).toEqual({ addebiti: 0, prezzi: 0 })
      const proprie = await TenantContext.run({ tenantId: a.tenantId }, () =>
        app.$transaction(async tx => ({
          addebiti: await tx.addebito.count(),
          prezzi: await tx.prezzoListinoAddebito.count(),
        }))
      )
      expect(proprie).toEqual({ addebiti: 3, prezzi: 18 })
    })

    it('il ruolo applicativo non scrive per un altra azienda (RLS) e non cambia la provenienza (trigger)', async () => {
      const a = await azienda()
      const b = await azienda()
      expect((await carica(a, await pacchettoPer(a))).codice).toBe(0)
      const da = (await addebitiDi(a))[0]
      // dal contesto di B: l'addebito di A non si vede e non si aggiorna
      const toccate = await TenantContext.run({ tenantId: b.tenantId }, () =>
        app.$transaction(async tx =>
          tx.addebito.updateMany({ where: { id: da.id }, data: { descrizione: 'Intrusione' } })
        )
      )
      expect(toccate.count).toBe(0)
      // ... e dal contesto di B non si inserisce un addebito intestato ad A (WITH CHECK della RLS)
      const gruppoA = await owner.codificaAddebito.findFirstOrThrow({
        where: { tenantId: a.tenantId, genere: 'GRUPPO', codice: '001' },
      })
      await expect(
        TenantContext.run({ tenantId: b.tenantId }, () =>
          app.$transaction(async tx =>
            tx.addebito.create({
              data: {
                tenantId: a.tenantId,
                codice: '88888',
                descrizione: 'Intrusione',
                gruppoId: gruppoA.id,
                unitaMisura: 'KG',
              },
            })
          )
        )
      ).rejects.toThrow()
      expect(await owner.addebito.count({ where: { codice: '88888' } })).toBe(0)
      expect(
        (await owner.addebito.findUniqueOrThrow({ where: { id: da.id } })).descrizione
      ).not.toBe('Intrusione')
      // la provenienza e immutabile anche per il proprietario
      await expect(
        owner.addebito.update({ where: { id: da.id }, data: { legacyKey: '0001|ADD|99999' } })
      ).rejects.toThrow()
      await expect(
        owner.addebito.update({ where: { id: da.id }, data: { importSource: null } })
      ).rejects.toThrow()
      await expect(
        owner.addebito.update({ where: { id: da.id }, data: { lottoImportId: null } })
      ).rejects.toThrow()
    })

    it('vincoli del database: provenienza tutta o niente, formato della chiave, lotto della stessa azienda', async () => {
      const a = await azienda()
      const b = await azienda()
      expect((await carica(a, await pacchettoPer(a))).codice).toBe(0)
      const lottoA = (await owner.lottoImport.findFirstOrThrow({ where: { tenantId: a.tenantId } }))
        .id
      const gruppoB = await owner.codificaAddebito.findFirstOrThrow({
        where: { tenantId: b.tenantId, genere: 'GRUPPO', codice: '001' },
      })
      const base = {
        tenantId: b.tenantId,
        descrizione: 'Prova',
        gruppoId: gruppoB.id,
        unitaMisura: 'KG',
      }
      // solo una delle tre colonne
      await expect(
        owner.addebito.create({ data: { ...base, codice: '70001', importSource: 'LEGACY' } })
      ).rejects.toThrow()
      // chiave non nel formato
      await expect(
        owner.addebito.create({
          data: {
            ...base,
            codice: '70002',
            importSource: 'LEGACY',
            legacyKey: 'xx',
            lottoImportId: lottoA,
          },
        })
      ).rejects.toThrow()
      // lotto di un'altra azienda (FK composta)
      await expect(
        owner.addebito.create({
          data: {
            ...base,
            codice: '70003',
            importSource: 'LEGACY',
            legacyKey: '0001|ADD|70003',
            lottoImportId: lottoA,
          },
        })
      ).rejects.toThrow()
      expect(await addebitiDi(b)).toHaveLength(0)
    })

    it('un addebito creato dall app resta senza provenienza e convive con quelli importati', async () => {
      const az = await azienda()
      expect((await carica(az, await pacchettoPer(az))).codice).toBe(0)
      const gruppo = await owner.codificaAddebito.findFirstOrThrow({
        where: { tenantId: az.tenantId, genere: 'GRUPPO', codice: '001' },
      })
      const x = await owner.addebito.create({
        data: {
          tenantId: az.tenantId,
          codice: '00099',
          descrizione: 'A mano',
          gruppoId: gruppo.id,
          unitaMisura: 'NR',
        },
      })
      expect(x).toMatchObject({ importSource: null, legacyKey: null, lottoImportId: null })
      expect(await addebitiDi(az)).toHaveLength(4)
    })
  })
})
