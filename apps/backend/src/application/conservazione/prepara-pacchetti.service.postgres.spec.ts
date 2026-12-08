/**
 * Preparazione dei pacchetti (C5) contro un Postgres reale, COME `wasteflow_app` (RLS ENABLE+FORCE): pre-condizioni,
 * idempotenza (anche con due preparazioni insieme), regole di versione (solo dopo un ANNULLATO, mai dopo un
 * RIFIUTATO), nessun documento in due pacchetti vivi, lock sulla configurazione, RLS, numero di query fisso.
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

import { Test } from '@nestjs/testing'
import { createHash } from 'crypto'
import { TenantContext } from '../../core/context/tenant-context'
import {
  PrismaService,
  creaPrismaServiceApplicativo,
} from '../../infrastructure/persistence/prisma.service'
import { cancellaAziendeDiProva } from '../../test-support/cancella-azienda-di-prova'
import {
  creaAziendaRegistro,
  creaEsportazione,
  creaFir,
  creaXfir,
  sha,
  type OpzioniConfigurazione,
} from '../../test-support/conservazione-di-test'
import {
  PreparaPacchettiService,
  VERIFICA_MODULO_CONSERVAZIONE,
  sorgentiPredefinite,
  type EsitoPreparazione,
} from './prepara-pacchetti.service'

describe('PreparaPacchettiService — Postgres reale', () => {
  const owner = new PrismaClient({ datasourceUrl: urlProprietario })
  let app: PrismaService
  let servizio: PreparaPacchettiService
  let moduloAttivo = true
  const tenantCreati: string[] = []

  beforeAll(async () => {
    app = creaPrismaServiceApplicativo()
    await app.onModuleInit()
    const modulo = await Test.createTestingModule({
      providers: [
        PreparaPacchettiService,
        { provide: PrismaService, useValue: app },
        { provide: VERIFICA_MODULO_CONSERVAZIONE, useValue: { attivo: async () => moduloAttivo } },
      ],
    }).compile()
    servizio = modulo.get(PreparaPacchettiService)
  })
  afterAll(async () => {
    if (tenantCreati.length > 0) await cancellaAziendeDiProva(owner, tenantCreati)
    await app.onModuleDestroy()
    await owner.$disconnect()
  })
  beforeEach(() => {
    moduloAttivo = true
  })

  async function azienda(config: OpzioniConfigurazione | null = {}) {
    const s = await creaAziendaRegistro(owner, { annotazioni: 6, config: config as never })
    tenantCreati.push(s.tenantId)
    return s
  }
  const prepara = (tenantId: string, creatoDa: string | null = null) =>
    servizio.preparaAzienda(tenantId, { creatoDa })

  const pacchetti = (tenantId: string) =>
    owner.$queryRawUnsafe<
      {
        id: string
        chiave: string
        versione: number
        stato: string
        sostituisce: string | null
        tipo: string
        creato_da: string | null
      }[]
    >(
      `SELECT id::text, chiave_naturale AS chiave, versione, stato::text, sostituisce_id::text AS sostituisce,
              tipo_documento::text AS tipo, creato_da::text
         FROM pacchetti_conservazione WHERE tenant_id = $1::uuid ORDER BY chiave_naturale, versione`,
      tenantId
    )
  const conta = async (tabella: string, tenantId: string): Promise<number> =>
    (
      await owner.$queryRawUnsafe<{ n: number }[]>(
        `SELECT count(*)::int AS n FROM ${tabella} WHERE tenant_id = $1::uuid`,
        tenantId
      )
    )[0].n

  /** Porta un pacchetto DA_VERSARE a `stato` con transizioni lecite (col proprietario). */
  async function portaA(
    id: string,
    stato: 'RIFIUTATO' | 'ERRORE_VERSAMENTO' | 'ANNULLATO' | 'VERSATO' | 'CONSERVATO'
  ) {
    if (stato === 'ANNULLATO') {
      await owner.$executeRawUnsafe(
        `UPDATE pacchetti_conservazione SET stato = 'ANNULLATO', motivo_annullamento = 'MANUALE', updated_at = now() WHERE id = $1::uuid`,
        id
      )
      return
    }
    await owner.$executeRawUnsafe(
      `UPDATE pacchetti_conservazione SET stato = 'IN_VERSAMENTO', updated_at = now() WHERE id = $1::uuid`,
      id
    )
    if (stato === 'RIFIUTATO' || stato === 'ERRORE_VERSAMENTO') {
      await owner.$executeRawUnsafe(
        `UPDATE pacchetti_conservazione SET stato = $2::stato_pacchetto_conservazione, ultimo_errore_codice = 'X', updated_at = now() WHERE id = $1::uuid`,
        id,
        stato
      )
      return
    }
    await owner.$executeRawUnsafe(
      `UPDATE pacchetti_conservazione SET stato = 'VERSATO', id_versamento = 'V-1', updated_at = now() WHERE id = $1::uuid`,
      id
    )
    if (stato === 'CONSERVATO') {
      const rapporto = Buffer.from('<rapporto/>')
      await owner.$executeRawUnsafe(
        `UPDATE pacchetti_conservazione SET stato = 'CONSERVATO', rapporto = $2, rapporto_sha256 = $3, updated_at = now() WHERE id = $1::uuid`,
        id,
        rapporto,
        sha(rapporto)
      )
    }
  }

  describe('pre-condizioni', () => {
    it('modulo assente: nessun pacchetto, motivo nel risultato', async () => {
      const s = await azienda()
      await creaEsportazione(owner, s)
      moduloAttivo = false
      expect(await prepara(s.tenantId)).toMatchObject({ creati: 0, saltati: { MODULO_ASSENTE: 1 } })
      expect(await conta('pacchetti_conservazione', s.tenantId)).toBe(0)
    })

    it.each([
      ['configurazione assente', null, 'CONFIGURAZIONE_ASSENTE'],
      [
        'configurazione non verificata',
        { verificata: false, versamentoAttivo: false },
        'NON_VERIFICATA',
      ],
      ['versamento non attivo', { versamentoAttivo: false }, 'VERSAMENTO_NON_ATTIVO'],
      ['data di inizio non impostata', { dataInizio: null }, 'DATA_INIZIO_ASSENTE'],
    ] as const)('%s: nessun pacchetto', async (_nome, config, motivo) => {
      const s = await azienda(config as OpzioniConfigurazione | null)
      await creaEsportazione(owner, s)
      expect(await prepara(s.tenantId)).toMatchObject({ creati: 0, saltati: { [motivo]: 1 } })
      expect(await conta('pacchetti_conservazione', s.tenantId)).toBe(0)
    })

    it('tipo non attivo: non si prepara, gli altri si', async () => {
      const s = await azienda({ tipiAttivi: ['REGISTRO'] })
      await creaEsportazione(owner, s)
      const f = await creaFir(owner, s.tenantId, s.userId)
      await creaXfir(owner, s.tenantId, f.firId)
      const r = await prepara(s.tenantId)
      expect(r.creatiPerTipo).toEqual({ REGISTRO: 1, FIR: 0, FATTURA: 0 })
      expect(r.saltati).toMatchObject({ TIPO_NON_ATTIVO: 2 })
    })

    it('classe documentale mancante: il tipo si salta con motivo e non si scrive nessun pacchetto (M3)', async () => {
      const s = await azienda({ classi: { FIR: 'CL-FIR' } })
      await creaEsportazione(owner, s)
      const r = await prepara(s.tenantId)
      expect(r.creati).toBe(0)
      expect(r.saltati).toMatchObject({ CLASSE_NON_CONFIGURATA: 2 })
      expect(await conta('pacchetti_conservazione', s.tenantId)).toBe(0)
    })

    it('metadato obbligatorio mancante: il candidato salta con motivo, gli altri passano', async () => {
      const s = await azienda()
      await creaEsportazione(owner, s)
      // validata ma senza id della transazione di validazione: il metadato obbligatorio manca
      await creaEsportazione(owner, s, { transazione: null })
      const r = await prepara(s.tenantId)
      expect(r.creati).toBe(1)
      expect(r.saltati).toMatchObject({ METADATO_MANCANTE: 1 })
    })
  })

  describe('creazione', () => {
    it('crea il pacchetto DA_VERSARE con indice, documento, evento CREATO e dati di configurazione', async () => {
      const s = await azienda({ idArchivio: 'ARCH-9', ambiente: 'TEST' })
      const e = await creaEsportazione(owner, s)
      const r = await prepara(s.tenantId, s.userId)
      expect(r).toMatchObject({ creati: 1, creatiPerTipo: { REGISTRO: 1 }, saltati: {} })
      const [p] = await owner.$queryRawUnsafe<
        {
          id: string
          stato: string
          versione: number
          sostituisce_id: string | null
          conservatore: string
          ambiente: string
          id_archivio: string
          indice: Buffer
          indice_sha256: string
          numero_documenti: number
          dimensione_byte: bigint
          scadenza: string | null
          creato_da: string | null
        }[]
      >(
        `SELECT id::text, stato::text, versione, sostituisce_id::text, conservatore, ambiente, id_archivio, indice,
                indice_sha256, numero_documenti, dimensione_byte, scadenza_versamento::text AS scadenza, creato_da::text
           FROM pacchetti_conservazione WHERE tenant_id = $1::uuid`,
        s.tenantId
      )
      expect(p).toMatchObject({
        stato: 'DA_VERSARE',
        versione: 1,
        sostituisce_id: null,
        conservatore: 'fake',
        ambiente: 'TEST',
        id_archivio: 'ARCH-9',
        numero_documenti: 1,
        scadenza: '2027-02-28',
        creato_da: s.userId,
      })
      expect(p.indice_sha256).toBe(createHash('sha256').update(p.indice).digest('hex'))
      const [d] = await owner.$queryRawUnsafe<
        {
          sorgente_tabella: string
          sorgente_id: string
          sha256: string
          metadati: Record<string, string>
          ordine: number
        }[]
      >(
        `SELECT sorgente_tabella, sorgente_id::text, sha256, metadati, ordine FROM documenti_pacchetto_conservazione WHERE pacchetto_id = $1::uuid`,
        p.id
      )
      expect(d).toMatchObject({
        sorgente_tabella: 'esportazioni_registro_rentri',
        sorgente_id: e,
        ordine: 1,
      })
      expect(p.indice.toString('utf8')).toContain(`<sha256>${d.sha256}</sha256>`)
      expect(d.metadati).toMatchObject({
        classe_documentale: 'CL-REG',
        tipo_documentale: 'REGISTRO_RENTRI',
        versione: '1',
        tempo_conservazione_anni: '3',
        identificativo: `${p.id}:1`,
        impronta_sha256: d.sha256,
        formato: 'application/xml',
        titolare_codice_fiscale: 'RSSMRA80A01H501U',
      })
      expect(Number(p.dimensione_byte)).toBeGreaterThan(0)
      const eventi = await owner.$queryRawUnsafe<
        { tipo: string; stato_da: string | null; stato_a: string; utente_id: string | null }[]
      >(
        `SELECT tipo, stato_da::text, stato_a::text, utente_id::text FROM eventi_pacchetto_conservazione WHERE pacchetto_id = $1::uuid`,
        p.id
      )
      expect(eventi).toEqual([
        { tipo: 'CREATO', stato_da: null, stato_a: 'DA_VERSARE', utente_id: s.userId },
      ])
    })

    it('un solo giro prepara tutti e tre i tipi', async () => {
      const s = await azienda()
      await creaEsportazione(owner, s)
      const f = await creaFir(owner, s.tenantId, s.userId)
      await creaXfir(owner, s.tenantId, f.firId)
      const senzaXfir = await creaFir(owner, s.tenantId, s.userId)
      expect(senzaXfir.firId).toBeDefined()
      const r = await prepara(s.tenantId)
      expect(r.creatiPerTipo).toMatchObject({ REGISTRO: 1, FIR: 1, FATTURA: 0 })
      expect((await pacchetti(s.tenantId)).map(p => p.tipo).sort()).toEqual(['FIR', 'REGISTRO'])
    })

    it('rispetta il limite per tipo e dice quanti ne restano', async () => {
      const s = await azienda()
      for (let i = 0; i < 3; i++) await creaEsportazione(owner, s)
      const r = await servizio.preparaAzienda(s.tenantId, { creatoDa: null, limitePerTipo: 2 })
      expect(r.creati).toBe(2)
      expect(r.saltati).toMatchObject({ LIMITE_RAGGIUNTO: 1 })
      expect((await prepara(s.tenantId)).creati).toBe(1)
    })
  })

  describe('idempotenza e nessun documento due volte', () => {
    it('la seconda preparazione non crea nulla e dice GIA_PREPARATO', async () => {
      const s = await azienda()
      await creaEsportazione(owner, s)
      expect((await prepara(s.tenantId)).creati).toBe(1)
      const seconda = await prepara(s.tenantId)
      expect(seconda).toMatchObject({ creati: 0, saltati: { GIA_PREPARATO: 1 } })
      expect(await conta('pacchetti_conservazione', s.tenantId)).toBe(1)
      expect(await conta('documenti_pacchetto_conservazione', s.tenantId)).toBe(1)
      expect(await conta('eventi_pacchetto_conservazione', s.tenantId)).toBe(1)
    })

    it('due preparazioni davvero insieme (barriera dopo l`elenco): un pacchetto, un documento, un evento', async () => {
      const s = await azienda()
      for (let i = 0; i < 3; i++) await creaEsportazione(owner, s)
      // Entrambe le transazioni leggono lo stesso elenco e si fermano qui finche' non sono arrivate tutte e due:
      // poi inseriscono insieme, quindi la seconda si scontra davvero con l'INSERT della prima.
      let arrivate = 0
      let apri!: () => void
      const barriera = new Promise<void>(r => (apri = r))
      const reale = sorgentiPredefinite()
      const conBarriera = {
        ...reale,
        REGISTRO: {
          tipo: 'REGISTRO' as const,
          elenca: async (tx: never, ctx: never) => {
            const e = await reale.REGISTRO.elenca(tx, ctx)
            if (++arrivate === 2) apri()
            await barriera
            return e
          },
          costruisci: reale.REGISTRO.costruisci.bind(reale.REGISTRO),
        },
      }
      const svc = new PreparaPacchettiService(app, { attivo: async () => true }, conBarriera)
      const [a, b] = await Promise.all([
        svc.preparaAzienda(s.tenantId, { creatoDa: null }),
        svc.preparaAzienda(s.tenantId, { creatoDa: null }),
      ])
      expect(arrivate).toBe(2)
      expect(a.creati + b.creati).toBe(3)
      expect((a.saltati['GIA_PREPARATO'] ?? 0) + (b.saltati['GIA_PREPARATO'] ?? 0)).toBeGreaterThan(
        0
      )
      expect(await conta('pacchetti_conservazione', s.tenantId)).toBe(3)
      expect(await conta('documenti_pacchetto_conservazione', s.tenantId)).toBe(3)
      expect(await conta('eventi_pacchetto_conservazione', s.tenantId)).toBe(3)
    })

    it('nessun documento sorgente sta in due pacchetti non annullati', async () => {
      const s = await azienda()
      for (let i = 0; i < 2; i++) await creaEsportazione(owner, s)
      await prepara(s.tenantId)
      await prepara(s.tenantId)
      const doppi = await owner.$queryRawUnsafe<{ n: number }[]>(
        `SELECT count(*)::int AS n FROM (
           SELECT d.sorgente_tabella, d.sorgente_id FROM documenti_pacchetto_conservazione d
             JOIN pacchetti_conservazione p ON p.id = d.pacchetto_id AND p.tenant_id = d.tenant_id
            WHERE d.tenant_id = $1::uuid AND p.stato <> 'ANNULLATO'
            GROUP BY 1, 2 HAVING count(*) > 1) x`,
        s.tenantId
      )
      expect(doppi[0].n).toBe(0)
    })
  })

  describe('regole di versione', () => {
    async function conUnPacchetto() {
      const s = await azienda()
      await creaEsportazione(owner, s)
      await prepara(s.tenantId)
      const [p] = await pacchetti(s.tenantId)
      return { s, p }
    }

    it.each(['RIFIUTATO', 'ERRORE_VERSAMENTO'] as const)(
      'dopo un %s la preparazione NON crea una versione nuova (solo «Riprova», C7)',
      async stato => {
        const { s, p } = await conUnPacchetto()
        await portaA(p.id, stato)
        const r = await prepara(s.tenantId)
        expect(r).toMatchObject({ creati: 0, saltati: { DA_RIPROVARE: 1 } })
        expect(await pacchetti(s.tenantId)).toHaveLength(1)
      }
    )

    it.each(['VERSATO', 'CONSERVATO'] as const)('un pacchetto %s non si riversa', async stato => {
      const { s, p } = await conUnPacchetto()
      await portaA(p.id, stato)
      expect(await prepara(s.tenantId)).toMatchObject({ creati: 0, saltati: { GIA_PREPARATO: 1 } })
      expect(await pacchetti(s.tenantId)).toHaveLength(1)
    })

    it('dopo un ANNULLATO crea la versione 2 che lo sostituisce; poi la catena segue le stesse regole', async () => {
      const { s, p } = await conUnPacchetto()
      await portaA(p.id, 'ANNULLATO')
      const r = await prepara(s.tenantId)
      expect(r.pacchetti).toMatchObject([{ versione: 2 }])
      const dopo = await pacchetti(s.tenantId)
      expect(dopo.map(x => [x.versione, x.stato, x.sostituisce])).toEqual([
        [1, 'ANNULLATO', null],
        [2, 'DA_VERSARE', p.id],
      ])
      const [ev] = await owner.$queryRawUnsafe<{ codice: string; messaggio: string }[]>(
        `SELECT codice, messaggio FROM eventi_pacchetto_conservazione WHERE pacchetto_id = $1::uuid`,
        dopo[1].id
      )
      expect(ev).toEqual({
        codice: 'SOSTITUISCE_ANNULLATO',
        messaggio: expect.stringContaining(p.id),
      })
      // la versione 2 rifiutata: nessuna versione 3
      await portaA(dopo[1].id, 'RIFIUTATO')
      expect((await prepara(s.tenantId)).saltati).toMatchObject({ DA_RIPROVARE: 1 })
      expect(await pacchetti(s.tenantId)).toHaveLength(2)
    })

    it('P1: un pacchetto CONSERVATO in TEST non blocca la preparazione in PRODUZIONE (e viceversa)', async () => {
      const { s, p } = await conUnPacchetto()
      await portaA(p.id, 'CONSERVATO')
      const ambienti = () =>
        owner.$queryRawUnsafe<{ ambiente: string; versione: number; stato: string }[]>(
          `SELECT ambiente, versione, stato::text FROM pacchetti_conservazione
            WHERE tenant_id = $1::uuid ORDER BY ambiente DESC, versione`,
          s.tenantId
        )
      const passaA = (ambiente: string) =>
        owner.$executeRawUnsafe(
          `UPDATE configurazioni_conservazione SET ambiente = $2 WHERE tenant_id = $1::uuid`,
          s.tenantId,
          ambiente
        )
      await passaA('PRODUZIONE')
      expect(await prepara(s.tenantId)).toMatchObject({ creati: 1 })
      expect(await ambienti()).toEqual([
        { ambiente: 'TEST', versione: 1, stato: 'CONSERVATO' },
        { ambiente: 'PRODUZIONE', versione: 1, stato: 'DA_VERSARE' },
      ])
      // Ripreparando in PRODUZIONE non si ripete; tornando a TEST il CONSERVATO di TEST resta tale.
      expect(await prepara(s.tenantId)).toMatchObject({ creati: 0, saltati: { GIA_PREPARATO: 1 } })
      await passaA('TEST')
      expect(await prepara(s.tenantId)).toMatchObject({ creati: 0, saltati: { GIA_PREPARATO: 1 } })
      expect(await ambienti()).toHaveLength(2)
    })

    it('due ANNULLATO di fila: versione 3 che sostituisce la 2', async () => {
      const { s, p } = await conUnPacchetto()
      await portaA(p.id, 'ANNULLATO')
      await prepara(s.tenantId)
      const [, v2] = await pacchetti(s.tenantId)
      await portaA(v2.id, 'ANNULLATO')
      await prepara(s.tenantId)
      const tutti = await pacchetti(s.tenantId)
      expect(tutti.map(x => [x.versione, x.sostituisce])).toEqual([
        [1, null],
        [2, p.id],
        [3, v2.id],
      ])
    })

    it('il documento di un pacchetto annullato torna in un pacchetto nuovo, senza doppioni fra i vivi', async () => {
      const { s, p } = await conUnPacchetto()
      await portaA(p.id, 'ANNULLATO')
      await prepara(s.tenantId)
      const righe = await owner.$queryRawUnsafe<{ stato: string }[]>(
        `SELECT p.stato::text FROM documenti_pacchetto_conservazione d
           JOIN pacchetti_conservazione p ON p.id = d.pacchetto_id AND p.tenant_id = d.tenant_id
          WHERE d.tenant_id = $1::uuid ORDER BY p.versione`,
        s.tenantId
      )
      expect(righe.map(r => r.stato)).toEqual(['ANNULLATO', 'DA_VERSARE'])
    })
  })

  describe('FIR: versioni dell`xFIR', () => {
    it('lo stesso xFIR (stesso hash) non genera un pacchetto nuovo; una versione nuova si, con chiave propria', async () => {
      const s = await azienda()
      const f = await creaFir(owner, s.tenantId, s.userId)
      const x1 = await creaXfir(owner, s.tenantId, f.firId, {
        testo: 'uno',
        scaricatoIl: new Date('2026-02-01T00:00:00Z'),
      })
      expect((await prepara(s.tenantId)).creatiPerTipo.FIR).toBe(1)
      // riscaricato con lo stesso contenuto: il repository aggiorna solo `scaricato_il`
      await owner.$executeRawUnsafe(
        `UPDATE fir_xfir_rentri SET scaricato_il = now() WHERE id = $1::uuid`,
        x1.id
      )
      expect(await prepara(s.tenantId)).toMatchObject({ creati: 0, saltati: { GIA_PREPARATO: 1 } })
      const [primo] = await pacchetti(s.tenantId)
      await portaA(primo.id, 'CONSERVATO')
      // l'ente restituisce un xFIR diverso (sha diverso): nuova versione dell'archivio
      const x2 = await creaXfir(owner, s.tenantId, f.firId, {
        testo: 'due',
        scaricatoIl: new Date(Date.now() + 3_600_000),
      })
      const r = await prepara(s.tenantId)
      expect(r.creati).toBe(1)
      const tutti = await pacchetti(s.tenantId)
      // l'ordine per chiave dipende dagli uuid casuali: si cerca per chiave, mai per posizione
      const chiave1 = `FIR:formulario:${f.firId}:${x1.id}`
      const chiave2 = `FIR:formulario:${f.firId}:${x2.id}`
      expect(tutti.map(p => p.chiave).sort()).toEqual([chiave1, chiave2].sort())
      const nuovo = tutti.find(p => p.chiave === chiave2)
      if (!nuovo) throw new Error('pacchetto della versione nuova assente')
      expect(nuovo).toMatchObject({ versione: 1, sostituisce: null })
      const [ev] = await owner.$queryRawUnsafe<{ tipo: string; messaggio: string }[]>(
        `SELECT tipo, messaggio FROM eventi_pacchetto_conservazione WHERE pacchetto_id = $1::uuid`,
        nuovo.id
      )
      expect(ev.tipo).toBe('CREATO')
      expect(ev.messaggio).toContain(primo.id)
    })
  })

  describe('lock sulla configurazione', () => {
    it('una modifica della configurazione in corso blocca la preparazione, che poi legge quella nuova', async () => {
      const s = await azienda()
      await creaEsportazione(owner, s)
      let rilascia!: () => void
      const via = new Promise<void>(r => (rilascia = r))
      let bloccoPreso!: () => void
      const preso = new Promise<void>(r => (bloccoPreso = r))
      const modifica = owner.$transaction(async tx => {
        // come la PUT di C4: aggiorna la configurazione (lock di scrittura sulla riga) e la lascia aperta
        await tx.$executeRawUnsafe(
          `UPDATE configurazioni_conservazione SET tipi_attivi = '{}', versione = versione + 1, updated_at = now() WHERE tenant_id = $1::uuid`,
          s.tenantId
        )
        bloccoPreso()
        await via
      })
      await preso
      let finito = false
      const giro = prepara(s.tenantId).then(r => {
        finito = true
        return r
      })
      await new Promise(r => setTimeout(r, 1500))
      expect(finito).toBe(false)
      rilascia()
      await modifica
      const r: EsitoPreparazione = await giro
      expect(r.creati).toBe(0)
      expect(r.saltati).toMatchObject({ TIPO_NON_ATTIVO: 3 })
      expect(await conta('pacchetti_conservazione', s.tenantId)).toBe(0)
    })

    it('mentre prepara tiene la configurazione in lock di lettura: una modifica non passa', async () => {
      const s = await azienda()
      let dentro!: () => void
      const siEntrato = new Promise<void>(r => (dentro = r))
      let sblocca!: () => void
      const fermo = new Promise<void>(r => (sblocca = r))
      const finta = (tipo: 'REGISTRO' | 'FIR' | 'FATTURA') => ({
        tipo,
        elenca: async () => {
          if (tipo === 'REGISTRO') {
            dentro()
            await fermo
          }
          return { candidati: [], esclusi: {} }
        },
        costruisci: async () => [],
      })
      const svc = new PreparaPacchettiService(
        app,
        { attivo: async () => true },
        { REGISTRO: finta('REGISTRO'), FIR: finta('FIR'), FATTURA: finta('FATTURA') }
      )
      const giro = svc.preparaAzienda(s.tenantId, { creatoDa: null })
      await siEntrato
      let errore = ''
      try {
        await owner.$transaction(async tx => {
          await tx.$executeRawUnsafe(`SET LOCAL lock_timeout = '500ms'`)
          await tx.$executeRawUnsafe(
            `UPDATE configurazioni_conservazione SET versione = versione + 1, updated_at = now() WHERE tenant_id = $1::uuid`,
            s.tenantId
          )
        })
      } catch (e) {
        errore = String((e as Error).message)
      }
      sblocca()
      await giro
      expect(errore).toMatch(/lock timeout|55P03/)
    })
  })

  describe('RLS', () => {
    it('l`azienda B non vede i pacchetti di A; senza azienda nel contesto non si vede nulla', async () => {
      const a = await azienda()
      const b = await azienda()
      await creaEsportazione(owner, a)
      await prepara(a.tenantId)
      const daB = await TenantContext.run({ tenantId: b.tenantId }, async () =>
        app.$transaction(
          async tx =>
            tx.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM pacchetti_conservazione`
        )
      )
      expect(daB[0].n).toBe(0)
      const daA = await TenantContext.run({ tenantId: a.tenantId }, async () =>
        app.$transaction(
          async tx =>
            tx.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM pacchetti_conservazione`
        )
      )
      expect(daA[0].n).toBe(1)
      const senza = await app.$queryRaw<
        { n: number }[]
      >`SELECT count(*)::int AS n FROM pacchetti_conservazione`
      expect(senza[0].n).toBe(0)
    })

    it('preparare B non crea nulla in A', async () => {
      const a = await azienda()
      const b = await azienda()
      await creaEsportazione(owner, a)
      expect((await prepara(b.tenantId)).creati).toBe(0)
      expect(await conta('pacchetti_conservazione', a.tenantId)).toBe(0)
    })
  })

  describe('numero di query', () => {
    /** Conta le query raw della transazione (`$queryRaw*`, `$executeRaw*`). */
    function contaQuery() {
      let n = 0
      const contato = {
        $transaction: <R>(fn: (tx: never) => Promise<R>, opz?: object) =>
          app.$transaction(
            tx =>
              fn(
                new Proxy(tx, {
                  get(t, prop) {
                    const v = (t as unknown as Record<string | symbol, unknown>)[prop]
                    if (typeof v !== 'function') return v
                    const conteggiata = [
                      '$queryRaw',
                      '$queryRawUnsafe',
                      '$executeRaw',
                      '$executeRawUnsafe',
                    ].includes(String(prop))
                    return (...a: unknown[]) => {
                      if (conteggiata) n++
                      return (v as (...x: unknown[]) => unknown).apply(t, a)
                    }
                  },
                }) as never
              ),
            opz as never
          ),
      }
      return { prisma: contato, n: () => n }
    }

    async function giroConN(numero: number): Promise<number> {
      const s = await azienda()
      for (let i = 0; i < numero; i++) {
        const f = await creaFir(owner, s.tenantId, s.userId)
        await creaXfir(owner, s.tenantId, f.firId)
        await creaEsportazione(owner, s)
      }
      const c = contaQuery()
      const svc = new PreparaPacchettiService(c.prisma as never, { attivo: async () => true })
      const r = await svc.preparaAzienda(s.tenantId, { creatoDa: null })
      expect(r.creati).toBe(numero * 2)
      return c.n()
    }

    it('le query non dipendono dal numero di sorgenti (1 contro 30 per tipo)', async () => {
      const una = await giroConN(1)
      const molte = await giroConN(30)
      expect(molte).toBe(una)
    }, 120_000)
  })

  it('un pacchetto ripreparato dopo ANNULLATO ha un id diverso e un indice con la sua versione', async () => {
    const s = await azienda()
    await creaEsportazione(owner, s)
    await prepara(s.tenantId)
    const [v1] = await pacchetti(s.tenantId)
    await portaA(v1.id, 'ANNULLATO')
    await prepara(s.tenantId)
    const [, v2] = await pacchetti(s.tenantId)
    expect(v2.id).not.toBe(v1.id)
    const [i] = await owner.$queryRawUnsafe<{ indice: Buffer }[]>(
      `SELECT indice FROM pacchetti_conservazione WHERE id = $1::uuid`,
      v2.id
    )
    expect(i.indice.toString('utf8')).toContain('<versione>2</versione>')
  })
})
