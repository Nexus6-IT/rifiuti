/**
 * Pezzo I11, T2-T3: archivio degli anni precedenti contro Postgres reale COME `wasteflow_app`.
 * Pacchetto sintetico preparato dallo staging di prova (FIXTURE SINTETICHE: nessun `.bak`, nessun
 * documento vero). Prove: caricamento e conteggi, NESSUN movimento vivo (la tabella dei movimenti, le
 * giacenze e i FIR dell'azienda restano identici, byte per byte), idempotenza, documenti con impronta,
 * bloccanti di `--verifica`, record non validi rifiutati dal server.
 */
import { PrismaClient } from '@prisma/client'
import { createHash, randomUUID } from 'crypto'
import { mkdir, mkdtemp, rm, writeFile } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'
import { urlComeRuolo } from '../../../infrastructure/database/client-come-ruolo'

const urlProprietario =
  process.env.DATABASE_URL ??
  'postgresql://wasteflow:wasteflow_ci@127.0.0.1:55438/wasteflow_ci?schema=public'
process.env.DATABASE_URL = urlComeRuolo(
  'wasteflow_app',
  process.env.DB_APP_PASSWORD ?? 'wasteflow_app_dev',
  urlProprietario
)

import { eseguiCli } from '../../../cli/migrazione-carica'
import {
  PrismaService,
  creaPrismaServiceApplicativo,
} from '../../../infrastructure/persistence/prisma.service'
import { partitaIvaUnica } from '../../../test-support/anagrafiche-di-test'
import { cancellaAziendeDiProva } from '../../../test-support/cancella-azienda-di-prova'
import { mappaValida } from '../../../test-support/migrazione/mappa-di-prova'
import {
  creaMovimentoImportato,
  lottoDiProva,
} from '../../../test-support/migrazione/movimento-importato'
import { scriviStagingArchivioProva } from '../../../test-support/migrazione/staging-archivio-di-prova'
import { giacenzaDisponibileAl } from '../../registro/giacenza-disponibile'
import { apriPacchetto, PacchettoAperto } from '../pacchetto/lettore-pacchetto'
import { validaMappa } from '../pacchetto/mappa-import'
import { preparaArchivio } from '../pacchetto/prepara-archivio'
import { scriviPacchetto } from '../pacchetto/scrittore-pacchetto'
import { apriStaging } from '../staging/lettore-staging'
import { CaricaPacchettoService } from './carica-pacchetto.service'
import { LottiImportService } from './lotti-import.service'

describe('Pezzo I11 T2-T3: archivio anni precedenti — Postgres reale, ruolo wasteflow_app', () => {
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
  let radice: string
  let contatore = 0
  const seme = 7_400_000 + (Date.now() % 40_000)
  const xml = Buffer.from('<mud>archivio sintetico</mud>')
  const pdf = Buffer.from('%PDF-1.4 ricevuta archivio sintetica')

  interface Az {
    tenantId: string
    registroId: string
    operatoreId: string
  }

  async function azienda(): Promise<Az> {
    contatore++
    const t = await owner.tenant.create({
      data: { partitaIva: partitaIvaUnica(), ragioneSociale: 'Archivio I11 SRL', country: 'IT' },
    })
    tenantCreati.push(t.id)
    const u = await owner.user.create({
      data: {
        tenantId: t.id,
        keycloakId: `kc-arch-i11-${seme}-${contatore}`,
        fiscalCode: `ARI11${seme}${contatore}`.slice(0, 16),
        firstName: 'Operatore',
        lastName: 'Archivio',
        email: `arch-i11-${seme}-${contatore}@example.test`,
      },
    })
    const reg = await owner.registroRifiuti.create({
      data: { tenantId: t.id, descrizione: 'Registro vivo' },
    })
    return { tenantId: t.id, registroId: reg.id, operatoreId: u.id }
  }

  async function pacchettoPer(az: Az, conDocumenti = true): Promise<PacchettoAperto> {
    const sub = await mkdtemp(join(radice, 'st-'))
    const st = await scriviStagingArchivioProva(sub, seme * 10 + contatore)
    const mappa = validaMappa({
      ...mappaValida(),
      dataTaglio: '2026-12-31',
      tenantId: az.tenantId,
      registri: [],
      unitaLocali: [],
      causali: [],
      agganci: [],
    })
    let documenti: string | undefined
    if (conDocumenti) {
      documenti = join(sub, 'docs')
      await mkdir(join(documenti, 'mud-telematico'), { recursive: true })
      await mkdir(join(documenti, 'ricevute'), { recursive: true })
      await writeFile(join(documenti, 'mud-telematico', 'mud-2026.xml'), xml)
      await writeFile(join(documenti, 'ricevute', 'ricevuta.pdf'), pdf)
    }
    const cartella = join(await mkdtemp(join(radice, 'pk-')), 'WW00012026')
    await preparaArchivio(await apriStaging(st.cartella), mappa, cartella, { documenti })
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
    'ARCHIVIO',
    ...altri,
  ]

  /** Tutto cio' che e' vivo per l'azienda: se l'archivio ne toccasse una riga, l'impronta cambia. */
  async function fotografiaViva(az: Az): Promise<string> {
    const t = az.tenantId
    const [mov] = await owner.$queryRaw<Array<{ h: string; n: bigint }>>`
      SELECT coalesce(md5(string_agg(m::text, '|' ORDER BY m.id)), '') AS h, count(*) AS n
      FROM "waste_movements" m WHERE m."tenant_id" = ${t}::uuid`
    const [trasm] = await owner.$queryRaw<Array<{ n: bigint }>>`
      SELECT count(*) AS n FROM "movimenti_trasmissione_rentri" WHERE "tenant_id" = ${t}::uuid`
    const conteggi = [
      await owner.giacenzaIniziale.count({ where: { tenantId: t } }),
      await owner.fIR.count({ where: { tenantId: t } }),
      await owner.ditta.count({ where: { tenantId: t } }),
      await owner.registroRifiuti.count({ where: { tenantId: t } }),
    ]
    const g = await giacenzaDisponibileAl(owner as never, {
      tenantId: t,
      registroId: az.registroId,
      cerCode: '15 01 01',
      alla: new Date('2026-12-31T12:00:00Z'),
    })
    return JSON.stringify([
      { h: mov.h, n: String(mov.n) },
      String(trasm.n),
      conteggi,
      g.saldoComplessivoKg,
    ])
  }

  beforeAll(async () => {
    app = creaPrismaServiceApplicativo()
    await app.onModuleInit()
    servizio = new CaricaPacchettoService(app, new LottiImportService(app, logger), logger)
    radice = await mkdtemp(join(tmpdir(), 'carica-arch-'))
  })
  beforeEach(() => jest.clearAllMocks())
  afterAll(async () => {
    await cancellaAziendeDiProva(owner, tenantCreati)
    await app.onModuleDestroy()
    await owner.$disconnect()
    await rm(radice, { recursive: true, force: true })
  })

  it('carica archivio, righe e documenti; il lotto e di ambito ARCHIVIO e senza operatore', async () => {
    const az = await azienda()
    const p = await pacchettoPer(az)
    const primo = uscita()
    expect(await eseguiCli(argomenti(az, p), primo.u, servizio)).toBe(0)
    expect(primo.out.join('\n')).toContain('inserite:')

    const archivio = await owner.archivioImportato.findFirstOrThrow({
      where: { tenantId: az.tenantId },
    })
    expect(archivio).toMatchObject({ archivio: 'WW00012026', anno: 2026 })
    expect(archivio.hashPacchetto).toBe(p.hashManifest)
    const lotto = await owner.lottoImport.findFirstOrThrow({ where: { tenantId: az.tenantId } })
    expect(lotto).toMatchObject({ ambito: 'ARCHIVIO', stato: 'COMPLETATO' })
    expect(archivio.lottoImportId).toBe(lotto.id)

    const per = async (tabella: string) =>
      await owner.rigaArchivioImportato.count({ where: { tenantId: az.tenantId, tabella } })
    expect(await per('MOVIMENTI')).toBe(8)
    expect(await per('FORMULARI')).toBe(16)
    expect(await per('REN_REGISTRAZIONI')).toBe(2)
    expect(await per('GIACENZE_FINE_ANNO')).toBe(5)
    expect(await per('MUDAZ')).toBe(2)
    expect(await per('MUDTERZI')).toBe(1)

    const m1 = await owner.rigaArchivioImportato.findFirstOrThrow({
      where: { tenantId: az.tenantId, tabella: 'MOVIMENTI', cod: '1' },
    })
    expect(m1).toMatchObject({ protocollo: '12', registro: 'REG1', cer: '15 01 01', causale: 'A1' })
    expect(Number(m1.quantitaKg)).toBe(1000)
    expect(m1.data?.toISOString().slice(0, 10)).toBe('2026-03-10')

    const docs = await owner.documentoArchivioImportato.findMany({
      where: { tenantId: az.tenantId },
      orderBy: { tipo: 'asc' },
    })
    expect(docs.map(d => [d.tipo, d.nomeFile, d.mime])).toEqual([
      ['MUD_TELEMATICO', 'mud-2026.xml', 'application/xml'],
      ['RICEVUTA', 'ricevuta.pdf', 'application/pdf'],
    ])
    // I byte sono quelli del file del cliente: stessa impronta, stessi byte.
    expect(Buffer.from(docs[0].contenuto).equals(xml)).toBe(true)
    expect(docs[0].sha256).toBe(createHash('sha256').update(xml).digest('hex'))
    expect(Buffer.from(docs[1].contenuto).equals(pdf)).toBe(true)

    // nessun valore dei record nei log e nelle uscite
    const tutto = JSON.stringify([primo, logger.info.mock.calls, logger.warn.mock.calls])
    for (const v of ['archivio sintetico', 'PRODUTTORE UNO', 'ID-RENTRI-0001']) {
      expect(tutto).not.toContain(v)
    }
  })

  it('nessun movimento vivo: movimenti, trasmissioni, giacenze, FIR, ditte e saldo restano identici', async () => {
    const az = await azienda()
    const lottoVivo = await lottoDiProva(owner, az.tenantId, 'WW00012025')
    await creaMovimentoImportato(owner, { ...az, lottoId: lottoVivo })
    await owner.giacenzaIniziale.create({
      data: {
        tenantId: az.tenantId,
        registroId: az.registroId,
        cerCode: '20 03 01',
        quantita: 7,
        unita: 'KG',
        dataRiferimento: new Date('2026-01-01T00:00:00Z'),
        impostatoDa: az.operatoreId,
      },
    })
    const prima = await fotografiaViva(az)
    expect(JSON.parse(prima)[0]).toMatchObject({ n: '1' })
    expect(JSON.parse(prima)[3]).toBe(10)

    const p = await pacchettoPer(az)
    const u = uscita()
    expect(await eseguiCli(argomenti(az, p), u.u, servizio)).toBe(0)
    expect(await owner.rigaArchivioImportato.count({ where: { tenantId: az.tenantId } })).toBe(34)

    expect(await fotografiaViva(az)).toBe(prima)
  })

  it('la seconda esecuzione salta tutto: nessuna riga doppia', async () => {
    const az = await azienda()
    const p = await pacchettoPer(az)
    expect(await eseguiCli(argomenti(az, p), uscita().u, servizio)).toBe(0)
    const secondo = uscita()
    expect(await eseguiCli(argomenti(az, p), secondo.u, servizio)).toBe(0)
    expect(secondo.out.join('\n')).toMatch(/inserite: 0; saltate: \d+/)
    expect(await owner.rigaArchivioImportato.count({ where: { tenantId: az.tenantId } })).toBe(34)
    expect(await owner.documentoArchivioImportato.count({ where: { tenantId: az.tenantId } })).toBe(
      2
    )
    expect(await owner.archivioImportato.count({ where: { tenantId: az.tenantId } })).toBe(1)
  })

  it('--verifica e di sola lettura: nessun lotto, nessuna riga', async () => {
    const az = await azienda()
    const p = await pacchettoPer(az)
    const u = uscita()
    expect(await eseguiCli(argomenti(az, p, '--verifica'), u.u, servizio)).toBe(0)
    expect(u.out.join('\n')).toContain('righe.movimenti: 8')
    expect(u.out.join('\n')).toContain('righe.documenti: 2')
    expect(await owner.lottoImport.count({ where: { tenantId: az.tenantId } })).toBe(0)
    expect(await owner.archivioImportato.count({ where: { tenantId: az.tenantId } })).toBe(0)
  })

  it('lo stesso anno gia caricato con un pacchetto diverso e bloccante (serve l annullamento)', async () => {
    const az = await azienda()
    const p1 = await pacchettoPer(az)
    expect(await eseguiCli(argomenti(az, p1), uscita().u, servizio)).toBe(0)
    // un secondo pacchetto dello stesso anno ma con contenuto diverso (senza documenti)
    const p2 = await pacchettoPer(az, false)
    expect(p2.hashManifest).not.toBe(p1.hashManifest)
    const u = uscita()
    expect(await eseguiCli(argomenti(az, p2, '--verifica'), u.u, servizio)).toBe(2)
    expect(u.err.join('\n')).toContain('BLOCCANTE ARCHIVIO_GIA_CARICATO_DIVERSO')
    const c = uscita()
    expect(await eseguiCli(argomenti(az, p2), c.u, servizio)).toBe(2)
    expect(await owner.lottoImport.count({ where: { tenantId: az.tenantId } })).toBe(1)
  })

  it('un anno che e anche nel registro vivo non e un archivio: bloccante', async () => {
    const az = await azienda()
    // lotto del registro dello STESSO archivio d'origine
    const lottoVivo = await lottoDiProva(owner, az.tenantId, 'WW00012026')
    await owner.$executeRaw`UPDATE "lotti_import" SET "stato" = 'COMPLETATO' WHERE "id" = ${lottoVivo}::uuid`
    const p = await pacchettoPer(az)
    const u = uscita()
    expect(await eseguiCli(argomenti(az, p, '--verifica'), u.u, servizio)).toBe(2)
    expect(u.err.join('\n')).toContain('BLOCCANTE ARCHIVIO_ANNO_VIVO')
    expect(await eseguiCli(argomenti(az, p), uscita().u, servizio)).toBe(2)
    expect(await owner.rigaArchivioImportato.count({ where: { tenantId: az.tenantId } })).toBe(0)
    // un lotto annullato non conta
    // (dall'I10 l'annullamento passa solo dalla funzione `annulla_lotto_import`)
    await owner.$transaction(async tx => {
      await tx.$executeRaw`SELECT set_config('app.tenant_id', ${az.tenantId}, true)`
      await tx.$executeRaw`SELECT annulla_lotto_import(${az.tenantId}::uuid, ${lottoVivo}::uuid, ${randomUUID()}::uuid, 'annullo il lotto di prova del registro vivo')`
    })
    expect(await eseguiCli(argomenti(az, p, '--verifica'), uscita().u, servizio)).toBe(0)
  })

  it('una mappa il cui taglio non segue l anno d archivio e bloccante anche se il pacchetto e fatto a mano', async () => {
    const az = await azienda()
    const mappa = validaMappa({
      ...mappaValida(),
      tenantId: az.tenantId,
      dataTaglio: '2026-06-30',
      registri: [],
      unitaLocali: [],
      causali: [],
      agganci: [],
    })
    const cartella = join(await mkdtemp(join(radice, 'tg-')), 'WW00012026')
    await scriviPacchetto({
      cartella,
      archivio: 'WW00012026',
      hashStaging: 'a'.repeat(64),
      mappa,
      fasi: [
        {
          ambito: 'ARCHIVIO',
          fase: 'mudaz',
          record: [
            {
              tabella: 'MUDAZ',
              cod: '1',
              data: null,
              protocollo: null,
              registro: null,
              cer: null,
              causale: null,
              quantitaKg: null,
              controparte: null,
              dati: {},
            },
          ],
        },
      ],
    })
    const u = uscita()
    expect(
      await eseguiCli(argomenti(az, await apriPacchetto(cartella), '--verifica'), u.u, servizio)
    ).toBe(2)
    expect(u.err.join('\n')).toContain('BLOCCANTE ARCHIVIO_ANNO_VIVO')
  })

  it('controllo inverso: un lotto vivo di un anno gia archiviato e bloccante', async () => {
    const az = await azienda()
    const p = await pacchettoPer(az)
    expect(await eseguiCli(argomenti(az, p), uscita().u, servizio)).toBe(0)
    const mappa = validaMappa({
      ...mappaValida(),
      tenantId: az.tenantId,
      dataTaglio: '2026-12-31',
      registri: [],
      unitaLocali: [],
      causali: [],
      agganci: [],
    })
    const cartella = join(await mkdtemp(join(radice, 'inv-')), 'WW00012026')
    await scriviPacchetto({
      cartella,
      archivio: 'WW00012026',
      hashStaging: 'a'.repeat(64),
      mappa,
      fasi: [{ ambito: 'GIACENZE', fase: 'giacenze', record: [] }],
    })
    const u = uscita()
    expect(
      await eseguiCli(
        [
          ...argomenti(az, await apriPacchetto(cartella), '--verifica').map(x =>
            x === 'ARCHIVIO' ? 'GIACENZE' : x
          ),
          '--operatore',
          az.operatoreId,
        ],
        u.u,
        servizio
      )
    ).toBe(2)
    expect(u.err.join('\n')).toContain('BLOCCANTE ARCHIVIO_ANNO_GIA_ARCHIVIATO')
  })

  it('azienda diversa da quella della mappa: bloccante', async () => {
    const az = await azienda()
    const altra = await azienda()
    const p = await pacchettoPer(az)
    const u = uscita()
    expect(await eseguiCli(argomenti(altra, p, '--verifica'), u.u, servizio)).toBe(2)
    expect(u.err.join('\n')).toContain('BLOCCANTE TENANT_DIVERSO')
  })

  it('il server rivalida: una riga con la tabella sbagliata o un documento con impronta falsa ferma tutto', async () => {
    const az = await azienda()
    const mappa = validaMappa({
      ...mappaValida(),
      dataTaglio: '2026-12-31',
      tenantId: az.tenantId,
      registri: [],
      unitaLocali: [],
      causali: [],
      agganci: [],
    })
    const scrivi = async (fase: string, record: object[]) => {
      const cartella = join(await mkdtemp(join(radice, 'bad-')), 'WW00012026')
      await scriviPacchetto({
        cartella,
        archivio: 'WW00012026',
        hashStaging: 'a'.repeat(64),
        mappa,
        fasi: [{ ambito: 'ARCHIVIO', fase, record }],
      })
      return await apriPacchetto(cartella)
    }
    const riga = {
      tabella: 'FORMULARI', // la fase `movimenti` accetta solo MOVIMENTI
      cod: '1',
      data: null,
      protocollo: null,
      registro: null,
      cer: null,
      causale: null,
      quantitaKg: null,
      controparte: null,
      dati: {},
    }
    const u1 = uscita()
    expect(await eseguiCli(argomenti(az, await scrivi('movimenti', [riga])), u1.u, servizio)).toBe(
      2
    )
    expect(u1.err.join('\n')).toContain('RIGA_NON_VALIDA')
    const doc = {
      tipo: 'MUD_TELEMATICO',
      annoRiferimento: 2026,
      nomeFile: 'a.xml',
      mime: 'application/xml',
      dimensione: xml.length,
      sha256: 'b'.repeat(64),
      contenutoBase64: xml.toString('base64'),
    }
    const u2 = uscita()
    expect(await eseguiCli(argomenti(az, await scrivi('documenti', [doc])), u2.u, servizio)).toBe(2)
    expect(await owner.lottoImport.count({ where: { tenantId: az.tenantId } })).toBe(0)
    expect(await owner.rigaArchivioImportato.count({ where: { tenantId: az.tenantId } })).toBe(0)
  })

  it('il ruolo applicativo non modifica ne cancella l archivio caricato', async () => {
    const az = await azienda()
    const p = await pacchettoPer(az)
    expect(await eseguiCli(argomenti(az, p), uscita().u, servizio)).toBe(0)
    await expect(
      app.$transaction(async tx => {
        await tx.$executeRawUnsafe(`SELECT set_config('app.tenant_id', '${az.tenantId}', true)`)
        await tx.$executeRawUnsafe(`DELETE FROM righe_archivio_importato`)
      })
    ).rejects.toThrow(/permission denied/)
  })
})
