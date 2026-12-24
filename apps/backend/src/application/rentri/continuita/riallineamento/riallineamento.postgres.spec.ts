/**
 * Elenco di riallineamento (K8a) su Postgres reale, collegato COME `wasteflow_app` (RLS ENABLE+FORCE) e dentro il
 * `TenantContext`: voci attese e nessun'altra alla chiusura del periodo, idempotenza, esclusione dei FIR di altri
 * periodi e di altre aziende, scadenze indicative da K0, non dovuta / riprova, avvisi una volta sola. Il proprietario
 * prepara i dati. Nessuna chiamata all'ente.
 *
 * Eseguire con `npm run test:postgres` (o jest con `jest.postgres.config.js`).
 */
import { PrismaClient } from '@prisma/client'
import { urlComeRuolo } from '../../../../infrastructure/database/client-come-ruolo'

const urlProprietario =
  process.env.DATABASE_URL ??
  'postgresql://wasteflow:wasteflow_ci@127.0.0.1:55881/wasteflow_ci?schema=public'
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

import { randomUUID } from 'crypto'
import { TenantContext } from '../../../../core/context/tenant-context'
import { giornoItaliano } from '../../../../core/time/anno-italiano'
import { FIR } from '../../../../domain/fir/aggregates/fir.aggregate'
import { FIRPrismaRepository } from '../../../../infrastructure/persistence/fir-prisma.repository'
import { PrismaSistemaService } from '../../../../infrastructure/persistence/prisma-sistema.service'
import {
  PrismaService,
  creaPrismaServiceApplicativo,
} from '../../../../infrastructure/persistence/prisma.service'
import { eDatabaseDiTestLocale } from '../../../../test-support/database-di-test'
import { partitaIvaUnica } from '../../../../test-support/anagrafiche-di-test'
import { cancellaAziendeDiProva } from '../../../../test-support/cancella-azienda-di-prova'
import { ContinuitaAttivaService } from '../continuita-attiva.service'
import { DisattivaContinuitaUseCase } from '../disattiva-continuita.use-case'
import { CopieDifferiteRepository } from '../copie-differite/copie-differite.repository'
import { PeriodiContinuitaRepository } from '../periodi-continuita.repository'
import { AvvisiRiallineamentoService } from './avvisi-riallineamento.service'
import { CostruisciElencoUseCase } from './costruisci-elenco.use-case'
import {
  RiprovaVoceRiallineamentoUseCase,
  SegnaVoceNonDovutaUseCase,
} from './gestisci-voce-riallineamento.use-case'
import { LeggiElencoRiallineamentoUseCase } from './leggi-elenco.use-case'
import {
  PeriodoContinuitaNonTrovatoError,
  VoceRiallineamentoNonTrovataError,
} from './riallineamento-errori'
import { RiallineamentiRepository } from './riallineamenti.repository'

const REG = '11111111-1111-4111-8111-111111111111'
const MS_GIORNO = 24 * 60 * 60 * 1000

/** Giorno italiano 'AAAA-MM-GG' di `d` piu' `n` giorni (subito dopo mezzanotte a Roma il giorno UTC e' ancora quello prima). */
const giornoPiu = (d: Date, n: number) =>
  new Date(Date.parse(`${giornoItaliano(d)}T00:00:00Z`) + n * MS_GIORNO).toISOString().slice(0, 10)

describe('Riallineamento RENTRI (K8a, Postgres reale, ruolo wasteflow_app)', () => {
  const owner = new PrismaClient({ datasourceUrl: urlProprietario })
  let app: PrismaService
  let sistema: PrismaSistemaService
  let periodi: PeriodiContinuitaRepository
  let repo: RiallineamentiRepository
  let avvisi: AvvisiRiallineamentoService
  let elenco: CostruisciElencoUseCase
  let leggi: LeggiElencoRiallineamentoUseCase
  let nonDovuta: SegnaVoceNonDovutaUseCase
  let riprova: RiprovaVoceRiallineamentoUseCase
  const moduli = { tenantConModulo: jest.fn() }
  const creati: string[] = []
  let progressivo = 0
  let nUtente = 0

  interface Az {
    tenantId: string
    partitaIva: string
    adminId: string
    registroId: string
  }

  async function azienda(nome: string): Promise<Az> {
    const piva = partitaIvaUnica()
    const t = await owner.tenant.create({
      data: { partitaIva: piva, ragioneSociale: nome, country: 'IT' },
    })
    creati.push(t.id)
    const admin = await creaUtente(t.id, 'ADMIN')
    await creaUtente(t.id, 'OPERATOR')
    const sede = await owner.rentriUnitaLocale.create({
      data: {
        tenantId: t.id,
        numIscrSito: `OP0001K8${String(++nUtente).padStart(6, '0')}-MI0001`,
        denominazione: 'Sede',
        principale: true,
      },
    })
    const registro = await owner.registroRifiuti.create({
      data: {
        tenantId: t.id,
        unitaLocaleId: sede.id,
        descrizione: `Registro ${nome}`,
        identificativoRentri: 'RABCDE12345',
        invioRentriAutomaticoDal: new Date('2020-01-01T00:00:00Z'),
      },
    })
    return { tenantId: t.id, partitaIva: piva, adminId: admin, registroId: registro.id }
  }

  async function creaUtente(tenantId: string, role: 'ADMIN' | 'OPERATOR'): Promise<string> {
    const k = `${Date.now()}-${++nUtente}-${Math.round(Math.random() * 1e6)}`
    const u = await owner.user.create({
      data: {
        tenantId,
        keycloakId: `kc-k8a-${k}`,
        fiscalCode: `K8A${nUtente}${role}`.slice(0, 16),
        firstName: 'Mario',
        lastName: 'Rossi',
        email: `k8a-${k}@example.com`,
        role,
      },
    })
    return u.id
  }

  const apriPeriodo = (az: Az) =>
    periodi.apri(az.tenantId, {
      apertoDa: az.adminId,
      motivo: 'ente non disponibile',
      statoEnte: { FORMULARI: 'NON_DISPONIBILE' },
    })
  const chiudiPeriodo = (az: Az) =>
    periodi.chiudi(az.tenantId, { chiusoDa: az.adminId, motivo: 'ente tornato' })

  interface OpzioniFir {
    cer?: string
    produttore?: string
    trasportatore?: string
    destinatario?: string
    periodoId?: string | null
    annullato?: boolean
  }

  /** FIR di prova: bozza, soggetti e rifiuto sistemati mentre e' DRAFT, poi emesso (stato + periodo nello stesso UPDATE). */
  async function creaFir(az: Az, o: OpzioniFir = {}): Promise<string> {
    const f = FIR.create({
      produttoreId: REG,
      rifiuto: { cerCode: '150101', quantita: 100 },
      trasportatoreId: REG,
      destinatarioId: REG,
      tenantId: az.tenantId,
      creatoDaUserId: az.adminId,
    } as never)
    await new FIRPrismaRepository(owner as never, owner as never).save(f)
    const altro = '99999999999'
    await owner.$executeRaw`
      UPDATE firs SET cer_code = ${o.cer ?? '15 01 06'},
             producer_partita_iva = ${o.produttore ?? altro},
             carrier_partita_iva = ${o.trasportatore ?? altro},
             receiver_partita_iva = ${o.destinatario ?? altro}
       WHERE id = ${f.id}::uuid`
    if (o.periodoId) {
      // Emissione in continuita': stato e periodo nello stesso UPDATE (trigger K3); l'annullo viene dopo.
      await owner.$executeRaw`
        UPDATE firs SET status = 'AWAITING_CARRIER'::fir_status, continuita_periodo_id = ${o.periodoId}::uuid
         WHERE id = ${f.id}::uuid`
    }
    if (o.annullato) {
      await owner.$executeRaw`UPDATE firs SET status = 'CANCELLED'::fir_status WHERE id = ${f.id}::uuid`
    }
    return f.id
  }

  async function movimento(
    az: Az,
    registrazione: string,
    stato?: 'DA_TRASMETTERE' | 'TRASMESSA' | 'ATTESA_ESITO',
    registroId: string = az.registroId,
    extra: Record<string, unknown> = {}
  ) {
    const m = await owner.wasteMovement.create({
      data: {
        tenantId: az.tenantId,
        registroId,
        progressiveYear: 2026,
        progressiveNumber: ++progressivo,
        cerCode: '15 01 01',
        unit: 'KG',
        wastePhysicalState: 'Solido',
        type: 'CARICO',
        movementDate: new Date(registrazione),
        registrationDate: new Date(registrazione),
        causale: 'PRODUZIONE_INTERNA',
        quantity: 100,
        ...extra,
      } as never,
    })
    if (stato) {
      await owner.movimentoTrasmissioneRentri.create({
        data: {
          tenantId: az.tenantId,
          movimentoId: m.id,
          registroId,
          tipo: 'CARICO',
          origine: 'MANUALE',
          stato,
          bloccatoInvio: stato === 'TRASMESSA',
          motivoBlocco: stato === 'TRASMESSA' ? 'prova' : null,
          ...(stato === 'ATTESA_ESITO' ? { transazioneId: randomUUID() } : {}),
        } as never,
      })
    }
    return m
  }

  const nuovoRegistro = (az: Az, descrizione: string) =>
    owner.registroRifiuti.create({
      data: {
        tenantId: az.tenantId,
        descrizione,
        codice: `K8A${nUtente}`,
        identificativoRentri: `R${String(++nUtente).padStart(10, '0')}`,
        invioRentriAutomaticoDal: new Date('2020-01-01T00:00:00Z'),
      },
    })

  const voci = (az: Az, periodoId?: string) =>
    owner.rentriRiallineamento.findMany({
      where: { tenantId: az.tenantId, ...(periodoId ? { periodoId } : {}) },
      orderBy: [{ tipo: 'asc' }, { oggettoId: 'asc' }],
    })

  beforeAll(async () => {
    expect(eDatabaseDiTestLocale(urlProprietario)).toBe(true)
    app = creaPrismaServiceApplicativo()
    await app.onModuleInit()
    sistema = new PrismaSistemaService()
    const [r] = await app.$queryRaw<{ u: string }[]>`SELECT current_user AS u`
    expect(r.u).toBe('wasteflow_app')
    periodi = new PeriodiContinuitaRepository(app)
    repo = new RiallineamentiRepository(app)
    avvisi = new AvvisiRiallineamentoService(app, sistema, moduli as never)
    elenco = new CostruisciElencoUseCase(repo, avvisi)
    leggi = new LeggiElencoRiallineamentoUseCase(repo, new CopieDifferiteRepository(app))
    nonDovuta = new SegnaVoceNonDovutaUseCase(repo)
    riprova = new RiprovaVoceRiallineamentoUseCase(repo)
  })

  beforeEach(() => {
    moduli.tenantConModulo.mockImplementation(async (ids: string[]) => new Set(ids))
  })

  afterAll(async () => {
    if (creati.length > 0) await cancellaAziendeDiProva(owner, creati)
    await owner.$disconnect()
    await app?.$disconnect()
    await sistema?.$disconnect()
  })

  describe('generazione alla chiusura', () => {
    let a: Az
    let b: Az
    let precedente: { id: string }
    let p: { id: string; chiusoIl: Date | null }
    let f: Record<string, string>
    let r2: string

    beforeAll(async () => {
      a = await azienda('Elenco A SRL')
      b = await azienda('Elenco B SRL')
      // Periodo precedente, chiuso, con un FIR cartaceo suo: non deve entrare nell'elenco del successivo.
      precedente = await apriPeriodo(a)
      const vecchio = await creaFir(a, {
        cer: '13 02 05*',
        produttore: a.partitaIva,
        periodoId: precedente.id,
      })
      await chiudiPeriodo(a)
      // Registro 2: annotazione vecchia senza riga di trasmissione, nata PRIMA del periodo (non e' del periodo).
      const r2Registro = await owner.registroRifiuti.create({
        data: {
          tenantId: a.tenantId,
          descrizione: 'Registro vecchio',
          identificativoRentri: 'RABCDE67890',
          invioRentriAutomaticoDal: new Date('2020-01-01T00:00:00Z'),
        },
      })
      r2 = r2Registro.id
      await owner.wasteMovement.create({
        data: {
          tenantId: a.tenantId,
          registroId: r2,
          progressiveYear: 2026,
          progressiveNumber: ++progressivo,
          cerCode: '15 01 01',
          unit: 'KG',
          wastePhysicalState: 'Solido',
          type: 'CARICO',
          movementDate: new Date('2026-01-10T00:00:00Z'),
          registrationDate: new Date('2026-01-10T00:00:00Z'),
          createdAt: new Date('2026-01-10T00:00:00Z'),
          causale: 'PRODUZIONE_INTERNA',
          quantity: 100,
        } as never,
      })

      const periodo = await apriPeriodo(a)
      p = periodo
      f = {
        vecchio,
        pericoloso: await creaFir(a, {
          cer: '13 02 05*',
          produttore: a.partitaIva,
          periodoId: periodo.id,
        }),
        trasportatore: await creaFir(a, { trasportatore: a.partitaIva, periodoId: periodo.id }),
        annullato: await creaFir(a, {
          cer: '13 02 05*',
          trasportatore: a.partitaIva,
          produttore: a.partitaIva,
          periodoId: periodo.id,
          annullato: true,
        }),
        senzaObblighi: await creaFir(a, { produttore: a.partitaIva, periodoId: periodo.id }),
        digitale: await creaFir(a, { cer: '13 02 05*', produttore: a.partitaIva }),
      }
      // Azienda B: un FIR cartaceo pericoloso in un suo periodo, NON deve comparire per A.
      const pb = await apriPeriodo(b)
      f.altraAzienda = await creaFir(b, {
        cer: '13 02 05*',
        produttore: b.partitaIva,
        periodoId: pb.id,
      })
      // Registro: due annotazioni in coda (la piu' vecchia del 20/11/2026) e una gia' trasmessa.
      await movimento(a, '2026-12-02T09:00:00Z', 'DA_TRASMETTERE')
      await movimento(a, '2026-11-20T09:00:00Z', 'DA_TRASMETTERE')
      await movimento(a, '2026-12-03T09:00:00Z', 'TRASMESSA')
      const chiuso = await chiudiPeriodo(a)
      p = { id: periodo.id, chiusoIl: chiuso.chiusoIl }
    })

    it('periodo ancora aperto: nessun elenco (e nessuna scrittura)', async () => {
      const aperto = await apriPeriodo(b).catch(() => null) // b ha gia' un periodo aperto: 409 atteso
      expect(aperto).toBeNull()
      const periodoB = (await periodi.trovaAperto(b.tenantId))!
      await expect(
        elenco.execute({ tenantId: b.tenantId, periodoId: periodoB.id })
      ).rejects.toMatchObject({ code: 'PERIODO_CONTINUITA_APERTO' })
      expect(await voci(b)).toHaveLength(0)
    })

    it('produce le voci attese e nessun altra', async () => {
      const esito = await elenco.execute({ tenantId: a.tenantId, periodoId: p.id })
      const attese = [
        ['NUMERO_DA_ANNULLARE', f.annullato],
        ['COPIA_CARTACEA', f.trasportatore],
        ['TRASMISSIONE_PERICOLOSO', f.pericoloso],
        ['TRASMISSIONE_REGISTRO', a.registroId],
      ].sort((x, y) => (x[0] + x[1]).localeCompare(y[0] + y[1]))
      const reali = (await voci(a, p.id))
        .map(v => [v.tipo, v.oggettoId])
        .sort((x, y) => (x[0] + x[1]).localeCompare(y[0] + y[1]))
      expect(reali).toEqual(attese)
      expect(esito).toMatchObject({ nate: 4, totale: 4, elencoSegnato: true })
      // Nessuna voce per: FIR del periodo precedente, FIR senza obblighi, FIR digitale, FIR di un'altra azienda,
      // registro con annotazioni precedenti al periodo.
      const oggetti = (await voci(a)).map(v => v.oggettoId)
      for (const escluso of [f.vecchio, f.senzaObblighi, f.digitale, f.altraAzienda, r2]) {
        expect(oggetti).not.toContain(escluso)
      }
      expect(await voci(b)).toHaveLength(0)
    })

    it('ogni voce nasce DA_FARE con zero tentativi e il periodo risulta con l elenco completo', async () => {
      const righe = await voci(a, p.id)
      expect(righe.every(v => v.stato === 'DA_FARE' && v.tentativi === 0)).toBe(true)
      const periodo = await owner.rentriContinuitaPeriodo.findUniqueOrThrow({ where: { id: p.id } })
      expect(periodo.elencoCompletoIl).not.toBeNull()
    })

    it('scadenze indicative dai default: pericoloso +5, copia +30, registro fine mese successivo, annullo nessuna', async () => {
      const righe = await voci(a, p.id)
      const per = (tipo: string) => righe.find(v => v.tipo === tipo)!
      const chiusura = p.chiusoIl as Date
      expect(per('TRASMISSIONE_PERICOLOSO').scadenza?.toISOString().slice(0, 10)).toBe(
        giornoPiu(chiusura, 5)
      )
      expect(per('COPIA_CARTACEA').scadenza?.toISOString().slice(0, 10)).toBe(
        giornoPiu(chiusura, 30)
      )
      // annotazione piu' vecchia 20/11/2026 -> termine E0 31/12/2026
      expect(per('TRASMISSIONE_REGISTRO').scadenza?.toISOString().slice(0, 10)).toBe('2026-12-31')
      expect(per('NUMERO_DA_ANNULLARE').scadenza).toBeNull()
    })

    it('rigenerare non crea doppioni, non cambia l elenco completo e non rinnova gli avvisi', async () => {
      const prima = await owner.rentriContinuitaPeriodo.findUniqueOrThrow({ where: { id: p.id } })
      const avvisiPrima = await owner.notification.count({
        where: { tenantId: a.tenantId, type: 'RENTRI_CONTINUITA_RIALLINEAMENTO' },
      })
      const esito = await elenco.execute({ tenantId: a.tenantId, periodoId: p.id })
      expect(esito).toMatchObject({ nate: 0, totale: 4, elencoSegnato: false })
      expect(await voci(a, p.id)).toHaveLength(4)
      const dopo = await owner.rentriContinuitaPeriodo.findUniqueOrThrow({ where: { id: p.id } })
      expect(dopo.elencoCompletoIl).toEqual(prima.elencoCompletoIl)
      expect(
        await owner.notification.count({
          where: { tenantId: a.tenantId, type: 'RENTRI_CONTINUITA_RIALLINEAMENTO' },
        })
      ).toBe(avvisiPrima)
    })

    it('avviso di nascita: uno per ADMIN, nessuno per gli altri ruoli', async () => {
      const righe = await owner.notification.findMany({
        where: { tenantId: a.tenantId, type: 'RENTRI_CONTINUITA_RIALLINEAMENTO' },
        include: {
          /* nessuna relazione: il ruolo si legge a parte */
        },
      })
      expect(righe).toHaveLength(1)
      expect(righe[0].userId).toBe(a.adminId)
      expect(righe[0].relatedEntityId).toBe(p.id)
      expect(righe[0].severity).toBe('WARNING')
      expect(righe[0].message).toMatch(/indicativi/)
    })

    it('un periodo senza voci non avvisa nessuno', async () => {
      const c = await azienda('Elenco C SRL')
      const pc = await apriPeriodo(c)
      await chiudiPeriodo(c)
      const esito = await elenco.execute({ tenantId: c.tenantId, periodoId: pc.id })
      expect(esito).toMatchObject({ nate: 0, totale: 0, elencoSegnato: true })
      expect(await owner.notification.count({ where: { tenantId: c.tenantId } })).toBe(0)
    })

    it('un altra azienda non vede il periodo: errore, nessuna voce', async () => {
      await expect(
        elenco.execute({ tenantId: b.tenantId, periodoId: p.id })
      ).rejects.toBeInstanceOf(PeriodoContinuitaNonTrovatoError)
    })

    it('RLS: dentro l azienda B le voci di A non si leggono', async () => {
      const viste = await TenantContext.run({ tenantId: b.tenantId }, async () =>
        app.rentriRiallineamento.count({})
      )
      expect(viste).toBe(0)
    })

    it('scadenze da ambiente: RENTRI_CONTINUITA_COPIA_GIORNI cambia il termine della copia', async () => {
      const c = await azienda('Elenco Env SRL')
      const pc = await apriPeriodo(c)
      const fir = await creaFir(c, { trasportatore: c.partitaIva, periodoId: pc.id })
      const chiuso = await chiudiPeriodo(c)
      process.env.RENTRI_CONTINUITA_COPIA_GIORNI = '7'
      try {
        await elenco.execute({ tenantId: c.tenantId, periodoId: pc.id })
      } finally {
        delete process.env.RENTRI_CONTINUITA_COPIA_GIORNI
      }
      const v = (await voci(c)).find(x => x.oggettoId === fir)!
      expect(v.scadenza?.toISOString().slice(0, 10)).toBe(giornoPiu(chiuso.chiusoIl as Date, 7))
    })

    it('la chiusura passa dal caso d uso e costruisce l elenco; un periodo successivo non duplica la voce aperta del registro', async () => {
      const periodo2 = await apriPeriodo(a)
      // Annotazione ancora in coda: il registro ha gia' una voce APERTA nel periodo precedente.
      await movimento(a, '2026-12-05T09:00:00Z', 'DA_TRASMETTERE')
      const disattiva = new DisattivaContinuitaUseCase(
        periodi,
        { invalida: jest.fn() } as unknown as ContinuitaAttivaService,
        elenco
      )
      const chiuso = await disattiva.execute({ tenantId: a.tenantId, userId: a.adminId })
      expect(chiuso.id).toBe(periodo2.id)
      const periodo = await owner.rentriContinuitaPeriodo.findUniqueOrThrow({
        where: { id: periodo2.id },
      })
      expect(periodo.elencoCompletoIl).not.toBeNull()
      const registro = (await voci(a)).filter(v => v.tipo === 'TRASMISSIONE_REGISTRO')
      expect(registro).toHaveLength(1) // l'unico parziale sulle voci aperte assorbe il doppione
    })

    describe('lettura', () => {
      it('ordine di lavorazione, conteggi, scadenze indicative e voci aperte dei periodi precedenti', async () => {
        const el = await leggi.execute(a.tenantId, p.id)
        expect(el.terminiIndicativi).toBe(true)
        expect(el.voci.every(v => v.scadenzaIndicativa === true)).toBe(true)
        expect(el.conteggi).toMatchObject({ DA_FARE: 4, FATTA: 0, IN_ERRORE: 0 })
        // §5.3: il pericoloso (automatica) prima del registro, poi i gesti per scadenza crescente (copia +30, poi
        // quella senza scadenza).
        expect(el.voci.map(v => v.tipo)).toEqual([
          'TRASMISSIONE_PERICOLOSO',
          'TRASMISSIONE_REGISTRO',
          'COPIA_CARTACEA',
          'NUMERO_DA_ANNULLARE',
        ])
        expect(el.voci.every(v => v.daPeriodoPrecedente === false)).toBe(true)
        // Il periodo successivo mostra anche le voci ancora aperte del precedente.
        const ultimo = await repo.ultimoPeriodo(a.tenantId)
        const elUltimo = await leggi.execute(a.tenantId, ultimo!.id)
        expect(elUltimo.voci.length).toBeGreaterThanOrEqual(4)
        expect(elUltimo.voci.some(v => v.daPeriodoPrecedente)).toBe(true)
      })

      it('senza indicare il periodo prende il piu recente; periodo di un altra azienda: errore', async () => {
        expect((await leggi.execute(a.tenantId)).periodo).not.toBeNull()
        await expect(leggi.execute(b.tenantId, p.id)).rejects.toBeInstanceOf(
          PeriodoContinuitaNonTrovatoError
        )
        const vuoto = await azienda('Elenco Vuoto SRL')
        expect(await leggi.execute(vuoto.tenantId)).toMatchObject({ periodo: null, voci: [] })
      })
    })

    describe('non dovuta e riprova', () => {
      const unaVoce = async (stato?: 'IN_CORSO' | 'IN_ERRORE' | 'FATTA', lockFino?: Date) => {
        const v = await owner.rentriRiallineamento.create({
          data: {
            tenantId: a.tenantId,
            periodoId: p.id,
            tipo: 'OPERAZIONE_SOSPESA',
            oggettoTipo: 'FIR',
            oggettoId: randomUUID(),
          },
        })
        const percorso =
          stato === 'IN_ERRORE'
            ? ['IN_CORSO', 'IN_ERRORE']
            : stato === 'FATTA'
              ? ['FATTA']
              : stato === 'IN_CORSO'
                ? ['IN_CORSO']
                : []
        for (const s of percorso) {
          await owner.rentriRiallineamento.update({
            where: { id: v.id },
            data: {
              stato: s as never,
              ...(s === 'IN_CORSO' ? { bloccataFino: lockFino ?? null } : {}),
            },
          })
        }
        return v.id
      }

      it('non-dovuta: chiude la voce, registra chi e il motivo (audit) e libera il lock', async () => {
        const id = await unaVoce()
        const v = await nonDovuta.execute({
          tenantId: a.tenantId,
          userId: a.adminId,
          voceId: id,
          motivo: '  fatto dal portale  ',
        })
        expect(v).toMatchObject({ stato: 'NON_DOVUTA', chiusaDa: a.adminId, bloccataFino: null })
        const log = await owner.activityLog.findFirst({
          where: { tenantId: a.tenantId, action: 'RENTRI_RIALLINEAMENTO_NON_DOVUTA' },
          orderBy: { createdAt: 'desc' },
        })
        expect(log?.metadata).toMatchObject({ voceId: id, motivo: 'fatto dal portale' })
      })

      it('motivo vuoto: 400 e la voce resta com e', async () => {
        const id = await unaVoce()
        await expect(
          nonDovuta.execute({ tenantId: a.tenantId, userId: a.adminId, voceId: id, motivo: '   ' })
        ).rejects.toMatchObject({ response: { error: 'MOTIVO_RIALLINEAMENTO_OBBLIGATORIO' } })
        expect((await owner.rentriRiallineamento.findUniqueOrThrow({ where: { id } })).stato).toBe(
          'DA_FARE'
        )
      })

      it('voce terminale: 409; voce inesistente o di un altra azienda: 404', async () => {
        const fatta = await unaVoce('FATTA')
        await expect(
          nonDovuta.execute({ tenantId: a.tenantId, userId: a.adminId, voceId: fatta, motivo: 'x' })
        ).rejects.toMatchObject({ response: { error: 'RIALLINEAMENTO_STATO_NON_AMMESSO' } })
        await expect(
          nonDovuta.execute({ tenantId: b.tenantId, userId: b.adminId, voceId: fatta, motivo: 'x' })
        ).rejects.toMatchObject({ response: { error: 'VOCE_RIALLINEAMENTO_NON_TROVATA' } })
        await expect(
          repo.segnaNonDovuta(a.tenantId, randomUUID(), a.adminId, 'x')
        ).rejects.toBeInstanceOf(VoceRiallineamentoNonTrovataError)
      })

      it('IN_CORSO con lock valido: 409 in esecuzione; con lock scaduto: si chiude', async () => {
        const attiva = await unaVoce('IN_CORSO', new Date(Date.now() + 10 * 60 * 1000))
        await expect(
          nonDovuta.execute({
            tenantId: a.tenantId,
            userId: a.adminId,
            voceId: attiva,
            motivo: 'x',
          })
        ).rejects.toMatchObject({ response: { error: 'RIALLINEAMENTO_VOCE_IN_ESECUZIONE' } })
        const scaduta = await unaVoce('IN_CORSO', new Date(Date.now() - 60 * 1000))
        await expect(
          nonDovuta.execute({
            tenantId: a.tenantId,
            userId: a.adminId,
            voceId: scaduta,
            motivo: 'x',
          })
        ).resolves.toMatchObject({ stato: 'NON_DOVUTA' })
      })

      it('riprova: IN_ERRORE torna DA_FARE con i tentativi azzerati; da altri stati 409', async () => {
        const id = await unaVoce('IN_ERRORE')
        await owner.rentriRiallineamento.update({
          where: { id },
          data: { tentativi: 5, ultimoErroreCodice: 'RENTRI_API_ERROR' },
        })
        const v = await riprova.execute({ tenantId: a.tenantId, userId: a.adminId, voceId: id })
        expect(v).toMatchObject({ stato: 'DA_FARE', tentativi: 0, bloccataFino: null })
        await expect(
          riprova.execute({ tenantId: a.tenantId, userId: a.adminId, voceId: id })
        ).rejects.toMatchObject({ response: { error: 'RIALLINEAMENTO_STATO_NON_AMMESSO' } })
        await expect(
          riprova.execute({ tenantId: b.tenantId, userId: b.adminId, voceId: id })
        ).rejects.toMatchObject({ response: { error: 'VOCE_RIALLINEAMENTO_NON_TROVATA' } })
      })
    })
  })

  describe('correzioni della review finale (K8a)', () => {
    it('I1: due giri insieme creano un solo avviso per ADMIN e voce, e un solo avviso di nascita', async () => {
      const x = await azienda('Lock X SRL')
      const px = await apriPeriodo(x)
      const oggi = new Date()
      const dom = new Date(
        Date.UTC(oggi.getUTCFullYear(), oggi.getUTCMonth(), oggi.getUTCDate() + 1)
      )
      const v = await owner.rentriRiallineamento.create({
        data: {
          tenantId: x.tenantId,
          periodoId: px.id,
          tipo: 'COPIA_CARTACEA',
          oggettoTipo: 'FIR',
          oggettoId: randomUUID(),
          scadenza: dom,
        },
      })
      await Promise.all([avvisi.avvisaScadenze(oggi), avvisi.avvisaScadenze(oggi)])
      expect(
        await owner.notification.count({
          where: {
            tenantId: x.tenantId,
            relatedEntityId: v.id,
            type: 'RENTRI_CONTINUITA_RIALLINEAMENTO',
          },
        })
      ).toBe(1)
      await Promise.all([
        avvisi.nascitaElenco(x.tenantId, px.id, 3),
        avvisi.nascitaElenco(x.tenantId, px.id, 3),
        avvisi.nascitaElenco(x.tenantId, px.id, 3),
      ])
      expect(
        await owner.notification.count({
          where: {
            tenantId: x.tenantId,
            relatedEntityId: px.id,
            type: 'RENTRI_CONTINUITA_RIALLINEAMENTO',
          },
        })
      ).toBe(1)
    })

    it('I2 e I5: FIR digitali incerti, registri con annotazioni in attesa di esito; nessuna delle esclusioni', async () => {
      const c = await azienda('Digitali SRL')
      const pc = await apriPeriodo(c)
      const digitale = async (sync: string, tentativi: number, inAttesa: string | null) => {
        const id = await creaFir(c, { produttore: c.partitaIva })
        await owner.$executeRaw`
          UPDATE firs SET status = 'AWAITING_CARRIER'::fir_status, rentri_sync_status = ${sync}::rentri_sync_status,
                 rentri_sync_attempts = ${tentativi}, rentri_transazione_in_attesa = ${inAttesa}
           WHERE id = ${id}::uuid`
        return id
      }
      const incerto = await digitale('SYNCING', 1, null)
      const inAttesa = await digitale('PENDING', 0, 'T-123')
      const pulito = await digitale('PENDING', 0, null)
      // Registri: in attesa di esito (conta), chiuso su RENTRI (non conta), annotazione vecchia ferma (non conta).
      const rAttesa = await nuovoRegistro(c, 'in attesa di esito')
      await movimento(c, '2026-12-01T09:00:00Z', 'ATTESA_ESITO', rAttesa.id)
      const rChiuso = await nuovoRegistro(c, 'chiuso')
      await movimento(c, '2026-12-01T09:00:00Z', 'DA_TRASMETTERE', rChiuso.id)
      await owner.$executeRaw`UPDATE registri_rifiuti SET rentri_chiuso_il = now() WHERE id = ${rChiuso.id}::uuid`
      const chiuso = await chiudiPeriodo(c)
      // Dopo la chiusura: un FIR digitale incerto nato dopo, e una riga di trasmissione di un movimento vecchio mossa dopo.
      const dopo = await digitale('SYNCING', 1, null)
      const rDopo = await nuovoRegistro(c, 'mosso dopo')
      await movimento(c, '2026-01-10T00:00:00Z', 'DA_TRASMETTERE', rDopo.id, {
        createdAt: new Date('2026-01-10T00:00:00Z'),
      })
      await elenco.execute({ tenantId: c.tenantId, periodoId: pc.id })

      const righe = await voci(c, pc.id)
      const oggetti = righe.map(v => `${v.tipo}:${v.oggettoId}`)
      expect(oggetti).toContain(`FIR_DIGITALE_DA_VERIFICARE:${incerto}`)
      expect(oggetti).toContain(`FIR_DIGITALE_DA_VERIFICARE:${inAttesa}`)
      expect(oggetti).not.toContain(`FIR_DIGITALE_DA_VERIFICARE:${pulito}`)
      expect(oggetti).not.toContain(`FIR_DIGITALE_DA_VERIFICARE:${dopo}`)
      expect(righe.find(v => v.oggettoId === incerto)?.scadenza).toBeNull()
      expect(oggetti).toContain(`TRASMISSIONE_REGISTRO:${rAttesa.id}`)
      expect(oggetti).not.toContain(`TRASMISSIONE_REGISTRO:${rChiuso.id}`)
      expect(oggetti).not.toContain(`TRASMISSIONE_REGISTRO:${rDopo.id}`)
      expect(chiuso.chiusoIl).not.toBeNull()
    })

    it('I2: la lettura dichiara il tipo non generato; I6: l esecuzione (automatica o a gesto) e indicata', async () => {
      const c = await azienda('Lettura SRL')
      const pc = await apriPeriodo(c)
      await creaFir(c, { cer: '13 02 05*', produttore: c.partitaIva, periodoId: pc.id })
      await movimento(c, '2026-12-01T09:00:00Z', 'DA_TRASMETTERE')
      await chiudiPeriodo(c)
      await elenco.execute({ tenantId: c.tenantId, periodoId: pc.id })
      const el = await leggi.execute(c.tenantId, pc.id)
      expect(el.tipiNonGenerati).toEqual(['OPERAZIONE_SOSPESA'])
      const per = (t: string) => el.voci.find(v => v.tipo === t)!
      expect(per('TRASMISSIONE_PERICOLOSO').esecuzione).toBe('GESTO') // finche' L9 non e' chiuso
    })

    it('I3: un FIR annullato dopo la chiusura: la voce NUMERO_DA_ANNULLARE si genera ricostruendo, una volta sola', async () => {
      const e = await azienda('Annulli SRL')
      const pe = await apriPeriodo(e)
      const fir = await creaFir(e, { trasportatore: e.partitaIva, periodoId: pe.id })
      await chiudiPeriodo(e)
      await elenco.execute({ tenantId: e.tenantId, periodoId: pe.id })
      expect((await voci(e, pe.id)).map(v => v.tipo)).toEqual(['COPIA_CARTACEA'])
      expect(await repo.periodiConAnnulliSenzaVoce(e.tenantId)).toEqual([])
      await owner.$executeRaw`UPDATE firs SET status = 'CANCELLED'::fir_status WHERE id = ${fir}::uuid`
      expect(await repo.periodiConAnnulliSenzaVoce(e.tenantId)).toEqual([pe.id])
      const esiti = await elenco.ricostruisciPerAnnulliMancanti(e.tenantId)
      expect(esiti).toHaveLength(1)
      expect((await voci(e, pe.id)).map(v => v.tipo).sort()).toEqual([
        'COPIA_CARTACEA',
        'NUMERO_DA_ANNULLARE',
      ])
      expect(await repo.periodiConAnnulliSenzaVoce(e.tenantId)).toEqual([])
      expect(await elenco.ricostruisciPerAnnulliMancanti(e.tenantId)).toEqual([])
    })

    it('I4: la voce del registro assorbita da quella aperta del periodo precedente ne abbassa la scadenza', async () => {
      const d = await azienda('Registro LEAST SRL')
      await apriPeriodo(d)
      await movimento(d, '2026-11-20T09:00:00Z', 'DA_TRASMETTERE')
      const p1 = await chiudiPeriodo(d)
      await elenco.execute({ tenantId: d.tenantId, periodoId: p1.id })
      const v1 = (await voci(d)).find(v => v.tipo === 'TRASMISSIONE_REGISTRO')!
      expect(v1.scadenza?.toISOString().slice(0, 10)).toBe('2026-12-31')
      await apriPeriodo(d)
      await movimento(d, '2026-10-05T09:00:00Z', 'DA_TRASMETTERE')
      const p2 = await chiudiPeriodo(d)
      const esito = await elenco.execute({ tenantId: d.tenantId, periodoId: p2.id })
      expect(esito.nate).toBe(0)
      const registro = (await voci(d)).filter(v => v.tipo === 'TRASMISSIONE_REGISTRO')
      expect(registro).toHaveLength(1)
      expect(registro[0].scadenza?.toISOString().slice(0, 10)).toBe('2026-11-30')
    })

    it('I7: non-dovuta scrive il motivo nello stesso UPDATE e la lettura lo restituisce', async () => {
      const f = await azienda('Motivo SRL')
      const pf = await apriPeriodo(f)
      await chiudiPeriodo(f)
      const v = await owner.rentriRiallineamento.create({
        data: {
          tenantId: f.tenantId,
          periodoId: pf.id,
          tipo: 'OPERAZIONE_SOSPESA',
          oggettoTipo: 'FIR',
          oggettoId: randomUUID(),
        },
      })
      const chiusa = await nonDovuta.execute({
        tenantId: f.tenantId,
        userId: f.adminId,
        voceId: v.id,
        motivo: ' fatto dal portale ',
      })
      expect(chiusa.motivoChiusura).toBe('fatto dal portale')
      expect((await leggi.execute(f.tenantId, pf.id)).voci[0].motivoChiusura).toBe(
        'fatto dal portale'
      )
    })
  })

  describe('avvisi a 2 giorni dalla scadenza', () => {
    it('una volta sola per ADMIN e voce; niente per voci lontane, chiuse o di aziende senza il modulo', async () => {
      const x = await azienda('Scadenze X SRL')
      const y = await azienda('Scadenze Y SRL (senza modulo)')
      const px = await apriPeriodo(x)
      const py = await apriPeriodo(y)
      const oggi = new Date()
      const giorno = (n: number) =>
        new Date(Date.UTC(oggi.getUTCFullYear(), oggi.getUTCMonth(), oggi.getUTCDate() + n))
      const crea = (az: Az, periodoId: string, scadenza: Date | null, stato?: 'FATTA') =>
        owner.rentriRiallineamento.create({
          data: {
            tenantId: az.tenantId,
            periodoId,
            tipo: 'COPIA_CARTACEA',
            oggettoTipo: 'FIR',
            oggettoId: randomUUID(),
            scadenza,
            ...(stato ? {} : {}),
          },
        })
      const vicina = await crea(x, px.id, giorno(2))
      await crea(x, px.id, giorno(10)) // lontana
      const chiusa = await crea(x, px.id, giorno(1))
      await owner.rentriRiallineamento.update({
        where: { id: chiusa.id },
        data: { stato: 'FATTA' },
      })
      await crea(x, px.id, null) // senza scadenza
      await crea(y, py.id, giorno(1))
      moduli.tenantConModulo.mockImplementation(
        async (ids: string[]) => new Set(ids.filter(i => i !== y.tenantId))
      )

      const create = await avvisi.avvisaScadenze(oggi)
      const righe = await owner.notification.findMany({
        where: { tenantId: x.tenantId, type: 'RENTRI_CONTINUITA_RIALLINEAMENTO' },
      })
      expect(create).toBeGreaterThanOrEqual(1)
      expect(righe).toHaveLength(1)
      expect(righe[0]).toMatchObject({
        userId: x.adminId,
        relatedEntityId: vicina.id,
        relatedEntityType: 'RentriRiallineamento',
      })
      expect(righe[0].message).toMatch(/indicativo/)
      expect(await owner.notification.count({ where: { tenantId: y.tenantId } })).toBe(0)

      // Seconda esecuzione e perfino il giorno dopo: gia' avvisati, nessun duplicato.
      await avvisi.avvisaScadenze(oggi)
      await avvisi.avvisaScadenze(new Date(oggi.getTime() + MS_GIORNO))
      const dopo = await owner.notification.findMany({
        where: {
          tenantId: x.tenantId,
          type: 'RENTRI_CONTINUITA_RIALLINEAMENTO',
          relatedEntityId: vicina.id,
        },
      })
      expect(dopo).toHaveLength(1)
    })
  })
})
