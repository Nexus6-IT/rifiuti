/**
 * Annullamento del lotto di import (I10, migration `20261204190000_import_annullamento`) contro un
 * Postgres reale. La funzione `annulla_lotto_import` si prova COME `wasteflow_app` (RLS ENABLE+FORCE)
 * dentro il `TenantContext`; il proprietario prepara i dati e legge cosa e' successo. La pulizia
 * cancella solo le aziende create qui, per id esatto.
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

import { randomUUID } from 'crypto'
import { partitaIvaUnica } from '../../../test-support/anagrafiche-di-test'
import { TenantContext } from '../../../core/context/tenant-context'
import {
  PrismaService,
  creaPrismaServiceApplicativo,
} from '../../../infrastructure/persistence/prisma.service'
import { chiaveLockGiacenza } from '../../registro/chiave-lock-giacenza'
import { cancellaAziendeDiProva } from '../../../test-support/cancella-azienda-di-prova'
import {
  dittaImportata,
  lottoCompleto,
  LottoCompleto,
  movimentoOrdinario,
  righeDelLotto,
} from '../../../test-support/migrazione/annullamento-di-test'
import {
  creaFirImportato,
  rapportoChiusoDiProva,
  lottoConcluso,
  movimentoPerSblocco,
  concludiLotto,
  aziendaPerSblocco,
} from '../../../test-support/migrazione/sblocco-di-test'
import { inserisciDitteImportate } from '../../../test-support/migrazione/inserisci-ditte-importate'

const MOTIVO = 'Archivio sbagliato: ricaricare dal gestionale precedente'

describe('Annullamento del lotto di import, schema — Postgres reale, ruolo wasteflow_app', () => {
  const owner = new PrismaClient({ datasourceUrl: urlProprietario })
  let app: PrismaService
  const tenantCreati: string[] = []

  const nelTenant = <R>(tenantId: string, fn: () => Promise<R>) =>
    TenantContext.run({ tenantId }, async () => await fn())

  async function nuovo(): Promise<LottoCompleto> {
    const l = await lottoCompleto(owner)
    tenantCreati.push(l.az.tenantId)
    return l
  }

  interface Esito {
    annullamentoId: string
    cancellate: Record<string, number>
  }

  /** Chiama la funzione come l'applicazione: client applicativo, contesto dell'azienda. */
  async function annulla(
    l: Pick<LottoCompleto, 'az' | 'lotto'>,
    extra: { tenantId?: string; motivo?: string | null; utente?: string | null } = {}
  ): Promise<Esito> {
    const righe = await nelTenant(
      l.az.tenantId,
      async () =>
        await app.$transaction(
          async tx =>
            await tx.$queryRaw<Array<{ r: Esito }>>`
              SELECT annulla_lotto_import(
                ${extra.tenantId ?? l.az.tenantId}::uuid, ${l.lotto}::uuid,
                ${extra.utente === undefined ? l.az.utenteId : extra.utente}::uuid,
                ${extra.motivo === undefined ? MOTIVO : extra.motivo}::text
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

  /** Sblocca il lotto con la funzione di I9 (come proprietario: nel contesto dell'azienda). */
  async function sbloccaComeI9(l: LottoCompleto) {
    const rap = await rapportoChiusoDiProva(owner, l.az, [l.lotto])
    await owner.$transaction(async tx => {
      await tx.$executeRaw`SELECT set_config('app.tenant_id', ${l.az.tenantId}, true)`
      await tx.$queryRaw`
        SELECT sblocca_importati(
          ${l.az.tenantId}::uuid, ${l.lotto}::uuid, ${rap.radiceId}::uuid, ${rap.versione}::int,
          ${l.az.utenteId}::uuid)`
    })
  }

  /**
   * Attende (max 10 s) che una sessione sia ferma su un lock dentro `annulla_lotto_import` e restituisce il
   * `locktype` su cui aspetta (da `pg_locks` non concessi): sincronizza il test sul catalogo invece che su un
   * ritardo fisso e permette di asserire QUALE lock si sta aspettando.
   */
  async function attendiAttesaSuLock(): Promise<string> {
    for (let i = 0; i < 200; i++) {
      const r = await owner.$queryRaw<Array<{ locktype: string }>>`
        SELECT l.locktype FROM pg_locks l JOIN pg_stat_activity a ON a.pid = l.pid
          WHERE NOT l.granted AND a.datname = current_database() AND a.pid <> pg_backend_pid()
            AND a.wait_event_type = 'Lock' AND a.query LIKE '%annulla_lotto_import(%'
          LIMIT 1`
      if (r.length > 0) return r[0].locktype
      await new Promise(r2 => setTimeout(r2, 50))
    }
    throw new Error('annulla_lotto_import non si e fermata su un lock entro 10 s')
  }

  let contatoreScarichi = 0
  const scaricoDiProva = (az: { tenantId: string; registroId: string }) =>
    ({
      tenantId: az.tenantId,
      registroId: az.registroId,
      progressiveYear: 2026,
      progressiveNumber: 900_000 + ++contatoreScarichi,
      type: 'SCARICO',
      movementDate: new Date('2026-04-02T10:00:00Z'),
      registrationDate: new Date('2026-04-02T10:00:00Z'),
      causale: 'PRODUZIONE_INTERNA',
      cerCode: '20 03 01',
      wastePhysicalState: 'Solido',
      quantity: 1,
      unit: 'KG',
    }) as never

  const statoLotto = async (id: string) =>
    (await owner.lottoImport.findUniqueOrThrow({ where: { id } })).stato

  beforeAll(async () => {
    app = creaPrismaServiceApplicativo()
    await app.onModuleInit()
  })

  afterAll(async () => {
    if (tenantCreati.length > 0) await cancellaAziendeDiProva(owner, tenantCreati)
    await app.onModuleDestroy()
    await owner.$disconnect()
  })

  describe('lotto annullabile', () => {
    it('cancella tutte le righe del lotto, porta il lotto ANNULLATO e scrive la traccia', async () => {
      const l = await nuovo()
      const prima = await righeDelLotto(owner, l.lotto)
      expect(prima.waste_movements).toBe(2)
      expect(prima.movimenti_trasmissione_rentri).toBe(2)
      expect(prima.ditte).toBe(3)
      expect(prima.firs).toBe(1)
      // Una riga di un'altra azienda e una non importata della stessa non si toccano.
      const altra = await nuovo()
      const ordinario = await movimentoOrdinario(owner, l.az)

      const esito = await annulla(l)

      expect(esito.cancellate).toMatchObject({
        ditte: 3,
        sedi_ditte: 3,
        produttori: 1,
        trasportatori: 1,
        destinatari: 1,
        automezzi: 1,
        giacenze_iniziali: 1,
        waste_movements: 2,
        movimenti_trasmissione_rentri: 2,
        firs: 1,
      })
      const dopo = await righeDelLotto(owner, l.lotto)
      expect(Object.values(dopo).every(v => v === 0)).toBe(true)
      expect(await statoLotto(l.lotto)).toBe('ANNULLATO')
      expect((await righeDelLotto(owner, altra.lotto)).waste_movements).toBe(2)
      expect(await owner.wasteMovement.findUnique({ where: { id: ordinario } })).not.toBeNull()

      const traccia = await owner.$queryRaw<
        Array<{
          annullato_da: string
          motivo: string
          stato_precedente: string
          conteggi: Record<string, number>
        }>
      >`SELECT annullato_da::text, motivo, stato_precedente, conteggi FROM annullamenti_lotto_import
        WHERE lotto_import_id = ${l.lotto}::uuid`
      expect(traccia).toHaveLength(1)
      expect(traccia[0]).toMatchObject({
        annullato_da: l.az.utenteId,
        motivo: MOTIVO,
        stato_precedente: 'COMPLETATO',
      })
      expect(traccia[0].conteggi.waste_movements).toBe(2)
    })

    it('un lotto FALLITO si annulla come uno COMPLETATO (con le righe gia scritte)', async () => {
      const az = await aziendaPerSblocco(owner, { ruolo: 'SUPER_ADMIN' })
      tenantCreati.push(az.tenantId)
      const lotto = await lottoConcluso(owner, az.tenantId)
      await dittaImportata(owner, az.tenantId, lotto)
      await owner.lottoImport.update({
        where: { id: lotto },
        data: { stato: 'FALLITO', errore: 'blocco 2 fallito', conclusoIl: new Date() },
      })
      const esito = await annulla({ az, lotto })
      expect(esito.cancellate).toMatchObject({ ditte: 1, sedi_ditte: 1 })
      expect(await statoLotto(lotto)).toBe('ANNULLATO')
    })

    it('un lotto senza righe si annulla (cancellate = 0)', async () => {
      const az = await aziendaPerSblocco(owner, { ruolo: 'SUPER_ADMIN' })
      tenantCreati.push(az.tenantId)
      const lotto = await lottoConcluso(owner, az.tenantId)
      await concludiLotto(owner, lotto)
      const esito = await annulla({ az, lotto })
      expect(Object.values(esito.cancellate).reduce((a, b) => a + b, 0)).toBe(0)
      expect(await statoLotto(lotto)).toBe('ANNULLATO')
    })

    it('un lotto si annulla una sola volta', async () => {
      const l = await nuovo()
      await annulla(l)
      expect(await errore(annulla(l))).toMatch(/gia annullato|WS012/)
    })
  })

  describe('lotto non annullabile', () => {
    it('IN_CORSO: rifiutato', async () => {
      const az = await aziendaPerSblocco(owner, { ruolo: 'SUPER_ADMIN' })
      tenantCreati.push(az.tenantId)
      const lotto = await lottoConcluso(owner, az.tenantId)
      expect(await errore(annulla({ az, lotto }))).toMatch(/COMPLETATO|WS011/)
      expect(await statoLotto(lotto)).toBe('IN_CORSO')
    })

    it('lotto inesistente o di un altro tenant: non trovato', async () => {
      const l = await nuovo()
      const altra = await nuovo()
      expect(await errore(annulla({ az: l.az, lotto: randomUUID() }))).toMatch(/inesistente|WS010/)
      expect(await errore(annulla({ az: l.az, lotto: altra.lotto }))).toMatch(/inesistente|WS010/)
      expect((await righeDelLotto(owner, altra.lotto)).waste_movements).toBe(2)
    })

    it('una riga sbloccata: rifiutato, nulla cambia', async () => {
      const l = await nuovo()
      await sbloccaComeI9(l)
      const messaggio = await errore(annulla(l))
      expect(messaggio).toMatch(/sbloccat|WS013/)
      expect(await statoLotto(l.lotto)).toBe('COMPLETATO')
      expect((await righeDelLotto(owner, l.lotto)).waste_movements).toBe(2)
    })

    it('anche una sola riga fuori da DA_RICONCILIARE basta a rifiutare', async () => {
      const l = await nuovo()
      // Come se un'altra via avesse portato fuori una riga (lo fa il proprietario, ma il trigger lo vieta
      // senza flag: lo si aggira solo qui, nella transazione di prova).
      await owner.$transaction(async tx => {
        await tx.$executeRaw`SELECT set_config('app.sblocco_import', ${l.lotto}, true)`
        await tx.$executeRaw`
          UPDATE movimenti_trasmissione_rentri SET stato = 'NON_TRASMISSIBILE', bloccato_invio = false
          WHERE movimento_id = ${l.movimenti[0]}::uuid`
      })
      expect(await errore(annulla(l))).toMatch(/sbloccat|WS013/)
    })

    it('un FIR gia sbloccato: rifiutato', async () => {
      const l = await nuovo()
      await owner.$transaction(async tx => {
        await tx.$executeRaw`SELECT set_config('app.sblocco_import', ${l.lotto}, true)`
        await tx.$executeRaw`UPDATE firs SET bloccato_invio = false WHERE id = ${l.fir}::uuid`
      })
      expect(await errore(annulla(l))).toMatch(/sbloccat|WS013/)
    })

    it('azienda diversa da quella attiva: rifiutato', async () => {
      const l = await nuovo()
      const altra = await nuovo()
      expect(await errore(annulla(l, { tenantId: altra.az.tenantId }))).toMatch(
        /azienda diversa|42501/
      )
      expect(await statoLotto(l.lotto)).toBe('COMPLETATO')
    })

    it('motivo mancante, vuoto o troppo corto: rifiutato', async () => {
      const l = await nuovo()
      for (const motivo of [null, '', '   ', 'no']) {
        expect(await errore(annulla(l, { motivo }))).toMatch(/motivo|WS015|22004/)
      }
      expect(await statoLotto(l.lotto)).toBe('COMPLETATO')
    })

    it('senza utente: rifiutato', async () => {
      const l = await nuovo()
      expect(await errore(annulla(l, { utente: null }))).toMatch(/parametri|22004/)
    })
  })

  describe('dipendenze: si rifiuta se qualcosa dipende dal lotto, e non si cancella nulla', () => {
    async function rifiutato(l: LottoCompleto, categoria: string) {
      const messaggio = await errore(annulla(l))
      expect(messaggio).toMatch(/dipendenze|WS014/)
      expect(messaggio).toContain(categoria)
      expect(await statoLotto(l.lotto)).toBe('COMPLETATO')
      const dopo = await righeDelLotto(owner, l.lotto)
      expect(dopo.waste_movements).toBe(2)
      expect(dopo.ditte).toBe(3)
      expect(dopo.firs).toBe(1)
      expect(dopo.movimenti_trasmissione_rentri).toBe(2)
    }

    it('una correzione (rettifica) di un movimento del lotto', async () => {
      const l = await nuovo()
      const orig = await owner.wasteMovement.findUniqueOrThrow({ where: { id: l.movimenti[0] } })
      await movimentoOrdinario(owner, l.az, {
        tipoAnnotazione: 'RETTIFICA',
        movimentoRettificatoId: orig.id,
        movimentoOriginaleId: orig.id,
        motivoAnnotazione: 'Quantita errata',
      })
      await rifiutato(l, 'correzioni')
    })

    it('un legame commerciale', async () => {
      const l = await nuovo()
      await owner.legameMovimento.create({
        data: {
          tenantId: l.az.tenantId,
          registroId: l.az.registroId,
          verso: 'CARICO',
          movimentoOriginaleId: l.movimenti[0],
          movimentoVigenteId: l.movimenti[0],
          dataMovimento: new Date('2026-03-01T00:00:00Z'),
        } as never,
      })
      await rifiutato(l, 'legami')
    })

    it('un abbinamento carico-scarico (movimento o giacenza del lotto)', async () => {
      const l = await nuovo()
      const scarico = await movimentoOrdinario(owner, l.az, { type: 'SCARICO' })
      await owner.abbinamentoCaricoScarico.create({
        data: {
          tenantId: l.az.tenantId,
          registroId: l.az.registroId,
          scaricoId: scarico,
          caricoId: l.movimenti[0],
          famiglia: '150101',
          quantita: 1,
          origine: 'AUTOMATICO',
        } as never,
      })
      await rifiutato(l, 'abbinamenti')
    })

    it('un abbinamento su una giacenza iniziale del lotto', async () => {
      const l = await nuovo()
      const scarico = await movimentoOrdinario(owner, l.az, { type: 'SCARICO' })
      await owner.abbinamentoCaricoScarico.create({
        data: {
          tenantId: l.az.tenantId,
          registroId: l.az.registroId,
          scaricoId: scarico,
          giacenzaInizialeId: l.giacenza,
          famiglia: '200301',
          quantita: 1,
          origine: 'AUTOMATICO',
        } as never,
      })
      await rifiutato(l, 'abbinamenti')
    })

    it('una ricopia di un FIR del lotto nel registro', async () => {
      const l = await nuovo()
      await movimentoOrdinario(owner, l.az, { firIdRicopia: l.fir })
      await rifiutato(l, 'ricopie')
    })

    it('un FIR del lotto collegato da un movimento di un altro lotto', async () => {
      const l = await nuovo()
      const altroLotto = await lottoConcluso(owner, l.az.tenantId, 'REGISTRO')
      await movimentoPerSblocco(owner, l.az, altroLotto)
      const m = await owner.wasteMovement.findFirstOrThrow({
        where: { lottoImportId: altroLotto },
      })
      await owner.$executeRaw`UPDATE waste_movements SET fir_id = ${l.fir}::uuid WHERE id = ${m.id}::uuid`
      await concludiLotto(owner, altroLotto)
      await rifiutato(l, 'fir_collegati')
    })

    it('una ditta del lotto usata da un cliente (record non importato)', async () => {
      const l = await nuovo()
      await owner.cliente.create({
        data: { tenantId: l.az.tenantId, dittaId: l.ditta, sedeId: l.sede } as never,
      })
      await rifiutato(l, 'non_importati:clienti')
    })

    it('una sede del lotto usata da un movimento non importato (controparte)', async () => {
      const l = await nuovo()
      await movimentoOrdinario(owner, l.az, { counterpartSedeId: l.sede })
      await rifiutato(l, 'non_importati:waste_movements')
    })

    it('una ditta del lotto con una sede non importata sotto (la cascata non la porta via)', async () => {
      const l = await nuovo()
      await owner.sedeDitta.create({
        data: {
          tenantId: l.az.tenantId,
          dittaId: l.ditta,
          via: 'Via Nuova',
          civico: '9',
          cap: '00100',
          comune: 'Roma',
          provincia: 'RM',
        },
      })
      await rifiutato(l, 'non_importati:sedi_ditte')
      expect(await owner.sedeDitta.count({ where: { dittaId: l.ditta } })).toBe(2)
    })

    it('un record di un altro lotto che dipende dal lotto (ditta di un lotto, ruolo di un altro)', async () => {
      const l = await nuovo()
      const altro = await lottoConcluso(owner, l.az.tenantId, 'ANAGRAFICHE')
      await owner.destinatario.create({
        data: {
          tenantId: l.az.tenantId,
          dittaId: l.ditta,
          sedeId: l.sede,
          numeroAutorizzazione: `AUT-ALTRO-${randomUUID().slice(0, 6)}`,
          importSource: 'LEGACY',
          legacyKey: `0001|2026|DESTINATARI|altro-${randomUUID().slice(0, 6)}`,
          lottoImportId: altro,
        } as never,
      })
      await rifiutato(l, 'altri_lotti')
    })

    it('un riferimento senza chiave esterna: un trasportatore del lotto citato da un FIR', async () => {
      const l = await nuovo()
      const altroFir = await creaFirImportato(owner, l.az, null)
      await owner.$executeRaw`
        INSERT INTO fir_transporters (fir_id, tenant_id, ordine, tipo_tratta, trasportatore_id, denominazione)
        VALUES (${altroFir}::uuid, ${l.az.tenantId}::uuid, 1, 'TERRESTRE', ${l.trasportatore}::uuid, 'Trasp')`
      await rifiutato(l, 'non_importati:fir_transporters')
    })

    it('la funzione conosce anche i riferimenti senza chiave esterna (righe di fattura, numeri FIR vidimati, tratte)', async () => {
      const riga = await owner.$queryRaw<Array<{ c: bigint }>>`
        SELECT count(*) AS c FROM information_schema.columns
        WHERE table_name = 'righe_documento_fattura' AND column_name = 'movimento_fatturato_id'`
      expect(Number(riga[0].c)).toBe(1)
      // La riga di fattura ha molti vincoli: la prova la tocca solo se esiste un documento. Qui basta
      // la cattura per catalogo: la funzione conosce la colonna (lo prova il test sul testo di sotto).
      const [def] = await owner.$queryRaw<Array<{ d: string }>>`
        SELECT pg_get_functiondef('annulla_lotto_import(uuid,uuid,uuid,text)'::regprocedure) AS d`
      expect(def.d).toContain('movimento_fatturato_id')
      expect(def.d).toContain('rentri_numeri_vidimati')
      expect(def.d).toContain('fir_transporters')
    })

    it('B1: giacenze gia consumate da uno scarico (anche non abbinato): rifiutato', async () => {
      const l = await nuovo()
      await movimentoOrdinario(owner, l.az, { type: 'SCARICO', cerCode: '20 03 01' })
      const messaggio = await errore(annulla(l))
      expect(messaggio).toMatch(/dipendenze|WS014/)
      expect(messaggio).toContain('giacenze_usate')
      expect(await statoLotto(l.lotto)).toBe('COMPLETATO')
      expect((await righeDelLotto(owner, l.lotto)).giacenze_iniziali).toBe(1)
    })

    it('B1: uno scarico di un altro CER non blocca', async () => {
      const l = await nuovo()
      await movimentoOrdinario(owner, l.az, { type: 'SCARICO', cerCode: '15 01 01' })
      await annulla(l)
      expect(await statoLotto(l.lotto)).toBe('ANNULLATO')
    })

    it('M2: una dipendenza nata mentre l annullamento aspetta fa fallire l annullamento', async () => {
      const l = await nuovo()
      let rilascia!: () => void
      const tenuta = new Promise<void>(r => (rilascia = r))
      let inserito!: () => void
      const pronto = new Promise<void>(r => (inserito = r))
      // Un'altra transazione inserisce (non conferma) un cliente su una ditta del lotto: prende il lock
      // FOR KEY SHARE sulla ditta, quindi l'annullamento (che blocca le righe del lotto) deve aspettare.
      const altra = owner.$transaction(async tx => {
        await tx.cliente.create({
          data: { tenantId: l.az.tenantId, dittaId: l.ditta, sedeId: l.sede } as never,
        })
        inserito()
        await tenuta
      })
      await pronto
      const esito = annulla(l).then(
        () => 'riuscito',
        (e: Error) => String(e.message)
      )
      await attendiAttesaSuLock()
      rilascia()
      await altra
      const r = await esito
      expect(r).toMatch(/dipendenze|WS014/)
      expect(r).toContain('non_importati:clienti')
      expect(await statoLotto(l.lotto)).toBe('COMPLETATO')
      expect(await owner.cliente.count({ where: { dittaId: l.ditta } })).toBe(1)
    })

    it('L5: un lotto IN_CORSO non passa ad ANNULLATO a mano (solo la funzione, da concluso)', async () => {
      const az = await aziendaPerSblocco(owner, { ruolo: 'SUPER_ADMIN' })
      tenantCreati.push(az.tenantId)
      const lotto = await lottoConcluso(owner, az.tenantId)
      expect(
        await errore(
          nelTenant(az.tenantId, async () =>
            app.$transaction(tx =>
              tx.$executeRawUnsafe(
                `UPDATE lotti_import SET stato = 'ANNULLATO' WHERE id = '${lotto}'`
              )
            )
          )
        )
      ).toMatch(/annull|23000|23514/)
    })
  })

  describe('G3: indici del lotto e rinforzo dell annullamento', () => {
    const TABELLE = [
      'firs',
      'waste_movements',
      'giacenze_iniziali',
      'ditte',
      'sedi_ditte',
      'produttori',
      'trasportatori',
      'destinatari',
      'automezzi',
      'addebiti',
      'clienti',
      'contratti_cliente',
      'elenchi_addebiti',
      'righe_addebito',
      'marcatori_addebiti_fatturati',
    ]

    it('3.1: ogni tabella con lotto_import_id ha l indice parziale (tenant_id, lotto_import_id)', async () => {
      const righe = await owner.$queryRaw<Array<{ tablename: string; indexdef: string }>>`
        SELECT tablename, indexdef FROM pg_indexes
          WHERE schemaname = 'public' AND indexname LIKE '%\_tenant\_lotto\_import\_idx'`
      const per = Object.fromEntries(righe.map(r => [r.tablename, r.indexdef]))
      expect(Object.keys(per).sort()).toEqual([...TABELLE].sort())
      for (const t of TABELLE) {
        expect(per[t]).toMatch(/\(tenant_id, lotto_import_id\)/)
        expect(per[t]).toMatch(/WHERE \(lotto_import_id IS NOT NULL\)/)
      }
    })

    /**
     * Piano della ricerca per lotto con i SOLI indici ammessi. Sulla tabella quasi vuota della CI i costi degli indici
     * sono quasi pari e la scelta dipende dai residui delle altre suite (righe, indici gonfi, statistiche): si
     * tolgono di mezzo gli altri indici segnandoli non validi, in una transaction sempre annullata.
     */
    async function pianoRicercaLotto(indiciAmmessi: string[]): Promise<string> {
      const annulla = new Error('rollback voluto')
      let piano = ''
      await owner
        .$transaction(async tx => {
          await tx.$executeRawUnsafe('SET LOCAL enable_seqscan = off')
          await tx.$executeRaw`
            UPDATE pg_index SET indisvalid = false
              WHERE indrelid = 'waste_movements'::regclass
                AND indexrelid::regclass::text <> ALL(${indiciAmmessi}::text[])`
          const righe = await tx.$queryRawUnsafe<Array<{ 'QUERY PLAN': string }>>(
            `EXPLAIN SELECT 1 FROM waste_movements
               WHERE tenant_id = '${randomUUID()}' AND lotto_import_id = '${randomUUID()}'`
          )
          piano = righe.map(r => r['QUERY PLAN']).join('\n')
          throw annulla
        })
        .catch(e => {
          if (e !== annulla) throw e
        })
      return piano
    }

    it('3.1: la ricerca delle righe di un lotto puo usare l indice', async () => {
      const INDICE = 'waste_movements_tenant_lotto_import_idx'
      expect(await pianoRicercaLotto([INDICE])).toContain(INDICE)
      // Prova a contrario: senza quell'indice resta la scansione della tabella.
      expect(await pianoRicercaLotto([])).toContain('Seq Scan')
      const [{ n }] = await owner.$queryRaw<Array<{ n: number }>>`
        SELECT count(*)::int AS n FROM pg_index
          WHERE indrelid = 'waste_movements'::regclass AND NOT indisvalid`
      expect(n).toBe(0)
    })

    it('3.2: uno scarico inserito mentre il lotto si annulla aspetta; poi l annullamento esce con giacenze_usate', async () => {
      const l = await nuovo()
      let rilascia!: () => void
      const tenuta = new Promise<void>(r => (rilascia = r))
      let inserito!: () => void
      const pronto = new Promise<void>(r => (inserito = r))
      // Lo scarico (stesso registro e CER della giacenza) non e' ancora confermato: prende FOR KEY SHARE sul registro.
      const altra = owner.$transaction(async tx => {
        await tx.wasteMovement.create({ data: scaricoDiProva(l.az) })
        inserito()
        await tenuta
      })
      await pronto
      let finito = false
      const esito = annulla(l).then(
        () => 'riuscito',
        (e: Error) => String(e.message)
      )
      void esito.then(() => (finito = true))
      expect(await attendiAttesaSuLock()).not.toBe('advisory')
      expect(finito).toBe(false)
      rilascia()
      await altra
      const r = await esito
      expect(r).toMatch(/dipendenze|WS014/)
      expect(r).toContain('giacenze_usate')
      expect(await statoLotto(l.lotto)).toBe('COMPLETATO')
    })

    it('3.2 (ordine inverso): lo scarico che ha gia letto la giacenza fa aspettare l annullamento, che poi esce con giacenze_usate', async () => {
      const l = await nuovo()
      let rilascia!: () => void
      const tenuta = new Promise<void>(r => (rilascia = r))
      let letto!: () => void
      const pronto = new Promise<void>(r => (letto = r))
      // Sequenza di `verificaGiacenza`: advisory della giacenza, lettura dell'apertura, (pausa), INSERT dello scarico.
      const scarico = owner.$transaction(async tx => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${chiaveLockGiacenza(l.az.registroId, '20 03 01')}))`
        const [g] = await tx.$queryRaw<Array<{ n: bigint }>>`
          SELECT count(*) AS n FROM giacenze_iniziali
            WHERE tenant_id = ${l.az.tenantId}::uuid AND registro_id = ${l.az.registroId}::uuid
              AND lotto_import_id = ${l.lotto}::uuid`
        expect(Number(g.n)).toBe(1)
        letto()
        await tenuta
        await tx.wasteMovement.create({ data: scaricoDiProva(l.az) })
      })
      await pronto
      let finito = false
      const esito = annulla(l).then(
        () => 'riuscito',
        (e: Error) => String(e.message)
      )
      void esito.then(() => (finito = true))
      // L'annullamento si ferma sull'advisory della giacenza, PRIMA di toccare registro e righe.
      expect(await attendiAttesaSuLock()).toBe('advisory')
      expect(finito).toBe(false)
      rilascia()
      await scarico
      const r = await esito
      expect(r).toMatch(/dipendenze|WS014/)
      expect(r).toContain('giacenze_usate')
      expect(await statoLotto(l.lotto)).toBe('COMPLETATO')
      expect((await righeDelLotto(owner, l.lotto)).giacenze_iniziali).toBe(1)
    })

    it('3.3: un flag di sblocco impostato a mano non passa dentro annulla_lotto_import', async () => {
      const l = await nuovo()
      const dopo = await owner.$transaction(async tx => {
        await tx.$executeRaw`SELECT set_config('app.tenant_id', ${l.az.tenantId}, true)`
        await tx.$executeRaw`SELECT set_config('app.sblocco_import', ${l.lotto}, true)`
        await tx.$queryRaw`
          SELECT annulla_lotto_import(${l.az.tenantId}::uuid, ${l.lotto}::uuid,
            ${l.az.utenteId}::uuid, ${MOTIVO}::text)`
        return await tx.$queryRaw<Array<{ s: string | null; a: string | null }>>`
          SELECT current_setting('app.sblocco_import', true) AS s,
                 current_setting('app.annullamento_import', true) AS a`
      })
      expect(dopo[0].s ?? '').toBe('')
      expect(dopo[0].a ?? '').toBe('')
    })
  })

  describe('il ruolo applicativo non aggira la funzione', () => {
    it('M1: le anagrafiche importate si eliminano come le altre (solo movimenti, FIR e giacenze sono protetti)', async () => {
      const l = await nuovo()
      await nelTenant(l.az.tenantId, async () =>
        app.$transaction(async tx => {
          await tx.$executeRawUnsafe(`DELETE FROM produttori WHERE id = '${l.produttore}'`)
          await tx.$executeRawUnsafe(`DELETE FROM destinatari WHERE id = '${l.destinatario}'`)
        })
      )
      expect((await righeDelLotto(owner, l.lotto)).produttori).toBe(0)
      // Il resto del lotto si annulla lo stesso.
      const esito = await annulla(l)
      expect(esito.cancellate).toMatchObject({ produttori: 0, destinatari: 0, waste_movements: 2 })
    })

    it('non cancella una riga importata direttamente, nemmeno con un flag impostato a mano', async () => {
      const l = await nuovo()
      for (const sql of [
        `DELETE FROM waste_movements WHERE id = '${l.movimenti[0]}'`,
        `DELETE FROM firs WHERE id = '${l.fir}'`,
        `DELETE FROM giacenze_iniziali WHERE id = '${l.giacenza}'`,
        `DELETE FROM movimenti_trasmissione_rentri WHERE movimento_id = '${l.movimenti[0]}'`,
      ]) {
        expect(
          await errore(
            nelTenant(l.az.tenantId, async () =>
              app.$transaction(async tx => {
                await tx.$executeRawUnsafe(
                  `SELECT set_config('app.annullamento_import', '${l.lotto}', true)`
                )
                // Nemmeno il flag delle pulizie di prova (vale solo per un superuser).
                await tx.$executeRawUnsafe(
                  `SELECT set_config('app.consenti_cancellazione_azienda', 'on', true)`
                )
                await tx.$executeRawUnsafe(sql)
              })
            )
          )
        ).toMatch(/importat|23514|non si cancella|permission denied|42501/)
      }
      expect((await righeDelLotto(owner, l.lotto)).waste_movements).toBe(2)
    })

    it('non porta un lotto COMPLETATO a ANNULLATO a mano, nemmeno con un flag impostato a mano', async () => {
      const l = await nuovo()
      expect(
        await errore(
          nelTenant(l.az.tenantId, async () =>
            app.$transaction(async tx => {
              await tx.$executeRawUnsafe(
                `SELECT set_config('app.annullamento_import', '${l.lotto}', true)`
              )
              await tx.$executeRawUnsafe(
                `UPDATE lotti_import SET stato = 'ANNULLATO' WHERE id = '${l.lotto}'`
              )
            })
          )
        )
      ).toMatch(/gia' concluso|23000/)
      expect(await statoLotto(l.lotto)).toBe('COMPLETATO')
    })

    it('non scrive ne modifica la traccia a mano', async () => {
      const l = await nuovo()
      await annulla(l)
      for (const sql of [
        `INSERT INTO annullamenti_lotto_import (tenant_id, lotto_import_id, annullato_da, motivo, stato_precedente, conteggi)
           VALUES ('${l.az.tenantId}', '${randomUUID()}', '${l.az.utenteId}', 'motivo di prova', 'COMPLETATO', '{}')`,
        `UPDATE annullamenti_lotto_import SET motivo = 'altro motivo' WHERE lotto_import_id = '${l.lotto}'`,
        `DELETE FROM annullamenti_lotto_import WHERE lotto_import_id = '${l.lotto}'`,
      ]) {
        await expect(
          nelTenant(l.az.tenantId, async () => app.$transaction(tx => tx.$executeRawUnsafe(sql)))
        ).rejects.toThrow()
      }
      const [r] = await owner.$queryRaw<Array<{ c: bigint }>>`
        SELECT count(*) AS c FROM annullamenti_lotto_import WHERE lotto_import_id = ${l.lotto}::uuid`
      expect(Number(r.c)).toBe(1)
    })

    it('il proprietario non cancella la traccia (trigger), e la traccia ha RLS forzata', async () => {
      const l = await nuovo()
      await annulla(l)
      await expect(
        owner.$executeRaw`DELETE FROM annullamenti_lotto_import WHERE lotto_import_id = ${l.lotto}::uuid`
      ).rejects.toThrow()
      const [r] = await owner.$queryRaw<Array<{ s: boolean; f: boolean }>>`
        SELECT relrowsecurity AS s, relforcerowsecurity AS f FROM pg_class
        WHERE relname = 'annullamenti_lotto_import'`
      expect([r.s, r.f]).toEqual([true, true])
    })

    it('il ruolo applicativo vede solo la traccia della propria azienda', async () => {
      const a = await nuovo()
      const b = await nuovo()
      await annulla(a)
      await annulla(b)
      const viste = await nelTenant(
        a.az.tenantId,
        async () =>
          await app.$transaction(
            tx =>
              tx.$queryRaw<Array<{ t: string }>>`
                SELECT tenant_id::text AS t FROM annullamenti_lotto_import`
          )
      )
      expect(viste.length).toBeGreaterThan(0)
      expect(viste.every(v => v.t === a.az.tenantId)).toBe(true)
    })
  })

  describe('atomicita', () => {
    it('se una cancellazione fallisce a meta tutto torna indietro (lotto, righe, traccia)', async () => {
      const l = await nuovo()
      // Un trigger di prova, solo per questa azienda, fa fallire la cancellazione dei destinatari: le
      // cancellazioni precedenti (movimenti, FIR, giacenze, automezzi) devono tornare indietro.
      const nome = `prova_annulla_${l.lotto.slice(0, 8)}`
      await owner.$executeRawUnsafe(
        `CREATE FUNCTION ${nome}() RETURNS trigger LANGUAGE plpgsql AS $f$ BEGIN RAISE EXCEPTION 'fallimento di prova'; END $f$`
      )
      await owner.$executeRawUnsafe(
        `CREATE TRIGGER ${nome} BEFORE DELETE ON destinatari FOR EACH ROW WHEN (OLD.tenant_id = '${l.az.tenantId}') EXECUTE FUNCTION ${nome}()`
      )
      try {
        expect(await errore(annulla(l))).toMatch(/fallimento di prova/)
      } finally {
        await owner.$executeRawUnsafe(`DROP TRIGGER ${nome} ON destinatari`)
        await owner.$executeRawUnsafe(`DROP FUNCTION ${nome}()`)
      }
      expect(await statoLotto(l.lotto)).toBe('COMPLETATO')
      const dopo = await righeDelLotto(owner, l.lotto)
      expect(dopo).toMatchObject({
        waste_movements: 2,
        movimenti_trasmissione_rentri: 2,
        firs: 1,
        giacenze_iniziali: 1,
        automezzi: 1,
        destinatari: 1,
        ditte: 3,
      })
      const [r] = await owner.$queryRaw<Array<{ c: bigint }>>`
        SELECT count(*) AS c FROM annullamenti_lotto_import WHERE lotto_import_id = ${l.lotto}::uuid`
      expect(Number(r.c)).toBe(0)
      // Tolto il guasto, lo stesso annullamento riesce.
      await annulla(l)
      expect(await statoLotto(l.lotto)).toBe('ANNULLATO')
    })
  })

  describe('ricaricamento dopo l annullamento', () => {
    it('un nuovo lotto con le stesse chiavi legacy inserisce di nuovo le righe', async () => {
      const az = await aziendaPerSblocco(owner, { ruolo: 'SUPER_ADMIN' })
      tenantCreati.push(az.tenantId)
      const partitaIva = partitaIvaUnica()
      const chiave = `0001|2026|DITTE|ricarica-${randomUUID().slice(0, 6)}`
      const carica = async (lotto: string) =>
        await nelTenant(
          az.tenantId,
          async () =>
            await app.$transaction(
              async tx =>
                await inserisciDitteImportate(
                  tx,
                  [{ legacyKey: chiave, ragioneSociale: 'Ricarica SRL', partitaIva }],
                  { tenantId: az.tenantId, lottoId: lotto } as never
                )
            )
        )
      const primo = await lottoConcluso(owner, az.tenantId, 'ANAGRAFICHE')
      expect(await carica(primo)).toBe(1)
      await concludiLotto(owner, primo)
      // Stesse chiavi mentre il primo lotto e vivo: ON CONFLICT DO NOTHING, nulla entra.
      const altroPrima = await owner.lottoImport.create({
        data: {
          tenantId: az.tenantId,
          importSource: 'LEGACY',
          archivio: 'WW00022026',
          ambito: 'ANAGRAFICHE',
          formatoStaging: 'legacy-staging/1',
          hashStaging: 'b'.repeat(64),
        },
      })
      expect(await carica(altroPrima.id)).toBe(0)

      await annulla({ az, lotto: primo })
      expect(await statoLotto(primo)).toBe('ANNULLATO')

      const secondo = await owner.lottoImport.create({
        data: {
          tenantId: az.tenantId,
          importSource: 'LEGACY',
          archivio: 'WW00012026',
          ambito: 'ANAGRAFICHE',
          formatoStaging: 'legacy-staging/1',
          hashStaging: 'c'.repeat(64),
        },
      })
      expect(await carica(secondo.id)).toBe(1)
      const ditte = await owner.ditta.findMany({ where: { legacyKey: chiave } })
      expect(ditte).toHaveLength(1)
      expect(ditte[0].lottoImportId).toBe(secondo.id)
    })
  })
})
