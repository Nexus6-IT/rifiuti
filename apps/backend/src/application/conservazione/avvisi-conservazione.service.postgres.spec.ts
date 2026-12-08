/**
 * Avvisi della conservazione (C9) contro un Postgres reale, COME `wasteflow_app` (RLS FORCE): una notifica per
 * pacchetto e per motivo agli ADMIN (deduplicata con l'evento NOTIFICATO), soglie di tempo, scadenza del registro,
 * esclusioni della preparazione (solo conteggi), ANNULLATO e pacchetti dell'altro ambiente fuori da tutto.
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
import { randomUUID } from 'crypto'
import type { StatoPacchetto } from '../../domain/conservazione/codici'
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
  type OpzioniConfigurazione,
} from '../../test-support/conservazione-di-test'
import { AvvisiConservazioneService } from './avvisi-conservazione.service'
import { PreparaPacchettiService, VERIFICA_MODULO_CONSERVAZIONE } from './prepara-pacchetti.service'
import { RiprovaPacchettoService } from './riprova-pacchetto.service'

const MINUTO = 60_000
const ORA = 60 * MINUTO
const GIORNO = 24 * ORA

describe('AvvisiConservazioneService — Postgres reale', () => {
  const owner = new PrismaClient({ datasourceUrl: urlProprietario })
  let app: PrismaService
  let avvisi: AvvisiConservazioneService
  let prepara: PreparaPacchettiService
  let riprova: RiprovaPacchettoService
  const tenantCreati: string[] = []
  const T0 = new Date('2026-06-15T12:00:00.000Z')

  beforeAll(async () => {
    app = creaPrismaServiceApplicativo()
    await app.onModuleInit()
    const modulo = await Test.createTestingModule({
      providers: [
        AvvisiConservazioneService,
        PreparaPacchettiService,
        RiprovaPacchettoService,
        { provide: PrismaService, useValue: app },
        { provide: VERIFICA_MODULO_CONSERVAZIONE, useValue: { attivo: async () => true } },
      ],
    }).compile()
    avvisi = modulo.get(AvvisiConservazioneService)
    prepara = modulo.get(PreparaPacchettiService)
    riprova = modulo.get(RiprovaPacchettoService)
  })
  afterAll(async () => {
    if (tenantCreati.length > 0) await cancellaAziendeDiProva(owner, tenantCreati)
    await app.onModuleDestroy()
    await owner.$disconnect()
  })

  interface Az {
    tenantId: string
    registroId: string
    userId: string
    admin: string[]
  }

  /** Azienda con un registro, la configurazione, due ADMIN (+ l'OPERATOR del registro, che non riceve nulla). */
  async function azienda(config: OpzioniConfigurazione | null = {}): Promise<Az> {
    const s = await creaAziendaRegistro(owner, { annotazioni: 3, config: config as never })
    tenantCreati.push(s.tenantId)
    const admin: string[] = []
    for (const i of [0, 1]) {
      const n = randomUUID().slice(0, 8)
      const u = await owner.user.create({
        data: {
          tenantId: s.tenantId,
          keycloakId: `kc-avvisi-${n}`,
          fiscalCode: `AVV${n}${i}`.slice(0, 16),
          firstName: 'Avvisi',
          lastName: `A${i}`,
          email: `avvisi-${n}@example.test`,
          role: 'ADMIN',
        },
      })
      admin.push(u.id)
    }
    return { ...s, admin }
  }

  /** Crea un pacchetto REGISTRO con la preparazione vera (una esportazione = un pacchetto). */
  async function pacchettoRegistro(az: Az): Promise<string> {
    await creaEsportazione(owner, az)
    const e = await prepara.preparaAzienda(az.tenantId, { creatoDa: null })
    expect(e.creati).toBe(1)
    return e.pacchetti[0].id
  }

  const PERCORSO: Record<StatoPacchetto, StatoPacchetto[]> = {
    DA_VERSARE: [],
    IN_VERSAMENTO: ['IN_VERSAMENTO'],
    INCERTO: ['IN_VERSAMENTO', 'INCERTO'],
    VERSATO: ['IN_VERSAMENTO', 'VERSATO'],
    CONSERVATO: ['IN_VERSAMENTO', 'VERSATO', 'CONSERVATO'],
    RIFIUTATO: ['IN_VERSAMENTO', 'RIFIUTATO'],
    ERRORE_VERSAMENTO: ['IN_VERSAMENTO', 'ERRORE_VERSAMENTO'],
    ANNULLATO: ['ANNULLATO'],
  }

  /** Porta il pacchetto in `stato` e fissa `updated_at` a `da` (l'istante di ingresso nello stato). */
  async function portaA(
    id: string,
    stato: StatoPacchetto,
    da: Date = new Date(T0.getTime() - 5 * GIORNO),
    rapportoCorrisponde: boolean | null = null
  ): Promise<void> {
    for (const a of PERCORSO[stato]) {
      await owner.$executeRawUnsafe(
        `UPDATE pacchetti_conservazione SET
           stato = $2::stato_pacchetto_conservazione,
           id_versamento = CASE WHEN $2 IN ('VERSATO','CONSERVATO') THEN COALESCE(id_versamento, 'VERS-1') ELSE id_versamento END,
           rapporto = CASE WHEN $2 = 'CONSERVATO' THEN COALESCE(rapporto, '\\x41'::bytea) ELSE rapporto END,
           rapporto_sha256 = CASE WHEN $2 = 'CONSERVATO' THEN COALESCE(rapporto_sha256, encode(sha256('\\x41'::bytea), 'hex')) ELSE rapporto_sha256 END,
           rapporto_corrisponde = CASE WHEN $2 = 'CONSERVATO' THEN $3::boolean ELSE rapporto_corrisponde END,
           motivo_annullamento = CASE WHEN $2 = 'ANNULLATO' THEN 'MANUALE' ELSE motivo_annullamento END,
           ultimo_errore_codice = CASE WHEN $2 IN ('RIFIUTATO','ERRORE_VERSAMENTO') THEN 'E_PROVA' ELSE ultimo_errore_codice END
         WHERE id = $1::uuid`,
        id,
        a,
        rapportoCorrisponde
      )
    }
    await owner.$executeRawUnsafe(
      `UPDATE pacchetti_conservazione SET updated_at = $2::timestamptz WHERE id = $1::uuid`,
      id,
      da
    )
  }

  const notifiche = (tenantId: string, tipo?: string) =>
    owner.$queryRawUnsafe<
      {
        user_id: string
        type: string
        title: string
        message: string
        severity: string
        related_entity_id: string | null
        related_entity_type: string | null
      }[]
    >(
      `SELECT user_id::text, type::text, title, message, severity::text, related_entity_id::text,
              related_entity_type
         FROM notifications WHERE tenant_id = $1::uuid AND ($2::text IS NULL OR type::text = $2)
        ORDER BY created_at, title`,
      tenantId,
      tipo ?? null
    )

  const eventiNotificato = (pacchettoId: string) =>
    owner.$queryRawUnsafe<{ codice: string }[]>(
      `SELECT codice FROM eventi_pacchetto_conservazione
        WHERE pacchetto_id = $1::uuid AND tipo = 'NOTIFICATO' ORDER BY creato_il`,
      pacchettoId
    )

  describe('avvisi per pacchetto', () => {
    it.each([
      ['ERRORE_VERSAMENTO', 'ERRORE_VERSAMENTO'],
      ['RIFIUTATO', 'RIFIUTATO'],
    ] as const)(
      '%s: una notifica per ADMIN (non per l OPERATOR), evento NOTIFICATO, secondo giro nessuna nuova',
      async (stato, codice) => {
        const az = await azienda()
        const id = await pacchettoRegistro(az)
        await portaA(id, stato)

        const r1 = await avvisi.giroAzienda(az.tenantId, T0)
        expect(r1.avvisiPacchetto).toBe(1)
        const n = await notifiche(az.tenantId)
        expect(n).toHaveLength(2)
        expect(n.map(x => x.user_id).sort()).toEqual([...az.admin].sort())
        expect(n[0]).toMatchObject({
          type: 'CONSERVAZIONE_VERSAMENTO_FALLITO',
          severity: 'ERROR',
          related_entity_type: 'PacchettoConservazione',
          related_entity_id: id,
        })
        expect(await eventiNotificato(id)).toEqual([{ codice }])

        const r2 = await avvisi.giroAzienda(az.tenantId, T0)
        expect(r2.avvisiPacchetto).toBe(0)
        expect(await notifiche(az.tenantId)).toHaveLength(2)
        expect(await eventiNotificato(id)).toHaveLength(1)
      }
    )

    it('INCERTO da 59 minuti: niente; da 61: una notifica, una sola volta', async () => {
      const az = await azienda()
      const id = await pacchettoRegistro(az)
      await portaA(id, 'INCERTO', new Date(T0.getTime() - 59 * MINUTO))
      expect((await avvisi.giroAzienda(az.tenantId, T0)).avvisiPacchetto).toBe(0)
      expect(await notifiche(az.tenantId)).toHaveLength(0)

      await owner.$executeRawUnsafe(
        `UPDATE pacchetti_conservazione SET updated_at = $2::timestamptz WHERE id = $1::uuid`,
        id,
        new Date(T0.getTime() - 61 * MINUTO)
      )
      expect((await avvisi.giroAzienda(az.tenantId, T0)).avvisiPacchetto).toBe(1)
      expect(await notifiche(az.tenantId)).toHaveLength(2)
      expect((await avvisi.giroAzienda(az.tenantId, T0)).avvisiPacchetto).toBe(0)
      expect(await eventiNotificato(id)).toEqual([{ codice: 'INCERTO' }])
    })

    it('VERSATO senza rapporto: a 47 ore niente, a 49 ore una notifica', async () => {
      const az = await azienda()
      const id = await pacchettoRegistro(az)
      await portaA(id, 'VERSATO', new Date(T0.getTime() - 47 * ORA))
      expect((await avvisi.giroAzienda(az.tenantId, T0)).avvisiPacchetto).toBe(0)

      await owner.$executeRawUnsafe(
        `UPDATE pacchetti_conservazione SET updated_at = $2::timestamptz WHERE id = $1::uuid`,
        id,
        new Date(T0.getTime() - 49 * ORA)
      )
      expect((await avvisi.giroAzienda(az.tenantId, T0)).avvisiPacchetto).toBe(1)
      expect(await eventiNotificato(id)).toEqual([{ codice: 'VERSATO_SENZA_RAPPORTO' }])
      expect((await avvisi.giroAzienda(az.tenantId, T0)).avvisiPacchetto).toBe(0)
    })

    it('CONSERVATO con rapporto non corrispondente: avviso; con rapporto corrispondente: niente', async () => {
      const az = await azienda()
      const storto = await pacchettoRegistro(az)
      const giusto = await pacchettoRegistro(az)
      await portaA(storto, 'CONSERVATO', undefined, false)
      await portaA(giusto, 'CONSERVATO', undefined, true)
      expect((await avvisi.giroAzienda(az.tenantId, T0)).avvisiPacchetto).toBe(1)
      const n = await notifiche(az.tenantId)
      expect(new Set(n.map(x => x.related_entity_id))).toEqual(new Set([storto]))
      expect(await eventiNotificato(storto)).toEqual([{ codice: 'RAPPORTO_NON_CORRISPONDENTE' }])
      expect(await eventiNotificato(giusto)).toEqual([])
    })

    it('uno stesso pacchetto con motivi diversi nel tempo riceve un avviso per motivo', async () => {
      const az = await azienda()
      const id = await pacchettoRegistro(az)
      await portaA(id, 'VERSATO', new Date(T0.getTime() - 60 * ORA))
      await avvisi.giroAzienda(az.tenantId, T0)
      await owner.$executeRawUnsafe(
        `UPDATE pacchetti_conservazione SET stato = 'CONSERVATO', rapporto = '\\x41'::bytea,
           rapporto_sha256 = encode(sha256('\\x41'::bytea), 'hex'), rapporto_corrisponde = false WHERE id = $1::uuid`,
        id
      )
      await avvisi.giroAzienda(az.tenantId, T0)
      expect((await eventiNotificato(id)).map(e => e.codice)).toEqual([
        'VERSATO_SENZA_RAPPORTO',
        'RAPPORTO_NON_CORRISPONDENTE',
      ])
    })

    it('ANNULLATO e DA_VERSARE non fanno mai rumore, nemmeno se vecchi', async () => {
      const az = await azienda()
      await creaEsportazione(owner, az)
      await creaEsportazione(owner, az)
      const e = await prepara.preparaAzienda(az.tenantId, { creatoDa: null })
      expect(e.creati).toBe(2)
      const [annullato, attesa] = e.pacchetti.map(p => p.id)
      await portaA(annullato, 'ANNULLATO')
      await owner.$executeRawUnsafe(
        `UPDATE pacchetti_conservazione SET updated_at = $2::timestamptz WHERE id = $1::uuid`,
        attesa,
        new Date(T0.getTime() - 90 * GIORNO)
      )
      const r = await avvisi.giroAzienda(az.tenantId, T0)
      expect(r).toMatchObject({ avvisiPacchetto: 0, avvisiScadenza: 0 })
      expect(await notifiche(az.tenantId)).toHaveLength(0)
    })

    it('un RIFIUTATO gia sostituito da «Riprova» non e piu un problema', async () => {
      const az = await azienda()
      const id = await pacchettoRegistro(az)
      await portaA(id, 'RIFIUTATO')
      await riprova.riprova(az.tenantId, az.admin[0], id)
      expect((await avvisi.giroAzienda(az.tenantId, T0)).avvisiPacchetto).toBe(0)
      expect(await notifiche(az.tenantId)).toHaveLength(0)
    })

    it('conta solo l ambiente CORRENTE: dopo un cambio di ambiente i pacchetti dell altro non avvisano', async () => {
      const az = await azienda({ ambiente: 'TEST' })
      const id = await pacchettoRegistro(az)
      await portaA(id, 'ERRORE_VERSAMENTO')
      await owner.$executeRawUnsafe(
        `UPDATE configurazioni_conservazione SET ambiente = 'PRODUZIONE' WHERE tenant_id = $1::uuid`,
        az.tenantId
      )
      expect((await avvisi.giroAzienda(az.tenantId, T0)).avvisiPacchetto).toBe(0)
      await owner.$executeRawUnsafe(
        `UPDATE configurazioni_conservazione SET ambiente = 'TEST' WHERE tenant_id = $1::uuid`,
        az.tenantId
      )
      expect((await avvisi.giroAzienda(az.tenantId, T0)).avvisiPacchetto).toBe(1)
    })

    it('senza ADMIN non scrive nulla (ne evento ne notifiche): l avviso parte quando l ADMIN c e', async () => {
      const az = await azienda()
      await owner.$executeRawUnsafe(
        `UPDATE users SET role = 'OPERATOR' WHERE tenant_id = $1::uuid`,
        az.tenantId
      )
      const id = await pacchettoRegistro(az)
      await portaA(id, 'ERRORE_VERSAMENTO')
      expect((await avvisi.giroAzienda(az.tenantId, T0)).avvisiPacchetto).toBe(0)
      expect(await eventiNotificato(id)).toEqual([])
      await owner.$executeRawUnsafe(
        `UPDATE users SET role = 'ADMIN' WHERE id = $1::uuid`,
        az.admin[0]
      )
      expect((await avvisi.giroAzienda(az.tenantId, T0)).avvisiPacchetto).toBe(1)
    })

    it('senza configurazione (azienda mai attivata) non fa nulla', async () => {
      const az = await azienda(null)
      expect(await avvisi.giroAzienda(az.tenantId, T0)).toEqual({
        avvisiPacchetto: 0,
        avvisiScadenza: 0,
        avvisiEsclusioni: 0,
      })
    })

    it('due giri in parallelo sulla stessa azienda: un solo avviso per pacchetto', async () => {
      const az = await azienda()
      const id = await pacchettoRegistro(az)
      await portaA(id, 'ERRORE_VERSAMENTO')
      await Promise.all([avvisi.giroAzienda(az.tenantId, T0), avvisi.giroAzienda(az.tenantId, T0)])
      expect(await eventiNotificato(id)).toHaveLength(1)
      expect(await notifiche(az.tenantId)).toHaveLength(2)
    })

    it('isolamento: i pacchetti di un azienda non producono avvisi per un altra', async () => {
      const a = await azienda()
      const b = await azienda()
      await portaA(await pacchettoRegistro(a), 'ERRORE_VERSAMENTO')
      expect((await avvisi.giroAzienda(b.tenantId, T0)).avvisiPacchetto).toBe(0)
      expect(await notifiche(b.tenantId)).toHaveLength(0)
    })

    it('il testo non contiene dati dei documenti (ne chiave naturale ne id dell esportazione)', async () => {
      const az = await azienda()
      const id = await pacchettoRegistro(az)
      await portaA(id, 'ERRORE_VERSAMENTO')
      await avvisi.giroAzienda(az.tenantId, T0)
      const [chiave] = await owner.$queryRawUnsafe<{ chiave_naturale: string }[]>(
        `SELECT chiave_naturale FROM pacchetti_conservazione WHERE id = $1::uuid`,
        id
      )
      for (const n of await notifiche(az.tenantId)) {
        expect(n.message).not.toContain(chiave.chiave_naturale)
        expect(n.title + n.message).not.toContain(chiave.chiave_naturale.split(':')[1])
      }
    })
  })

  describe('registro in scadenza', () => {
    async function conScadenza(az: Az, giorniAllaScadenza: number): Promise<string> {
      const id = await pacchettoRegistro(az)
      const scadenza = new Date(T0.getTime() + giorniAllaScadenza * GIORNO)
      await owner.$executeRawUnsafe(
        `UPDATE pacchetti_conservazione SET scadenza_versamento = $2::date WHERE id = $1::uuid`,
        id,
        scadenza
      )
      return id
    }
    const inScadenza = (tenantId: string) => notifiche(tenantId, 'CONSERVAZIONE_IN_SCADENZA')

    it('a 31 giorni dalla scadenza niente, a 30 una notifica per ADMIN, una volta sola', async () => {
      const az = await azienda()
      const id = await conScadenza(az, 31)
      expect((await avvisi.giroAzienda(az.tenantId, T0)).avvisiScadenza).toBe(0)
      expect(await inScadenza(az.tenantId)).toHaveLength(0)

      await owner.$executeRawUnsafe(
        `UPDATE pacchetti_conservazione SET scadenza_versamento = $2::date WHERE id = $1::uuid`,
        id,
        new Date(T0.getTime() + 30 * GIORNO)
      )
      expect((await avvisi.giroAzienda(az.tenantId, T0)).avvisiScadenza).toBe(1)
      const n = await inScadenza(az.tenantId)
      expect(n).toHaveLength(2)
      expect(n[0]).toMatchObject({
        type: 'CONSERVAZIONE_IN_SCADENZA',
        related_entity_type: 'RegistroRentri',
        related_entity_id: az.registroId,
      })
      expect(n[0].title).toContain('2026')
      expect((await avvisi.giroAzienda(az.tenantId, T0)).avvisiScadenza).toBe(0)
      expect(
        (await avvisi.giroAzienda(az.tenantId, new Date(T0.getTime() + 5 * GIORNO))).avvisiScadenza
      ).toBe(0)
      expect(await inScadenza(az.tenantId)).toHaveLength(2)
    })

    it('se tutti i pacchetti dell anno sono CONSERVATI non avvisa; con uno non conservato si', async () => {
      const az = await azienda()
      const a = await conScadenza(az, 10)
      const b = await conScadenza(az, 10)
      await portaA(a, 'CONSERVATO', undefined, true)
      await portaA(b, 'CONSERVATO', undefined, true)
      expect((await avvisi.giroAzienda(az.tenantId, T0)).avvisiScadenza).toBe(0)

      const az2 = await azienda()
      const c = await conScadenza(az2, 10)
      const d = await conScadenza(az2, 10)
      await portaA(c, 'CONSERVATO', undefined, true)
      expect(d).toBeDefined()
      expect((await avvisi.giroAzienda(az2.tenantId, T0)).avvisiScadenza).toBe(1)
    })

    it('un pacchetto ANNULLATO non fa scattare l avviso', async () => {
      const az = await azienda()
      await portaA(await conScadenza(az, 5), 'ANNULLATO')
      expect((await avvisi.giroAzienda(az.tenantId, T0)).avvisiScadenza).toBe(0)
    })

    it('un RIFIUTATO sostituito da una versione CONSERVATA non conta come non conservato', async () => {
      const az = await azienda()
      const id = await conScadenza(az, 5)
      await portaA(id, 'RIFIUTATO')
      const nuovo = await riprova.riprova(az.tenantId, az.admin[0], id)
      await portaA(nuovo.id, 'CONSERVATO', undefined, true)
      expect((await avvisi.giroAzienda(az.tenantId, T0)).avvisiScadenza).toBe(0)
    })

    it('solo l ambiente corrente', async () => {
      const az = await azienda({ ambiente: 'TEST' })
      await conScadenza(az, 5)
      await owner.$executeRawUnsafe(
        `UPDATE configurazioni_conservazione SET ambiente = 'PRODUZIONE' WHERE tenant_id = $1::uuid`,
        az.tenantId
      )
      expect((await avvisi.giroAzienda(az.tenantId, T0)).avvisiScadenza).toBe(0)
    })
  })

  describe('documenti esclusi dalla preparazione', () => {
    const esclusioni = (tenantId: string) => notifiche(tenantId, 'CONSERVAZIONE_VERSAMENTO_FALLITO')

    it('formulari senza xFIR: un avviso con il conteggio, uguale al giro dopo = nessun avviso, conteggio cambiato = nuovo', async () => {
      const az = await azienda()
      await creaFir(owner, az.tenantId, az.userId)
      await creaFir(owner, az.tenantId, az.userId)
      const r1 = await avvisi.giroAzienda(az.tenantId, T0)
      expect(r1.avvisiEsclusioni).toBe(1)
      const n = await esclusioni(az.tenantId)
      expect(n).toHaveLength(2)
      expect(n[0].message).toContain('2')
      expect(n[0].related_entity_type).toBe('ConservazioneEsclusione')
      expect((await avvisi.giroAzienda(az.tenantId, T0)).avvisiEsclusioni).toBe(0)

      await creaFir(owner, az.tenantId, az.userId)
      expect((await avvisi.giroAzienda(az.tenantId, T0)).avvisiEsclusioni).toBe(1)
      expect(await esclusioni(az.tenantId)).toHaveLength(4)
    })

    it('un FIR con xFIR non e un buco', async () => {
      const az = await azienda()
      const f = await creaFir(owner, az.tenantId, az.userId)
      await creaXfir(owner, az.tenantId, f.firId)
      expect((await avvisi.giroAzienda(az.tenantId, T0)).avvisiEsclusioni).toBe(0)
    })

    it('metadato obbligatorio mancante: avviso con il conteggio, senza dati del documento', async () => {
      const az = await azienda()
      await creaEsportazione(owner, az)
      await creaEsportazione(owner, az, { transazione: null })
      const r = await avvisi.giroAzienda(az.tenantId, T0)
      expect(r.avvisiEsclusioni).toBe(1)
      const [n] = await esclusioni(az.tenantId)
      expect(n.message).toMatch(/1/)
      expect(n.message).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-/)
      // l'esportazione valida non e stata preparata dall'avviso: la sola lettura non scrive pacchetti
      const [{ n: pacchetti }] = await owner.$queryRawUnsafe<{ n: number }[]>(
        `SELECT count(*)::int AS n FROM pacchetti_conservazione WHERE tenant_id = $1::uuid`,
        az.tenantId
      )
      expect(pacchetti).toBe(0)
    })

    it('classe documentale mancante: avviso con il numero di tipi', async () => {
      const az = await azienda({ classi: { FIR: 'CL-FIR' } })
      expect((await avvisi.giroAzienda(az.tenantId, T0)).avvisiEsclusioni).toBe(1)
      const [n] = await esclusioni(az.tenantId)
      expect(n.message).toContain('2')
    })

    it.each([
      ['configurazione non verificata', { verificata: false, versamentoAttivo: false }],
      ['versamento non attivo', { versamentoAttivo: false }],
      ['data di inizio assente', { dataInizio: null }],
    ] as const)(
      '%s: la preparazione non parte, quindi nessun avviso di esclusione',
      async (_n, config) => {
        const az = await azienda(config as OpzioniConfigurazione)
        await creaFir(owner, az.tenantId, az.userId)
        expect((await avvisi.giroAzienda(az.tenantId, T0)).avvisiEsclusioni).toBe(0)
      }
    )

    it('tipo non attivo: non conta come buco', async () => {
      const az = await azienda({ tipiAttivi: ['REGISTRO'] })
      await creaFir(owner, az.tenantId, az.userId)
      expect((await avvisi.giroAzienda(az.tenantId, T0)).avvisiEsclusioni).toBe(0)
    })
  })
})
