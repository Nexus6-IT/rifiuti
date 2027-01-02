/**
 * FIR in viaggio P7 (Postgres reale, RLS): trasbordo parziale con FIR e legame veri.
 * - Il FIR figlio nasce, e' emesso (numero progressivo, firma del produttore) e legato all'origine da colonne
 *   dedicate di `firs`: il legame sta nel database e il documento firmato dell'origine (hash, `versione`, firma) non
 *   cambia.
 * - Se l'origine rifiuta il figlio RESTA (legato, emesso): «Riprova» lo porta a termine senza creare un secondo figlio.
 * - L'isolamento fra aziende vale anche per il legame: un'altra azienda non lo legge e non lo scrive, e la chiave
 *   esterna composta impedisce di legare FIR di aziende diverse.
 */
import { PrismaClient } from '@prisma/client'
import { urlComeRuolo } from '../../infrastructure/database/client-come-ruolo'

const urlProprietario =
  process.env.DATABASE_URL ??
  'postgresql://wasteflow:wasteflow_ci@127.0.0.1:55432/wasteflow_ci?schema=public'
process.env.DATABASE_URL = urlComeRuolo(
  'wasteflow_app',
  process.env.DB_APP_PASSWORD ?? 'wasteflow_app_dev',
  urlProprietario
)
process.env.DATABASE_URL_SISTEMA = urlComeRuolo(
  'wasteflow_sistema',
  process.env.DB_SISTEMA_PASSWORD ?? 'wasteflow_sistema_dev',
  urlProprietario
)

import { TenantContext } from '../../core/context/tenant-context'
import { LoggerService } from '../../core/logger/logger.service'
import { Result } from '../../core/application/result'
import {
  PrismaService,
  creaPrismaServiceApplicativo,
} from '../../infrastructure/persistence/prisma.service'
import { PrismaSistemaService } from '../../infrastructure/persistence/prisma-sistema.service'
import { FIRPrismaRepository } from '../../infrastructure/persistence/fir-prisma.repository'
import { SignatureFIRRepository } from '../../infrastructure/signatures/signature-fir.repository'
import { TrasbordoParzialePrismaRepository } from '../../infrastructure/persistence/trasbordo-parziale.repository'
import { FIR, TipoTratta } from '../../domain/fir/aggregates/fir.aggregate'
import { DigitalSignatureService } from '../signatures/digital-signature.service'
import { VerifySignaturesUseCase } from '../signatures/verify-signatures.use-case'
import { EmettiFIRUseCase } from '../fir/use-cases/emetti-fir.use-case'
import { EmettiFIRCommand } from '../fir/commands/emetti-fir.command'
import { CreateFIRCommand } from '../fir/commands/create-fir.command'
import { TrasbordoParzialeRentriUseCase } from './trasbordo-parziale-rentri.use-case'
import { RentriApiError } from '../../infrastructure/rentri/rentri-http-resilienza'
import { EventiFirRentriInMemoria } from './eventi-fir-rentri.in-memoria'
import { IEventiFirRentriRepository } from './eventi-fir-rentri.port'
import { EventiFirRentriRepository } from '../../infrastructure/persistence/eventi-fir-rentri.repository'
import { SessioniFirmaRentriInMemoria } from './sessioni-firma-rentri.in-memoria'

describe('FIR in viaggio P7 — trasbordo parziale con repository reale (Postgres reale)', () => {
  const owner = new PrismaClient({ datasourceUrl: urlProprietario })
  let app: PrismaService
  let sistema: PrismaSistemaService
  let repo: FIRPrismaRepository
  let trasbordi: TrasbordoParzialePrismaRepository
  let cripto: SignatureFIRRepository
  let firma: DigitalSignatureService
  let emetti: EmettiFIRUseCase
  let verifica: VerifySignaturesUseCase
  let tenantId = ''
  let altroTenantId = ''
  let userId = ''
  let altroUserId = ''
  const sfx = Date.now().toString().slice(-8)
  let progressivo = 0
  const CF_TENANT = `PF${sfx}`.slice(0, 11)
  const CF_NUOVO = '01234567890'
  const NUOVO_ID = '44444444-4444-4444-8444-444444444444'

  const logger = (): LoggerService =>
    ({
      setContext: jest.fn(),
      info: jest.fn(),
      warn: jest.fn(),
      error: jest.fn(),
      debug: jest.fn(),
    }) as unknown as LoggerService

  const nelTenant = <T>(fn: () => Promise<T>, id = tenantId): Promise<T> =>
    TenantContext.run({ tenantId: id }, async () => await fn())

  beforeAll(async () => {
    app = creaPrismaServiceApplicativo()
    await app.onModuleInit()
    sistema = new PrismaSistemaService()
    repo = new FIRPrismaRepository(app, sistema)
    trasbordi = new TrasbordoParzialePrismaRepository(app)
    cripto = new SignatureFIRRepository(app, sistema, logger())
    firma = new DigitalSignatureService(logger())
    const rentri = { eseguiSeAutomatica: jest.fn().mockResolvedValue(undefined) } as any
    emetti = new EmettiFIRUseCase(repo, cripto, firma, rentri, logger())
    verifica = new VerifySignaturesUseCase(cripto, firma, logger())

    tenantId = (
      await owner.tenant.create({
        data: {
          partitaIva: `PA${sfx}`.slice(0, 11),
          codiceFiscale: CF_TENANT,
          ragioneSociale: `Trasbordo parziale ${sfx}`,
        },
      })
    ).id
    altroTenantId = (
      await owner.tenant.create({
        data: {
          partitaIva: `PB${sfx}`.slice(0, 11),
          codiceFiscale: `PB${sfx}`.slice(0, 11),
          ragioneSociale: `Altra azienda ${sfx}`,
        },
      })
    ).id
    userId = (
      await owner.user.create({
        data: {
          tenantId,
          keycloakId: `kc-trasbordo-parziale-${sfx}`,
          fiscalCode: 'RSSMRA80A01H501U',
          firstName: 'Mario',
          lastName: 'Rossi',
          email: `trasbordo-parziale-${sfx}@example.it`,
          role: 'ADMIN',
        },
      })
    ).id
    altroUserId = (
      await owner.user.create({
        data: {
          tenantId: altroTenantId,
          keycloakId: `kc-trasbordo-parziale-altro-${sfx}`,
          fiscalCode: 'VRDLGU80A01H501U',
          firstName: 'Luigi',
          lastName: 'Verdi',
          email: `trasbordo-parziale-altro-${sfx}@example.it`,
          role: 'ADMIN',
        },
      })
    ).id
  })

  afterAll(async () => {
    if (tenantId) {
      await owner.fIRSignature.deleteMany({ where: { fir: { tenantId } } })
      // I figli prima delle origini (la chiave esterna del legame e' NO ACTION).
      await owner.fIR.deleteMany({
        where: { tenantId, rentriTrasbordoOrigineFirId: { not: null } },
      })
      await owner.fIR.deleteMany({ where: { tenantId } })
      await owner.fIR.deleteMany({ where: { tenantId: altroTenantId } })
      await owner.user.deleteMany({ where: { tenantId: { in: [tenantId, altroTenantId] } } })
      await owner.tenant.deleteMany({ where: { id: { in: [tenantId, altroTenantId] } } })
    }
    await Promise.all([owner.$disconnect(), app.onModuleDestroy(), sistema.onModuleDestroy()])
  })

  async function firOrigine(quantita = 10): Promise<{ id: string; numero: string }> {
    const fir = FIR.create({
      produttoreId: '11111111-1111-4111-8111-111111111111',
      rifiuto: { cerCode: '150101', quantita },
      trasportatoreId: '22222222-2222-4222-8222-222222222222',
      destinatarioId: '33333333-3333-4333-8333-333333333333',
      tenantId,
      creatoDaUserId: userId,
      tipoTrattaPrincipale: TipoTratta.TERRESTRE,
      produttore: { ragioneSociale: 'Produttore Originario Srl', partitaIva: '33333333335' },
      trasportatore: { ragioneSociale: 'Trasporti SRL', partitaIva: '', codiceFiscale: CF_TENANT },
    })
    await nelTenant(() => repo.save(fir))
    const r = await nelTenant(() =>
      emetti.execute(new EmettiFIRCommand(fir.id, userId, 'Mario Rossi'))
    )
    if (!r.isSuccess) throw new Error(`emissione fallita: ${String(r.error)}`)
    const numero = `BCDFGH0008${++progressivo}ZD`
    await owner.fIR.update({ where: { id: fir.id }, data: { rentriNumeroFir: numero } })
    return { id: fir.id, numero }
  }

  const documentoFirmabile = async (firId: string) => {
    const c = await nelTenant(() => cripto.findById(firId))
    const doc = c!.toSignableDocument()
    return { doc, hash: firma.hashDocument(doc) }
  }

  /**
   * L'ente e' simulato; il FIR, il tenant, la RLS, le firme e il repository del legame sono quelli reali. La
   * creazione del figlio rispecchia `CreateFIRUseCase` (stesso rifiuto, produttore e destinatario dell'origine) e
   * l'emissione e' `EmettiFIRUseCase` vero; la trasmissione assegna il numero dell'ente.
   */
  function useCase(
    opzioni: {
      postRifiutata?: boolean
      eventi?: IEventiFirRentriRepository
      azioni?: () => Promise<void>
      /** Chiamata mentre si costruisce il corpo: storico e dettaglio dell'ente sono gia' letti. */
      corpo?: () => Promise<void>
    } = {}
  ) {
    let numeriFiglio = 0
    const client = {
      inviaTrasbordoParziale: jest.fn(async () => {
        if (opzioni.postRifiutata)
          throw new RentriApiError(400, 'Dati non validi', 'quantita', false)
        return { errore: false, validazione: [], transazioneId: 'tr-tp-pg' }
      }),
      leggiStato: jest
        .fn()
        .mockResolvedValue({ versione: 2, stato_formulario: 'FirmaTrasbordoParziale' }),
      leggiFormulario: jest.fn().mockResolvedValue({
        stato_formulario: 'InserimentoAccettazione',
        dati_trasbordi_parziali: [],
      }),
      leggiStatoTransazione: jest.fn().mockResolvedValue({ stato: 'NON_TROVATA' }),
    }
    const getAzioni = {
      execute: jest.fn().mockImplementation(async () => {
        await opzioni.azioni?.()
        return { azioni: [{ operazione: 'TrasbordoParziale' }] }
      }),
    }
    const anagrafica = {
      id: NUOVO_ID,
      ragioneSociale: 'Trasporti Verdi Srl',
      partitaIVA: { getValue: () => CF_NUOVO },
      codiceFiscale: undefined,
      numeroIscrizione: 'MI/7490',
    }
    const creaFiglio = {
      execute: jest.fn(async (c: CreateFIRCommand) => {
        const figlio = FIR.create({
          produttoreId: c.produttoreId,
          rifiuto: { cerCode: c.rifiuto.cerCode, quantita: c.rifiuto.quantita },
          trasportatoreId: c.trasportatoreId,
          destinatarioId: c.destinatarioId,
          tenantId: c.tenantId,
          creatoDaUserId: userId,
          tipoTrattaPrincipale: TipoTratta.TERRESTRE,
          trasbordoOrigine: c.trasbordoOrigine,
          produttore: { ragioneSociale: 'Produttore Originario Srl', partitaIva: '33333333335' },
          trasportatore: {
            ragioneSociale: anagrafica.ragioneSociale,
            partitaIva: CF_NUOVO,
          },
        })
        await repo.save(figlio)
        return Result.ok<FIR>(figlio)
      }),
    }
    const sync = {
      execute: jest.fn(async (firId: string) => {
        const numero = `BCDFGH0007${++progressivo}${++numeriFiglio}ZD`
        await owner.fIR.update({ where: { id: firId }, data: { rentriNumeroFir: numero } })
        return { success: true, protocolNumber: numero, attempts: 1 }
      }),
    }
    const eventi = opzioni.eventi ?? new EventiFirRentriInMemoria()
    const sessioni = new SessioniFirmaRentriInMemoria()
    return {
      client,
      eventi,
      creaFiglio,
      sync,
      build: () =>
        new TrasbordoParzialeRentriUseCase(
          repo,
          getAzioni as any,
          client as any,
          { execute: jest.fn().mockResolvedValue({ esito: 'COMPLETATA' }) } as any,
          eventi,
          logger(),
          sessioni,
          { moduliAttivi: jest.fn().mockResolvedValue(['fir', 'rentri']) } as any,
          app,
          {
            findById: jest.fn().mockImplementation(async () => {
              await opzioni.corpo?.()
              return anagrafica
            }),
          } as any,
          trasbordi,
          creaFiglio as any,
          emetti,
          sync as any,
          { perTenant: jest.fn().mockResolvedValue({ numIscrSito: 'OP1' }) } as any
        ),
    }
  }

  const COMANDO = (firId: string, extra: Record<string, unknown> = {}) => ({
    firId,
    tenantId,
    trasportatoreId: NUOVO_ID,
    quantitaTrasbordata: 4,
    causale: 'Guasto al mezzo',
    utenteId: userId,
    firmatario: 'Mario Rossi',
    ...extra,
  })

  const figliDi = (firId: string) =>
    owner.fIR.findMany({
      where: { rentriTrasbordoOrigineFirId: firId },
      orderBy: { createdAt: 'asc' },
    })

  it('percorso riuscito: figlio emesso e legato nel database, documento firmato dell origine invariato', async () => {
    const origine = await firOrigine()
    const prima = await documentoFirmabile(origine.id)
    const rigaPrima = (await owner.fIR.findUnique({ where: { id: origine.id } }))!
    expect(
      (await nelTenant(() => verifica.execute({ firId: origine.id, tenantId }))).allValid
    ).toBe(true)
    const h = useCase()

    const esito = await nelTenant(() => h.build().invia(COMANDO(origine.id)))

    expect(esito).toMatchObject({
      operazione: 'TrasbordoParziale',
      statoFormulario: 'FirmaTrasbordoParziale',
    })
    const figli = await figliDi(origine.id)
    expect(figli).toHaveLength(1)
    expect(figli[0]).toMatchObject({
      tenantId,
      rentriTrasbordoOrigineFirId: origine.id,
      rentriTrasbordoOrigineNumero: origine.numero,
      rentriTrasbordoCausale: 'Guasto al mezzo',
      // emesso: ha il numero progressivo e non e' piu' bozza
    })
    expect(figli[0].status).toBe('AWAITING_CARRIER')
    expect(Number(figli[0].quantity)).toBe(4)
    expect(figli[0].firNumber).toMatch(/^FIR-/)
    expect(esito.figlio).toEqual({ firId: figli[0].id, numeroFir: figli[0].rentriNumeroFir })
    // Il POST sull'origine porta il numero del figlio e la quantita' residua: 10 - 4.
    expect(h.client.inviaTrasbordoParziale).toHaveBeenCalledWith(
      tenantId,
      origine.numero,
      expect.objectContaining({
        numero_fir: figli[0].rentriNumeroFir,
        quantita_residua: { valore: 6, unita_misura: 'kg' },
        causale: 'Guasto al mezzo',
      })
    )

    // L'origine non e' stata toccata nel documento firmato: hash, versione e firma del produttore.
    const dopo = await documentoFirmabile(origine.id)
    expect(dopo.hash).toBe(prima.hash)
    const rigaDopo = (await owner.fIR.findUnique({ where: { id: origine.id } }))!
    // Solo il salvataggio dello stato RENTRI riletto puo' muovere la versione (di uno): il dichiarare il trasbordo no.
    expect(rigaDopo.versione - rigaPrima.versione).toBeLessThanOrEqual(1)
    expect(rigaDopo.rentriTrasbordoOrigineFirId).toBeNull()
    expect(
      (await nelTenant(() => verifica.execute({ firId: origine.id, tenantId }))).allValid
    ).toBe(true)
  })

  it('due «Riprova» confermati insieme, senza la prenotazione a fermarli: un solo POST', async () => {
    const origine = await firOrigine()
    const eventi = new EventiFirRentriRepository(app)
    const primo = useCase({ eventi })
    primo.client.inviaTrasbordoParziale.mockRejectedValueOnce(new Error('ECONNRESET'))
    await nelTenant(() => primo.build().invia(COMANDO(origine.id))).catch(() => undefined)
    const [figlio] = await figliDi(origine.id)
    await owner.firEventoRentri.updateMany({
      where: { firId: origine.id },
      data: { createdAt: new Date(Date.now() - 3600_000) },
    })
    // Barriera mentre si costruisce il corpo: tutti e due hanno gia' letto lo storico «visto», nessuno ha ancora
    // scritto, quindi a fermare il secondo e' solo il compare-and-set.
    let attesa: (() => void)[] | null = null
    const barriera = async () => {
      if (attesa && attesa.length < 2) {
        await new Promise<void>(libera => {
          attesa!.push(libera)
          if (attesa!.length === 2) attesa!.forEach(l => l())
        })
      }
    }
    const h = useCase({ eventi, corpo: barriera })
    // Sessioni separate (`build` le condivide): come due processi dopo la scadenza della prenotazione.
    const altro = useCase({ eventi, corpo: barriera })
    const riprendi = (x: ReturnType<typeof useCase>, extra: Record<string, unknown> = {}) =>
      nelTenant(() =>
        x.build().riprendi({
          firId: origine.id,
          tenantId,
          figlioFirId: figlio.id,
          utenteId: userId,
          firmatario: 'Mario Rossi',
          ...extra,
        })
      )
    const domanda = await riprendi(h).catch(e => e)
    expect(domanda.metadata.rule).toBe('TRASBORDO_PARZIALE_REINVIO_DA_CONFERMARE')
    attesa = []

    const esiti = await Promise.allSettled(
      [h, altro].map(x => riprendi(x, { reinvioConfermato: domanda.metadata.conferma }))
    )

    expect(
      h.client.inviaTrasbordoParziale.mock.calls.length +
        altro.client.inviaTrasbordoParziale.mock.calls.length
    ).toBe(1)
    const respinti = esiti.filter(e => e.status === 'rejected') as PromiseRejectedResult[]
    expect(respinti).toHaveLength(1)
    expect(respinti[0].reason).toMatchObject({
      metadata: { rule: 'SESSIONE_FIRMA_IN_CORSO' },
    })
    expect(await figliDi(origine.id)).toHaveLength(1)
  })

  it('annullato con un invio aperto piu recente di una ACCETTATA: si chiude e il trasbordo dopo parte', async () => {
    const origine = await firOrigine()
    const eventi = new EventiFirRentriRepository(app)
    const primo = useCase({ eventi })
    primo.client.inviaTrasbordoParziale.mockRejectedValueOnce(new Error('ECONNRESET'))
    await nelTenant(() => primo.build().invia(COMANDO(origine.id))).catch(() => undefined)
    const [figlio] = await figliDi(origine.id)
    await owner.fIR.update({ where: { id: figlio.id }, data: { status: 'CANCELLED' } })
    // L'accettazione di prima (poi azzerata dal portale) e' piu' vecchia dell'invio rimasto aperto.
    await owner.firEventoRentri.create({
      data: {
        tenantId,
        firId: origine.id,
        operazione: 'TrasbordoParziale',
        payload: { numero_fir: figlio.rentriNumeroFir },
        esito: 'ACCETTATA',
        createdAt: new Date(Date.now() - 86_400_000),
      },
    })
    const h = useCase({ eventi })
    h.client.leggiFormulario.mockResolvedValue({
      stato_formulario: 'InserimentoAccettazione',
      dati_trasbordi_parziali: [{ numero_fir: figlio.rentriNumeroFir }],
    })
    const nuovo = () =>
      nelTenant(() => h.build().invia(COMANDO(origine.id, { quantitaTrasbordata: 1 })))

    await expect(nuovo()).rejects.toMatchObject({
      metadata: { rule: 'TRASBORDO_PARZIALE_GIA_REGISTRATO' },
    })
    await nuovo()

    expect(h.client.inviaTrasbordoParziale).toHaveBeenCalledTimes(1)
  })

  it('l ente rifiuta: il figlio resta (emesso e legato) e «Riprova» lo porta a termine senza crearne un secondo', async () => {
    const origine = await firOrigine()
    const rifiuta = useCase({ postRifiutata: true })
    await expect(nelTenant(() => rifiuta.build().invia(COMANDO(origine.id)))).rejects.toMatchObject(
      { metadata: { rule: 'TRASBORDO_PARZIALE_RENTRI_RIFIUTATO' } }
    )

    const dopoRifiuto = await figliDi(origine.id)
    expect(dopoRifiuto).toHaveLength(1)
    expect(dopoRifiuto[0].status).toBe('AWAITING_CARRIER')
    expect(dopoRifiuto[0].rentriNumeroFir).toBeTruthy()

    // Un nuovo trasbordo e' bloccato finche' quello non e' dichiarato...
    const altro = useCase()
    await expect(
      nelTenant(() => altro.build().invia(COMANDO(origine.id, { quantitaTrasbordata: 1 })))
    ).rejects.toMatchObject({ metadata: { rule: 'TRASBORDO_PARZIALE_FIGLIO_NON_DICHIARATO' } })
    expect(await figliDi(origine.id)).toHaveLength(1)

    // ...e «Riprova» dichiara LO STESSO figlio.
    const riprova = useCase()
    const esito = await nelTenant(() =>
      riprova.build().riprendi({
        firId: origine.id,
        tenantId,
        figlioFirId: dopoRifiuto[0].id,
        utenteId: userId,
        firmatario: 'Mario Rossi',
      })
    )
    expect(esito.figlio.firId).toBe(dopoRifiuto[0].id)
    expect(riprova.creaFiglio.execute).not.toHaveBeenCalled()
    expect(riprova.sync.execute).not.toHaveBeenCalled()
    expect(await figliDi(origine.id)).toHaveLength(1)
  })

  describe('legame nella stessa transaction, figli annullati, recupero automatico', () => {
    const figlioDi = async (origine: { id: string; numero: string }): Promise<string> => {
      const figlio = FIR.create({
        produttoreId: '11111111-1111-4111-8111-111111111111',
        rifiuto: { cerCode: '150101', quantita: 2 },
        trasportatoreId: '22222222-2222-4222-8222-222222222222',
        destinatarioId: '33333333-3333-4333-8333-333333333333',
        tenantId,
        creatoDaUserId: userId,
        tipoTrattaPrincipale: TipoTratta.TERRESTRE,
        trasbordoOrigine: {
          origineFirId: origine.id,
          origineNumero: origine.numero,
          causale: 'Guasto',
        },
      })
      await nelTenant(() => repo.save(figlio))
      return figlio.id
    }

    it('il FIR figlio si salva GIA legato (colonne scritte dalla creazione), senza una seconda scrittura', async () => {
      const origine = await firOrigine()
      const id = await figlioDi(origine)
      const riga = (await owner.fIR.findUnique({ where: { id } }))!
      expect(riga).toMatchObject({
        rentriTrasbordoOrigineFirId: origine.id,
        rentriTrasbordoOrigineNumero: origine.numero,
        rentriTrasbordoCausale: 'Guasto',
      })
      // Un aggiornamento successivo (transizione di stato) non tocca il legame.
      const letto = (await nelTenant(() => repo.findById(id)))!
      await nelTenant(() => repo.save(letto))
      expect((await owner.fIR.findUnique({ where: { id } }))!.rentriTrasbordoOrigineFirId).toBe(
        origine.id
      )
    })

    it('un figlio con origine di un altra azienda non si crea (FK composta): nessuna riga', async () => {
      const estraneo = FIR.create({
        produttoreId: '11111111-1111-4111-8111-111111111111',
        rifiuto: { cerCode: '150101', quantita: 1 },
        trasportatoreId: '22222222-2222-4222-8222-222222222222',
        destinatarioId: '33333333-3333-4333-8333-333333333333',
        tenantId: altroTenantId,
        creatoDaUserId: altroUserId,
      })
      await nelTenant(() => repo.save(estraneo), altroTenantId)
      const figlio = FIR.create({
        produttoreId: '11111111-1111-4111-8111-111111111111',
        rifiuto: { cerCode: '150101', quantita: 1 },
        trasportatoreId: '22222222-2222-4222-8222-222222222222',
        destinatarioId: '33333333-3333-4333-8333-333333333333',
        tenantId,
        creatoDaUserId: userId,
        trasbordoOrigine: {
          origineFirId: estraneo.id,
          origineNumero: 'BCDFGH00001ZD',
          causale: 'c',
        },
      })
      await expect(nelTenant(() => repo.save(figlio))).rejects.toThrow()
      expect(await owner.fIR.findUnique({ where: { id: figlio.id } })).toBeNull()
    })

    it('elencaFigli mostra anche i figli ANNULLATI, con il flag: il chiamante decide se contano nel residuo', async () => {
      const origine = await firOrigine()
      const vivo = await figlioDi(origine)
      const annullato = await figlioDi(origine)
      await owner.fIR.update({ where: { id: annullato }, data: { status: 'CANCELLED' } })

      const figli = await nelTenant(() => trasbordi.elencaFigli(tenantId, origine.id))

      expect(figli.map(f => [f.firId, f.annullato])).toEqual([
        [vivo, false],
        [annullato, true],
      ])
    })

    it('il recupero automatico delle trasmissioni PENDING salta i figli di trasbordo parziale e prende i FIR ordinari', async () => {
      const origine = await firOrigine()
      const figlioId = await figlioDi(origine)
      const ordinario = FIR.create({
        produttoreId: '11111111-1111-4111-8111-111111111111',
        rifiuto: { cerCode: '150101', quantita: 1 },
        trasportatoreId: '22222222-2222-4222-8222-222222222222',
        destinatarioId: '33333333-3333-4333-8333-333333333333',
        tenantId,
        creatoDaUserId: userId,
      })
      await nelTenant(() => repo.save(ordinario))
      for (const id of [figlioId, ordinario.id]) {
        const r = await nelTenant(() =>
          emetti.execute(new EmettiFIRCommand(id, userId, 'Mario Rossi'))
        )
        if (!r.isSuccess) throw new Error(String(r.error))
        await owner.$executeRaw`UPDATE firs SET updated_at = '2026-10-22T08:00:00Z'::timestamptz, rentri_sync_status = 'PENDING' WHERE id = ${id}::uuid`
      }
      await owner.tenant.update({
        where: { id: tenantId },
        data: { rentriModalitaLegame: 'AUTOMATICA', subscriptionStatus: 'ACTIVE' },
      })

      const sospese = await nelTenant(() =>
        repo.elencaTrasmissioniRentriSospese(
          new Date('2026-11-01T00:00:00Z'),
          1000,
          new Date('2026-10-01T00:00:00Z'),
          [tenantId]
        )
      )

      const ids = sospese.map(e => e.firId)
      expect(ids).toContain(ordinario.id)
      expect(ids).not.toContain(figlioId)
    })
  })

  describe('legame figlio -> origine e isolamento fra aziende', () => {
    it('collega e rilegge (leggiOrigine, elencaFigli); lo stesso legame e idempotente, un altro no', async () => {
      const a = await firOrigine()
      const b = await firOrigine()
      const figlioId = (await firOrigine()).id

      await nelTenant(() =>
        trasbordi.collega(tenantId, figlioId, {
          origineFirId: a.id,
          origineNumero: a.numero,
          causale: 'c1',
        })
      )
      // Idempotente per lo stesso legame.
      await nelTenant(() =>
        trasbordi.collega(tenantId, figlioId, {
          origineFirId: a.id,
          origineNumero: a.numero,
          causale: 'c1',
        })
      )
      expect(await nelTenant(() => trasbordi.leggiOrigine(tenantId, figlioId))).toEqual({
        origineFirId: a.id,
        origineNumero: a.numero,
        causale: 'c1',
      })
      const figli = await nelTenant(() => trasbordi.elencaFigli(tenantId, a.id))
      expect(figli.map(f => f.firId)).toEqual([figlioId])
      // Mai riassegnato in silenzio a un'altra origine.
      await expect(
        nelTenant(() =>
          trasbordi.collega(tenantId, figlioId, {
            origineFirId: b.id,
            origineNumero: b.numero,
            causale: 'c2',
          })
        )
      ).rejects.toThrow(/gia legato|già legato|inesistente/i)
      expect(
        (await nelTenant(() => trasbordi.leggiOrigine(tenantId, figlioId)))?.origineFirId
      ).toBe(a.id)
    })

    it('un FIR non figlio non ha origine; un FIR senza figli ne ha zero', async () => {
      const solo = await firOrigine()
      expect(await nelTenant(() => trasbordi.leggiOrigine(tenantId, solo.id))).toBeNull()
      expect(await nelTenant(() => trasbordi.elencaFigli(tenantId, solo.id))).toEqual([])
    })

    it('un altra azienda non legge il legame e non puo scriverlo', async () => {
      const origine = await firOrigine()
      const figlio = await firOrigine()
      await nelTenant(() =>
        trasbordi.collega(tenantId, figlio.id, {
          origineFirId: origine.id,
          origineNumero: origine.numero,
          causale: 'c',
        })
      )

      expect(
        await nelTenant(() => trasbordi.leggiOrigine(altroTenantId, figlio.id), altroTenantId)
      ).toBeNull()
      expect(
        await nelTenant(() => trasbordi.elencaFigli(altroTenantId, origine.id), altroTenantId)
      ).toEqual([])
      await expect(
        nelTenant(
          () =>
            trasbordi.collega(altroTenantId, figlio.id, {
              origineFirId: origine.id,
              origineNumero: origine.numero,
              causale: 'x',
            }),
          altroTenantId
        )
      ).rejects.toThrow()
    })

    it('la chiave esterna composta impedisce di legare un figlio a un FIR d origine di un altra azienda', async () => {
      const figlio = await firOrigine()
      const estraneo = FIR.create({
        produttoreId: '11111111-1111-4111-8111-111111111111',
        rifiuto: { cerCode: '150101', quantita: 1 },
        trasportatoreId: '22222222-2222-4222-8222-222222222222',
        destinatarioId: '33333333-3333-4333-8333-333333333333',
        tenantId: altroTenantId,
        creatoDaUserId: altroUserId,
      })
      await nelTenant(() => repo.save(estraneo), altroTenantId)

      await expect(
        nelTenant(() =>
          trasbordi.collega(tenantId, figlio.id, {
            origineFirId: estraneo.id,
            origineNumero: 'BCDFGH00001ZD',
            causale: 'c',
          })
        )
      ).rejects.toThrow()
      expect(await nelTenant(() => trasbordi.leggiOrigine(tenantId, figlio.id))).toBeNull()
    })
  })
})
