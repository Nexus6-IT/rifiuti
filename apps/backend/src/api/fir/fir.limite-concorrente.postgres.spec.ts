/**
 * Limite mensile dei FIR con richieste simultanee, contro un Postgres reale come `wasteflow_app`.
 * La barriera trattiene le creazioni DOPO il controllo preventivo e PRIMA della scrittura, cosi'
 * la corsa non dipende dai tempi. Si cancellano solo le aziende create qui, per id esatto.
 *
 * Eseguire con `npm run test:postgres` (o jest con `jest.postgres.config.js`).
 */
import { ConflictException, ForbiddenException } from '@nestjs/common'
import { Prisma, PrismaClient } from '@prisma/client'
import { urlComeRuolo } from '../../infrastructure/database/client-come-ruolo'
import { eDatabaseDiTestLocale } from '../../test-support/database-di-test'

const urlProprietario =
  process.env.DATABASE_URL ??
  'postgresql://wasteflow:wasteflow_ci@127.0.0.1:55438/wasteflow_ci?schema=public'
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

import { CreateFIRUseCase } from '../../application/fir/use-cases/create-fir.use-case'
import { GeneraFirDaRitiriService } from '../../application/ritiri/genera-fir-da-ritiri.service'
import { TenantContext } from '../../core/context/tenant-context'
import { ICERRepository } from '../../domain/cer/repositories/cer-repository.interface'
import { DestinatarioPrismaRepository } from '../../infrastructure/persistence/destinatario-prisma.repository'
import { FIRPrismaRepository } from '../../infrastructure/persistence/fir-prisma.repository'
import {
  PrismaService,
  creaPrismaServiceApplicativo,
} from '../../infrastructure/persistence/prisma.service'
import { PrismaSistemaService } from '../../infrastructure/persistence/prisma-sistema.service'
import { ProduttorePrismaRepository } from '../../infrastructure/persistence/produttore-prisma.repository'
import { RitiriRepository } from '../../infrastructure/persistence/ritiri.repository'
import { TrasportatorePrismaRepository } from '../../infrastructure/persistence/trasportatore-prisma.repository'
import { abbonamentiDiProva } from '../../test-support/abbonamenti-di-prova'
import { creaDittaConRuolo, partitaIvaUnica } from '../../test-support/anagrafiche-di-test'
import { cancellaAziendeDiProva } from '../../test-support/cancella-azienda-di-prova'
import { FIRControllerV2 } from './fir.controller.v2'

describe('Limite mensile FIR con richieste simultanee — Postgres reale', () => {
  const owner = new PrismaClient({ datasourceUrl: urlProprietario })
  let app: PrismaService
  let sistema: PrismaSistemaService
  let creaFir: CreateFIRUseCase
  let controller: FIRControllerV2
  let genera: GeneraFirDaRitiriService
  let abbonamenti: ReturnType<typeof abbonamentiDiProva>
  const tenantCreati: string[] = []

  /** Eseguito dentro ogni creazione, dopo il controllo preventivo e prima della scrittura. */
  let durante: () => Promise<void> = async () => {}
  const cerFinto = {
    exists: async () => true,
    isUtilizzabilePerNuovoFormulario: async () => {
      await durante()
      return true
    },
  } as unknown as ICERRepository

  /** Nessuno prosegue finche' non sono arrivati in `n`. */
  function barriera(n: number): () => Promise<void> {
    let arrivati = 0
    let apri!: () => void
    const aperta = new Promise<void>(r => (apri = r))
    return async () => {
      if (++arrivati === n) apri()
      await aperta
    }
  }

  async function azienda(limite: number) {
    const t = (
      await owner.tenant.create({
        data: {
          partitaIva: partitaIvaUnica(),
          ragioneSociale: 'Limite SRL',
          country: 'IT',
          firLimitPerMonth: limite,
        },
      })
    ).id
    tenantCreati.push(t)
    const sigla = partitaIvaUnica()
    const utente = (
      await owner.user.create({
        data: {
          tenantId: t,
          keycloakId: `kc-lim-${sigla}`,
          fiscalCode: `LIM${sigla}`.slice(0, 16),
          firstName: 'Prova',
          lastName: 'Limite',
          email: `lim-${sigla}@example.test`,
          role: 'ADMIN',
        },
      })
    ).id
    return {
      t,
      utente,
      produttore: await creaDittaConRuolo(owner, t, 'PRODUTTORE'),
      trasportatore: await creaDittaConRuolo(owner, t, 'TRASPORTATORE'),
      destinatario: await creaDittaConRuolo(owner, t, 'DESTINATARIO'),
    }
  }
  type Azienda = Awaited<ReturnType<typeof azienda>>

  const aMano = (a: Azienda) =>
    TenantContext.run(
      { tenantId: a.t },
      async () =>
        await controller.create(
          {
            produttoreId: a.produttore.ruoloId,
            trasportatoreId: a.trasportatore.ruoloId,
            destinatarioId: a.destinatario.ruoloId,
            rifiuto: { cerCode: '15 01 01', quantita: 10, unitaMisura: 'kg' },
            provenienza: 'SPECIALE',
            tipoTrattaPrincipale: 'TERRESTRE',
          } as never,
          { tenantId: a.t, user: { id: a.utente, tenantId: a.t } }
        )
    )

  async function creaRitiri(a: Azienda, n: number): Promise<string[]> {
    const dati = Array.from({ length: n }, (_, i) => ({
      id: crypto.randomUUID(),
      tenantId: a.t,
      dataPrevista: new Date('2026-12-01'),
      ordineGiro: i + 1,
      produttoreId: a.produttore.ruoloId,
      produttoreSedeId: a.produttore.sedeId,
      trasportatoreId: a.trasportatore.ruoloId,
      destinatarioId: a.destinatario.ruoloId,
      destinatarioSedeId: a.destinatario.sedeId,
      cerCode: '15 01 01',
      descrizione: 'Imballaggi',
      quantitaPresunta: '100.00',
      tipoOperazione: 'RECOVERY' as const,
      codiceOperazione: 'R13',
      provenienza: 'SPECIALE' as const,
      tipoTratta: 'TERRESTRE' as const,
      creatoDa: a.utente,
    }))
    await owner.ritiro.createMany({ data: dati })
    return dati.map(d => d.id)
  }

  const daRitiri = (a: Azienda, ids: string[]) => genera.genera(a.t, a.utente, ids)
  const quanti = (a: Azienda) => owner.fIR.count({ where: { tenantId: a.t } })

  function unaSolaRiesce(esiti: PromiseSettledResult<unknown>[], messaggio: string) {
    expect(esiti.map(e => e.status).sort()).toEqual(['fulfilled', 'rejected'])
    const rifiutata = esiti.find(e => e.status === 'rejected') as PromiseRejectedResult
    expect(rifiutata.reason).toBeInstanceOf(ForbiddenException)
    expect(rifiutata.reason.message).toContain(messaggio)
  }

  beforeAll(async () => {
    expect(eDatabaseDiTestLocale(urlProprietario)).toBe(true)
    app = creaPrismaServiceApplicativo()
    await app.onModuleInit()
    sistema = new PrismaSistemaService()
    creaFir = new CreateFIRUseCase(
      new FIRPrismaRepository(app, sistema),
      cerFinto,
      new ProduttorePrismaRepository(app),
      new TrasportatorePrismaRepository(app),
      new DestinatarioPrismaRepository(app)
    )
    abbonamenti = abbonamentiDiProva(app)
    const nessuno = undefined as never
    controller = new FIRControllerV2(
      creaFir,
      nessuno,
      nessuno,
      nessuno,
      nessuno,
      nessuno,
      nessuno,
      abbonamenti,
      { ruoloEffettivo: async () => 'ADMIN' } as never,
      nessuno,
      nessuno,
      nessuno,
      nessuno
    )
    genera = new GeneraFirDaRitiriService(app, new RitiriRepository(), creaFir, abbonamenti)
  })

  beforeEach(() => {
    durante = async () => {}
  })

  afterAll(async () => {
    if (tenantCreati.length > 0) {
      const where = { tenantId: { in: tenantCreati } }
      await owner.activityLog.deleteMany({ where })
      await owner.fIR.deleteMany({ where })
      await owner.ritiro.deleteMany({ where })
      await owner.produttore.deleteMany({ where })
      await owner.trasportatore.deleteMany({ where })
      await owner.destinatario.deleteMany({ where })
      await owner.sedeDitta.deleteMany({ where })
      await owner.ditta.deleteMany({ where })
      await owner.user.deleteMany({ where })
      await cancellaAziendeDiProva(owner, tenantCreati)
    }
    await Promise.all([owner.$disconnect(), app?.onModuleDestroy(), sistema?.onModuleDestroy()])
  })

  it('due creazioni a mano insieme con un solo posto: ne riesce una', async () => {
    const a = await azienda(3)
    await aMano(a)
    await aMano(a)
    durante = barriera(2)

    const esiti = await Promise.allSettled([aMano(a), aMano(a)])

    unaSolaRiesce(esiti, 'Limite mensile FIR raggiunto (3/3)')
    expect(await quanti(a)).toBe(3)
  })

  it('a mano e da ritiro insieme con un solo posto: ne riesce una', async () => {
    const a = await azienda(2)
    await aMano(a)
    const ids = await creaRitiri(a, 1)
    durante = barriera(2)

    const esiti = await Promise.allSettled([aMano(a), daRitiri(a, ids)])

    unaSolaRiesce(esiti, 'Limite mensile FIR raggiunto (2/2)')
    expect(await quanti(a)).toBe(2)
  })

  it('stesso ritiro sull’ultimo posto da due richieste: la seconda dice GIA_GENERATO', async () => {
    const a = await azienda(1)
    const ids = await creaRitiri(a, 1)
    durante = barriera(2)

    const esiti = await Promise.all([daRitiri(a, ids), daRitiri(a, ids)])

    const righe = esiti.map(e => e.righe[0])
    expect(righe.map(r => r.esito).sort()).toEqual(['CREATO', 'GIA_GENERATO'])
    expect(new Set(righe.map(r => (r as { firId: string }).firId)).size).toBe(1)
    expect(await quanti(a)).toBe(1)
  })

  it('il ritiro generato da un’altra richiesta prima del controllo del lotto: GIA_GENERATO', async () => {
    const a = await azienda(1)
    const ids = await creaRitiri(a, 1)
    const vero = abbonamenti.assertFirLimitNotReached.bind(abbonamenti)
    const spia = jest
      .spyOn(abbonamenti, 'assertFirLimitNotReached')
      .mockImplementationOnce(async (t, n) => {
        await daRitiri(a, ids)
        return vero(t, n)
      })

    const { righe } = await daRitiri(a, ids)

    spia.mockRestore()
    expect(righe).toEqual([expect.objectContaining({ esito: 'GIA_GENERATO' })])
    expect(await quanti(a)).toBe(1)
  })

  it('limite raggiunto a meta’ di una serie: la riga dice il limite, il FIR creato resta', async () => {
    const a = await azienda(2)
    const ids = await creaRitiri(a, 2)
    let chiamate = 0
    // Alla seconda riga della serie, un'altra richiesta prende l'ultimo posto.
    durante = async () => {
      if (++chiamate === 2) await aMano(a)
    }

    const { righe } = await daRitiri(a, ids)

    expect(righe[0]).toMatchObject({ esito: 'CREATO' })
    expect(righe[1]).toMatchObject({
      esito: 'ERRORE',
      codice: 'LIMITE_FIR_RAGGIUNTO',
      messaggio: expect.stringContaining('Limite mensile FIR raggiunto (2/2)'),
    })
    expect(await quanti(a)).toBe(2)
  })

  it('limite esaurito a serie iniziata: le righe restanti non ritentano, le generate restano', async () => {
    const a = await azienda(4)
    const ids = await creaRitiri(a, 4)
    const creazioni = jest.spyOn(creaFir, 'execute')
    let chiamate = 0
    // Alla seconda riga, altre richieste generano l'ultimo ritiro e riempiono il limite.
    durante = async () => {
      if (++chiamate !== 2) return
      durante = async () => {}
      await daRitiri(a, [ids[3]])
      await aMano(a)
      await aMano(a)
    }

    const { righe } = await daRitiri(a, ids)

    const tentati = creazioni.mock.calls.map(c => c[0].ritiroId)
    creazioni.mockRestore()
    expect(tentati).not.toContain(ids[2])
    expect(righe.map(r => r.ritiroId)).toEqual(ids)
    expect(righe.map(r => r.esito)).toEqual(['CREATO', 'ERRORE', 'ERRORE', 'GIA_GENERATO'])
    for (const r of righe.slice(1, 3)) {
      expect(r).toMatchObject({
        codice: 'LIMITE_FIR_RAGGIUNTO',
        messaggio: expect.stringContaining('(4/4)'),
      })
    }
    expect(await quanti(a)).toBe(4)
  })

  const pausa = (ms: number) => new Promise<void>(r => setTimeout(r, ms))

  function concorrente(esito: PromiseSettledResult<unknown>) {
    expect(esito.status).toBe('rejected')
    const motivo = (esito as PromiseRejectedResult).reason
    expect(motivo).toBeInstanceOf(ConflictException)
    expect(motivo.getResponse()).toMatchObject({ error: 'OPERAZIONE_CONCORRENTE' })
  }

  /** Un'altra transazione tiene il lock preso da `blocca` finche' non si chiama `rilascia`. */
  async function trattenuto(blocca: (tx: Prisma.TransactionClient) => Promise<unknown>) {
    let apri!: () => void
    const trattieni = new Promise<void>(r => (apri = r))
    let presa!: () => void
    const preso = new Promise<void>(r => (presa = r))
    const altrui = owner.$transaction(
      async tx => {
        await blocca(tx)
        presa()
        await trattieni
      },
      { timeout: 30_000 }
    )
    await preso
    return async () => {
      apri()
      await altrui
    }
  }

  /** L'esito, se arriva mentre il lock e' ancora trattenuto (entro i 5 s di Prisma). */
  const entro = (p: Promise<unknown>, ms: number) =>
    Promise.race([
      Promise.allSettled([p]).then(([e]) => e),
      pausa(ms).then(() => ({ status: 'in attesa' }) as const),
    ])

  it('ritiro bloccato: 409 OPERAZIONE_CONCORRENTE mentre e’ ancora bloccato, nessun FIR', async () => {
    const a = await azienda(5)
    const ids = await creaRitiri(a, 1)
    const rilascia = await trattenuto(
      tx => tx.$queryRaw`SELECT id FROM ritiri WHERE id = ${ids[0]}::uuid FOR UPDATE`
    )
    const serie = daRitiri(a, ids)
    let esito
    try {
      esito = await entro(serie, 4500)
    } finally {
      await rilascia()
      await serie.catch(() => {})
    }

    concorrente(esito as PromiseSettledResult<unknown>)
    expect(await quanti(a)).toBe(0)
  }, 30_000)

  it('lock dell’azienda trattenuto a lungo: 409 OPERAZIONE_CONCORRENTE, non un 400', async () => {
    const a = await azienda(5)
    const rilascia = await trattenuto(
      tx =>
        tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`fir_limite:${a.t}`}, 0))`
    )
    const mano = aMano(a)
    let esito
    try {
      esito = await entro(mano, 4500)
    } finally {
      await rilascia()
      await mano.catch(() => {})
    }

    concorrente(esito as PromiseSettledResult<unknown>)
    expect(await quanti(a)).toBe(0)
  }, 30_000)

  it('turno non arrivato a serie iniziata: la riga dice OPERAZIONE_CONCORRENTE', async () => {
    const a = await azienda(5)
    const ids = await creaRitiri(a, 2)
    let rilascia!: () => void
    const trattieni = new Promise<void>(r => (rilascia = r))
    let altrui: Promise<unknown> = Promise.resolve()
    let chiamate = 0
    // Alla seconda riga il lock dell'azienda e' di un'altra transazione.
    durante = async () => {
      if (++chiamate !== 2) return
      let preso!: () => void
      const lockPreso = new Promise<void>(r => (preso = r))
      altrui = owner.$transaction(
        async tx => {
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`fir_limite:${a.t}`}, 0))`
          preso()
          await trattieni
        },
        { timeout: 20_000 }
      )
      await lockPreso
    }

    let righe
    try {
      ;({ righe } = await daRitiri(a, ids))
    } finally {
      rilascia()
      await altrui
    }

    expect(righe.map(r => r.esito)).toEqual(['CREATO', 'ERRORE'])
    expect(righe[1]).toMatchObject({ codice: 'OPERAZIONE_CONCORRENTE' })
    expect(await quanti(a)).toBe(1)
  }, 30_000)

  it('il tetto di attesa resta per la scrittura e finisce con la transaction', async () => {
    const a = await azienda(5)
    const controllo = (await abbonamenti.controlloLimiteFir(a.t))!
    const leggi = async (client: Pick<Prisma.TransactionClient, '$queryRaw'>) =>
      (await client.$queryRaw<Array<{ v: string }>>`SELECT current_setting('lock_timeout') AS v`)[0]
        .v

    const [durantela, dopo] = await TenantContext.run({ tenantId: a.t }, async () => [
      await app.$transaction(async tx => {
        await controllo(tx)
        return leggi(tx)
      }),
      await leggi(app),
    ])

    expect([durantela, dopo]).toEqual(['2s', '0'])
  })

  it('il lock e’ per azienda e lo prende solo chi ha un limite', async () => {
    const limitata = await azienda(5)
    const libera = await azienda(0)
    let rilascia!: () => void
    const trattieni = new Promise<void>(r => (rilascia = r))
    let presi!: () => void
    const lockPresi = new Promise<void>(r => (presi = r))
    const altrui = owner.$transaction(
      async tx => {
        for (const a of [limitata, libera]) {
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`fir_limite:${a.t}`}, 0))`
        }
        presi()
        await trattieni
      },
      { timeout: 20_000 }
    )
    await lockPresi

    let finita = false
    const inAttesa = aMano(limitata).then(() => (finita = true))
    try {
      // Senza limite: nessun lock, quindi non aspetta quello tenuto dall'altra transazione.
      await aMano(libera)
      let bloccate = 0
      for (let i = 0; i < 100 && bloccate === 0; i++) {
        await new Promise(r => setTimeout(r, 20))
        const [r] = await owner.$queryRaw<Array<{ n: number }>>`
          SELECT count(*)::int AS n FROM pg_locks WHERE locktype = 'advisory' AND NOT granted`
        bloccate = r.n
      }
      expect(bloccate).toBe(1)
      expect(finita).toBe(false)
    } finally {
      rilascia()
      await altrui
    }
    await inAttesa
    expect(await quanti(limitata)).toBe(1)
    expect(await quanti(libera)).toBe(1)
  })
})
