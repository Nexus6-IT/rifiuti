/**
 * Riconciliazione dei versamenti (C8) contro un Postgres reale, COME `wasteflow_app` (RLS ENABLE+FORCE), con il
 * conservatore fake: VERSATO -> CONSERVATO con il rapporto (impronte uguali o diverse), VERSATO -> RIFIUTATO,
 * INCERTO -> VERSATO (trovato) o DA_VERSARE (non trovato) con il margine di sicurezza dopo un timeout, FIR superato
 * (B5 di C6) -> ANNULLATO, riconciliazione con l'interruttore spento, due istanze in parallelo, e il percorso unico
 * DA_VERSARE -> CONSERVATO (preparazione, versamento, riconciliazione).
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
import { ElaboraVersamentoService } from './elabora-versamento.service'
import { PreparaPacchettiService, VERIFICA_MODULO_CONSERVAZIONE } from './prepara-pacchetti.service'
import {
  MARGINE_INCERTO_MS,
  RiconciliaVersamentiService,
  type EsitoRiconciliazione,
} from './riconcilia-versamenti.service'
import { RegistroConservatori } from './registro-conservatori'

const CHIAVE = 'chiave-di-cifratura-di-prova-conservazione-c8'
const SEGRETO = 'apikey-SEGRETISSIMA-C8-24680'
const MIN = 60_000
const T0 = new Date('2026-06-01T10:00:00.000Z')
const dopo = (minuti: number) => new Date(T0.getTime() + minuti * MIN)
const sha = (b: Buffer | string) => createHash('sha256').update(b).digest('hex')

describe('RiconciliaVersamentiService — Postgres reale, ruolo wasteflow_app, conservatore fake', () => {
  const owner = new PrismaClient({ datasourceUrl: urlProprietario })
  let app: PrismaService
  let fake: ConservatoreFake
  let registro: RegistroConservatori
  let configurazione: ConfigurazioneConservazioneService
  let versamento: ElaboraVersamentoService
  let riconcilia: RiconciliaVersamentiService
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

  const nuovoServizio = () =>
    new RiconciliaVersamentiService(
      app,
      new ConfigurazioneConservazioneService(
        app,
        { get: () => CHIAVE } as unknown as ConfigService,
        registro
      ),
      registro
    )

  beforeEach(() => {
    fake = new ConservatoreFake(() => T0)
    registro = new RegistroConservatori([fake])
    configurazione = new ConfigurazioneConservazioneService(
      app,
      { get: () => CHIAVE } as unknown as ConfigService,
      registro
    )
    versamento = new ElaboraVersamentoService(app, configurazione, registro)
    riconcilia = nuovoServizio()
  })
  afterEach(() => jest.restoreAllMocks())

  /** Credenziali VERE (cifrate con la chiave di prova): la riconciliazione le decifra a ogni giro. */
  const credenziali = (tenantId: string) =>
    owner.$executeRawUnsafe(
      `UPDATE configurazioni_conservazione SET credenziali_cifrate = $2 WHERE tenant_id = $1::uuid`,
      tenantId,
      cifraSegreto(JSON.stringify({ apiKey: SEGRETO }), CHIAVE, 'CONSERVAZIONE_CREDENTIAL_ENC_KEY')
    )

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
    await credenziali(s.tenantId)
    for (let i = 0; i < n; i++) await creaEsportazione(owner, s)
    const r = await prepara.preparaAzienda(s.tenantId)
    expect(r.creati).toBe(n)
    return { tenantId: s.tenantId, ids: r.pacchetti.map(p => p.id), userId: s.userId }
  }

  const versa = (tenantId: string, ora: Date = T0) =>
    versamento.giroAzienda(tenantId, ora, { versamenti: true })
  const riconcilio = (
    tenantId: string,
    ora: Date = T0,
    s: RiconciliaVersamentiService = riconcilia
  ): Promise<EsitoRiconciliazione> => s.giroAzienda(tenantId, ora)

  interface RigaPacchetto {
    id: string
    stato: string
    id_versamento: string | null
    tentativi: number
    prossimo: Date | null
    errore_codice: string | null
    errore_messaggio: string | null
    motivo: string | null
    rapporto: Buffer | null
    rapporto_sha256: string | null
    rapporto_tipo_mime: string | null
    rapporto_firmato: boolean | null
    preso_in_carico_il: Date | null
    rapporto_ricevuto_il: Date | null
    rapporto_corrisponde: boolean | null
  }
  const leggi = async (id: string): Promise<RigaPacchetto> =>
    (
      await owner.$queryRawUnsafe<RigaPacchetto[]>(
        `SELECT id::text, stato::text, id_versamento, tentativi, prossimo_tentativo_il AS prossimo,
                ultimo_errore_codice AS errore_codice, ultimo_errore_messaggio AS errore_messaggio,
                motivo_annullamento AS motivo, rapporto, rapporto_sha256, rapporto_tipo_mime, rapporto_firmato,
                preso_in_carico_il, rapporto_ricevuto_il, rapporto_corrisponde
           FROM pacchetti_conservazione WHERE id = $1::uuid`,
        id
      )
    )[0]
  const eventi = async (id: string) =>
    (
      await owner.$queryRawUnsafe<
        {
          tipo: string
          da: string | null
          a: string | null
          codice: string | null
          msg: string | null
        }[]
      >(
        `SELECT tipo, stato_da::text AS da, stato_a::text AS a, codice, messaggio AS msg
           FROM eventi_pacchetto_conservazione WHERE pacchetto_id = $1::uuid ORDER BY ordine`,
        id
      )
    ).filter(e => e.tipo !== 'CREATO')
  const tipiEventi = async (id: string) => (await eventi(id)).map(e => e.tipo)

  /** Porta il pacchetto a VERSATO col fake e verifica il punto di partenza. */
  async function versato(idArchivio = 'ARCH-0') {
    const s = await scenario(idArchivio)
    await versa(s.tenantId)
    expect((await leggi(s.ids[0])).stato).toBe('VERSATO')
    return s
  }

  describe('VERSATO: stato() e rapporto', () => {
    it('IN_ELABORAZIONE: resta VERSATO senza eventi; alla chiamata dopo PRESO_IN_CARICO -> CONSERVATO con byte e sha del rapporto', async () => {
      const { tenantId, ids } = await versato()
      const stato = jest.spyOn(fake, 'stato')

      const primo = await riconcilio(tenantId, dopo(1))
      expect(primo).toMatchObject({ ancoraInElaborazione: 1, conservati: 0, errori: 0 })
      expect((await leggi(ids[0])).stato).toBe('VERSATO')
      expect(await tipiEventi(ids[0])).toEqual(['PRENOTATO', 'VERSATO'])

      const secondo = await riconcilio(tenantId, dopo(2))
      expect(secondo).toMatchObject({ conservati: 1, nonCorrispondenti: 0, errori: 0 })
      expect(stato).toHaveBeenCalledTimes(2)
      const risposta = await stato.mock.results[1].value
      const p = await leggi(ids[0])
      expect(p.stato).toBe('CONSERVATO')
      expect(p.rapporto?.equals(risposta.rapporto.file)).toBe(true)
      expect(p.rapporto_sha256).toBe(sha(risposta.rapporto.file))
      expect(p).toMatchObject({
        rapporto_tipo_mime: 'application/xml',
        rapporto_firmato: false,
        rapporto_corrisponde: true,
        errore_codice: null,
      })
      expect(p.preso_in_carico_il?.toISOString()).toBe(T0.toISOString())
      expect(p.rapporto_ricevuto_il?.toISOString()).toBe(dopo(2).toISOString())
      expect(await eventi(ids[0])).toEqual([
        { tipo: 'PRENOTATO', da: 'DA_VERSARE', a: 'IN_VERSAMENTO', codice: null, msg: null },
        { tipo: 'VERSATO', da: 'IN_VERSAMENTO', a: 'VERSATO', codice: null, msg: null },
        {
          tipo: 'RAPPORTO_RICEVUTO',
          da: 'VERSATO',
          a: 'CONSERVATO',
          codice: null,
          msg: null,
        },
      ])
      // Un terzo giro non interroga piu il conservatore per questo pacchetto.
      await riconcilio(tenantId, dopo(3))
      expect(stato).toHaveBeenCalledTimes(2)
    })

    it('rapporto con impronte diverse (archivio …5): CONSERVATO con rapporto_corrisponde=false e le differenze nell evento, senza contenuti', async () => {
      const { tenantId, ids } = await versato('ARCH-5')
      await riconcilio(tenantId, dopo(1))
      const esito = await riconcilio(tenantId, dopo(2))
      expect(esito).toMatchObject({ conservati: 1, nonCorrispondenti: 1 })
      const p = await leggi(ids[0])
      expect(p).toMatchObject({ stato: 'CONSERVATO', rapporto_corrisponde: false })
      expect(p.rapporto_sha256).toBe(sha(p.rapporto as Buffer))
      const ev = await eventi(ids[0])
      expect(ev.map(e => e.tipo)).toEqual([
        'PRENOTATO',
        'VERSATO',
        'RAPPORTO_RICEVUTO',
        'RAPPORTO_NON_CORRISPONDENTE',
      ])
      const diff = ev[3]
      expect(diff).toMatchObject({ da: 'VERSATO', a: 'CONSERVATO', codice: 'IMPRONTE_DIVERSE' })
      expect(diff.msg).toMatch(/SHA_DIVERSO/)
      // Solo tipo e nome file: nessuna impronta e nessun contenuto.
      expect(diff.msg).not.toMatch(/[0-9a-f]{40}/)
      expect(diff.msg).not.toContain('<')
    })

    it('stato() RIFIUTATO: VERSATO -> RIFIUTATO con il codice del conservatore (ripulito), evento RIFIUTATO', async () => {
      const { tenantId, ids } = await versato()
      jest.spyOn(fake, 'stato').mockResolvedValue({
        tipo: 'RIFIUTATO',
        codice: 'FORMATO_NON_VALIDO',
        messaggio: `Documento non valido per mario.rossi@example.com RSSMRA80A01H501U ${SEGRETO}`,
      })
      const esito = await riconcilio(tenantId, dopo(1))
      expect(esito).toMatchObject({ rifiutati: 1, errori: 0 })
      const p = await leggi(ids[0])
      expect(p).toMatchObject({
        stato: 'RIFIUTATO',
        errore_codice: 'FORMATO_NON_VALIDO',
        id_versamento: expect.stringMatching(/^fake-ver-/),
      })
      expect(p.errore_messaggio).not.toContain('example.com')
      expect(p.errore_messaggio).not.toContain('RSSMRA80A01H501U')
      expect(await tipiEventi(ids[0])).toEqual(['PRENOTATO', 'VERSATO', 'RIFIUTATO'])
      expect(JSON.stringify(await eventi(ids[0]))).not.toContain('example.com')
    })

    it('un RIFIUTATO remoto senza codice usa un codice di ripiego (il CHECK lo esige)', async () => {
      const { tenantId, ids } = await versato()
      jest
        .spyOn(fake, 'stato')
        .mockResolvedValue({ tipo: 'RIFIUTATO', codice: '  ', messaggio: 'no' })
      await riconcilio(tenantId, dopo(1))
      expect(await leggi(ids[0])).toMatchObject({
        stato: 'RIFIUTATO',
        errore_codice: 'RIFIUTATO_DAL_CONSERVATORE',
      })
    })

    it('un guasto di stato() o un rapporto malformato: errore contato, il pacchetto resta VERSATO e gli altri proseguono', async () => {
      const s = await scenario('ARCH-0', 3)
      await versa(s.tenantId)
      const originale = fake.stato.bind(fake)
      let n = 0
      jest.spyOn(fake, 'stato').mockImplementation(async (ctx, id) => {
        n++
        if (n === 1) throw new Error(`boom ${SEGRETO}`)
        if (n === 2)
          return { tipo: 'PRESO_IN_CARICO', rapporto: { file: Buffer.alloc(0) } } as never
        return originale(ctx, id)
      })
      const esito = await riconcilio(s.tenantId, dopo(1))
      expect(esito).toMatchObject({ errori: 2, ancoraInElaborazione: 1 })
      const stati = await Promise.all(s.ids.map(async id => (await leggi(id)).stato))
      expect(stati).toEqual(['VERSATO', 'VERSATO', 'VERSATO'])
      for (const id of s.ids) expect(JSON.stringify(await eventi(id))).not.toContain(SEGRETO)
    })

    it('ruota: un pacchetto interrogato e ancora in elaborazione non blocca quelli dopo (limite per giro)', async () => {
      const s = await scenario('ARCH-0', 3)
      await versa(s.tenantId)
      const piccolo = nuovoServizio()
      piccolo.limitePerGiro = 1
      const interrogati: string[] = []
      const originale = fake.stato.bind(fake)
      jest.spyOn(fake, 'stato').mockImplementation(async (ctx, id) => {
        interrogati.push(id)
        return originale(ctx, id)
      })
      await riconcilio(s.tenantId, dopo(1), piccolo)
      await riconcilio(s.tenantId, dopo(2), piccolo)
      await riconcilio(s.tenantId, dopo(3), piccolo)
      expect(new Set(interrogati).size).toBe(3)
    })
  })

  describe('rapporto: differenze, tetto di durata e ABA (finding bassi della review)', () => {
    const rapportoCon = (impronte: Record<string, string>) =>
      ({
        tipo: 'PRESO_IN_CARICO',
        rapporto: {
          file: Buffer.from('<rapporto/>'),
          tipoMime: 'application/xml',
          firmato: false,
          impronte,
          presoInCaricoIl: T0,
        },
      }) as const
    const nomiFile = async (id: string) =>
      (
        await owner.$queryRawUnsafe<{ nome_file: string; sha256: string }[]>(
          `SELECT nome_file, sha256 FROM documenti_pacchetto_conservazione WHERE pacchetto_id = $1::uuid ORDER BY ordine`,
          id
        )
      ).map(d => [d.nome_file, d.sha256] as const)

    it('documento MANCANTE nel rapporto: CONSERVATO con rapporto_corrisponde=false e MANCANTE:<nome> nell evento', async () => {
      const { tenantId, ids } = await versato()
      const [[nome]] = await nomiFile(ids[0])
      jest.spyOn(fake, 'stato').mockResolvedValue(rapportoCon({}))
      expect(await riconcilio(tenantId, dopo(1))).toMatchObject({
        conservati: 1,
        nonCorrispondenti: 1,
      })
      expect(await leggi(ids[0])).toMatchObject({
        stato: 'CONSERVATO',
        rapporto_corrisponde: false,
      })
      const ev = (await eventi(ids[0])).find(e => e.tipo === 'RAPPORTO_NON_CORRISPONDENTE')
      expect(ev?.msg).toBe(`MANCANTE:${nome}`)
    })

    it('documento IN_PIU nel rapporto: il nome file del conservatore e ripulito (email, numeri di 11 cifre) e troncato nell evento', async () => {
      const { tenantId, ids } = await versato()
      const attesi = Object.fromEntries(await nomiFile(ids[0]))
      const sporco = `mario.rossi@example.com_12345678901_${'x'.repeat(300)}.xml`
      jest
        .spyOn(fake, 'stato')
        .mockResolvedValue(rapportoCon({ ...attesi, [sporco]: 'a'.repeat(64) }))
      await riconcilio(tenantId, dopo(1))
      const ev = (await eventi(ids[0])).find(e => e.tipo === 'RAPPORTO_NON_CORRISPONDENTE')
      expect(ev?.msg).toMatch(/^IN_PIU:/)
      expect(ev?.msg).not.toContain('example.com')
      expect(ev?.msg).not.toContain('12345678901')
      expect((ev?.msg ?? '').length).toBeLessThanOrEqual(130)
    })

    it('tetto di durata: stato() appeso oltre il timeout = errore contato, il pacchetto resta VERSATO', async () => {
      const { tenantId, ids } = await versato()
      riconcilia.timeoutConservatoreMs = 20
      jest.spyOn(fake, 'stato').mockImplementation(() => new Promise(() => undefined))
      expect(await riconcilio(tenantId, dopo(1))).toMatchObject({ errori: 1, conservati: 0 })
      expect((await leggi(ids[0])).stato).toBe('VERSATO')
    })

    it('tetto di durata: cerca() appesa oltre il timeout = errore contato, il pacchetto resta INCERTO', async () => {
      const { tenantId, ids } = await scenario('ARCH-4')
      await versa(tenantId)
      riconcilia.timeoutConservatoreMs = 20
      jest.spyOn(fake, 'cerca').mockImplementation(() => new Promise(() => undefined))
      expect(await riconcilio(tenantId, dopo(11))).toMatchObject({ errori: 1, nonTrovati: 0 })
      expect((await leggi(ids[0])).stato).toBe('INCERTO')
    })

    it('ABA su INCERTO: se mentre cerca() risponde il pacchetto fa INCERTO -> DA_VERSARE -> IN_VERSAMENTO -> INCERTO, l esito vecchio non si scrive', async () => {
      const { tenantId, ids } = await scenario('ARCH-4')
      await versa(tenantId)
      jest.spyOn(fake, 'cerca').mockImplementation(async () => {
        for (const stato of ['DA_VERSARE', 'IN_VERSAMENTO', 'INCERTO']) {
          await owner.$executeRawUnsafe(
            `UPDATE pacchetti_conservazione SET stato = $2::stato_pacchetto_conservazione,
               prenotato_il = CASE WHEN $2 = 'IN_VERSAMENTO' THEN now() ELSE prenotato_il END,
               versione_riga = versione_riga + 1, updated_at = now() WHERE id = $1::uuid`,
            ids[0],
            stato
          )
        }
        return null
      })
      expect(await riconcilio(tenantId, dopo(11))).toMatchObject({ nonTrovati: 0, errori: 0 })
      expect((await leggi(ids[0])).stato).toBe('INCERTO')
      expect(await tipiEventi(ids[0])).not.toContain('NON_TROVATO')
    })
  })

  describe('INCERTO: cerca() e margine di sicurezza', () => {
    it('trovato (archivio …3): INCERTO -> VERSATO con id_versamento e evento TROVATO; poi il rapporto lo porta a CONSERVATO', async () => {
      const { tenantId, ids } = await scenario('ARCH-3')
      await versa(tenantId)
      expect((await leggi(ids[0])).stato).toBe('INCERTO')
      const cerca = jest.spyOn(fake, 'cerca')

      const esito = await riconcilio(tenantId, dopo(11))
      expect(esito).toMatchObject({ trovati: 1, nonTrovati: 0, errori: 0 })
      expect(cerca).toHaveBeenCalledTimes(1)
      expect(cerca.mock.calls[0][1].chiaveIdempotenza).toBe(ids[0])
      const p = await leggi(ids[0])
      expect(p).toMatchObject({ stato: 'VERSATO', errore_codice: null })
      expect(p.id_versamento).toMatch(/^fake-ver-/)
      expect(await eventi(ids[0])).toEqual([
        { tipo: 'PRENOTATO', da: 'DA_VERSARE', a: 'IN_VERSAMENTO', codice: null, msg: null },
        { tipo: 'INCERTO', da: 'IN_VERSAMENTO', a: 'INCERTO', codice: 'ESITO_INCERTO', msg: null },
        { tipo: 'TROVATO', da: 'INCERTO', a: 'VERSATO', codice: null, msg: expect.any(String) },
      ])
      // Il giro dopo prosegue con stato() e arriva al rapporto (in due chiamate).
      await riconcilio(tenantId, dopo(12))
      await riconcilio(tenantId, dopo(13))
      expect((await leggi(ids[0])).stato).toBe('CONSERVATO')
    })

    it('non trovato (archivio …4): INCERTO -> DA_VERSARE con evento NON_TROVATO; il giro di versamento dopo lo versa con la stessa chiave', async () => {
      const { tenantId, ids } = await scenario('ARCH-4')
      await versa(tenantId)
      expect((await leggi(ids[0])).stato).toBe('INCERTO')
      const esito = await riconcilio(tenantId, dopo(11))
      expect(esito).toMatchObject({ trovati: 0, nonTrovati: 1 })
      const p = await leggi(ids[0])
      expect(p).toMatchObject({ stato: 'DA_VERSARE', id_versamento: null, prossimo: null })
      expect(await tipiEventi(ids[0])).toEqual(['PRENOTATO', 'INCERTO', 'NON_TROVATO'])
      const versaSpia = jest.spyOn(fake, 'versa')
      await versa(tenantId, dopo(12))
      expect(versaSpia.mock.calls[0][1].chiaveIdempotenza).toBe(ids[0])
      expect((await leggi(ids[0])).stato).toBe('VERSATO')
    })

    it('R2-B2: dopo un TIMEOUT_VERSAMENTO niente cerca() prima del margine di 10 minuti dall ultimo tentativo', async () => {
      const { tenantId, ids } = await scenario('ARCH-3')
      // la chiamata abbandonata (timeout) puo ancora arrivare: l'esito e INCERTO con codice TIMEOUT_VERSAMENTO
      versamento.timeoutVersamentoMs = 20
      jest.spyOn(fake, 'versa').mockImplementation(() => new Promise(() => undefined))
      await versa(tenantId, T0)
      expect(await leggi(ids[0])).toMatchObject({
        stato: 'INCERTO',
        errore_codice: 'TIMEOUT_VERSAMENTO',
      })
      const cerca = jest.spyOn(fake, 'cerca')

      const presto = await riconcilio(tenantId, new Date(T0.getTime() + MARGINE_INCERTO_MS - 1))
      expect(presto).toMatchObject({ inAttesaMargine: 1, trovati: 0, nonTrovati: 0 })
      expect(cerca).not.toHaveBeenCalled()
      expect((await leggi(ids[0])).stato).toBe('INCERTO')

      const tardi = await riconcilio(tenantId, new Date(T0.getTime() + MARGINE_INCERTO_MS))
      expect(tardi).toMatchObject({ inAttesaMargine: 0, nonTrovati: 1 })
      expect(cerca).toHaveBeenCalledTimes(1)
      expect((await leggi(ids[0])).stato).toBe('DA_VERSARE')
    })

    it('il margine vale anche per lo stallo (tentativo piu recente fra prenotazione e passaggio a INCERTO)', async () => {
      const { tenantId, ids } = await scenario('ARCH-0')
      await owner.$executeRawUnsafe(
        `UPDATE pacchetti_conservazione SET stato = 'IN_VERSAMENTO', prenotato_il = $2::timestamptz WHERE id = $1::uuid`,
        ids[0],
        dopo(-16)
      )
      expect(await versamento.segnaStalli(tenantId, T0)).toBe(1)
      const cerca = jest.spyOn(fake, 'cerca')
      // prenotato 16 minuti fa ma segnato INCERTO solo ora: il margine parte da ora
      expect(await riconcilio(tenantId, dopo(5))).toMatchObject({ inAttesaMargine: 1 })
      expect(cerca).not.toHaveBeenCalled()
      expect(await riconcilio(tenantId, dopo(10))).toMatchObject({ nonTrovati: 1 })
    })

    it('un guasto di cerca(): errore contato, il pacchetto resta INCERTO e non viene richiamato subito', async () => {
      const { tenantId, ids } = await scenario('ARCH-4')
      await versa(tenantId)
      const cerca = jest.spyOn(fake, 'cerca').mockRejectedValue(new Error(`boom ${SEGRETO}`))
      expect(await riconcilio(tenantId, dopo(11))).toMatchObject({ errori: 1 })
      expect((await leggi(ids[0])).stato).toBe('INCERTO')
      // subito dopo: in pausa (prossimo_tentativo_il), cosi gli altri non restano indietro
      await riconcilio(tenantId, dopo(12))
      expect(cerca).toHaveBeenCalledTimes(1)
      await riconcilio(tenantId, dopo(30))
      expect(cerca).toHaveBeenCalledTimes(2)
      expect(JSON.stringify(await eventi(ids[0]))).not.toContain(SEGRETO)
    })

    it('M1: se mentre cerca() risponde «non trovato» l ambiente della configurazione cambia, il pacchetto NON torna DA_VERSARE nel vecchio ambiente: ANNULLATO con CAMBIO_AMBIENTE ed evento', async () => {
      const { tenantId, ids } = await scenario('ARCH-4')
      await versa(tenantId)
      jest.spyOn(fake, 'cerca').mockImplementation(async () => {
        await owner.$executeRawUnsafe(
          `UPDATE configurazioni_conservazione SET ambiente = 'PRODUZIONE' WHERE tenant_id = $1::uuid`,
          tenantId
        )
        return null
      })
      const esito = await riconcilio(tenantId, dopo(11))
      expect(esito).toMatchObject({ errori: 0 })
      expect(await leggi(ids[0])).toMatchObject({ stato: 'ANNULLATO', motivo: 'CAMBIO_AMBIENTE' })
      const ev = await eventi(ids[0])
      expect(ev.map(e => [e.tipo, e.a, e.codice])).toEqual([
        ['PRENOTATO', 'IN_VERSAMENTO', null],
        ['INCERTO', 'INCERTO', 'ESITO_INCERTO'],
        ['NON_TROVATO', 'DA_VERSARE', null],
        ['ANNULLATO', 'ANNULLATO', 'CAMBIO_AMBIENTE'],
      ])
    })

    it('M1: con la configurazione invariata il «non trovato» riporta a DA_VERSARE come prima; con il tipo disattivato nel frattempo: ANNULLATO TIPO_DISATTIVATO', async () => {
      const { tenantId, ids } = await scenario('ARCH-4')
      await versa(tenantId)
      jest.spyOn(fake, 'cerca').mockImplementation(async () => {
        await owner.$executeRawUnsafe(
          `UPDATE configurazioni_conservazione SET tipi_attivi = '{FIR}' WHERE tenant_id = $1::uuid`,
          tenantId
        )
        return null
      })
      await riconcilio(tenantId, dopo(11))
      expect(await leggi(ids[0])).toMatchObject({ stato: 'ANNULLATO', motivo: 'TIPO_DISATTIVATO' })
    })

    it('un id_versamento inutilizzabile restituito da cerca() resta un errore: nulla cambia', async () => {
      const { tenantId, ids } = await scenario('ARCH-4')
      await versa(tenantId)
      jest.spyOn(fake, 'cerca').mockResolvedValue({ idVersamento: ' ' })
      expect(await riconcilio(tenantId, dopo(11))).toMatchObject({ errori: 1, trovati: 0 })
      expect((await leggi(ids[0])).stato).toBe('INCERTO')
    })
  })

  describe('interruttore, configurazione e concorrenza', () => {
    it('gira anche con versamento_attivo spento: la riconciliazione non versa nulla, chiude solo cio che e gia partito', async () => {
      const { tenantId, ids } = await versato()
      await owner.$executeRawUnsafe(
        `UPDATE configurazioni_conservazione SET versamento_attivo = false WHERE tenant_id = $1::uuid`,
        tenantId
      )
      const versaSpia = jest.spyOn(fake, 'versa')
      await riconcilio(tenantId, dopo(1))
      await riconcilio(tenantId, dopo(2))
      expect((await leggi(ids[0])).stato).toBe('CONSERVATO')
      expect(versaSpia).not.toHaveBeenCalled()
    })

    it('ambiente, conservatore o archivio della configurazione diversi da quelli del pacchetto: non si interroga (credenziali di un altro ambiente)', async () => {
      const { tenantId, ids } = await versato()
      await owner.$executeRawUnsafe(
        `UPDATE configurazioni_conservazione SET ambiente = 'PRODUZIONE' WHERE tenant_id = $1::uuid`,
        tenantId
      )
      const stato = jest.spyOn(fake, 'stato')
      expect(await riconcilio(tenantId, dopo(1))).toMatchObject({ saltati: 1, conservati: 0 })
      expect(stato).not.toHaveBeenCalled()
      expect((await leggi(ids[0])).stato).toBe('VERSATO')
    })

    it('azienda senza configurazione: nessuna chiamata, nessun errore', async () => {
      const s = await creaAziendaRegistro(owner, { annotazioni: 1, config: null as never })
      tenantCreati.push(s.tenantId)
      expect(await riconcilio(s.tenantId)).toMatchObject({ errori: 0, conservati: 0 })
    })

    it('due istanze in parallelo sullo stesso VERSATO: un solo aggiornamento e un solo evento', async () => {
      const { tenantId, ids } = await versato()
      jest.spyOn(fake, 'stato').mockImplementation(async () => ({
        tipo: 'PRESO_IN_CARICO',
        rapporto: {
          file: Buffer.from('<rapporto/>'),
          tipoMime: 'application/xml',
          firmato: false,
          impronte: {},
          presoInCaricoIl: T0,
        },
      }))
      const [a, b] = [nuovoServizio(), nuovoServizio()]
      const esiti = await Promise.all([
        riconcilio(tenantId, dopo(1), a),
        riconcilio(tenantId, dopo(1), b),
      ])
      expect(esiti.reduce((n, e) => n + e.conservati, 0)).toBe(1)
      expect((await leggi(ids[0])).stato).toBe('CONSERVATO')
      expect((await tipiEventi(ids[0])).filter(t => t === 'RAPPORTO_RICEVUTO')).toHaveLength(1)
    })

    it('due istanze in parallelo sullo stesso INCERTO: un solo passaggio e un solo evento', async () => {
      const { tenantId, ids } = await scenario('ARCH-4')
      await versa(tenantId)
      const [a, b] = [nuovoServizio(), nuovoServizio()]
      await Promise.all([riconcilio(tenantId, dopo(11), a), riconcilio(tenantId, dopo(11), b)])
      expect((await leggi(ids[0])).stato).toBe('DA_VERSARE')
      expect((await tipiEventi(ids[0])).filter(t => t === 'NON_TROVATO')).toHaveLength(1)
    })

    it('RLS: l azienda B non vede ne aggiorna i pacchetti di A', async () => {
      const a = await versato()
      const b = await versato()
      const stato = jest.spyOn(fake, 'stato')
      await riconcilio(b.tenantId, dopo(1))
      await riconcilio(b.tenantId, dopo(2))
      expect((await leggi(b.ids[0])).stato).toBe('CONSERVATO')
      expect((await leggi(a.ids[0])).stato).toBe('VERSATO')
      expect(stato).toHaveBeenCalledTimes(2)
    })

    it('nei log solo id e conteggi: mai messaggi del conservatore ne credenziali', async () => {
      const { tenantId } = await versato()
      const righe: string[] = []
      const spie = (['log', 'warn', 'error', 'debug'] as const).map(m =>
        jest.spyOn(Logger.prototype, m).mockImplementation((...a: unknown[]) => {
          righe.push(a.map(String).join(' '))
        })
      )
      jest.spyOn(fake, 'stato').mockRejectedValue(new Error(`boom ${SEGRETO}`))
      await riconcilio(tenantId, dopo(1))
      spie.forEach(x => x.mockRestore())
      expect(righe.join('\n')).not.toContain(SEGRETO)
    })
  })

  describe('FIR superato (B5 di C6)', () => {
    async function dueXfir() {
      const s = await creaAziendaRegistro(owner, {
        annotazioni: 1,
        config: { idArchivio: 'ARCH-0', tipiAttivi: ['FIR'] },
      })
      tenantCreati.push(s.tenantId)
      await credenziali(s.tenantId)
      const f = await creaFir(owner, s.tenantId, s.userId)
      await creaXfir(owner, s.tenantId, f.firId, { testo: 'v1' })
      const r1 = await prepara.preparaAzienda(s.tenantId)
      await creaXfir(owner, s.tenantId, f.firId, { testo: 'v2', origine: 'MANUALE' })
      const r2 = await prepara.preparaAzienda(s.tenantId)
      return {
        tenantId: s.tenantId,
        vecchio: r1.pacchetti.find(p => p.tipo === 'FIR')?.id as string,
        nuovo: r2.pacchetti.find(p => p.tipo === 'FIR')?.id as string,
      }
    }

    it('il FIR DA_VERSARE superato da uno piu recente dello stesso formulario diventa ANNULLATO con motivo SORGENTE_SUPERATA ed evento', async () => {
      const { tenantId, vecchio, nuovo } = await dueXfir()
      expect(await leggi(vecchio)).toMatchObject({ stato: 'DA_VERSARE' })
      const esito = await riconcilio(tenantId, dopo(1))
      expect(esito).toMatchObject({ superati: 1 })
      expect(await leggi(vecchio)).toMatchObject({
        stato: 'ANNULLATO',
        motivo: 'SORGENTE_SUPERATA',
      })
      expect(await leggi(nuovo)).toMatchObject({ stato: 'DA_VERSARE', motivo: null })
      expect(await eventi(vecchio)).toEqual([
        {
          tipo: 'ANNULLATO',
          da: 'DA_VERSARE',
          a: 'ANNULLATO',
          codice: 'SORGENTE_SUPERATA',
          msg: expect.any(String),
        },
      ])
      expect(await tipiEventi(nuovo)).toEqual([])
      // Ripetuto: nulla da fare.
      expect(await riconcilio(tenantId, dopo(2))).toMatchObject({ superati: 0 })
    })

    it('un pacchetto piu recente ANNULLATO non supera il vecchio; uno RIFIUTATO si (la ripresa e Riprova, che e ancora piu recente)', async () => {
      const a = await dueXfir()
      await owner.$executeRawUnsafe(
        `UPDATE pacchetti_conservazione SET stato = 'ANNULLATO', motivo_annullamento = 'MANUALE' WHERE id = $1::uuid`,
        a.nuovo
      )
      expect(await riconcilio(a.tenantId, dopo(1))).toMatchObject({ superati: 0 })
      expect((await leggi(a.vecchio)).stato).toBe('DA_VERSARE')

      const b = await dueXfir()
      await owner.$executeRawUnsafe(
        `UPDATE pacchetti_conservazione SET stato = 'IN_VERSAMENTO', prenotato_il = now() WHERE id = $1::uuid`,
        b.nuovo
      )
      await owner.$executeRawUnsafe(
        `UPDATE pacchetti_conservazione SET stato = 'RIFIUTATO', ultimo_errore_codice = 'E' WHERE id = $1::uuid`,
        b.nuovo
      )
      expect(await riconcilio(b.tenantId, dopo(1))).toMatchObject({ superati: 1 })
      expect((await leggi(b.vecchio)).stato).toBe('ANNULLATO')
    })

    it('REGISTRO e FATTURA non si annullano mai per superamento; un FIR gia IN_VERSAMENTO nemmeno', async () => {
      const s = await scenario('ARCH-0', 2)
      expect(await riconcilio(s.tenantId, dopo(1))).toMatchObject({ superati: 0 })
      for (const id of s.ids) expect((await leggi(id)).stato).toBe('DA_VERSARE')

      const { tenantId, vecchio } = await dueXfir()
      await owner.$executeRawUnsafe(
        `UPDATE pacchetti_conservazione SET stato = 'IN_VERSAMENTO', prenotato_il = now() WHERE id = $1::uuid`,
        vecchio
      )
      expect(await riconcilio(tenantId, dopo(1))).toMatchObject({ superati: 0 })
      expect((await leggi(vecchio)).stato).toBe('IN_VERSAMENTO')
    })

    it('un FIR piu recente di un altro ambiente non supera il vecchio: i pacchetti di ambienti diversi non si sostituiscono', async () => {
      const s = await creaAziendaRegistro(owner, {
        annotazioni: 1,
        config: { idArchivio: 'ARCH-0', tipiAttivi: ['FIR'] },
      })
      tenantCreati.push(s.tenantId)
      await credenziali(s.tenantId)
      const f = await creaFir(owner, s.tenantId, s.userId)
      await creaXfir(owner, s.tenantId, f.firId, { testo: 'v1' })
      const vecchio = (await prepara.preparaAzienda(s.tenantId)).pacchetti[0].id
      // la configurazione passa a PRODUZIONE e arriva un xFIR nuovo: il pacchetto nuovo nasce in PRODUZIONE
      await owner.$executeRawUnsafe(
        `UPDATE configurazioni_conservazione SET ambiente = 'PRODUZIONE' WHERE tenant_id = $1::uuid`,
        s.tenantId
      )
      await creaXfir(owner, s.tenantId, f.firId, { testo: 'v2', origine: 'MANUALE' })
      const nuovo = (await prepara.preparaAzienda(s.tenantId)).pacchetti[0].id
      expect(await leggi(nuovo)).toMatchObject({ stato: 'DA_VERSARE' })
      expect(await riconcilio(s.tenantId, dopo(1))).toMatchObject({ superati: 0 })
      expect((await leggi(vecchio)).stato).toBe('DA_VERSARE')
    })

    it('il passaggio dei superati non richiede la configurazione e non tocca le altre aziende', async () => {
      const a = await dueXfir()
      const altra = await dueXfir()
      await owner.$executeRawUnsafe(
        `DELETE FROM configurazioni_conservazione WHERE tenant_id = $1::uuid`,
        a.tenantId
      )
      expect(await riconcilio(a.tenantId, dopo(1))).toMatchObject({ superati: 1, errori: 0 })
      expect((await leggi(altra.vecchio)).stato).toBe('DA_VERSARE')
    })
  })

  describe('RIFIUTATO superati o di un tipo non piu attivo (M3 d integrazione, estensione di D5)', () => {
    const rifiuta = async (id: string) => {
      await owner.$executeRawUnsafe(
        `UPDATE pacchetti_conservazione SET stato = 'IN_VERSAMENTO', prenotato_il = now() WHERE id = $1::uuid`,
        id
      )
      await owner.$executeRawUnsafe(
        `UPDATE pacchetti_conservazione SET stato = 'RIFIUTATO', ultimo_errore_codice = 'E_PROVA' WHERE id = $1::uuid`,
        id
      )
    }
    async function dueXfirRifiutato() {
      const s = await creaAziendaRegistro(owner, {
        annotazioni: 1,
        config: { idArchivio: 'ARCH-0', tipiAttivi: ['FIR'] },
      })
      tenantCreati.push(s.tenantId)
      await credenziali(s.tenantId)
      const f = await creaFir(owner, s.tenantId, s.userId)
      await creaXfir(owner, s.tenantId, f.firId, { testo: 'v1' })
      const vecchio = (await prepara.preparaAzienda(s.tenantId)).pacchetti[0].id
      await creaXfir(owner, s.tenantId, f.firId, { testo: 'v2', origine: 'MANUALE' })
      const nuovo = (await prepara.preparaAzienda(s.tenantId)).pacchetti[0].id
      await rifiuta(vecchio)
      return { tenantId: s.tenantId, vecchio, nuovo }
    }

    it('un FIR RIFIUTATO con un pacchetto piu recente di un altro xFIR dello stesso formulario diventa ANNULLATO SORGENTE_SUPERATA con evento', async () => {
      const { tenantId, vecchio, nuovo } = await dueXfirRifiutato()
      expect(await riconcilio(tenantId, dopo(1))).toMatchObject({ superati: 1 })
      expect(await leggi(vecchio)).toMatchObject({
        stato: 'ANNULLATO',
        motivo: 'SORGENTE_SUPERATA',
        errore_codice: 'E_PROVA',
      })
      expect(await leggi(nuovo)).toMatchObject({ stato: 'DA_VERSARE' })
      expect((await eventi(vecchio)).at(-1)).toMatchObject({
        tipo: 'ANNULLATO',
        da: 'RIFIUTATO',
        a: 'ANNULLATO',
        codice: 'SORGENTE_SUPERATA',
      })
      expect(await riconcilio(tenantId, dopo(2))).toMatchObject({ superati: 0 })
    })

    it('un RIFIUTATO gia sostituito dalla sua versione successiva (Riprova, stessa chiave) o con il piu recente ANNULLATO non si tocca', async () => {
      const a = await dueXfirRifiutato()
      await owner.$executeRawUnsafe(
        `UPDATE pacchetti_conservazione SET stato = 'ANNULLATO', motivo_annullamento = 'MANUALE' WHERE id = $1::uuid`,
        a.nuovo
      )
      expect(await riconcilio(a.tenantId, dopo(1))).toMatchObject({ superati: 0 })
      expect((await leggi(a.vecchio)).stato).toBe('RIFIUTATO')
    })

    it('un REGISTRO RIFIUTATO resta RIFIUTATO se il tipo e attivo; con il tipo tolto da tipi_attivi diventa ANNULLATO TIPO_DISATTIVATO con evento', async () => {
      const { tenantId, ids } = await scenario('ARCH-0')
      await rifiuta(ids[0])
      expect(await riconcilio(tenantId, dopo(1))).toMatchObject({ disattivati: 0 })
      expect((await leggi(ids[0])).stato).toBe('RIFIUTATO')
      await owner.$executeRawUnsafe(
        `UPDATE configurazioni_conservazione SET tipi_attivi = '{FIR}' WHERE tenant_id = $1::uuid`,
        tenantId
      )
      expect(await riconcilio(tenantId, dopo(2))).toMatchObject({ disattivati: 1 })
      expect(await leggi(ids[0])).toMatchObject({ stato: 'ANNULLATO', motivo: 'TIPO_DISATTIVATO' })
      expect((await eventi(ids[0])).at(-1)).toMatchObject({
        tipo: 'ANNULLATO',
        da: 'RIFIUTATO',
        codice: 'TIPO_DISATTIVATO',
      })
    })

    it('TIPO_DISATTIVATO non tocca i RIFIUTATO di un altro ambiente ne i pacchetti in altri stati', async () => {
      const { tenantId, ids } = await scenario('ARCH-0', 2)
      await rifiuta(ids[0])
      await owner.$executeRawUnsafe(
        `UPDATE configurazioni_conservazione SET tipi_attivi = '{FIR}', ambiente = 'PRODUZIONE' WHERE tenant_id = $1::uuid`,
        tenantId
      )
      expect(await riconcilio(tenantId, dopo(1))).toMatchObject({ disattivati: 0 })
      expect((await leggi(ids[0])).stato).toBe('RIFIUTATO')
      expect((await leggi(ids[1])).stato).toBe('DA_VERSARE')
    })
  })

  describe('ERRORE_VERSAMENTO superati o di un tipo non piu attivo (R1 dell integrazione)', () => {
    const inErrore = async (id: string, codice = 'TENTATIVI_ESAURITI') => {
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
    async function dueXfirErrore(codice?: string) {
      const s = await creaAziendaRegistro(owner, {
        annotazioni: 1,
        config: { idArchivio: 'ARCH-0', tipiAttivi: ['FIR'] },
      })
      tenantCreati.push(s.tenantId)
      await credenziali(s.tenantId)
      const f = await creaFir(owner, s.tenantId, s.userId)
      await creaXfir(owner, s.tenantId, f.firId, { testo: 'v1' })
      const vecchio = (await prepara.preparaAzienda(s.tenantId)).pacchetti[0].id
      await creaXfir(owner, s.tenantId, f.firId, { testo: 'v2', origine: 'MANUALE' })
      const nuovo = (await prepara.preparaAzienda(s.tenantId)).pacchetti[0].id
      await inErrore(vecchio, codice)
      return { tenantId: s.tenantId, vecchio, nuovo }
    }

    it('un FIR in ERRORE_VERSAMENTO (altro errore) con un pacchetto piu recente di un altro xFIR dello stesso formulario diventa ANNULLATO SORGENTE_SUPERATA con evento', async () => {
      const { tenantId, vecchio, nuovo } = await dueXfirErrore('TENTATIVI_ESAURITI')
      expect(await riconcilio(tenantId, dopo(1))).toMatchObject({ superati: 1 })
      expect(await leggi(vecchio)).toMatchObject({
        stato: 'ANNULLATO',
        motivo: 'SORGENTE_SUPERATA',
        errore_codice: 'TENTATIVI_ESAURITI',
      })
      expect((await leggi(nuovo)).stato).toBe('DA_VERSARE')
      expect((await eventi(vecchio)).at(-1)).toMatchObject({
        tipo: 'ANNULLATO',
        da: 'ERRORE_VERSAMENTO',
        codice: 'SORGENTE_SUPERATA',
      })
      expect(await riconcilio(tenantId, dopo(2))).toMatchObject({ superati: 0 })
    })

    it('B-b: un ERRORE_VERSAMENTO per SORGENTE_ALTERATA (manomissione) resta tale anche se superato o di un tipo disattivato: lo chiude solo un ADMIN', async () => {
      const { tenantId, vecchio } = await dueXfirErrore('SORGENTE_ALTERATA')
      expect(await riconcilio(tenantId, dopo(1))).toMatchObject({ superati: 0 })
      expect((await leggi(vecchio)).stato).toBe('ERRORE_VERSAMENTO')
      await owner.$executeRawUnsafe(
        `UPDATE configurazioni_conservazione SET tipi_attivi = '{REGISTRO}' WHERE tenant_id = $1::uuid`,
        tenantId
      )
      expect(await riconcilio(tenantId, dopo(2))).toMatchObject({ disattivati: 0 })
      expect((await leggi(vecchio)).stato).toBe('ERRORE_VERSAMENTO')
      expect(await tipiEventi(vecchio)).not.toContain('ANNULLATO')
    })

    it('un ERRORE_VERSAMENTO con il piu recente ANNULLATO non si tocca', async () => {
      const a = await dueXfirErrore()
      await owner.$executeRawUnsafe(
        `UPDATE pacchetti_conservazione SET stato = 'ANNULLATO', motivo_annullamento = 'MANUALE' WHERE id = $1::uuid`,
        a.nuovo
      )
      expect(await riconcilio(a.tenantId, dopo(1))).toMatchObject({ superati: 0 })
      expect((await leggi(a.vecchio)).stato).toBe('ERRORE_VERSAMENTO')
    })

    it('un REGISTRO in ERRORE_VERSAMENTO di un tipo non piu attivo diventa ANNULLATO TIPO_DISATTIVATO; con il tipo attivo resta', async () => {
      const { tenantId, ids } = await scenario('ARCH-0')
      await inErrore(ids[0], 'CLASSE_NON_CONFIGURATA')
      expect(await riconcilio(tenantId, dopo(1))).toMatchObject({ disattivati: 0 })
      expect((await leggi(ids[0])).stato).toBe('ERRORE_VERSAMENTO')
      await owner.$executeRawUnsafe(
        `UPDATE configurazioni_conservazione SET tipi_attivi = '{FIR}' WHERE tenant_id = $1::uuid`,
        tenantId
      )
      expect(await riconcilio(tenantId, dopo(2))).toMatchObject({ disattivati: 1 })
      expect(await leggi(ids[0])).toMatchObject({ stato: 'ANNULLATO', motivo: 'TIPO_DISATTIVATO' })
      expect((await eventi(ids[0])).at(-1)).toMatchObject({
        tipo: 'ANNULLATO',
        da: 'ERRORE_VERSAMENTO',
        codice: 'TIPO_DISATTIVATO',
      })
    })

    it('R2: un tipo disattivato e poi riattivato: l ERRORE annullato libera la chiave e la preparazione crea la versione successiva da sola (senza Riprova)', async () => {
      const { tenantId, ids } = await scenario('ARCH-0')
      await inErrore(ids[0])
      await owner.$executeRawUnsafe(
        `UPDATE configurazioni_conservazione SET tipi_attivi = '{FIR}' WHERE tenant_id = $1::uuid`,
        tenantId
      )
      await riconcilio(tenantId, dopo(1))
      await owner.$executeRawUnsafe(
        `UPDATE configurazioni_conservazione SET tipi_attivi = '{REGISTRO,FIR}' WHERE tenant_id = $1::uuid`,
        tenantId
      )
      const giro = await prepara.preparaAzienda(tenantId, { creatoDa: null })
      expect(giro.pacchetti.find(p => p.tipo === 'REGISTRO')).toMatchObject({ versione: 2 })
    })
  })

  describe('percorso unico DA_VERSARE -> CONSERVATO (preparazione, versamento, riconciliazione)', () => {
    it('con il fake: DA_VERSARE -> IN_VERSAMENTO -> VERSATO -> CONSERVATO, una cronologia completa e coerente', async () => {
      const { tenantId, ids } = await scenario('ARCH-0')
      expect((await leggi(ids[0])).stato).toBe('DA_VERSARE')

      expect(await versa(tenantId, dopo(0))).toMatchObject({ versati: 1 })
      expect((await leggi(ids[0])).stato).toBe('VERSATO')

      await riconcilio(tenantId, dopo(15))
      expect((await leggi(ids[0])).stato).toBe('VERSATO')
      await riconcilio(tenantId, dopo(30))
      const p = await leggi(ids[0])
      expect(p).toMatchObject({ stato: 'CONSERVATO', rapporto_corrisponde: true, tentativi: 0 })
      expect(p.rapporto_sha256).toBe(sha(p.rapporto as Buffer))

      const tutti = await owner.$queryRawUnsafe<
        { tipo: string; da: string | null; a: string | null }[]
      >(
        `SELECT tipo, stato_da::text AS da, stato_a::text AS a FROM eventi_pacchetto_conservazione
          WHERE pacchetto_id = $1::uuid ORDER BY ordine`,
        ids[0]
      )
      expect(tutti).toEqual([
        { tipo: 'CREATO', da: null, a: 'DA_VERSARE' },
        { tipo: 'PRENOTATO', da: 'DA_VERSARE', a: 'IN_VERSAMENTO' },
        { tipo: 'VERSATO', da: 'IN_VERSAMENTO', a: 'VERSATO' },
        { tipo: 'RAPPORTO_RICEVUTO', da: 'VERSATO', a: 'CONSERVATO' },
      ])
      // CONSERVATO e terminale e occupa la chiave: ne giro del versamento ne della riconciliazione lo toccano piu.
      await versa(tenantId, dopo(60))
      await riconcilio(tenantId, dopo(60))
      expect((await leggi(ids[0])).stato).toBe('CONSERVATO')
      expect(fake.versamenti).toBe(1)
    })
  })
})
