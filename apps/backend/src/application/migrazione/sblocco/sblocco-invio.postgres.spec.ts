/**
 * Sblocco dell'invio dell'import, end-to-end (I9, T4) contro un Postgres reale COME `wasteflow_app`,
 * con il client RENTRI FINTO che conta le POST. Prova che, dopo lo sblocco:
 *  - `GIA_SU_RENTRI` non parte mai (nemmeno con tutto acceso);
 *  - `DA_TRASMETTERE` nasce esclusa dal giro periodico (il job non la prende); la rilascia solo
 *    «Trasmetti ora» scegliendola, e parte con l'interruttore `RENTRI_REGISTRO_INVII_ATTIVI` acceso,
 *    in ordine di protocollo; con l'interruttore spento non parte nulla;
 *  - `NON_TRASMISSIBILE` non parte;
 *  - le correzioni rimaste ferme prima dello sblocco diventano accodabili.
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
import {
  PrismaService,
  creaPrismaServiceApplicativo,
} from '../../../infrastructure/persistence/prisma.service'
import { cancellaAziendeDiProva } from '../../../test-support/cancella-azienda-di-prova'
import {
  aziendaPerSblocco,
  AziendaSblocco,
  concludiLotto,
  lottoConcluso,
  movimentoPerSblocco,
  rapportoChiusoDiProva,
} from '../../../test-support/migrazione/sblocco-di-test'
import { RentriRegistroTrasmissioneJob } from '../../../infrastructure/jobs/rentri-registro-trasmissione.job'
import { ModuliAttiviService } from '../../admin/moduli-attivi.service'
import { ContrattoGruppoService } from '../../billing/contratto-gruppo.service'
import { AccodaTrasmissioneRentriUseCase } from '../../rentri/registro/accoda-trasmissione-rentri.use-case'
import { LettoreAnnotazioniRentri } from '../../rentri/registro/lettore-annotazioni-rentri'
import { TrasmettiLottoRegistroUseCase } from '../../rentri/registro/trasmetti-lotto-registro.use-case'
import { TrasmissioniRegistroRepository } from '../../rentri/registro/trasmissioni-registro.repository'
import { SbloccaLottoUseCase } from './sblocca-lotto.use-case'
import { RentriRegistroController } from '../../../api/rentri/rentri-registro.controller'
import { RuoloNonAutorizzatoRentriError } from '../../rentri/registro/errori-azioni-rentri-registro'
import {
  annotazioniPiuVecchieDaTrasmettere,
  contaDaTrasmettereRegistro,
} from '../../rentri/registro/scadenza-trasmissione-rentri'
import { piuVecchiaNonConfermataPerRegistro } from '../../rentri/registro/limite-esportazione-mensile'
import { TenantContext } from '../../../core/context/tenant-context'
import { ImpostazioniRentriRegistroService } from '../../rentri/registro/impostazioni-rentri-registro.service'

describe('Sblocco dell invio, end-to-end — Postgres reale + RENTRI finto', () => {
  const owner = new PrismaClient({ datasourceUrl: urlProprietario })
  let app: PrismaService
  const tenantCreati: string[] = []
  const logger: any = {
    setContext: jest.fn(),
    warn: jest.fn(),
    info: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  }
  let progressivoCorrezioni = 800_000
  const variabileOriginale = process.env.RENTRI_REGISTRO_INVII_ATTIVI

  /** Client RENTRI finto: ricorda i progressivi di ogni POST e conferma tutto. */
  function clientFinto() {
    const post: number[][] = []
    const client: any = {
      inviaMovimenti: jest.fn(async (_id: string, movimenti: Array<{ progressivo: number }>) => {
        post.push(movimenti.map(m => m.progressivo))
        return { transazioneId: randomUUID() }
      }),
      attendiEsitoMovimenti: async () => ({
        errore: false,
        validazione: [],
        numeroRegistrazioni: post.flat().map(p => ({
          anno: 2026,
          progressivo: p,
          identificativo: `M${String(p).padStart(19, '0')}`,
        })),
      }),
    }
    return { client, post }
  }

  const traduttore = (a: { numero: { anno: number; progressivo: number } }) => ({
    ok: true as const,
    corpo: { anno: a.numero.anno, progressivo: a.numero.progressivo },
  })

  function casi() {
    const repo = new TrasmissioniRegistroRepository(app, logger)
    const { client, post } = clientFinto()
    const trasmetti = new TrasmettiLottoRegistroUseCase(
      repo,
      new LettoreAnnotazioniRentri(logger),
      client,
      logger,
      traduttore as never
    )
    return {
      repo,
      client,
      post,
      trasmetti,
      accoda: new AccodaTrasmissioneRentriUseCase(app, logger),
      sblocca: new SbloccaLottoUseCase(app, logger),
    }
  }

  async function scenario() {
    const az = await aziendaPerSblocco(owner, { ruolo: 'SUPER_ADMIN' })
    tenantCreati.push(az.tenantId)
    const lotto = await lottoConcluso(owner, az.tenantId)
    // Creati in disordine rispetto al protocollo non si puo' (il numero e' progressivo): si prova
    // l'ordine con piu' movimenti in coda e si confronta con i numeri ordinati.
    const giaSu = await movimentoPerSblocco(owner, az, lotto, {
      identificativo: 'M0000000000000000001',
    })
    const coda1 = await movimentoPerSblocco(owner, az, lotto, { data: '2026-03-02T10:00:00Z' })
    const coda2 = await movimentoPerSblocco(owner, az, lotto, { data: '2026-03-03T10:00:00Z' })
    const coda3 = await movimentoPerSblocco(owner, az, lotto, { data: '2026-03-04T10:00:00Z' })
    const fuori = await movimentoPerSblocco(owner, az, lotto, { data: '2024-06-01T10:00:00Z' })
    await concludiLotto(owner, lotto)
    const rap = await rapportoChiusoDiProva(owner, az, [lotto])
    return { az, lotto, giaSu, coda1, coda2, coda3, fuori, rap }
  }

  type Scenario = Awaited<ReturnType<typeof scenario>>

  const richiesta = (s: Scenario) => ({
    tenantId: s.az.tenantId,
    lottoId: s.lotto,
    radiceId: s.rap.radiceId,
    versione: s.rap.versione,
    utenteId: s.az.utenteId,
    ruolo: 'SUPER_ADMIN',
    conferma: true,
  })

  /** Correzione ordinaria (non importata) di un movimento importato, fatta prima dello sblocco. */
  async function correzione(az: AziendaSblocco, predecessoreId: string, radiceId: string) {
    return await owner.wasteMovement.create({
      data: {
        tenantId: az.tenantId,
        registroId: az.registroId,
        progressiveYear: 2026,
        progressiveNumber: ++progressivoCorrezioni,
        cerCode: '15 01 01',
        unit: 'KG',
        wastePhysicalState: 'Solido',
        type: 'CARICO',
        movementDate: new Date('2026-03-10T10:00:00Z'),
        registrationDate: new Date('2026-03-10T10:00:00Z'),
        causale: 'PRODUZIONE_INTERNA',
        quantity: 100,
        tipoAnnotazione: 'RETTIFICA',
        movimentoRettificatoId: predecessoreId,
        movimentoOriginaleId: radiceId,
        motivoAnnotazione: 'Rettifica di prova',
      } as never,
    })
  }

  const rigaDi = (movimentoId: string) =>
    owner.movimentoTrasmissioneRentri.findUnique({ where: { movimentoId } })

  beforeAll(async () => {
    app = creaPrismaServiceApplicativo()
    await app.onModuleInit()
  })

  afterEach(() => {
    if (variabileOriginale === undefined) delete process.env.RENTRI_REGISTRO_INVII_ATTIVI
    else process.env.RENTRI_REGISTRO_INVII_ATTIVI = variabileOriginale
  })

  afterAll(async () => {
    if (tenantCreati.length > 0) await cancellaAziendeDiProva(owner, tenantCreati)
    await app.onModuleDestroy()
    await owner.$disconnect()
  })

  it('prima dello sblocco nessuna POST contiene un importato, con tutto acceso', async () => {
    delete process.env.RENTRI_REGISTRO_INVII_ATTIVI
    const s = await scenario()
    const c = casi()
    await c.trasmetti.trasmettiRegistro(s.az.tenantId, s.az.registroId)
    expect(c.client.inviaMovimenti).not.toHaveBeenCalled()
    expect((await rigaDi(s.coda1.movimentoId))?.stato).toBe('DA_RICONCILIARE')
  })

  it('dopo lo sblocco il giro periodico del job non prende le righe DA_TRASMETTERE, con tutto acceso', async () => {
    delete process.env.RENTRI_REGISTRO_INVII_ATTIVI
    const s = await scenario()
    const c = casi()
    await c.sblocca.sblocca(richiesta(s))
    const job = new RentriRegistroTrasmissioneJob(
      { tenant: { findMany: async () => [{ id: s.az.tenantId }] } } as any,
      app,
      { haCredenziale: async () => true } as any,
      c.repo,
      c.trasmetti,
      logger,
      new ModuliAttiviService(new ContrattoGruppoService(app))
    )
    await job.eseguiTrasmissione()
    await job.eseguiTrasmissione()
    expect(c.client.inviaMovimenti).not.toHaveBeenCalled()
    for (const m of [s.coda1, s.coda2, s.coda3]) {
      const r = await rigaDi(m.movimentoId)
      expect([r?.stato, r?.tentativi]).toEqual(['DA_TRASMETTERE', 0])
      expect(r?.esclusoIl).not.toBeNull()
    }
  })

  it('con l interruttore spento nemmeno «Trasmetti ora» manda nulla; le righe restano rilasciate in coda', async () => {
    process.env.RENTRI_REGISTRO_INVII_ATTIVI = 'false'
    const s = await scenario()
    const c = casi()
    await c.sblocca.sblocca(richiesta(s))
    await c.accoda.accoda(s.az.tenantId, s.az.utenteId, s.az.registroId, [
      s.coda1.movimentoId,
      s.coda2.movimentoId,
    ])
    const esito = await c.trasmetti.trasmettiRegistro(s.az.tenantId, s.az.registroId)
    expect(esito.esito).toBe('SOSPESO')
    expect(c.client.inviaMovimenti).not.toHaveBeenCalled()
    expect((await rigaDi(s.coda1.movimentoId))?.stato).toBe('DA_TRASMETTERE')
  })

  it('«Trasmetti ora» rilascia solo le righe scelte, in ordine di protocollo; le altre restano ferme', async () => {
    delete process.env.RENTRI_REGISTRO_INVII_ATTIVI
    const s = await scenario()
    const c = casi()
    await c.sblocca.sblocca(richiesta(s))
    // Scelte in ordine inverso: l'ordine d'invio e' quello del protocollo.
    const esito = await c.accoda.accoda(s.az.tenantId, s.az.utenteId, s.az.registroId, [
      s.coda2.movimentoId,
      s.coda1.movimentoId,
    ])
    expect(esito).toMatchObject({ rilasciate: 2, accodate: 0, saltate: 0 })
    const giro = await c.trasmetti.trasmettiRegistro(s.az.tenantId, s.az.registroId)
    expect(giro).toMatchObject({ esito: 'INVIATO', trasmesse: 2 })
    expect(c.post).toEqual([[s.coda1.progressivo, s.coda2.progressivo].sort((a, b) => a - b)])
    for (const m of [s.coda1, s.coda2])
      expect((await rigaDi(m.movimentoId))?.stato).toBe('TRASMESSA')
    // La non scelta resta esclusa e ferma, e un secondo giro non la prende.
    const ferma = await rigaDi(s.coda3.movimentoId)
    expect([ferma?.stato, ferma?.tentativi]).toEqual(['DA_TRASMETTERE', 0])
    expect(ferma?.esclusoIl).not.toBeNull()
    expect((await c.trasmetti.trasmettiRegistro(s.az.tenantId, s.az.registroId)).esito).toBe(
      'NIENTE'
    )
    // GIA_SU_RENTRI e NON_TRASMISSIBILE non sono nella POST ne cambiano.
    expect(c.post.flat()).not.toContain(s.giaSu.progressivo)
    expect(c.post.flat()).not.toContain(s.fuori.progressivo)
    expect((await rigaDi(s.giaSu.movimentoId))?.stato).toBe('GIA_SU_RENTRI')
    expect((await rigaDi(s.fuori.movimentoId))?.stato).toBe('NON_TRASMISSIBILE')
  })

  it('GIA_SU_RENTRI non parte mai: ne col giro ripetuto, ne riaccodandolo', async () => {
    delete process.env.RENTRI_REGISTRO_INVII_ATTIVI
    const s = await scenario()
    const c = casi()
    await c.sblocca.sblocca(richiesta(s))
    await c.accoda.accoda(s.az.tenantId, s.az.utenteId, s.az.registroId, [
      s.coda1.movimentoId,
      s.coda2.movimentoId,
      s.coda3.movimentoId,
    ])
    await c.trasmetti.trasmettiRegistro(s.az.tenantId, s.az.registroId)
    await c.trasmetti.trasmettiRegistro(s.az.tenantId, s.az.registroId)
    const esito = await c.accoda.accoda(s.az.tenantId, s.az.utenteId, s.az.registroId, [
      s.giaSu.movimentoId,
    ])
    expect(esito.accodate + esito.riaccodate + (esito.rilasciate ?? 0)).toBe(0)
    await c.trasmetti.trasmettiRegistro(s.az.tenantId, s.az.registroId)
    expect(c.post.flat()).not.toContain(s.giaSu.progressivo)
    expect(c.post.flat()).toHaveLength(3)
    const riga = await rigaDi(s.giaSu.movimentoId)
    expect([riga?.stato, riga?.bloccatoInvio, riga?.tentativi]).toEqual(['GIA_SU_RENTRI', true, 0])
  })

  it('un identificativo mancante rende GIA_SU_RENTRI impossibile anche per il database', async () => {
    const s = await scenario()
    // Il movimento «coda1» non ha identificativo: portarlo a GIA_SU_RENTRI, anche dentro la funzione, e' vietato.
    await expect(
      owner.$transaction(async tx => {
        await tx.$executeRaw`SELECT set_config('app.sblocco_import', ${s.lotto}, true)`
        await tx.movimentoTrasmissioneRentri.update({
          where: { movimentoId: s.coda1.movimentoId },
          data: { stato: 'GIA_SU_RENTRI', bloccatoInvio: true, motivoBlocco: 'prova' },
        })
      })
    ).rejects.toThrow(/GIA_SU_RENTRI richiede l'identificativo/)
    expect((await rigaDi(s.coda1.movimentoId))?.stato).toBe('DA_RICONCILIARE')
  })

  it('le correzioni rimaste ferme prima dello sblocco diventano accodabili dopo', async () => {
    delete process.env.RENTRI_REGISTRO_INVII_ATTIVI
    const s = await scenario()
    const c = casi()
    const corr = await correzione(s.az, s.coda1.movimentoId, s.coda1.movimentoId)
    const corrDiGiaSu = await correzione(s.az, s.giaSu.movimentoId, s.giaSu.movimentoId)

    // Prima: saltate perche' il predecessore e' un importato non riconciliato.
    const prima = await c.accoda.accoda(s.az.tenantId, s.az.utenteId, s.az.registroId, [
      corr.id,
      corrDiGiaSu.id,
    ])
    expect(prima.accodate).toBe(0)
    expect(prima.motiviSaltate).toEqual({ PREDECESSORE_DA_RICONCILIARE: 2 })
    expect(await rigaDi(corr.id)).toBeNull()

    await c.sblocca.sblocca(richiesta(s))

    // Dopo: la radice non e' piu' DA_RICONCILIARE, la correzione si accoda come una qualunque. Il
    // predecessore importato e' ancora fermo (escluso): la correzione aspetta il suo rilascio.
    const dopo = await c.accoda.accoda(s.az.tenantId, s.az.utenteId, s.az.registroId, [corr.id])
    expect(dopo.accodate).toBe(1)
    expect(dopo.saltate).toBe(0)
    expect((await rigaDi(corr.id))?.stato).toBe('DA_TRASMETTERE')
    await c.trasmetti.trasmettiRegistro(s.az.tenantId, s.az.registroId)
    expect(c.client.inviaMovimenti).not.toHaveBeenCalled()

    // Rilasciato il predecessore, parte prima lui e poi la correzione.
    await c.accoda.accoda(s.az.tenantId, s.az.utenteId, s.az.registroId, [s.coda1.movimentoId])
    await c.trasmetti.trasmettiRegistro(s.az.tenantId, s.az.registroId)
    await c.trasmetti.trasmettiRegistro(s.az.tenantId, s.az.registroId)
    const inviati = c.post.flat()
    expect(inviati).toContain(corr.progressiveNumber)
    expect(inviati.indexOf(corr.progressiveNumber)).toBeGreaterThan(
      inviati.indexOf(s.coda1.progressivo)
    )
    // La correzione di un movimento GIA_SU_RENTRI non e' toccata dal giro finche' nessuno l accoda.
    expect(await rigaDi(corrDiGiaSu.id)).toBeNull()
  })

  it('«Dichiara gia trasmessi» funziona sugli importati sbloccati, senza cambiarne l origine', async () => {
    const s = await scenario()
    const c = casi()
    await c.sblocca.sblocca(richiesta(s))
    const tutti = [s.giaSu, s.coda1, s.coda2, s.coda3, s.fuori].map(m => m.progressivo)
    const esito = await c.accoda.dichiaraGiaSuRentri(
      s.az.tenantId,
      s.az.utenteId,
      'ADMIN',
      s.az.registroId,
      2026,
      Math.min(...tutti),
      Math.max(...tutti),
      'Trasmessi dal portale'
    )
    // GIA_SU_RENTRI resta com'e'; gli altri quattro (3 escluse + 1 NON_TRASMISSIBILE) sono dichiarati.
    expect(esito.dichiarate).toBe(4)
    for (const m of [s.coda1, s.coda2, s.coda3, s.fuori]) {
      const r = await rigaDi(m.movimentoId)
      expect([r?.stato, r?.origine, r?.bloccatoInvio, r?.esclusoIl]).toEqual([
        'GIA_SU_RENTRI',
        'IMPORTAZIONE',
        true,
        null,
      ])
      expect(r?.motivoBlocco).toBe('Trasmessi dal portale')
    }
  })

  it('un importato sbloccato non si toglie dalla coda ne si esclude: il messaggio dice che e fermo', async () => {
    const s = await scenario()
    const c = casi()
    await c.sblocca.sblocca(richiesta(s))
    await expect(
      c.accoda.togliDallaCoda(s.az.tenantId, s.az.utenteId, s.coda1.movimentoId)
    ).rejects.toThrow(/parte solo con «Trasmetti ora»/)
    await expect(
      c.accoda.escludiDaInvioAutomatico(
        s.az.tenantId,
        s.az.utenteId,
        'ADMIN',
        s.coda1.movimentoId,
        'motivo'
      )
    ).rejects.toThrow(/parte solo con «Trasmetti ora»/)
  })

  it('l adozione automatica non prende gli importati sbloccati (hanno gia la loro riga)', async () => {
    const s = await scenario()
    const c = casi()
    await c.sblocca.sblocca(richiesta(s))
    expect(await c.repo.adottaAutomatiche(s.az.tenantId, 100)).toBe(0)
    expect((await rigaDi(s.coda1.movimentoId))?.origine).toBe('IMPORTAZIONE')
    expect((await rigaDi(s.coda1.movimentoId))?.accodatoDa).toBe(s.az.utenteId)
  })

  /** Lettura nel contesto dell'azienda (RLS), come fanno il termine, la chiusura e l'esportazione. */
  const nelTenant = <R>(tenantId: string, fn: (tx: any) => Promise<R>) =>
    TenantContext.run({ tenantId }, async () => await app.$transaction(fn))

  /** Il movimento «fuori» (NON_TRASMISSIBILE) dichiarato gia su RENTRI: restano solo gli importati fermi. */
  async function soloImportatiFermi(s: Scenario, c: ReturnType<typeof casi>) {
    await c.sblocca.sblocca(richiesta(s))
    await c.accoda.dichiaraGiaSuRentri(
      s.az.tenantId,
      s.az.utenteId,
      'ADMIN',
      s.az.registroId,
      2026,
      s.fuori.progressivo,
      s.fuori.progressivo,
      'Trasmesso dal portale'
    )
  }

  it('il pannello del registro conta gli importati fermi a parte, non fra le escluse dall ADMIN', async () => {
    const s = await scenario()
    const c = casi()
    await c.sblocca.sblocca(richiesta(s))
    const impostazioni = new ImpostazioniRentriRegistroService(app, {} as never, logger)
    const leggi = async () =>
      (await impostazioni.leggi(s.az.tenantId)).find(r => r.registroId === s.az.registroId)
    expect(await leggi()).toMatchObject({ importatiFermi: 3, escluse: 0 })
    await c.accoda.accoda(s.az.tenantId, s.az.utenteId, s.az.registroId, [s.coda1.movimentoId])
    expect(await leggi()).toMatchObject({ importatiFermi: 2, escluse: 0 })
  })

  it('«Includi di nuovo» su un importato fermo risponde col messaggio vero e non tocca la riga', async () => {
    const s = await scenario()
    const c = casi()
    await c.sblocca.sblocca(richiesta(s))
    await expect(
      c.accoda.reincludiNellInvioAutomatico(
        s.az.tenantId,
        s.az.utenteId,
        'ADMIN',
        s.coda1.movimentoId
      )
    ).rejects.toThrow(/parte solo con «Trasmetti ora»/)
    const r = await rigaDi(s.coda1.movimentoId)
    expect([r?.stato, r?.origine, r?.esclusoIl !== null]).toEqual([
      'DA_TRASMETTERE',
      'IMPORTAZIONE',
      true,
    ])
  })

  it('il rilascio scelto lascia un audit dedicato con le righe rilasciate', async () => {
    const s = await scenario()
    const c = casi()
    await c.sblocca.sblocca(richiesta(s))
    await c.accoda.accoda(s.az.tenantId, s.az.utenteId, s.az.registroId, [s.coda2.movimentoId])
    const audit = await owner.activityLog.findMany({
      where: { tenantId: s.az.tenantId, action: 'RENTRI_REGISTRO_IMPORTATI_RILASCIATI' },
    })
    expect(audit).toHaveLength(1)
    expect(audit[0].userId).toBe(s.az.utenteId)
    expect(audit[0].metadata).toMatchObject({
      registroId: s.az.registroId,
      rilasciate: 1,
      movimentoIds: [s.coda2.movimentoId],
    })
  })

  it('«Trasmetti gli importati fermi» rilascia tutti gli importati del registro (solo ADMIN, con conferma)', async () => {
    delete process.env.RENTRI_REGISTRO_INVII_ATTIVI
    const s = await scenario()
    const c = casi()
    await c.sblocca.sblocca(richiesta(s))
    await expect(
      c.accoda.rilasciaImportatiFermi(
        s.az.tenantId,
        s.az.utenteId,
        'OPERATOR',
        s.az.registroId,
        true
      )
    ).rejects.toBeInstanceOf(RuoloNonAutorizzatoRentriError)
    await expect(
      c.accoda.rilasciaImportatiFermi(s.az.tenantId, s.az.utenteId, 'ADMIN', s.az.registroId, false)
    ).rejects.toThrow(/conferma/)
    expect((await rigaDi(s.coda1.movimentoId))?.esclusoIl).not.toBeNull()

    const esito = await c.accoda.rilasciaImportatiFermi(
      s.az.tenantId,
      s.az.utenteId,
      'ADMIN',
      s.az.registroId,
      true
    )
    expect(esito).toMatchObject({ rilasciate: 3, accodate: 0, riaccodate: 0, saltate: 0 })
    const giro = await c.trasmetti.trasmettiRegistro(s.az.tenantId, s.az.registroId)
    expect(giro).toMatchObject({ esito: 'INVIATO', trasmesse: 3 })
    expect(c.post.flat()).toEqual(
      [s.coda1.progressivo, s.coda2.progressivo, s.coda3.progressivo].sort((a, b) => a - b)
    )
    expect(c.post.flat()).not.toContain(s.giaSu.progressivo)
    expect(c.post.flat()).not.toContain(s.fuori.progressivo)
    // Un secondo clic non trova piu nulla da rilasciare.
    expect(
      await c.accoda.rilasciaImportatiFermi(
        s.az.tenantId,
        s.az.utenteId,
        'ADMIN',
        s.az.registroId,
        true
      )
    ).toMatchObject({ rilasciate: 0 })
  })

  it('percorso HTTP «Trasmetti ora» (POST trasmetti) con interruttore spento: rilascia, ma non parte nulla', async () => {
    process.env.RENTRI_REGISTRO_INVII_ATTIVI = 'false'
    const s = await scenario()
    const c = casi()
    await c.sblocca.sblocca(richiesta(s))
    const controller = new RentriRegistroController(
      c.accoda,
      c.trasmetti,
      {} as never,
      {} as never,
      {} as never,
      { haCredenziale: async () => true } as never,
      { ruoloEffettivo: async () => 'OPERATOR' } as never,
      logger
    )
    const req = { tenantId: s.az.tenantId, user: { id: s.az.utenteId } }
    const risposta = await controller.trasmettiOra(
      { registroId: s.az.registroId, movimentoIds: [s.coda2.movimentoId, s.coda1.movimentoId] },
      req
    )
    expect(risposta).toEqual({ accodate: 2, saltate: [], avvio: 'SOSPESO' })
    expect(c.client.inviaMovimenti).not.toHaveBeenCalled()
    expect((await rigaDi(s.coda1.movimentoId))?.esclusoIl).toBeNull()
    expect((await rigaDi(s.coda3.movimentoId))?.esclusoIl).not.toBeNull()
  })

  it('percorso HTTP «Trasmetti ora» con interruttore acceso: partono le scelte, in ordine di protocollo', async () => {
    delete process.env.RENTRI_REGISTRO_INVII_ATTIVI
    const s = await scenario()
    const c = casi()
    await c.sblocca.sblocca(richiesta(s))
    const controller = new RentriRegistroController(
      c.accoda,
      c.trasmetti,
      {} as never,
      {} as never,
      {} as never,
      { haCredenziale: async () => true } as never,
      { ruoloEffettivo: async () => 'OPERATOR' } as never,
      logger
    )
    const req = { tenantId: s.az.tenantId, user: { id: s.az.utenteId } }
    const risposta = await controller.trasmettiOra(
      { registroId: s.az.registroId, movimentoIds: [s.coda2.movimentoId, s.coda1.movimentoId] },
      req
    )
    expect(risposta).toEqual({ accodate: 2, saltate: [], avvio: 'AVVIATO' })
    // L'invio gira dopo la risposta: si aspetta che le due righe arrivino a TRASMESSA.
    for (let i = 0; i < 100; i++) {
      const stati = await Promise.all([s.coda1, s.coda2].map(m => rigaDi(m.movimentoId)))
      if (stati.every(r => r?.stato === 'TRASMESSA')) break
      await new Promise(r => setTimeout(r, 50))
    }
    expect(c.post.flat()).toEqual([s.coda1.progressivo, s.coda2.progressivo].sort((a, b) => a - b))
    for (const m of [s.coda1, s.coda2])
      expect((await rigaDi(m.movimentoId))?.stato).toBe('TRASMESSA')
    const ferma = await rigaDi(s.coda3.movimentoId)
    expect([ferma?.stato, ferma?.esclusoIl !== null]).toEqual(['DA_TRASMETTERE', true])
  })

  it('gli importati fermi contano nel termine E0, bloccano la chiusura (E3) e trattengono l esportazione (E7)', async () => {
    const s = await scenario()
    const c = casi()
    await soloImportatiFermi(s, c)
    const coda1 = await owner.wasteMovement.findUniqueOrThrow({
      where: { id: s.coda1.movimentoId },
      select: { registrationDate: true },
    })

    const termine = await nelTenant(s.az.tenantId, tx =>
      annotazioniPiuVecchieDaTrasmettere(tx, s.az.tenantId)
    )
    expect(termine.get(s.az.registroId)).toEqual(coda1.registrationDate)

    const chiusura = await nelTenant(s.az.tenantId, tx =>
      contaDaTrasmettereRegistro(tx, s.az.tenantId, s.az.registroId)
    )
    expect(chiusura).toEqual({ IMPORTATO_FERMO: 3 })

    const limite = await nelTenant(s.az.tenantId, tx =>
      piuVecchiaNonConfermataPerRegistro(tx, s.az.tenantId)
    )
    expect(limite.get(s.az.registroId)).toEqual(coda1.registrationDate)
  })

  it('l esclusione decisa da un ADMIN resta fuori dalla chiusura e dall esportazione (invariato)', async () => {
    const s = await scenario()
    const c = casi()
    await soloImportatiFermi(s, c)
    // Rilasciati e trasmessi a mano gli importati, resta una correzione esclusa dall'ADMIN.
    await c.accoda.dichiaraGiaSuRentri(
      s.az.tenantId,
      s.az.utenteId,
      'ADMIN',
      s.az.registroId,
      2026,
      Math.min(s.coda1.progressivo, s.coda2.progressivo, s.coda3.progressivo),
      Math.max(s.coda1.progressivo, s.coda2.progressivo, s.coda3.progressivo),
      'Trasmessi dal portale'
    )
    const corr = await correzione(s.az, s.coda1.movimentoId, s.coda1.movimentoId)
    await c.accoda.escludiDaInvioAutomatico(
      s.az.tenantId,
      s.az.utenteId,
      'ADMIN',
      corr.id,
      'Si trasmette per altra via'
    )
    const chiusura = await nelTenant(s.az.tenantId, tx =>
      contaDaTrasmettereRegistro(tx, s.az.tenantId, s.az.registroId)
    )
    expect(chiusura).toEqual({})
    const limite = await nelTenant(s.az.tenantId, tx =>
      piuVecchiaNonConfermataPerRegistro(tx, s.az.tenantId)
    )
    expect(limite.get(s.az.registroId)).toBeUndefined()
  })

  it('importato rilasciato: «Togli dalla coda» lo riporta fermo (audit), il giro non lo prende', async () => {
    delete process.env.RENTRI_REGISTRO_INVII_ATTIVI
    const s = await scenario()
    const c = casi()
    await c.sblocca.sblocca(richiesta(s))
    await c.accoda.accoda(s.az.tenantId, s.az.utenteId, s.az.registroId, [s.coda1.movimentoId])
    expect((await rigaDi(s.coda1.movimentoId))?.esclusoIl).toBeNull()

    await c.accoda.togliDallaCoda(s.az.tenantId, s.az.utenteId, s.coda1.movimentoId)
    const r = await rigaDi(s.coda1.movimentoId)
    expect([r?.stato, r?.origine, r?.motivoEsclusione, r?.esclusoDa]).toEqual([
      'DA_TRASMETTERE',
      'IMPORTAZIONE',
      'Importato: parte solo con Trasmetti ora',
      s.az.utenteId,
    ])
    expect(r?.esclusoIl).not.toBeNull()
    const audit = await owner.activityLog.findMany({
      where: { tenantId: s.az.tenantId, action: 'RENTRI_REGISTRO_IMPORTATO_FERMATO' },
    })
    expect(audit).toHaveLength(1)
    expect(audit[0].metadata).toEqual({ movimentoId: s.coda1.movimentoId })
    await c.trasmetti.trasmettiRegistro(s.az.tenantId, s.az.registroId)
    expect(c.client.inviaMovimenti).not.toHaveBeenCalled()
    // Di nuovo fermo: si rilascia come prima.
    expect(
      await c.accoda.accoda(s.az.tenantId, s.az.utenteId, s.az.registroId, [s.coda1.movimentoId])
    ).toMatchObject({ rilasciate: 1 })
  })

  it('importato rilasciato: «Escludi» risponde col messaggio vero e non tocca la riga', async () => {
    const s = await scenario()
    const c = casi()
    await c.sblocca.sblocca(richiesta(s))
    await c.accoda.accoda(s.az.tenantId, s.az.utenteId, s.az.registroId, [s.coda1.movimentoId])
    await expect(
      c.accoda.escludiDaInvioAutomatico(
        s.az.tenantId,
        s.az.utenteId,
        'ADMIN',
        s.coda1.movimentoId,
        'motivo'
      )
    ).rejects.toThrow(/già rilasciato.*«Togli dalla coda»/)
    const r = await rigaDi(s.coda1.movimentoId)
    expect([r?.stato, r?.esclusoIl]).toEqual(['DA_TRASMETTERE', null])
  })

  it('importato gia partito: «Togli dalla coda» resta 409 e non lo tocca', async () => {
    delete process.env.RENTRI_REGISTRO_INVII_ATTIVI
    const s = await scenario()
    const c = casi()
    await c.sblocca.sblocca(richiesta(s))
    await c.accoda.accoda(s.az.tenantId, s.az.utenteId, s.az.registroId, [s.coda1.movimentoId])
    await c.trasmetti.trasmettiRegistro(s.az.tenantId, s.az.registroId)
    await expect(
      c.accoda.togliDallaCoda(s.az.tenantId, s.az.utenteId, s.coda1.movimentoId)
    ).rejects.toThrow(/non è più in coda/)
    expect((await rigaDi(s.coda1.movimentoId))?.stato).toBe('TRASMESSA')
  })
})
