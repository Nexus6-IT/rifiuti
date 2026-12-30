/** Conferma dei giri contro un Postgres reale, COME `wasteflow_app`: tutto o niente, lock ottimistico. */
import { randomUUID } from 'node:crypto'
import { PrismaClient } from '@prisma/client'
import { ORDINE_GIRO_MASSIMO } from '../../../domain/ritiri/validazione'
import { urlComeRuolo } from '../../../infrastructure/database/client-come-ruolo'

const urlProprietario =
  process.env.DATABASE_URL ??
  'postgresql://wasteflow:wasteflow_ci@127.0.0.1:55438/wasteflow_ci?schema=public'
process.env.DATABASE_URL = urlComeRuolo(
  'wasteflow_app',
  process.env.DB_APP_PASSWORD ?? 'wasteflow_app_dev',
  urlProprietario
)

import {
  PrismaService,
  creaPrismaServiceApplicativo,
} from '../../../infrastructure/persistence/prisma.service'
import { RitiriRepository } from '../../../infrastructure/persistence/ritiri.repository'
import type { PDFService } from '../../../infrastructure/pdf/pdf.service'
import { creaDittaConRuolo } from '../../../test-support/anagrafiche-di-test'
import { cancellaAziendeDiProva } from '../../../test-support/cancella-azienda-di-prova'
import {
  creaAutista,
  creaAziendaGiri,
  creaFirDelRitiro,
  creaMezzo,
  creaRitiro,
  DATA_GIRO,
  giorno,
  type AziendaGiri,
} from '../../../test-support/pianificazione-di-test'
import { GiroService } from '../../campo/giro.service'
import { ModelliStampaService } from '../../modelli-stampa/modelli-stampa.service'
import { RitiroConFirError, RitiroModificatoError } from '../../ritiri/errori-ritiri'
import { ordinaRigheDistinta } from '../../ritiri/stampa/distinta-pdf'
import { StampaRitiriService } from '../../ritiri/stampa-ritiri.service'
import { CaricaInputRepository } from './carica-input.repository'
import { ConfermaGiriService } from './conferma-giri.service'
import { PianificazioneNonValidaError } from './errori-pianificazione'
import { PianificazioneGiriService } from './pianificazione-giri.service'
import type { PropostaGiriVista, RichiestaConferma } from './pianificazione.tipi'

const oggiRoma = () =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Rome' }).format(new Date())

describe('Conferma dei giri — Postgres reale, ruolo wasteflow_app', () => {
  const owner = new PrismaClient({ datasourceUrl: urlProprietario })
  const repo = new CaricaInputRepository()
  let app: PrismaService
  let pianificazione: PianificazioneGiriService
  let conferma: ConfermaGiriService
  const notifica = { notificaGiroModificato: jest.fn() }
  const tenantCreati: string[] = []

  interface Scena {
    a: AziendaGiri
    mezzo: string
    autista: string
  }

  async function scena(): Promise<Scena> {
    const a = await creaAziendaGiri(owner)
    tenantCreati.push(a.t)
    return {
      a,
      mezzo: await creaMezzo(owner, a),
      autista: await creaAutista(owner, a, 'Bianchi'),
    }
  }

  const tappa = (ritiroId: string, versione = 1) => ({ ritiroId, versione })
  const richiesta = (
    s: Scena,
    tappe: Array<{ ritiroId: string; versione: number }>,
    extra: Partial<RichiestaConferma> = {}
  ): RichiestaConferma => ({
    data: DATA_GIRO,
    giri: [{ automezzoId: s.mezzo, autistaId: s.autista, tappe }],
    nonAssegnati: [],
    ...extra,
  })

  /** CER e ordine delle righe della distinta del mezzo, come stampate: ogni ritiro di prova ha un CER suo. */
  async function distinta(
    s: Scena
  ): Promise<Array<{ ordineGiro: number | null; cerCode: string }>> {
    const pdf = { generateDistintaPDF: jest.fn().mockResolvedValue(Buffer.from('')) }
    const stampa = new StampaRitiriService(
      app,
      new RitiriRepository(),
      pdf as unknown as PDFService,
      new ModelliStampaService(app)
    )
    await stampa.distinta(s.a.t, DATA_GIRO, s.mezzo)
    return ordinaRigheDistinta(pdf.generateDistintaPDF.mock.calls[0][0].righe)
  }

  /** Id dei ritiri nel giro che l'autista vede nell'app di campo. */
  async function giroDellAutista(s: Scena): Promise<string[]> {
    await owner.autista.update({ where: { id: s.autista }, data: { userId: s.a.utente } })
    const { ritiri } = await new GiroService(app, new RitiriRepository()).giro(
      s.a.t,
      s.a.utente,
      DATA_GIRO
    )
    return ritiri.map(r => r.id)
  }

  /** Quello che la pagina rimanda dopo una proposta non corretta. */
  const daProposta = (p: PropostaGiriVista): RichiestaConferma => ({
    data: p.data,
    giri: p.giri.map(g => ({
      automezzoId: g.automezzo.id,
      autistaId: g.autista?.id ?? null,
      tappe: g.tappe.map(t => tappa(t.ritiroId, t.versione)),
    })),
    nonAssegnati: p.nonAssegnati.map(n => tappa(n.ritiroId, n.versione)),
  })

  const leggi = (id: string) =>
    owner.ritiro.findUniqueOrThrow({
      where: { id },
      select: {
        automezzoId: true,
        autistaId: true,
        ordineGiro: true,
        pianificazioneOrigine: true,
        versione: true,
      },
    })

  const INTATTO = {
    automezzoId: null,
    autistaId: null,
    ordineGiro: null,
    pianificazioneOrigine: null,
    versione: 1,
  }

  beforeAll(async () => {
    app = creaPrismaServiceApplicativo({ transactionOptions: { timeout: 30000, maxWait: 30000 } })
    await app.onModuleInit()
    pianificazione = new PianificazioneGiriService(app, repo)
    conferma = new ConfermaGiriService(app, repo, notifica)
  })

  beforeEach(() => notifica.notificaGiroModificato.mockReset().mockResolvedValue(undefined))

  afterAll(async () => {
    await owner.fIR.deleteMany({ where: { tenantId: { in: tenantCreati } } })
    await cancellaAziendeDiProva(owner, tenantCreati)
    await owner.$disconnect()
    await app.$disconnect()
  })

  it('scrive mezzo, autista, ordine e origine, con la versione successiva', async () => {
    const s = await scena()
    const r1 = await creaRitiro(owner, s.a)
    const r2 = await creaRitiro(owner, s.a)
    const fuori = await creaRitiro(owner, s.a, {
      automezzoId: s.mezzo,
      autistaId: s.autista,
      ordineGiro: 1,
      pianificazioneOrigine: 'PROPOSTA',
    })
    await expect(
      conferma.conferma(
        s.a.t,
        richiesta(s, [tappa(r2), tappa(r1)], { nonAssegnati: [tappa(fuori)] })
      )
    ).resolves.toEqual({ aggiornati: 3 })
    const scritto = {
      automezzoId: s.mezzo,
      autistaId: s.autista,
      pianificazioneOrigine: 'PROPOSTA',
      versione: 2,
    }
    expect(await leggi(r2)).toEqual({ ...scritto, ordineGiro: 1 })
    expect(await leggi(r1)).toEqual({ ...scritto, ordineGiro: 2 })
    expect(await leggi(fuori)).toEqual({ ...INTATTO, versione: 2 })
  })

  it('un solo ritiro cambiato nel frattempo: 409 e nessuno scritto', async () => {
    const s = await scena()
    const r1 = await creaRitiro(owner, s.a)
    const r2 = await creaRitiro(owner, s.a, { versione: 2 })
    const r3 = await creaRitiro(owner, s.a)
    await expect(
      conferma.conferma(
        s.a.t,
        richiesta(s, [tappa(r1), tappa(r2, 1)], { nonAssegnati: [tappa(r3)] })
      )
    ).rejects.toBeInstanceOf(RitiroModificatoError)
    expect(await leggi(r1)).toEqual(INTATTO)
    expect(await leggi(r2)).toEqual({ ...INTATTO, versione: 2 })
    expect(await leggi(r3)).toEqual(INTATTO)
  })

  it.each([
    ['annullato', { stato: 'ANNULLATO' as const, motivo: 'chiuso' }],
    ['spostato di data', { dataPrevista: giorno('2026-12-22') }],
  ])('ritiro %s: 409, non un errore di validazione', async (_, dati) => {
    const s = await scena()
    const r1 = await creaRitiro(owner, s.a)
    const r2 = await creaRitiro(owner, s.a, { ...dati, versione: 2 })
    await expect(
      conferma.conferma(s.a.t, richiesta(s, [tappa(r1), tappa(r2)]))
    ).rejects.toBeInstanceOf(RitiroModificatoError)
    expect(await leggi(r1)).toEqual(INTATTO)
  })

  it.each(['giri', 'nonAssegnati'])(
    'FIR generato fra proposta e conferma (ritiro in %s): 409 e nessuno scritto',
    async dove => {
      const s = await scena()
      const r1 = await creaRitiro(owner, s.a)
      const r2 = await creaRitiro(owner, s.a)
      const p = await pianificazione.proponi(s.a.t, { data: DATA_GIRO })
      const corpo = daProposta(p)
      if (dove === 'nonAssegnati') {
        corpo.giri[0].tappe = corpo.giri[0].tappe.filter(t => t.ritiroId !== r2)
        corpo.nonAssegnati = [tappa(r2)]
      }
      await creaFirDelRitiro(owner, s.a, r2)
      await expect(conferma.conferma(s.a.t, corpo)).rejects.toBeInstanceOf(RitiroConFirError)
      expect(await leggi(r1)).toEqual(INTATTO)
      expect(await leggi(r2)).toEqual(INTATTO)
    }
  )

  it('un FIR che c’era già alla proposta non impedisce la conferma: quel ritiro resta com’è', async () => {
    const s = await scena()
    const conFir = await creaRitiro(owner, s.a, {
      automezzoId: s.mezzo,
      autistaId: s.autista,
      ordineGiro: 7,
      pianificazioneOrigine: 'PROPOSTA',
      versione: 3,
    })
    await creaFirDelRitiro(owner, s.a, conFir)
    const senzaMezzo = await creaRitiro(owner, s.a)
    await creaFirDelRitiro(owner, s.a, senzaMezzo)
    const libero = await creaRitiro(owner, s.a)
    const p = await pianificazione.proponi(s.a.t, { data: DATA_GIRO })
    expect(p.giri[0].tappe).toHaveLength(2)
    expect(p.nonAssegnati.map(n => n.ritiroId)).toEqual([senzaMezzo])
    const primaFir = await leggi(conFir)

    await expect(conferma.conferma(s.a.t, daProposta(p))).resolves.toEqual({ aggiornati: 1 })
    expect(await leggi(conFir)).toEqual(primaFir)
    expect(await leggi(senzaMezzo)).toEqual(INTATTO)
    expect(await leggi(libero)).toMatchObject({ automezzoId: s.mezzo, versione: 2 })
  })

  it('FIR annullato fra il controllo e il ricarico dei dati: 409, non azzerato', async () => {
    const s = await scena()
    const r = await creaRitiro(owner, s.a, { ordineGiro: 4 })
    const fir = await creaFirDelRitiro(owner, s.a, r)
    class RepoConCorsa extends CaricaInputRepository {
      override async carica(...args: Parameters<CaricaInputRepository['carica']>) {
        await owner.fIR.update({ where: { id: fir }, data: { status: 'CANCELLED' } })
        return super.carica(...args)
      }
    }
    await expect(
      new ConfermaGiriService(app, new RepoConCorsa()).conferma(
        s.a.t,
        richiesta(s, [], { nonAssegnati: [tappa(r, 0)] })
      )
    ).rejects.toBeInstanceOf(RitiroModificatoError)
    expect(await leggi(r)).toEqual({ ...INTATTO, ordineGiro: 4 })
  })

  it('un ritiro nuovo del giorno, assente dai giri inviati: 409 che lo dice, nulla scritto', async () => {
    const s = await scena()
    const r = await creaRitiro(owner, s.a)
    await creaRitiro(owner, s.a)
    const errore = await conferma.conferma(s.a.t, richiesta(s, [tappa(r)])).catch(e => e)
    expect(errore).toBeInstanceOf(RitiroModificatoError)
    expect(errore.message).toContain('ci sono ritiri nuovi')
    expect(await leggi(r)).toEqual(INTATTO)
  })

  describe('ritiri fermi senza ordine o senza autista', () => {
    it('MANUALE con il solo mezzo: prende ordine e autista confermati e resta MANUALE', async () => {
      const s = await scena()
      const m = await creaRitiro(owner, s.a, {
        cerCode: '15 01 01',
        automezzoId: s.mezzo,
        pianificazioneOrigine: 'MANUALE',
      })
      const r = await creaRitiro(owner, s.a, { cerCode: '15 01 02' })
      await expect(conferma.conferma(s.a.t, richiesta(s, [tappa(r), tappa(m)]))).resolves.toEqual({
        aggiornati: 2,
      })
      expect(await leggi(m)).toEqual({
        automezzoId: s.mezzo,
        autistaId: s.autista,
        ordineGiro: 2,
        pianificazioneOrigine: 'MANUALE',
        versione: 2,
      })
      expect((await distinta(s)).map(x => x.cerCode)).toEqual(['15 01 02', '15 01 01'])
      expect(await giroDellAutista(s)).toEqual([r, m])
    })

    it("giro di soli MANUALE: l'autista scelto dall'ufficio si salva dove manca", async () => {
      const s = await scena()
      const mano = { automezzoId: s.mezzo, pianificazioneOrigine: 'MANUALE' as const }
      const altro = await creaAutista(owner, s.a, 'Altro')
      const m1 = await creaRitiro(owner, s.a, { ...mano, ordineGiro: 1 })
      const m2 = await creaRitiro(owner, s.a, mano)
      const suo = await creaRitiro(owner, s.a, { ...mano, autistaId: altro, ordineGiro: 3 })
      await expect(
        conferma.conferma(s.a.t, richiesta(s, [tappa(m1), tappa(m2), tappa(suo)]))
      ).resolves.toEqual({ aggiornati: 2 })
      const atteso = { ...mano, autistaId: s.autista, versione: 2 }
      expect(await leggi(m1)).toEqual({ ...atteso, ordineGiro: 1 })
      expect(await leggi(m2)).toEqual({ ...atteso, ordineGiro: 2 })
      expect(await leggi(suo)).toEqual({ ...mano, autistaId: altro, ordineGiro: 3, versione: 1 })
      expect(await giroDellAutista(s)).toEqual([m1, m2])
    })

    it('giro di soli MANUALE senza autista: ammesso, si salva solo la posizione', async () => {
      const s = await scena()
      const mano = { automezzoId: s.mezzo, pianificazioneOrigine: 'MANUALE' as const }
      const m = await creaRitiro(owner, s.a, mano)
      const corpo = richiesta(s, [tappa(m)])
      corpo.giri[0].autistaId = null
      await expect(conferma.conferma(s.a.t, corpo)).resolves.toEqual({ aggiornati: 1 })
      expect(await leggi(m)).toEqual({ ...mano, autistaId: null, ordineGiro: 1, versione: 2 })
    })

    it("i valori scelti a mano restano; gli altri si numerano intorno e la distinta è l'anteprima", async () => {
      const s = await scena()
      const altro = await creaAutista(owner, s.a, 'Altro')
      const mano = { automezzoId: s.mezzo, pianificazioneOrigine: 'MANUALE' as const }
      const terzo = await creaRitiro(owner, s.a, { ...mano, cerCode: '15 01 01', ordineGiro: 3 })
      const suo = await creaRitiro(owner, s.a, { ...mano, cerCode: '15 01 02', autistaId: altro })
      const libero = await creaRitiro(owner, s.a, { cerCode: '15 01 03' })
      // `libero` è al secondo posto, ma «2» verrebbe prima del 3 fermo in testa.
      await conferma.conferma(s.a.t, richiesta(s, [tappa(terzo), tappa(libero), tappa(suo)]))
      expect(await leggi(terzo)).toMatchObject({ ordineGiro: 3, autistaId: s.autista })
      expect(await leggi(suo)).toMatchObject({ ordineGiro: 5, autistaId: altro })
      expect((await distinta(s)).map(x => [x.ordineGiro, x.cerCode])).toEqual([
        [3, '15 01 01'],
        [4, '15 01 03'],
        [5, '15 01 02'],
      ])
    })

    it('una tappa prima di un ritiro fermo al primo posto: rifiutata, nulla scritto', async () => {
      const s = await scena()
      const primo = await creaRitiro(owner, s.a, {
        automezzoId: s.mezzo,
        ordineGiro: 1,
        pianificazioneOrigine: 'MANUALE',
      })
      const r = await creaRitiro(owner, s.a)
      const errore = await conferma
        .conferma(s.a.t, richiesta(s, [tappa(r), tappa(primo)]))
        .catch(e => e)
      expect(errore).toBeInstanceOf(PianificazioneNonValidaError)
      expect(errore.message).toContain('Officina Alfa')
      expect(await leggi(r)).toEqual(INTATTO)
    })

    it('FIR senza ordine né autista: avviso in anteprima, mai scritto, in fondo alla distinta', async () => {
      const s = await scena()
      const conFir = await creaRitiro(owner, s.a, { cerCode: '15 01 01', automezzoId: s.mezzo })
      await creaFirDelRitiro(owner, s.a, conFir)
      const r = await creaRitiro(owner, s.a, { cerCode: '15 01 02' })
      const p = await pianificazione.proponi(s.a.t, { data: DATA_GIRO })
      const tappe = new Map(p.giri[0].tappe.map(t => [t.ritiroId, t.avvisi]))
      expect(tappe.get(conFir)).toEqual(['FIR_SENZA_ORDINE_O_AUTISTA'])
      expect(tappe.get(r)).toEqual([])
      const prima = await leggi(conFir)
      await expect(conferma.conferma(s.a.t, daProposta(p))).resolves.toEqual({ aggiornati: 1 })
      expect(await leggi(conFir)).toEqual(prima)
      expect((await distinta(s)).map(x => x.cerCode)).toEqual(['15 01 02', '15 01 01'])
      expect(await giroDellAutista(s)).toEqual([r])
    })

    it('ritiro fermo inviato su un mezzo che non è il suo: 409, nulla scritto', async () => {
      const s = await scena()
      const m = await creaRitiro(owner, s.a, {
        automezzoId: await creaMezzo(owner, s.a),
        pianificazioneOrigine: 'MANUALE',
      })
      const prima = await leggi(m)
      await expect(conferma.conferma(s.a.t, richiesta(s, [tappa(m)]))).rejects.toBeInstanceOf(
        RitiroModificatoError
      )
      expect(await leggi(m)).toEqual(prima)
    })

    it("avvisa l'autista che riceve il ritiro fermo", async () => {
      const s = await scena()
      const m = await creaRitiro(owner, s.a, {
        dataPrevista: giorno(oggiRoma()),
        automezzoId: s.mezzo,
        ordineGiro: 1,
        pianificazioneOrigine: 'MANUALE',
      })
      await conferma.conferma(s.a.t, richiesta(s, [tappa(m)], { data: oggiRoma() }))
      await new Promise(res => setImmediate(res))
      expect(notifica.notificaGiroModificato).toHaveBeenCalledWith(s.a.t, [s.autista])
    })
  })

  it('due giri tutti FIR con lo stesso autista non impediscono di confermare un ritiro libero', async () => {
    const s = await scena()
    const m2 = await creaMezzo(owner, s.a)
    await creaMezzo(owner, s.a)
    const altro = await creaAutista(owner, s.a, 'Rossi')
    for (const automezzoId of [s.mezzo, m2]) {
      const r = await creaRitiro(owner, s.a, { automezzoId, autistaId: s.autista })
      await creaFirDelRitiro(owner, s.a, r)
    }
    const libero = await creaRitiro(owner, s.a)
    const p = await pianificazione.proponi(s.a.t, { data: DATA_GIRO })
    expect(p.errori).toEqual([])
    await expect(conferma.conferma(s.a.t, daProposta(p))).resolves.toEqual({ aggiornati: 1 })
    expect(await leggi(libero)).toMatchObject({ autistaId: altro, ordineGiro: 1, versione: 2 })
  })

  it('FIR annullato dopo la proposta: 409, la proposta lo dava per fermo', async () => {
    const s = await scena()
    const r = await creaRitiro(owner, s.a)
    const fir = await creaFirDelRitiro(owner, s.a, r)
    const p = await pianificazione.proponi(s.a.t, { data: DATA_GIRO })
    await owner.fIR.update({ where: { id: fir }, data: { status: 'CANCELLED' } })
    await expect(conferma.conferma(s.a.t, daProposta(p))).rejects.toBeInstanceOf(
      RitiroModificatoError
    )
  })

  it('ADR su mezzo non ADR: rifiutata con messaggio leggibile, nulla scritto', async () => {
    const s = await scena()
    const r1 = await creaRitiro(owner, s.a)
    const adr = await creaRitiro(owner, s.a, { cerCode: '16 06 01*' })
    const errore = await conferma
      .conferma(s.a.t, richiesta(s, [tappa(r1), tappa(adr)]))
      .catch(e => e)
    expect(errore).toBeInstanceOf(PianificazioneNonValidaError)
    expect(errore.messaggi).toHaveLength(2)
    expect(errore.message).toContain('Officina Alfa')
    expect(errore.message).toContain('ADR')
    for (const id of [adr, s.mezzo, s.autista]) expect(errore.message).not.toContain(id)
    expect(await leggi(r1)).toEqual(INTATTO)
    expect(await leggi(adr)).toEqual(INTATTO)
  })

  it('MANUALE non sbloccato: intatto fra i non assegnati e dentro un giro', async () => {
    const s = await scena()
    const manuale = {
      automezzoId: s.mezzo,
      autistaId: s.autista,
      ordineGiro: 5,
      pianificazioneOrigine: 'MANUALE' as const,
    }
    const nelGiro = await creaRitiro(owner, s.a, manuale)
    const fuori = await creaRitiro(owner, s.a, manuale)
    const libero = await creaRitiro(owner, s.a)
    await expect(
      conferma.conferma(
        s.a.t,
        richiesta(s, [tappa(nelGiro), tappa(libero)], { nonAssegnati: [tappa(fuori)] })
      )
    ).resolves.toEqual({ aggiornati: 1 })
    expect(await leggi(nelGiro)).toEqual({ ...manuale, versione: 1 })
    expect(await leggi(fuori)).toEqual({ ...manuale, versione: 1 })
    // Dopo il 5 scelto a mano: con 2 la distinta lo metterebbe prima.
    expect(await leggi(libero)).toMatchObject({ ordineGiro: 6, versione: 2 })
  })

  it.each(['assegnabile', 'non assegnabile'])(
    'assegnato prima della pianificazione (origine vuota), %s: identico dopo proposta e conferma',
    async caso => {
      const s = await scena()
      const produttore = await creaDittaConRuolo(owner, s.a.t, 'PRODUTTORE')
      const vecchio = await creaRitiro(owner, s.a, {
        automezzoId: s.mezzo,
        autistaId: await creaAutista(owner, s.a, 'Rossi'),
        ordineGiro: 5,
        // Senza coordinate un ritiro libero non è assegnabile.
        ...(caso === 'non assegnabile' && {
          produttoreId: produttore.ruoloId,
          produttoreSedeId: produttore.sedeId,
        }),
      })
      const libero = await creaRitiro(owner, s.a)
      const prima = await owner.ritiro.findUniqueOrThrow({ where: { id: vecchio } })
      const p = await pianificazione.proponi(s.a.t, { data: DATA_GIRO })
      const [dentro, fuori] = [p.giri.flatMap(g => g.tappe), p.nonAssegnati].map(elenco =>
        elenco.filter(r => r.ritiroId === vecchio).map(r => r.motivoBlocco)
      )
      expect([dentro, fuori]).toEqual(
        caso === 'assegnabile' ? [['MANUALE'], []] : [[], ['MANUALE']]
      )
      await conferma.conferma(s.a.t, daProposta(p))
      expect(await owner.ritiro.findUniqueOrThrow({ where: { id: vecchio } })).toEqual(prima)
      expect(await leggi(libero)).toMatchObject({ pianificazioneOrigine: 'PROPOSTA', versione: 2 })

      // Anche mandato fra i non assegnati: sotto lock vale la stessa regola.
      await conferma.conferma(s.a.t, {
        data: DATA_GIRO,
        giri: [],
        nonAssegnati: [tappa(vecchio), tappa(libero, 2)],
      })
      expect(await owner.ritiro.findUniqueOrThrow({ where: { id: vecchio } })).toEqual(prima)
    }
  )

  it('MANUALE sbloccato: azzerato fra i non assegnati, riscritto dentro un giro', async () => {
    const s = await scena()
    const manuale = {
      automezzoId: s.mezzo,
      autistaId: s.autista,
      ordineGiro: 5,
      pianificazioneOrigine: 'MANUALE' as const,
    }
    const nelGiro = await creaRitiro(owner, s.a, manuale)
    const fuori = await creaRitiro(owner, s.a, manuale)
    await conferma.conferma(
      s.a.t,
      richiesta(s, [tappa(nelGiro)], { nonAssegnati: [tappa(fuori)], sbloccati: [nelGiro, fuori] })
    )
    expect(await leggi(nelGiro)).toEqual({
      ...manuale,
      ordineGiro: 1,
      pianificazioneOrigine: 'PROPOSTA',
      versione: 2,
    })
    expect(await leggi(fuori)).toEqual({ ...INTATTO, versione: 2 })
  })

  it("mezzo, autista e ritiro di un'altra azienda: rifiutati, nulla scritto", async () => {
    const s = await scena()
    const b = await scena()
    const mio = await creaRitiro(owner, s.a)
    const altrui = await creaRitiro(owner, b.a)
    const nonValida = async (r: RichiestaConferma) =>
      expect(conferma.conferma(s.a.t, r)).rejects.toBeInstanceOf(PianificazioneNonValidaError)
    await nonValida(richiesta({ ...s, mezzo: b.mezzo }, [tappa(mio)]))
    await nonValida(richiesta({ ...s, autista: b.autista }, [tappa(mio)]))
    await nonValida(richiesta(s, [tappa(mio), tappa(altrui)]))
    await nonValida(richiesta(s, [tappa(mio)], { nonAssegnati: [tappa(altrui)] }))
    await nonValida(richiesta(s, [tappa(mio)], { nonAssegnati: [tappa(randomUUID())] }))
    expect(await leggi(mio)).toEqual(INTATTO)
    expect(await leggi(altrui)).toEqual(INTATTO)
  })

  it('ritiro di un trasportatore terzo fra i non assegnati: rifiutato e non azzerato', async () => {
    const s = await scena()
    const terzo = await creaDittaConRuolo(owner, s.a.t, 'TRASPORTATORE')
    const r = await creaRitiro(owner, s.a, { trasportatoreId: terzo.ruoloId, ordineGiro: 2 })
    await expect(
      conferma.conferma(s.a.t, richiesta(s, [], { nonAssegnati: [tappa(r)] }))
    ).rejects.toBeInstanceOf(PianificazioneNonValidaError)
    expect(await leggi(r)).toEqual({ ...INTATTO, ordineGiro: 2 })
  })

  it('stesso ritiro in un giro e fra i non assegnati, o senza coordinate in un giro: rifiutati', async () => {
    const s = await scena()
    const r = await creaRitiro(owner, s.a)
    const senza = await creaDittaConRuolo(owner, s.a.t, 'PRODUTTORE')
    const senzaPunto = await creaRitiro(owner, s.a, {
      produttoreId: senza.ruoloId,
      produttoreSedeId: senza.sedeId,
    })
    for (const corpo of [
      richiesta(s, [tappa(r)], { nonAssegnati: [tappa(r), tappa(senzaPunto)] }),
      richiesta(s, [], { nonAssegnati: [tappa(r), tappa(r), tappa(senzaPunto)] }),
      richiesta(s, [tappa(r), tappa(senzaPunto)]),
    ]) {
      await expect(conferma.conferma(s.a.t, corpo)).rejects.toBeInstanceOf(
        PianificazioneNonValidaError
      )
    }
    expect(await leggi(r)).toEqual(INTATTO)
    expect(await leggi(senzaPunto)).toEqual(INTATTO)
  })

  it('due conferme insieme sugli stessi ritiri, in ordine opposto: una passa, una 409', async () => {
    const s = await scena()
    const ritiri = await Promise.all(Array.from({ length: 6 }, () => creaRitiro(owner, s.a)))
    const esiti = await Promise.allSettled([
      conferma.conferma(
        s.a.t,
        richiesta(
          s,
          ritiri.map(r => tappa(r))
        )
      ),
      conferma.conferma(
        s.a.t,
        richiesta(
          s,
          [...ritiri].reverse().map(r => tappa(r))
        )
      ),
    ])
    expect(esiti.map(e => e.status).sort()).toEqual(['fulfilled', 'rejected'])
    const persa = esiti.find(e => e.status === 'rejected') as PromiseRejectedResult
    expect(persa.reason).toBeInstanceOf(RitiroModificatoError)
    for (const r of ritiri) expect((await leggi(r)).versione).toBe(2)
  })

  it('un FIR in corso di scrittura: la conferma aspetta e poi risponde 409', async () => {
    const s = await scena()
    const r = await creaRitiro(owner, s.a)
    let lancio: Promise<unknown> | undefined
    await owner.$transaction(
      async tx => {
        await creaFirDelRitiro(tx as unknown as PrismaClient, s.a, r)
        lancio = conferma.conferma(s.a.t, richiesta(s, [tappa(r)])).catch(e => e)
        for (let i = 0; i < 300; i++) {
          const [q] = await owner.$queryRawUnsafe<{ n: number }[]>(
            `SELECT count(*)::int AS n FROM pg_stat_activity
              WHERE datname = current_database() AND wait_event_type = 'Lock'
                AND query ILIKE '%FROM ritiri%FOR UPDATE%'`
          )
          if (q.n > 0) return
          await new Promise(res => setTimeout(res, 50))
        }
        throw new Error('la conferma non è mai rimasta in attesa')
      },
      { timeout: 30000, maxWait: 30000 }
    )
    expect(await lancio).toBeInstanceOf(RitiroConFirError)
    expect(await leggi(r)).toEqual(INTATTO)
  })

  it('dopo la conferma la distinta riporta l’ordine confermato', async () => {
    const s = await scena()
    const r1 = await creaRitiro(owner, s.a, { cerCode: '15 01 01' })
    const r2 = await creaRitiro(owner, s.a, { cerCode: '15 01 02' })
    const r3 = await creaRitiro(owner, s.a, { cerCode: '15 01 03' })
    await conferma.conferma(s.a.t, richiesta(s, [tappa(r3), tappa(r1), tappa(r2)]))
    expect((await distinta(s)).map(r => [r.ordineGiro, r.cerCode])).toEqual([
      [1, '15 01 03'],
      [2, '15 01 01'],
      [3, '15 01 02'],
    ])
  })

  it('la distinta segue i numeri confermati anche con fasce diverse', async () => {
    const s = await scena()
    const mattina = await creaRitiro(owner, s.a, { cerCode: '15 01 01', fascia: 'MATTINA' })
    const senza = await creaRitiro(owner, s.a, { cerCode: '15 01 02' })
    const pomeriggio = await creaRitiro(owner, s.a, { cerCode: '15 01 03', fascia: 'POMERIGGIO' })
    await conferma.conferma(s.a.t, richiesta(s, [tappa(mattina), tappa(senza), tappa(pomeriggio)]))
    expect((await distinta(s)).map(r => [r.ordineGiro, r.cerCode])).toEqual([
      [1, '15 01 01'],
      [2, '15 01 02'],
      [3, '15 01 03'],
    ])
  })

  it('nessun numero libero dopo un ritiro fermo: rifiutata con un messaggio, nulla scritto', async () => {
    const s = await scena()
    const fermo = await creaRitiro(owner, s.a, {
      automezzoId: s.mezzo,
      ordineGiro: ORDINE_GIRO_MASSIMO,
      pianificazioneOrigine: 'MANUALE',
    })
    const r = await creaRitiro(owner, s.a)
    const errore = await conferma
      .conferma(s.a.t, richiesta(s, [tappa(fermo), tappa(r)]))
      .catch(e => e)
    expect(errore).toBeInstanceOf(PianificazioneNonValidaError)
    expect(errore.message).toContain('Officina Alfa')
    expect(await leggi(r)).toEqual(INTATTO)
  })

  describe('avviso push', () => {
    it('oggi: autisti vecchi e nuovi dei soli ritiri cambiati, una volta', async () => {
      const s = await scena()
      const vecchio = await creaAutista(owner, s.a, 'Vecchio')
      const fermo = await creaAutista(owner, s.a, 'Fermo')
      const m2 = await creaMezzo(owner, s.a)
      const oggi = { dataPrevista: giorno(oggiRoma()) }
      const spostato = await creaRitiro(owner, s.a, {
        ...oggi,
        autistaId: vecchio,
        pianificazioneOrigine: 'PROPOSTA',
      })
      const nuovo = await creaRitiro(owner, s.a, oggi)
      const uguale = await creaRitiro(owner, s.a, {
        ...oggi,
        automezzoId: m2,
        autistaId: fermo,
        ordineGiro: 1,
        pianificazioneOrigine: 'PROPOSTA',
      })
      const corpo = richiesta(s, [tappa(spostato), tappa(nuovo)], { data: oggiRoma() })
      corpo.giri.push({ automezzoId: m2, autistaId: fermo, tappe: [tappa(uguale)] })
      // Un avviso guasto non fa fallire la conferma.
      notifica.notificaGiroModificato.mockRejectedValue(new Error('push guasto'))
      await expect(conferma.conferma(s.a.t, corpo)).resolves.toEqual({ aggiornati: 3 })
      await new Promise(res => setImmediate(res))
      expect(notifica.notificaGiroModificato).toHaveBeenCalledTimes(1)
      const [tenant, autisti] = notifica.notificaGiroModificato.mock.calls[0]
      expect(tenant).toBe(s.a.t)
      expect([...autisti].sort()).toEqual([vecchio, s.autista].sort())
    })

    it('fuori dalla finestra del giro, o conferma rifiutata: nessun avviso', async () => {
      const s = await scena()
      const lontano = '2030-01-15'
      const r = await creaRitiro(owner, s.a, { dataPrevista: giorno(lontano) })
      await conferma.conferma(s.a.t, richiesta(s, [tappa(r)], { data: lontano }))
      const oggi = await creaRitiro(owner, s.a, { dataPrevista: giorno(oggiRoma()), versione: 2 })
      await expect(
        conferma.conferma(s.a.t, richiesta(s, [tappa(oggi, 1)], { data: oggiRoma() }))
      ).rejects.toBeInstanceOf(RitiroModificatoError)
      await new Promise(res => setImmediate(res))
      expect(notifica.notificaGiroModificato).not.toHaveBeenCalled()
    })
  })
})
