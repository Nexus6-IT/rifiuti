/**
 * FIR in modalita' IBRIDA con una sola proposta di legame (SYNCED, `rentri_numero_fir` NULL,
 * `rentri_numero_fir_proposto` valorizzato) contro un Postgres reale, come `wasteflow_app`.
 * Lo stato lo scrive `proporreLegameRENTRI`: deve potersi rileggere (dettaglio, lista, batch) e
 * confermare, senza che il numero PROPOSTO diventi un numero confermato.
 *
 * Eseguire con `npm run test:postgres`.
 */
import { PrismaClient } from '@prisma/client'
import { urlComeRuolo } from '../database/client-come-ruolo'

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
import { PrismaService, creaPrismaServiceApplicativo } from './prisma.service'
import { PrismaSistemaService } from './prisma-sistema.service'
import { FIRPrismaRepository } from './fir-prisma.repository'
import { FIR } from '../../domain/fir/aggregates/fir.aggregate'
import { ConfermaLegameRENTRIUseCase } from '../../application/rentri/conferma-legame-rentri.use-case'
import { FirModificatoNelFrattempoError } from '../../core/domain/errors'
import { segnalaErroreJob } from '../../core/monitoring/segnala-errore-job'
import { cancellaAziendeDiProva } from '../../test-support/cancella-azienda-di-prova'

jest.mock('../../core/monitoring/segnala-errore-job', () => ({ segnalaErroreJob: jest.fn() }))

describe('FIR IBRIDA SYNCED con sola proposta (Postgres reale, ruolo wasteflow_app)', () => {
  const owner = new PrismaClient({ datasourceUrl: urlProprietario })
  let app: PrismaService
  let sistema: PrismaSistemaService
  let repo: FIRPrismaRepository
  let tenantId = ''
  let userId = ''
  const sfx = Date.now().toString().slice(-8)
  const NUMERO = `FIR-PROP-${sfx}`

  const nelTenant = <T>(fn: () => Promise<T>): Promise<T> =>
    TenantContext.run({ tenantId }, async () => await fn())

  beforeAll(async () => {
    app = creaPrismaServiceApplicativo()
    await app.onModuleInit()
    sistema = new PrismaSistemaService()
    repo = new FIRPrismaRepository(app, sistema)
    tenantId = (
      await owner.tenant.create({
        data: { partitaIva: `FP${sfx}`.slice(0, 11), ragioneSociale: `Proposta FIR ${sfx}` },
      })
    ).id
    userId = (
      await owner.user.create({
        data: {
          tenantId,
          keycloakId: `kc-fir-proposta-${sfx}`,
          fiscalCode: 'RSSMRA80A01H501U',
          firstName: 'Mario',
          lastName: 'Rossi',
          email: `fir-proposta-${sfx}@example.it`,
          role: 'ADMIN',
        },
      })
    ).id
  })

  afterAll(async () => {
    if (tenantId) {
      await owner.fIR.deleteMany({ where: { tenantId } })
      await owner.user.deleteMany({ where: { tenantId } })
      await cancellaAziendeDiProva(owner, tenantId)
    }
    await Promise.all([owner.$disconnect(), app.onModuleDestroy(), sistema.onModuleDestroy()])
  })

  const bozza = () =>
    FIR.create({
      produttoreId: '11111111-1111-4111-8111-111111111111',
      rifiuto: { cerCode: '150101', quantita: 100 },
      trasportatoreId: '22222222-2222-4222-8222-222222222222',
      destinatarioId: '33333333-3333-4333-8333-333333333333',
      tenantId,
      creatoDaUserId: userId,
    })

  /** FIR salvato e portato nello stato che scrive la modalita' IBRIDA (solo proposta). */
  async function firConProposta(numero: string = NUMERO): Promise<string> {
    const fir = bozza()
    await nelTenant(() => repo.save(fir))
    await owner.fIR.update({
      where: { id: fir.id },
      data: {
        rentriSyncStatus: 'SYNCED',
        rentriSyncedAt: new Date(),
        rentriNumeroFir: null,
        rentriNumeroFirProposto: numero,
      },
    })
    return fir.id
  }

  /** Numero proposto e versione come l'utente li ha sullo schermo (letti dalla riga). */
  async function vistoDa(id: string): Promise<{ numeroFirProposto: string; versione: number }> {
    const r = await owner.fIR.findUniqueOrThrow({
      where: { id },
      select: { rentriNumeroFirProposto: true, versione: true },
    })
    return { numeroFirProposto: r.rentriNumeroFirProposto as string, versione: r.versione }
  }

  it('findById ricostruisce il FIR: numero solo proposto, non confermato', async () => {
    const id = await firConProposta()
    const fir = (await nelTenant(() => repo.findById(id)))!
    expect(fir.rentriNumeroFirProposto).toBe(NUMERO)
    expect(fir.rentriNumeroFir).toBeNull()
    expect(fir.rentriSyncStatus.getStatus()).toBe('SYNCED')
  })

  it('la lista dell azienda non fallisce per un solo FIR in proposta, e findByIds neppure', async () => {
    const id = await firConProposta()
    const normale = bozza()
    await nelTenant(() => repo.save(normale))

    const lista = await nelTenant(() => repo.findByTenant(tenantId))
    expect(lista.map(f => f.id)).toEqual(expect.arrayContaining([id, normale.id]))

    const perId = await nelTenant(() => repo.findByIds([id, normale.id], tenantId))
    expect(perId).toHaveLength(2)
  })

  it('la conferma del legame funziona e porta il numero a confermato', async () => {
    const id = await firConProposta()
    const logger = { setContext: jest.fn(), info: jest.fn(), warn: jest.fn() } as any
    const uc = new ConfermaLegameRENTRIUseCase(repo, logger)

    const esito = await nelTenant(async () => uc.execute(id, tenantId, await vistoDa(id)))
    expect(esito.numeroFir).toBe(NUMERO)

    const r = await owner.fIR.findUniqueOrThrow({ where: { id } })
    expect(r.rentriNumeroFir).toBe(NUMERO)
    expect(r.rentriNumeroFirProposto).toBeNull()
    const ricaricato = (await nelTenant(() => repo.findById(id)))!
    expect(ricaricato.rentriNumeroFir).toBe(NUMERO)
  })

  it('conferma con versione cambiata: FirModificatoNelFrattempoError e il FIR resta in proposta', async () => {
    // Numero dedicato: `rentri_numero_fir` e' unico e il test della conferma riuscita usa NUMERO.
    const numero = `${NUMERO}-VC`
    const id = await firConProposta(numero)
    const visto = await vistoDa(id)
    const logger = { setContext: jest.fn(), info: jest.fn(), warn: jest.fn() } as any
    const uc = new ConfermaLegameRENTRIUseCase(repo, logger)
    // Un'altra operazione scrive la riga (e ne incrementa la versione) fra la lettura e il save della conferma.
    const originale = repo.findById.bind(repo)
    jest.spyOn(repo, 'findById').mockImplementationOnce(async (fid: string) => {
      const letto = await originale(fid)
      await owner.fIR.update({ where: { id: fid }, data: { versione: { increment: 1 } } })
      return letto
    })

    await expect(nelTenant(() => uc.execute(id, tenantId, visto))).rejects.toBeInstanceOf(
      FirModificatoNelFrattempoError
    )
    const r = await owner.fIR.findUniqueOrThrow({ where: { id } })
    expect(r.rentriNumeroFir).toBeNull()
    expect(r.rentriNumeroFirProposto).toBe(numero)
  })

  it('FIR salvato dal repository dopo la visualizzazione (versione v+1, stesso numero): 409 e nessuna conferma scritta', async () => {
    const numero = `${NUMERO}-SV`
    const id = await firConProposta(numero)
    // L'utente vede versione v e numero proposto.
    const visto = await vistoDa(id)
    // Un'altra operazione rilegge il FIR e lo salva dal repository: la versione sale, il numero resta.
    const altro = (await nelTenant(() => repo.findById(id)))!
    await nelTenant(() => repo.save(altro))
    const dopo = await vistoDa(id)
    expect(dopo.versione).toBeGreaterThan(visto.versione)
    expect(dopo.numeroFirProposto).toBe(visto.numeroFirProposto)
    const logger = { setContext: jest.fn(), info: jest.fn(), warn: jest.fn() } as any
    const uc = new ConfermaLegameRENTRIUseCase(repo, logger)

    // Click dell'utente con il vecchio `visto`.
    await expect(nelTenant(() => uc.execute(id, tenantId, visto))).rejects.toBeInstanceOf(
      FirModificatoNelFrattempoError
    )

    const r = await owner.fIR.findUniqueOrThrow({ where: { id } })
    expect(r.rentriNumeroFir).toBeNull()
    expect(r.rentriNumeroFirProposto).toBe(numero)
    expect(r.versione).toBe(dopo.versione)
    // Il motivo e' la versione, non il numero (che e' rimasto uguale): lo dice il warn del caso d'uso.
    expect(logger.warn).toHaveBeenCalledTimes(1)
    expect(logger.warn).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ firId: id, tenantId, motivo: 'VERSIONE_DIVERSA' })
    )
  })

  it('proposta cambiata fra visualizzazione e conferma: 409, il FIR resta in proposta con il numero nuovo', async () => {
    const numeroVisto = `${NUMERO}-A`
    const numeroNuovo = `${NUMERO}-B`
    const id = await firConProposta(numeroVisto)
    const visto = await vistoDa(id)
    // Un'altra operazione sostituisce la proposta senza toccare la versione: la sola versione non basta
    // a vederlo, lo vede solo il confronto del numero che l'utente aveva sullo schermo.
    await owner.fIR.update({ where: { id }, data: { rentriNumeroFirProposto: numeroNuovo } })
    const logger = { setContext: jest.fn(), info: jest.fn(), warn: jest.fn() } as any
    const uc = new ConfermaLegameRENTRIUseCase(repo, logger)

    await expect(nelTenant(() => uc.execute(id, tenantId, visto))).rejects.toBeInstanceOf(
      FirModificatoNelFrattempoError
    )

    const r = await owner.fIR.findUniqueOrThrow({ where: { id } })
    expect(r.rentriNumeroFir).toBeNull()
    expect(r.rentriNumeroFirProposto).toBe(numeroNuovo)
  })

  it('due conferme concorrenti dello stesso FIR: una riesce, l altra 409, numero scritto una volta', async () => {
    // Numero proprio: `rentri_numero_fir` e' unico e i test sopra ne confermano altri con NUMERO.
    const numero = `${NUMERO}-CC`
    const id = await firConProposta(numero)
    const visto = await vistoDa(id)
    const logger = { setContext: jest.fn(), info: jest.fn(), warn: jest.fn() } as any
    const uc = new ConfermaLegameRENTRIUseCase(repo, logger)

    const esiti = await Promise.allSettled([
      nelTenant(() => uc.execute(id, tenantId, visto)),
      nelTenant(() => uc.execute(id, tenantId, visto)),
    ])
    const riuscite = esiti.filter(e => e.status === 'fulfilled')
    const fallite = esiti.filter((e): e is PromiseRejectedResult => e.status === 'rejected')
    expect(riuscite).toHaveLength(1)
    expect(fallite).toHaveLength(1)
    // 409 (versione cambiata) oppure, se la seconda legge dopo il commit, nessuna proposta da confermare:
    // in nessun caso una seconda scrittura.
    expect(
      fallite[0].reason instanceof FirModificatoNelFrattempoError ||
        /NO_PENDING_RENTRI_LINK/.test(String((fallite[0].reason as Error).message))
    ).toBe(true)

    const r = await owner.fIR.findUniqueOrThrow({ where: { id } })
    expect(r.rentriNumeroFir).toBe(numero)
    expect(r.rentriNumeroFirProposto).toBeNull()
  })

  it('il rifiuto della proposta riporta il FIR a PENDING e si rilegge', async () => {
    const id = await firConProposta()
    const fir = (await nelTenant(() => repo.findById(id)))!
    fir.rifiutaLegameRENTRI()
    await nelTenant(() => repo.save(fir))
    const r = (await nelTenant(() => repo.findById(id)))!
    expect(r.rentriSyncStatus.getStatus()).toBe('PENDING')
    expect(r.rentriNumeroFirProposto).toBeNull()
  })

  it('round-trip dal dominio: proposta, save, rilettura e nuovo save non scrivono il proposto come confermato', async () => {
    const fir = bozza()
    fir.emetti('2026/FIR-PROP-' + sfx, {
      firmatario: 'Mario Rossi',
      timestamp: new Date(),
      certificato: 'x',
      userId,
    } as never)
    fir.avviaTentativoRentri(new Date())
    fir.proporreLegameRENTRI(NUMERO)
    await nelTenant(() => repo.save(fir))

    const riletto = (await nelTenant(() => repo.findById(fir.id)))!
    await nelTenant(() => repo.save(riletto))

    const r = await owner.fIR.findUniqueOrThrow({ where: { id: fir.id } })
    expect(r.rentriNumeroFir).toBeNull()
    expect(r.rentriNumeroFirProposto).toBe(NUMERO)
    expect(r.rentriSyncStatus).toBe('SYNCED')
  })

  describe('FIR SYNCED senza alcun numero (riga malformata)', () => {
    let rottoId = ''
    beforeEach(async () => {
      jest.mocked(segnalaErroreJob).mockClear()
      rottoId = await firConProposta()
      await owner.fIR.update({ where: { id: rottoId }, data: { rentriNumeroFirProposto: null } })
    })

    it('findById e le liste (default) falliscono in modo esplicito: niente omissioni silenziose', async () => {
      await expect(nelTenant(() => repo.findById(rottoId))).rejects.toThrow(/protocol number/)
      await expect(nelTenant(() => repo.findByTenant(tenantId))).rejects.toThrow(/protocol number/)
      await expect(nelTenant(() => repo.findByIds([rottoId], tenantId))).rejects.toThrow(
        /protocol number/
      )
    })

    it("con onNonLeggibile la riga e' saltata, notificata e segnalata a Bugsink", async () => {
      const buono = bozza()
      await nelTenant(() => repo.save(buono))
      const visti: string[] = []

      const lista = await nelTenant(() =>
        repo.findByTenant(tenantId, undefined, { onNonLeggibile: id => visti.push(id) })
      )
      expect(lista.find(f => f.id === rottoId)).toBeUndefined()
      expect(lista.find(f => f.id === buono.id)).toBeDefined()
      // Altre righe malformate create dai test precedenti sullo stesso tenant restano segnalate.
      expect(visti).toContain(rottoId)
      expect(segnalaErroreJob).toHaveBeenCalledWith(
        'fir-non-ricostruibile',
        expect.any(Error),
        expect.objectContaining({ firId: rottoId, tenantId })
      )

      const perId: string[] = []
      const batch = await nelTenant(() =>
        repo.findByIds([rottoId, buono.id], tenantId, { onNonLeggibile: id => perId.push(id) })
      )
      expect(batch.map(f => f.id)).toEqual([buono.id])
      expect(perId).toEqual([rottoId])
    })
  })
})
