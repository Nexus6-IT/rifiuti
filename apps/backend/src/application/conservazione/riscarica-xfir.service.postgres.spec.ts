/**
 * `RiscaricaXfirService` (G2 della pila 7) contro un Postgres reale, COME `wasteflow_app` (RLS FORCE): dopo una
 * sorgente alterata l'xFIR si riscarica dall'ente (finto) e nasce una riga NUOVA; la preparazione rifa il pacchetto
 * con la chiave nuova. Solo pacchetti FIR in ANNULLATO (SORGENTE_ALTERATA) o ERRORE_VERSAMENTO (SORGENTE_ALTERATA).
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
import { ModuliAttiviService } from '../admin/moduli-attivi.service'
import { RentriApiError } from '../../infrastructure/rentri/rentri-http-resilienza'
import { XfirRentriPrismaRepository } from '../../infrastructure/persistence/xfir-rentri.repository'
import {
  PrismaService,
  creaPrismaServiceApplicativo,
} from '../../infrastructure/persistence/prisma.service'
import { cancellaAziendeDiProva } from '../../test-support/cancella-azienda-di-prova'
import {
  creaAziendaRegistro,
  creaEsportazione,
  creaFir,
  sha,
} from '../../test-support/conservazione-di-test'
import { ScaricaXfirUseCase } from '../rentri/scarica-xfir.use-case'
import { PreparaPacchettiService, VERIFICA_MODULO_CONSERVAZIONE } from './prepara-pacchetti.service'
import { RiprovaPacchettoService } from './riprova-pacchetto.service'
import { RiscaricaXfirService } from './riscarica-xfir.service'

describe('RiscaricaXfirService — Postgres reale', () => {
  const owner = new PrismaClient({ datasourceUrl: urlProprietario })
  let app: PrismaService
  let servizio: RiscaricaXfirService
  let prepara: PreparaPacchettiService
  let riprova: RiprovaPacchettoService
  const tenantCreati: string[] = []
  const UTENTE = '5a5a5a5a-0000-4000-8000-0000000000aa'
  const ZIP = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.from('xfir-vero')])

  /** Stato del finto ente e dei moduli, riportato a default prima di ogni test. */
  let risposta: () => Promise<{ nomeFile: string; mime: string; contenutoBase64: string }>
  let chiamateEnte: number
  let rentriAttivo: boolean
  const numeri = new Map<string, string>()
  const ente = { scaricaXfir: jest.fn() }

  beforeAll(async () => {
    app = creaPrismaServiceApplicativo()
    await app.onModuleInit()
    const logger = {
      setContext: jest.fn(),
      info: jest.fn(),
      debug: jest.fn(),
      warn: jest.fn(),
    }
    const firRepo = {
      findById: async (id: string) => {
        const [r] = await owner.$queryRawUnsafe<{ tenant_id: string; rentri_numero_fir: string }[]>(
          `SELECT tenant_id::text, rentri_numero_fir FROM firs WHERE id = $1::uuid`,
          id
        )
        return r
          ? {
              tenantId: r.tenant_id,
              rentriNumeroFir: r.rentri_numero_fir,
              rentriStatoFormulario: 'Accettato',
            }
          : null
      },
    }
    const scarica = new ScaricaXfirUseCase(
      firRepo as never,
      ente as never,
      new XfirRentriPrismaRepository(app),
      logger as never
    )
    const modulo = await Test.createTestingModule({
      providers: [
        RiscaricaXfirService,
        RiprovaPacchettoService,
        PreparaPacchettiService,
        { provide: ScaricaXfirUseCase, useValue: scarica },
        { provide: PrismaService, useValue: app },
        { provide: VERIFICA_MODULO_CONSERVAZIONE, useValue: { attivo: async () => true } },
        {
          provide: ModuliAttiviService,
          useValue: {
            tenantConModulo: async (ids: string[], m: string) =>
              new Set(m === 'rentri' && !rentriAttivo ? [] : ids),
          },
        },
      ],
    }).compile()
    servizio = modulo.get(RiscaricaXfirService)
    prepara = modulo.get(PreparaPacchettiService)
    riprova = modulo.get(RiprovaPacchettoService)
  })
  beforeEach(() => {
    chiamateEnte = 0
    rentriAttivo = true
    risposta = async () => ({
      nomeFile: 'xfir.zip',
      mime: 'application/zip',
      contenutoBase64: ZIP.toString('base64'),
    })
    ente.scaricaXfir.mockImplementation(async () => {
      chiamateEnte++
      return risposta()
    })
  })
  afterAll(async () => {
    if (tenantCreati.length > 0) await cancellaAziendeDiProva(owner, tenantCreati)
    await app.onModuleDestroy()
    await owner.$disconnect()
  })

  /** Azienda con un FIR in stato finale e il suo xFIR archiviato (ZIP valido) gia' preparato come pacchetto. */
  async function scenario() {
    const s = await creaAziendaRegistro(owner, { annotazioni: 3 })
    tenantCreati.push(s.tenantId)
    await creaEsportazione(owner, s)
    const f = await creaFir(owner, s.tenantId, s.userId)
    numeri.set(f.firId, f.numero)
    const [x] = await owner.$queryRawUnsafe<{ id: string }[]>(
      `INSERT INTO fir_xfir_rentri
         (tenant_id, fir_id, numero_fir, contenuto, sha256, dimensione, nome_file, stato_formulario, origine)
       VALUES ($1::uuid, $2::uuid, $3, $4, $5, $6::int, 'fir.zip', 'Accettato', 'AUTOMATICO')
       RETURNING id::text AS id`,
      s.tenantId,
      f.firId,
      f.numero,
      ZIP,
      sha(ZIP),
      ZIP.length
    )
    const esito = await prepara.preparaAzienda(s.tenantId, { creatoDa: null })
    const pacchetto = esito.pacchetti.find(p => p.tipo === 'FIR')?.id as string
    const registro = esito.pacchetti.find(p => p.tipo === 'REGISTRO')?.id as string
    return { s, f, x, pacchetto, registro }
  }

  async function portaAErrore(id: string, codice: string): Promise<void> {
    await owner.$executeRawUnsafe(
      `UPDATE pacchetti_conservazione SET stato = 'IN_VERSAMENTO', prenotato_il = now() WHERE id = $1::uuid`,
      id
    )
    await owner.$executeRawUnsafe(
      `UPDATE pacchetti_conservazione SET stato = 'ERRORE_VERSAMENTO', ultimo_errore_codice = $2 WHERE id = $1::uuid`,
      id,
      codice
    )
  }
  const altera = (xfirId: string) =>
    owner.$executeRawUnsafe(
      `UPDATE fir_xfir_rentri SET contenuto = $2 WHERE id = $1::uuid`,
      xfirId,
      Buffer.from('byte manomessi')
    )
  const righeXfir = (tenantId: string, firId: string) =>
    owner.$queryRawUnsafe<{ id: string; riscarico: number; origine: string }[]>(
      `SELECT id::text, riscarico, origine FROM fir_xfir_rentri
       WHERE tenant_id = $1::uuid AND fir_id = $2::uuid ORDER BY riscarico, created_at`,
      tenantId,
      firId
    )
  const eventiRiscarico = (pacchettoId: string) =>
    owner.$queryRawUnsafe<
      {
        stato_da: string
        stato_a: string
        codice: string
        messaggio: string
        utente_id: string
      }[]
    >(
      `SELECT stato_da::text, stato_a::text, codice, messaggio, utente_id::text
       FROM eventi_pacchetto_conservazione
       WHERE pacchetto_id = $1::uuid AND tipo = 'XFIR_RISCARICATO' ORDER BY ordine`,
      pacchettoId
    )
  const pacchettiFir = (tenantId: string) =>
    owner.$queryRawUnsafe<{ id: string; versione: number; stato: string; chiave: string }[]>(
      `SELECT id::text, versione, stato::text, chiave_naturale AS chiave FROM pacchetti_conservazione
       WHERE tenant_id = $1::uuid AND tipo_documento = 'FIR' ORDER BY created_at, versione`,
      tenantId
    )

  it('percorso intero: alterazione, annulla, riscarica, prepara: nuovo pacchetto DA_VERSARE con la chiave del nuovo xFIR', async () => {
    const { s, f, x, pacchetto } = await scenario()
    await portaAErrore(pacchetto, 'SORGENTE_ALTERATA')
    await altera(x.id)
    // Prima del riscarico la preparazione salta il FIR: i byte non coincidono piu' con l'hash.
    await riprova.annulla(s.tenantId, UTENTE, pacchetto, { motivo: 'SORGENTE_ALTERATA' })
    await prepara.preparaAzienda(s.tenantId, { creatoDa: null })
    expect((await pacchettiFir(s.tenantId)).map(p => [p.versione, p.stato])).toEqual([
      [1, 'ANNULLATO'],
    ])

    const esito = await servizio.riscarica(s.tenantId, UTENTE, pacchetto)
    expect(esito).toMatchObject({ riscarico: 1 })
    expect(chiamateEnte).toBe(1)
    // Audit: un evento sul pacchetto, con l'utente, senza cambio di stato e senza identificativi.
    const eventi = await eventiRiscarico(pacchetto)
    expect(eventi).toEqual([
      {
        stato_da: 'ANNULLATO',
        stato_a: 'ANNULLATO',
        codice: 'XFIR_RISCARICATO',
        messaggio: 'xFIR riscaricato dall’ente: nuova copia archiviata (riscarico 1)',
        utente_id: UTENTE,
      },
    ])
    const righe = await righeXfir(s.tenantId, f.firId)
    expect(righe.map(r => [r.riscarico, r.origine])).toEqual([
      [0, 'AUTOMATICO'],
      [1, 'MANUALE'],
    ])
    expect(esito.xfirId).toBe(righe[1].id)

    const giro = await prepara.preparaAzienda(s.tenantId, { creatoDa: null })
    expect(giro.pacchetti.find(p => p.tipo === 'FIR')).toBeDefined()
    const dopo = await pacchettiFir(s.tenantId)
    // Chiave nuova (xFIR nuovo): la versione riparte da 1, il vecchio pacchetto resta annullato.
    expect(dopo.map(p => [p.versione, p.stato])).toEqual([
      [1, 'ANNULLATO'],
      [1, 'DA_VERSARE'],
    ])
    expect(dopo[0].chiave).not.toBe(dopo[1].chiave)
    expect(dopo[1].chiave).toBe(`FIR:formulario:${f.firId}:${righe[1].id}`)
    const [doc] = await owner.$queryRawUnsafe<{ sha256: string; sorgente_id: string }[]>(
      `SELECT sha256, sorgente_id::text FROM documenti_pacchetto_conservazione WHERE pacchetto_id = $1::uuid`,
      dopo[1].id
    )
    expect(doc).toEqual({ sha256: sha(ZIP), sorgente_id: righe[1].id })
    // Il vecchio xFIR esce dai candidati: nessun secondo pacchetto per lo stesso FIR.
    expect(dopo).toHaveLength(2)
  })

  it('da ERRORE_VERSAMENTO con SORGENTE_ALTERATA, senza annullare prima: il riscarico e ammesso', async () => {
    const { s, f, x, pacchetto } = await scenario()
    await portaAErrore(pacchetto, 'SORGENTE_ALTERATA')
    await altera(x.id)
    await expect(servizio.riscarica(s.tenantId, UTENTE, pacchetto)).resolves.toMatchObject({
      riscarico: 1,
    })
    expect(await righeXfir(s.tenantId, f.firId)).toHaveLength(2)
    expect(await eventiRiscarico(pacchetto)).toMatchObject([
      { stato_da: 'ERRORE_VERSAMENTO', stato_a: 'ERRORE_VERSAMENTO' },
    ])
  })

  it('M1: da ERRORE_VERSAMENTO il riscarico chiude anche il vecchio pacchetto (ANNULLATO, SORGENTE_ALTERATA, evento con l ADMIN); dopo la preparazione un solo pacchetto vivo e nessun errore rosso', async () => {
    const { s, x, pacchetto } = await scenario()
    await portaAErrore(pacchetto, 'SORGENTE_ALTERATA')
    await altera(x.id)
    await servizio.riscarica(s.tenantId, UTENTE, pacchetto)
    const [vecchio] = await owner.$queryRawUnsafe<{ stato: string; motivo: string | null }[]>(
      `SELECT stato::text, motivo_annullamento AS motivo FROM pacchetti_conservazione WHERE id = $1::uuid`,
      pacchetto
    )
    expect(vecchio).toEqual({ stato: 'ANNULLATO', motivo: 'SORGENTE_ALTERATA' })
    const annullo = await owner.$queryRawUnsafe<
      { stato_da: string; stato_a: string; codice: string; utente_id: string }[]
    >(
      `SELECT stato_da::text, stato_a::text, codice, utente_id::text
       FROM eventi_pacchetto_conservazione WHERE pacchetto_id = $1::uuid AND tipo = 'ANNULLATO'`,
      pacchetto
    )
    expect(annullo).toEqual([
      {
        stato_da: 'ERRORE_VERSAMENTO',
        stato_a: 'ANNULLATO',
        codice: 'SORGENTE_ALTERATA',
        utente_id: UTENTE,
      },
    ])
    await prepara.preparaAzienda(s.tenantId, { creatoDa: null })
    const dopo = await pacchettiFir(s.tenantId)
    expect(dopo.map(p => p.stato).sort()).toEqual(['ANNULLATO', 'DA_VERSARE'])
    expect(dopo.filter(p => p.stato === 'ERRORE_VERSAMENTO')).toHaveLength(0)
  })

  it('B2: un errore senza status (credenziali mancanti) diventa 502 con un messaggio chiaro, non 500', async () => {
    const { s, x, f, pacchetto } = await scenario()
    await portaAErrore(pacchetto, 'SORGENTE_ALTERATA')
    await altera(x.id)
    risposta = async () => {
      throw new Error('credenziali RENTRI assenti')
    }
    await expect(servizio.riscarica(s.tenantId, UTENTE, pacchetto)).rejects.toMatchObject({
      status: 502,
      response: { error: 'ENTE_NON_DISPONIBILE' },
    })
    // Nessuna riga, nessun annullamento del vecchio pacchetto.
    expect(await righeXfir(s.tenantId, f.firId)).toHaveLength(1)
    expect(await eventiRiscarico(pacchetto)).toHaveLength(0)
    const [vecchio] = await pacchettiFir(s.tenantId)
    expect(vecchio.stato).toBe('ERRORE_VERSAMENTO')
  })

  it('B5: se l evento XFIR_INTEGRO non si scrive, resta l errore originale (409)', async () => {
    const { s, x, pacchetto } = await scenario()
    await portaAErrore(pacchetto, 'SORGENTE_ALTERATA')
    await altera(x.id)
    await servizio.riscarica(s.tenantId, UTENTE, pacchetto)
    jest
      .spyOn(servizio as unknown as { registraEvento: () => Promise<void> }, 'registraEvento')
      .mockRejectedValueOnce(new Error('database non raggiungibile'))
    await expect(servizio.riscarica(s.tenantId, UTENTE, pacchetto)).rejects.toMatchObject({
      status: 409,
      response: { error: 'XFIR_INTEGRO' },
    })
  })

  it('un secondo riscarico con la riga nuova integra: 409 XFIR_INTEGRO, nulla di nuovo', async () => {
    const { s, f, x, pacchetto } = await scenario()
    await portaAErrore(pacchetto, 'SORGENTE_ALTERATA')
    await altera(x.id)
    await servizio.riscarica(s.tenantId, UTENTE, pacchetto)
    await expect(servizio.riscarica(s.tenantId, UTENTE, pacchetto)).rejects.toMatchObject({
      status: 409,
      response: { error: 'XFIR_INTEGRO' },
    })
    expect(await righeXfir(s.tenantId, f.firId)).toHaveLength(2)
    // Anche il download che non archivia nulla lascia traccia: due eventi, il secondo con l'esito.
    const eventi = await eventiRiscarico(pacchetto)
    expect(eventi.map(e => e.codice)).toEqual(['XFIR_RISCARICATO', 'XFIR_INTEGRO'])
    expect(eventi.every(e => e.utente_id === UTENTE && e.stato_da === e.stato_a)).toBe(true)
  })

  it('riga riscritta con il suo hash (autoconsistente) ma diversa dal pacchetto: il riscarico archivia i byte dell ente', async () => {
    const { s, f, x, pacchetto } = await scenario()
    await portaAErrore(pacchetto, 'SORGENTE_ALTERATA')
    const altro = Buffer.from('contenuto riscritto')
    await owner.$executeRawUnsafe(
      `UPDATE fir_xfir_rentri SET contenuto = $2, sha256 = $3, dimensione = $4::int WHERE id = $1::uuid`,
      x.id,
      altro,
      sha(altro),
      altro.length
    )
    const esito = await servizio.riscarica(s.tenantId, UTENTE, pacchetto)
    expect(esito.riscarico).toBe(0)
    expect(await righeXfir(s.tenantId, f.firId)).toHaveLength(2)
  })

  it('sorgente integra: 409 SORGENTE_INTEGRA e l ente non viene chiamato', async () => {
    const { s, pacchetto } = await scenario()
    await portaAErrore(pacchetto, 'SORGENTE_ALTERATA')
    await expect(servizio.riscarica(s.tenantId, UTENTE, pacchetto)).rejects.toMatchObject({
      status: 409,
      response: { error: 'SORGENTE_INTEGRA' },
    })
    expect(chiamateEnte).toBe(0)
  })

  it('stati e motivi non ammessi, e pacchetti non FIR: 409 NON_RISCARICABILE, ente mai chiamato', async () => {
    const a = await scenario()
    await altera(a.x.id)
    // DA_VERSARE
    await expect(servizio.riscarica(a.s.tenantId, UTENTE, a.pacchetto)).rejects.toMatchObject({
      status: 409,
      response: { error: 'NON_RISCARICABILE' },
    })
    // ERRORE_VERSAMENTO con un altro codice
    await portaAErrore(a.pacchetto, 'E_ALTRO')
    await expect(servizio.riscarica(a.s.tenantId, UTENTE, a.pacchetto)).rejects.toMatchObject({
      status: 409,
      response: { error: 'NON_RISCARICABILE' },
    })
    // Un pacchetto del registro
    await portaAErrore(a.registro, 'SORGENTE_ALTERATA')
    await expect(servizio.riscarica(a.s.tenantId, UTENTE, a.registro)).rejects.toMatchObject({
      status: 409,
      response: { error: 'NON_RISCARICABILE' },
    })
    // ANNULLATO con motivo MANUALE
    const b = await scenario()
    await owner.$executeRawUnsafe(
      `UPDATE pacchetti_conservazione SET stato = 'ANNULLATO', motivo_annullamento = 'MANUALE' WHERE id = $1::uuid`,
      b.pacchetto
    )
    await altera(b.x.id)
    await expect(servizio.riscarica(b.s.tenantId, UTENTE, b.pacchetto)).rejects.toMatchObject({
      status: 409,
      response: { error: 'NON_RISCARICABILE' },
    })
    expect(chiamateEnte).toBe(0)
  })

  it('isolamento: un altra azienda riceve 404 e non succede nulla', async () => {
    const a = await scenario()
    const b = await scenario()
    await portaAErrore(a.pacchetto, 'SORGENTE_ALTERATA')
    await altera(a.x.id)
    await expect(servizio.riscarica(b.s.tenantId, UTENTE, a.pacchetto)).rejects.toMatchObject({
      status: 404,
      response: { error: 'PACCHETTO_NON_TROVATO' },
    })
    expect(chiamateEnte).toBe(0)
    expect(await righeXfir(a.s.tenantId, a.f.firId)).toHaveLength(1)
  })

  it('modulo rentri spento: 403 MODULO_NON_ATTIVO, ente non chiamato', async () => {
    const { s, x, pacchetto } = await scenario()
    await portaAErrore(pacchetto, 'SORGENTE_ALTERATA')
    await altera(x.id)
    rentriAttivo = false
    await expect(servizio.riscarica(s.tenantId, UTENTE, pacchetto)).rejects.toMatchObject({
      status: 403,
      response: { error: 'MODULO_NON_ATTIVO' },
    })
    expect(chiamateEnte).toBe(0)
  })

  it('errori dell ente tradotti: xFIR non trovato = 409, ente non raggiungibile = 502; nessuna riga nuova', async () => {
    const { s, f, x, pacchetto } = await scenario()
    await portaAErrore(pacchetto, 'SORGENTE_ALTERATA')
    await altera(x.id)
    risposta = async () => {
      throw new RentriApiError(404, 'Non trovato', undefined, false)
    }
    await expect(servizio.riscarica(s.tenantId, UTENTE, pacchetto)).rejects.toMatchObject({
      status: 409,
      response: { error: 'XFIR_NON_TROVATO' },
    })
    risposta = async () => {
      throw new RentriApiError(503, 'Servizio non disponibile', undefined, true)
    }
    await expect(servizio.riscarica(s.tenantId, UTENTE, pacchetto)).rejects.toMatchObject({
      status: 502,
      response: { error: 'ENTE_NON_DISPONIBILE' },
    })
    expect(await righeXfir(s.tenantId, f.firId)).toHaveLength(1)
    // L'ente non ha restituito nulla: nessun riscarico, nessun evento.
    expect(await eventiRiscarico(pacchetto)).toHaveLength(0)
  })

  it('nei messaggi di errore non compaiono identificativi', async () => {
    const { s, f, x, pacchetto } = await scenario()
    await portaAErrore(pacchetto, 'SORGENTE_ALTERATA')
    await altera(x.id)
    await servizio.riscarica(s.tenantId, UTENTE, pacchetto)
    let testo = ''
    try {
      await servizio.riscarica(s.tenantId, UTENTE, pacchetto)
    } catch (errore) {
      testo = JSON.stringify((errore as { response: unknown }).response)
    }
    expect(testo).toContain('XFIR_INTEGRO')
    for (const id of [s.tenantId, f.firId, x.id, pacchetto, numeri.get(f.firId) as string]) {
      expect(testo).not.toContain(id)
    }
  })
})
