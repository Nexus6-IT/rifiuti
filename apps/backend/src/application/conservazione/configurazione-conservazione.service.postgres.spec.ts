/**
 * Configurazione della conservazione (piano H, C4) contro un Postgres reale, collegato COME
 * `wasteflow_app` (RLS ENABLE+FORCE), dentro il `TenantContext`. Il proprietario prepara aziende,
 * utenti e pacchetti e legge lo stato finale. Dati sintetici.
 */
import { Logger } from '@nestjs/common'
import { ConfigService } from '@nestjs/config'
import { PrismaClient } from '@prisma/client'
import { createHash, randomUUID } from 'crypto'
import { urlComeRuolo } from '../../infrastructure/database/client-come-ruolo'
import { eDatabaseDiTestLocale } from '../../test-support/database-di-test'

const urlProprietario =
  process.env.DATABASE_URL ??
  'postgresql://wasteflow:wasteflow_ci@127.0.0.1:55438/wasteflow_ci?schema=public'
process.env.DATABASE_URL = urlComeRuolo(
  'wasteflow_app',
  process.env.DB_APP_PASSWORD ?? 'wasteflow_app_dev',
  urlProprietario
)

import { TenantContext } from '../../core/context/tenant-context'
import { ConservatoreFake } from '../../infrastructure/conservazione/fake/conservatore-fake'
import {
  PrismaService,
  creaPrismaServiceApplicativo,
} from '../../infrastructure/persistence/prisma.service'
import { partitaIvaUnica } from '../../test-support/anagrafiche-di-test'
import { cancellaAziendeDiProva } from '../../test-support/cancella-azienda-di-prova'
import {
  ConfigurazioneConservazioneService,
  PASSI_ONBOARDING_CONSERVAZIONE,
  dataRoma,
  ripulisciDettaglio,
  type DatiConfigurazioneConservazione,
} from './configurazione-conservazione.service'
import { RegistroConservatori } from './registro-conservatori'

const CHIAVE = 'chiave-di-cifratura-di-prova-conservazione'
const SEGRETO = 'apikey-SEGRETISSIMA-98765'
const CLASSI = { REGISTRO: 'CL-REG', FIR: 'CL-FIR', FATTURA: 'CL-FAT' }
const TUTTI_I_PASSI = Object.fromEntries(PASSI_ONBOARDING_CONSERVAZIONE.map(p => [p, true]))

describe('ConfigurazioneConservazioneService — Postgres reale, ruolo wasteflow_app', () => {
  const owner = new PrismaClient({ datasourceUrl: urlProprietario })
  let app: PrismaService
  let service: ConfigurazioneConservazioneService
  let senzaChiave: ConfigurazioneConservazioneService
  const tenantCreati: string[] = []
  let n = 0

  const nel = <R>(tenantId: string, fn: () => Promise<R>) =>
    TenantContext.run({ tenantId }, async () => await fn())
  const sha = (b: Buffer | string) => createHash('sha256').update(b).digest('hex')

  beforeAll(async () => {
    expect(eDatabaseDiTestLocale(urlProprietario)).toBe(true)
    app = creaPrismaServiceApplicativo()
    const registro = new RegistroConservatori([new ConservatoreFake()])
    const config = (chiave: string) => ({ get: () => chiave }) as unknown as ConfigService
    service = new ConfigurazioneConservazioneService(app, config(CHIAVE), registro)
    senzaChiave = new ConfigurazioneConservazioneService(app, config(''), registro)
  })

  afterAll(async () => {
    if (tenantCreati.length > 0) {
      const ids = { in: tenantCreati }
      await owner.activityLog.deleteMany({ where: { tenantId: ids } })
      await owner.user.deleteMany({ where: { tenantId: ids } })
      await cancellaAziendeDiProva(owner, ids)
    }
    await owner.$disconnect()
    await app?.$disconnect()
  })

  async function azienda() {
    const suffisso = `${Date.now()}${++n}`.slice(-9)
    const t = await owner.tenant.create({
      data: {
        partitaIva: partitaIvaUnica(),
        ragioneSociale: 'Conservazione cfg SRL',
        country: 'IT',
      },
    })
    tenantCreati.push(t.id)
    const utente = await owner.user.create({
      data: {
        tenantId: t.id,
        keycloakId: `keycloak-cons-${suffisso}`,
        fiscalCode: 'RSSMRA80A01H501U',
        firstName: 'Mario',
        lastName: 'Rossi',
        email: `cons-${suffisso}@example.com`,
        role: 'ADMIN',
      },
    })
    return { tenantId: t.id, utenteId: utente.id }
  }
  type Az = Awaited<ReturnType<typeof azienda>>

  const base: DatiConfigurazioneConservazione = {
    conservatore: 'fake',
    ambiente: 'TEST',
    idArchivio: 'ARCHIVIO-7',
    credenziali: { apiKey: 'k-1' },
    versione: 0,
  }
  const crea = (a: Az, extra: Partial<DatiConfigurazioneConservazione> = {}) =>
    nel(a.tenantId, () => service.imposta(a.tenantId, a.utenteId, { ...base, ...extra }))
  const modifica = (a: Az, versione: number, extra: Partial<DatiConfigurazioneConservazione>) =>
    nel(a.tenantId, () =>
      service.imposta(a.tenantId, a.utenteId, {
        conservatore: 'fake',
        ambiente: 'TEST',
        idArchivio: 'ARCHIVIO-7',
        versione,
        ...extra,
      })
    )
  const riga = (tenantId: string) =>
    owner
      .$queryRawUnsafe<
        {
          credenziali_cifrate: string
          versamento_attivo: boolean
          verificata_il: Date | null
          versione: number
          tipi_attivi: string[]
          data_inizio: Date | null
        }[]
      >(`SELECT * FROM configurazioni_conservazione WHERE tenant_id = $1::uuid`, tenantId)
      .then(r => r[0])

  /** Configurazione verificata e con onboarding completo: pronta ad accendere il versamento. */
  const OGGI = () => dataRoma(new Date())
  /** Configurazione verificata e con tutti i requisiti per accendere il versamento. */
  async function pronta(a: Az, extra: Partial<DatiConfigurazioneConservazione> = {}) {
    await crea(a, {
      onboarding: TUTTI_I_PASSI,
      dataInizio: `${OGGI().slice(0, 4)}-01-01`,
      tipiAttivi: ['REGISTRO'],
      classiDocumentali: { REGISTRO: 'REG' },
      ...extra,
    })
    const { configurazione } = await nel(a.tenantId, () => service.verifica(a.tenantId, a.utenteId))
    return configurazione
  }
  const accendi = (a: Az, versione: number) =>
    nel(a.tenantId, () =>
      service.impostaVersamentoAttivo(a.tenantId, a.utenteId, { attivo: true, versione })
    )
  const conOrologio = async <R>(iso: string, fn: () => Promise<R>): Promise<R> => {
    const prima = service.adesso
    service.adesso = () => new Date(iso)
    try {
      return await fn()
    } finally {
      service.adesso = prima
    }
  }

  /** Servizio con un conservatore `fake` che rifiuta la verifica (esito e dettaglio a scelta). */
  async function conVerificaKo<R>(
    fn: (svc: ConfigurazioneConservazioneService) => Promise<R>,
    esito: { ok: false; dettaglio: string } = { ok: false, dettaglio: 'Credenziali rifiutate' }
  ): Promise<R> {
    const rifiuta = Object.assign(new ConservatoreFake(), { verifica: async () => esito })
    const svc = new ConfigurazioneConservazioneService(
      app,
      { get: () => CHIAVE } as unknown as ConfigService,
      new RegistroConservatori([rifiuta])
    )
    return fn(svc)
  }

  async function pacchetto(
    tenantId: string,
    tipo: 'REGISTRO' | 'FIR' | 'FATTURA',
    stato: 'DA_VERSARE' | 'IN_VERSAMENTO' | 'VERSATO' = 'DA_VERSARE',
    ambiente: 'TEST' | 'PRODUZIONE' = 'TEST'
  ) {
    const indice = Buffer.from(`<indice>${randomUUID()}</indice>`)
    const p = await owner.pacchettoConservazione.create({
      data: {
        tenantId,
        tipoDocumento: tipo,
        chiaveNaturale: `${tipo}:${randomUUID()}`,
        versione: 1,
        conservatore: 'fake',
        ambiente,
        idArchivio: 'ARCHIVIO-7',
        periodoDa: new Date('2026-01-01'),
        periodoA: new Date('2026-01-31'),
        indice,
        indiceSha256: sha(indice),
        numeroDocumenti: 1,
        dimensioneByte: BigInt(10),
        stato: 'DA_VERSARE',
      },
    })
    if (stato !== 'DA_VERSARE') {
      await owner.documentoPacchettoConservazione.create({
        data: {
          tenantId,
          pacchettoId: p.id,
          ordine: 1,
          nomeFile: 'd.xml',
          tipoMime: 'application/xml',
          sha256: sha('x'),
          dimensione: BigInt(1),
          metadati: {},
          sorgenteTabella: 'esportazioni_registro_rentri',
          sorgenteId: randomUUID(),
        },
      })
      await owner.$executeRawUnsafe(
        `UPDATE pacchetti_conservazione SET stato = 'IN_VERSAMENTO' WHERE id = $1::uuid`,
        p.id
      )
      if (stato === 'VERSATO')
        await owner.$executeRawUnsafe(
          `UPDATE pacchetti_conservazione SET stato = 'VERSATO', id_versamento = 'V-1' WHERE id = $1::uuid`,
          p.id
        )
    }
    return p.id
  }
  const statoDi = (id: string) =>
    owner.pacchettoConservazione.findUniqueOrThrow({
      where: { id },
      select: { stato: true, motivoAnnullamento: true },
    })

  it('senza riga: 404 CONFIGURAZIONE_ASSENTE', async () => {
    const a = await azienda()
    await expect(nel(a.tenantId, () => service.leggi(a.tenantId))).rejects.toMatchObject({
      status: 404,
      response: { error: 'CONFIGURAZIONE_ASSENTE' },
    })
  })

  it('creazione: versione 1, versamento spento, credenziali impostate ma mai restituite', async () => {
    const a = await azienda()
    const v = await crea(a)
    expect(v).toMatchObject({
      conservatore: 'fake',
      ambiente: 'TEST',
      idArchivio: 'ARCHIVIO-7',
      versione: 1,
      versamentoAttivo: false,
      credenzialiImpostate: true,
      verificataIl: null,
      tipiAttivi: [],
      classiDocumentali: {},
      dataInizio: null,
    })
    expect(Object.keys(v)).not.toContain('credenziali')
    expect(Object.keys(v)).not.toContain('credenzialiCifrate')
    const r = await riga(a.tenantId)
    expect(r).toMatchObject({ versione: 1, versamento_attivo: false })
  })

  it('PUT senza credenziali alla creazione: 400, niente scritto', async () => {
    const a = await azienda()
    await expect(crea(a, { credenziali: undefined })).rejects.toMatchObject({
      status: 400,
      response: { error: 'CREDENZIALI_OBBLIGATORIE' },
    })
    expect(await riga(a.tenantId)).toBeUndefined()
  })

  it('le credenziali sono cifrate nel DB e non compaiono in risposte, log e audit', async () => {
    const spie = (['log', 'warn', 'error', 'debug', 'verbose'] as const).map(m =>
      jest.spyOn(Logger.prototype, m)
    )
    const consoleSpie = (['log', 'warn', 'error', 'info', 'debug'] as const).map(m =>
      jest.spyOn(console, m).mockImplementation()
    )
    try {
      const a = await azienda()
      const v = await crea(a, { credenziali: { apiKey: SEGRETO } })
      const r = await riga(a.tenantId)
      expect(r.credenziali_cifrate.split(':')).toHaveLength(3)
      expect(r.credenziali_cifrate).not.toContain(SEGRETO)
      const sostituita = await modifica(a, v.versione, { credenziali: { apiKey: SEGRETO + '-2' } })
      const letta = await nel(a.tenantId, () => service.leggi(a.tenantId))
      const verificata = await nel(a.tenantId, () => service.verifica(a.tenantId, a.utenteId))
      expect(JSON.stringify([v, sostituita, letta, verificata])).not.toContain('SEGRETISSIMA')
      const audit = await owner.activityLog.findMany({ where: { tenantId: a.tenantId } })
      expect(audit.length).toBeGreaterThanOrEqual(3)
      expect(JSON.stringify(audit)).not.toContain('SEGRETISSIMA')
      for (const s of [...spie, ...consoleSpie])
        expect(JSON.stringify(s.mock.calls)).not.toContain('SEGRETISSIMA')
    } finally {
      for (const s of [...spie, ...consoleSpie]) s.mockRestore()
    }
  })

  it('le credenziali cifrate si leggono per il versamento solo tramite il metodo dedicato', async () => {
    const a = await azienda()
    await crea(a, { credenziali: { apiKey: SEGRETO, utente: 'u' }, onboarding: TUTTI_I_PASSI })
    const ctx = await nel(a.tenantId, () => service.leggiPerVersamento(a.tenantId))
    expect(ctx).toMatchObject({
      conservatore: 'fake',
      versamentoAttivo: false,
      contesto: { ambiente: 'TEST', idArchivio: 'ARCHIVIO-7', credenziali: { apiKey: SEGRETO } },
    })
    const b = await azienda()
    expect(await nel(b.tenantId, () => service.leggiPerVersamento(b.tenantId))).toBeNull()
  })

  it('chiave CONSERVAZIONE_CREDENTIAL_ENC_KEY assente: 409 con messaggio chiaro, nessuna scrittura', async () => {
    const a = await azienda()
    await expect(
      nel(a.tenantId, () => senzaChiave.imposta(a.tenantId, a.utenteId, base))
    ).rejects.toMatchObject({
      status: 409,
      response: { error: 'CONSERVAZIONE_CHIAVE_CIFRATURA_ASSENTE' },
    })
    expect(await riga(a.tenantId)).toBeUndefined()

    const v = await crea(a)
    const prima = await riga(a.tenantId)
    await expect(
      nel(a.tenantId, () =>
        senzaChiave.imposta(a.tenantId, a.utenteId, {
          ...base,
          versione: v.versione,
          credenziali: { apiKey: 'nuova' },
          idArchivio: 'ALTRO',
        })
      )
    ).rejects.toMatchObject({ response: { error: 'CONSERVAZIONE_CHIAVE_CIFRATURA_ASSENTE' } })
    await expect(
      nel(a.tenantId, () => senzaChiave.verifica(a.tenantId, a.utenteId))
    ).rejects.toMatchObject({ response: { error: 'CONSERVAZIONE_CHIAVE_CIFRATURA_ASSENTE' } })
    expect(await riga(a.tenantId)).toEqual(prima)
  })

  it('dati non validi: 400 con details.errori, niente scritto', async () => {
    const a = await azienda()
    const casi: Partial<DatiConfigurazioneConservazione>[] = [
      { conservatore: 'boh' },
      { ambiente: 'COLLAUDO' },
      { idArchivio: '   ' },
      { credenziali: {} },
      { credenziali: { k: '' } },
      { tipiAttivi: ['BOLLA'] },
      { tipiAttivi: ['FIR', 'FIR'] },
      { classiDocumentali: { BOLLA: 'X' } },
      { classiDocumentali: { FIR: '' } },
      { onboarding: { PASSO_INVENTATO: true } },
      { dataInizio: 'ieri' },
      { dataInizio: '2026-02-30' },
    ]
    for (const c of casi) {
      await expect(crea(a, c)).rejects.toMatchObject({
        status: 400,
        response: { error: 'CONFIGURAZIONE_CONSERVAZIONE_NON_VALIDA' },
      })
    }
    expect(await riga(a.tenantId)).toBeUndefined()
  })

  it('data di inizio (D3): da inizio anno a oggi; prima o dopo e rifiutata; null e omessa si distinguono', async () => {
    const anno = OGGI().slice(0, 4)
    const a = await azienda()
    const rifiutata = (d: string) =>
      expect(crea(a, { dataInizio: d })).rejects.toMatchObject({
        status: 400,
        response: { error: 'CONFIGURAZIONE_CONSERVAZIONE_NON_VALIDA' },
      })
    await rifiutata('2016-01-01')
    await rifiutata(`${Number(anno) - 1}-12-31`)
    const domani = dataRoma(new Date(Date.now() + 36 * 3600_000))
    await rifiutata(domani)
    const v = await conOrologio('2026-07-15T10:00:00Z', () => crea(a, { dataInizio: '2026-01-01' }))
    expect(v.dataInizio).toBe('2026-01-01')
    const meta = await conOrologio('2026-07-15T10:00:00Z', () =>
      modifica(a, v.versione, { dataInizio: '2026-04-20' })
    )
    expect(meta.dataInizio).toBe('2026-04-20')
    const oggi = await conOrologio('2026-07-15T10:00:00Z', () =>
      modifica(a, meta.versione, { dataInizio: '2026-07-15' })
    )
    expect(oggi.dataInizio).toBe('2026-07-15')
    const tolta = await modifica(a, oggi.versione, { dataInizio: null })
    expect(tolta.dataInizio).toBeNull()
    const lasciata = await modifica(a, tolta.versione, { responsabileNome: 'Mario' })
    expect(lasciata.dataInizio).toBeNull()
  })

  it('data di inizio: il confine dell anno e in Europe/Rome, non UTC', async () => {
    // 31/12 23:30 a Roma (22:30 UTC): l'anno e ancora il 2026, il 2027-01-01 e nel futuro.
    const a = await azienda()
    const prima = '2026-12-31T22:30:00Z'
    await expect(
      conOrologio(prima, () => crea(a, { dataInizio: '2027-01-01' }))
    ).rejects.toMatchObject({ status: 400 })
    const v = await conOrologio(prima, () => crea(a, { dataInizio: '2026-12-31' }))
    expect(v.dataInizio).toBe('2026-12-31')
    // 01/01 00:30 a Roma (23:30 UTC del 31/12): e gia il 2027, il 2026-12-31 e fuori.
    const dopo = '2026-12-31T23:30:00Z'
    expect(dataRoma(new Date(dopo))).toBe('2027-01-01')
    await expect(
      conOrologio(dopo, () => modifica(a, v.versione, { dataInizio: '2026-12-30' }))
    ).rejects.toMatchObject({ status: 400 })
    const nuovo = await conOrologio(dopo, () =>
      modifica(a, v.versione, { dataInizio: '2027-01-01' })
    )
    expect(nuovo.dataInizio).toBe('2027-01-01')
  })

  it('conservatore aruba si puo preparare; in produzione il fake e rifiutato (409)', async () => {
    const a = await azienda()
    const v = await crea(a, { conservatore: 'aruba' })
    expect(v.conservatore).toBe('aruba')
    const prima = process.env.NODE_ENV
    process.env.NODE_ENV = 'production'
    try {
      const b = await azienda()
      await expect(crea(b)).rejects.toMatchObject({
        status: 409,
        response: { error: 'CONSERVATORE_NON_DISPONIBILE' },
      })
      expect(await riga(b.tenantId)).toBeUndefined()
    } finally {
      process.env.NODE_ENV = prima
    }
  })

  it('verifica con il fake: esito e data salvati; aruba: 409 CONSERVATORE_NON_DISPONIBILE', async () => {
    const a = await azienda()
    await crea(a)
    const { esito, configurazione } = await nel(a.tenantId, () =>
      service.verifica(a.tenantId, a.utenteId)
    )
    expect(esito.ok).toBe(true)
    expect(configurazione.verificataIl).not.toBeNull()
    expect(configurazione.ultimoEsitoVerifica).toBe(esito.dettaglio)
    expect(configurazione.versione).toBe(2)

    const b = await azienda()
    await crea(b, { conservatore: 'aruba' })
    await expect(
      nel(b.tenantId, () => service.verifica(b.tenantId, b.utenteId))
    ).rejects.toMatchObject({
      status: 409,
      response: { error: 'CONSERVATORE_NON_DISPONIBILE' },
    })

    const c = await azienda()
    await expect(
      nel(c.tenantId, () => service.verifica(c.tenantId, c.utenteId))
    ).rejects.toMatchObject({ status: 404 })
  })

  it('versamento-attivo: senza verifica 409 NON_VERIFICATA', async () => {
    const a = await azienda()
    const v = await crea(a, { onboarding: TUTTI_I_PASSI })
    await expect(
      nel(a.tenantId, () =>
        service.impostaVersamentoAttivo(a.tenantId, a.utenteId, {
          attivo: true,
          versione: v.versione,
        })
      )
    ).rejects.toMatchObject({ status: 409, response: { error: 'NON_VERIFICATA' } })
  })

  it('versamento-attivo: verificata ma onboarding incompleto 409 ONBOARDING_INCOMPLETO', async () => {
    const a = await azienda()
    const prima = await pronta(a, { onboarding: { [PASSI_ONBOARDING_CONSERVAZIONE[0]]: true } })
    await expect(
      nel(a.tenantId, () =>
        service.impostaVersamentoAttivo(a.tenantId, a.utenteId, {
          attivo: true,
          versione: prima.versione,
        })
      )
    ).rejects.toMatchObject({ status: 409, response: { error: 'ONBOARDING_INCOMPLETO' } })
    expect((await riga(a.tenantId)).versamento_attivo).toBe(false)
  })

  it('versamento-attivo: con verifica e onboarding completo si accende e si spegne; versione superata 409', async () => {
    const a = await azienda()
    const prima = await pronta(a)
    expect(prima.versamentoAttivo).toBe(false)
    const acceso = await nel(a.tenantId, () =>
      service.impostaVersamentoAttivo(a.tenantId, a.utenteId, {
        attivo: true,
        versione: prima.versione,
      })
    )
    expect(acceso.versamentoAttivo).toBe(true)
    expect(acceso.versione).toBe(prima.versione + 1)
    await expect(
      nel(a.tenantId, () =>
        service.impostaVersamentoAttivo(a.tenantId, a.utenteId, {
          attivo: false,
          versione: prima.versione,
        })
      )
    ).rejects.toMatchObject({ status: 409, response: { error: 'VERSIONE_SUPERATA' } })
    const spento = await nel(a.tenantId, () =>
      service.impostaVersamentoAttivo(a.tenantId, a.utenteId, {
        attivo: false,
        versione: acceso.versione,
      })
    )
    expect(spento.versamentoAttivo).toBe(false)
    const audit = await owner.activityLog.findMany({
      where: { tenantId: a.tenantId, action: 'CONSERVAZIONE_VERSAMENTO_ATTIVO_MODIFICATO' },
    })
    expect(audit).toHaveLength(2)
  })

  it('D3: un PUT che rimanda la data gia salvata resta valido dopo il cambio d anno; una data nuova no', async () => {
    const a = await azienda()
    const v = await conOrologio('2026-07-15T10:00:00Z', () => crea(a, { dataInizio: '2026-03-01' }))
    const nuovoAnno = '2027-01-10T10:00:00Z'
    const stessa = await conOrologio(nuovoAnno, () =>
      modifica(a, v.versione, { dataInizio: '2026-03-01', responsabileNome: 'Mario' })
    )
    expect(stessa.dataInizio).toBe('2026-03-01')
    await expect(
      conOrologio(nuovoAnno, () => modifica(a, stessa.versione, { dataInizio: '2026-12-31' }))
    ).rejects.toMatchObject({ status: 400 })
    const nuova = await conOrologio(nuovoAnno, () =>
      modifica(a, stessa.versione, { dataInizio: '2027-01-05' })
    )
    expect(nuova.dataInizio).toBe('2027-01-05')
  })

  it('l audit di spegnimento elenca tutti i motivi', async () => {
    const a = await azienda()
    const v = await pronta(a)
    const acceso = await accendi(a, v.versione)
    await modifica(a, acceso.versione, {
      credenziali: { apiKey: 'altra' },
      dataInizio: null,
      onboarding: { [PASSI_ONBOARDING_CONSERVAZIONE[0]]: false },
      classiDocumentali: {},
    })
    const ev = await owner.activityLog.findMany({
      where: { tenantId: a.tenantId, action: 'CONSERVAZIONE_VERSAMENTO_ATTIVO_MODIFICATO' },
      orderBy: { createdAt: 'desc' },
    })
    expect((ev[0].metadata as { motivi: string[] }).motivi.sort()).toEqual(
      [
        'CLASSI_MANCANTI',
        'CONNESSIONE_MODIFICATA',
        'DATA_INIZIO_OBBLIGATORIA',
        'ONBOARDING_INCOMPLETO',
      ].sort()
    )
  })

  it('il dettaglio ripulito toglie anche le forme base64 e URL-encoded del valore', () => {
    const v = 'pa ss/wö+rd'
    const b64 = Buffer.from(v).toString('base64')
    const testo = `a ${v} b ${encodeURIComponent(v)} c ${b64} d ${b64.replace(/=+$/, '')} e`
    const out = ripulisciDettaglio(testo, { k: v })
    for (const f of [v, encodeURIComponent(v), b64.replace(/=+$/, '')]) expect(out).not.toContain(f)
  })

  it('versamento-attivo: senza data di inizio 422 DATA_INIZIO_OBBLIGATORIA, con messaggio in italiano', async () => {
    const a = await azienda()
    const v = await pronta(a, { dataInizio: undefined })
    await expect(accendi(a, v.versione)).rejects.toMatchObject({
      status: 422,
      response: { error: 'DATA_INIZIO_OBBLIGATORIA' },
    })
    await expect(accendi(a, v.versione)).rejects.toThrow(/Indica la data da cui versare/)
  })

  it('versamento-attivo: senza tipi attivi o con un tipo senza classe 409 CLASSI_MANCANTI', async () => {
    const a = await azienda()
    const v = await pronta(a, { tipiAttivi: [], classiDocumentali: {} })
    await expect(accendi(a, v.versione)).rejects.toMatchObject({
      status: 409,
      response: { error: 'CLASSI_MANCANTI' },
    })
    const b = await azienda()
    const vb = await pronta(b, {
      tipiAttivi: ['REGISTRO', 'FIR'],
      classiDocumentali: { REGISTRO: 'R' },
    })
    await expect(accendi(b, vb.versione)).rejects.toMatchObject({
      status: 409,
      response: { error: 'CLASSI_MANCANTI', details: { tipiSenzaClasse: ['FIR'] } },
    })
  })

  describe('versamento acceso: cio che lo invalida lo spegne nella stessa transazione, con evento', () => {
    const eventiSpegnimento = (tenantId: string) =>
      owner.activityLog.findMany({
        where: { tenantId, action: 'CONSERVAZIONE_VERSAMENTO_ATTIVO_MODIFICATO' },
        orderBy: { createdAt: 'asc' },
      })
    async function accesa() {
      const a = await azienda()
      const v = await pronta(a)
      const acceso = await accendi(a, v.versione)
      expect(acceso.versamentoAttivo).toBe(true)
      return { a, acceso }
    }

    it('togliere un passo di onboarding', async () => {
      const { a, acceso } = await accesa()
      const r = await modifica(a, acceso.versione, {
        tipiAttivi: ['REGISTRO'],
        classiDocumentali: { REGISTRO: 'REG' },
        dataInizio: acceso.dataInizio,
        onboarding: { [PASSI_ONBOARDING_CONSERVAZIONE[0]]: false },
      })
      expect(r.versamentoAttivo).toBe(false)
      expect((await riga(a.tenantId)).versamento_attivo).toBe(false)
      const ev = await eventiSpegnimento(a.tenantId)
      expect(ev).toHaveLength(2)
      expect(ev[1].metadata).toMatchObject({
        precedente: true,
        nuovo: false,
        motivo: 'ONBOARDING_INCOMPLETO',
      })
    })

    it('togliere la data di inizio o la classe di un tipo attivo', async () => {
      const x = await accesa()
      const senzaData = await modifica(x.a, x.acceso.versione, { dataInizio: null })
      expect(senzaData.versamentoAttivo).toBe(false)
      const y = await accesa()
      const senzaClasse = await modifica(y.a, y.acceso.versione, { classiDocumentali: {} })
      expect(senzaClasse.versamentoAttivo).toBe(false)
    })

    it('invalidare la verifica (credenziali sostituite) lascia traccia nell audit', async () => {
      const { a, acceso } = await accesa()
      const r = await modifica(a, acceso.versione, { credenziali: { apiKey: 'altra' } })
      expect(r).toMatchObject({ versamentoAttivo: false, verificataIl: null })
      const ev = await eventiSpegnimento(a.tenantId)
      expect(ev[1].metadata).toMatchObject({ nuovo: false, motivo: 'CONNESSIONE_MODIFICATA' })
    })

    it('una modifica che non tocca i requisiti lo lascia acceso', async () => {
      const { a, acceso } = await accesa()
      const r = await modifica(a, acceso.versione, {
        responsabileNome: 'Mario',
        classiDocumentali: { REGISTRO: 'REG', FIR: 'F' },
        tipiAttivi: ['REGISTRO'],
        dataInizio: acceso.dataInizio,
      })
      expect(r.versamentoAttivo).toBe(true)
    })
  })

  it('verifica fallita su configurazione accesa: spento, con evento', async () => {
    const a = await azienda()
    const v = await pronta(a)
    const acceso = await accendi(a, v.versione)
    const ko = await conVerificaKo(async svc => {
      return nel(a.tenantId, () => svc.verifica(a.tenantId, a.utenteId))
    })
    expect(ko.esito.ok).toBe(false)
    expect(ko.configurazione).toMatchObject({ versamentoAttivo: false, verificataIl: null })
    expect(acceso.versione).toBe(v.versione + 1)
    const ev = await owner.activityLog.findMany({
      where: { tenantId: a.tenantId, action: 'CONSERVAZIONE_VERSAMENTO_ATTIVO_MODIFICATO' },
    })
    expect(ev.map(e => (e.metadata as { motivo?: string }).motivo)).toContain('VERIFICA_FALLITA')
  })

  it('il dettaglio della verifica e troncato e ripulito dalle credenziali', async () => {
    const a = await azienda()
    await crea(a, { credenziali: { apiKey: SEGRETO } })
    const r = await conVerificaKo(
      svc => nel(a.tenantId, () => svc.verifica(a.tenantId, a.utenteId)),
      {
        ok: false,
        dettaglio: `HTTP 401 per ${SEGRETO} ${'x'.repeat(1000)}`,
      }
    )
    expect(r.esito.dettaglio.length).toBeLessThanOrEqual(300)
    expect(r.esito.dettaglio).not.toContain(SEGRETO)
    expect(r.esito.dettaglio).toContain('***')
    expect(r.configurazione.ultimoEsitoVerifica).toBe(r.esito.dettaglio)
    expect(ripulisciDettaglio('abc segreto abc', { k: 'segreto' })).toBe('abc *** abc')
  })

  it('PUT di modifica verso il fake in produzione: 409 e niente scritto', async () => {
    const a = await azienda()
    const v = await crea(a, { conservatore: 'aruba' })
    const prima = process.env.NODE_ENV
    process.env.NODE_ENV = 'production'
    try {
      await expect(modifica(a, v.versione, { conservatore: 'fake' })).rejects.toMatchObject({
        status: 409,
        response: { error: 'CONSERVATORE_NON_DISPONIBILE' },
      })
    } finally {
      process.env.NODE_ENV = prima
    }
    expect((await riga(a.tenantId)).versione).toBe(v.versione)
  })

  it('lock timeout (la configurazione e tenuta FOR SHARE, come fara C5): 409 OPERAZIONE_CONCORRENTE, non 500', async () => {
    const a = await azienda()
    const v = await crea(a)
    let rilascia!: () => void
    const tenuto = new Promise<void>(r => (rilascia = r))
    let bloccata!: () => void
    const pronto = new Promise<void>(r => (bloccata = r))
    const occupante = owner.$transaction(
      async tx => {
        await tx.$queryRawUnsafe(
          `SELECT id FROM configurazioni_conservazione WHERE tenant_id = $1::uuid FOR SHARE`,
          a.tenantId
        )
        bloccata()
        await tenuto
      },
      { timeout: 30_000 }
    )
    await pronto
    try {
      await expect(modifica(a, v.versione, { responsabileNome: 'X' })).rejects.toMatchObject({
        status: 409,
        response: { error: 'OPERAZIONE_CONCORRENTE' },
      })
    } finally {
      rilascia()
      await occupante
    }
    expect((await riga(a.tenantId)).versione).toBe(v.versione)
  }, 40_000)

  it('l onboarding si spunta con data e utente e si toglie; un passo nuovo non cancella i vecchi', async () => {
    const a = await azienda()
    const [p1, p2] = PASSI_ONBOARDING_CONSERVAZIONE
    const v = await crea(a, { onboarding: { [p1]: true } })
    expect(v.onboarding[p1]).toMatchObject({ da: a.utenteId })
    expect(Date.parse(v.onboarding[p1].il)).not.toBeNaN()
    const ilPrimo = v.onboarding[p1].il
    const v2 = await modifica(a, v.versione, { onboarding: { [p1]: true, [p2]: true } })
    expect(Object.keys(v2.onboarding).sort()).toEqual([p1, p2].sort())
    expect(v2.onboarding[p1].il).toBe(ilPrimo)
    const v3 = await modifica(a, v2.versione, { onboarding: { [p1]: false } })
    expect(Object.keys(v3.onboarding)).toEqual([p2])
    const v4 = await modifica(a, v3.versione, { classiDocumentali: { REGISTRO: 'REG' } })
    expect(Object.keys(v4.onboarding)).toEqual([p2])
  })

  it('sostituire le credenziali: audit «sostituite» senza valore, verifica e versamento azzerati', async () => {
    const a = await azienda()
    const pr = await pronta(a)
    const acceso = await nel(a.tenantId, () =>
      service.impostaVersamentoAttivo(a.tenantId, a.utenteId, {
        attivo: true,
        versione: pr.versione,
      })
    )
    expect(acceso.versamentoAttivo).toBe(true)
    const nuova = await modifica(a, acceso.versione, { credenziali: { apiKey: 'nuova-chiave' } })
    expect(nuova).toMatchObject({
      versamentoAttivo: false,
      verificataIl: null,
      ultimoEsitoVerifica: null,
      credenzialiImpostate: true,
    })
    const r = await riga(a.tenantId)
    expect(r).toMatchObject({ versamento_attivo: false, verificata_il: null })
    const audit = await owner.activityLog.findMany({
      where: { tenantId: a.tenantId, action: 'CONSERVAZIONE_CREDENZIALI_SOSTITUITE' },
    })
    expect(audit).toHaveLength(1)
    expect(audit[0].userId).toBe(a.utenteId)
    expect(JSON.stringify(audit[0])).not.toContain('nuova-chiave')
  })

  it('cambiare ambiente, conservatore o archivio azzera la verifica; cambiare le classi no', async () => {
    const a = await azienda()
    const pr = await pronta(a)
    const classi = await modifica(a, pr.versione, { classiDocumentali: { FIR: 'CLASSE-FIR' } })
    expect(classi.verificataIl).not.toBeNull()
    const archivio = await modifica(a, classi.versione, { idArchivio: 'ARCHIVIO-8' })
    expect(archivio.verificataIl).toBeNull()
  })

  it('versione superata: 409 VERSIONE_SUPERATA; due PUT con la stessa versione, ne vince una', async () => {
    const a = await azienda()
    const v = await crea(a)
    await expect(modifica(a, v.versione + 5, {})).rejects.toMatchObject({
      status: 409,
      response: { error: 'VERSIONE_SUPERATA' },
    })
    await expect(crea(a)).rejects.toMatchObject({
      status: 409,
      response: { error: 'VERSIONE_SUPERATA' },
    })
    const esiti = await Promise.allSettled([
      modifica(a, v.versione, { responsabileNome: 'A' }),
      modifica(a, v.versione, { responsabileNome: 'B' }),
    ])
    expect(esiti.filter(e => e.status === 'fulfilled')).toHaveLength(1)
    expect(esiti.filter(e => e.status === 'rejected')).toHaveLength(1)
    expect((await riga(a.tenantId)).versione).toBe(v.versione + 1)
  })

  it('due prime configurazioni insieme: una sola nasce, l altra 409', async () => {
    const a = await azienda()
    const esiti = await Promise.allSettled([crea(a), crea(a)])
    expect(esiti.filter(e => e.status === 'fulfilled')).toHaveLength(1)
    const ko = esiti.find(e => e.status === 'rejected') as PromiseRejectedResult
    expect(ko.reason).toMatchObject({ status: 409 })
  })

  describe('annullamento dei pacchetti DA_VERSARE a un cambio di configurazione (D5)', () => {
    /** Azienda configurata con tre pacchetti in attesa e due che non si possono annullare. */
    async function conPacchetti() {
      const a = await azienda()
      const v = await crea(a, {
        tipiAttivi: ['REGISTRO', 'FIR', 'FATTURA'],
        classiDocumentali: CLASSI,
      })
      const reg = await pacchetto(a.tenantId, 'REGISTRO')
      const fir = await pacchetto(a.tenantId, 'FIR')
      const fat = await pacchetto(a.tenantId, 'FATTURA')
      const inVers = await pacchetto(a.tenantId, 'REGISTRO', 'IN_VERSAMENTO')
      const versato = await pacchetto(a.tenantId, 'FIR', 'VERSATO')
      return { a, v, reg, fir, fat, inVers, versato }
    }
    const eventi = (tenantId: string, pacchettoId: string) =>
      owner.eventoPacchettoConservazione.findMany({ where: { tenantId, pacchettoId } })

    it.each([
      ['ambiente', { ambiente: 'PRODUZIONE' }, 'CAMBIO_AMBIENTE'],
      ['conservatore', { conservatore: 'aruba' }, 'CAMBIO_CONSERVATORE'],
      ['archivio', { idArchivio: 'ARCHIVIO-9' }, 'CAMBIO_ARCHIVIO'],
    ])(
      'cambio di %s: tutti i DA_VERSARE diventano ANNULLATO col motivo, con evento',
      async (_n, cambio, motivo) => {
        const { a, v, reg, fir, fat, inVers, versato } = await conPacchetti()
        const altra = await azienda()
        await crea(altra)
        const dellAltra = await pacchetto(altra.tenantId, 'REGISTRO')

        const r = await modifica(a, v.versione, {
          tipiAttivi: ['REGISTRO', 'FIR', 'FATTURA'],
          ...cambio,
        })
        expect(r.pacchettiAnnullati).toBe(3)
        for (const id of [reg, fir, fat]) {
          expect(await statoDi(id)).toEqual({ stato: 'ANNULLATO', motivoAnnullamento: motivo })
          const ev = await eventi(a.tenantId, id)
          expect(ev).toHaveLength(1)
          expect(ev[0]).toMatchObject({
            tipo: 'ANNULLATO',
            statoDa: 'DA_VERSARE',
            statoA: 'ANNULLATO',
            codice: motivo,
            utenteId: a.utenteId,
          })
        }
        expect((await statoDi(inVers)).stato).toBe('IN_VERSAMENTO')
        expect((await statoDi(versato)).stato).toBe('VERSATO')
        expect(await eventi(a.tenantId, inVers)).toHaveLength(0)
        expect((await statoDi(dellAltra)).stato).toBe('DA_VERSARE')
      }
    )

    it('tipo tolto da tipi_attivi: solo i DA_VERSARE di quel tipo, TIPO_DISATTIVATO', async () => {
      const { a, v, reg, fir, fat } = await conPacchetti()
      const r = await modifica(a, v.versione, { tipiAttivi: ['REGISTRO', 'FATTURA'] })
      expect(r.pacchettiAnnullati).toBe(1)
      expect(await statoDi(fir)).toEqual({
        stato: 'ANNULLATO',
        motivoAnnullamento: 'TIPO_DISATTIVATO',
      })
      expect((await statoDi(reg)).stato).toBe('DA_VERSARE')
      expect((await statoDi(fat)).stato).toBe('DA_VERSARE')
    })

    it('P1: il cambio di ambiente annulla solo i DA_VERSARE dell ambiente di PARTENZA, non quelli del nuovo', async () => {
      const { a, v, reg, fir } = await conPacchetti()
      // Un pacchetto gia' presente nell'ambiente di arrivo (non nasce con la configurazione corrente: lo scrive il proprietario).
      const inProd = await pacchetto(a.tenantId, 'REGISTRO', 'DA_VERSARE', 'PRODUZIONE')
      const r = await modifica(a, v.versione, {
        tipiAttivi: ['REGISTRO', 'FIR', 'FATTURA'],
        ambiente: 'PRODUZIONE',
      })
      expect(r.pacchettiAnnullati).toBe(3)
      expect((await statoDi(reg)).motivoAnnullamento).toBe('CAMBIO_AMBIENTE')
      expect((await statoDi(fir)).motivoAnnullamento).toBe('CAMBIO_AMBIENTE')
      expect((await statoDi(inProd)).stato).toBe('DA_VERSARE')
    })

    it('tipo aggiunto, classi, responsabile, onboarding o credenziali: nessun annullamento', async () => {
      const { a, v, reg, fir, fat } = await conPacchetti()
      const r = await modifica(a, v.versione, {
        tipiAttivi: ['REGISTRO', 'FIR', 'FATTURA'],
        classiDocumentali: { ...CLASSI },
        responsabileNome: 'Mario',
        onboarding: TUTTI_I_PASSI,
        credenziali: { apiKey: 'altra' },
      })
      expect(r.pacchettiAnnullati).toBe(0)
      for (const id of [reg, fir, fat]) expect((await statoDi(id)).stato).toBe('DA_VERSARE')
    })

    it('piu cause insieme: un solo motivo per pacchetto, la precedenza e conservatore, ambiente, archivio, tipo', async () => {
      const { a, v, reg, fir } = await conPacchetti()
      await modifica(a, v.versione, {
        ambiente: 'PRODUZIONE',
        idArchivio: 'ALTRO',
        tipiAttivi: ['REGISTRO', 'FATTURA'],
      })
      expect((await statoDi(reg)).motivoAnnullamento).toBe('CAMBIO_AMBIENTE')
      expect((await statoDi(fir)).motivoAnnullamento).toBe('CAMBIO_AMBIENTE')
      const { a: b, v: vb, fir: firB, reg: regB } = await conPacchetti()
      await modifica(b, vb.versione, { idArchivio: 'ALTRO', tipiAttivi: ['REGISTRO', 'FATTURA'] })
      expect((await statoDi(regB)).motivoAnnullamento).toBe('CAMBIO_ARCHIVIO')
      expect((await statoDi(firB)).motivoAnnullamento).toBe('CAMBIO_ARCHIVIO')
    })

    it('cambio di classe di un tipo: annulla solo i DA_VERSARE di quel tipo, CAMBIO_CLASSE, con evento', async () => {
      const { a, v, reg, fir, fat, inVers } = await conPacchetti()
      const r = await modifica(a, v.versione, {
        tipiAttivi: ['REGISTRO', 'FIR', 'FATTURA'],
        classiDocumentali: { ...CLASSI, FIR: 'CL-FIR-NUOVA' },
      })
      expect(r.pacchettiAnnullati).toBe(1)
      expect(await statoDi(fir)).toEqual({
        stato: 'ANNULLATO',
        motivoAnnullamento: 'CAMBIO_CLASSE',
      })
      expect((await eventi(a.tenantId, fir))[0]).toMatchObject({
        tipo: 'ANNULLATO',
        codice: 'CAMBIO_CLASSE',
        utenteId: a.utenteId,
      })
      for (const id of [reg, fat, inVers]) expect((await statoDi(id)).stato).not.toBe('ANNULLATO')
    })

    it('un PUT con le stesse classi non annulla nulla', async () => {
      const { a, v, reg, fir, fat } = await conPacchetti()
      const r = await modifica(a, v.versione, {
        tipiAttivi: ['REGISTRO', 'FIR', 'FATTURA'],
        classiDocumentali: { FATTURA: 'CL-FAT', REGISTRO: 'CL-REG', FIR: 'CL-FIR' },
        responsabileNome: 'Mario',
      })
      expect(r.pacchettiAnnullati).toBe(0)
      for (const id of [reg, fir, fat]) expect((await statoDi(id)).stato).toBe('DA_VERSARE')
    })

    it('tipo disattivato e classe cambiata insieme: il tipo tolto prende TIPO_DISATTIVATO', async () => {
      const { a, v, fir, reg } = await conPacchetti()
      await modifica(a, v.versione, {
        tipiAttivi: ['REGISTRO', 'FATTURA'],
        classiDocumentali: { ...CLASSI, FIR: 'ALTRA', REGISTRO: 'ALTRA2' },
      })
      expect((await statoDi(fir)).motivoAnnullamento).toBe('TIPO_DISATTIVATO')
      expect((await statoDi(reg)).motivoAnnullamento).toBe('CAMBIO_CLASSE')
    })

    it('stessa transazione: se l audit fallisce non cambia ne la configurazione ne i pacchetti', async () => {
      const { a, v, reg } = await conPacchetti()
      const spia = jest
        .spyOn(service as unknown as { audit: () => Promise<unknown> }, 'audit')
        .mockRejectedValueOnce(new Error('audit rotto'))
      try {
        await expect(modifica(a, v.versione, { ambiente: 'PRODUZIONE' })).rejects.toThrow(
          'audit rotto'
        )
      } finally {
        spia.mockRestore()
      }
      expect((await statoDi(reg)).stato).toBe('DA_VERSARE')
      expect(await eventi(a.tenantId, reg)).toHaveLength(0)
      expect(await riga(a.tenantId)).toMatchObject({ versione: v.versione })
    })

    it('versione superata: nessun pacchetto annullato', async () => {
      const { a, v, reg } = await conPacchetti()
      await expect(modifica(a, v.versione + 3, { ambiente: 'PRODUZIONE' })).rejects.toMatchObject({
        status: 409,
      })
      expect((await statoDi(reg)).stato).toBe('DA_VERSARE')
    })
  })

  describe('isolamento fra aziende (RLS)', () => {
    it('un tenant non legge ne modifica la configurazione di un altro', async () => {
      const a = await azienda()
      const b = await azienda()
      await crea(a)
      await expect(nel(b.tenantId, () => service.leggi(b.tenantId))).rejects.toMatchObject({
        status: 404,
      })
      const viste = await nel(b.tenantId, () =>
        app.$queryRawUnsafe<unknown[]>(`SELECT id FROM configurazioni_conservazione`)
      )
      expect(viste).toHaveLength(0)
      // Il contesto di B non puo operare su A: il servizio rifiuta il tenant diverso dal contesto.
      await expect(nel(b.tenantId, () => service.leggi(a.tenantId))).rejects.toThrow()
      expect(await nel(b.tenantId, () => service.leggiPerVersamento(b.tenantId))).toBeNull()
    })
  })
})
