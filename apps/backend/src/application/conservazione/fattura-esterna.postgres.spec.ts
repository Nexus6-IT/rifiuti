/**
 * G10 contro un Postgres reale, COME `wasteflow_app` (RLS ENABLE+FORCE): una fattura conservata come «emessa a mano»
 * (canale ESTERNO) e poi inviata allo SDI (decisione Q3 = A), piu' la regola Q4 (una manomissione la chiude solo un ADMIN).
 *
 * - pacchetto ESTERNO ancora `DA_VERSARE`: la riconciliazione lo annulla (`SORGENTE_SUPERATA`) e la preparazione lo rifa'
 *   come SDI a esito fiscale definitivo;
 * - pacchetto ESTERNO `VERSATO` o `CONSERVATO`: la preparazione versa una versione NUOVA con canale SDI e notifiche che lo
 *   sostituisce (catena lineare, il predecessore resta com'e' ed e' solo marcato), e l'ADMIN riceve un avviso;
 * - trigger: la marcatura e la sostituzione di un VERSATO/CONSERVATO sono ammesse solo nei casi previsti.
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

import { segnalaErroreJob } from '../../core/monitoring/segnala-errore-job'
import { ConfigService } from '@nestjs/config'
import { Test } from '@nestjs/testing'
import { randomUUID } from 'crypto'
import { ConservatoreFake } from '../../infrastructure/conservazione/fake/conservatore-fake'
import { cifraSegreto } from '../../infrastructure/crypto/segreti'
import {
  PrismaService,
  creaPrismaServiceApplicativo,
} from '../../infrastructure/persistence/prisma.service'
import {
  creaAziendaRegistro,
  creaFattura,
  creaScenarioFatturazione,
  sha,
} from '../../test-support/conservazione-di-test'
import { pulisciTenantDiTest } from '../../test-support/legami-di-test'
import { AvvisiConservazioneService } from './avvisi-conservazione.service'
import { ConfigurazioneConservazioneService } from './configurazione-conservazione.service'
import { EsclusioniConservazioneStore } from './esclusioni-conservazione.store'
import { PreparaPacchettiService, VERIFICA_MODULO_CONSERVAZIONE } from './prepara-pacchetti.service'
import { RegistroConservatori } from './registro-conservatori'
import { RiconciliaVersamentiService } from './riconcilia-versamenti.service'

jest.mock('../../core/monitoring/segnala-errore-job')

const T0 = new Date('2026-06-15T12:00:00.000Z')
const CHIAVE = 'chiave-di-cifratura-di-prova-conservazione-g10'

describe('G10: fattura emessa a mano e poi inviata allo SDI — Postgres reale', () => {
  const owner = new PrismaClient({ datasourceUrl: urlProprietario })
  let app: PrismaService
  let prepara: PreparaPacchettiService
  let riconcilia: RiconciliaVersamentiService
  let avvisi: AvvisiConservazioneService
  const tenantCreati: string[] = []

  beforeAll(async () => {
    app = creaPrismaServiceApplicativo()
    await app.onModuleInit()
    const registro = new RegistroConservatori([new ConservatoreFake(() => T0)])
    const modulo = await Test.createTestingModule({
      providers: [
        PreparaPacchettiService,
        AvvisiConservazioneService,
        // Nessun conteggio di esclusione: gli avvisi di questa spec sono solo quelli per pacchetto.
        { provide: EsclusioniConservazioneStore, useValue: { leggi: async () => null } },
        { provide: PrismaService, useValue: app },
        { provide: VERIFICA_MODULO_CONSERVAZIONE, useValue: { attivo: async () => true } },
      ],
    }).compile()
    prepara = modulo.get(PreparaPacchettiService)
    avvisi = modulo.get(AvvisiConservazioneService)
    riconcilia = new RiconciliaVersamentiService(
      app,
      new ConfigurazioneConservazioneService(
        app,
        { get: () => CHIAVE } as unknown as ConfigService,
        registro
      ),
      registro
    )
  })
  afterAll(async () => {
    await pulisciTenantDiTest(owner, tenantCreati)
    await app.onModuleDestroy()
    await owner.$disconnect()
  })

  interface Az {
    tenantId: string
    registroIvaId: string
    admin: string[]
  }

  /** Azienda con la sola FATTURA attiva, lo scenario di fatturazione e due ADMIN. */
  async function azienda(): Promise<Az> {
    const s = await creaAziendaRegistro(owner, {
      annotazioni: 1,
      config: { tipiAttivi: ['FATTURA'] },
    })
    tenantCreati.push(s.tenantId)
    // Credenziali VERE (cifrate con la chiave di prova): la riconciliazione le decifra dopo i primi due passi.
    await owner.$executeRawUnsafe(
      `UPDATE configurazioni_conservazione SET credenziali_cifrate = $2 WHERE tenant_id = $1::uuid`,
      s.tenantId,
      cifraSegreto(JSON.stringify({ apiKey: 'k-g10' }), CHIAVE, 'CONSERVAZIONE_CREDENTIAL_ENC_KEY')
    )
    const sc = await creaScenarioFatturazione(owner, s.tenantId)
    const admin: string[] = []
    for (const i of [0, 1]) {
      const n = randomUUID().slice(0, 8)
      const u = await owner.user.create({
        data: {
          tenantId: s.tenantId,
          keycloakId: `kc-g10-${n}`,
          fiscalCode: `GTD${n}${i}`.slice(0, 16),
          firstName: 'G',
          lastName: `Dieci${i}`,
          email: `g10-${n}@example.test`,
          role: 'ADMIN',
        },
      })
      admin.push(u.id)
    }
    return { tenantId: s.tenantId, registroIvaId: sc.registroIvaId, admin }
  }

  /** Fattura emessa da 48 ore e senza trasmissione: la preparazione la dichiara ESTERNO. */
  const fatturaAMano = (az: Az) => creaFattura(owner, az.tenantId, az.registroIvaId)

  /** Aggiunge una trasmissione SDI (con notifiche) a una fattura gia' esistente. */
  async function inviaAlloSdi(
    az: Az,
    documentoId: string,
    stato: string,
    notifiche: { tipo: string; testo: string }[] = [],
    ambiente = 'SANDBOX'
  ): Promise<string> {
    const [d] = await owner.$queryRawUnsafe<{ xml_sha256: string }[]>(
      `SELECT xml_sha256 FROM documenti_fattura WHERE id = $1::uuid`,
      documentoId
    )
    const [t] = await owner.$queryRawUnsafe<{ id: string }[]>(
      `INSERT INTO trasmissioni_sdi
         (tenant_id, documento_id, provider, ambiente, nome_file, xml_sha256, stato, id_provider, id_sdi, updated_at)
       VALUES ($1::uuid, $2::uuid, 'fake', $6, $3, $4, $5::stato_trasmissione_sdi, 'prov-g10', '987654', now())
       RETURNING id::text AS id`,
      az.tenantId,
      documentoId,
      'IT01234567897_00001.xml',
      d.xml_sha256,
      stato,
      ambiente
    )
    let s = 0
    for (const n of notifiche) {
      s++
      const file = Buffer.from(n.testo, 'utf8')
      await owner.$executeRawUnsafe(
        `INSERT INTO notifiche_sdi
           (tenant_id, trasmissione_id, tipo, fonte, chiave_dedup, file, file_sha256, ricevuta_il)
         VALUES ($1::uuid, $2::uuid, $3, 'WEBHOOK', $4, $5, $6, now() + ($7::int * interval '1 second'))`,
        az.tenantId,
        t.id,
        n.tipo,
        `${n.tipo}-${randomUUID()}`,
        file,
        sha(file),
        s
      )
    }
    return t.id
  }

  const chiaveDi = async (id: string) =>
    (
      await owner.$queryRawUnsafe<{ c: string }[]>(
        `SELECT chiave_naturale AS c FROM pacchetti_conservazione WHERE id = $1::uuid`,
        id
      )
    )[0].c
  const preparaOra = (az: Az) => prepara.preparaAzienda(az.tenantId)
  const riconcilio = (az: Az) => riconcilia.giroAzienda(az.tenantId, T0)

  interface RigaPacchetto {
    id: string
    versione: number
    stato: string
    sostituisce: string | null
    sostituito_il: Date | null
    motivo: string | null
    canale: string | null
    documenti: number
  }
  const pacchetti = (az: Az) =>
    owner.$queryRawUnsafe<RigaPacchetto[]>(
      `SELECT p.id::text AS id, p.versione, p.stato::text AS stato, p.sostituisce_id::text AS sostituisce,
              p.sostituito_il, p.motivo_annullamento AS motivo,
              (SELECT d.metadati ->> 'canale' FROM documenti_pacchetto_conservazione d
                WHERE d.pacchetto_id = p.id AND d.sorgente_tabella = 'documenti_fattura' LIMIT 1) AS canale,
              (SELECT count(*)::int FROM documenti_pacchetto_conservazione d WHERE d.pacchetto_id = p.id) AS documenti
         FROM pacchetti_conservazione p WHERE p.tenant_id = $1::uuid ORDER BY p.chiave_naturale, p.versione`,
      az.tenantId
    )
  const eventi = (id: string) =>
    owner.$queryRawUnsafe<
      { tipo: string; da: string | null; a: string | null; codice: string | null }[]
    >(
      `SELECT tipo, stato_da::text AS da, stato_a::text AS a, codice
         FROM eventi_pacchetto_conservazione WHERE pacchetto_id = $1::uuid ORDER BY ordine`,
      id
    )

  /** Porta un DA_VERSARE a `stato` con transizioni lecite (col proprietario). */
  async function portaA(
    id: string,
    stato: 'IN_VERSAMENTO' | 'VERSATO' | 'CONSERVATO' | 'RIFIUTATO',
    codiceErrore = 'X'
  ) {
    await owner.$executeRawUnsafe(
      `UPDATE pacchetti_conservazione SET stato = 'IN_VERSAMENTO', updated_at = now() WHERE id = $1::uuid`,
      id
    )
    if (stato === 'IN_VERSAMENTO') return
    if (stato === 'RIFIUTATO') {
      await owner.$executeRawUnsafe(
        `UPDATE pacchetti_conservazione SET stato = 'RIFIUTATO', ultimo_errore_codice = $2, updated_at = now() WHERE id = $1::uuid`,
        id,
        codiceErrore
      )
      return
    }
    await owner.$executeRawUnsafe(
      `UPDATE pacchetti_conservazione SET stato = 'VERSATO', id_versamento = 'V-G10', updated_at = now() WHERE id = $1::uuid`,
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

  /** Fattura a mano, pacchetto ESTERNO preparato e portato a `stato`. */
  async function esternoA(stato: 'DA_VERSARE' | 'IN_VERSAMENTO' | 'VERSATO' | 'CONSERVATO') {
    const az = await azienda()
    const f = await fatturaAMano(az)
    const r = await preparaOra(az)
    expect(r.creati).toBe(1)
    const [v1] = await pacchetti(az)
    expect(v1).toMatchObject({ versione: 1, canale: 'ESTERNO', documenti: 1 })
    if (stato !== 'DA_VERSARE') await portaA(v1.id, stato)
    if (stato === 'VERSATO') {
      // Il fake non conosce il versamento di prova e lo rifiuterebbe: la riconciliazione lo lascia stare.
      await owner.$executeRawUnsafe(
        `UPDATE pacchetti_conservazione SET prossimo_tentativo_il = now() + interval '1 year' WHERE id = $1::uuid`,
        v1.id
      )
    }
    return { az, f, v1 }
  }

  describe('pacchetto ESTERNO non ancora versato (DA_VERSARE)', () => {
    it('con una trasmissione SDI la riconciliazione lo annulla (SORGENTE_SUPERATA); a esito definitivo la preparazione lo rifa come SDI', async () => {
      const { az, f, v1 } = await esternoA('DA_VERSARE')
      await inviaAlloSdi(az, f.documentoId, 'INVIATA')

      expect(await riconcilio(az)).toMatchObject({ superati: 1 })
      expect(await pacchetti(az)).toMatchObject([
        { id: v1.id, stato: 'ANNULLATO', motivo: 'SORGENTE_SUPERATA' },
      ])
      expect((await eventi(v1.id)).at(-1)).toEqual({
        tipo: 'ANNULLATO',
        da: 'DA_VERSARE',
        a: 'ANNULLATO',
        codice: 'SORGENTE_SUPERATA',
      })
      // Esito non ancora definitivo: nessun pacchetto nuovo, e nessuno dichiara ESTERNO.
      expect((await preparaOra(az)).creati).toBe(0)

      // Esito definitivo: la fattura si rifa come SDI, versione 2 che sostituisce l'annullato.
      await owner.$executeRawUnsafe(
        `UPDATE trasmissioni_sdi SET stato = 'ACCETTATA', updated_at = now() WHERE documento_id = $1::uuid`,
        f.documentoId
      )
      await owner.$executeRawUnsafe(
        `INSERT INTO notifiche_sdi (tenant_id, trasmissione_id, tipo, fonte, chiave_dedup, file, file_sha256, ricevuta_il)
         SELECT tenant_id, id, 'NE', 'WEBHOOK', 'ne-g10', $2, $3, now() FROM trasmissioni_sdi WHERE documento_id = $1::uuid`,
        f.documentoId,
        Buffer.from('<NE/>'),
        sha('<NE/>')
      )
      expect((await preparaOra(az)).creati).toBe(1)
      const dopo = await pacchetti(az)
      expect(dopo).toMatchObject([
        { versione: 1, stato: 'ANNULLATO' },
        { versione: 2, stato: 'DA_VERSARE', canale: 'SDI', documenti: 2, sostituisce: v1.id },
      ])
      expect(dopo.filter(p => p.canale === 'ESTERNO' && p.stato !== 'ANNULLATO')).toHaveLength(0)
      // Un secondo giro non fa nulla.
      expect((await preparaOra(az)).creati).toBe(0)
      expect(await riconcilio(az)).toMatchObject({ superati: 0 })
    })

    it('senza trasmissione resta com e` (ESTERNO legittimo); un pacchetto SDI non si annulla', async () => {
      const { az, v1 } = await esternoA('DA_VERSARE')
      expect(await riconcilio(az)).toMatchObject({ superati: 0 })
      expect((await pacchetti(az))[0]).toMatchObject({ id: v1.id, stato: 'DA_VERSARE' })

      const az2 = await azienda()
      const f2 = await creaFattura(owner, az2.tenantId, az2.registroIvaId, {
        trasmissioni: [{ stato: 'ACCETTATA', notifiche: [{ tipo: 'NE', testo: '<NE/>' }] }],
      })
      expect(f2.documentoId).toBeTruthy()
      expect((await preparaOra(az2)).creati).toBe(1)
      expect(await riconcilio(az2)).toMatchObject({ superati: 0 })
      expect(await pacchetti(az2)).toMatchObject([{ canale: 'SDI', stato: 'DA_VERSARE' }])
    })
  })

  describe.each(['VERSATO', 'CONSERVATO'] as const)('pacchetto ESTERNO %s', stato => {
    it('versa una versione NUOVA con canale SDI e notifiche che lo sostituisce; il predecessore resta com e`', async () => {
      const { az, f, v1 } = await esternoA(stato)
      await inviaAlloSdi(az, f.documentoId, 'ACCETTATA', [
        { tipo: 'RC', testo: '<RC/>' },
        { tipo: 'NE', testo: '<NE/>' },
      ])

      // La riconciliazione non annulla un pacchetto gia' consegnato.
      expect(await riconcilio(az)).toMatchObject({ superati: 0 })
      expect((await pacchetti(az))[0]).toMatchObject({ id: v1.id, stato })

      const r = await preparaOra(az)
      expect(r.creati).toBe(1)
      expect(r.pacchetti[0]).toMatchObject({ versione: 2 })
      const catena = await pacchetti(az)
      expect(catena).toHaveLength(2)
      expect(catena[0]).toMatchObject({ id: v1.id, versione: 1, stato, canale: 'ESTERNO' })
      expect(catena[0].sostituito_il).toBeInstanceOf(Date)
      expect(catena[1]).toMatchObject({
        versione: 2,
        stato: 'DA_VERSARE',
        canale: 'SDI',
        documenti: 3,
        sostituisce: v1.id,
        sostituito_il: null,
      })

      // Audit: sul predecessore l'evento SOSTITUITO, sul nuovo CREATO con il codice della sostituzione.
      expect((await eventi(v1.id)).at(-1)).toMatchObject({
        tipo: 'SOSTITUITO',
        codice: 'SDI_DEFINITIVO',
      })
      expect(await eventi(catena[1].id)).toMatchObject([
        { tipo: 'CREATO', codice: 'SOSTITUISCE_VERSATO' },
      ])

      // Idempotente: nessun terzo pacchetto, nessun secondo evento.
      const ancora = await preparaOra(az)
      expect(ancora.creati).toBe(0)
      expect(await pacchetti(az)).toHaveLength(2)
      expect((await eventi(v1.id)).filter(e => e.tipo === 'SOSTITUITO')).toHaveLength(1)
    })

    it('con l esito SDI non definitivo non fa nulla: la versione nuova nasce solo a esito definitivo', async () => {
      const { az, f } = await esternoA(stato)
      await inviaAlloSdi(az, f.documentoId, 'INVIATA')
      expect((await preparaOra(az)).creati).toBe(0)
      expect(await pacchetti(az)).toHaveLength(1)
    })
  })

  describe('altri casi della preparazione', () => {
    it('un ESTERNO ancora IN_VERSAMENTO si aspetta: nessuna versione nuova, nessun annullo', async () => {
      const { az, f } = await esternoA('IN_VERSAMENTO')
      await inviaAlloSdi(az, f.documentoId, 'ACCETTATA', [{ tipo: 'NE', testo: '<NE/>' }])
      expect(await riconcilio(az)).toMatchObject({ superati: 0 })
      expect((await preparaOra(az)).creati).toBe(0)
      expect(await pacchetti(az)).toMatchObject([{ stato: 'IN_VERSAMENTO' }])
    })

    it('una fattura gia` conservata come SDI non si sostituisce', async () => {
      const az = await azienda()
      await creaFattura(owner, az.tenantId, az.registroIvaId, {
        trasmissioni: [{ stato: 'ACCETTATA', notifiche: [{ tipo: 'NE', testo: '<NE/>' }] }],
      })
      await preparaOra(az)
      const [p] = await pacchetti(az)
      await portaA(p.id, 'CONSERVATO')
      expect((await preparaOra(az)).creati).toBe(0)
      expect(await pacchetti(az)).toHaveLength(1)
    })

    it('un ESTERNO RIFIUTATO resta di «Riprova»: la preparazione non crea nulla', async () => {
      const { az, f, v1 } = await esternoA('DA_VERSARE')
      await portaA(v1.id, 'RIFIUTATO')
      await inviaAlloSdi(az, f.documentoId, 'ACCETTATA', [{ tipo: 'NE', testo: '<NE/>' }])
      expect((await preparaOra(az)).creati).toBe(0)
    })

    it('il predecessore VERSATO e sostituito puo` ancora andare a CONSERVATO', async () => {
      const { az, f, v1 } = await esternoA('VERSATO')
      await inviaAlloSdi(az, f.documentoId, 'ACCETTATA', [{ tipo: 'NE', testo: '<NE/>' }])
      await preparaOra(az)
      const rapporto = Buffer.from('<rapporto/>')
      await owner.$executeRawUnsafe(
        `UPDATE pacchetti_conservazione SET stato = 'CONSERVATO', rapporto = $2, rapporto_sha256 = $3, updated_at = now() WHERE id = $1::uuid`,
        v1.id,
        rapporto,
        sha(rapporto)
      )
      expect((await pacchetti(az))[0]).toMatchObject({ stato: 'CONSERVATO' })
    })
  })

  describe('round 2: predecessore sostituito, avviso senza pacchetto, race della marcatura', () => {
    it('predecessore sostituito e poi RIFIUTATO, tipo FATTURA disattivato: il giro non fallisce e il RIFIUTATO resta com e` (storia intatta)', async () => {
      const { az, f, v1 } = await esternoA('VERSATO')
      await inviaAlloSdi(az, f.documentoId, 'ACCETTATA', [{ tipo: 'NE', testo: '<NE/>' }])
      await preparaOra(az)
      await owner.$executeRawUnsafe(
        `UPDATE pacchetti_conservazione SET stato = 'RIFIUTATO', ultimo_errore_codice = 'X', updated_at = now() WHERE id = $1::uuid`,
        v1.id
      )
      await owner.$executeRawUnsafe(
        `UPDATE configurazioni_conservazione SET tipi_attivi = '{REGISTRO}' WHERE tenant_id = $1::uuid`,
        az.tenantId
      )
      const esito = await riconcilio(az)
      expect(esito.errori).toBe(0)
      const [vecchio, nuovo] = await pacchetti(az)
      expect(vecchio).toMatchObject({ id: v1.id, stato: 'RIFIUTATO' })
      expect(vecchio.sostituito_il).toBeInstanceOf(Date)
      expect(nuovo).toMatchObject({ versione: 2, stato: 'DA_VERSARE' })
    })

    it('un passo di annullo che fallisce non ferma il giro (errori contati, il resto prosegue)', async () => {
      const { az } = await esternoA('DA_VERSARE')
      const spia = jest
        .spyOn(
          riconcilia as unknown as { annullaTipiDisattivati: () => Promise<number> },
          'annullaTipiDisattivati'
        )
        .mockRejectedValueOnce(new Error('guasto di prova'))
      const esito = await riconcilio(az)
      spia.mockRestore()
      expect(esito.errori).toBe(1)
      expect(segnalaErroreJob).toHaveBeenCalledWith(
        'riconciliazioneConservazione.annullaTipiDisattivati',
        expect.any(Error),
        { tenantId: az.tenantId }
      )
    })

    it('SDI scartato o mai definitivo: dopo 30 giorni UN avviso per ADMIN senza dati, una volta sola; chiuso quando la fattura torna in conservazione', async () => {
      const { az, f } = await esternoA('DA_VERSARE')
      await inviaAlloSdi(az, f.documentoId, 'SCARTATA')
      await riconcilio(az)
      expect((await pacchetti(az))[0]).toMatchObject({
        stato: 'ANNULLATO',
        motivo: 'SORGENTE_SUPERATA',
      })

      const presto = new Date(Date.now() + 29 * 86_400_000)
      expect(await avvisi.giroAzienda(az.tenantId, presto)).toMatchObject({ avvisiPacchetto: 0 })

      const tardi = new Date(Date.now() + 31 * 86_400_000)
      expect(await avvisi.giroAzienda(az.tenantId, tardi)).toMatchObject({ avvisiPacchetto: 1 })
      const vive = () =>
        owner.notification.findMany({
          where: { tenantId: az.tenantId, relatedEntityType: 'ConservazioneFatturaSenzaPacchetto' },
        })
      const prime = await vive()
      expect(prime).toHaveLength(2)
      expect(prime[0]).toMatchObject({ severity: 'WARNING' })
      expect(prime[0].message).toMatch(/^1 fattur/)
      expect(prime[0].message).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}|FATTURA:documento/)
      // Una volta sola: il giro dopo non riavvisa e resta una notifica viva per ADMIN.
      expect(await avvisi.giroAzienda(az.tenantId, tardi)).toMatchObject({ avvisiPacchetto: 0 })
      expect(await vive()).toHaveLength(2)

      // La fattura torna in conservazione: un nuovo invio con esito definitivo e la preparazione ne fa il pacchetto SDI.
      await inviaAlloSdi(az, f.documentoId, 'ACCETTATA', [{ tipo: 'NE', testo: '<NE/>' }])
      expect((await preparaOra(az)).creati).toBe(1)
      await avvisi.giroAzienda(az.tenantId, tardi)
      expect(await vive()).toHaveLength(0)
    })

    it('una fattura scartata dallo SDI e poi ANNULLATA non conta: l avviso si chiude', async () => {
      const { az, f } = await esternoA('DA_VERSARE')
      // Lo scarto che consente l'annullo e' quello di produzione (regola di annullo-storno).
      await inviaAlloSdi(az, f.documentoId, 'SCARTATA', [], 'PRODUZIONE')
      await riconcilio(az)
      const tardi = new Date(Date.now() + 31 * 86_400_000)
      expect(await avvisi.giroAzienda(az.tenantId, tardi)).toMatchObject({ avvisiPacchetto: 1 })
      const vive = () =>
        owner.notification.count({
          where: { tenantId: az.tenantId, relatedEntityType: 'ConservazioneFatturaSenzaPacchetto' },
        })
      expect(await vive()).toBe(2)
      await owner.$executeRawUnsafe(
        `UPDATE documenti_fattura SET stato = 'ANNULLATO', motivo_annullo = 'Scartata dallo SDI', annullato_il = now(), updated_at = now() WHERE id = $1::uuid`,
        f.documentoId
      )
      await avvisi.giroAzienda(az.tenantId, tardi)
      expect(await vive()).toBe(0)
    })

    it('race: il predecessore passa a RIFIUTATO fra la lettura e la marcatura: nessuna versione 2 orfana', async () => {
      const { az, f, v1 } = await esternoA('VERSATO')
      await inviaAlloSdi(az, f.documentoId, 'ACCETTATA', [{ tipo: 'NE', testo: '<NE/>' }])
      // La preparazione ha letto «VERSATO»; nel frattempo la riconciliazione lo porta a RIFIUTATO.
      await owner.$executeRawUnsafe(
        `UPDATE pacchetti_conservazione SET stato = 'RIFIUTATO', ultimo_errore_codice = 'X', updated_at = now() WHERE id = $1::uuid`,
        v1.id
      )
      const spia = jest
        .spyOn(
          prepara as unknown as { leggiEsistenti: () => Promise<Map<string, unknown[]>> },
          'leggiEsistenti'
        )
        .mockImplementation(async () => {
          const chiave = (await pacchetti(az))[0].id
          return new Map([
            [
              await chiaveDi(chiave),
              [{ id: v1.id, versione: 1, stato: 'VERSATO', canale: 'ESTERNO' }],
            ],
          ])
        })
      const r = await preparaOra(az)
      spia.mockRestore()
      expect(r.creati).toBe(0)
      expect(await pacchetti(az)).toHaveLength(1)
    })
  })

  describe('avviso all ADMIN', () => {
    it('una notifica per ADMIN e una volta sola, sul pacchetto nuovo', async () => {
      const { az, f } = await esternoA('CONSERVATO')
      await inviaAlloSdi(az, f.documentoId, 'ACCETTATA', [{ tipo: 'NE', testo: '<NE/>' }])
      // Prima della sostituzione nessun avviso.
      expect(await avvisi.giroAzienda(az.tenantId, T0)).toMatchObject({ avvisiPacchetto: 0 })
      await preparaOra(az)
      const nuovo = (await pacchetti(az))[1]

      expect(await avvisi.giroAzienda(az.tenantId, T0)).toMatchObject({ avvisiPacchetto: 1 })
      const notifiche = await owner.notification.findMany({
        where: { tenantId: az.tenantId, relatedEntityId: nuovo.id },
      })
      expect(notifiche).toHaveLength(2)
      expect(notifiche.map(n => n.userId).sort()).toEqual([...az.admin].sort())
      expect(notifiche[0]).toMatchObject({
        title: 'Conservazione: fattura sostituita dalla versione con canale SDI',
        severity: 'WARNING',
      })
      expect(notifiche[0].message).not.toMatch(/FATTURA:documento|[0-9a-f]{8}-[0-9a-f]{4}/)
      expect(await avvisi.giroAzienda(az.tenantId, T0)).toMatchObject({ avvisiPacchetto: 0 })
    })
  })

  describe('trigger della migration 20261211100000', () => {
    const copiaComeVersione2 = (id: string) =>
      owner.$executeRawUnsafe(
        `INSERT INTO pacchetti_conservazione
           (tenant_id, tipo_documento, chiave_naturale, versione, sostituisce_id, conservatore, ambiente, id_archivio,
            periodo_da, periodo_a, scadenza_versamento, indice, indice_sha256, numero_documenti, dimensione_byte, updated_at)
         SELECT tenant_id, tipo_documento, chiave_naturale, versione + 1, id, conservatore, ambiente, id_archivio,
                periodo_da, periodo_a, scadenza_versamento, indice, indice_sha256, numero_documenti, dimensione_byte, now()
           FROM pacchetti_conservazione WHERE id = $1::uuid`,
        id
      )
    const marca = (id: string) =>
      owner.$executeRawUnsafe(
        `UPDATE pacchetti_conservazione SET sostituito_il = now(), updated_at = now() WHERE id = $1::uuid`,
        id
      )

    it('senza marcatura un CONSERVATO occupa la chiave e non si sostituisce (unico «vivo» e trigger di sostituzione)', async () => {
      const { v1 } = await esternoA('CONSERVATO')
      await expect(copiaComeVersione2(v1.id)).rejects.toThrow(/si sostituisce solo un pacchetto/)
    })

    it('marcato, il CONSERVATO libera la chiave: la versione 2 si inserisce, ma una terza «viva» no', async () => {
      const { az, v1 } = await esternoA('CONSERVATO')
      await marca(v1.id)
      await copiaComeVersione2(v1.id)
      const [, v2] = await pacchetti(az)
      expect(v2).toMatchObject({ versione: 2, stato: 'DA_VERSARE', sostituisce: v1.id })
      // La catena non si biforca (unico su sostituisce_id) e la chiave ha un solo pacchetto vivo.
      await expect(copiaComeVersione2(v1.id)).rejects.toThrow()
      await expect(copiaComeVersione2(v2.id)).rejects.toThrow(/si sostituisce solo un pacchetto/)
    })

    it('la marcatura vale solo per una FATTURA VERSATA o CONSERVATA, e si scrive una volta sola', async () => {
      const { v1 } = await esternoA('DA_VERSARE')
      await expect(marca(v1.id)).rejects.toThrow(/solo una fattura VERSATA o CONSERVATA/)
      await portaA(v1.id, 'VERSATO')
      await marca(v1.id)
      await expect(
        owner.$executeRawUnsafe(
          `UPDATE pacchetti_conservazione SET sostituito_il = NULL, updated_at = now() WHERE id = $1::uuid`,
          v1.id
        )
      ).rejects.toThrow(/una volta sola/)
      await expect(
        owner.$executeRawUnsafe(
          `UPDATE pacchetti_conservazione SET sostituito_il = now() + interval '1 day', updated_at = now() WHERE id = $1::uuid`,
          v1.id
        )
      ).rejects.toThrow(/una volta sola/)
    })

    it('la marcatura non si scrive nello stesso UPDATE di un cambio di stato', async () => {
      const { v1 } = await esternoA('VERSATO')
      const rapporto = Buffer.from('<rapporto/>')
      await expect(
        owner.$executeRawUnsafe(
          `UPDATE pacchetti_conservazione SET stato = 'CONSERVATO', sostituito_il = now(), rapporto = $2, rapporto_sha256 = $3, updated_at = now() WHERE id = $1::uuid`,
          v1.id,
          rapporto,
          sha(rapporto)
        )
      ).rejects.toThrow(/senza cambiare stato/)
    })

    it('un pacchetto non FATTURA non si marca (CHECK e trigger)', async () => {
      const s = await creaAziendaRegistro(owner, { annotazioni: 3 })
      tenantCreati.push(s.tenantId)
      await owner.$executeRawUnsafe(
        `INSERT INTO pacchetti_conservazione
           (tenant_id, tipo_documento, chiave_naturale, versione, conservatore, ambiente, id_archivio, periodo_da,
            periodo_a, indice, indice_sha256, numero_documenti, dimensione_byte, updated_at)
         VALUES ($1::uuid, 'REGISTRO', 'REGISTRO:esportazione:g10', 1, 'fake', 'TEST', 'A', '2026-01-01', '2026-01-02',
                 $2, $3, 1, 1, now())`,
        s.tenantId,
        Buffer.from('<i/>'),
        sha('<i/>')
      )
      const [r] = await owner.$queryRawUnsafe<{ id: string }[]>(
        `SELECT id::text FROM pacchetti_conservazione WHERE tenant_id = $1::uuid`,
        s.tenantId
      )
      await owner.$executeRawUnsafe(
        `INSERT INTO documenti_pacchetto_conservazione (tenant_id, pacchetto_id, ordine, nome_file, tipo_mime, sha256, dimensione, sorgente_tabella, sorgente_id)
         VALUES ($1::uuid, $2::uuid, 1, 'a.xml', 'application/xml', $3, 1, 'esportazioni_registro_rentri', gen_random_uuid())`,
        s.tenantId,
        r.id,
        sha('a')
      )
      await portaA(r.id, 'VERSATO')
      await expect(marca(r.id)).rejects.toThrow()
    })
  })

  describe('Q4: una manomissione la chiude solo una persona', () => {
    it('un RIFIUTATO per SORGENTE_ALTERATA non si annulla da solo con il tipo disattivato; uno con un altro codice si', async () => {
      const alterato = await esternoA('DA_VERSARE')
      await portaA(alterato.v1.id, 'RIFIUTATO', 'SORGENTE_ALTERATA')
      const altro = await esternoA('DA_VERSARE')
      await portaA(altro.v1.id, 'RIFIUTATO')

      for (const az of [alterato.az, altro.az]) {
        await owner.$executeRawUnsafe(
          `UPDATE configurazioni_conservazione SET tipi_attivi = '{REGISTRO}' WHERE tenant_id = $1::uuid`,
          az.tenantId
        )
      }
      expect(await riconcilio(alterato.az)).toMatchObject({ disattivati: 0 })
      expect((await pacchetti(alterato.az))[0]).toMatchObject({ stato: 'RIFIUTATO' })
      expect(await riconcilio(altro.az)).toMatchObject({ disattivati: 1 })
      expect((await pacchetti(altro.az))[0]).toMatchObject({
        stato: 'ANNULLATO',
        motivo: 'TIPO_DISATTIVATO',
      })
    })
  })
})
