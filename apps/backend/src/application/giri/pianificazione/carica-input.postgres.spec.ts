/** Caricamento dei dati della pianificazione contro un Postgres reale, COME `wasteflow_app`. */
import { PrismaClient } from '@prisma/client'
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
import {
  creaDittaConRuolo,
  partitaIvaUnica,
  type DatiDittaDiTest,
} from '../../../test-support/anagrafiche-di-test'
import { cancellaAziendeDiProva } from '../../../test-support/cancella-azienda-di-prova'
import {
  creaAutista,
  creaAziendaGiri,
  creaFirDelRitiro,
  creaMezzo,
  creaRitiro,
  DATA_GIRO,
  giorno,
  mettiPunto,
  type AziendaGiri,
} from '../../../test-support/pianificazione-di-test'
import { nelContestoTenant } from '../../pese/nel-contesto-tenant'
import { CaricaInputRepository } from './carica-input.repository'
import { PianificazioneGiriService } from './pianificazione-giri.service'
import type { RichiestaProposta } from './pianificazione.tipi'

const COMUNE = { code: '997101', name: "Citta' di Prova", provinciaSigla: 'ZZ' }

describe('Pianificazione dei giri, dati di partenza — Postgres reale, ruolo wasteflow_app', () => {
  const owner = new PrismaClient({ datasourceUrl: urlProprietario })
  const repo = new CaricaInputRepository()
  let app: PrismaService
  let servizio: PianificazioneGiriService
  const tenantCreati: string[] = []

  async function azienda(produttore?: DatiDittaDiTest): Promise<AziendaGiri> {
    const a = await creaAziendaGiri(owner, produttore)
    tenantCreati.push(a.t)
    return a
  }

  const carica = (a: AziendaGiri, scelte: Partial<RichiestaProposta> = {}) =>
    nelContestoTenant(a.t, () =>
      app.$transaction(tx => repo.carica(tx, a.t, { data: DATA_GIRO, ...scelte }))
    )

  beforeAll(async () => {
    await owner.istatComune.upsert({ where: { code: COMUNE.code }, create: COMUNE, update: COMUNE })
    app = creaPrismaServiceApplicativo({ transactionOptions: { timeout: 30000, maxWait: 30000 } })
    await app.onModuleInit()
    servizio = new PianificazioneGiriService(app, repo)
    const [r] = await app.$queryRaw<{ u: string }[]>`SELECT current_user AS u`
    expect(r.u).toBe('wasteflow_app')
  })

  afterAll(async () => {
    await cancellaAziendeDiProva(owner, tenantCreati)
    await owner.$disconnect()
    await app.$disconnect()
  })

  it('solo i ritiri PROGRAMMATI del giorno, con punto, chili e ADR', async () => {
    const a = await azienda()
    const r = await creaRitiro(owner, a, {
      cerCode: '16 06 01*',
      quantitaPresunta: 1.5,
      unita: 'T',
      fascia: 'MATTINA',
    })
    await creaRitiro(owner, a, { dataPrevista: giorno('2026-12-21') })
    await creaRitiro(owner, a, { stato: 'ANNULLATO', motivo: 'chiuso' })
    const { input } = await carica(a)
    expect(input.ritiri).toEqual([
      {
        id: r,
        creatoIl: expect.any(String),
        trasportatoreId: a.principale.ruoloId,
        punto: { lat: 41.95, lon: 12.55 },
        kg: 1500,
        adr: true,
        fascia: 'MATTINA',
        zonaId: null,
        fuoriGiornoZona: false,
        blocco: null,
      },
    ])
    expect(input.trasportatori).toEqual([
      { id: a.principale.ruoloId, deposito: { lat: 41.9, lon: 12.5 } },
    ])
  })

  it('ritiro di un trasportatore terzo: elencato a parte, non nel dominio', async () => {
    const a = await azienda()
    const terzo = await creaDittaConRuolo(owner, a.t, 'TRASPORTATORE', { ragioneSociale: 'Terzi' })
    const r = await creaRitiro(owner, a, { trasportatoreId: terzo.ruoloId })
    const suo = await creaRitiro(owner, a)
    const { input, ritiriTerzi } = await carica(a)
    expect(input.ritiri.map(x => x.id)).toEqual([suo])
    expect(ritiriTerzi).toEqual([
      { ritiroId: r, trasportatore: 'Terzi', produttore: 'Officina Alfa', comune: 'Roma' },
    ])
  })

  it('mezzi e autisti senza trasportatore sono del principale; quelli non attivi restano fuori', async () => {
    const a = await azienda()
    const altro = await creaDittaConRuolo(owner, a.t, 'TRASPORTATORE')
    const m1 = await creaMezzo(owner, a, { targa: 'AA001AA', adr: true })
    const m2 = await creaMezzo(owner, a, {
      targa: 'AA002AA',
      trasportatoreId: altro.ruoloId,
      portataKg: null,
    })
    await creaMezzo(owner, a, { attivo: false })
    const a1 = await creaAutista(owner, a, 'Bianchi')
    const a2 = await creaAutista(owner, a, 'Rossi', { trasportatoreId: altro.ruoloId })
    await creaAutista(owner, a, 'Verdi', { attivo: false })
    const { input } = await carica(a)
    expect(input.mezzi).toEqual([
      {
        id: m1,
        targa: 'AA001AA',
        trasportatoreId: a.principale.ruoloId,
        portataKg: 1000,
        adr: true,
        zonePreferite: [],
      },
      {
        id: m2,
        targa: 'AA002AA',
        trasportatoreId: altro.ruoloId,
        portataKg: null,
        adr: false,
        zonePreferite: [],
      },
    ])
    expect(input.autisti.map(x => [x.id, x.etichetta, x.trasportatoreId])).toEqual([
      [a1, 'Bianchi Prova', a.principale.ruoloId],
      [a2, 'Rossi Prova', altro.ruoloId],
    ])
  })

  it('patente e ADR alla data del giro; gli autisti esclusi non ci sono', async () => {
    const a = await azienda()
    await creaAutista(owner, a, 'A scaduta', { patenteScadenza: giorno('2026-12-19') })
    const stessoGiorno = await creaAutista(owner, a, 'B oggi', {
      patenteScadenza: giorno(DATA_GIRO),
      adrScadenza: giorno(DATA_GIRO),
    })
    const adr = await creaAutista(owner, a, 'C adr', { adrScadenza: giorno('2026-12-21') })
    const escluso = await creaAutista(owner, a, 'D escluso')
    const { input } = await carica(a, { autistiEsclusi: [escluso] })
    expect(input.autisti.map(x => [x.id, x.adrValido])).toEqual([
      [stessoGiorno, false],
      [adr, true],
    ])
  })

  it('blocco MANUALE, tolto da sbloccati; il FIR attivo non si sblocca, quello annullato non conta', async () => {
    const a = await azienda()
    const m = await creaMezzo(owner, a)
    const au = await creaAutista(owner, a, 'Bianchi')
    const manuale = await creaRitiro(owner, a, {
      automezzoId: m,
      autistaId: au,
      ordineGiro: 3,
      pianificazioneOrigine: 'MANUALE',
    })
    const conFir = await creaRitiro(owner, a, {
      automezzoId: m,
      pianificazioneOrigine: 'MANUALE',
    })
    await creaFirDelRitiro(owner, a, conFir)
    const annullato = await creaRitiro(owner, a, {
      automezzoId: m,
      pianificazioneOrigine: 'PROPOSTA',
    })
    await creaFirDelRitiro(owner, a, annullato, 'CANCELLED')
    const blocchi = async (scelte: Partial<RichiestaProposta>) =>
      new Map((await carica(a, scelte)).input.ritiri.map(r => [r.id, r.blocco]))

    const prima = await blocchi({})
    expect(prima.get(manuale)).toEqual({
      motivo: 'MANUALE',
      automezzoId: m,
      autistaId: au,
      ordineGiro: 3,
    })
    expect(prima.get(conFir)).toMatchObject({ motivo: 'FIR', automezzoId: m, autistaId: null })
    expect(prima.get(annullato)).toBeNull()

    const dopo = await blocchi({ sbloccati: [manuale, conFir] })
    expect(dopo.get(manuale)).toBeNull()
    expect(dopo.get(conFir)).toMatchObject({ motivo: 'FIR' })
  })

  it('zona dal comune normalizzato e dalla provincia; domenica fuori dai giorni', async () => {
    const a = await azienda({ comune: 'CITTÀ  DI PROVA', provincia: 'zz' })
    const altraProvincia = await creaDittaConRuolo(owner, a.t, 'PRODUTTORE', {
      comune: 'Città di Prova',
      provincia: 'RM',
    })
    const m = await creaMezzo(owner, a)
    const zona = (
      await owner.zonaGiro.create({ data: { tenantId: a.t, nome: 'Lunedì', giorniSettimana: 1 } })
    ).id
    await owner.zonaGiroComune.create({
      data: { tenantId: a.t, zonaId: zona, codiceIstat: COMUNE.code },
    })
    await owner.zonaGiroAutomezzo.create({
      data: { tenantId: a.t, zonaId: zona, automezzoId: m },
    })
    const dentro = await creaRitiro(owner, a)
    const fuori = await creaRitiro(owner, a, {
      produttoreId: altraProvincia.ruoloId,
      produttoreSedeId: altraProvincia.sedeId,
    })
    const { input } = await carica(a)
    const perId = new Map(input.ritiri.map(r => [r.id, r]))
    expect(perId.get(dentro)).toMatchObject({ zonaId: zona, fuoriGiornoZona: true })
    expect(perId.get(fuori)).toMatchObject({ zonaId: null, fuoriGiornoZona: false })
    expect(input.mezzi[0].zonePreferite).toEqual([zona])

    await owner.zonaGiro.update({ where: { id: zona }, data: { giorniSettimana: 64 } })
    const domenica = (await carica(a)).input.ritiri.find(r => r.id === dentro)
    expect(domenica).toMatchObject({ zonaId: zona, fuoriGiornoZona: false })
  })

  describe('comuni sostituiti', () => {
    const righe = [
      { code: '997111', name: 'Poggio Passato', provinciaSigla: 'XA', sostituitoDa: '997112' },
      { code: '997112', name: 'Poggio Passato', provinciaSigla: 'XB', sostituitoDa: null },
      { code: '997113', name: 'Villa Prima', provinciaSigla: 'XA', sostituitoDa: '997115' },
      { code: '997114', name: 'Villa Seconda', provinciaSigla: 'XA', sostituitoDa: '997115' },
      { code: '997115', name: 'Villa Unita', provinciaSigla: 'XA', sostituitoDa: null },
    ]
    const codici = righe.map(r => r.code)

    beforeAll(async () => {
      await owner.istatComune.deleteMany({ where: { code: { in: codici } } })
      await owner.istatComune.createMany({ data: righe })
    })
    afterAll(() => owner.istatComune.deleteMany({ where: { code: { in: codici } } }))

    async function zonaCon(a: AziendaGiri, nome: string, codiceIstat: string): Promise<string> {
      const zona = await owner.zonaGiro.create({
        data: { tenantId: a.t, nome, giorniSettimana: 1 },
      })
      await owner.zonaGiroComune.create({
        data: { tenantId: a.t, zonaId: zona.id, codiceIstat },
      })
      return zona.id
    }

    async function zonaDelRitiro(a: AziendaGiri, comune: string, provincia: string) {
      const p = await creaDittaConRuolo(owner, a.t, 'PRODUTTORE', { comune, provincia })
      const id = await creaRitiro(owner, a, {
        produttoreId: p.ruoloId,
        produttoreSedeId: p.sedeId,
      })
      return (await carica(a)).input.ritiri.find(r => r.id === id)?.zonaId
    }

    it.each([
      ['zona vecchia, sede nuova', '997111', 'XB'],
      ['zona nuova, sede vecchia', '997112', 'XA'],
    ])('%s: combaciano', async (_caso, codice, provincia) => {
      const a = await azienda()
      const zona = await zonaCon(a, 'Nord', codice)
      expect(await zonaDelRitiro(a, 'Poggio Passato', provincia)).toBe(zona)
    })

    it('comuni fusi in zone diverse: ognuno resta nella sua', async () => {
      const a = await azienda()
      const prima = await zonaCon(a, 'Prima', '997113')
      const seconda = await zonaCon(a, 'Seconda', '997114')
      expect(await zonaDelRitiro(a, 'Villa Prima', 'XA')).toBe(prima)
      expect(await zonaDelRitiro(a, 'Villa Seconda', 'XA')).toBe(seconda)
    })
  })

  it("i dati di un'altra azienda non si caricano mai", async () => {
    const a = await azienda()
    const b = await azienda()
    await creaMezzo(owner, b)
    await creaAutista(owner, b, 'Altrui')
    await creaRitiro(owner, b)
    const { input, ritiriTerzi, depositi } = await carica(a)
    expect([input.mezzi, input.autisti, input.ritiri, ritiriTerzi]).toEqual([[], [], [], []])
    expect(depositi.map(d => d.trasportatoreId)).toEqual([a.principale.ruoloId])
    // Anche senza il filtro applicativo decide la RLS: contesto di `a`, azienda chiesta `b`.
    const altrui = await nelContestoTenant(a.t, () =>
      app.$transaction(tx => repo.carica(tx, b.t, { data: DATA_GIRO }))
    )
    expect(altrui.input).toEqual({ trasportatori: [], mezzi: [], autisti: [], ritiri: [] })
  })

  describe('proposta e valutazione', () => {
    it('proposta: vista completa delle tappe, del giro e degli elenchi', async () => {
      const a = await azienda()
      const m = await creaMezzo(owner, a, { targa: 'AA001AA' })
      const au = await creaAutista(owner, a, 'Bianchi')
      const r = await creaRitiro(owner, a, { quantitaPresunta: 12.5, versione: 4 })
      const p = await servizio.proponi(a.t, { data: DATA_GIRO })
      const mezzo = { id: m, targa: 'AA001AA', portataKg: 1000, adr: false }
      expect(p).toEqual({
        data: DATA_GIRO,
        giri: [
          {
            automezzo: mezzo,
            autista: { id: au, etichetta: 'Bianchi Prova' },
            trasportatoreId: a.principale.ruoloId,
            tappe: [
              {
                ritiroId: r,
                versione: 4,
                trasportatoreId: a.principale.ruoloId,
                ordine: 1,
                bloccata: false,
                motivoBlocco: null,
                autistaSalvato: false,
                avvisi: [],
                produttore: 'Officina Alfa',
                sedeId: a.produttore.sedeId,
                sede: 'Via Roma 1',
                comune: 'Roma',
                cerCode: '15 01 01',
                descrizione: 'Imballaggi',
                quantita: 12.5,
                unita: 'KG',
                kg: 12.5,
                adr: false,
                fascia: null,
                latitudine: 41.95,
                longitudine: 12.55,
              },
            ],
            caricoKg: 12.5,
            km: 13.9,
            avvisi: [],
          },
        ],
        nonAssegnati: [],
        ritiriTerzi: [],
        depositi: [
          {
            trasportatoreId: a.principale.ruoloId,
            etichetta: 'Giri SRL - Via Roma 1, Roma',
            latitudine: 41.9,
            longitudine: 12.5,
          },
        ],
        mezziDisponibili: [{ ...mezzo, trasportatoreId: a.principale.ruoloId }],
        autistiDisponibili: [
          {
            id: au,
            etichetta: 'Bianchi Prova',
            trasportatoreId: a.principale.ruoloId,
            adrValido: false,
          },
        ],
        kmTotali: 13.9,
        errori: [],
        avvisiGenerali: [],
      })
    })

    it('R19: due mezzi bloccati con lo stesso autista danno un avviso, non un errore', async () => {
      const a = await azienda()
      const au = await creaAutista(owner, a, 'Bianchi')
      for (const targa of ['AA001AA', 'AA002AA']) {
        await creaRitiro(owner, a, {
          automezzoId: await creaMezzo(owner, a, { targa }),
          autistaId: au,
          pianificazioneOrigine: 'MANUALE',
        })
      }
      const p = await servizio.proponi(a.t, { data: DATA_GIRO })
      expect(p.errori).toEqual([])
      expect(p.giri.map(g => g.avvisi)).toEqual([['AUTISTA_IN_PIU_GIRI'], ['AUTISTA_IN_PIU_GIRI']])
    })

    it.each(['mezzo', 'autista'])(
      'senza trasportatore principale: avviso generale se un %s non ha trasportatore',
      async cosa => {
        const a = await azienda()
        await owner.ditta.update({
          where: { id: a.principale.dittaId },
          data: { partitaIva: partitaIvaUnica() },
        })
        const suo = { trasportatoreId: a.principale.ruoloId }
        const m = await creaMezzo(owner, a, suo)
        await creaAutista(owner, a, 'Bianchi', suo)
        const prima = await servizio.proponi(a.t, { data: DATA_GIRO })
        expect(prima.avvisiGenerali).toEqual([])

        if (cosa === 'mezzo') await creaMezzo(owner, a)
        else await creaAutista(owner, a, 'Rossi')
        const attesi = ['TRASPORTATORE_PRINCIPALE_ASSENTE']
        const p = await servizio.proponi(a.t, { data: DATA_GIRO })
        expect(p.avvisiGenerali).toEqual(attesi)
        expect(p.mezziDisponibili.map(x => x.id)).toEqual([m])
        expect(p.autistiDisponibili).toHaveLength(1)
        const v = await servizio.valuta(a.t, { data: DATA_GIRO, giri: [] })
        expect(v.avvisiGenerali).toEqual(attesi)
      }
    )

    it('senza trasportatore principale e senza mezzi né autisti: avviso generale', async () => {
      const a = await azienda()
      const conPrincipale = await servizio.proponi(a.t, { data: DATA_GIRO })
      expect(conPrincipale.avvisiGenerali).toEqual([])
      await owner.ditta.update({
        where: { id: a.principale.dittaId },
        data: { partitaIva: partitaIvaUnica() },
      })
      const p = await servizio.proponi(a.t, { data: DATA_GIRO })
      expect(p.avvisiGenerali).toEqual(['TRASPORTATORE_PRINCIPALE_ASSENTE'])
    })

    it('senza coordinate: fra i non assegnati, con trasportatore e punto nullo', async () => {
      const a = await azienda()
      const senza = await creaDittaConRuolo(owner, a.t, 'PRODUTTORE')
      const r = await creaRitiro(owner, a, {
        produttoreId: senza.ruoloId,
        produttoreSedeId: senza.sedeId,
      })
      const p = await servizio.proponi(a.t, { data: DATA_GIRO })
      expect(p.nonAssegnati).toHaveLength(1)
      expect(p.nonAssegnati[0]).toMatchObject({
        ritiroId: r,
        motivo: 'COORDINATE_MANCANTI',
        trasportatoreId: a.principale.ruoloId,
        latitudine: null,
        longitudine: null,
        avvisi: [],
      })
      expect(p.nonAssegnati[0]).not.toHaveProperty('ordine')
    })

    it('valuta: ordine ricevuto e ritiro lasciato fuori TOLTO_A_MANO (R17)', async () => {
      const a = await azienda()
      const vicino = await creaDittaConRuolo(owner, a.t, 'PRODUTTORE')
      await mettiPunto(owner, vicino.sedeId, 41.91, 12.51)
      const m = await creaMezzo(owner, a)
      const au = await creaAutista(owner, a, 'Bianchi')
      const lontano = await creaRitiro(owner, a)
      const altro = await creaRitiro(owner, a, {
        produttoreId: vicino.ruoloId,
        produttoreSedeId: vicino.sedeId,
      })
      const tolto = await creaRitiro(owner, a)
      const p = await servizio.valuta(a.t, {
        data: DATA_GIRO,
        giri: [{ automezzoId: m, autistaId: au, ritiroIds: [lontano, altro] }],
      })
      expect(p.giri[0].tappe.map(t => t.ritiroId)).toEqual([lontano, altro])
      expect(p.nonAssegnati.map(n => [n.ritiroId, n.motivo])).toEqual([[tolto, 'TOLTO_A_MANO']])
      expect(p.errori).toEqual([])
    })

    it('autistaSalvato: solo i ritiri fermi con un autista già salvato, in proposta e in valutazione', async () => {
      const a = await azienda()
      const automezzoId = await creaMezzo(owner, a)
      const autistaId = await creaAutista(owner, a, 'Bianchi')
      const mano = { automezzoId, pianificazioneOrigine: 'MANUALE' as const }
      const scelto = await creaRitiro(owner, a, { ...mano, autistaId })
      const senza = await creaRitiro(owner, a, mano)
      const sbloccato = await creaRitiro(owner, a, { ...mano, autistaId })
      const proposto = await creaRitiro(owner, a, {
        automezzoId,
        autistaId,
        pianificazioneOrigine: 'PROPOSTA',
      })
      const conFir = await creaRitiro(owner, a, { autistaId })
      await creaFirDelRitiro(owner, a, conFir)
      const base = { data: DATA_GIRO, sbloccati: [sbloccato] }
      const atteso = new Map([
        [scelto, true],
        [senza, false],
        [sbloccato, false],
        [proposto, false],
        [conFir, true],
      ])
      const ritiroIds = [scelto, senza, sbloccato, proposto]
      for (const p of [
        await servizio.proponi(a.t, base),
        await servizio.valuta(a.t, { ...base, giri: [{ automezzoId, autistaId, ritiroIds }] }),
      ]) {
        const visti = [...p.giri.flatMap(g => g.tappe), ...p.nonAssegnati]
        expect(new Map(visti.map(r => [r.ritiroId, r.autistaSalvato]))).toEqual(atteso)
      }
    })

    it('un ritiro con FIR esce con versione 0', async () => {
      const a = await azienda()
      const r = await creaRitiro(owner, a, { versione: 5 })
      await creaFirDelRitiro(owner, a, r)
      const p = await servizio.proponi(a.t, { data: DATA_GIRO })
      expect(p.nonAssegnati[0]).toMatchObject({
        ritiroId: r,
        versione: 0,
        bloccata: true,
        motivoBlocco: 'FIR',
        motivo: 'BLOCCATO_SENZA_MEZZO',
      })
    })
  })
})
