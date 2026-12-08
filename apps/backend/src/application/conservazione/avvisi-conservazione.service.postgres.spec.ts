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
import { EsclusioniConservazioneStore } from './esclusioni-conservazione.store'
import { PreparaPacchettiService, VERIFICA_MODULO_CONSERVAZIONE } from './prepara-pacchetti.service'
import { RiprovaPacchettoService } from './riprova-pacchetto.service'

const MINUTO = 60_000
const ORA = 60 * MINUTO
const GIORNO = 24 * ORA

/** Sostituisce Redis: stessa interfaccia del registro dei conteggi di esclusione. */
class StoreInMemoria {
  /** Simula Redis non raggiungibile. */
  guasto = false
  private controlla(): void {
    if (this.guasto) throw new Error('redis giu')
  }
  private conteggi = new Map<string, Record<string, number>>()
  private avvisati = new Map<string, number>()
  salva(tenantId: string, c: Record<string, number>): Promise<void> {
    this.controlla()
    this.conteggi.set(tenantId, c)
    return Promise.resolve()
  }
  leggi(tenantId: string): Promise<Record<string, number> | null> {
    this.controlla()
    return Promise.resolve(this.conteggi.get(tenantId) ?? null)
  }
  leggiAvvisato(tenantId: string, motivo: string): Promise<number | null> {
    this.controlla()
    return Promise.resolve(this.avvisati.get(`${tenantId}:${motivo}`) ?? null)
  }
  scriviAvvisato(tenantId: string, motivo: string, n: number | null): Promise<void> {
    this.controlla()
    if (n === null) this.avvisati.delete(`${tenantId}:${motivo}`)
    else this.avvisati.set(`${tenantId}:${motivo}`, n)
    return Promise.resolve()
  }
}

describe('AvvisiConservazioneService — Postgres reale', () => {
  const owner = new PrismaClient({ datasourceUrl: urlProprietario })
  let app: PrismaService
  let avvisi: AvvisiConservazioneService
  let prepara: PreparaPacchettiService
  let riprova: RiprovaPacchettoService
  let store: StoreInMemoria
  const tenantCreati: string[] = []
  const T0 = new Date('2026-06-15T12:00:00.000Z')

  beforeAll(async () => {
    app = creaPrismaServiceApplicativo()
    await app.onModuleInit()
    store = new StoreInMemoria()
    const modulo = await Test.createTestingModule({
      providers: [
        AvvisiConservazioneService,
        { provide: EsclusioniConservazioneStore, useValue: store },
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
    rapportoCorrisponde: boolean | null = null,
    codiceErrore = 'E_PROVA'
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
           ultimo_errore_codice = CASE WHEN $2 IN ('RIFIUTATO','ERRORE_VERSAMENTO') THEN $4 ELSE ultimo_errore_codice END
         WHERE id = $1::uuid`,
        id,
        a,
        rapportoCorrisponde,
        codiceErrore
      )
    }
    // Come C6: ogni transizione scrive il suo evento, con l'istante di ingresso nello stato...
    for (const a of PERCORSO[stato]) await eventoStato(id, a, da)
    // ...e la riga viene poi «toccata» dalla riconciliazione (updated_at = adesso) senza cambiare stato (M1).
    await owner.$executeRawUnsafe(
      `UPDATE pacchetti_conservazione SET updated_at = $2::timestamptz WHERE id = $1::uuid`,
      id,
      T0
    )
  }

  const TIPO_EVENTO: Record<StatoPacchetto, string> = {
    DA_VERSARE: 'RIPROVATO',
    IN_VERSAMENTO: 'PRENOTATO',
    INCERTO: 'INCERTO',
    VERSATO: 'VERSATO',
    CONSERVATO: 'RAPPORTO_RICEVUTO',
    RIFIUTATO: 'RIFIUTATO',
    ERRORE_VERSAMENTO: 'ERRORE',
    ANNULLATO: 'ANNULLATO',
  }
  /** Scrive l'evento di ingresso in `stato` all'istante `quando`. */
  async function eventoStato(id: string, stato: StatoPacchetto, quando: Date): Promise<void> {
    await owner.$executeRawUnsafe(
      `INSERT INTO eventi_pacchetto_conservazione (tenant_id, pacchetto_id, tipo, stato_a, creato_il)
       SELECT tenant_id, id, $2, $3::stato_pacchetto_conservazione, $4::timestamptz
         FROM pacchetti_conservazione WHERE id = $1::uuid`,
      id,
      TIPO_EVENTO[stato],
      stato,
      quando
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
        WHERE pacchetto_id = $1::uuid AND tipo = 'NOTIFICATO' ORDER BY ordine`,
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
      const recente = await pacchettoRegistro(az)
      await portaA(recente, 'INCERTO', new Date(T0.getTime() - 59 * MINUTO))
      expect((await avvisi.giroAzienda(az.tenantId, T0)).avvisiPacchetto).toBe(0)
      expect(await notifiche(az.tenantId)).toHaveLength(0)

      const vecchio = await pacchettoRegistro(az)
      await portaA(vecchio, 'INCERTO', new Date(T0.getTime() - 61 * MINUTO))
      expect((await avvisi.giroAzienda(az.tenantId, T0)).avvisiPacchetto).toBe(1)
      expect(await notifiche(az.tenantId)).toHaveLength(2)
      expect((await avvisi.giroAzienda(az.tenantId, T0)).avvisiPacchetto).toBe(0)
      expect(await eventiNotificato(vecchio)).toEqual([{ codice: 'INCERTO' }])
      expect(await eventiNotificato(recente)).toEqual([])
    })

    it('M1: un giro di riconciliazione che tocca la riga senza cambiare stato non sposta la soglia', async () => {
      const az = await azienda()
      const id = await pacchettoRegistro(az)
      await portaA(id, 'INCERTO', new Date(T0.getTime() - 120 * MINUTO))
      // portaA ha gia' toccato la riga (updated_at = T0); ancora un tocco con tentativi e versione_riga
      await owner.$executeRawUnsafe(
        `UPDATE pacchetti_conservazione SET tentativi = tentativi + 1, versione_riga = versione_riga + 1,
           updated_at = $2::timestamptz WHERE id = $1::uuid`,
        id,
        T0
      )
      expect((await avvisi.giroAzienda(az.tenantId, T0)).avvisiPacchetto).toBe(1)
    })

    it('severita: ERROR per errore e rifiutato, WARNING per incerto, rapporto non corrispondente e senza rapporto', async () => {
      const az = await azienda()
      const casi: [StatoPacchetto, string][] = [
        ['ERRORE_VERSAMENTO', 'ERROR'],
        ['RIFIUTATO', 'ERROR'],
        ['INCERTO', 'WARNING'],
        ['VERSATO', 'WARNING'],
        ['CONSERVATO', 'WARNING'],
      ]
      const atteso = new Map<string, string>()
      for (const [stato, gravita] of casi) {
        const id = await pacchettoRegistro(az)
        await portaA(id, stato, new Date(T0.getTime() - 60 * ORA), false)
        atteso.set(id, gravita)
      }
      await avvisi.giroAzienda(az.tenantId, T0)
      const n = await notifiche(az.tenantId)
      expect(n).toHaveLength(casi.length * 2)
      for (const x of n) expect(x.severity).toBe(atteso.get(x.related_entity_id as string))
    })

    it('Redis giu: gli avvisi per pacchetto e la scadenza partono lo stesso, saltano solo quelli delle esclusioni', async () => {
      const az = await azienda()
      const id = await pacchettoRegistro(az)
      await owner.$executeRawUnsafe(
        `UPDATE pacchetti_conservazione SET scadenza_versamento = $2::date WHERE id = $1::uuid`,
        id,
        new Date(T0.getTime() + 5 * GIORNO)
      )
      await portaA(id, 'ERRORE_VERSAMENTO')
      store.guasto = true
      try {
        const r = await avvisi.giroAzienda(az.tenantId, T0)
        expect(r).toEqual({ avvisiPacchetto: 1, avvisiScadenza: 1, avvisiEsclusioni: 0 })
      } finally {
        store.guasto = false
      }
      expect(await notifiche(az.tenantId)).toHaveLength(4)
    })

    it('VERSATO senza rapporto: a 47 ore niente, a 49 ore una notifica', async () => {
      const az = await azienda()
      const recente = await pacchettoRegistro(az)
      await portaA(recente, 'VERSATO', new Date(T0.getTime() - 47 * ORA))
      expect((await avvisi.giroAzienda(az.tenantId, T0)).avvisiPacchetto).toBe(0)

      const vecchio = await pacchettoRegistro(az)
      await portaA(vecchio, 'VERSATO', new Date(T0.getTime() - 49 * ORA))
      expect((await avvisi.giroAzienda(az.tenantId, T0)).avvisiPacchetto).toBe(1)
      expect(await eventiNotificato(vecchio)).toEqual([{ codice: 'VERSATO_SENZA_RAPPORTO' }])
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
      expect(attesa).toBeDefined()
      const r = await avvisi.giroAzienda(az.tenantId, T0)
      expect(r).toMatchObject({ avvisiPacchetto: 0, avvisiScadenza: 0 })
      expect(await notifiche(az.tenantId)).toHaveLength(0)
    })

    it('un RIFIUTATO o ERRORE_VERSAMENTO annullato dalla riconciliazione (TIPO_DISATTIVATO, SORGENTE_SUPERATA) non fa rumore', async () => {
      for (const [da, motivo] of [
        ['RIFIUTATO', 'TIPO_DISATTIVATO'],
        ['RIFIUTATO', 'SORGENTE_SUPERATA'],
        ['ERRORE_VERSAMENTO', 'TIPO_DISATTIVATO'],
        ['ERRORE_VERSAMENTO', 'SORGENTE_SUPERATA'],
      ] as const) {
        const az = await azienda()
        const id = await pacchettoRegistro(az)
        await portaA(id, da)
        await owner.$executeRawUnsafe(
          `UPDATE pacchetti_conservazione SET stato = 'ANNULLATO', motivo_annullamento = $2 WHERE id = $1::uuid`,
          id,
          motivo
        )
        const r = await avvisi.giroAzienda(az.tenantId, T0)
        expect(r).toMatchObject({ avvisiPacchetto: 0, avvisiScadenza: 0 })
        expect(await notifiche(az.tenantId)).toHaveLength(0)
      }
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
        severity: 'WARNING',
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

  describe('documenti esclusi dalla preparazione (conteggi del giro di preparazione, M2)', () => {
    const esclusioni = (tenantId: string) => notifiche(tenantId, 'CONSERVAZIONE_VERSAMENTO_FALLITO')
    const snapshot = (tenantId: string, c: Record<string, number>) => store.salva(tenantId, c)

    it('senza conteggi del giro di preparazione non avvisa e non legge le sorgenti', async () => {
      const az = await azienda()
      await creaFir(owner, az.tenantId, az.userId)
      expect((await avvisi.giroAzienda(az.tenantId, T0)).avvisiEsclusioni).toBe(0)
    })

    it('avvisa quando il conteggio SALE; a conteggio uguale o piu basso tace; una sola notifica viva per ADMIN e motivo', async () => {
      const az = await azienda()
      await snapshot(az.tenantId, { METADATO_MANCANTE: 2 })
      expect((await avvisi.giroAzienda(az.tenantId, T0)).avvisiEsclusioni).toBe(1)
      let n = await esclusioni(az.tenantId)
      expect(n).toHaveLength(2)
      expect(n[0].message).toMatch(/^2 /)
      expect(n[0].related_entity_type).toBe('ConservazioneEsclusione')
      expect(n[0].severity).toBe('WARNING')
      expect((await avvisi.giroAzienda(az.tenantId, T0)).avvisiEsclusioni).toBe(0)

      // sale a 3: nuovo avviso che SOSTITUISCE il vecchio (non si accumulano)
      await snapshot(az.tenantId, { METADATO_MANCANTE: 3 })
      expect((await avvisi.giroAzienda(az.tenantId, T0)).avvisiEsclusioni).toBe(1)
      n = await esclusioni(az.tenantId)
      expect(n).toHaveLength(2)
      expect(n.every(x => x.message.startsWith('3 '))).toBe(true)

      // scende a 1: nessun avviso, il testo vivo si aggiorna al conteggio vero
      await snapshot(az.tenantId, { METADATO_MANCANTE: 1 })
      expect((await avvisi.giroAzienda(az.tenantId, T0)).avvisiEsclusioni).toBe(0)
      n = await esclusioni(az.tenantId)
      expect(n).toHaveLength(2)
      expect(n.every(x => x.message.startsWith('1 '))).toBe(true)

      // torna a 3: e' un aumento rispetto a 1, quindi avvisa (A -> B -> A non resta muto)
      await snapshot(az.tenantId, { METADATO_MANCANTE: 3 })
      expect((await avvisi.giroAzienda(az.tenantId, T0)).avvisiEsclusioni).toBe(1)
    })

    it('un motivo nuovo avvisa, e ogni motivo ha la sua notifica viva', async () => {
      const az = await azienda()
      await snapshot(az.tenantId, { METADATO_MANCANTE: 1 })
      await avvisi.giroAzienda(az.tenantId, T0)
      await snapshot(az.tenantId, { METADATO_MANCANTE: 1, CLASSE_NON_CONFIGURATA: 2 })
      expect((await avvisi.giroAzienda(az.tenantId, T0)).avvisiEsclusioni).toBe(1)
      expect(await esclusioni(az.tenantId)).toHaveLength(4)
    })

    it('conteggio a zero: l avviso vivo si chiude e un nuovo problema avvisa di nuovo', async () => {
      const az = await azienda()
      await snapshot(az.tenantId, { METADATO_MANCANTE: 2 })
      await avvisi.giroAzienda(az.tenantId, T0)
      await snapshot(az.tenantId, {})
      expect((await avvisi.giroAzienda(az.tenantId, T0)).avvisiEsclusioni).toBe(0)
      expect(await esclusioni(az.tenantId)).toHaveLength(0)
      await snapshot(az.tenantId, { METADATO_MANCANTE: 1 })
      expect((await avvisi.giroAzienda(az.tenantId, T0)).avvisiEsclusioni).toBe(1)
    })

    it('se gli ADMIN cancellano l avviso, a conteggio invariato non torna ogni ora', async () => {
      const az = await azienda()
      await snapshot(az.tenantId, { METADATO_MANCANTE: 2 })
      await avvisi.giroAzienda(az.tenantId, T0)
      await owner.$executeRawUnsafe(
        `DELETE FROM notifications WHERE tenant_id = $1::uuid`,
        az.tenantId
      )
      expect((await avvisi.giroAzienda(az.tenantId, T0)).avvisiEsclusioni).toBe(0)
      expect(await esclusioni(az.tenantId)).toHaveLength(0)
    })

    it('SHA_NON_CORRISPONDE (segnale di manomissione) avvisa, senza dati dei documenti', async () => {
      const az = await azienda()
      await snapshot(az.tenantId, { SHA_NON_CORRISPONDE: 1 })
      expect((await avvisi.giroAzienda(az.tenantId, T0)).avvisiEsclusioni).toBe(1)
      const [n] = await esclusioni(az.tenantId)
      expect(n.title).toMatch(/impront/i)
      expect(n.message).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-/)
    })

    it('FIR_SENZA_XFIR con tolleranza sull emissione, non su updated_at: la riconciliazione RENTRI lo tocca ogni 6 ore', async () => {
      const az = await azienda()
      // emesso da poco, ma `updated_at` vecchio: non conta (la tolleranza non guarda updated_at)
      const recente = await creaFir(owner, az.tenantId, az.userId)
      await owner.$executeRawUnsafe(
        `UPDATE firs SET submitted_at = now(), updated_at = now() - interval '72 hours' WHERE id = $1::uuid`,
        recente.firId
      )
      await snapshot(az.tenantId, { FIR_SENZA_XFIR: 1 })
      expect((await avvisi.giroAzienda(az.tenantId, new Date())).avvisiEsclusioni).toBe(0)

      // emesso da 49 ore, `updated_at` toccato un'ora fa (riconciliazione): conta
      const vecchio = await creaFir(owner, az.tenantId, az.userId)
      await owner.$executeRawUnsafe(
        `UPDATE firs SET submitted_at = now() - interval '49 hours', updated_at = now() - interval '1 hour',
                rentri_last_reconciled_at = now() - interval '1 hour' WHERE id = $1::uuid`,
        vecchio.firId
      )
      await snapshot(az.tenantId, { FIR_SENZA_XFIR: 2 })
      expect((await avvisi.giroAzienda(az.tenantId, new Date())).avvisiEsclusioni).toBe(1)
      const [n] = await esclusioni(az.tenantId)
      expect(n.message).toMatch(/^1 /)
    })

    it('un FIR con xFIR non e un buco nemmeno se vecchio', async () => {
      const az = await azienda()
      const f = await creaFir(owner, az.tenantId, az.userId)
      await creaXfir(owner, az.tenantId, f.firId)
      await owner.$executeRawUnsafe(
        `UPDATE firs SET updated_at = $2::timestamptz WHERE id = $1::uuid`,
        f.firId,
        new Date(Date.now() - 72 * ORA)
      )
      await snapshot(az.tenantId, { FIR_SENZA_XFIR: 1 })
      expect((await avvisi.giroAzienda(az.tenantId, new Date())).avvisiEsclusioni).toBe(0)
    })
  })

  describe('collegamenti e rotte', () => {
    it('actionUrl: il pacchetto apre il suo dettaglio, scadenza ed esclusioni la lista, la classe la configurazione', async () => {
      const az = await azienda()
      const id = await pacchettoRegistro(az)
      await portaA(id, 'ERRORE_VERSAMENTO')
      await store.salva(az.tenantId, { CLASSE_NON_CONFIGURATA: 1, METADATO_MANCANTE: 1 })
      await avvisi.giroAzienda(az.tenantId, T0)
      const url = await owner.$queryRawUnsafe<{ title: string; action_url: string }[]>(
        `SELECT DISTINCT title, action_url FROM notifications WHERE tenant_id = $1::uuid`,
        az.tenantId
      )
      const perTitolo = new Map(url.map(u => [u.title, u.action_url]))
      expect(perTitolo.get('Conservazione: versamento non riuscito')).toBe(
        `/conservazione/pacchetti/${id}`
      )
      expect(perTitolo.get('Conservazione: classe documentale non configurata')).toBe(
        '/conservazione/configurazione'
      )
      expect(perTitolo.get('Conservazione: documenti esclusi per metadati mancanti')).toBe(
        '/conservazione/pacchetti'
      )
    })

    it('B5: il preavviso di 30 giorni conta sul giorno di Roma (00:30 del 16 giugno = 22:30 UTC del 15)', async () => {
      const az = await azienda()
      const id = await pacchettoRegistro(az)
      await owner.$executeRawUnsafe(
        `UPDATE pacchetti_conservazione SET scadenza_versamento = '2026-07-16' WHERE id = $1::uuid`,
        id
      )
      const mezzanotteRoma = new Date('2026-06-15T22:30:00.000Z')
      expect((await avvisi.giroAzienda(az.tenantId, mezzanotteRoma)).avvisiScadenza).toBe(1)
    })

    it('B8: il codice d errore del conservatore e ripulito prima di finire nel testo', async () => {
      const az = await azienda()
      const id = await pacchettoRegistro(az)
      await portaA(id, 'RIFIUTATO', undefined, null, 'cod <b>x</b> mario.rossi@example.test')
      await avvisi.giroAzienda(az.tenantId, T0)
      const [n] = await notifiche(az.tenantId)
      expect(n.message).not.toMatch(/mario|<b>|@/)
    })
  })
})
