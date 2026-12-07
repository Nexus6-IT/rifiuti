/**
 * Sblocco dell'invio dell'import (I9, migration `20261204160000_import_sblocco`) contro un Postgres
 * reale. La funzione `sblocca_importati` e i trigger riscritti si provano COME `wasteflow_app`
 * (RLS ENABLE+FORCE) dentro il `TenantContext`; il proprietario prepara i dati e legge cosa e'
 * successo. La pulizia cancella solo le aziende create qui, per id esatto.
 */
import { PrismaClient } from '@prisma/client'
import { urlComeRuolo } from '../../../infrastructure/database/client-come-ruolo'

const urlProprietario =
  process.env.DATABASE_URL ??
  'postgresql://wasteflow:wasteflow_ci@127.0.0.1:55528/wasteflow_ci?schema=public'
process.env.DATABASE_URL = urlComeRuolo(
  'wasteflow_app',
  process.env.DB_APP_PASSWORD ?? 'wasteflow_app_dev',
  urlProprietario
)

import { randomUUID } from 'crypto'
import { TenantContext } from '../../../core/context/tenant-context'
import {
  PrismaService,
  creaPrismaServiceApplicativo,
} from '../../../infrastructure/persistence/prisma.service'
import { cancellaAziendeDiProva } from '../../../test-support/cancella-azienda-di-prova'
import { ROLES_KEY } from '../../../auth/decorators/roles.decorator'
import { SbloccoImportController } from '../../../api/admin/sblocco-import.controller'
import {
  aziendaPerSblocco,
  AziendaSblocco,
  concludiLotto,
  creaFirImportato,
  lottoConcluso,
  movimentoPerSblocco,
  rapportoChiusoDiProva,
} from '../../../test-support/migrazione/sblocco-di-test'

const OBBLIGO_DAL = '2025-02-13'
const ID_RENTRI = 'M0000000000000000001'

describe('Sblocco dell invio dell import, schema — Postgres reale, ruolo wasteflow_app', () => {
  const owner = new PrismaClient({ datasourceUrl: urlProprietario })
  let app: PrismaService
  const tenantCreati: string[] = []

  const nelTenant = <R>(tenantId: string, fn: () => Promise<R>) =>
    TenantContext.run({ tenantId }, async () => await fn())

  async function nuova(opzioni: Parameters<typeof aziendaPerSblocco>[1] = {}) {
    const az = await aziendaPerSblocco(owner, opzioni)
    tenantCreati.push(az.tenantId)
    return az
  }

  interface Esito {
    sbloccoId: string
    giaSuRentri: number
    daTrasmettere: number
    nonTrasmissibili: number
    firSbloccati: number
    obbligoDal: string
  }

  /** Chiama la funzione come l'applicazione: client applicativo, contesto dell'azienda. */
  async function sblocca(
    az: AziendaSblocco,
    lotto: string,
    rapporto: { radiceId: string; versione: number },
    extra: { tenantId?: string } = {}
  ): Promise<Esito> {
    const righe = await nelTenant(
      az.tenantId,
      async () =>
        await app.$transaction(
          async tx =>
            await tx.$queryRaw<Array<{ r: Esito }>>`
              SELECT sblocca_importati(
                ${extra.tenantId ?? az.tenantId}::uuid, ${lotto}::uuid, ${rapporto.radiceId}::uuid,
                ${rapporto.versione}::int, ${az.utenteId}::uuid
              ) AS r`
        )
    )
    return righe[0].r
  }

  async function errore(p: Promise<unknown>): Promise<string> {
    try {
      await p
    } catch (e) {
      return String((e as Error).message)
    }
    throw new Error('attesa una violazione, non e arrivata')
  }

  const rigaDi = (movimentoId: string) =>
    owner.movimentoTrasmissioneRentri.findUniqueOrThrow({ where: { movimentoId } })

  beforeAll(async () => {
    app = creaPrismaServiceApplicativo()
    await app.onModuleInit()
  })

  afterAll(async () => {
    if (tenantCreati.length > 0) await cancellaAziendeDiProva(owner, tenantCreati)
    await app.onModuleDestroy()
    await owner.$disconnect()
  })

  describe('tabella sblocchi_import', () => {
    it('ha RLS abilitata e forzata, e il ruolo applicativo la legge ma non la scrive', async () => {
      const [r] = await owner.$queryRaw<Array<{ s: boolean; f: boolean }>>`
        SELECT relrowsecurity AS s, relforcerowsecurity AS f FROM pg_class WHERE relname = 'sblocchi_import'`
      expect([r.s, r.f]).toEqual([true, true])
      const az = await nuova()
      const lotto = await lottoConcluso(owner, az.tenantId)
      await movimentoPerSblocco(owner, az, lotto)
      await concludiLotto(owner, lotto)
      const rap = await rapportoChiusoDiProva(owner, az, [lotto])
      // L'applicazione non puo' scrivere la traccia a mano: solo la funzione la scrive.
      expect(
        await errore(
          nelTenant(
            az.tenantId,
            () =>
              app.$executeRaw`INSERT INTO sblocchi_import (tenant_id, lotto_import_id, rapporto_radice_id,
              rapporto_versione, verbale_id, verbale_sha256, sbloccato_da, obbligo_dal)
              VALUES (${az.tenantId}::uuid, ${lotto}::uuid, ${rap.radiceId}::uuid, 1, ${randomUUID()}::uuid,
                ${rap.verbaleSha256}, ${az.utenteId}::uuid, ${OBBLIGO_DAL}::date)`
          )
        )
      ).toMatch(/permission denied|permesso negato/i)
    })

    it('una riga scritta dalla funzione non si modifica ne si cancella, neppure dal proprietario', async () => {
      const az = await nuova()
      const lotto = await lottoConcluso(owner, az.tenantId)
      await movimentoPerSblocco(owner, az, lotto)
      await concludiLotto(owner, lotto)
      const rap = await rapportoChiusoDiProva(owner, az, [lotto])
      const esito = await sblocca(az, lotto, rap)
      expect(
        await errore(
          owner.$executeRaw`UPDATE sblocchi_import SET obbligo_dal = '2020-01-01' WHERE id = ${esito.sbloccoId}::uuid`
        )
      ).toMatch(/insert-only/)
      expect(
        await errore(
          owner.$executeRaw`DELETE FROM sblocchi_import WHERE id = ${esito.sbloccoId}::uuid`
        )
      ).toMatch(/non si cancella/)
    })

    it('nemmeno il proprietario aggiunge una riga di traccia senza passare dalla funzione', async () => {
      const az = await nuova()
      const lotto = await lottoConcluso(owner, az.tenantId)
      await concludiLotto(owner, lotto)
      const rap = await rapportoChiusoDiProva(owner, az, [lotto])
      expect(
        await errore(
          owner.$executeRaw`INSERT INTO sblocchi_import (tenant_id, lotto_import_id, rapporto_radice_id,
            rapporto_versione, verbale_id, verbale_sha256, sbloccato_da, obbligo_dal)
            VALUES (${az.tenantId}::uuid, ${lotto}::uuid, ${rap.radiceId}::uuid, 1, ${randomUUID()}::uuid,
              ${rap.verbaleSha256}, ${az.utenteId}::uuid, ${OBBLIGO_DAL}::date)`
        )
      ).toMatch(/solo dalla funzione/)
    })
  })

  describe('i trigger restano chiusi fuori dalla funzione', () => {
    it('da DA_RICONCILIARE non si esce senza la funzione (invariato), nemmeno dal proprietario', async () => {
      const az = await nuova()
      const lotto = await lottoConcluso(owner, az.tenantId)
      const { movimentoId } = await movimentoPerSblocco(owner, az, lotto)
      expect(
        await errore(
          owner.movimentoTrasmissioneRentri.update({
            where: { movimentoId },
            data: { stato: 'DA_TRASMETTERE', bloccatoInvio: false, motivoBlocco: null },
          })
        )
      ).toMatch(/da DA_RICONCILIARE non si esce/)
    })

    it("un flag impostato a mano dall'applicazione non apre il trigger (conta chi lo imposta)", async () => {
      const az = await nuova()
      const lotto = await lottoConcluso(owner, az.tenantId)
      const { movimentoId } = await movimentoPerSblocco(owner, az, lotto)
      const firId = await creaFirImportato(owner, az, lotto)
      const msg = await errore(
        nelTenant(
          az.tenantId,
          async () =>
            await app.$transaction(async tx => {
              await tx.$executeRaw`SELECT set_config('app.sblocco_import', ${lotto}, true)`
              await tx.movimentoTrasmissioneRentri.update({
                where: { movimentoId },
                data: { stato: 'DA_TRASMETTERE', bloccatoInvio: false, motivoBlocco: null },
              })
            })
        )
      )
      expect(msg).toMatch(/da DA_RICONCILIARE non si esce/)
      const msgFir = await errore(
        nelTenant(
          az.tenantId,
          async () =>
            await app.$transaction(async tx => {
              await tx.$executeRaw`SELECT set_config('app.sblocco_import', ${lotto}, true)`
              await tx.fIR.update({
                where: { id: firId },
                data: { bloccatoInvio: false, motivoBloccoInvio: null },
              })
            })
        )
      )
      expect(msgFir).toMatch(/non si sblocca prima della riconciliazione/)
      expect((await rigaDi(movimentoId)).stato).toBe('DA_RICONCILIARE')
    })
  })

  describe('sblocca_importati: condizioni', () => {
    async function pronto(
      opzioni: { ambito?: 'REGISTRO' | 'FIR' | 'GIACENZE' | 'ANAGRAFICHE'; concluso?: boolean } = {}
    ) {
      const az = await nuova()
      const lotto = await lottoConcluso(owner, az.tenantId, opzioni.ambito ?? 'REGISTRO')
      await movimentoPerSblocco(owner, az, lotto)
      if (opzioni.concluso !== false) await concludiLotto(owner, lotto)
      return { az, lotto }
    }

    it("rifiuta un'azienda diversa da quella attiva e non cambia nulla", async () => {
      const { az, lotto } = await pronto()
      const altra = await nuova()
      const rap = await rapportoChiusoDiProva(owner, az, [lotto])
      expect(await errore(sblocca(az, lotto, rap, { tenantId: altra.tenantId }))).toMatch(
        /azienda diversa da quella attiva/
      )
      const [r] = await owner.$queryRaw<Array<{ c: bigint }>>`
        SELECT count(*) AS c FROM movimenti_trasmissione_rentri WHERE tenant_id = ${az.tenantId}::uuid AND stato = 'DA_RICONCILIARE'`
      expect(Number(r.c)).toBe(1)
    })

    it('rifiuta senza contesto di azienda', async () => {
      const { az, lotto } = await pronto()
      const rap = await rapportoChiusoDiProva(owner, az, [lotto])
      expect(
        await errore(
          app.$transaction(
            async tx =>
              await tx.$queryRaw`SELECT sblocca_importati(${az.tenantId}::uuid, ${lotto}::uuid,
                ${rap.radiceId}::uuid, 1::int, ${az.utenteId}::uuid)`
          )
        )
      ).toMatch(/azienda diversa da quella attiva|tenant/i)
    })

    it('rifiuta un lotto di un altra azienda come inesistente', async () => {
      const { az } = await pronto()
      const altra = await pronto()
      const rap = await rapportoChiusoDiProva(owner, az, [altra.lotto])
      expect(await errore(sblocca(az, altra.lotto, rap))).toMatch(/lotto inesistente/)
    })

    it('rifiuta un lotto non COMPLETATO', async () => {
      const { az, lotto } = await pronto({ concluso: false })
      const rap = await rapportoChiusoDiProva(owner, az, [lotto])
      expect(await errore(sblocca(az, lotto, rap))).toMatch(/non e COMPLETATO/)
    })

    it('rifiuta un lotto che non porta registro o FIR (anagrafiche, giacenze)', async () => {
      for (const ambito of ['ANAGRAFICHE', 'GIACENZE'] as const) {
        const az = await nuova()
        const lotto = await lottoConcluso(owner, az.tenantId, ambito)
        await concludiLotto(owner, lotto)
        const rap = await rapportoChiusoDiProva(owner, az, [lotto])
        expect(await errore(sblocca(az, lotto, rap))).toMatch(/non ha movimenti ne FIR/)
      }
    })

    it('rifiuta un rapporto APERTO', async () => {
      const { az, lotto } = await pronto()
      const rap = await rapportoChiusoDiProva(owner, az, [lotto], { chiuso: false })
      expect(await errore(sblocca(az, lotto, rap))).toMatch(/rapporto non chiuso/)
    })

    it('rifiuta una versione diversa da quella chiusa, e un rapporto che non comprende il lotto', async () => {
      const { az, lotto } = await pronto()
      const rap = await rapportoChiusoDiProva(owner, az, [lotto])
      expect(await errore(sblocca(az, lotto, { ...rap, versione: 2 }))).toMatch(
        /rapporto non chiuso/
      )
      const altroLotto = await lottoConcluso(owner, az.tenantId)
      await concludiLotto(owner, altroLotto)
      const senzaLotto = await rapportoChiusoDiProva(owner, az, [altroLotto])
      expect(await errore(sblocca(az, lotto, senzaLotto))).toMatch(/non comprende il lotto/)
    })

    it('rifiuta senza il verbale firmato', async () => {
      const { az, lotto } = await pronto()
      const rap = await rapportoChiusoDiProva(owner, az, [lotto], { verbale: false })
      expect(await errore(sblocca(az, lotto, rap))).toMatch(/verbale firmato mancante/)
    })

    it('rifiuta un secondo sblocco dello stesso lotto', async () => {
      const { az, lotto } = await pronto()
      const rap = await rapportoChiusoDiProva(owner, az, [lotto])
      await sblocca(az, lotto, rap)
      expect(await errore(sblocca(az, lotto, rap))).toMatch(/gia sbloccato/)
    })

    it('una condizione mancante non lascia nessuna riga cambiata', async () => {
      const { az, lotto } = await pronto()
      const rap = await rapportoChiusoDiProva(owner, az, [lotto], { verbale: false })
      await errore(sblocca(az, lotto, rap))
      const [r] = await owner.$queryRaw<Array<{ c: bigint }>>`
        SELECT count(*) AS c FROM movimenti_trasmissione_rentri WHERE tenant_id = ${az.tenantId}::uuid AND stato = 'DA_RICONCILIARE'`
      expect(Number(r.c)).toBe(1)
      const [s] = await owner.$queryRaw<Array<{ c: bigint }>>`
        SELECT count(*) AS c FROM sblocchi_import WHERE tenant_id = ${az.tenantId}::uuid`
      expect(Number(s.c)).toBe(0)
    })
  })

  describe('sblocca_importati: classificazione per riga', () => {
    it('GIA_SU_RENTRI con identificativo, DA_TRASMETTERE se soggetto all obbligo, NON_TRASMISSIBILE fuori obbligo', async () => {
      const az = await nuova()
      const lotto = await lottoConcluso(owner, az.tenantId)
      const giaSu = await movimentoPerSblocco(owner, az, lotto, { identificativo: ID_RENTRI })
      const inCoda1 = await movimentoPerSblocco(owner, az, lotto, { data: '2026-03-02T10:00:00Z' })
      const inCoda2 = await movimentoPerSblocco(owner, az, lotto, { data: '2026-03-03T10:00:00Z' })
      const prima = await movimentoPerSblocco(owner, az, lotto, { data: '2024-12-31T10:00:00Z' })
      await concludiLotto(owner, lotto)
      const rap = await rapportoChiusoDiProva(owner, az, [lotto])

      const esito = await sblocca(az, lotto, rap)
      expect(esito).toMatchObject({
        giaSuRentri: 1,
        daTrasmettere: 2,
        nonTrasmissibili: 1,
        firSbloccati: 0,
        obbligoDal: OBBLIGO_DAL,
      })

      const g = await rigaDi(giaSu.movimentoId)
      expect([g.stato, g.bloccatoInvio, g.origine]).toEqual(['GIA_SU_RENTRI', true, 'IMPORTAZIONE'])
      expect(g.motivoBlocco).toBeTruthy()
      for (const m of [inCoda1, inCoda2]) {
        const r = await rigaDi(m.movimentoId)
        expect([r.stato, r.bloccatoInvio, r.origine, r.accodatoDa]).toEqual([
          'DA_TRASMETTERE',
          false,
          'IMPORTAZIONE',
          az.utenteId,
        ])
        expect(r.esclusoIl).not.toBeNull()
        expect(r.motivoBlocco).toBeNull()
      }
      const p = await rigaDi(prima.movimentoId)
      expect([p.stato, p.bloccatoInvio]).toEqual(['NON_TRASMISSIBILE', false])
      expect(p.ultimoErrore).toMatch(/obbligo/)
    })

    it('un registro non collegato, chiuso o in chiusura: lo sblocco rifiuta (WS007) e non cambia nulla', async () => {
      const senza = await nuova({ registroCollegato: false })
      const lottoA = await lottoConcluso(owner, senza.tenantId)
      const a = await movimentoPerSblocco(owner, senza, lottoA)
      await concludiLotto(owner, lottoA)
      const rapA = await rapportoChiusoDiProva(owner, senza, [lottoA])
      expect(await errore(sblocca(senza, lottoA, rapA))).toMatch(/non collegati a RENTRI/)
      expect((await rigaDi(a.movimentoId)).stato).toBe('DA_RICONCILIARE')
      // Collegato il registro, lo sblocco passa.
      await owner.registroRifiuti.update({
        where: { id: senza.registroId },
        data: { identificativoRentri: 'RABCDE12345' },
      })
      await sblocca(senza, lottoA, rapA)
      expect((await rigaDi(a.movimentoId)).stato).toBe('DA_TRASMETTERE')

      for (const dati of [
        { rentriChiusoIl: new Date() },
        { rentriChiusuraRichiestaIl: new Date() },
      ]) {
        const az = await nuova()
        const lotto = await lottoConcluso(owner, az.tenantId)
        const m = await movimentoPerSblocco(owner, az, lotto)
        await concludiLotto(owner, lotto)
        await owner.registroRifiuti.update({ where: { id: az.registroId }, data: dati })
        const rap = await rapportoChiusoDiProva(owner, az, [lotto])
        expect(await errore(sblocca(az, lotto, rap))).toMatch(/non collegati a RENTRI o chiusi/)
        expect((await rigaDi(m.movimentoId)).stato).toBe('DA_RICONCILIARE')
      }
    })

    it('un movimento con identificativo in un registro non collegato non blocca lo sblocco: e GIA_SU_RENTRI', async () => {
      const az = await nuova({ registroCollegato: false })
      const lotto = await lottoConcluso(owner, az.tenantId)
      const m = await movimentoPerSblocco(owner, az, lotto, { identificativo: ID_RENTRI })
      await concludiLotto(owner, lotto)
      await sblocca(az, lotto, await rapportoChiusoDiProva(owner, az, [lotto]))
      expect((await rigaDi(m.movimentoId)).stato).toBe('GIA_SU_RENTRI')
    })

    it('senza la data d inizio dell obbligo dell azienda lo sblocco rifiuta (WS006), nessun default', async () => {
      const az = await nuova({ obbligoDal: null })
      const lotto = await lottoConcluso(owner, az.tenantId)
      const m = await movimentoPerSblocco(owner, az, lotto)
      await concludiLotto(owner, lotto)
      const rap = await rapportoChiusoDiProva(owner, az, [lotto])
      expect(await errore(sblocca(az, lotto, rap))).toMatch(
        /data d inizio dell obbligo RENTRI non impostata/
      )
      expect((await rigaDi(m.movimentoId)).stato).toBe('DA_RICONCILIARE')
      await owner.tenant.update({
        where: { id: az.tenantId },
        data: { obbligoRegistroRentriDal: new Date('2025-02-13T00:00:00Z') },
      })
      expect((await sblocca(az, lotto, rap)).obbligoDal).toBe('2025-02-13')
    })

    it('il giorno del movimento e quello di Roma: a cavallo della mezzanotte del giorno d inizio dell obbligo', async () => {
      const az = await nuova({ obbligoDal: '2025-02-13' })
      const lotto = await lottoConcluso(owner, az.tenantId)
      // 2025-02-12T23:30Z = 00:30 del 13/02 a Roma: dentro. 22:30Z = 23:30 del 12/02: fuori.
      const dentro = await movimentoPerSblocco(owner, az, lotto, { data: '2025-02-12T23:30:00Z' })
      const fuori = await movimentoPerSblocco(owner, az, lotto, { data: '2025-02-12T22:30:00Z' })
      // Fine giornata: 2025-02-13T22:30Z = 23:30 a Roma del 13: dentro.
      const sera = await movimentoPerSblocco(owner, az, lotto, { data: '2025-02-13T22:30:00Z' })
      await concludiLotto(owner, lotto)
      await sblocca(az, lotto, await rapportoChiusoDiProva(owner, az, [lotto]))
      expect((await rigaDi(dentro.movimentoId)).stato).toBe('DA_TRASMETTERE')
      expect((await rigaDi(fuori.movimentoId)).stato).toBe('NON_TRASMISSIBILE')
      expect((await rigaDi(sera.movimentoId)).stato).toBe('DA_TRASMETTERE')
    })

    it('il giorno non dipende dal fuso della sessione', async () => {
      const az = await nuova({ obbligoDal: '2025-02-13' })
      const lotto = await lottoConcluso(owner, az.tenantId)
      const dentro = await movimentoPerSblocco(owner, az, lotto, { data: '2025-02-12T23:30:00Z' })
      await concludiLotto(owner, lotto)
      const rap = await rapportoChiusoDiProva(owner, az, [lotto])
      await owner.$executeRawUnsafe(`ALTER ROLE wasteflow_app SET timezone = 'America/Los_Angeles'`)
      try {
        await sblocca(az, lotto, rap)
      } finally {
        await owner.$executeRawUnsafe(`ALTER ROLE wasteflow_app RESET timezone`)
      }
      expect((await rigaDi(dentro.movimentoId)).stato).toBe('DA_TRASMETTERE')
    })

    it('le righe DA_TRASMETTERE nascono escluse dal giro periodico, con il motivo e chi ha sbloccato', async () => {
      const az = await nuova()
      const lotto = await lottoConcluso(owner, az.tenantId)
      const m = await movimentoPerSblocco(owner, az, lotto)
      const gia = await movimentoPerSblocco(owner, az, lotto, { identificativo: ID_RENTRI })
      await concludiLotto(owner, lotto)
      await sblocca(az, lotto, await rapportoChiusoDiProva(owner, az, [lotto]))
      const r = await rigaDi(m.movimentoId)
      expect([r.stato, r.bloccatoInvio, r.esclusoDa]).toEqual([
        'DA_TRASMETTERE',
        false,
        az.utenteId,
      ])
      expect(r.esclusoIl).not.toBeNull()
      expect(r.motivoEsclusione).toMatch(/Trasmetti ora/)
      const g = await rigaDi(gia.movimentoId)
      expect([g.stato, g.esclusoIl]).toEqual(['GIA_SU_RENTRI', null])
    })

    it('il lotto sbloccato non tocca i movimenti di un altro lotto, ne i movimenti normali', async () => {
      const az = await nuova()
      const lottoA = await lottoConcluso(owner, az.tenantId)
      const lottoB = await lottoConcluso(owner, az.tenantId)
      const inA = await movimentoPerSblocco(owner, az, lottoA)
      const inB = await movimentoPerSblocco(owner, az, lottoB)
      await concludiLotto(owner, lottoA)
      await concludiLotto(owner, lottoB)
      await sblocca(az, lottoA, await rapportoChiusoDiProva(owner, az, [lottoA]))
      expect((await rigaDi(inA.movimentoId)).stato).toBe('DA_TRASMETTERE')
      expect((await rigaDi(inB.movimentoId)).stato).toBe('DA_RICONCILIARE')
    })

    it('il flag vale solo dentro la funzione: subito dopo, in quella transazione, le altre righe restano chiuse', async () => {
      const az = await nuova()
      const lottoA = await lottoConcluso(owner, az.tenantId)
      const lottoB = await lottoConcluso(owner, az.tenantId)
      await movimentoPerSblocco(owner, az, lottoA)
      const inB = await movimentoPerSblocco(owner, az, lottoB)
      await concludiLotto(owner, lottoA)
      await concludiLotto(owner, lottoB)
      const rap = await rapportoChiusoDiProva(owner, az, [lottoA])
      const msg = await errore(
        nelTenant(
          az.tenantId,
          async () =>
            await app.$transaction(async tx => {
              await tx.$queryRaw`SELECT sblocca_importati(${az.tenantId}::uuid, ${lottoA}::uuid,
                ${rap.radiceId}::uuid, 1::int, ${az.utenteId}::uuid)`
              await tx.movimentoTrasmissioneRentri.update({
                where: { movimentoId: inB.movimentoId },
                data: { stato: 'DA_TRASMETTERE', bloccatoInvio: false, motivoBlocco: null },
              })
            })
        )
      )
      expect(msg).toMatch(/da DA_RICONCILIARE non si esce/)
      // La transazione e' fallita per intero: nemmeno il lotto A risulta sbloccato.
      const [r] = await owner.$queryRaw<Array<{ c: bigint }>>`
        SELECT count(*) AS c FROM sblocchi_import WHERE tenant_id = ${az.tenantId}::uuid`
      expect(Number(r.c)).toBe(0)
    })

    it('FIR: si sbloccano solo quelli importati del lotto; gli altri restano come sono', async () => {
      const az = await nuova()
      const lotto = await lottoConcluso(owner, az.tenantId, 'FIR')
      const altro = await lottoConcluso(owner, az.tenantId, 'FIR')
      const f1 = await creaFirImportato(owner, az, lotto)
      const f2 = await creaFirImportato(owner, az, lotto)
      const fAltro = await creaFirImportato(owner, az, altro)
      const normale = await creaFirImportato(owner, az, null)
      await concludiLotto(owner, lotto)
      await concludiLotto(owner, altro)
      const rap = await rapportoChiusoDiProva(owner, az, [lotto])

      const esito = await sblocca(az, lotto, rap)
      expect(esito).toMatchObject({ firSbloccati: 2, giaSuRentri: 0, daTrasmettere: 0 })
      for (const id of [f1, f2]) {
        const f = await owner.fIR.findUniqueOrThrow({ where: { id } })
        expect([f.bloccatoInvio, f.motivoBloccoInvio]).toEqual([false, null])
      }
      expect((await owner.fIR.findUniqueOrThrow({ where: { id: fAltro } })).bloccatoInvio).toBe(
        true
      )
      expect((await owner.fIR.findUniqueOrThrow({ where: { id: normale } })).bloccatoInvio).toBe(
        false
      )
    })

    it('scrive la traccia: chi, quando, lotto, rapporto, verbale, conteggi e data dell obbligo', async () => {
      const az = await nuova()
      const lotto = await lottoConcluso(owner, az.tenantId)
      await movimentoPerSblocco(owner, az, lotto, { identificativo: ID_RENTRI })
      await movimentoPerSblocco(owner, az, lotto)
      await concludiLotto(owner, lotto)
      const rap = await rapportoChiusoDiProva(owner, az, [lotto])
      const esito = await sblocca(az, lotto, rap)
      const [s] = await owner.$queryRaw<
        Array<{
          lotto_import_id: string
          rapporto_radice_id: string
          rapporto_versione: number
          verbale_sha256: string
          sbloccato_da: string
          movimenti_gia_su_rentri: number
          movimenti_da_trasmettere: number
          movimenti_non_trasmissibili: number
          fir_sbloccati: number
          obbligo_dal: Date
        }>
      >`SELECT * FROM sblocchi_import WHERE id = ${esito.sbloccoId}::uuid`
      expect(s).toMatchObject({
        lotto_import_id: lotto,
        rapporto_radice_id: rap.radiceId,
        rapporto_versione: 1,
        verbale_sha256: rap.verbaleSha256,
        sbloccato_da: az.utenteId,
        movimenti_gia_su_rentri: 1,
        movimenti_da_trasmettere: 1,
        movimenti_non_trasmissibili: 0,
        fir_sbloccati: 0,
      })
      expect(s.obbligo_dal.toISOString().slice(0, 10)).toBe(OBBLIGO_DAL)
    })
  })

  describe('permessi sulla funzione', () => {
    it('e eseguibile dal ruolo applicativo e non dal ruolo di sistema ne da PUBLIC', async () => {
      const r = await owner.$queryRaw<Array<{ ruolo: string; puo: boolean }>>`
        SELECT r AS ruolo, has_function_privilege(r,
          'sblocca_importati(uuid, uuid, uuid, integer, uuid)', 'EXECUTE') AS puo
        FROM unnest(ARRAY['wasteflow_app', 'wasteflow_sistema']) AS r`
      expect(Object.fromEntries(r.map(x => [x.ruolo, x.puo]))).toEqual({
        wasteflow_app: true,
        wasteflow_sistema: false,
      })
      const [p] = await owner.$queryRaw<Array<{ acl: string | null }>>`
        SELECT proacl::text AS acl FROM pg_proc WHERE proname = 'sblocca_importati'`
      expect(p.acl ?? '').not.toMatch(/(^\{|,)=X/)
    })

    it('e SECURITY DEFINER con search_path fisso', async () => {
      const [p] = await owner.$queryRaw<Array<{ definer: boolean; config: string[] | null }>>`
        SELECT prosecdef AS definer, proconfig AS config FROM pg_proc WHERE proname = 'sblocca_importati'`
      expect(p.definer).toBe(true)
      expect((p.config ?? []).join(' ')).toMatch(/search_path=pg_catalog, public, pg_temp/)
    })
  })
  describe('flag di transazione e controllo del ruolo', () => {
    it('G3 3.3: un flag di annullamento impostato a mano non passa dentro sblocca_importati', async () => {
      const az = await nuova()
      const lotto = await lottoConcluso(owner, az.tenantId, 'REGISTRO')
      await movimentoPerSblocco(owner, az, lotto)
      await concludiLotto(owner, lotto)
      const rap = await rapportoChiusoDiProva(owner, az, [lotto])
      const dopo = await owner.$transaction(async tx => {
        await tx.$executeRaw`SELECT set_config('app.tenant_id', ${az.tenantId}, true)`
        await tx.$executeRaw`SELECT set_config('app.annullamento_import', ${lotto}, true)`
        await tx.$queryRaw`
          SELECT sblocca_importati(${az.tenantId}::uuid, ${lotto}::uuid, ${rap.radiceId}::uuid,
            ${rap.versione}::int, ${az.utenteId}::uuid)`
        return await tx.$queryRaw<Array<{ a: string | null; s: string | null }>>`
          SELECT current_setting('app.annullamento_import', true) AS a,
                 current_setting('app.sblocco_import', true) AS s`
      })
      // L'ingresso azzera il flag dell'altra funzione; quello proprio si azzera a fine funzione.
      expect(dopo[0].a ?? '').toBe('')
      expect(dopo[0].s ?? '').toBe('')
    })

    it('D6: il controllo SUPER_ADMIN lo impongono controller e caso d uso, non la funzione SQL', async () => {
      // Controller: tutta la classe richiede SUPER_ADMIN (RolesGuard legge questo metadato).
      expect(Reflect.getMetadata(ROLES_KEY, SbloccoImportController)).toEqual(['SUPER_ADMIN'])
      // La funzione SQL lo dichiara nel commento, cosi' chi la legge non lo cerca li'.
      const [def] = await owner.$queryRaw<Array<{ d: string }>>`
        SELECT pg_get_functiondef('sblocca_importati(uuid,uuid,uuid,integer,uuid)'::regprocedure) AS d`
      expect(def.d).toMatch(/SUPER_ADMIN.*controller.*caso d.uso/is)
    })
  })
})
