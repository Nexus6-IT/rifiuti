/**
 * Continuita' RENTRI per azienda (K6) su Postgres reale, collegato COME `wasteflow_app` (RLS ENABLE+FORCE) e dentro il
 * `TenantContext`: apertura e chiusura dei periodi con l'audit nella stessa transaction, un solo periodo aperto per
 * azienda, un'azienda non vede il periodo di un'altra, e l'emissione in continuita' (consumo obbligatorio dalla scorta,
 * periodo scritto sul FIR con la transizione di stato). Il proprietario prepara le aziende e legge i risultati.
 *
 * Eseguire con `npm run test:postgres` (o jest con `jest.postgres.config.js`).
 */
import { PrismaClient } from '@prisma/client'
import { urlComeRuolo } from '../../../infrastructure/database/client-come-ruolo'
import { eDatabaseDiTestLocale } from '../../../test-support/database-di-test'

const urlProprietario =
  process.env.DATABASE_URL ??
  'postgresql://wasteflow:wasteflow_ci@127.0.0.1:55841/wasteflow_ci?schema=public'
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

import { TenantContext } from '../../../core/context/tenant-context'
import {
  PrismaService,
  creaPrismaServiceApplicativo,
} from '../../../infrastructure/persistence/prisma.service'
import { PrismaSistemaService } from '../../../infrastructure/persistence/prisma-sistema.service'
import { FIRPrismaRepository } from '../../../infrastructure/persistence/fir-prisma.repository'
import { FIR, FirmaDigitale } from '../../../domain/fir/aggregates/fir.aggregate'
import { eScortaRentriVuota } from '../../../domain/rentri/scorta-rentri-vuota'
import { partitaIvaUnica } from '../../../test-support/anagrafiche-di-test'
import { cancellaAziendeDiProva } from '../../../test-support/cancella-azienda-di-prova'
import { AttivaContinuitaUseCase } from './attiva-continuita.use-case'
import { ContinuitaAttivaService } from './continuita-attiva.service'
import {
  ContinuitaCambiataError,
  ContinuitaGiaAttivaError,
  ContinuitaNonAttivaError,
} from './continuita-errori'
import { DisattivaContinuitaUseCase } from './disattiva-continuita.use-case'
import { PeriodiContinuitaRepository } from './periodi-continuita.repository'
import { StatoEnteSconosciuto } from './stato-ente-lettore.port'

describe('Continuita RENTRI per azienda (Postgres reale, ruolo wasteflow_app)', () => {
  const owner = new PrismaClient({ datasourceUrl: urlProprietario })
  let app: PrismaService
  let sistema: PrismaSistemaService
  let periodi: PeriodiContinuitaRepository
  let firRepo: FIRPrismaRepository
  let tenantA: string
  let tenantB: string
  let userA: string
  let userB: string
  let anno = 2200
  const SEDE = 'SITO-K6'
  const REG_P = '11111111-1111-4111-8111-111111111111'
  const REG_T = '22222222-2222-4222-8222-222222222222'
  const REG_D = '33333333-3333-4333-8333-333333333333'
  const STATO = { FORMULARI: 'NON_DISPONIBILE', CA_RENTRI: 'OPERATIVO' }

  const come = <R>(tenantId: string, fn: () => Promise<R>) =>
    TenantContext.run({ tenantId }, async () => await fn())

  async function creaAzienda(nome: string): Promise<{ tenantId: string; userId: string }> {
    const t = await owner.tenant.create({
      data: { partitaIva: partitaIvaUnica(), ragioneSociale: nome, country: 'IT' },
    })
    const k = `${Date.now()}-${Math.round(Math.random() * 1e6)}`
    const u = await owner.user.create({
      data: {
        tenantId: t.id,
        keycloakId: `keycloak-k6-${k}`,
        fiscalCode: 'RSSMRA80A01H501U',
        firstName: 'Mario',
        lastName: 'Rossi',
        email: `k6-${k}@example.com`,
        role: 'ADMIN',
      },
    })
    return { tenantId: t.id, userId: u.id }
  }

  beforeAll(async () => {
    expect(eDatabaseDiTestLocale(urlProprietario)).toBe(true)
    app = creaPrismaServiceApplicativo()
    await app.onModuleInit()
    sistema = new PrismaSistemaService()
    periodi = new PeriodiContinuitaRepository(app)
    firRepo = new FIRPrismaRepository(app, sistema)
    const [r] = await app.$queryRaw<{ u: string }[]>`SELECT current_user AS u`
    expect(r.u).toBe('wasteflow_app')
    ;({ tenantId: tenantA, userId: userA } = await creaAzienda('Continuita A SRL'))
    ;({ tenantId: tenantB, userId: userB } = await creaAzienda('Continuita B SRL'))
  })

  afterAll(async () => {
    for (const t of [tenantA, tenantB]) {
      if (!t) continue
      await owner.fIR.deleteMany({ where: { tenantId: t } })
      await owner.rentriNumeroVidimato.deleteMany({ where: { tenantId: t } })
      await owner.activityLog.deleteMany({ where: { tenantId: t } })
      await owner.rentriContinuitaPeriodo.deleteMany({ where: { tenantId: t } })
      await owner.user.deleteMany({ where: { tenantId: t } })
      await cancellaAziendeDiProva(owner, t)
    }
    await owner.$disconnect()
    await app?.$disconnect()
    await sistema?.$disconnect()
  })

  afterEach(async () => {
    await owner.fIR.deleteMany({ where: { tenantId: { in: [tenantA, tenantB] } } })
    await owner.rentriNumeroVidimato.deleteMany({ where: { tenantId: { in: [tenantA, tenantB] } } })
    await owner.activityLog.deleteMany({ where: { tenantId: { in: [tenantA, tenantB] } } })
    await owner.rentriContinuitaPeriodo.deleteMany({
      where: { tenantId: { in: [tenantA, tenantB] } },
    })
  })

  describe('periodi', () => {
    it('apri: il periodo e aperto, porta motivo e stato dell ente, e scrive l audit', async () => {
      const p = await periodi.apri(tenantA, {
        apertoDa: userA,
        motivo: 'Ente giu',
        statoEnte: STATO,
      })
      expect(p).toMatchObject({
        tenantId: tenantA,
        apertoDa: userA,
        motivoApertura: 'Ente giu',
        statoEnteAllApertura: STATO,
        chiusoIl: null,
      })
      expect((await periodi.trovaAperto(tenantA))?.id).toBe(p.id)

      const audit = await owner.activityLog.findMany({
        where: { tenantId: tenantA, action: 'RENTRI_CONTINUITA_ATTIVATA' },
      })
      expect(audit).toHaveLength(1)
      expect(audit[0].userId).toBe(userA)
      expect(audit[0].metadata).toMatchObject({ periodoId: p.id, motivo: 'Ente giu' })
    })

    it('un secondo periodo aperto per la stessa azienda e rifiutato, senza audit in piu', async () => {
      await periodi.apri(tenantA, { apertoDa: userA, motivo: 'uno', statoEnte: STATO })
      await expect(
        periodi.apri(tenantA, { apertoDa: userA, motivo: 'due', statoEnte: STATO })
      ).rejects.toBeInstanceOf(ContinuitaGiaAttivaError)
      expect(
        await owner.activityLog.count({
          where: { tenantId: tenantA, action: 'RENTRI_CONTINUITA_ATTIVATA' },
        })
      ).toBe(1)
      expect(await owner.rentriContinuitaPeriodo.count({ where: { tenantId: tenantA } })).toBe(1)
    })

    it('chiudi: periodo chiuso con motivo, audit scritto, nessun periodo aperto', async () => {
      const aperto = await periodi.apri(tenantA, { apertoDa: userA, motivo: 'x', statoEnte: STATO })
      const chiuso = await periodi.chiudi(tenantA, { chiusoDa: userA, motivo: 'Ente tornato' })
      expect(chiuso.id).toBe(aperto.id)
      expect(chiuso.chiusoIl).toBeInstanceOf(Date)
      expect(chiuso.chiusoIl!.getTime()).toBeGreaterThanOrEqual(chiuso.apertoIl.getTime())
      expect(chiuso).toMatchObject({ chiusoDa: userA, motivoChiusura: 'Ente tornato' })
      expect(await periodi.trovaAperto(tenantA)).toBeNull()
      expect(
        await owner.activityLog.count({
          where: { tenantId: tenantA, action: 'RENTRI_CONTINUITA_DISATTIVATA' },
        })
      ).toBe(1)
    })

    it('chiudere senza periodo aperto: errore, e due chiusure insieme ne riescono una sola', async () => {
      await expect(
        periodi.chiudi(tenantA, { chiusoDa: userA, motivo: null })
      ).rejects.toBeInstanceOf(ContinuitaNonAttivaError)
      await periodi.apri(tenantA, { apertoDa: userA, motivo: 'x', statoEnte: STATO })
      const esiti = await Promise.allSettled([
        periodi.chiudi(tenantA, { chiusoDa: userA, motivo: null }),
        periodi.chiudi(tenantA, { chiusoDa: userA, motivo: null }),
      ])
      expect(esiti.filter(e => e.status === 'fulfilled')).toHaveLength(1)
      expect(esiti.filter(e => e.status === 'rejected')).toHaveLength(1)
    })

    it('dopo la chiusura si puo riaprire; elenca li da dal piu recente', async () => {
      await periodi.apri(tenantA, { apertoDa: userA, motivo: 'primo', statoEnte: STATO })
      await periodi.chiudi(tenantA, { chiusoDa: userA, motivo: null })
      await periodi.apri(tenantA, { apertoDa: userA, motivo: 'secondo', statoEnte: STATO })
      const elenco = await periodi.elenca(tenantA)
      expect(elenco.map(p => p.motivoApertura)).toEqual(['secondo', 'primo'])
      expect(elenco[0].chiusoIl).toBeNull()
    })

    it('RLS: un azienda non vede, non chiude e non blocca il periodo di un altra', async () => {
      const pa = await periodi.apri(tenantA, { apertoDa: userA, motivo: 'A', statoEnte: STATO })
      expect(await periodi.trovaAperto(tenantB)).toBeNull()
      expect(await periodi.elenca(tenantB)).toEqual([])
      await expect(
        periodi.chiudi(tenantB, { chiusoDa: userB, motivo: null })
      ).rejects.toBeInstanceOf(ContinuitaNonAttivaError)
      // B apre il proprio periodo mentre quello di A e aperto: due aziende, due periodi.
      const pb = await periodi.apri(tenantB, { apertoDa: userB, motivo: 'B', statoEnte: STATO })
      expect(pb.id).not.toBe(pa.id)
      expect((await periodi.trovaAperto(tenantA))?.id).toBe(pa.id)
      expect((await periodi.trovaAperto(tenantB))?.id).toBe(pb.id)
      // Senza contesto azienda, direttamente sul client dell'applicazione: nessuna riga.
      expect(await app.rentriContinuitaPeriodo.count()).toBe(0)
      // Dentro il contesto di B, la lettura grezza non vede la riga di A.
      const righe = await come(tenantB, () => app.rentriContinuitaPeriodo.findMany())
      expect(righe.map(r => r.id)).toEqual([pb.id])
    })

    it('attiva/disattiva con il servizio reale: la cache segue i cambi subito', async () => {
      const servizio = new ContinuitaAttivaService(periodi)
      const attiva = new AttivaContinuitaUseCase(periodi, new StatoEnteSconosciuto(), servizio)
      const disattiva = new DisattivaContinuitaUseCase(periodi, servizio, {
        execute: jest.fn().mockResolvedValue({ nate: 0 }),
      } as never)
      expect(await servizio.perTenant(tenantA)).toBeNull()
      await attiva.execute({ tenantId: tenantA, userId: userA, motivo: 'Comunicazione ufficiale' })
      expect(await servizio.perTenant(tenantA)).not.toBeNull()
      await expect(
        attiva.execute({ tenantId: tenantA, userId: userA, motivo: 'ancora' })
      ).rejects.toMatchObject({
        response: expect.objectContaining({ error: 'CONTINUITA_GIA_ATTIVA' }),
      })
      await disattiva.execute({ tenantId: tenantA, userId: userA })
      expect(await servizio.perTenant(tenantA)).toBeNull()
      expect(await servizio.perTenant(tenantB)).toBeNull()
    })
  })

  describe('emissione in continuita', () => {
    const firma = (userId: string): FirmaDigitale => ({
      firmatario: 'Mario Rossi',
      timestamp: new Date(),
      certificato: 'x',
      userId,
    })

    const bozza = (tenantId: string, userId: string): Promise<FIR> =>
      come(tenantId, async () => {
        const fir = FIR.create({
          produttoreId: REG_P,
          rifiuto: { cerCode: '150101', quantita: 100 },
          trasportatoreId: REG_T,
          destinatarioId: REG_D,
          tenantId,
          creatoDaUserId: userId,
        })
        await firRepo.save(fir)
        return fir
      })

    const emetti = (
      tenantId: string,
      userId: string,
      fir: FIR,
      numeroVidimato: { numIscrSito: string; obbligatorio?: boolean; continuitaPeriodoId?: string }
    ) =>
      come(tenantId, () =>
        firRepo.emettiConNumerazione(fir, anno++, n => fir.emetti(n, firma(userId)), {
          numeroVidimato,
        })
      )

    async function scorta(tenantId: string, n: number) {
      for (let progressivo = 1; progressivo <= n; progressivo++) {
        await owner.rentriNumeroVidimato.create({
          data: {
            tenantId,
            numIscrSito: SEDE,
            codiceBlocco: 'BLOCCO-K6',
            progressivo,
            numeroFir: `BCDFG ${String(progressivo).padStart(6, '0')} K`,
            qrCodeBytes: Buffer.from('qr').toString('base64'),
            stato: 'DISPONIBILE',
            dataVidimazione: new Date(),
          },
        })
      }
    }

    const periodoDelFir = async (firId: string) =>
      (await owner.fIR.findUnique({ where: { id: firId } }))?.continuitaPeriodoId ?? null

    it('consuma un numero (obbligatorio) e scrive il periodo sul FIR con la transizione di stato', async () => {
      await scorta(tenantA, 2)
      const p = await periodi.apri(tenantA, { apertoDa: userA, motivo: 'x', statoEnte: STATO })
      const f = await bozza(tenantA, userA)
      await emetti(tenantA, userA, f, {
        numIscrSito: SEDE,
        obbligatorio: true,
        continuitaPeriodoId: p.id,
      })
      expect(await periodoDelFir(f.id)).toBe(p.id)
      expect((await owner.fIR.findUnique({ where: { id: f.id } }))?.status).not.toBe('DRAFT')
      const usato = await owner.rentriNumeroVidimato.findFirst({
        where: { tenantId: tenantA, stato: 'USATO' },
      })
      expect(usato?.firId).toBe(f.id)
    })

    it('scorta vuota in continuita: SCORTA_RENTRI_VUOTA, FIR ancora bozza e senza periodo', async () => {
      const p = await periodi.apri(tenantA, { apertoDa: userA, motivo: 'x', statoEnte: STATO })
      const f = await bozza(tenantA, userA)
      const errore = await emetti(tenantA, userA, f, {
        numIscrSito: SEDE,
        obbligatorio: true,
        continuitaPeriodoId: p.id,
      }).catch(e => e)
      expect(eScortaRentriVuota(errore)).toBe(true)
      expect((await owner.fIR.findUnique({ where: { id: f.id } }))?.status).toBe('DRAFT')
      expect(await periodoDelFir(f.id)).toBeNull()
    })

    it('fuori dalla continuita il FIR non porta nessun periodo (comportamento invariato)', async () => {
      await scorta(tenantA, 1)
      const f = await bozza(tenantA, userA)
      await emetti(tenantA, userA, f, { numIscrSito: SEDE })
      expect(await periodoDelFir(f.id)).toBeNull()
    })

    it('I1: periodo gia chiuso quando l emissione parte: ContinuitaCambiataError, FIR in bozza, numero ancora disponibile', async () => {
      await scorta(tenantA, 1)
      const p = await periodi.apri(tenantA, { apertoDa: userA, motivo: 'x', statoEnte: STATO })
      await periodi.chiudi(tenantA, { chiusoDa: userA, motivo: null })
      const f = await bozza(tenantA, userA)
      const errore = await emetti(tenantA, userA, f, {
        numIscrSito: SEDE,
        obbligatorio: true,
        continuitaPeriodoId: p.id,
      }).catch(e => e)
      expect(errore).toBeInstanceOf(ContinuitaCambiataError)
      expect((await owner.fIR.findUnique({ where: { id: f.id } }))?.status).toBe('DRAFT')
      expect(await periodoDelFir(f.id)).toBeNull()
      expect(
        await owner.rentriNumeroVidimato.count({
          where: { tenantId: tenantA, stato: 'DISPONIBILE' },
        })
      ).toBe(1)
    })

    it('I1: la chiusura concorrente aspetta l emissione in corso (FOR SHARE): il FIR nasce in continuita', async () => {
      await scorta(tenantA, 1)
      const p = await periodi.apri(tenantA, { apertoDa: userA, motivo: 'x', statoEnte: STATO })
      const f = await bozza(tenantA, userA)
      let rilascia!: () => void
      const gate = new Promise<void>(r => (rilascia = r))
      let dentro!: () => void
      const dentroPronto = new Promise<void>(r => (dentro = r))

      // L'emissione passa il controllo del periodo (FOR SHARE), poi resta ferma prima di salvare, a transaction aperta.
      const originale = (firRepo as any).salvaCon.bind(firRepo)
      const spia = jest
        .spyOn(firRepo as any, 'salvaCon')
        .mockImplementation(async (...args: any[]) => {
          dentro()
          await gate
          return originale(...args)
        })
      try {
        const emissione = emetti(tenantA, userA, f, {
          numIscrSito: SEDE,
          obbligatorio: true,
          continuitaPeriodoId: p.id,
        })
        await dentroPronto
        let chiusa = false
        const chiusura = periodi
          .chiudi(tenantA, { chiusoDa: userA, motivo: null })
          .then(r => ((chiusa = true), r))
        await new Promise(r => setTimeout(r, 1500))
        expect(chiusa).toBe(false) // la chiusura aspetta l'emissione in corso
        rilascia()
        await emissione
        const chiuso = await chiusura
        expect(chiuso.chiusoIl).toBeInstanceOf(Date)
        expect(await periodoDelFir(f.id)).toBe(p.id) // nato in continuita', non digitale
      } finally {
        rilascia()
        spia.mockRestore()
      }
    })

    it('il periodo di un altra azienda non si scrive: emissione annullata, il numero resta disponibile', async () => {
      await scorta(tenantA, 1)
      const pb = await periodi.apri(tenantB, { apertoDa: userB, motivo: 'B', statoEnte: STATO })
      const f = await bozza(tenantA, userA)
      await expect(
        emetti(tenantA, userA, f, {
          numIscrSito: SEDE,
          obbligatorio: true,
          continuitaPeriodoId: pb.id,
        })
      ).rejects.toBeDefined()
      expect((await owner.fIR.findUnique({ where: { id: f.id } }))?.status).toBe('DRAFT')
      expect(
        await owner.rentriNumeroVidimato.count({
          where: { tenantId: tenantA, stato: 'DISPONIBILE' },
        })
      ).toBe(1)
    })
  })
})
