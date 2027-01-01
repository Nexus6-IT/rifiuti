/**
 * Completamento del codice R/D dei FIR importati prima che l'import lo conservasse, contro Postgres
 * reale COME `wasteflow_app`. I FIR «vecchi» si ottengono caricando un pacchetto e svuotando il
 * codice col proprietario. FIXTURE SINTETICHE.
 */
import { PrismaClient } from '@prisma/client'
import { execFile } from 'child_process'
import { existsSync } from 'fs'
import { mkdtemp, readFile, rm, stat } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'
import { promisify } from 'util'
import { urlComeRuolo } from '../../../infrastructure/database/client-come-ruolo'

const urlProprietario =
  process.env.DATABASE_URL ??
  'postgresql://wasteflow:wasteflow_ci@127.0.0.1:55447/wasteflow_ci?schema=public'
process.env.DATABASE_URL = urlComeRuolo(
  'wasteflow_app',
  process.env.DB_APP_PASSWORD ?? 'wasteflow_app_dev',
  urlProprietario
)

import { eseguiCli as carica } from '../../../cli/migrazione-carica'
import { eseguiCli } from '../../../cli/migrazione-completa-codici-fir'
import {
  PrismaService,
  creaPrismaServiceApplicativo,
} from '../../../infrastructure/persistence/prisma.service'
import { partitaIvaUnica } from '../../../test-support/anagrafiche-di-test'
import {
  cancellaAziendeDiProva,
  cancellaRigheImportateDiProva,
} from '../../../test-support/cancella-azienda-di-prova'
import { mappaValida } from '../../../test-support/migrazione/mappa-di-prova'
import {
  CasoFir,
  scriviStagingFirProva,
} from '../../../test-support/migrazione/staging-fir-di-prova'
import { CaricaPacchettoService } from '../caricamento/carica-pacchetto.service'
import { LottiImportService } from '../caricamento/lotti-import.service'
import { apriPacchetto } from '../pacchetto/lettore-pacchetto'
import { validaMappa } from '../pacchetto/mappa-import'
import { preparaPacchetto } from '../pacchetto/prepara-pacchetto'
import { apriStaging } from '../staging/lettore-staging'

const CASI: readonly CasoFir[] = [
  { cod: 1, formu: 'A0001/26', moda: 'D1' },
  { cod: 2, formu: 'A0002/26', moda: 'R13' },
  { cod: 3, formu: 'A0003/26', moda: 'R3' },
  { cod: 12, formu: 'A0012/26', prod: '000005.0001', tras: '' }, // origine senza codice
  { cod: 13, formu: 'A0013/26', prod: '000006.0001', moda: 'D15' },
  { cod: 15, formu: 'A0015/26', moda: 'R' },
]

describe('Completamento del codice R/D dei FIR importati (Postgres, wasteflow_app)', () => {
  const owner = new PrismaClient({ datasourceUrl: urlProprietario })
  let app: PrismaService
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
  const seme = 7_100_000 + (Date.now() % 100_000)

  const uscita = () => {
    const out: string[] = []
    const err: string[] = []
    return {
      out,
      err,
      u: { scrivi: (m: string) => out.push(m), errore: (m: string) => err.push(m) },
    }
  }

  beforeAll(async () => {
    app = creaPrismaServiceApplicativo()
    await app.onModuleInit()
    radice = await mkdtemp(join(tmpdir(), 'codici-fir-'))
  })
  afterAll(async () => {
    if (tenantCreati.length > 0) {
      await cancellaRigheImportateDiProva(owner, tx =>
        tx.fIR.deleteMany({ where: { tenantId: { in: tenantCreati } } })
      )
    }
    await cancellaAziendeDiProva(owner, tenantCreati)
    await app.onModuleDestroy()
    await owner.$disconnect()
    await rm(radice, { recursive: true, force: true })
  })

  /** Azienda con i FIR di `CASI` importati e col codice R/D svuotato, come prima della correzione. */
  async function importati() {
    contatore++
    const prova = await scriviStagingFirProva(
      await mkdtemp(join(radice, 'st-')),
      seme * 10 + contatore,
      { casi: CASI }
    )
    const t = await owner.tenant.create({
      data: { partitaIva: partitaIvaUnica(), ragioneSociale: 'Codici FIR SRL', country: 'IT' },
    })
    tenantCreati.push(t.id)
    const u = await owner.user.create({
      data: {
        tenantId: t.id,
        keycloakId: `kc-codici-fir-${seme}-${contatore}`,
        fiscalCode: `CODFI${seme}${contatore}`.slice(0, 16),
        firstName: 'Operatore',
        lastName: 'Import',
        email: `codici-fir-${seme}-${contatore}@example.test`,
      },
    })
    const propria = await owner.ditta.create({
      data: { tenantId: t.id, ragioneSociale: 'PROPRIA SRL', partitaIva: partitaIvaUnica() },
    })
    const sede = await owner.sedeDitta.create({
      data: {
        tenantId: t.id,
        dittaId: propria.id,
        via: 'Via Propria',
        civico: '7',
        cap: '80100',
        comune: 'Napoli',
        provincia: 'NA',
        principale: true,
      },
    })
    const agg = await owner.ditta.create({
      data: { tenantId: t.id, ragioneSociale: 'GIA PRESENTE', partitaIva: prova.piva.agganciata },
    })
    const mappa = validaMappa({
      ...mappaValida(),
      tenantId: t.id,
      registri: [],
      unitaLocali: [{ legacy: 'X1.0001', sedeId: sede.id, unitaLocaleId: null }],
      causali: [],
      agganci: [{ partitaIva: prova.piva.agganciata, dittaId: agg.id }],
    })
    const cartella = join(await mkdtemp(join(radice, 'pk-')), 'WW00012026')
    await preparaPacchetto(await apriStaging(prova.cartella), mappa, cartella)
    const p = await apriPacchetto(cartella)
    const servizio = new CaricaPacchettoService(app, new LottiImportService(app, logger), logger)
    const base = ['--tenant', t.id, '--pacchetto', p.cartella, '--ambito']
    expect(await carica([...base, 'ANAGRAFICHE'], uscita().u, servizio)).toBe(0)
    expect(await carica([...base, 'FIR', '--operatore', u.id], uscita().u, servizio)).toBe(0)
    await owner.fIR.updateMany({ where: { tenantId: t.id }, data: { wasteOperationCode: null } })
    const args = ['--tenant', t.id, '--pacchetto', p.cartella]
    return { tenantId: t.id, userId: u.id, args }
  }

  const firDi = async (tenantId: string) =>
    new Map(
      (await owner.fIR.findMany({ where: { tenantId } })).map(f => [f.firNumber as string, f])
    )
  const codici = async (tenantId: string) =>
    Object.fromEntries(
      [...(await firDi(tenantId))].map(([n, f]) => [n, f.wasteOperationCode]).sort()
    )
  let rapporti = 0
  const nuovoRapporto = () => join(radice, `applica-${++rapporti}.json`)
  const leggiRapporto = async (file: string) => JSON.parse(await readFile(file, 'utf8'))
  const conRapporto = (args: string[], file = nuovoRapporto()) => [
    ...args,
    '--applica',
    '--rapporto',
    file,
  ]

  /** L'SQL di annullamento del runbook, lanciato come in psql col ruolo applicativo. */
  async function annulla(tenantId: string, ids: string[]) {
    const runbook = await readFile(
      join(__dirname, '../../../../../../docs/operazioni/completamento-codice-fir-importati.md'),
      'utf8'
    )
    const blocco = /## Come si annulla[\s\S]*?```sql\n([\s\S]*?)```/.exec(runbook)![1]
    const istruzioni = blocco
      .replace(/--.*$/gm, '')
      .replaceAll('<uuid azienda>', tenantId)
      .replaceAll('<id COMPILATO>', ids.map(x => `'${x}'`).join(', '))
      .split(';')
      .map(x => x.trim())
      .filter(x => x !== '' && !/^(BEGIN|COMMIT)$/i.test(x))
    await app.$transaction(async tx => {
      for (const x of istruzioni) await tx.$executeRawUnsafe(x)
    })
  }

  /**
   * Un'altra transazione blocca il FIR, fa `scrivi` e fa COMMIT solo quando `azione` risulta ferma
   * su quel lock (`pg_blocking_pids`): la gara e' sempre la stessa.
   */
  async function inGara<T>(
    firId: string,
    scrivi: (tx: Parameters<Parameters<PrismaClient['$transaction']>[0]>[0]) => Promise<unknown>,
    azione: () => Promise<T>
  ): Promise<T> {
    let inCorso: Promise<T> | undefined
    await owner.$transaction(
      async tx => {
        const [{ pid }] = await tx.$queryRaw<Array<{ pid: number }>>`SELECT pg_backend_pid() AS pid`
        await tx.$queryRaw`SELECT id FROM firs WHERE id = ${firId}::uuid FOR NO KEY UPDATE`
        await scrivi(tx)
        inCorso = azione()
        for (let i = 0; ; i++) {
          const [{ n }] = await owner.$queryRaw<Array<{ n: bigint }>>`
            SELECT count(*)::bigint AS n FROM pg_stat_activity
             WHERE ${pid}::int = ANY(pg_blocking_pids(pid))`
          if (n > 0) break
          if (i > 500) throw new Error('nessuno in attesa del lock')
        }
      },
      { timeout: 20_000 }
    )
    return await inCorso!
  }

  const firma = (firId: string, tenantId: string, userId: string) => ({
    firId,
    tenantId,
    userId,
    role: 'PRODUTTORE',
    signedAt: new Date(),
    signatureValue: 'x',
    certificateHash: 'x',
    documentHash: 'x',
  })

  /** `prima(n)` gira prima della n-esima transazione: 0 e' la lettura, poi una per FIR scritto. */
  const conAggancio = (
    prima: (n: number) => Promise<void> | void,
    databaseGiu: () => boolean = () => false
  ): PrismaService => {
    let n = 0
    return new Proxy(app, {
      get(t, p) {
        if (p === '$queryRaw' && databaseGiu())
          return () => Promise.reject(new Error('connessione persa'))
        if (p === '$transaction')
          return async (fn: Parameters<PrismaService['$transaction']>[0]) => {
            await prima(n++)
            return await t.$transaction(fn as never)
          }
        const v = Reflect.get(t, p)
        return typeof v === 'function' ? v.bind(t) : v
      },
    })
  }
  const audit = (tenantId: string) =>
    owner.activityLog.findMany({
      where: { tenantId, action: 'FIR_CODICE_OPERAZIONE_COMPLETATO' },
    })

  it('di default non scrive; con --applica riempie solo i vuoti, una volta sola', async () => {
    const a = await importati()
    const prima = await firDi(a.tenantId)
    // valorizzato dopo l'import: non si tocca. Stringa vuota: e' un vuoto.
    await owner.fIR.update({
      where: { id: prima.get('A0003/26')!.id },
      data: { wasteOperationCode: 'R5' },
    })
    await owner.fIR.update({
      where: { id: prima.get('A0015/26')!.id },
      data: { wasteOperationCode: '' },
    })

    const rapporto = join(radice, `rapporto-${contatore}.json`)
    const verifica = uscita()
    expect(await eseguiCli([...a.args, '--rapporto', rapporto], verifica.u, app)).toBe(0)
    expect(verifica.out).toContain('DA_COMPILARE: 4')
    expect(verifica.out).toContain('A0012/26 CODICE_NON_RICAVABILE')
    expect((await codici(a.tenantId))['A0001/26']).toBeNull()
    expect(await audit(a.tenantId)).toHaveLength(0)
    expect((await stat(rapporto)).mode & 0o777).toBe(0o600)
    expect(JSON.parse(await readFile(rapporto, 'utf8'))).toMatchObject({
      applicato: false,
      tenantId: a.tenantId,
      senzaCodice: 5,
      conteggi: { DA_COMPILARE: 4, CODICE_NON_RICAVABILE: 1 },
    })

    const applica = uscita()
    expect(await eseguiCli(conRapporto(a.args), applica.u, app)).toBe(0)
    expect(applica.out).toContain('COMPILATO: 4')
    expect(await codici(a.tenantId)).toEqual({
      'A0001/26': 'D1',
      'A0002/26': 'R13',
      'A0003/26': 'R5',
      'A0012/26': null,
      'A0013/26': 'D15',
      'A0015/26': 'R',
    })
    const dopo = await firDi(a.tenantId)
    expect(dopo.get('A0001/26')).toMatchObject({
      versione: prima.get('A0001/26')!.versione + 1,
      status: prima.get('A0001/26')!.status,
      bloccatoInvio: true,
    })
    expect(dopo.get('A0003/26')!.versione).toBe(prima.get('A0003/26')!.versione)
    const righe = await audit(a.tenantId)
    expect(righe).toHaveLength(4)
    expect(righe.find(r => r.firId === prima.get('A0001/26')!.id)!.metadata).toMatchObject({
      codice: 'D1',
      versionePrecedente: prima.get('A0001/26')!.versione,
    })

    const ancora = uscita()
    expect(await eseguiCli(conRapporto(a.args), ancora.u, app)).toBe(0)
    expect(ancora.out).toContain('FIR importati senza codice: 1')
    expect(await audit(a.tenantId)).toHaveLength(4)
    expect((await firDi(a.tenantId)).get('A0001/26')!.versione).toBe(dopo.get('A0001/26')!.versione)
  })

  it('firmati, trasmessi, annullati e discordanti si segnalano e non si toccano', async () => {
    const a = await importati()
    const prima = await firDi(a.tenantId)
    const id = (n: string) => prima.get(n)!.id
    await owner.fIRSignature.create({
      data: {
        firId: id('A0001/26'),
        tenantId: a.tenantId,
        userId: a.userId,
        role: 'PRODUTTORE',
        signedAt: new Date(),
        signatureValue: 'x',
        certificateHash: 'x',
        documentHash: 'x',
      },
    })
    await owner.fIR.update({
      where: { id: id('A0002/26') },
      data: { rentriNumeroFir: 'ABCDE 000001 AA' },
    })
    await owner.fIR.update({ where: { id: id('A0003/26') }, data: { status: 'CANCELLED' } })
    await owner.fIR.update({
      where: { id: id('A0013/26') },
      data: { wasteOperationType: 'RECOVERY' }, // il pacchetto dice D15
    })

    const u = uscita()
    expect(await eseguiCli(conRapporto(a.args), u.u, app)).toBe(0)
    for (const riga of [
      'A0001/26 FIRMATO',
      'A0002/26 TRASMESSO_RENTRI',
      'A0003/26 ANNULLATO',
      'A0013/26 DISCORDANTE',
      'COMPILATO: 1',
    ])
      expect(u.out).toContain(riga)
    expect(await codici(a.tenantId)).toMatchObject({
      'A0001/26': null,
      'A0002/26': null,
      'A0003/26': null,
      'A0013/26': null,
      'A0015/26': 'R',
    })
    expect(await audit(a.tenantId)).toHaveLength(1)
  })

  it('un pacchetto di un altra azienda e rifiutato e nulla cambia; argomenti errati: 64', async () => {
    const a = await importati()
    const b = await importati()
    const incrociati = conRapporto(['--tenant', b.tenantId, '--pacchetto', a.args[3]])
    expect(await eseguiCli(incrociati, uscita().u, app)).toBe(2)
    expect((await codici(b.tenantId))['A0001/26']).toBeNull()
    expect((await codici(a.tenantId))['A0001/26']).toBeNull()
    expect(await eseguiCli([...a.args, '--esegui'], uscita().u, app)).toBe(64)
    expect(await eseguiCli(['--applica'], uscita().u, app)).toBe(64)
  })

  it('--applica senza rapporto o con un percorso non scrivibile: 64 e nessuna modifica', async () => {
    const a = await importati()
    expect(await eseguiCli([...a.args, '--applica'], uscita().u, app)).toBe(64)
    const u = uscita()
    const altrove = join(radice, 'non-esiste', 'r.json')
    expect(await eseguiCli(conRapporto(a.args, altrove), u.u, app)).toBe(64)
    expect(u.err.join('\n')).toContain(altrove)
    expect(Object.values(await codici(a.tenantId)).every(c => c === null)).toBe(true)
    expect(await audit(a.tenantId)).toHaveLength(0)
  })

  it('l elenco di cio che cambia e su disco prima della prima scrittura; interrotto, il rapporto dice il vero', async () => {
    const a = await importati()
    const file = nuovoRapporto()
    let piano: any
    let fatte = 0
    const prisma = conAggancio(async n => {
      if (n === 1) piano = await leggiRapporto(file)
      if (n >= 1) fatte++
    })
    const codice = await eseguiCli(conRapporto(a.args, file), uscita().u, prisma, {
      interrotto: () => fatte >= 2,
    })
    expect(codice).toBe(1)

    expect(piano).toMatchObject({ stato: 'IN_CORSO', conteggi: { DA_COMPILARE: 5 } })
    expect(piano.righe.find((r: any) => r.firNumber === 'A0001/26')).toMatchObject({
      valorePrecedente: null,
      valoreNuovo: 'D1',
    })
    const finale = await leggiRapporto(file)
    expect(finale).toMatchObject({
      stato: 'INTERROTTO',
      conteggi: { COMPILATO: 2, NON_ELABORATO: 3 },
    })
    const scritti = finale.righe.filter((r: any) => r.esito === 'COMPILATO')
    expect((await audit(a.tenantId)).map(r => r.firId).sort()).toEqual(
      scritti.map((r: any) => r.firId).sort()
    )
    // il piano resta, anche dopo il rapporto finale
    expect(await leggiRapporto(`${file}.piano`)).toMatchObject({ stato: 'IN_CORSO' })
  })

  it('l SQL di annullamento del runbook azzera solo cio che il CLI ha scritto ed e ancora intatto', async () => {
    const a = await importati()
    const altra = await importati()
    const u = uscita()
    const file = nuovoRapporto()
    expect(await eseguiCli(conRapporto(a.args, file), u.u, app)).toBe(0)
    expect(await eseguiCli(conRapporto(altra.args), uscita().u, app)).toBe(0)
    const prima = await firDi(a.tenantId)
    const id = (n: string) => prima.get(n)!.id
    // nel frattempo: uno corretto a mano, uno firmato, uno trasmesso
    await owner.fIR.update({ where: { id: id('A0001/26') }, data: { wasteOperationCode: 'D9' } })
    await owner.fIRSignature.create({
      data: {
        firId: id('A0002/26'),
        tenantId: a.tenantId,
        userId: a.userId,
        role: 'PRODUTTORE',
        signedAt: new Date(),
        signatureValue: 'x',
        certificateHash: 'x',
        documentHash: 'x',
      },
    })
    await owner.fIR.update({
      where: { id: id('A0003/26') },
      data: { rentriNumeroFir: 'ABCDE 000002 AA' },
    })

    const compilati = (await leggiRapporto(file)).righe
      .filter((r: any) => r.esito === 'COMPILATO')
      .map((r: any) => r.firId)
    await annulla(a.tenantId, compilati)

    const annullamenti = await owner.activityLog.findMany({
      where: { tenantId: a.tenantId, action: 'FIR_CODICE_OPERAZIONE_ANNULLATO' },
    })
    // i due intatti: A0013 e A0015
    expect(annullamenti.map(x => x.firId).sort()).toEqual([id('A0013/26'), id('A0015/26')].sort())
    expect(annullamenti.find(x => x.firId === id('A0013/26'))!.metadata).toEqual({
      codiceRimosso: 'D15',
    })
    expect(await codici(a.tenantId)).toEqual({
      'A0001/26': 'D9',
      'A0002/26': 'R13',
      'A0003/26': 'R3',
      'A0012/26': null,
      'A0013/26': null,
      'A0015/26': null,
    })
    expect((await codici(altra.tenantId))['A0013/26']).toBe('D15')
  })

  it('un legame RENTRI fuori da firs.rentri_numero_fir esclude il FIR', async () => {
    const a = await importati()
    const prima = await firDi(a.tenantId)
    const id = (n: string) => prima.get(n)!.id
    await owner.rENTRISyncLog.create({
      data: {
        firId: id('A0001/26'),
        tenantId: a.tenantId,
        status: 'PENDING',
        attempt: 1,
        requestPayload: '{}',
      },
    })
    await owner.rentriNumeroVidimato.create({
      data: {
        tenantId: a.tenantId,
        numIscrSito: 'SITO',
        codiceBlocco: 'BLOCCO',
        progressivo: 1,
        numeroFir: 'BLOCCO 000001 AA',
        qrCodeBytes: 'x',
        firId: id('A0002/26'),
        dataVidimazione: new Date(),
      },
    })
    await owner.firEventoRentri.create({
      data: { tenantId: a.tenantId, firId: id('A0003/26'), operazione: 'PROVA', esito: 'INCERTA' },
    })
    await owner.fIR.update({
      where: { id: id('A0013/26') },
      data: { rentriNumeroFirProposto: 'ABCDE 000003 AA' },
    })

    const u = uscita()
    expect(await eseguiCli(conRapporto(a.args), u.u, app)).toBe(0)
    for (const n of ['A0001/26', 'A0002/26', 'A0003/26', 'A0013/26'])
      expect(u.out).toContain(`${n} TRASMESSO_RENTRI`)
    expect(u.out).toContain('COMPILATO: 1')
  })

  const guasto = (codice: string) =>
    Object.assign(new Error('Mario Rossi, via Roma 1'), { code: codice })

  it('un FIR in ERRORE dice la causa senza dati e gli altri proseguono', async () => {
    const a = await importati()
    const file = nuovoRapporto()
    const prisma = conAggancio(n => {
      if (n === 2) throw guasto('P2034')
    })
    const u = uscita()
    expect(await eseguiCli(conRapporto(a.args, file), u.u, prisma)).toBe(1)
    const r = await leggiRapporto(file)
    expect(r).toMatchObject({ stato: 'COMPLETATO', conteggi: { COMPILATO: 4, ERRORE: 1 } })
    expect(r.righe.find((x: any) => x.esito === 'ERRORE').causa).toBe('P2034')
    expect(JSON.stringify([r, u])).not.toContain('Mario Rossi')
    expect(u.out.join('\n')).toMatch(/ ERRORE P2034$/m)
  })

  it('se il database cade il giro si ferma: un solo ERRORE, il resto NON_ELABORATO', async () => {
    const a = await importati()
    const file = nuovoRapporto()
    let giu = false
    const prisma = conAggancio(
      n => {
        if (n === 2) giu = true
        if (giu) throw guasto('P1001')
      },
      () => giu
    )
    expect(await eseguiCli(conRapporto(a.args, file), uscita().u, prisma)).toBe(1)
    expect(await leggiRapporto(file)).toMatchObject({
      stato: 'INTERROTTO',
      conteggi: { COMPILATO: 1, ERRORE: 1, NON_ELABORATO: 3 },
    })
    expect(await audit(a.tenantId)).toHaveLength(1)
  })

  it('un ruolo che aggira la RLS e rifiutato con 64, senza scrivere', async () => {
    const a = await importati()
    const u = uscita()
    const comeProprietario = owner as unknown as PrismaService
    expect(await eseguiCli(conRapporto(a.args), u.u, comeProprietario)).toBe(64)
    expect(u.err.join('\n')).toContain('RLS')
    expect(await audit(a.tenantId)).toHaveLength(0)
  })

  it('un codice scritto da altri fra l elenco e il lock resta: GIA_COMPILATO', async () => {
    const a = await importati()
    const prisma = conAggancio(async n => {
      if (n === 1)
        await owner.fIR.updateMany({
          where: { tenantId: a.tenantId, firNumber: 'A0013/26' },
          data: { wasteOperationCode: 'D9' },
        })
    })
    const u = uscita()
    expect(await eseguiCli(conRapporto(a.args), u.u, prisma)).toBe(0)
    expect(u.out).toContain('A0013/26 GIA_COMPILATO')
    expect((await codici(a.tenantId))['A0013/26']).toBe('D9')
    expect(await audit(a.tenantId)).toHaveLength(4)
  })

  // Opt-in, come le altre CLI: serve `npm run build` prima. Lancio:
  //   WASTEFLOW_TEST_CLI_COMPILATA=1 npx jest -c jest.postgres.config.js completa-codici-fir
  ;(process.env.WASTEFLOW_TEST_CLI_COMPILATA === '1' ? it : it.skip)(
    'CLI compilata (dist/cli): verifica, applica con rapporto, uso errato',
    async () => {
      const cli = join(__dirname, '../../../../dist/cli/migrazione-completa-codici-fir.js')
      expect(existsSync(cli)).toBe(true)
      const run = (args: string[]) =>
        promisify(execFile)('node', [cli, ...args], {
          env: { ...process.env, NODE_ENV: 'production' },
        }).then(
          r => ({ codice: 0, stdout: r.stdout }),
          (e: { code?: number; stdout?: string }) => ({ codice: e.code, stdout: e.stdout ?? '' })
        )
      const a = await importati()

      expect((await run(a.args)).stdout).toContain('DA_COMPILARE: 5')
      expect((await codici(a.tenantId))['A0001/26']).toBeNull()
      const file = nuovoRapporto()
      expect(await run(conRapporto(a.args, file))).toMatchObject({ codice: 0 })
      expect((await codici(a.tenantId))['A0001/26']).toBe('D1')
      expect(await leggiRapporto(file)).toMatchObject({ stato: 'COMPLETATO' })
      expect(await run([...a.args, '--applica'])).toMatchObject({ codice: 64 })
    },
    60_000
  )

  it.each(['FIRMATO', 'TRASMESSO_RENTRI'])(
    'cio che si chiude mentre la CLI aspetta il lock si vede: %s, FIR invariato',
    async esito => {
      const a = await importati()
      const prima = (await firDi(a.tenantId)).get('A0001/26')!
      const u = uscita()

      await inGara(
        prima.id,
        tx =>
          esito === 'FIRMATO'
            ? tx.fIRSignature.create({ data: firma(prima.id, a.tenantId, a.userId) })
            : tx.rENTRISyncLog.create({
                data: {
                  firId: prima.id,
                  tenantId: a.tenantId,
                  status: 'PENDING',
                  attempt: 1,
                  requestPayload: '{}',
                },
              }),
        () => eseguiCli(conRapporto(a.args), u.u, app)
      )

      expect(u.out).toContain(`A0001/26 ${esito}`)
      expect((await codici(a.tenantId))['A0001/26']).toBeNull()
      expect((await firDi(a.tenantId)).get('A0001/26')!.versione).toBe(prima.versione)
    }
  )

  it('l annullamento non tocca un FIR firmato mentre aspettava il lock', async () => {
    const a = await importati()
    expect(await eseguiCli(conRapporto(a.args), uscita().u, app)).toBe(0)
    const id = (await firDi(a.tenantId)).get('A0001/26')!.id

    await inGara(
      id,
      tx => tx.fIRSignature.create({ data: firma(id, a.tenantId, a.userId) }),
      () => annulla(a.tenantId, [id])
    )

    expect((await codici(a.tenantId))['A0001/26']).toBe('D1')
  })

  it('--applica non sovrascrive il rapporto o il .piano di un giro precedente: 64', async () => {
    const a = await importati()
    const file = nuovoRapporto()
    expect(await eseguiCli(conRapporto(a.args, file), uscita().u, app)).toBe(0)
    const prima = [await readFile(file, 'utf8'), await readFile(`${file}.piano`, 'utf8')]
    const u = uscita()
    expect(await eseguiCli(conRapporto(a.args, file), u.u, app)).toBe(64)
    expect(u.err.join('\n')).toContain('esiste gia')
    expect([await readFile(file, 'utf8'), await readFile(`${file}.piano`, 'utf8')]).toEqual(prima)
    // basta il solo .piano (processo ucciso prima del rapporto)
    await rm(file)
    expect(await eseguiCli(conRapporto(a.args, file), uscita().u, app)).toBe(64)
  })
})
