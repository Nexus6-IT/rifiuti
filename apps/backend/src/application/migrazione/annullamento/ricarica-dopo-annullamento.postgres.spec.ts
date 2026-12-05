/**
 * Pezzo I10, T3: ricaricamento dopo l'annullamento, col caricatore vero (CLI `migrazione-carica`) contro
 * Postgres reale COME `wasteflow_app`. Si carica un pacchetto sintetico di anagrafiche, si annulla il lotto, si
 * ricarica lo stesso pacchetto: nuovo lotto, stesse chiavi legacy, righe inserite di nuovo.
 */
import { PrismaClient } from '@prisma/client'
import { mkdtemp, rm } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'
import { urlComeRuolo } from '../../../infrastructure/database/client-come-ruolo'

const urlProprietario =
  process.env.DATABASE_URL ??
  'postgresql://wasteflow:wasteflow_ci@127.0.0.1:55531/wasteflow_ci?schema=public'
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
  scriviStagingAnagraficheProva,
  StagingAnagraficheProva,
} from '../../../test-support/migrazione/staging-anagrafiche-di-prova'
import { apriPacchetto, PacchettoAperto } from '../pacchetto/lettore-pacchetto'
import { validaMappa } from '../pacchetto/mappa-import'
import { preparaPacchetto } from '../pacchetto/prepara-pacchetto'
import { apriStaging } from '../staging/lettore-staging'
import { AnnullaLottoUseCase } from './annulla-lotto.use-case'
import { CaricaPacchettoService } from '../caricamento/carica-pacchetto.service'
import { LottiImportService } from '../caricamento/lotti-import.service'

describe('Pezzo I10 T3: ricarica dopo l annullamento — Postgres reale, ruolo wasteflow_app', () => {
  const owner = new PrismaClient({ datasourceUrl: urlProprietario })
  let app: PrismaService
  let servizio: CaricaPacchettoService
  let annullamento: AnnullaLottoUseCase
  const logger: any = {
    setContext: jest.fn(),
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  }
  const tenantCreati: string[] = []
  let radice: string
  let prova: StagingAnagraficheProva
  let contatore = 0
  const seme = 6_500_000 + (Date.now() % 100_000)

  async function azienda(): Promise<string> {
    const t = await owner.tenant.create({
      data: {
        partitaIva: partitaIvaUnica(),
        ragioneSociale: 'Carica anagrafiche SRL',
        country: 'IT',
      },
    })
    tenantCreati.push(t.id)
    return t.id
  }

  /** Pacchetto per `tenantId`; con `agganciata` la ditta della mappa esiste gia' nell'azienda. */
  async function pacchettoPer(
    tenantId: string,
    opzioni: { agganciata?: boolean; sovrascrivi?: Record<string, unknown> } = {}
  ): Promise<{ p: PacchettoAperto; dittaAgganciataId: string | null }> {
    const gia =
      opzioni.agganciata === false
        ? null
        : await owner.ditta.create({
            data: {
              tenantId,
              ragioneSociale: 'GIA PRESENTE',
              partitaIva: prova.piva.agganciata,
            },
          })
    const mappa = validaMappa({
      ...mappaValida(),
      tenantId,
      registri: [],
      unitaLocali: [],
      causali: [],
      agganci: gia ? [{ partitaIva: prova.piva.agganciata, dittaId: gia.id }] : [],
      ...opzioni.sovrascrivi,
    })
    const cartella = join(await mkdtemp(join(radice, 'pk-')), 'WW00012026')
    await preparaPacchetto(await apriStaging(prova.cartella), mappa, cartella)
    return { p: await apriPacchetto(cartella), dittaAgganciataId: gia?.id ?? null }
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
  const argomenti = (t: string, p: PacchettoAperto, ...altri: string[]) => [
    '--tenant',
    t,
    '--pacchetto',
    p.cartella,
    '--ambito',
    'ANAGRAFICHE',
    ...altri,
  ]

  beforeAll(async () => {
    app = creaPrismaServiceApplicativo()
    await app.onModuleInit()
    servizio = new CaricaPacchettoService(app, new LottiImportService(app, logger), logger)
    annullamento = new AnnullaLottoUseCase(app, logger)
    radice = await mkdtemp(join(tmpdir(), 'carica-anag-'))
  })
  beforeEach(async () => {
    jest.clearAllMocks()
    contatore++
    prova = await scriviStagingAnagraficheProva(
      await mkdtemp(join(radice, 'st-')),
      seme * 10 + contatore * 11
    )
  })
  afterAll(async () => {
    await cancellaAziendeDiProva(owner, tenantCreati)
    await app.onModuleDestroy()
    await owner.$disconnect()
    await rm(radice, { recursive: true, force: true })
  })

  it('carica, annulla il lotto, ricarica: nuovo lotto, stesse chiavi legacy, righe inserite di nuovo', async () => {
    const t = await azienda()
    const utente = await owner.user.create({
      data: {
        tenantId: t,
        keycloakId: `kc-ricarica-${t}`,
        fiscalCode: `RICA${Date.now()}`.slice(0, 16),
        firstName: 'Prova',
        lastName: 'Ricarica',
        email: `ricarica-${t}@example.test`,
        role: 'SUPER_ADMIN',
      },
    })
    const { p, dittaAgganciataId } = await pacchettoPer(t)
    const totale = p.manifest.file.reduce((a, f) => a + f.righe, 0)
    const dove = { tenantId: t, importSource: 'LEGACY' }

    const primo = uscita()
    expect(await eseguiCli(argomenti(t, p), primo.u, servizio)).toBe(0)
    expect(primo.out.join('\n')).toContain(`lette: ${totale}; inserite: ${totale}; saltate: 0`)
    const chiaviPrima = (await owner.ditta.findMany({ where: dove })).map(d => d.legacyKey).sort()
    const [lottoVecchio] = await owner.lottoImport.findMany({ where: { tenantId: t } })

    // Mentre il lotto vive, ricaricare non inserisce nulla (idempotenza sulla chiave legacy).
    const intanto = uscita()
    expect(await eseguiCli(argomenti(t, p), intanto.u, servizio)).toBe(0)
    expect(intanto.out.join('\n')).toContain(`inserite: 0; saltate: ${totale}`)
    // Il secondo lotto non ha inserito nulla: si annulla lui (e lascia tutto com'era), poi il primo.
    const lotti = await owner.lottoImport.findMany({
      where: { tenantId: t },
      orderBy: { createdAt: 'asc' },
    })
    expect(lotti).toHaveLength(2)
    const richiesta = (lottoId: string) => ({
      tenantId: t,
      lottoId,
      utenteId: utente.id,
      ruolo: 'SUPER_ADMIN',
      motivo: 'Archivio sbagliato: ricaricare dal gestionale precedente',
      conferma: true,
    })
    await annullamento.annulla(richiesta(lotti[1].id))
    expect(await owner.ditta.count({ where: dove })).toBe(6)

    const esito = await annullamento.annulla(richiesta(lottoVecchio.id))
    expect(esito.cancellate).toMatchObject({
      ditte: 6,
      sedi_ditte: 9,
      produttori: 2,
      trasportatori: 1,
      destinatari: 1,
      automezzi: 3,
    })
    expect(await owner.ditta.count({ where: dove })).toBe(0)
    expect(await owner.sedeDitta.count({ where: dove })).toBe(0)
    // La ditta preesistente (non importata) non si e' toccata.
    expect(
      (await owner.ditta.findUnique({ where: { id: dittaAgganciataId! } }))!.ragioneSociale
    ).toBe('GIA PRESENTE')

    const secondo = uscita()
    expect(await eseguiCli(argomenti(t, p), secondo.u, servizio)).toBe(0)
    expect(secondo.out.join('\n')).toContain(`lette: ${totale}; inserite: ${totale}; saltate: 0`)
    const chiaviDopo = (await owner.ditta.findMany({ where: dove })).map(d => d.legacyKey).sort()
    expect(chiaviDopo).toEqual(chiaviPrima)
    const nuovo = await owner.lottoImport.findMany({
      where: { tenantId: t, stato: 'COMPLETATO' },
      orderBy: { createdAt: 'desc' },
    })
    expect(nuovo[0].id).not.toBe(lottoVecchio.id)
    expect(
      (await owner.ditta.findMany({ where: dove })).every(d => d.lottoImportId === nuovo[0].id)
    ).toBe(true)
    expect(
      (await owner.lottoImport.findUniqueOrThrow({ where: { id: lottoVecchio.id } })).stato
    ).toBe('ANNULLATO')
  })
})
