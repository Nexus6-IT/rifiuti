/**
 * Versamento dei pacchetti (C6) contro un Postgres reale, COME `wasteflow_app` (RLS ENABLE+FORCE), con il
 * conservatore fake: ogni esito del piano (§4.1, §4.4, §4.7), il backoff con un orologio iniettato, gli stalli,
 * la sorgente alterata, la classe mancante, la configurazione cambiata, il FIR superato (B5), la concorrenza fra
 * due worker (una prenotazione a testa, nessun doppio versamento) e l'ordine dei lock rispetto alla PUT di C4.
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

import { Logger } from '@nestjs/common'
import { ConfigService } from '@nestjs/config'
import { Test } from '@nestjs/testing'
import { createHash } from 'crypto'
import { ConservatoreFake } from '../../infrastructure/conservazione/fake/conservatore-fake'
import { cifraSegreto } from '../../infrastructure/crypto/segreti'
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
import { ConfigurazioneConservazioneService } from './configurazione-conservazione.service'
import * as ricostruzione from './ricostruisci-documenti'
import type { EsitoVersamento } from './conservatore.port'
import {
  ElaboraVersamentoService,
  SOGLIA_STALLO_VERSAMENTO_MS,
  type EsitoGiroVersamento,
} from './elabora-versamento.service'
import { PreparaPacchettiService, VERIFICA_MODULO_CONSERVAZIONE } from './prepara-pacchetti.service'
import { RegistroConservatori } from './registro-conservatori'

const CHIAVE = 'chiave-di-cifratura-di-prova-conservazione-c6'
const SEGRETO = 'apikey-SEGRETISSIMA-C6-98765'
const MIN = 60_000
const T0 = new Date('2026-06-01T10:00:00.000Z')
const dopo = (minuti: number) => new Date(T0.getTime() + minuti * MIN)
const sha = (b: Buffer | string) => createHash('sha256').update(b).digest('hex')

describe('ElaboraVersamentoService — Postgres reale, ruolo wasteflow_app, conservatore fake', () => {
  const owner = new PrismaClient({ datasourceUrl: urlProprietario })
  let app: PrismaService
  let fake: ConservatoreFake
  let registro: RegistroConservatori
  let configurazione: ConfigurazioneConservazioneService
  let servizio: ElaboraVersamentoService
  let prepara: PreparaPacchettiService
  const tenantCreati: string[] = []

  beforeAll(async () => {
    app = creaPrismaServiceApplicativo()
    await app.onModuleInit()
    const modulo = await Test.createTestingModule({
      providers: [
        PreparaPacchettiService,
        { provide: PrismaService, useValue: app },
        { provide: VERIFICA_MODULO_CONSERVAZIONE, useValue: { attivo: async () => true } },
      ],
    }).compile()
    prepara = modulo.get(PreparaPacchettiService)
  })
  afterAll(async () => {
    if (tenantCreati.length > 0) await cancellaAziendeDiProva(owner, tenantCreati)
    await app.onModuleDestroy()
    await owner.$disconnect()
  })
  beforeEach(() => {
    fake = new ConservatoreFake(() => T0)
    registro = new RegistroConservatori([fake])
    configurazione = new ConfigurazioneConservazioneService(
      app,
      { get: () => CHIAVE } as unknown as ConfigService,
      registro
    )
    servizio = new ElaboraVersamentoService(app, configurazione, registro)
  })
  afterEach(() => jest.restoreAllMocks())

  /** Azienda con registro, credenziali VERE (cifrate) e `n` pacchetti REGISTRO DA_VERSARE. */
  async function scenario(
    idArchivio = 'ARCH-0',
    n = 1,
    config: OpzioniConfigurazione = {}
  ): Promise<{ tenantId: string; ids: string[]; userId: string }> {
    const s = await creaAziendaRegistro(owner, {
      annotazioni: 3 * n,
      config: { idArchivio, ...config },
    })
    tenantCreati.push(s.tenantId)
    await owner.$executeRawUnsafe(
      `UPDATE configurazioni_conservazione SET credenziali_cifrate = $2 WHERE tenant_id = $1::uuid`,
      s.tenantId,
      cifraSegreto(JSON.stringify({ apiKey: SEGRETO }), CHIAVE, 'CONSERVAZIONE_CREDENTIAL_ENC_KEY')
    )
    for (let i = 0; i < n; i++) await creaEsportazione(owner, s)
    const r = await prepara.preparaAzienda(s.tenantId)
    expect(r.creati).toBe(n)
    return { tenantId: s.tenantId, ids: r.pacchetti.map(p => p.id), userId: s.userId }
  }

  const giro = (
    tenantId: string,
    ora: Date = T0,
    versamenti = true,
    s: ElaboraVersamentoService = servizio
  ): Promise<EsitoGiroVersamento> => s.giroAzienda(tenantId, ora, { versamenti })

  interface RigaPacchetto {
    id: string
    stato: string
    id_versamento: string | null
    tentativi: number
    prossimo: Date | null
    prenotato_il: Date | null
    errore_codice: string | null
    errore_messaggio: string | null
    motivo: string | null
  }
  const leggi = async (id: string): Promise<RigaPacchetto> =>
    (
      await owner.$queryRawUnsafe<RigaPacchetto[]>(
        `SELECT id::text, stato::text, id_versamento, tentativi, prossimo_tentativo_il AS prossimo, prenotato_il,
                ultimo_errore_codice AS errore_codice, ultimo_errore_messaggio AS errore_messaggio,
                motivo_annullamento AS motivo
           FROM pacchetti_conservazione WHERE id = $1::uuid`,
        id
      )
    )[0]
  const eventi = async (id: string) =>
    (
      await owner.$queryRawUnsafe<
        { tipo: string; da: string | null; a: string | null; codice: string | null }[]
      >(
        `SELECT tipo, stato_da::text AS da, stato_a::text AS a, codice
           FROM eventi_pacchetto_conservazione WHERE pacchetto_id = $1::uuid ORDER BY creato_il, id`,
        id
      )
    ).filter(e => e.tipo !== 'CREATO')
  const tipiEventi = async (id: string) => (await eventi(id)).map(e => e.tipo)

  describe('interruttore', () => {
    it('spento (versamenti=false): nessuna prenotazione e nessun versa(); gli stalli si segnano comunque', async () => {
      const { tenantId, ids } = await scenario('ARCH-0', 2)
      const versa = jest.spyOn(fake, 'versa')
      const esito = await giro(tenantId, T0, false)
      expect(versa).not.toHaveBeenCalled()
      expect((await leggi(ids[0])).stato).toBe('DA_VERSARE')
      expect((await leggi(ids[1])).stato).toBe('DA_VERSARE')
      expect(esito).toMatchObject({ versati: 0, stalli: 0 })

      // un pacchetto rimasto IN_VERSAMENTO da 16 minuti diventa INCERTO anche con l'interruttore spento
      await owner.$executeRawUnsafe(
        `UPDATE pacchetti_conservazione SET stato = 'IN_VERSAMENTO', prenotato_il = $2::timestamptz, updated_at = now() WHERE id = $1::uuid`,
        ids[0],
        dopo(-16)
      )
      expect((await giro(tenantId, T0, false)).stalli).toBe(1)
      expect((await leggi(ids[0])).stato).toBe('INCERTO')
      expect(versa).not.toHaveBeenCalled()
    })
  })

  describe('esiti del conservatore (fake)', () => {
    it('ACCETTATO: VERSATO con id_versamento; eventi PRENOTATO e VERSATO; il versamento porta la chiave = id del pacchetto', async () => {
      const { tenantId, ids } = await scenario('ARCH-0')
      const versa = jest.spyOn(fake, 'versa')
      const esito = await giro(tenantId)
      expect(esito).toMatchObject({ versati: 1, rifiutati: 0, errori: 0 })
      const p = await leggi(ids[0])
      expect(p).toMatchObject({ stato: 'VERSATO', tentativi: 0, errore_codice: null })
      expect(p.id_versamento).toMatch(/^fake-ver-/)
      expect(versa).toHaveBeenCalledTimes(1)
      const [ctx, pacchetto] = versa.mock.calls[0]
      expect(ctx.idArchivio).toBe('ARCH-0')
      expect(ctx.credenziali).toEqual({ apiKey: SEGRETO })
      expect(pacchetto.chiaveIdempotenza).toBe(ids[0])
      expect(pacchetto.tipoDocumento).toBe('REGISTRO')
      expect(pacchetto.classeDocumentale).toBe('CL-REG')
      expect(pacchetto.documenti).toHaveLength(1)
      expect(pacchetto.indiceSha256).toBe(sha(pacchetto.indice))
      expect(await eventi(ids[0])).toEqual([
        { tipo: 'PRENOTATO', da: 'DA_VERSARE', a: 'IN_VERSAMENTO', codice: null },
        { tipo: 'VERSATO', da: 'IN_VERSAMENTO', a: 'VERSATO', codice: null },
      ])
    })

    it('RIFIUTATO (archivio …1): RIFIUTATO con il codice del conservatore, nessun nuovo tentativo', async () => {
      const { tenantId, ids } = await scenario('ARCH-1')
      const versa = jest.spyOn(fake, 'versa')
      expect(await giro(tenantId)).toMatchObject({ rifiutati: 1, versati: 0 })
      expect(await leggi(ids[0])).toMatchObject({
        stato: 'RIFIUTATO',
        errore_codice: 'ARCHIVIO_NON_ABILITATO',
      })
      expect((await leggi(ids[0])).errore_messaggio).toContain('Archivio non abilitato')
      await giro(tenantId, dopo(60))
      expect(versa).toHaveBeenCalledTimes(1)
      expect(await eventi(ids[0])).toEqual([
        { tipo: 'PRENOTATO', da: 'DA_VERSARE', a: 'IN_VERSAMENTO', codice: null },
        {
          tipo: 'RIFIUTATO',
          da: 'IN_VERSAMENTO',
          a: 'RIFIUTATO',
          codice: 'ARCHIVIO_NON_ABILITATO',
        },
      ])
    })

    it('INCERTO (archivio …4): INCERTO, evento INCERTO, nessun ritentativo automatico', async () => {
      const { tenantId, ids } = await scenario('ARCH-4')
      const versa = jest.spyOn(fake, 'versa')
      expect(await giro(tenantId)).toMatchObject({ incerti: 1 })
      expect(await leggi(ids[0])).toMatchObject({ stato: 'INCERTO', tentativi: 0 })
      await giro(tenantId, dopo(600))
      expect(versa).toHaveBeenCalledTimes(1)
      expect(await tipiEventi(ids[0])).toEqual(['PRENOTATO', 'INCERTO'])
    })

    it('eccezione dell adattatore durante versa(): INCERTO (non si sa se e` partito), senza il messaggio nel pacchetto', async () => {
      const { tenantId, ids } = await scenario('ARCH-0')
      jest.spyOn(fake, 'versa').mockRejectedValue(new Error(`boom ${SEGRETO}`))
      expect(await giro(tenantId)).toMatchObject({ incerti: 1 })
      const p = await leggi(ids[0])
      expect(p.stato).toBe('INCERTO')
      expect(JSON.stringify(await eventi(ids[0]))).not.toContain(SEGRETO)
    })

    it('INCERTO restituito come tipo di esito resta INCERTO anche se arriva da piu` giri', async () => {
      const { tenantId, ids } = await scenario('ARCH-0')
      const esito: EsitoVersamento = { tipo: 'INCERTO' }
      jest.spyOn(fake, 'versa').mockResolvedValue(esito)
      await giro(tenantId)
      expect((await leggi(ids[0])).stato).toBe('INCERTO')
    })
  })

  describe('TRANSITORIO e backoff (orologio iniettato)', () => {
    it('TRANSITORIO sempre: 5 ritentativi con attese 1-5-15-60-240 minuti; al 6° fallimento ERRORE_VERSAMENTO', async () => {
      const { tenantId, ids } = await scenario('ARCH-0')
      const versa = jest
        .spyOn(fake, 'versa')
        .mockResolvedValue({ tipo: 'TRANSITORIO', codice: 'HTTP_503' })
      let ora = T0
      for (const attesa of [1, 5, 15, 60, 240]) {
        const esito = await giro(tenantId, ora)
        expect(esito).toMatchObject({ ritentati: 1, falliti: 0 })
        const p = await leggi(ids[0])
        expect(p.stato).toBe('DA_VERSARE')
        expect(p.prossimo?.getTime()).toBe(ora.getTime() + attesa * MIN)
        expect(p.errore_codice).toBe('HTTP_503')
        // un minuto prima della scadenza non si chiama il conservatore
        const chiamate = versa.mock.calls.length
        await giro(tenantId, new Date(ora.getTime() + attesa * MIN - MIN))
        expect(versa).toHaveBeenCalledTimes(chiamate)
        ora = new Date(ora.getTime() + attesa * MIN)
      }
      expect((await leggi(ids[0])).tentativi).toBe(5)
      // sesto fallimento: backoff esaurito
      expect(await giro(tenantId, ora)).toMatchObject({ falliti: 1, ritentati: 0 })
      expect(await leggi(ids[0])).toMatchObject({
        stato: 'ERRORE_VERSAMENTO',
        tentativi: 6,
        errore_codice: 'TENTATIVI_ESAURITI',
      })
      expect(versa).toHaveBeenCalledTimes(6)
      expect(await tipiEventi(ids[0])).toEqual([
        ...Array(5).fill(['PRENOTATO', 'TRANSITORIO']).flat(),
        'PRENOTATO',
        'ERRORE',
      ])
    })

    it('archivio …2: due TRANSITORIO e poi VERSATO al terzo tentativo, solo dopo le attese (1 e 5 minuti)', async () => {
      const { tenantId, ids } = await scenario('ARCH-2')
      const versa = jest.spyOn(fake, 'versa')
      await giro(tenantId, T0)
      expect((await leggi(ids[0])).stato).toBe('DA_VERSARE')
      await giro(tenantId, dopo(0.5))
      expect(versa).toHaveBeenCalledTimes(1)
      await giro(tenantId, dopo(1))
      expect(versa).toHaveBeenCalledTimes(2)
      await giro(tenantId, dopo(3))
      expect(versa).toHaveBeenCalledTimes(2)
      await giro(tenantId, dopo(6))
      expect(versa).toHaveBeenCalledTimes(3)
      const p = await leggi(ids[0])
      expect(p.stato).toBe('VERSATO')
      expect(p.tentativi).toBe(2)
      expect(p.id_versamento).toMatch(/^fake-ver-/)
    })

    it('ritentaDopoMs del conservatore vince se piu` lungo del backoff', async () => {
      const { tenantId, ids } = await scenario('ARCH-0')
      jest
        .spyOn(fake, 'versa')
        .mockResolvedValue({ tipo: 'TRANSITORIO', codice: 'HTTP_429', ritentaDopoMs: 30 * MIN })
      await giro(tenantId, T0)
      expect((await leggi(ids[0])).prossimo?.getTime()).toBe(T0.getTime() + 30 * MIN)
    })
  })

  describe('controlli prima di versare', () => {
    it('sorgente alterata: ERRORE_VERSAMENTO SORGENTE_ALTERATA, evento SORGENTE_ALTERATA, nessun versa()', async () => {
      // l'xFIR e` una sorgente senza trigger di immutabilita`: il superutente la altera, come in ricostruisci-documenti
      const s = await creaAziendaRegistro(owner, {
        annotazioni: 1,
        config: { idArchivio: 'ARCH-0' },
      })
      tenantCreati.push(s.tenantId)
      await owner.$executeRawUnsafe(
        `UPDATE configurazioni_conservazione SET credenziali_cifrate = $2 WHERE tenant_id = $1::uuid`,
        s.tenantId,
        cifraSegreto(
          JSON.stringify({ apiKey: SEGRETO }),
          CHIAVE,
          'CONSERVAZIONE_CREDENTIAL_ENC_KEY'
        )
      )
      const f = await creaFir(owner, s.tenantId, s.userId)
      const x = await creaXfir(owner, s.tenantId, f.firId)
      const r = await prepara.preparaAzienda(s.tenantId)
      const id = r.pacchetti.find(q => q.tipo === 'FIR')?.id as string
      await owner.$executeRawUnsafe(
        `UPDATE fir_xfir_rentri SET contenuto = $2 WHERE id = $1::uuid`,
        x.id,
        Buffer.from('contenuto diverso')
      )
      const versa = jest.spyOn(fake, 'versa')
      expect(await giro(s.tenantId)).toMatchObject({ falliti: 1, versati: 0 })
      expect(versa).not.toHaveBeenCalled()
      expect(await leggi(id)).toMatchObject({
        stato: 'ERRORE_VERSAMENTO',
        errore_codice: 'SORGENTE_ALTERATA',
      })
      expect(await tipiEventi(id)).toEqual(['PRENOTATO', 'SORGENTE_ALTERATA'])
    })

    it('classe documentale mancante nella configurazione: ERRORE_VERSAMENTO CLASSE_NON_CONFIGURATA, nessun versa()', async () => {
      const { tenantId, ids } = await scenario('ARCH-0')
      await owner.$executeRawUnsafe(
        `UPDATE configurazioni_conservazione SET classi_documentali = '{}'::jsonb WHERE tenant_id = $1::uuid`,
        tenantId
      )
      const versa = jest.spyOn(fake, 'versa')
      expect(await giro(tenantId)).toMatchObject({ falliti: 1 })
      expect(versa).not.toHaveBeenCalled()
      expect(await leggi(ids[0])).toMatchObject({
        stato: 'ERRORE_VERSAMENTO',
        errore_codice: 'CLASSE_NON_CONFIGURATA',
      })
      expect(await tipiEventi(ids[0])).toEqual(['PRENOTATO', 'ERRORE'])
    })

    it('registro in produzione con il fake: il giro non prenota e non versa (anche su righe vecchie)', async () => {
      const { tenantId, ids } = await scenario('ARCH-0')
      const versa = jest.spyOn(fake, 'versa')
      const originale = process.env.NODE_ENV
      process.env.NODE_ENV = 'production'
      try {
        expect(await giro(tenantId)).toMatchObject({ versati: 0 })
      } finally {
        process.env.NODE_ENV = originale
      }
      expect(versa).not.toHaveBeenCalled()
      expect((await leggi(ids[0])).stato).toBe('DA_VERSARE')
    })

    it('configurazione cambiata PRIMA della prenotazione (ARCHIVIO, senza passare dalla PUT): il pacchetto non si prenota ne` si versa', async () => {
      const { tenantId, ids } = await scenario('ARCH-0')
      await owner.$executeRawUnsafe(
        `UPDATE configurazioni_conservazione SET id_archivio = 'ARCH-ALTRO' WHERE tenant_id = $1::uuid`,
        tenantId
      )
      const versa = jest.spyOn(fake, 'versa')
      await giro(tenantId)
      expect(versa).not.toHaveBeenCalled()
      expect((await leggi(ids[0])).stato).toBe('DA_VERSARE')
    })

    it.each([
      ['id_archivio', `id_archivio = 'ARCH-NUOVO'`, 'CAMBIO_ARCHIVIO'],
      ['ambiente', `ambiente = 'PRODUZIONE'`, 'CAMBIO_AMBIENTE'],
      ['tipo disattivato', `tipi_attivi = ARRAY['FIR']::text[]`, 'TIPO_DISATTIVATO'],
      ['classe cambiata', `classi_documentali = '{"REGISTRO":"CL-NUOVA"}'::jsonb`, 'CAMBIO_CLASSE'],
    ])(
      'configurazione cambiata DOPO la prenotazione, prima dell invio (%s): non si versa, il pacchetto torna DA_VERSARE e viene ANNULLATO con %s',
      async (_nome, set, motivo) => {
        const { tenantId, ids } = await scenario('ARCH-0')
        const versa = jest.spyOn(fake, 'versa')
        const originale = configurazione.leggiPerVersamento.bind(configurazione)
        let chiamate = 0
        jest.spyOn(configurazione, 'leggiPerVersamento').mockImplementation(async t => {
          chiamate++
          // 1ª lettura = inizio giro; 2ª = controllo subito prima dell'invio, dopo la prenotazione
          if (chiamate === 2) {
            await owner.$executeRawUnsafe(
              `UPDATE configurazioni_conservazione SET ${set} WHERE tenant_id = $1::uuid`,
              t
            )
          }
          return originale(t)
        })
        const esito = await giro(tenantId)
        expect(versa).not.toHaveBeenCalled()
        expect(esito).toMatchObject({ annullati: 1, versati: 0 })
        expect(await leggi(ids[0])).toMatchObject({ stato: 'ANNULLATO', motivo })
        expect(await eventi(ids[0])).toEqual([
          { tipo: 'PRENOTATO', da: 'DA_VERSARE', a: 'IN_VERSAMENTO', codice: null },
          {
            tipo: 'ERRORE',
            da: 'IN_VERSAMENTO',
            a: 'DA_VERSARE',
            codice: 'CONFIGURAZIONE_CAMBIATA',
          },
          { tipo: 'ANNULLATO', da: 'DA_VERSARE', a: 'ANNULLATO', codice: motivo },
        ])
      }
    )

    it('TRANSITORIO mentre la PUT cambia l archivio (il pacchetto era IN_VERSAMENTO e la PUT l ha saltato): al ritorno a DA_VERSARE si annulla', async () => {
      const { tenantId, ids } = await scenario('ARCH-0')
      jest.spyOn(fake, 'versa').mockImplementation(async () => {
        await owner.$executeRawUnsafe(
          `UPDATE configurazioni_conservazione SET id_archivio = 'ARCH-NUOVO' WHERE tenant_id = $1::uuid`,
          tenantId
        )
        return { tipo: 'TRANSITORIO', codice: 'HTTP_503' }
      })
      expect(await giro(tenantId)).toMatchObject({ annullati: 1, ritentati: 0 })
      expect(await leggi(ids[0])).toMatchObject({ stato: 'ANNULLATO', motivo: 'CAMBIO_ARCHIVIO' })
      expect(await tipiEventi(ids[0])).toEqual(['PRENOTATO', 'TRANSITORIO', 'ANNULLATO'])
    })

    it('versamento spento dalla configurazione dopo la prenotazione: non si versa e il pacchetto torna DA_VERSARE (non annullato)', async () => {
      const { tenantId, ids } = await scenario('ARCH-0')
      const versa = jest.spyOn(fake, 'versa')
      const originale = configurazione.leggiPerVersamento.bind(configurazione)
      let chiamate = 0
      jest.spyOn(configurazione, 'leggiPerVersamento').mockImplementation(async t => {
        if (++chiamate === 2) {
          await owner.$executeRawUnsafe(
            `UPDATE configurazioni_conservazione SET versamento_attivo = false WHERE tenant_id = $1::uuid`,
            t
          )
        }
        return originale(t)
      })
      await giro(tenantId)
      expect(versa).not.toHaveBeenCalled()
      expect((await leggi(ids[0])).stato).toBe('DA_VERSARE')
      // B1: anche il ritorno a DA_VERSARE lascia l'evento
      expect(await eventi(ids[0])).toContainEqual({
        tipo: 'ERRORE',
        da: 'IN_VERSAMENTO',
        a: 'DA_VERSARE',
        codice: 'VERSAMENTO_NON_ATTIVO',
      })
    })

    it('data_inizio: un pacchetto con periodo prima della data (o data assente) non si prenota', async () => {
      const { tenantId, ids } = await scenario('ARCH-0')
      const versa = jest.spyOn(fake, 'versa')
      await owner.$executeRawUnsafe(
        `UPDATE configurazioni_conservazione SET data_inizio = '2027-01-01' WHERE tenant_id = $1::uuid`,
        tenantId
      )
      await giro(tenantId)
      await owner.$executeRawUnsafe(
        `UPDATE configurazioni_conservazione SET data_inizio = NULL WHERE tenant_id = $1::uuid`,
        tenantId
      )
      await giro(tenantId)
      expect(versa).not.toHaveBeenCalled()
      expect((await leggi(ids[0])).stato).toBe('DA_VERSARE')
      await owner.$executeRawUnsafe(
        `UPDATE configurazioni_conservazione SET data_inizio = '2026-01-01' WHERE tenant_id = $1::uuid`,
        tenantId
      )
      await giro(tenantId)
      expect((await leggi(ids[0])).stato).toBe('VERSATO')
    })
  })

  describe('stalli', () => {
    it('IN_VERSAMENTO fermo da piu` di 15 minuti -> INCERTO (evento INCERTO); a 14 minuti resta', async () => {
      const { tenantId, ids } = await scenario('ARCH-0', 2)
      for (const [id, minuti] of [
        [ids[0], 16],
        [ids[1], 14],
      ] as const) {
        await owner.$executeRawUnsafe(
          `UPDATE pacchetti_conservazione SET stato = 'IN_VERSAMENTO', prenotato_il = $2::timestamptz, updated_at = now() WHERE id = $1::uuid`,
          id,
          dopo(-minuti)
        )
      }
      const versa = jest.spyOn(fake, 'versa')
      const esito = await giro(tenantId, T0, false)
      expect(esito.stalli).toBe(1)
      expect((await leggi(ids[0])).stato).toBe('INCERTO')
      expect((await leggi(ids[1])).stato).toBe('IN_VERSAMENTO')
      expect((await eventi(ids[0])).map(e => [e.tipo, e.codice])).toEqual([['INCERTO', 'STALLO']])
      expect(versa).not.toHaveBeenCalled()
      expect(SOGLIA_STALLO_VERSAMENTO_MS).toBe(15 * MIN)
    })

    it('un worker lento che finisce dopo lo stallo non sovrascrive l INCERTO (UPDATE condizionato)', async () => {
      const { tenantId, ids } = await scenario('ARCH-0')
      jest.spyOn(fake, 'versa').mockImplementation(async () => {
        // mentre il worker e` dentro versa(), un altro giro (a tempo scaduto) dichiara lo stallo
        await owner.$executeRawUnsafe(
          `UPDATE pacchetti_conservazione SET stato = 'INCERTO', updated_at = now() WHERE id = $1::uuid`,
          ids[0]
        )
        return { tipo: 'ACCETTATO', idVersamento: 'tardivo-1' }
      })
      await giro(tenantId)
      expect(await leggi(ids[0])).toMatchObject({ stato: 'INCERTO', id_versamento: null })
    })
  })

  describe('prenotazione una riga alla volta', () => {
    it('un pacchetto incompleto (numero_documenti non coincide) non blocca gli altri e non viene prenotato', async () => {
      const { tenantId, ids } = await scenario('ARCH-0', 1)
      // pacchetto "incompleto" PIU` VECCHIO del buono: dichiara 2 documenti ma ne ha 1
      const indice = Buffer.from('<indice/>')
      const [incompleto] = await owner.$queryRawUnsafe<{ id: string }[]>(
        `INSERT INTO pacchetti_conservazione
           (tenant_id, tipo_documento, chiave_naturale, versione, conservatore, ambiente, id_archivio, periodo_da,
            periodo_a, indice, indice_sha256, numero_documenti, dimensione_byte, created_at, updated_at)
         VALUES ($1::uuid, 'REGISTRO', 'REGISTRO:esportazione:incompleto', 1, 'fake', 'TEST', 'ARCH-0',
            '2026-02-01', '2026-02-02', $2, $3, 2, 10, now() - interval '1 day', now())
         RETURNING id::text`,
        tenantId,
        indice,
        sha(indice)
      )
      await owner.$executeRawUnsafe(
        `INSERT INTO documenti_pacchetto_conservazione
           (tenant_id, pacchetto_id, ordine, nome_file, tipo_mime, sha256, dimensione, sorgente_tabella, sorgente_id)
         VALUES ($1::uuid, $2::uuid, 1, 'a.xml', 'application/xml', $3, 10, 'esportazioni_registro_rentri', gen_random_uuid())`,
        tenantId,
        incompleto.id,
        sha('a')
      )
      const esito = await giro(tenantId)
      expect(esito).toMatchObject({ versati: 1, errori: 0 })
      expect((await leggi(ids[0])).stato).toBe('VERSATO')
      expect((await leggi(incompleto.id)).stato).toBe('DA_VERSARE')
    })

    it('un solo giro versa piu` pacchetti, uno alla volta, ognuno con il suo evento PRENOTATO', async () => {
      const { tenantId, ids } = await scenario('ARCH-0', 3)
      expect(await giro(tenantId)).toMatchObject({ versati: 3 })
      for (const id of ids) {
        expect((await leggi(id)).stato).toBe('VERSATO')
        expect(await tipiEventi(id)).toEqual(['PRENOTATO', 'VERSATO'])
      }
    })
  })

  describe('FIR: due pacchetti vivi dello stesso formulario (B5)', () => {
    it('con un pacchetto piu` recente vivo, il vecchio resta DA_VERSARE e non si versa; versa solo il nuovo', async () => {
      const s = await creaAziendaRegistro(owner, {
        annotazioni: 1,
        config: { idArchivio: 'ARCH-0' },
      })
      tenantCreati.push(s.tenantId)
      await owner.$executeRawUnsafe(
        `UPDATE configurazioni_conservazione SET credenziali_cifrate = $2 WHERE tenant_id = $1::uuid`,
        s.tenantId,
        cifraSegreto(
          JSON.stringify({ apiKey: SEGRETO }),
          CHIAVE,
          'CONSERVAZIONE_CREDENTIAL_ENC_KEY'
        )
      )
      const f = await creaFir(owner, s.tenantId, s.userId)
      await creaXfir(owner, s.tenantId, f.firId, { testo: 'v1' })
      const r1 = await prepara.preparaAzienda(s.tenantId)
      await creaXfir(owner, s.tenantId, f.firId, { testo: 'v2', origine: 'MANUALE' })
      const r2 = await prepara.preparaAzienda(s.tenantId)
      const vecchio = r1.pacchetti.find(p => p.tipo === 'FIR')?.id as string
      const nuovo = r2.pacchetti.find(p => p.tipo === 'FIR')?.id as string
      expect(vecchio).toBeDefined()
      expect(nuovo).toBeDefined()
      expect(nuovo).not.toBe(vecchio)

      const versa = jest.spyOn(fake, 'versa')
      await giro(s.tenantId)
      const inviati = versa.mock.calls.map(c => c[1].chiaveIdempotenza)
      expect(inviati).toContain(nuovo)
      expect(inviati).not.toContain(vecchio)
      expect((await leggi(nuovo)).stato).toBe('VERSATO')
      expect((await leggi(vecchio)).stato).toBe('DA_VERSARE')
      // nessun evento sul vecchio (nessun giro a vuoto): il report dice a C7/C8 che cosa farne
      expect(await tipiEventi(vecchio)).toEqual([])
      // ripetendo il giro non cambia nulla
      await giro(s.tenantId, dopo(10))
      expect((await leggi(vecchio)).stato).toBe('DA_VERSARE')
    })
  })

  describe('concorrenza', () => {
    function serviziIndipendenti(): [ElaboraVersamentoService, ElaboraVersamentoService] {
      const nuovo = () =>
        new ElaboraVersamentoService(
          app,
          new ConfigurazioneConservazioneService(
            app,
            { get: () => CHIAVE } as unknown as ConfigService,
            registro
          ),
          registro
        )
      return [nuovo(), nuovo()]
    }

    it('due worker, un solo pacchetto: un solo versa()', async () => {
      const { tenantId, ids } = await scenario('ARCH-0')
      const versa = jest.spyOn(fake, 'versa')
      const [a, b] = serviziIndipendenti()
      await Promise.all([giro(tenantId, T0, true, a), giro(tenantId, T0, true, b)])
      expect(versa).toHaveBeenCalledTimes(1)
      expect((await leggi(ids[0])).stato).toBe('VERSATO')
      expect(await tipiEventi(ids[0])).toEqual(['PRENOTATO', 'VERSATO'])
    })

    it('due worker, due pacchetti, una prenotazione a testa: entrambi dentro versa() insieme, pacchetti diversi, nessun doppio', async () => {
      const { tenantId, ids } = await scenario('ARCH-0', 2)
      let dentro = 0
      let sbloccaTutti!: () => void
      const barriera = new Promise<void>(r => (sbloccaTutti = r))
      const originale = fake.versa.bind(fake)
      const versa = jest.spyOn(fake, 'versa').mockImplementation(async (ctx, p) => {
        dentro++
        if (dentro === 2) sbloccaTutti()
        await barriera
        return originale(ctx, p)
      })
      const [a, b] = serviziIndipendenti()
      // con la barriera ognuno aspetta nel versa() che l altro ci sia: se un worker prenotasse tutto
      // (o i due prenotassero lo stesso pacchetto) la barriera non si aprirebbe mai
      const limite = new Promise<never>((_, rifiuta) =>
        setTimeout(() => rifiuta(new Error('barriera non raggiunta')), 20_000)
      )
      await Promise.race([
        Promise.all([giro(tenantId, T0, true, a), giro(tenantId, T0, true, b)]),
        limite,
      ])
      expect(versa).toHaveBeenCalledTimes(2)
      const chiavi = versa.mock.calls.map(c => c[1].chiaveIdempotenza).sort()
      expect(chiavi).toEqual([...ids].sort())
      for (const id of ids) expect((await leggi(id)).stato).toBe('VERSATO')
      expect(fake.versamenti).toBe(2)
    }, 30_000)

    it('SKIP LOCKED: una riga gia` bloccata da un altro processo si salta, si prenota la successiva senza aspettare', async () => {
      const { tenantId, ids } = await scenario('ARCH-0', 2)
      const [prima] = await owner.$queryRawUnsafe<{ id: string }[]>(
        `SELECT id::text FROM pacchetti_conservazione WHERE tenant_id = $1::uuid
          ORDER BY scadenza_versamento NULLS LAST, created_at, id LIMIT 1`,
        tenantId
      )
      const altra = ids.find(i => i !== prima.id) as string
      let bloccata!: () => void
      const pronta = new Promise<void>(r => (bloccata = r))
      let rilascia!: () => void
      const fine = new Promise<void>(r => (rilascia = r))
      const altroProcesso = owner.$transaction(
        async tx => {
          await tx.$queryRawUnsafe(
            `SELECT 1 FROM pacchetti_conservazione WHERE id = $1::uuid FOR UPDATE`,
            prima.id
          )
          bloccata()
          await fine
        },
        { timeout: 30_000 }
      )
      await pronta
      const versa = jest.spyOn(fake, 'versa')
      const esito = await Promise.race([
        giro(tenantId),
        new Promise<never>((_, no) =>
          setTimeout(() => no(new Error('il giro aspetta la riga bloccata')), 5_000)
        ),
      ]).finally(rilascia)
      await altroProcesso
      expect(esito).toMatchObject({ versati: 1 })
      expect(versa.mock.calls.map(c => c[1].chiaveIdempotenza)).toEqual([altra])
      expect((await leggi(prima.id)).stato).toBe('DA_VERSARE')
    }, 30_000)

    it('ordine dei lock: la PUT di C4 (config FOR UPDATE, poi annulla i DA_VERSARE) e la prenotazione non vanno in deadlock; il pacchetto annullato non si versa', async () => {
      const { tenantId, ids } = await scenario('ARCH-0')
      const versa = jest.spyOn(fake, 'versa')
      let giroPartito!: () => void
      const partito = new Promise<void>(r => (giroPartito = r))
      const put = owner.$transaction(async tx => {
        await tx.$queryRawUnsafe(
          `SELECT 1 FROM configurazioni_conservazione WHERE tenant_id = $1::uuid FOR UPDATE`,
          tenantId
        )
        // da qui il giro prova a prenotare e deve aspettare la configurazione
        giroPartito()
        await new Promise(r => setTimeout(r, 1500))
        await tx.$executeRawUnsafe(
          `UPDATE configurazioni_conservazione SET id_archivio = 'ARCH-9', versione = versione + 1, updated_at = now() WHERE tenant_id = $1::uuid`,
          tenantId
        )
        await tx.$executeRawUnsafe(
          `UPDATE pacchetti_conservazione SET stato = 'ANNULLATO', motivo_annullamento = 'CAMBIO_ARCHIVIO', updated_at = now()
            WHERE tenant_id = $1::uuid AND stato = 'DA_VERSARE'`,
          tenantId
        )
      })
      await partito
      // la lettura di inizio giro vede la configurazione vecchia (la PUT non ha ancora fatto commit)
      await giro(tenantId)
      await put
      expect(versa).not.toHaveBeenCalled()
      expect((await leggi(ids[0])).stato).toBe('ANNULLATO')
    }, 30_000)
  })

  describe('log', () => {
    it('nei log solo id e conteggi: mai credenziali, XML, indice o messaggi del conservatore', async () => {
      const { tenantId, ids } = await scenario('ARCH-1')
      const righe: string[] = []
      for (const metodo of ['log', 'warn', 'error', 'debug', 'verbose'] as const) {
        jest.spyOn(Logger.prototype, metodo).mockImplementation((...a: unknown[]) => {
          righe.push(a.map(String).join(' '))
        })
      }
      await giro(tenantId)
      jest.spyOn(fake, 'versa').mockRejectedValue(new Error(`xx ${SEGRETO} <?xml`))
      const altro = await scenario('ARCH-0')
      await giro(altro.tenantId)
      const tutto = righe.join('\n')
      expect(tutto).not.toContain(SEGRETO)
      expect(tutto).not.toContain('<?xml')
      expect(tutto).not.toContain('<indice')
      expect(tutto).not.toContain('Archivio non abilitato')
      expect(ids.length).toBe(1)
    })
  })

  describe('round 2 della review', () => {
    const MIN_ = 60_000

    it('M1: versa() appeso oltre il tetto -> INCERTO (non un ritentativo), il giro termina, avviso nel log, gli altri pacchetti proseguono', async () => {
      const { tenantId, ids } = await scenario('ARCH-0', 2)
      servizio.timeoutVersamentoMs = 100
      const avviso = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)
      const originale = fake.versa.bind(fake)
      let n = 0
      const versa = jest.spyOn(fake, 'versa').mockImplementation(async (ctx, p) => {
        if (++n === 1) return await new Promise<never>(() => undefined)
        return originale(ctx, p)
      })
      const inizio = Date.now()
      const esito = await giro(tenantId)
      expect(Date.now() - inizio).toBeLessThan(5_000)
      expect(esito).toMatchObject({ incerti: 1, versati: 1 })
      expect(versa).toHaveBeenCalledTimes(2)
      const stati = [(await leggi(ids[0])).stato, (await leggi(ids[1])).stato].sort()
      expect(stati).toEqual(['INCERTO', 'VERSATO'])
      const incerto = (await leggi(ids[0])).stato === 'INCERTO' ? ids[0] : ids[1]
      expect((await eventi(incerto)).map(e => [e.tipo, e.codice])).toEqual([
        ['PRENOTATO', null],
        ['INCERTO', 'TIMEOUT_VERSAMENTO'],
      ])
      expect(avviso.mock.calls.map(c => String(c[0])).join('\n')).toContain(incerto)
    })

    async function firDueVersioni(ambiente = 'TEST') {
      const s = await creaAziendaRegistro(owner, {
        annotazioni: 1,
        config: { idArchivio: 'ARCH-0', ambiente },
      })
      tenantCreati.push(s.tenantId)
      await owner.$executeRawUnsafe(
        `UPDATE configurazioni_conservazione SET credenziali_cifrate = $2 WHERE tenant_id = $1::uuid`,
        s.tenantId,
        cifraSegreto(
          JSON.stringify({ apiKey: SEGRETO }),
          CHIAVE,
          'CONSERVAZIONE_CREDENTIAL_ENC_KEY'
        )
      )
      const f = await creaFir(owner, s.tenantId, s.userId)
      await creaXfir(owner, s.tenantId, f.firId, { testo: 'v1' })
      const r1 = await prepara.preparaAzienda(s.tenantId)
      return { s, f, vecchio: r1.pacchetti.find(p => p.tipo === 'FIR')?.id as string }
    }

    it.each(['RIFIUTATO', 'ERRORE_VERSAMENTO', 'CONSERVATO'])(
      'M2: se il pacchetto FIR piu` recente e` %s il vecchio NON torna prenotabile (la versione superata non si versa mai)',
      async stato => {
        const { s, f, vecchio } = await firDueVersioni()
        await creaXfir(owner, s.tenantId, f.firId, { testo: 'v2', origine: 'MANUALE' })
        const r2 = await prepara.preparaAzienda(s.tenantId)
        const nuovo = r2.pacchetti.find(p => p.tipo === 'FIR')?.id as string
        // porta il nuovo nello stato terminale con transizioni lecite
        await owner.$executeRawUnsafe(
          `UPDATE pacchetti_conservazione SET stato = 'IN_VERSAMENTO', updated_at = now() WHERE id = $1::uuid`,
          nuovo
        )
        if (stato === 'CONSERVATO') {
          await owner.$executeRawUnsafe(
            `UPDATE pacchetti_conservazione SET stato = 'VERSATO', id_versamento = 'V', updated_at = now() WHERE id = $1::uuid`,
            nuovo
          )
          await owner.$executeRawUnsafe(
            `UPDATE pacchetti_conservazione SET stato = 'CONSERVATO', rapporto = $2, rapporto_sha256 = $3, updated_at = now() WHERE id = $1::uuid`,
            nuovo,
            Buffer.from('<r/>'),
            sha('<r/>')
          )
        } else {
          await owner.$executeRawUnsafe(
            `UPDATE pacchetti_conservazione SET stato = $2::stato_pacchetto_conservazione, ultimo_errore_codice = 'X', updated_at = now() WHERE id = $1::uuid`,
            nuovo,
            stato
          )
        }
        const versa = jest.spyOn(fake, 'versa')
        await giro(s.tenantId)
        expect(versa.mock.calls.map(c => c[1].chiaveIdempotenza)).not.toContain(vecchio)
        expect((await leggi(vecchio)).stato).toBe('DA_VERSARE')
      }
    )

    it('M2: un pacchetto piu` recente ANNULLATO non supera il vecchio', async () => {
      const { s, f, vecchio } = await firDueVersioni()
      await creaXfir(owner, s.tenantId, f.firId, { testo: 'v2', origine: 'MANUALE' })
      const r2 = await prepara.preparaAzienda(s.tenantId)
      const nuovo = r2.pacchetti.find(p => p.tipo === 'FIR')?.id as string
      await owner.$executeRawUnsafe(
        `UPDATE pacchetti_conservazione SET stato = 'ANNULLATO', motivo_annullamento = 'MANUALE', updated_at = now() WHERE id = $1::uuid`,
        nuovo
      )
      await giro(s.tenantId)
      expect((await leggi(vecchio)).stato).toBe('VERSATO')
    })

    it('P1: un pacchetto FIR piu` recente dell ALTRO ambiente non supera quello giusto', async () => {
      const { s, f, vecchio } = await firDueVersioni('PRODUZIONE')
      await owner.$executeRawUnsafe(
        `UPDATE configurazioni_conservazione SET ambiente = 'TEST' WHERE tenant_id = $1::uuid`,
        s.tenantId
      )
      await creaXfir(owner, s.tenantId, f.firId, { testo: 'v2', origine: 'MANUALE' })
      const r2 = await prepara.preparaAzienda(s.tenantId)
      const altroAmbiente = r2.pacchetti.find(p => p.tipo === 'FIR')?.id as string
      expect(altroAmbiente).toBeDefined()
      await owner.$executeRawUnsafe(
        `UPDATE configurazioni_conservazione SET ambiente = 'PRODUZIONE' WHERE tenant_id = $1::uuid`,
        s.tenantId
      )
      const versa = jest.spyOn(fake, 'versa')
      await giro(s.tenantId)
      const inviati = versa.mock.calls.map(c => c[1].chiaveIdempotenza)
      expect(inviati).toContain(vecchio)
      expect(inviati).not.toContain(altroAmbiente)
      expect(versa.mock.calls[0][0].ambiente).toBe('PRODUZIONE')
    })

    it('P1: ambiente del pacchetto diverso da quello della configurazione: non si versa (annullato CAMBIO_AMBIENTE)', async () => {
      const { tenantId, ids } = await scenario('ARCH-0')
      const versa = jest.spyOn(fake, 'versa')
      await owner.$executeRawUnsafe(
        `UPDATE configurazioni_conservazione SET ambiente = 'PRODUZIONE' WHERE tenant_id = $1::uuid`,
        tenantId
      )
      await giro(tenantId)
      expect(versa).not.toHaveBeenCalled()
      expect((await leggi(ids[0])).stato).toBe('DA_VERSARE')
    })

    it('M3: la configurazione cambia DURANTE la ricostruzione dei documenti (dopo la prima rilettura): non si versa', async () => {
      const { tenantId, ids } = await scenario('ARCH-0')
      const versa = jest.spyOn(fake, 'versa')
      const reale = ricostruzione.ricostruisciDocumenti
      jest.spyOn(ricostruzione, 'ricostruisciDocumenti').mockImplementation(async (tx, t, id) => {
        const r = await reale(tx, t, id)
        await owner.$executeRawUnsafe(
          `UPDATE configurazioni_conservazione SET id_archivio = 'ARCH-MOSSO' WHERE tenant_id = $1::uuid`,
          t
        )
        return r
      })
      const esito = await giro(tenantId)
      expect(versa).not.toHaveBeenCalled()
      expect(esito).toMatchObject({ annullati: 1, versati: 0 })
      expect(await leggi(ids[0])).toMatchObject({ stato: 'ANNULLATO', motivo: 'CAMBIO_ARCHIVIO' })
    })

    it('B3: un guasto pre-invio ripetuto segue il backoff e si chiude in ERRORE_VERSAMENTO al 6° (niente giro infinito)', async () => {
      const { tenantId, ids } = await scenario('ARCH-0')
      const originale = configurazione.leggiPerVersamento.bind(configurazione)
      let n = 0
      jest.spyOn(configurazione, 'leggiPerVersamento').mockImplementation(async t => {
        // 1ª lettura di ogni giro = inizio giro (ok); 2ª = prima dell'invio (guasta)
        if (++n % 2 === 0) throw new Error('db guasto')
        return originale(t)
      })
      const versa = jest.spyOn(fake, 'versa')
      let ora = T0
      for (const attesa of [1, 5, 15, 60, 240]) {
        await giro(tenantId, ora)
        const p = await leggi(ids[0])
        expect(p.stato).toBe('DA_VERSARE')
        expect(p.prossimo?.getTime()).toBe(ora.getTime() + attesa * MIN_)
        ora = new Date(ora.getTime() + attesa * MIN_)
      }
      await giro(tenantId, ora)
      expect(await leggi(ids[0])).toMatchObject({
        stato: 'ERRORE_VERSAMENTO',
        errore_codice: 'PRE_INVIO_FALLITO',
      })
      expect(versa).not.toHaveBeenCalled()
      expect((await eventi(ids[0])).length).toBeLessThanOrEqual(14)
    })

    it.each([
      ['vuoto', ''],
      ['troppo lungo', 'x'.repeat(201)],
    ])(
      'B4: idVersamento %s dal conservatore -> INCERTO ID_VERSAMENTO_NON_VALIDO (non si tronca)',
      async (_n, id) => {
        const { tenantId, ids } = await scenario('ARCH-0')
        jest.spyOn(fake, 'versa').mockResolvedValue({ tipo: 'ACCETTATO', idVersamento: id })
        await giro(tenantId)
        expect(await leggi(ids[0])).toMatchObject({ stato: 'INCERTO', id_versamento: null })
        expect((await eventi(ids[0])).pop()).toMatchObject({
          tipo: 'INCERTO',
          codice: 'ID_VERSAMENTO_NON_VALIDO',
        })
      }
    )

    it.each([Number.POSITIVE_INFINITY, Number.NaN, 10 ** 15])(
      'B4: ritentaDopoMs %s dal conservatore: tetto di 24 ore o ignorato, mai una data invalida',
      async valore => {
        const { tenantId, ids } = await scenario('ARCH-0')
        jest
          .spyOn(fake, 'versa')
          .mockResolvedValue({ tipo: 'TRANSITORIO', codice: 'HTTP_429', ritentaDopoMs: valore })
        await giro(tenantId, T0)
        const p = await leggi(ids[0])
        expect(p.stato).toBe('DA_VERSARE')
        const attesa = (p.prossimo?.getTime() ?? 0) - T0.getTime()
        expect(attesa).toBeGreaterThanOrEqual(MIN_)
        expect(attesa).toBeLessThanOrEqual(24 * 60 * MIN_)
      }
    )

    it('B5: il messaggio del conservatore e` troncato e senza codici fiscali, partite IVA ed email', async () => {
      const { tenantId, ids } = await scenario('ARCH-0')
      jest.spyOn(fake, 'versa').mockResolvedValue({
        tipo: 'RIFIUTATO',
        codice: 'DATI',
        messaggio: `CF RSSMRA80A01H501U non valido, PIVA 01234567897, mail mario.rossi@example.it ${'x'.repeat(600)}`,
      })
      await giro(tenantId)
      const m = (await leggi(ids[0])).errore_messaggio as string
      expect(m).not.toMatch(/RSSMRA80A01H501U|01234567897|mario\.rossi/)
      expect(m.length).toBeLessThanOrEqual(300)
      expect(m).toContain('***')
    })

    it('B2: l orologio si rilegge a ogni pacchetto (ora come funzione)', async () => {
      const { tenantId, ids } = await scenario('ARCH-0', 2)
      let t = T0.getTime()
      const orologio = () => new Date((t += 10 * MIN_))
      await servizio.giroAzienda(tenantId, orologio, { versamenti: true })
      const prenotazioni = await owner.$queryRawUnsafe<{ prenotato_il: Date }[]>(
        `SELECT prenotato_il FROM pacchetti_conservazione WHERE id = ANY($1::uuid[]) ORDER BY prenotato_il`,
        ids
      )
      expect(prenotazioni[1].prenotato_il.getTime()).toBeGreaterThan(
        prenotazioni[0].prenotato_il.getTime()
      )
    })

    it('B6: segnaStalli e` chiamabile da solo (per le aziende senza modulo o abbonamento)', async () => {
      const { tenantId, ids } = await scenario('ARCH-0')
      await owner.$executeRawUnsafe(
        `UPDATE pacchetti_conservazione SET stato = 'IN_VERSAMENTO', prenotato_il = $2::timestamptz, updated_at = now() WHERE id = $1::uuid`,
        ids[0],
        dopo(-20)
      )
      expect(await servizio.segnaStalli(tenantId, T0)).toBe(1)
      expect((await leggi(ids[0])).stato).toBe('INCERTO')
    })
  })

  describe('RLS', () => {
    it('il giro di un azienda non tocca i pacchetti di un altra', async () => {
      const a = await scenario('ARCH-0')
      const b = await scenario('ARCH-0')
      await giro(a.tenantId)
      expect((await leggi(a.ids[0])).stato).toBe('VERSATO')
      expect((await leggi(b.ids[0])).stato).toBe('DA_VERSARE')
    })
  })
})
