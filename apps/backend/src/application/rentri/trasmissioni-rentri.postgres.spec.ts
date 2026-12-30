/**
 * FIR in viaggio P12 — `fir_trasmissioni_rentri` contro un Postgres reale, collegato COME `wasteflow_app` (RLS
 * ENABLE+FORCE): isolamento fra aziende, nessuna cancellazione, chiave esterna composta, una sola trasmissione in
 * vigore per FIR e unita' locale (la nuova annulla e sostituisce la precedente) e coerenza degli stati.
 */
import { PrismaClient } from '@prisma/client'
import { urlComeRuolo } from '../../infrastructure/database/client-come-ruolo'

const urlProprietario =
  process.env.DATABASE_URL ??
  'postgresql://wasteflow:wasteflow_ci@127.0.0.1:55438/wasteflow_ci?schema=public'
process.env.DATABASE_URL = urlComeRuolo(
  'wasteflow_app',
  process.env.DB_APP_PASSWORD ?? 'wasteflow_app_dev',
  urlProprietario
)

import { TenantContext } from '../../core/context/tenant-context'
import { FIR } from '../../domain/fir/aggregates/fir.aggregate'
import { FIRPrismaRepository } from '../../infrastructure/persistence/fir-prisma.repository'
import { TrasmissioniRentriPrismaRepository } from '../../infrastructure/persistence/trasmissioni-rentri.repository'
import {
  PrismaService,
  creaPrismaServiceApplicativo,
} from '../../infrastructure/persistence/prisma.service'
import { partitaIvaUnica } from '../../test-support/anagrafiche-di-test'
import { NuovaTrasmissione } from './trasmissioni-rentri.port'
import { trovaFirPericolosiDaTrasmettere } from './fir-pericolosi-da-trasmettere'

describe('FIR in viaggio P12 — fir_trasmissioni_rentri, Postgres reale, ruolo wasteflow_app', () => {
  const owner = new PrismaClient({ datasourceUrl: urlProprietario })
  let app: PrismaService
  let repo: TrasmissioniRentriPrismaRepository
  const tenantCreati: string[] = []
  const REG = '11111111-1111-4111-8111-111111111111'
  const SITO = 'OP1234ABC000002-AB0002'

  interface Azienda {
    t: string
    fir: string
  }

  async function azienda(): Promise<Azienda> {
    const t = (
      await owner.tenant.create({
        data: { partitaIva: partitaIvaUnica(), ragioneSociale: 'Trasmissioni SRL', country: 'IT' },
      })
    ).id
    tenantCreati.push(t)
    const sigla = partitaIvaUnica()
    const utente = (
      await owner.user.create({
        data: {
          tenantId: t,
          keycloakId: `kc-tr-${sigla}`,
          fiscalCode: `TRU${sigla}`.slice(0, 16),
          firstName: 'Prova',
          lastName: 'Trasmissioni',
          email: `tr-${sigla}@example.test`,
          role: 'OPERATOR',
        },
      })
    ).id
    const fir = FIR.create({
      produttoreId: REG,
      rifiuto: { cerCode: '150110*', quantita: 100 },
      trasportatoreId: REG,
      destinatarioId: REG,
      tenantId: t,
      creatoDaUserId: utente,
    } as any)
    await new FIRPrismaRepository(owner as any, owner as any).save(fir)
    return { t, fir: fir.id }
  }

  const nelTenant = <R>(tenantId: string, fn: () => Promise<R>) =>
    TenantContext.run({ tenantId }, async () => await fn())

  const da = (a: Azienda, extra: Partial<NuovaTrasmissione> = {}): NuovaTrasmissione => ({
    firId: a.fir,
    numeroFir: 'ABCD 123456 X',
    numIscrSito: SITO,
    transazioneEstrazioneId: 'tr-1',
    xfirSha256: 'a'.repeat(64),
    codiceEer: '150110*',
    ...extra,
  })

  beforeAll(async () => {
    app = creaPrismaServiceApplicativo()
    await app.onModuleInit()
    repo = new TrasmissioniRentriPrismaRepository(app)
    const [r] = await app.$queryRaw<{ u: string }[]>`SELECT current_user AS u`
    expect(r.u).toBe('wasteflow_app')
  })

  afterAll(async () => {
    for (const t of tenantCreati) {
      try {
        await owner.fIR.deleteMany({ where: { tenantId: t } })
        await owner.user.deleteMany({ where: { tenantId: t } })
        await owner.tenant.delete({ where: { id: t } })
      } catch (e) {
        console.error(`pulizia trasmissioni: azienda ${t} non cancellata`, e)
      }
    }
    await owner.$disconnect()
    await app.$disconnect()
  })

  it('RLS ENABLE+FORCE con isolamento_azienda e sola_lettura', async () => {
    const [t] = await owner.$queryRawUnsafe<{ rls: boolean; forzata: boolean }[]>(
      `SELECT relrowsecurity AS rls, relforcerowsecurity AS forzata FROM pg_class
       WHERE relname = 'fir_trasmissioni_rentri' AND relnamespace = 'public'::regnamespace`
    )
    expect(t).toEqual({ rls: true, forzata: true })
    const policy = await owner.$queryRawUnsafe<{ policyname: string }[]>(
      `SELECT policyname FROM pg_policies WHERE tablename = 'fir_trasmissioni_rentri' ORDER BY policyname`
    )
    expect(policy.map(p => p.policyname)).toEqual(['isolamento_azienda', 'sola_lettura'])
  })

  it('una riga in errore si promuove solo se chiesto, con la data dell’ente', async () => {
    const a = await azienda()
    const e = await nelTenant(a.t, () => repo.creaEstratta(a.t, da(a)))
    await nelTenant(a.t, () => repo.segnaErrore(a.t, e.id, 'non registrata', 'ente-5'))
    expect(await nelTenant(a.t, () => repo.segnaTrasmessa(a.t, e.id, 'ente-5'))).toBeNull()

    const quando = new Date('2026-03-05T10:00:00Z')
    const t = await nelTenant(a.t, () =>
      repo.segnaTrasmessa(a.t, e.id, 'ente-5', { daErrore: true, trasmessaIl: quando })
    )
    expect(t).toMatchObject({ stato: 'TRASMESSA', errore: null, trasmessaIl: quando })
  })

  it('estrazione, invio e rilettura: ESTRATTA poi TRASMESSA con identificativo', async () => {
    const a = await azienda()
    const e = await nelTenant(a.t, () => repo.creaEstratta(a.t, da(a)))
    expect(e).toMatchObject({ stato: 'ESTRATTA', identificativoEnte: null, firId: a.fir })
    expect(await nelTenant(a.t, () => repo.inVigore(a.t, a.fir))).toBeNull()

    const t = await nelTenant(a.t, () => repo.segnaTrasmessa(a.t, e.id, 'ente-1'))
    expect(t).toMatchObject({ stato: 'TRASMESSA', identificativoEnte: 'ente-1' })
    expect(t?.trasmessaIl).toBeInstanceOf(Date)
    expect((await nelTenant(a.t, () => repo.inVigore(a.t, a.fir)))?.id).toBe(e.id)
    // Una seconda conferma sulla stessa riga non fa nulla.
    expect(await nelTenant(a.t, () => repo.segnaTrasmessa(a.t, e.id, 'ente-x'))).toBeNull()
  })

  it('una nuova trasmissione annulla e sostituisce la precedente (stesso FIR e stessa unita locale)', async () => {
    const a = await azienda()
    const e1 = await nelTenant(a.t, () => repo.creaEstratta(a.t, da(a)))
    await nelTenant(a.t, () => repo.segnaTrasmessa(a.t, e1.id, 'ente-1'))
    const e2 = await nelTenant(a.t, () => repo.creaEstratta(a.t, da(a)))
    await nelTenant(a.t, () => repo.segnaTrasmessa(a.t, e2.id, 'ente-2'))

    const vecchia = await nelTenant(a.t, () => repo.leggi(a.t, e1.id))
    expect(vecchia).toMatchObject({ stato: 'ANNULLATA', sostituitaDaId: e2.id })
    expect(vecchia?.annullataIl).toBeInstanceOf(Date)
    expect((await nelTenant(a.t, () => repo.inVigore(a.t, a.fir)))?.id).toBe(e2.id)
    expect(await nelTenant(a.t, () => repo.elencaDelFir(a.t, a.fir))).toHaveLength(2)
  })

  it('unita locali diverse non si sostituiscono fra loro', async () => {
    const a = await azienda()
    const e1 = await nelTenant(a.t, () => repo.creaEstratta(a.t, da(a)))
    await nelTenant(a.t, () => repo.segnaTrasmessa(a.t, e1.id, 'ente-1'))
    const e2 = await nelTenant(a.t, () =>
      repo.creaEstratta(a.t, da(a, { numIscrSito: 'OP1234ABC000003-AB0003' }))
    )
    await nelTenant(a.t, () => repo.segnaTrasmessa(a.t, e2.id, 'ente-2'))
    expect((await nelTenant(a.t, () => repo.leggi(a.t, e1.id)))?.stato).toBe('TRASMESSA')
  })

  it("un errore non tocca una trasmissione gia' inviata; l'annullamento vale solo per la TRASMESSA", async () => {
    const a = await azienda()
    const e = await nelTenant(a.t, () => repo.creaEstratta(a.t, da(a)))
    expect(await nelTenant(a.t, () => repo.segnaAnnullata(a.t, e.id))).toBeNull()
    const err = await nelTenant(a.t, () => repo.segnaErrore(a.t, e.id, "L'ente ha rifiutato"))
    expect(err).toMatchObject({ stato: 'ERRORE', errore: "L'ente ha rifiutato" })

    const b = await nelTenant(a.t, () => repo.creaEstratta(a.t, da(a)))
    await nelTenant(a.t, () => repo.segnaTrasmessa(a.t, b.id, 'ente-9'))
    expect(await nelTenant(a.t, () => repo.segnaErrore(a.t, b.id, 'boh'))).toBeNull()
    const annullata = await nelTenant(a.t, () => repo.segnaAnnullata(a.t, b.id))
    expect(annullata).toMatchObject({ stato: 'ANNULLATA', sostituitaDaId: null })
    expect(await nelTenant(a.t, () => repo.segnaAnnullata(a.t, b.id))).toBeNull()
  })

  it('segnaErrore con identificativo lo conserva sulla riga; inVigore puo filtrare per unita locale', async () => {
    const a = await azienda()
    const e = await nelTenant(a.t, () => repo.creaEstratta(a.t, da(a)))
    const err = await nelTenant(a.t, () =>
      repo.segnaErrore(a.t, e.id, 'accettata ma non registrata', 'ente-77')
    )
    expect(err).toMatchObject({ stato: 'ERRORE', identificativoEnte: 'ente-77' })

    const b = await nelTenant(a.t, () => repo.creaEstratta(a.t, da(a)))
    await nelTenant(a.t, () => repo.segnaTrasmessa(a.t, b.id, 'ente-78'))
    expect(await nelTenant(a.t, () => repo.inVigore(a.t, a.fir, SITO))).not.toBeNull()
    expect(
      await nelTenant(a.t, () => repo.inVigore(a.t, a.fir, 'OP1234ABC000003-AB0003'))
    ).toBeNull()
  })

  it('riservaEstratta: tre richieste in parallelo, una sola riserva e le altre IN_CORSO', async () => {
    const a = await azienda()
    const esiti = await Promise.all([
      nelTenant(a.t, () => repo.riservaEstratta(a.t, da(a), null)),
      nelTenant(a.t, () => repo.riservaEstratta(a.t, da(a), null)),
      nelTenant(a.t, () => repo.riservaEstratta(a.t, da(a), null)),
    ])
    expect(esiti.filter(e => e.esito === 'OK')).toHaveLength(1)
    expect(esiti.filter(e => e.esito === 'IN_CORSO')).toHaveLength(2)
    const righe = await nelTenant(a.t, () => repo.elencaDelFir(a.t, a.fir))
    expect(righe.filter(r => r.stato === 'ESTRATTA')).toHaveLength(1)
  })

  it('riservaEstratta: una ESTRATTA non aggiornata da 11 minuti non blocca, un altra unita locale si', async () => {
    const a = await azienda()
    const prima = await nelTenant(a.t, () => repo.riservaEstratta(a.t, da(a), null))
    if (prima.esito !== 'OK') throw new Error('attesa OK')
    expect((await nelTenant(a.t, () => repo.riservaEstratta(a.t, da(a), null))).esito).toBe(
      'IN_CORSO'
    )
    expect(
      (
        await nelTenant(a.t, () =>
          repo.riservaEstratta(a.t, da(a, { numIscrSito: 'OP1234ABC000003-AB0003' }), null)
        )
      ).esito
    ).toBe('IN_CORSO')
    await owner.$executeRawUnsafe(
      `UPDATE fir_trasmissioni_rentri SET aggiornata_il = now() - interval '11 minutes' WHERE id = $1::uuid`,
      prima.riga.id
    )
    expect((await nelTenant(a.t, () => repo.riservaEstratta(a.t, da(a), null))).esito).toBe('OK')
  })

  it('segnaIncerta: la riga resta ESTRATTA con il motivo, aggiornata_il = now() del database, e blocca il secondo invio', async () => {
    const a = await azienda()
    const r = await nelTenant(a.t, () => repo.riservaEstratta(a.t, da(a), null))
    if (r.esito !== 'OK') throw new Error('attesa OK')
    await owner.$executeRawUnsafe(
      `UPDATE fir_trasmissioni_rentri SET aggiornata_il = now() - interval '11 minutes' WHERE id = $1::uuid`,
      r.riga.id
    )
    // Con la finestra scaduta il secondo invio passerebbe: l'esito incerto la deve riaprire.
    const riga = await nelTenant(a.t, () => repo.segnaIncerta(a.t, r.riga.id, 'esito incerto'))
    expect(riga).toMatchObject({
      stato: 'ESTRATTA',
      errore: 'esito incerto',
      identificativoEnte: null,
    })
    const [t] = await owner.$queryRawUnsafe<{ vicina: boolean }[]>(
      `SELECT (now() - aggiornata_il) < interval '5 seconds' AS vicina FROM fir_trasmissioni_rentri WHERE id = $1::uuid`,
      r.riga.id
    )
    expect(t.vicina).toBe(true)
    expect((await nelTenant(a.t, () => repo.riservaEstratta(a.t, da(a), null))).esito).toBe(
      'IN_CORSO'
    )
    // Dopo la finestra di 10 minuti il blocco cade da solo.
    await owner.$executeRawUnsafe(
      `UPDATE fir_trasmissioni_rentri SET aggiornata_il = now() - interval '11 minutes' WHERE id = $1::uuid`,
      r.riga.id
    )
    expect((await nelTenant(a.t, () => repo.riservaEstratta(a.t, da(a), null))).esito).toBe('OK')
  })

  it('segnaTrasmessa chiude come ERRORE «superata» le righe ESTRATTA incerte dello stesso FIR e sito, non le altre', async () => {
    const a = await azienda()
    const incerta = await nelTenant(a.t, () => repo.creaEstratta(a.t, da(a)))
    await nelTenant(a.t, () => repo.segnaIncerta(a.t, incerta.id, 'esito incerto'))
    const altroSito = await nelTenant(a.t, () =>
      repo.creaEstratta(a.t, da(a, { numIscrSito: 'OP1234ABC000003-AB0003' }))
    )
    await nelTenant(a.t, () => repo.segnaIncerta(a.t, altroSito.id, 'esito incerto'))
    const inCorso = await nelTenant(a.t, () => repo.creaEstratta(a.t, da(a)))
    const nuova = await nelTenant(a.t, () => repo.creaEstratta(a.t, da(a)))

    await nelTenant(a.t, () => repo.segnaTrasmessa(a.t, nuova.id, 'ente-5'))

    const chiusa = await nelTenant(a.t, () => repo.leggi(a.t, incerta.id))
    expect(chiusa?.stato).toBe('ERRORE')
    expect(chiusa?.errore).toMatch(/superata/i)
    expect((await nelTenant(a.t, () => repo.leggi(a.t, altroSito.id)))?.stato).toBe('ESTRATTA')
    // Una ESTRATTA non incerta (estrazione in corso) non si tocca.
    expect((await nelTenant(a.t, () => repo.leggi(a.t, inCorso.id)))?.stato).toBe('ESTRATTA')
    expect((await nelTenant(a.t, () => repo.leggi(a.t, nuova.id)))?.stato).toBe('TRASMESSA')
  })

  it('segnaIncerta: non tocca una riga gia TRASMESSA, ERRORE o di un altra azienda; il motivo si tronca a 1000', async () => {
    const a = await azienda()
    const b = await azienda()
    const e = await nelTenant(a.t, () => repo.creaEstratta(a.t, da(a)))
    expect(await nelTenant(b.t, () => repo.segnaIncerta(b.t, e.id, 'x'))).toBeNull()
    expect(
      (await nelTenant(a.t, () => repo.segnaIncerta(a.t, e.id, 'y'.repeat(2000))))?.errore
    ).toHaveLength(1000)
    await nelTenant(a.t, () => repo.segnaTrasmessa(a.t, e.id, 'ente-1'))
    expect(await nelTenant(a.t, () => repo.segnaIncerta(a.t, e.id, 'z'))).toBeNull()
    const f = await nelTenant(a.t, () => repo.creaEstratta(a.t, da(a)))
    await nelTenant(a.t, () => repo.segnaErrore(a.t, f.id, 'rifiutata'))
    expect(await nelTenant(a.t, () => repo.segnaIncerta(a.t, f.id, 'z'))).toBeNull()
    expect((await nelTenant(a.t, () => repo.leggi(a.t, f.id)))?.errore).toBe('rifiutata')
  })

  it('riservaEstratta: collegaTransazione rinnova la finestra (un invio lungo non lascia passare il secondo)', async () => {
    const a = await azienda()
    const r = await nelTenant(a.t, () => repo.riservaEstratta(a.t, da(a), null))
    if (r.esito !== 'OK') throw new Error('attesa OK')
    await owner.$executeRawUnsafe(
      `UPDATE fir_trasmissioni_rentri SET aggiornata_il = now() - interval '11 minutes' WHERE id = $1::uuid`,
      r.riga.id
    )
    await nelTenant(a.t, () => repo.collegaTransazione(a.t, r.riga.id, 'tx-77'))
    expect((await nelTenant(a.t, () => repo.leggi(a.t, r.riga.id)))?.transazioneEstrazioneId).toBe(
      'tx-77'
    )
    expect((await nelTenant(a.t, () => repo.riservaEstratta(a.t, da(a), null))).esito).toBe(
      'IN_CORSO'
    )
  })

  it('rinnovaFinestra: porta aggiornata_il a now() del database e tiene bloccato il secondo invio', async () => {
    const a = await azienda()
    const r = await nelTenant(a.t, () => repo.riservaEstratta(a.t, da(a), null))
    if (r.esito !== 'OK') throw new Error('attesa OK')
    await owner.$executeRawUnsafe(
      `UPDATE fir_trasmissioni_rentri SET aggiornata_il = now() - interval '11 minutes' WHERE id = $1::uuid`,
      r.riga.id
    )
    await nelTenant(a.t, () => repo.rinnovaFinestra(a.t, r.riga.id))
    const [riga] = await owner.$queryRawUnsafe<{ vicina: boolean }[]>(
      `SELECT (now() - aggiornata_il) < interval '5 seconds' AS vicina FROM fir_trasmissioni_rentri WHERE id = $1::uuid`,
      r.riga.id
    )
    expect(riga.vicina).toBe(true)
    expect((await nelTenant(a.t, () => repo.riservaEstratta(a.t, da(a), null))).esito).toBe(
      'IN_CORSO'
    )
  })

  it('riservaEstratta: con la TRASMESSA in vigore cambiata sotto il blocco restituisce CAMBIATA', async () => {
    const a = await azienda()
    // B ha letto inVigore=null; nel frattempo A ha riservato e trasmesso.
    const rA = await nelTenant(a.t, () => repo.riservaEstratta(a.t, da(a), null))
    if (rA.esito !== 'OK') throw new Error('attesa OK')
    await nelTenant(a.t, () => repo.segnaTrasmessa(a.t, rA.riga.id, 'ente-A'))
    expect((await nelTenant(a.t, () => repo.riservaEstratta(a.t, da(a), null))).esito).toBe(
      'CAMBIATA'
    )
    // Con l'atteso corretto (sostituzione confermata sullo stato vero) si riserva.
    expect((await nelTenant(a.t, () => repo.riservaEstratta(a.t, da(a), rA.riga.id))).esito).toBe(
      'OK'
    )
    // Nessuna seconda TRASMESSA e nessun annullamento di quella di A senza consenso.
    expect((await nelTenant(a.t, () => repo.inVigore(a.t, a.fir)))?.id).toBe(rA.riga.id)
  })

  it('riservaEstratta: due richieste concorrenti con inVigore=null, una sola passa', async () => {
    const a = await azienda()
    const [x, y] = await Promise.all([
      nelTenant(a.t, () => repo.riservaEstratta(a.t, da(a), null)),
      nelTenant(a.t, () => repo.riservaEstratta(a.t, da(a), null)),
    ])
    expect([x.esito, y.esito].sort()).toEqual(['IN_CORSO', 'OK'])
  })

  it('riservaEstratta: due richieste parallele su unita locali diverse, una sola passa', async () => {
    const a = await azienda()
    const [x, y] = await Promise.all([
      nelTenant(a.t, () => repo.riservaEstratta(a.t, da(a), null)),
      nelTenant(a.t, () =>
        repo.riservaEstratta(a.t, da(a, { numIscrSito: 'OP1234ABC000003-AB0003' }), null)
      ),
    ])
    expect([x.esito, y.esito].sort()).toEqual(['IN_CORSO', 'OK'])
  })

  it('riservaEstratta: una TRASMESSA su un altra unita locale non attesa e CAMBIATA', async () => {
    const a = await azienda()
    const e1 = await nelTenant(a.t, () => repo.creaEstratta(a.t, da(a)))
    await nelTenant(a.t, () => repo.segnaTrasmessa(a.t, e1.id, 'ente-1'))
    const altrove = da(a, { numIscrSito: 'OP1234ABC000003-AB0003' })
    expect((await nelTenant(a.t, () => repo.riservaEstratta(a.t, altrove, null))).esito).toBe(
      'CAMBIATA'
    )
    expect((await nelTenant(a.t, () => repo.riservaEstratta(a.t, altrove, e1.id))).esito).toBe('OK')
  })

  /**
   * Il blocco sul FIR lo tiene il test: la promozione legge la riga, si ferma sul blocco (lo si vede in
   * `pg_stat_activity`) e solo allora lo stato cambia. Nessuna attesa a tempo.
   */
  async function promuoviMentre(
    a: Azienda,
    id: string,
    cambia: (tx: Pick<PrismaClient, 'firTrasmissioneRentri'>) => Promise<unknown>,
    opzioni?: { daErrore?: boolean }
  ) {
    let promozione!: Promise<Awaited<ReturnType<typeof repo.segnaTrasmessa>>>
    await owner.$transaction(
      async tx => {
        await tx.$queryRawUnsafe('SELECT 1 FROM firs WHERE id = $1::uuid FOR UPDATE', a.fir)
        promozione = nelTenant(a.t, () => repo.segnaTrasmessa(a.t, id, 'ente-mio', opzioni))
        let fermi = 0
        const limite = Date.now() + 10_000
        while (fermi === 0) {
          if (Date.now() > limite) throw new Error('la promozione non si è fermata sul blocco')
          const [r] = await owner.$queryRawUnsafe<{ n: number }[]>(
            `SELECT count(*)::int AS n FROM pg_stat_activity
             WHERE datname = current_database() AND wait_event_type = 'Lock'
               AND query LIKE '%FROM firs%FOR NO KEY UPDATE%'`
          )
          fermi = r.n
        }
        await cambia(tx)
      },
      { timeout: 20_000 }
    )
    return await promozione
  }

  it('segnaTrasmessa rilegge dopo il blocco: la riga promossa nel frattempo non si riscrive', async () => {
    const a = await azienda()
    const e = await nelTenant(a.t, () => repo.creaEstratta(a.t, da(a)))

    const esito = await promuoviMentre(a, e.id, tx =>
      tx.firTrasmissioneRentri.update({
        where: { id: e.id },
        data: { stato: 'TRASMESSA', identificativoEnte: 'ente-altro', trasmessaIl: new Date() },
      })
    )

    expect(esito).toBeNull()
    expect(await nelTenant(a.t, () => repo.leggi(a.t, e.id))).toMatchObject({
      stato: 'TRASMESSA',
      identificativoEnte: 'ente-altro',
    })
  })

  it('segnaTrasmessa: una TRASMESSA piu recente comparsa nel frattempo non si annulla', async () => {
    const a = await azienda()
    const vecchia = await nelTenant(a.t, () => repo.creaEstratta(a.t, da(a)))
    await nelTenant(a.t, () => repo.segnaErrore(a.t, vecchia.id, 'non registrata', 'ente-mio'))
    let nuovaId = ''

    const esito = await promuoviMentre(
      a,
      vecchia.id,
      async tx => {
        const nuova = await tx.firTrasmissioneRentri.create({
          data: {
            tenantId: a.t,
            firId: a.fir,
            numeroFir: 'ABCD 123456 X',
            numIscrSito: SITO,
            stato: 'TRASMESSA',
            identificativoEnte: 'ente-nuovo',
            trasmessaIl: new Date(),
            creataIl: new Date(vecchia.creataIl.getTime() + 1000),
          },
        })
        nuovaId = nuova.id
      },
      { daErrore: true }
    )

    expect(esito).toBeNull()
    expect((await nelTenant(a.t, () => repo.inVigore(a.t, a.fir)))?.id).toBe(nuovaId)
  })

  it('il codice dell’errore si scrive, e una promozione lo cancella', async () => {
    const a = await azienda()
    const e = await nelTenant(a.t, () => repo.creaEstratta(a.t, da(a)))
    const err = await nelTenant(a.t, () =>
      repo.segnaErrore(a.t, e.id, 'rifiutata', 'ente-3', 'TRASMISSIONE_NON_CONSENTITA')
    )
    expect(err?.codiceErrore).toBe('TRASMISSIONE_NON_CONSENTITA')
    const t = await nelTenant(a.t, () =>
      repo.segnaTrasmessa(a.t, e.id, 'ente-3', { daErrore: true })
    )
    expect(t).toMatchObject({ errore: null, codiceErrore: null })
  })

  it('elenco con filtri e paginazione', async () => {
    const a = await azienda()
    for (let i = 0; i < 3; i++) {
      const e = await nelTenant(a.t, () =>
        repo.creaEstratta(a.t, da(a, { numeroFir: `ABCD ${i} X` }))
      )
      if (i === 0) await nelTenant(a.t, () => repo.segnaTrasmessa(a.t, e.id, 'ente-0'))
    }
    const tutte = await nelTenant(a.t, () => repo.elenca(a.t, { perPagina: 2 }))
    expect(tutte).toMatchObject({ totale: 3, pagina: 1, perPagina: 2 })
    expect(tutte.righe).toHaveLength(2)
    const trasmesse = await nelTenant(a.t, () => repo.elenca(a.t, { stato: 'TRASMESSA' }))
    expect(trasmesse.totale).toBe(1)
    const unaFir = await nelTenant(a.t, () => repo.elenca(a.t, { numeroFir: 'ABCD 2 X' }))
    expect(unaFir.totale).toBe(1)
    const futuro = await nelTenant(a.t, () =>
      repo.elenca(a.t, { da: new Date(Date.now() + 86_400_000) })
    )
    expect(futuro.totale).toBe(0)
  })

  it("un altro tenant non vede le trasmissioni dell'azienda, nemmeno passando il tenant giusto nel filtro", async () => {
    const a = await azienda()
    const b = await azienda()
    await nelTenant(a.t, () => repo.creaEstratta(a.t, da(a)))
    expect(await nelTenant(b.t, () => repo.elencaDelFir(a.t, a.fir))).toEqual([])
    expect((await nelTenant(b.t, () => repo.elenca(a.t, {}))).totale).toBe(0)
  })

  it("con il contesto di un'altra azienda la scrittura e' rifiutata dalla RLS", async () => {
    const a = await azienda()
    const b = await azienda()
    await expect(nelTenant(b.t, () => repo.creaEstratta(a.t, da(a)))).rejects.toThrow()
  })

  it('chiave composta, stato e coerenze: rifiutati dal database', async () => {
    const a = await azienda()
    const b = await azienda()
    const base = {
      numeroFir: 'ABCD 1 X',
      numIscrSito: SITO,
      stato: 'ESTRATTA',
    }
    // FIR di un altro tenant
    await expect(
      owner.firTrasmissioneRentri.create({ data: { ...base, tenantId: b.t, firId: a.fir } })
    ).rejects.toThrow()
    await expect(
      owner.firTrasmissioneRentri.create({
        data: { ...base, tenantId: a.t, firId: a.fir, stato: 'BOH' },
      })
    ).rejects.toThrow()
    // TRASMESSA senza identificativo o senza data
    await expect(
      owner.firTrasmissioneRentri.create({
        data: { ...base, tenantId: a.t, firId: a.fir, stato: 'TRASMESSA', trasmessaIl: new Date() },
      })
    ).rejects.toThrow()
    await expect(
      owner.firTrasmissioneRentri.create({
        data: { ...base, tenantId: a.t, firId: a.fir, stato: 'TRASMESSA', identificativoEnte: 'x' },
      })
    ).rejects.toThrow()
    // ANNULLATA senza data di annullamento, o data senza ANNULLATA
    await expect(
      owner.firTrasmissioneRentri.create({
        data: { ...base, tenantId: a.t, firId: a.fir, stato: 'ANNULLATA' },
      })
    ).rejects.toThrow()
    await expect(
      owner.firTrasmissioneRentri.create({
        data: { ...base, tenantId: a.t, firId: a.fir, annullataIl: new Date() },
      })
    ).rejects.toThrow()
    // Sostituzione solo per una riga annullata, e solo da una riga dello stesso tenant.
    const altra = await owner.firTrasmissioneRentri.create({
      data: { ...base, tenantId: b.t, firId: b.fir },
    })
    await expect(
      owner.firTrasmissioneRentri.create({
        data: { ...base, tenantId: a.t, firId: a.fir, sostituitaDaId: altra.id },
      })
    ).rejects.toThrow()
    await expect(
      owner.firTrasmissioneRentri.create({
        data: {
          ...base,
          tenantId: a.t,
          firId: a.fir,
          stato: 'ANNULLATA',
          annullataIl: new Date(),
          sostituitaDaId: altra.id,
        },
      })
    ).rejects.toThrow()
    await expect(
      owner.firTrasmissioneRentri.create({
        data: { ...base, tenantId: a.t, firId: a.fir, xfirSha256: 'XYZ' },
      })
    ).rejects.toThrow()
  })

  it('due TRASMESSE per lo stesso FIR e la stessa unita locale: rifiutato dall indice unico', async () => {
    const a = await azienda()
    const dati = {
      tenantId: a.t,
      firId: a.fir,
      numeroFir: 'ABCD 1 X',
      numIscrSito: SITO,
      stato: 'TRASMESSA',
      identificativoEnte: 'x',
      trasmessaIl: new Date(),
    }
    await owner.firTrasmissioneRentri.create({ data: dati })
    await expect(owner.firTrasmissioneRentri.create({ data: dati })).rejects.toThrow()
  })

  it('trovaFirPericolosiDaTrasmettere: solo FIR pericolosi accettati senza trasmissione in vigore (query reale)', async () => {
    const a = await azienda()
    const b = await azienda()
    await owner.fIR.update({
      where: { id: a.fir },
      data: { rentriNumeroFir: 'BCDFG000001BC', rentriStatoFormulario: 'Accettato' },
    })
    // Un altro tenant con un FIR identico non compare nell'elenco di `a`.
    await owner.fIR.update({
      where: { id: b.fir },
      data: { rentriNumeroFir: 'BCDFG000002BC', rentriStatoFormulario: 'Accettato' },
    })
    const adesso = new Date()
    const elenco = () => nelTenant(a.t, () => trovaFirPericolosiDaTrasmettere(app, a.t, adesso, 5))

    const prima = await elenco()
    expect(prima).toHaveLength(1)
    expect(prima[0]).toMatchObject({
      firId: a.fir,
      numeroFir: 'BCDFG000001BC',
      oltreTermine: false,
    })

    // Non ancora accettato: fuori.
    await owner.fIR.update({
      where: { id: a.fir },
      data: { rentriStatoFormulario: 'InserimentoAccettazione' },
    })
    expect(await elenco()).toEqual([])
    await owner.fIR.update({ where: { id: a.fir }, data: { rentriStatoFormulario: 'Accettato' } })

    // Una trasmissione solo ESTRATTA non toglie l'avviso; una TRASMESSA si.
    const e = await nelTenant(a.t, () => repo.creaEstratta(a.t, da(a)))
    expect(await elenco()).toHaveLength(1)
    await nelTenant(a.t, () => repo.segnaTrasmessa(a.t, e.id, 'ente-1'))
    expect(await elenco()).toEqual([])

    // Annullata: torna da trasmettere.
    await nelTenant(a.t, () => repo.segnaAnnullata(a.t, e.id))
    expect(await elenco()).toHaveLength(1)

    // Bloccato all'invio (importato): fuori.
    await owner.fIR.update({
      where: { id: a.fir },
      data: { bloccatoInvio: true, motivoBloccoInvio: 'importato' },
    })
    expect(await elenco()).toEqual([])
  })

  it('il ruolo applicativo non cancella ne svuota la tabella, ma aggiorna', async () => {
    const a = await azienda()
    const e = await nelTenant(a.t, () => repo.creaEstratta(a.t, da(a)))
    await expect(
      nelTenant(a.t, () =>
        app.$executeRawUnsafe(`DELETE FROM fir_trasmissioni_rentri WHERE id = '${e.id}'::uuid`)
      )
    ).rejects.toThrow(/permission denied/i)
    await expect(
      nelTenant(a.t, () => app.$executeRawUnsafe(`TRUNCATE fir_trasmissioni_rentri`))
    ).rejects.toThrow(/permission denied/i)
    expect(await nelTenant(a.t, () => repo.elencaDelFir(a.t, a.fir))).toHaveLength(1)
  })
})
