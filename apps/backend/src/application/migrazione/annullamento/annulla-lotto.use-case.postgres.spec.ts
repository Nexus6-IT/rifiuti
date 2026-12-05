/**
 * `AnnullaLottoUseCase` (I10) contro un Postgres reale, COME `wasteflow_app`: ruolo SUPER_ADMIN, conferma,
 * motivo, anteprima che non cambia nulla, errori di dominio, audit applicativo, ricaricamento.
 */
import { PrismaClient } from '@prisma/client'
import { urlComeRuolo } from '../../../infrastructure/database/client-come-ruolo'

const urlProprietario =
  process.env.DATABASE_URL ??
  'postgresql://wasteflow:wasteflow_ci@127.0.0.1:55531/wasteflow_ci?schema=public'
process.env.DATABASE_URL = urlComeRuolo(
  'wasteflow_app',
  process.env.DB_APP_PASSWORD ?? 'wasteflow_app_dev',
  urlProprietario
)

import {
  PrismaService,
  creaPrismaServiceApplicativo,
} from '../../../infrastructure/persistence/prisma.service'
import { cancellaAziendeDiProva } from '../../../test-support/cancella-azienda-di-prova'
import {
  lottoCompleto,
  movimentoOrdinario,
  righeDelLotto,
} from '../../../test-support/migrazione/annullamento-di-test'
import { rapportoChiusoDiProva } from '../../../test-support/migrazione/sblocco-di-test'
import { LottoNonTrovatoError } from '../sblocco/errori-sblocco'
import {
  AnnullamentoNonConsentitoError,
  AnnullamentoSenzaConfermaError,
  LottoConDipendenzeError,
  LottoNonAnnullabileError,
  LottoSbloccatoError,
  MotivoAnnullamentoMancanteError,
} from './errori-annullamento'
import { AnnullaLottoUseCase } from './annulla-lotto.use-case'
import { randomUUID } from 'crypto'

const MOTIVO = 'Archivio sbagliato: ricaricare dal gestionale precedente'

describe('AnnullaLottoUseCase — Postgres reale, ruolo wasteflow_app', () => {
  const owner = new PrismaClient({ datasourceUrl: urlProprietario })
  let app: PrismaService
  let uc: AnnullaLottoUseCase
  const tenantCreati: string[] = []
  const logger: any = {
    setContext: jest.fn(),
    warn: jest.fn(),
    info: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  }

  async function scenario() {
    const l = await lottoCompleto(owner)
    tenantCreati.push(l.az.tenantId)
    const richiesta = {
      tenantId: l.az.tenantId,
      lottoId: l.lotto,
      utenteId: l.az.utenteId,
      ruolo: 'SUPER_ADMIN',
      motivo: MOTIVO,
    }
    return { l, richiesta }
  }

  const statoLotto = async (id: string) =>
    (await owner.lottoImport.findUniqueOrThrow({ where: { id } })).stato

  beforeAll(async () => {
    app = creaPrismaServiceApplicativo()
    await app.onModuleInit()
    uc = new AnnullaLottoUseCase(app, logger)
  })

  afterAll(async () => {
    if (tenantCreati.length > 0) await cancellaAziendeDiProva(owner, tenantCreati)
    await app.onModuleDestroy()
    await owner.$disconnect()
  })

  it('annulla: cancella le righe, porta il lotto ANNULLATO, scrive traccia e audit', async () => {
    const { l, richiesta } = await scenario()
    const esito = await uc.annulla({ ...richiesta, conferma: true })
    expect(esito.cancellate).toMatchObject({ waste_movements: 2, firs: 1, ditte: 3 })
    expect(await statoLotto(l.lotto)).toBe('ANNULLATO')
    expect(Object.values(await righeDelLotto(owner, l.lotto)).every(v => v === 0)).toBe(true)
    const traccia = await owner.annullamentoLottoImport.findUniqueOrThrow({
      where: { lottoImportId: l.lotto },
    })
    expect(traccia.motivo).toBe(MOTIVO)
    expect(traccia.annullatoDa).toBe(l.az.utenteId)
    expect(traccia.id).toBe(esito.annullamentoId)
    const audit = await owner.activityLog.findMany({
      where: { tenantId: l.az.tenantId, action: 'IMPORT_LOTTO_ANNULLATO' },
    })
    expect(audit).toHaveLength(1)
    expect(audit[0].userId).toBe(l.az.utenteId)
    expect(audit[0].metadata).toMatchObject({
      lottoId: l.lotto,
      annullamentoId: esito.annullamentoId,
    })
    // Nel log solo id e conteggi.
    const chiamata = JSON.stringify(logger.info.mock.calls)
    expect(chiamata).not.toContain(MOTIVO)
  })

  it('solo SUPER_ADMIN: un ADMIN e rifiutato prima di toccare il database', async () => {
    const { l, richiesta } = await scenario()
    await expect(
      uc.annulla({ ...richiesta, ruolo: 'ADMIN', conferma: true })
    ).rejects.toBeInstanceOf(AnnullamentoNonConsentitoError)
    await expect(uc.anteprima({ ...richiesta, ruolo: 'OPERATOR' })).rejects.toBeInstanceOf(
      AnnullamentoNonConsentitoError
    )
    expect(await statoLotto(l.lotto)).toBe('COMPLETATO')
  })

  it('senza conferma esplicita non annulla', async () => {
    const { l, richiesta } = await scenario()
    await expect(uc.annulla({ ...richiesta, conferma: false })).rejects.toBeInstanceOf(
      AnnullamentoSenzaConfermaError
    )
    expect(await statoLotto(l.lotto)).toBe('COMPLETATO')
  })

  it('il motivo e obbligatorio (almeno 10 caratteri)', async () => {
    const { l, richiesta } = await scenario()
    for (const motivo of ['', '   ', 'corto']) {
      await expect(uc.annulla({ ...richiesta, motivo, conferma: true })).rejects.toBeInstanceOf(
        MotivoAnnullamentoMancanteError
      )
    }
    await expect(
      uc.annulla({ ...richiesta, motivo: 'x'.repeat(501), conferma: true })
    ).rejects.toBeInstanceOf(MotivoAnnullamentoMancanteError)
    expect(await statoLotto(l.lotto)).toBe('COMPLETATO')
  })

  it('anteprima: stessi conteggi dell annullamento, senza cambiare nulla', async () => {
    const { l, richiesta } = await scenario()
    const prima = await righeDelLotto(owner, l.lotto)
    const anteprima = await uc.anteprima(richiesta)
    expect(anteprima.cancellate).toMatchObject({ waste_movements: 2, firs: 1, ditte: 3 })
    expect(await righeDelLotto(owner, l.lotto)).toEqual(prima)
    expect(await statoLotto(l.lotto)).toBe('COMPLETATO')
    expect(await owner.annullamentoLottoImport.count({ where: { lottoImportId: l.lotto } })).toBe(0)
    const vero = await uc.annulla({ ...richiesta, conferma: true })
    expect(vero.cancellate).toEqual(anteprima.cancellate)
  })

  it('con dipendenze: errore di dominio con le categorie e i conteggi, anche in anteprima', async () => {
    const { l, richiesta } = await scenario()
    await movimentoOrdinario(owner, l.az, { firIdRicopia: l.fir })
    await movimentoOrdinario(owner, l.az, { counterpartSedeId: l.sede })
    for (const chiama of [
      () => uc.anteprima(richiesta),
      () => uc.annulla({ ...richiesta, conferma: true }),
    ]) {
      const e = await chiama().then(
        () => null,
        (x: unknown) => x
      )
      expect(e).toBeInstanceOf(LottoConDipendenzeError)
      expect((e as LottoConDipendenzeError).dipendenze).toMatchObject({
        ricopie: 1,
        'non_importati:waste_movements': 1,
      })
    }
    expect(await statoLotto(l.lotto)).toBe('COMPLETATO')
    expect(
      await owner.activityLog.count({
        where: { tenantId: l.az.tenantId, action: 'IMPORT_LOTTO_ANNULLATO' },
      })
    ).toBe(0)
  })

  it.each(['ADDEBITI', 'CONTRATTI', 'ARCHIVIO'] as const)(
    'lotto %s: rifiutato con un errore chiaro, lotto e righe invariati',
    async ambito => {
      const { l, richiesta } = await scenario()
      const lotto = await owner.lottoImport.create({
        data: {
          tenantId: l.az.tenantId,
          importSource: 'LEGACY',
          archivio: 'WW00022026',
          ambito,
          formatoStaging: 'legacy-staging/1',
          hashStaging: 'b'.repeat(64),
        },
      })
      await owner.$executeRaw`UPDATE "lotti_import" SET "stato" = 'COMPLETATO' WHERE "id" = ${lotto.id}::uuid`
      const errore = await uc
        .annulla({ ...richiesta, lottoId: lotto.id, conferma: true })
        .catch((e: unknown) => e)
      expect(errore).toBeInstanceOf(LottoNonAnnullabileError)
      expect((errore as LottoNonAnnullabileError).message).toContain(
        "l'annullamento di questo ambito non e ancora disponibile"
      )
      expect((errore as LottoNonAnnullabileError).giaAnnullato).toBe(false)
      expect(await statoLotto(lotto.id)).toBe('COMPLETATO')
      expect(
        await owner.annullamentoLottoImport.count({ where: { lottoImportId: lotto.id } })
      ).toBe(0)
      // il lotto REGISTRO dello stesso scenario non e toccato
      expect(await statoLotto(l.lotto)).toBe('COMPLETATO')
    }
  )

  it('lotto sbloccato: errore di dominio, nulla cambia', async () => {
    const { l, richiesta } = await scenario()
    const rap = await rapportoChiusoDiProva(owner, l.az, [l.lotto])
    await owner.$transaction(async tx => {
      await tx.$executeRaw`SELECT set_config('app.tenant_id', ${l.az.tenantId}, true)`
      await tx.$queryRaw`
        SELECT sblocca_importati(${l.az.tenantId}::uuid, ${l.lotto}::uuid, ${rap.radiceId}::uuid,
          ${rap.versione}::int, ${l.az.utenteId}::uuid)`
    })
    await expect(uc.annulla({ ...richiesta, conferma: true })).rejects.toBeInstanceOf(
      LottoSbloccatoError
    )
    expect(await statoLotto(l.lotto)).toBe('COMPLETATO')
  })

  it('lotto inesistente, in corso o gia annullato: errori di dominio', async () => {
    const { l, richiesta } = await scenario()
    await expect(
      uc.annulla({ ...richiesta, lottoId: randomUUID(), conferma: true })
    ).rejects.toBeInstanceOf(LottoNonTrovatoError)
    await uc.annulla({ ...richiesta, conferma: true })
    const e = await uc.annulla({ ...richiesta, conferma: true }).then(
      () => null,
      (x: unknown) => x
    )
    expect(e).toBeInstanceOf(LottoNonAnnullabileError)
    expect((e as LottoNonAnnullabileError).giaAnnullato).toBe(true)
    // In corso.
    const inCorso = await owner.lottoImport.create({
      data: {
        tenantId: l.az.tenantId,
        importSource: 'LEGACY',
        archivio: 'WW00092026',
        ambito: 'GIACENZE',
        formatoStaging: 'legacy-staging/1',
        hashStaging: 'd'.repeat(64),
      },
    })
    const e2 = await uc.annulla({ ...richiesta, lottoId: inCorso.id, conferma: true }).then(
      () => null,
      (x: unknown) => x
    )
    expect(e2).toBeInstanceOf(LottoNonAnnullabileError)
    expect((e2 as LottoNonAnnullabileError).giaAnnullato).toBe(false)
  })

  it('un lotto di un altro tenant non si annulla dal contesto sbagliato', async () => {
    const a = await scenario()
    const b = await scenario()
    await expect(
      uc.annulla({ ...a.richiesta, lottoId: b.l.lotto, conferma: true })
    ).rejects.toBeInstanceOf(LottoNonTrovatoError)
    expect(await statoLotto(b.l.lotto)).toBe('COMPLETATO')
  })

  it('dopo l annullamento un nuovo lotto per lo stesso archivio e ambito si apre e le chiavi tornano libere', async () => {
    const { l, richiesta } = await scenario()
    const vecchio = await owner.lottoImport.findUniqueOrThrow({ where: { id: l.lotto } })
    const chiavi = (
      await owner.ditta.findMany({ where: { lottoImportId: l.lotto }, select: { legacyKey: true } })
    ).map(d => d.legacyKey as string)
    expect(chiavi.length).toBe(3)
    await uc.annulla({ ...richiesta, conferma: true })
    const nuovo = await owner.lottoImport.create({
      data: {
        tenantId: l.az.tenantId,
        importSource: vecchio.importSource,
        archivio: vecchio.archivio,
        ambito: vecchio.ambito,
        formatoStaging: vecchio.formatoStaging,
        hashStaging: vecchio.hashStaging,
      },
    })
    for (const k of chiavi) {
      await owner.ditta.create({
        data: {
          tenantId: l.az.tenantId,
          ragioneSociale: 'Ricaricata',
          partitaIva: `${Math.floor(10_000_000_000 + Math.random() * 8e10)}`.slice(0, 11),
          importSource: 'LEGACY',
          legacyKey: k,
          lottoImportId: nuovo.id,
        } as never,
      })
    }
    expect(await owner.ditta.count({ where: { lottoImportId: nuovo.id } })).toBe(3)
  })

  it('M3: elenca i lotti FALLITO dell azienda (solo SUPER_ADMIN) e un FALLITO si annulla', async () => {
    const { l, richiesta } = await scenario()
    const fallito = await owner.lottoImport.create({
      data: {
        tenantId: l.az.tenantId,
        importSource: 'LEGACY',
        archivio: 'WW00052026',
        ambito: 'ANAGRAFICHE',
        formatoStaging: 'legacy-staging/1',
        hashStaging: 'e'.repeat(64),
        stato: 'FALLITO',
        errore: 'blocco 2 fallito',
      },
    })
    await expect(uc.elencaFalliti(l.az.tenantId, 'ADMIN')).rejects.toBeInstanceOf(
      AnnullamentoNonConsentitoError
    )
    const elenco = await uc.elencaFalliti(l.az.tenantId, 'SUPER_ADMIN')
    expect(elenco.map(x => x.id)).toEqual([fallito.id])
    expect(elenco[0]).toMatchObject({
      ambito: 'ANAGRAFICHE',
      archivio: 'WW00052026',
      stato: 'FALLITO',
    })
    await uc.annulla({ ...richiesta, lottoId: fallito.id, conferma: true })
    expect(await uc.elencaFalliti(l.az.tenantId, 'SUPER_ADMIN')).toEqual([])
  })
})
