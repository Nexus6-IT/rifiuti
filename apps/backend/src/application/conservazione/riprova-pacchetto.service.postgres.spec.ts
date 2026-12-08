/**
 * `RiprovaPacchettoService` (C7) contro un Postgres reale, COME `wasteflow_app` (RLS FORCE): «Riprova» solo da
 * RIFIUTATO e ERRORE_VERSAMENTO (versione + 1 ricostruita dalle sorgenti, `sostituisce_id`, evento `RIPROVATO` su
 * entrambi), «Annulla» da DA_VERSARE (MANUALE) e, B1 di C8, da ERRORE_VERSAMENTO dopo SORGENTE_ALTERATA (solo quel
 * motivo), due «Riprova» insieme = una sola versione nuova, isolamento fra aziende.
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
import { STATI_PACCHETTO, type StatoPacchetto } from '../../domain/conservazione/codici'
import {
  PrismaService,
  creaPrismaServiceApplicativo,
} from '../../infrastructure/persistence/prisma.service'
import { cancellaAziendeDiProva } from '../../test-support/cancella-azienda-di-prova'
import {
  XML_REGISTRO,
  creaAziendaRegistro,
  creaEsportazione,
  creaFir,
  creaXfir,
  sha,
} from '../../test-support/conservazione-di-test'
import { PreparaPacchettiService, VERIFICA_MODULO_CONSERVAZIONE } from './prepara-pacchetti.service'
import { RiprovaPacchettoService } from './riprova-pacchetto.service'

describe('RiprovaPacchettoService — Postgres reale', () => {
  const owner = new PrismaClient({ datasourceUrl: urlProprietario })
  let app: PrismaService
  let servizio: RiprovaPacchettoService
  let prepara: PreparaPacchettiService
  const tenantCreati: string[] = []
  const UTENTE = '5a5a5a5a-0000-4000-8000-0000000000aa'

  beforeAll(async () => {
    app = creaPrismaServiceApplicativo()
    await app.onModuleInit()
    const modulo = await Test.createTestingModule({
      providers: [
        RiprovaPacchettoService,
        PreparaPacchettiService,
        { provide: PrismaService, useValue: app },
        { provide: VERIFICA_MODULO_CONSERVAZIONE, useValue: { attivo: async () => true } },
      ],
    }).compile()
    servizio = modulo.get(RiprovaPacchettoService)
    prepara = modulo.get(PreparaPacchettiService)
  })
  afterAll(async () => {
    if (tenantCreati.length > 0) await cancellaAziendeDiProva(owner, tenantCreati)
    await app.onModuleDestroy()
    await owner.$disconnect()
  })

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

  async function portaA(id: string, stato: StatoPacchetto): Promise<void> {
    for (const a of PERCORSO[stato]) {
      await owner.$executeRawUnsafe(
        `UPDATE pacchetti_conservazione SET
           stato = $2::stato_pacchetto_conservazione,
           id_versamento = CASE WHEN $2 IN ('VERSATO','CONSERVATO') THEN COALESCE(id_versamento, 'VERS-1') ELSE id_versamento END,
           rapporto = CASE WHEN $2 = 'CONSERVATO' THEN COALESCE(rapporto, '\\x41'::bytea) ELSE rapporto END,
           rapporto_sha256 = CASE WHEN $2 = 'CONSERVATO' THEN COALESCE(rapporto_sha256, encode(sha256('\\x41'::bytea), 'hex')) ELSE rapporto_sha256 END,
           motivo_annullamento = CASE WHEN $2 = 'ANNULLATO' THEN 'MANUALE' ELSE motivo_annullamento END,
           ultimo_errore_codice = CASE WHEN $2 IN ('RIFIUTATO','ERRORE_VERSAMENTO') THEN 'E_PROVA' ELSE ultimo_errore_codice END
         WHERE id = $1::uuid`,
        id,
        a
      )
    }
  }

  async function scenario(opzioni: { config?: Parameters<typeof creaAziendaRegistro>[1] } = {}) {
    const s = await creaAziendaRegistro(owner, { annotazioni: 3, ...opzioni.config })
    tenantCreati.push(s.tenantId)
    const esportazioneId = await creaEsportazione(owner, s)
    const f = await creaFir(owner, s.tenantId, s.userId)
    const x = await creaXfir(owner, s.tenantId, f.firId)
    const esito = await prepara.preparaAzienda(s.tenantId, { creatoDa: null })
    const id = (tipo: string) => esito.pacchetti.find(p => p.tipo === tipo)?.id as string
    return { s, x, esportazioneId, registro: id('REGISTRO'), fir: id('FIR') }
  }

  const versioni = (tenantId: string, chiavePrefisso: string) =>
    owner.$queryRawUnsafe<
      {
        id: string
        versione: number
        stato: string
        sostituisce_id: string | null
        indice: Buffer
        indice_sha256: string
        creato_da: string | null
      }[]
    >(
      `SELECT id::text, versione, stato::text, sostituisce_id::text, indice, indice_sha256, creato_da::text
       FROM pacchetti_conservazione WHERE tenant_id = $1::uuid AND chiave_naturale LIKE $2 ORDER BY versione`,
      tenantId,
      `${chiavePrefisso}%`
    )

  describe('Riprova', () => {
    it.each(['RIFIUTATO', 'ERRORE_VERSAMENTO'] as const)(
      'da %s: versione + 1 ricostruita dalle sorgenti, sostituisce_id ed evento RIPROVATO su entrambi',
      async stato => {
        const { s, registro } = await scenario()
        await portaA(registro, stato)
        const nuovo = await servizio.riprova(s.tenantId, UTENTE, registro)
        expect(nuovo).toMatchObject({
          tipo: 'REGISTRO',
          versione: 2,
          stato: 'DA_VERSARE',
          sostituisceId: registro,
        })
        expect(nuovo.id).not.toBe(registro)

        const righe = await versioni(s.tenantId, nuovo.chiaveNaturale)
        expect(righe.map(r => [r.versione, r.stato])).toEqual([
          [1, stato],
          [2, 'DA_VERSARE'],
        ])
        expect(righe[1].sostituisce_id).toBe(registro)
        expect(righe[1].creato_da).toBe(UTENTE)
        // Indice nuovo: impronta coerente, versione e id del pacchetto nuovo, non quelli vecchi.
        const xml = Buffer.from(righe[1].indice).toString('utf8')
        expect(sha(Buffer.from(righe[1].indice))).toBe(righe[1].indice_sha256)
        expect(xml).toContain('<versione>2</versione>')
        expect(xml).toContain(`<id>${nuovo.id}</id>`)
        expect(xml).not.toContain(`<id>${registro}</id>`)

        // Documenti ricostruiti dalle sorgenti: stessi byte (stessa impronta), metadati con versione e id nuovi.
        const docs = await owner.$queryRawUnsafe<
          { sha256: string; nome_file: string; ordine: number; metadati: Record<string, string> }[]
        >(
          `SELECT sha256, nome_file, ordine, metadati FROM documenti_pacchetto_conservazione
           WHERE pacchetto_id = $1::uuid ORDER BY ordine`,
          nuovo.id
        )
        expect(docs).toHaveLength(1)
        expect(docs[0].sha256).toBe(sha(Buffer.from(XML_REGISTRO, 'utf8')))
        expect(docs[0].metadati['versione']).toBe('2')
        expect(docs[0].metadati['identificativo']).toBe(`${nuovo.id}:1`)
        expect(docs[0].metadati['classe_documentale']).toBe('CL-REG')

        // Eventi: RIPROVATO sul pacchetto vecchio e sul nuovo (con CREATO).
        const eventi = await owner.$queryRawUnsafe<
          { pacchetto_id: string; tipo: string; utente_id: string | null }[]
        >(
          `SELECT pacchetto_id::text, tipo, utente_id::text FROM eventi_pacchetto_conservazione
           WHERE pacchetto_id = ANY($1::uuid[]) ORDER BY ordine`,
          [registro, nuovo.id]
        )
        const tipiDi = (id: string) =>
          eventi
            .filter(e => e.pacchetto_id === id)
            .map(e => e.tipo)
            .sort()
        expect(tipiDi(registro)).toContain('RIPROVATO')
        expect(tipiDi(nuovo.id)).toEqual(['CREATO', 'RIPROVATO'])
        expect(eventi.filter(e => e.tipo === 'RIPROVATO').every(e => e.utente_id === UTENTE)).toBe(
          true
        )
      }
    )

    it('il FIR si riprova con la sua chiave e i suoi documenti', async () => {
      const { s, fir, x } = await scenario()
      await portaA(fir, 'RIFIUTATO')
      const nuovo = await servizio.riprova(s.tenantId, UTENTE, fir)
      expect(nuovo).toMatchObject({ tipo: 'FIR', versione: 2, sostituisceId: fir })
      const [doc] = await owner.$queryRawUnsafe<{ sha256: string }[]>(
        `SELECT sha256 FROM documenti_pacchetto_conservazione WHERE pacchetto_id = $1::uuid`,
        nuovo.id
      )
      expect(doc.sha256).toBe(x.sha256)
    })

    it('da ogni altro stato: 409 NON_RIPROVABILE e nessun pacchetto nuovo', async () => {
      for (const stato of STATI_PACCHETTO.filter(
        st => st !== 'RIFIUTATO' && st !== 'ERRORE_VERSAMENTO'
      )) {
        const { s, registro } = await scenario()
        await portaA(registro, stato)
        await expect(servizio.riprova(s.tenantId, UTENTE, registro)).rejects.toMatchObject({
          status: 409,
          response: { error: 'NON_RIPROVABILE' },
        })
        const [{ n }] = await owner.$queryRawUnsafe<{ n: number }[]>(
          `SELECT count(*)::int AS n FROM pacchetti_conservazione WHERE tenant_id = $1::uuid AND tipo_documento = 'REGISTRO'`,
          s.tenantId
        )
        expect(n).toBe(1)
      }
    })

    it('una seconda Riprova dello stesso pacchetto: 409 (esiste gia` la versione successiva)', async () => {
      const { s, registro } = await scenario()
      await portaA(registro, 'RIFIUTATO')
      await servizio.riprova(s.tenantId, UTENTE, registro)
      await expect(servizio.riprova(s.tenantId, UTENTE, registro)).rejects.toMatchObject({
        status: 409,
        response: { error: 'NON_RIPROVABILE' },
      })
    })

    it('la v2 rifiutata si riprova e da` la v3; la preparazione non crea mai versioni da sola', async () => {
      const { s, registro } = await scenario()
      await portaA(registro, 'RIFIUTATO')
      const v2 = await servizio.riprova(s.tenantId, UTENTE, registro)
      // La preparazione davanti a una v2 viva non crea nulla (GIA_PREPARATO)...
      const giro = await prepara.preparaAzienda(s.tenantId, { creatoDa: null })
      expect(giro.creati).toBe(0)
      // ...e dopo il rifiuto della v2 non crea una v3 (DA_RIPROVARE): la v3 nasce solo da «Riprova».
      await portaA(v2.id, 'RIFIUTATO')
      const giro2 = await prepara.preparaAzienda(s.tenantId, { creatoDa: null })
      expect(giro2.creati).toBe(0)
      expect(giro2.saltati['DA_RIPROVARE']).toBeGreaterThanOrEqual(1)
      const v3 = await servizio.riprova(s.tenantId, UTENTE, v2.id)
      expect(v3).toMatchObject({ versione: 3, sostituisceId: v2.id })
      // Il pacchetto ormai superato (v1) non si riprova piu`.
      await expect(servizio.riprova(s.tenantId, UTENTE, registro)).rejects.toMatchObject({
        status: 409,
      })
    })

    it('due Riprova in parallelo: una sola versione nuova', async () => {
      const { s, registro } = await scenario()
      await portaA(registro, 'RIFIUTATO')
      const esiti = await Promise.allSettled([
        servizio.riprova(s.tenantId, UTENTE, registro),
        servizio.riprova(s.tenantId, UTENTE, registro),
        servizio.riprova(s.tenantId, UTENTE, registro),
      ])
      const riusciti = esiti.filter(e => e.status === 'fulfilled')
      const respinti = esiti.filter(e => e.status === 'rejected') as PromiseRejectedResult[]
      expect(riusciti).toHaveLength(1)
      expect(respinti).toHaveLength(2)
      for (const r of respinti)
        expect(r.reason).toMatchObject({ status: 409, response: { error: 'NON_RIPROVABILE' } })
      const righe = await versioni(s.tenantId, 'REGISTRO:')
      expect(righe.map(r => r.versione)).toEqual([1, 2])
      const [{ n }] = await owner.$queryRawUnsafe<{ n: number }[]>(
        `SELECT count(*)::int AS n FROM eventi_pacchetto_conservazione WHERE pacchetto_id = $1::uuid AND tipo = 'RIPROVATO'`,
        registro
      )
      expect(n).toBe(1)
    })

    it('sorgente alterata o sparita: 409 SORGENTE_ALTERATA e nessun pacchetto nuovo', async () => {
      const { s, x, fir } = await scenario()
      await portaA(fir, 'RIFIUTATO')
      await owner.$executeRawUnsafe(
        `UPDATE fir_xfir_rentri SET contenuto = $2 WHERE id = $1::uuid`,
        x.id,
        Buffer.from('contenuto diverso')
      )
      await expect(servizio.riprova(s.tenantId, UTENTE, fir)).rejects.toMatchObject({
        status: 409,
        response: { error: 'SORGENTE_ALTERATA' },
      })
      expect(await versioni(s.tenantId, 'FIR:')).toHaveLength(1)
      // Sorgente sparita: un altro scenario, stesso esito.
      const altro = await scenario()
      await portaA(altro.fir, 'RIFIUTATO')
      await owner.$executeRawUnsafe(`DELETE FROM fir_xfir_rentri WHERE id = $1::uuid`, altro.x.id)
      await expect(servizio.riprova(altro.s.tenantId, UTENTE, altro.fir)).rejects.toMatchObject({
        status: 409,
        response: { error: 'SORGENTE_ALTERATA' },
      })
      expect(await versioni(altro.s.tenantId, 'FIR:')).toHaveLength(1)
    })

    it('usa la configurazione di oggi: classe nuova nei metadati, tipo disattivato o classe assente = 409', async () => {
      const { s, registro, fir } = await scenario()
      await portaA(registro, 'RIFIUTATO')
      await portaA(fir, 'RIFIUTATO')
      await owner.$executeRawUnsafe(
        `UPDATE configurazioni_conservazione SET classi_documentali = '{"REGISTRO":"CL-NUOVA"}'::jsonb,
           id_archivio = 'ARCH-NUOVO', responsabile_nome = 'Mario Rossi', responsabile_ruolo = 'Responsabile'
         WHERE tenant_id = $1::uuid`,
        s.tenantId
      )
      const nuovo = await servizio.riprova(s.tenantId, UTENTE, registro)
      const [doc] = await owner.$queryRawUnsafe<{ metadati: Record<string, string> }[]>(
        `SELECT metadati FROM documenti_pacchetto_conservazione WHERE pacchetto_id = $1::uuid`,
        nuovo.id
      )
      expect(doc.metadati['classe_documentale']).toBe('CL-NUOVA')
      expect(doc.metadati['responsabile_nome']).toBe('Mario Rossi')
      const [riga] = await owner.$queryRawUnsafe<{ id_archivio: string }[]>(
        `SELECT id_archivio FROM pacchetti_conservazione WHERE id = $1::uuid`,
        nuovo.id
      )
      expect(riga.id_archivio).toBe('ARCH-NUOVO')
      // FIR: la classe non c'e` piu`.
      await expect(servizio.riprova(s.tenantId, UTENTE, fir)).rejects.toMatchObject({
        response: { error: 'CLASSE_NON_CONFIGURATA' },
      })
      await owner.$executeRawUnsafe(
        `UPDATE configurazioni_conservazione SET tipi_attivi = ARRAY['FATTURA']::text[] WHERE tenant_id = $1::uuid`,
        s.tenantId
      )
      await expect(servizio.riprova(s.tenantId, UTENTE, fir)).rejects.toMatchObject({
        response: { error: 'TIPO_NON_ATTIVO' },
      })
    })

    it('M1: metadati e indice ricostruiti con i dati di oggi (titolare coerente fra indice e metadati)', async () => {
      const { s, registro } = await scenario()
      await portaA(registro, 'RIFIUTATO')
      await owner.$executeRawUnsafe(
        `UPDATE tenants SET codice_fiscale = 'VRDLGU70A01H501Z' WHERE id = $1::uuid`,
        s.tenantId
      )
      const nuovo = await servizio.riprova(s.tenantId, UTENTE, registro)
      const [doc] = await owner.$queryRawUnsafe<{ metadati: Record<string, string> }[]>(
        `SELECT metadati FROM documenti_pacchetto_conservazione WHERE pacchetto_id = $1::uuid`,
        nuovo.id
      )
      expect(doc.metadati['titolare_codice_fiscale']).toBe('VRDLGU70A01H501Z')
      const [p] = await owner.$queryRawUnsafe<{ indice: Buffer }[]>(
        `SELECT indice FROM pacchetti_conservazione WHERE id = $1::uuid`,
        nuovo.id
      )
      expect(Buffer.from(p.indice).toString('utf8')).toContain('VRDLGU70A01H501Z')
    })

    it('M2: data_inizio spostata in avanti, xFIR superato o config senza data: 409 NON_PIU_SELEZIONABILE e nessuna versione', async () => {
      const { s, registro, fir } = await scenario()
      await portaA(registro, 'RIFIUTATO')
      await portaA(fir, 'RIFIUTATO')
      // Un xFIR piu` recente per lo stesso formulario: il vecchio e` superato (chiave diversa).
      const [{ fir_id }] = await owner.$queryRawUnsafe<{ fir_id: string }[]>(
        `SELECT fir_id::text FROM fir_xfir_rentri WHERE tenant_id = $1::uuid LIMIT 1`,
        s.tenantId
      )
      await creaXfir(owner, s.tenantId, fir_id, {
        scaricatoIl: new Date(Date.now() + 60_000),
        creatoIl: new Date(Date.now() + 60_000),
      })
      await expect(servizio.riprova(s.tenantId, UTENTE, fir)).rejects.toMatchObject({
        status: 409,
        response: { error: 'NON_PIU_SELEZIONABILE' },
      })
      expect(await versioni(s.tenantId, 'FIR:')).toHaveLength(1)
      // D3: data di inizio dopo il periodo del registro.
      await owner.$executeRawUnsafe(
        `UPDATE configurazioni_conservazione SET data_inizio = '2099-01-01' WHERE tenant_id = $1::uuid`,
        s.tenantId
      )
      await expect(servizio.riprova(s.tenantId, UTENTE, registro)).rejects.toMatchObject({
        status: 409,
        response: { error: 'NON_PIU_SELEZIONABILE' },
      })
      await owner.$executeRawUnsafe(
        `UPDATE configurazioni_conservazione SET data_inizio = NULL WHERE tenant_id = $1::uuid`,
        s.tenantId
      )
      await expect(servizio.riprova(s.tenantId, UTENTE, registro)).rejects.toMatchObject({
        status: 409,
        response: { error: 'DATA_INIZIO_ASSENTE' },
      })
      expect(await versioni(s.tenantId, 'REGISTRO:')).toHaveLength(1)
    })

    it('P1: ambiente cambiato dopo il rifiuto: 409 AMBIENTE_CAMBIATO; stesso ambiente: la versione nasce nel suo ambiente', async () => {
      const { s, registro } = await scenario()
      await portaA(registro, 'RIFIUTATO')
      await owner.$executeRawUnsafe(
        `UPDATE configurazioni_conservazione SET ambiente = 'PRODUZIONE' WHERE tenant_id = $1::uuid`,
        s.tenantId
      )
      await expect(servizio.riprova(s.tenantId, UTENTE, registro)).rejects.toMatchObject({
        status: 409,
        response: { error: 'AMBIENTE_CAMBIATO' },
      })
      await owner.$executeRawUnsafe(
        `UPDATE configurazioni_conservazione SET ambiente = 'TEST' WHERE tenant_id = $1::uuid`,
        s.tenantId
      )
      const nuovo = await servizio.riprova(s.tenantId, UTENTE, registro)
      const [p] = await owner.$queryRawUnsafe<{ ambiente: string }[]>(
        `SELECT ambiente FROM pacchetti_conservazione WHERE id = $1::uuid`,
        nuovo.id
      )
      expect(p.ambiente).toBe('TEST')
    })

    it('B2: CREATO precede RIPROVATO nella cronologia del nuovo pacchetto, sempre', async () => {
      const { s, registro } = await scenario()
      await portaA(registro, 'RIFIUTATO')
      const nuovo = await servizio.riprova(s.tenantId, UTENTE, registro)
      const eventi = await owner.$queryRawUnsafe<{ tipo: string }[]>(
        `SELECT tipo FROM eventi_pacchetto_conservazione WHERE pacchetto_id = $1::uuid ORDER BY ordine`,
        nuovo.id
      )
      expect(eventi.map(e => e.tipo)).toEqual(['CREATO', 'RIPROVATO'])
    })

    it('RLS: un`altra azienda non riprova il pacchetto (404) e quello originale non cambia', async () => {
      const { s, registro } = await scenario()
      await portaA(registro, 'RIFIUTATO')
      const b = await creaAziendaRegistro(owner, { annotazioni: 1 })
      tenantCreati.push(b.tenantId)
      await expect(servizio.riprova(b.tenantId, UTENTE, registro)).rejects.toMatchObject({
        status: 404,
        response: { error: 'PACCHETTO_NON_TROVATO' },
      })
      const righe = await versioni(s.tenantId, 'REGISTRO:')
      expect(righe).toHaveLength(1)
      expect(righe[0].stato).toBe('RIFIUTATO')
      const [{ n }] = await owner.$queryRawUnsafe<{ n: number }[]>(
        `SELECT count(*)::int AS n FROM pacchetti_conservazione WHERE tenant_id = $1::uuid`,
        b.tenantId
      )
      expect(n).toBe(0)
    })
  })

  describe('Annulla', () => {
    it('da DA_VERSARE: ANNULLATO con motivo MANUALE ed evento ANNULLATO con utente e nota', async () => {
      const { s, registro } = await scenario()
      const r = await servizio.annulla(s.tenantId, UTENTE, registro, {
        motivo: 'MANUALE',
        nota: 'Configurazione sbagliata',
      })
      expect(r).toEqual({ id: registro, stato: 'ANNULLATO', motivoAnnullamento: 'MANUALE' })
      const [p] = await owner.$queryRawUnsafe<{ stato: string; motivo_annullamento: string }[]>(
        `SELECT stato::text, motivo_annullamento FROM pacchetti_conservazione WHERE id = $1::uuid`,
        registro
      )
      expect(p).toEqual({ stato: 'ANNULLATO', motivo_annullamento: 'MANUALE' })
      const [e] = await owner.$queryRawUnsafe<
        {
          tipo: string
          stato_da: string
          stato_a: string
          codice: string
          messaggio: string
          utente_id: string
        }[]
      >(
        `SELECT tipo, stato_da::text, stato_a::text, codice, messaggio, utente_id::text
         FROM eventi_pacchetto_conservazione WHERE pacchetto_id = $1::uuid AND tipo = 'ANNULLATO'`,
        registro
      )
      expect(e).toEqual({
        tipo: 'ANNULLATO',
        stato_da: 'DA_VERSARE',
        stato_a: 'ANNULLATO',
        codice: 'MANUALE',
        messaggio: 'Configurazione sbagliata',
        utente_id: UTENTE,
      })
    })

    /** Porta un DA_VERSARE a ERRORE_VERSAMENTO con il codice di ultimo errore indicato (come fa il versamento). */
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
    const statoEMotivo = async (id: string) =>
      (
        await owner.$queryRawUnsafe<{ stato: string; motivo: string | null }[]>(
          `SELECT stato::text, motivo_annullamento AS motivo FROM pacchetti_conservazione WHERE id = $1::uuid`,
          id
        )
      )[0]

    it('B1: da ERRORE_VERSAMENTO dopo SORGENTE_ALTERATA: ANNULLATO col motivo SORGENTE_ALTERATA, evento con utente; la preparazione ricostruisce da dati correnti', async () => {
      const { s, x, fir } = await scenario()
      await portaAErrore(fir, 'SORGENTE_ALTERATA')
      const [prima] = await versioni(s.tenantId, 'FIR:')
      // La sorgente e` stata riscritta (contenuto E impronta, da superutente: per trigger non succede per vie normali).
      const nuovo = Buffer.from('contenuto riscritto')
      await owner.$executeRawUnsafe(
        `UPDATE fir_xfir_rentri SET contenuto = $2, sha256 = $3, dimensione = $4::int WHERE id = $1::uuid`,
        x.id,
        nuovo,
        sha(nuovo),
        nuovo.length
      )
      // Riprova resta bloccata: i byte non sono piu` quelli del pacchetto.
      await expect(servizio.riprova(s.tenantId, UTENTE, fir)).rejects.toMatchObject({ status: 409 })

      const r = await servizio.annulla(s.tenantId, UTENTE, fir, {
        motivo: 'SORGENTE_ALTERATA',
        nota: 'Manomissione verificata',
      })
      expect(r).toEqual({ id: fir, stato: 'ANNULLATO', motivoAnnullamento: 'SORGENTE_ALTERATA' })
      expect(await statoEMotivo(fir)).toEqual({ stato: 'ANNULLATO', motivo: 'SORGENTE_ALTERATA' })
      const [e] = await owner.$queryRawUnsafe<
        {
          stato_da: string
          stato_a: string
          codice: string
          messaggio: string
          utente_id: string
        }[]
      >(
        `SELECT stato_da::text, stato_a::text, codice, messaggio, utente_id::text
         FROM eventi_pacchetto_conservazione WHERE pacchetto_id = $1::uuid AND tipo = 'ANNULLATO'`,
        fir
      )
      expect(e).toEqual({
        stato_da: 'ERRORE_VERSAMENTO',
        stato_a: 'ANNULLATO',
        codice: 'SORGENTE_ALTERATA',
        messaggio: 'Manomissione verificata',
        utente_id: UTENTE,
      })

      // La chiave e` libera: la preparazione crea la v2 che sostituisce l'annullato, con i byte di oggi.
      const giro = await prepara.preparaAzienda(s.tenantId, { creatoDa: null })
      expect(giro.pacchetti.find(p => p.tipo === 'FIR')).toMatchObject({ versione: 2 })
      const righe = await versioni(s.tenantId, 'FIR:')
      expect(righe.map(v => [v.versione, v.stato, v.sostituisce_id])).toEqual([
        [1, 'ANNULLATO', null],
        [2, 'DA_VERSARE', fir],
      ])
      expect(righe[1].indice_sha256).not.toBe(prima.indice_sha256)
      const [doc] = await owner.$queryRawUnsafe<{ sha256: string }[]>(
        `SELECT sha256 FROM documenti_pacchetto_conservazione WHERE pacchetto_id = $1::uuid`,
        righe[1].id
      )
      expect(doc.sha256).toBe(sha(nuovo))
    })

    it('B1: se la sorgente resta incoerente (contenuto diverso dalla sua impronta) la chiave si libera ma la preparazione NON ricostruisce (SHA_NON_CORRISPONDE)', async () => {
      const { s, x, fir } = await scenario()
      await portaAErrore(fir, 'SORGENTE_ALTERATA')
      await owner.$executeRawUnsafe(
        `UPDATE fir_xfir_rentri SET contenuto = $2 WHERE id = $1::uuid`,
        x.id,
        Buffer.from('contenuto manomesso')
      )
      await servizio.annulla(s.tenantId, UTENTE, fir, { motivo: 'SORGENTE_ALTERATA' })
      const giro = await prepara.preparaAzienda(s.tenantId, { creatoDa: null })
      expect(giro.pacchetti.find(p => p.tipo === 'FIR')).toBeUndefined()
      expect(giro.saltati).toMatchObject({ SHA_NON_CORRISPONDE: 1 })
      expect((await versioni(s.tenantId, 'FIR:')).map(v => [v.versione, v.stato])).toEqual([
        [1, 'ANNULLATO'],
      ])
    })

    const altera = (xfirId: string) =>
      owner.$executeRawUnsafe(
        `UPDATE fir_xfir_rentri SET contenuto = $2 WHERE id = $1::uuid`,
        xfirId,
        Buffer.from('contenuto manomesso')
      )

    it.each([
      ['RIFIUTATO', 'E_PROVA'],
      ['ERRORE_VERSAMENTO', 'TENTATIVI_ESAURITI'],
      ['ERRORE_VERSAMENTO', 'CLASSE_NON_CONFIGURATA'],
    ] as const)(
      'M3: da %s (codice %s) con la sorgente alterata: ANNULLATO col motivo SORGENTE_ALTERATA; con la sorgente integra: 409 SORGENTE_INTEGRA, nulla cambia',
      async (stato, codice) => {
        const integro = await scenario()
        if (stato === 'RIFIUTATO') await portaA(integro.fir, 'RIFIUTATO')
        else await portaAErrore(integro.fir, codice)
        await expect(
          servizio.annulla(integro.s.tenantId, UTENTE, integro.fir, { motivo: 'SORGENTE_ALTERATA' })
        ).rejects.toMatchObject({ status: 409, response: { error: 'SORGENTE_INTEGRA' } })
        expect((await statoEMotivo(integro.fir)).stato).toBe(stato)

        const { s, x, fir } = await scenario()
        if (stato === 'RIFIUTATO') await portaA(fir, 'RIFIUTATO')
        else await portaAErrore(fir, codice)
        await altera(x.id)
        const r = await servizio.annulla(s.tenantId, UTENTE, fir, { motivo: 'SORGENTE_ALTERATA' })
        expect(r).toEqual({ id: fir, stato: 'ANNULLATO', motivoAnnullamento: 'SORGENTE_ALTERATA' })
        expect(await statoEMotivo(fir)).toEqual({ stato: 'ANNULLATO', motivo: 'SORGENTE_ALTERATA' })
        const [e] = await owner.$queryRawUnsafe<{ stato_da: string; utente_id: string }[]>(
          `SELECT stato_da::text, utente_id::text FROM eventi_pacchetto_conservazione
           WHERE pacchetto_id = $1::uuid AND tipo = 'ANNULLATO'`,
          fir
        )
        expect(e).toEqual({ stato_da: stato, utente_id: UTENTE })
      }
    )

    it('M3: da RIFIUTATO o ERRORE_VERSAMENTO il motivo MANUALE e` 409 MOTIVO_NON_AMMESSO (nulla cambia)', async () => {
      for (const stato of ['RIFIUTATO', 'ERRORE_VERSAMENTO'] as const) {
        const { s, x, fir } = await scenario()
        await portaA(fir, stato)
        await altera(x.id)
        await expect(
          servizio.annulla(s.tenantId, UTENTE, fir, { motivo: 'MANUALE' })
        ).rejects.toMatchObject({ status: 409, response: { error: 'MOTIVO_NON_AMMESSO' } })
        expect((await statoEMotivo(fir)).stato).toBe(stato)
      }
    })

    it('un pacchetto gia sostituito da una versione successiva non si annulla (409 NON_ANNULLABILE)', async () => {
      const { s, x, fir } = await scenario()
      await portaA(fir, 'RIFIUTATO')
      await servizio.riprova(s.tenantId, UTENTE, fir)
      await altera(x.id)
      await expect(
        servizio.annulla(s.tenantId, UTENTE, fir, { motivo: 'SORGENTE_ALTERATA' })
      ).rejects.toMatchObject({ status: 409, response: { error: 'NON_ANNULLABILE' } })
      expect((await statoEMotivo(fir)).stato).toBe('RIFIUTATO')
    })

    it('B1: SORGENTE_ALTERATA da DA_VERSARE e` 409 MOTIVO_NON_AMMESSO; da ogni altro stato (non RIFIUTATO/ERRORE) 409 NON_ANNULLABILE', async () => {
      const { s, registro } = await scenario()
      await expect(
        servizio.annulla(s.tenantId, UTENTE, registro, { motivo: 'SORGENTE_ALTERATA' })
      ).rejects.toMatchObject({ status: 409, response: { error: 'MOTIVO_NON_AMMESSO' } })
      expect(await statoEMotivo(registro)).toEqual({ stato: 'DA_VERSARE', motivo: null })
      for (const stato of STATI_PACCHETTO.filter(
        st => !['DA_VERSARE', 'ERRORE_VERSAMENTO', 'RIFIUTATO'].includes(st)
      )) {
        const altro = await scenario()
        await portaA(altro.registro, stato)
        await expect(
          servizio.annulla(altro.s.tenantId, UTENTE, altro.registro, {
            motivo: 'SORGENTE_ALTERATA',
          })
        ).rejects.toMatchObject({ status: 409, response: { error: 'NON_ANNULLABILE' } })
      }
    })

    it('B1: due Annulla insieme da ERRORE_VERSAMENTO con la sorgente alterata: uno solo riesce, un solo evento', async () => {
      const { s, x, fir } = await scenario()
      await portaAErrore(fir, 'SORGENTE_ALTERATA')
      await altera(x.id)
      const esiti = await Promise.allSettled([
        servizio.annulla(s.tenantId, UTENTE, fir, { motivo: 'SORGENTE_ALTERATA' }),
        servizio.annulla(s.tenantId, UTENTE, fir, { motivo: 'SORGENTE_ALTERATA' }),
      ])
      expect(esiti.filter(e => e.status === 'fulfilled')).toHaveLength(1)
      const [{ n }] = await owner.$queryRawUnsafe<{ n: number }[]>(
        `SELECT count(*)::int AS n FROM eventi_pacchetto_conservazione WHERE pacchetto_id = $1::uuid AND tipo = 'ANNULLATO'`,
        fir
      )
      expect(n).toBe(1)
    })

    it('la preparazione dopo l`annullamento crea la versione successiva che lo sostituisce (D5)', async () => {
      const { s, registro } = await scenario()
      await servizio.annulla(s.tenantId, UTENTE, registro, { motivo: 'MANUALE' })
      const giro = await prepara.preparaAzienda(s.tenantId, { creatoDa: null })
      const v2 = giro.pacchetti.find(p => p.tipo === 'REGISTRO')
      expect(v2).toMatchObject({ versione: 2 })
    })

    it('da ogni altro stato (tranne RIFIUTATO/ERRORE_VERSAMENTO, che vogliono il motivo SORGENTE_ALTERATA): 409 NON_ANNULLABILE e il pacchetto non cambia', async () => {
      for (const stato of STATI_PACCHETTO.filter(
        st => !['DA_VERSARE', 'ERRORE_VERSAMENTO', 'RIFIUTATO'].includes(st)
      )) {
        const { s, registro } = await scenario()
        await portaA(registro, stato)
        await expect(
          servizio.annulla(s.tenantId, UTENTE, registro, { motivo: 'MANUALE' })
        ).rejects.toMatchObject({ status: 409, response: { error: 'NON_ANNULLABILE' } })
        const [p] = await owner.$queryRawUnsafe<{ stato: string }[]>(
          `SELECT stato::text FROM pacchetti_conservazione WHERE id = $1::uuid`,
          registro
        )
        expect(p.stato).toBe(stato)
        const [{ n }] = await owner.$queryRawUnsafe<{ n: number }[]>(
          `SELECT count(*)::int AS n FROM eventi_pacchetto_conservazione WHERE pacchetto_id = $1::uuid AND tipo = 'ANNULLATO'`,
          registro
        )
        expect(n).toBe(0)
      }
    })

    it('un secondo Annulla: 409; id inesistente: 404; motivo diverso da MANUALE: 400', async () => {
      const { s, registro } = await scenario()
      await servizio.annulla(s.tenantId, UTENTE, registro, { motivo: 'MANUALE' })
      await expect(
        servizio.annulla(s.tenantId, UTENTE, registro, { motivo: 'MANUALE' })
      ).rejects.toMatchObject({ status: 409 })
      await expect(
        servizio.annulla(s.tenantId, UTENTE, '5a5a5a5a-0000-4000-8000-0000000000ff', {
          motivo: 'MANUALE',
        })
      ).rejects.toMatchObject({ status: 404 })
      await expect(
        servizio.annulla(s.tenantId, UTENTE, registro, { motivo: 'CAMBIO_AMBIENTE' as 'MANUALE' })
      ).rejects.toMatchObject({ status: 400 })
    })

    it('RLS: un`altra azienda non annulla il pacchetto (404) e quello originale resta DA_VERSARE', async () => {
      const { s, registro } = await scenario()
      const b = await creaAziendaRegistro(owner, { annotazioni: 1 })
      tenantCreati.push(b.tenantId)
      await expect(
        servizio.annulla(b.tenantId, UTENTE, registro, { motivo: 'MANUALE' })
      ).rejects.toMatchObject({ status: 404 })
      const righe = await versioni(s.tenantId, 'REGISTRO:')
      expect(righe[0].stato).toBe('DA_VERSARE')
    })

    it('Annulla contro la prenotazione del job: o vince l`uno o l`altro, mai entrambi', async () => {
      const { s, registro } = await scenario()
      const [annulla, prenota] = await Promise.allSettled([
        servizio.annulla(s.tenantId, UTENTE, registro, { motivo: 'MANUALE' }),
        owner.$executeRawUnsafe(
          `UPDATE pacchetti_conservazione SET stato = 'IN_VERSAMENTO', prenotato_il = now() WHERE id = $1::uuid AND stato = 'DA_VERSARE'`,
          registro
        ),
      ])
      const [p] = await owner.$queryRawUnsafe<{ stato: string }[]>(
        `SELECT stato::text FROM pacchetti_conservazione WHERE id = $1::uuid`,
        registro
      )
      if (annulla.status === 'fulfilled') expect(p.stato).toBe('ANNULLATO')
      else {
        expect(p.stato).toBe('IN_VERSAMENTO')
        expect((annulla as PromiseRejectedResult).reason).toMatchObject({ status: 409 })
      }
      expect(prenota.status).toBe('fulfilled')
    })
  })
})
