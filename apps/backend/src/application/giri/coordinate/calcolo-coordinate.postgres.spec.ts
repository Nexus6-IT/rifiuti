/**
 * Calcolo delle coordinate contro un Postgres reale: selezione col ruolo `wasteflow_sistema`, scrittura
 * come `wasteflow_app` nel contesto dell'azienda (RLS). La geocodifica e' SEMPRE una porta finta:
 * nessuna chiamata di rete. Il database puo' contenere sedi di altre suite: le chiamate alla porta si
 * contano sulla via (unica per test), e la coda si svuota per intero.
 */
import { randomUUID } from 'node:crypto'
import { PrismaClient } from '@prisma/client'
import { clientComeRuolo, urlComeRuolo } from '../../../infrastructure/database/client-come-ruolo'

const urlProprietario =
  process.env.DATABASE_URL ??
  'postgresql://wasteflow:wasteflow_ci@127.0.0.1:55438/wasteflow_ci?schema=public'
process.env.DATABASE_URL = urlComeRuolo(
  'wasteflow_app',
  process.env.DB_APP_PASSWORD ?? 'wasteflow_app_dev',
  urlProprietario
)

import { TenantContext } from '../../../core/context/tenant-context'
import { SedeNonTrovataError } from '../../../core/domain/errors'
import { DittaPrismaRepository } from '../../../infrastructure/persistence/ditta-prisma.repository'
import {
  PrismaService,
  creaPrismaServiceApplicativo,
} from '../../../infrastructure/persistence/prisma.service'
import type { PrismaSistemaService } from '../../../infrastructure/persistence/prisma-sistema.service'
import {
  CF_PERSONA_ALTRO,
  CF_PERSONA_VALIDO,
  creaDittaConRuolo,
  partitaIvaUnica,
  type DatiDittaDiTest,
} from '../../../test-support/anagrafiche-di-test'
import { cancellaAziendeDiProva } from '../../../test-support/cancella-azienda-di-prova'
import type { ReferenceDataSeederService } from '../../reference-data/reference-data-seeder.service'
import { DitteService } from '../../registry/ditte/ditte.service'
import { CalcoloCoordinateService } from './calcolo-coordinate.service'
import { CoordinateSediRepository } from './coordinate-sedi.repository'
import { CoordinateSediService } from './coordinate-sedi.service'
import type { Punto } from './coordinate.tipi'
import {
  GeocodificaNonRiuscitaError,
  type GeocodificaPorta,
  type IndirizzoAzienda,
} from './geocodifica.porta'

const ISTAT = '999901'
const ISTAT_SENZA_PUNTO = '999902'
const ISTAT_TARDIVO = '999903'
const CENTRO = { lat: 41.111111, lon: 15.222222 }
const TROVATO: Punto = { lat: 41.5, lon: 15.5 }

class PortaFinta implements GeocodificaPorta {
  chiamate: IndirizzoAzienda[] = []
  risposta: (i: IndirizzoAzienda) => Promise<Punto | null> = async () => TROVATO

  geocodifica(i: IndirizzoAzienda) {
    this.chiamate.push(i)
    return this.risposta(i)
  }

  per(via: string) {
    return this.chiamate.filter(c => c.via === via)
  }
}

describe('Coordinate delle sedi (Postgres reale)', () => {
  const owner = new PrismaClient({ datasourceUrl: urlProprietario })
  const sistema = clientComeRuolo(
    'wasteflow_sistema',
    process.env.DB_SISTEMA_PASSWORD ?? 'wasteflow_sistema_dev',
    urlProprietario
  )
  const interruttorePrima = process.env.GEOCODIFICA_ESTERNA_ATTIVA
  let app: PrismaService
  let porta: PortaFinta
  let job: CalcoloCoordinateService
  let seed: { inCorso: boolean }
  let coordinate: CoordinateSediService
  let ditte: DitteService
  const tenantCreati: string[] = []

  beforeAll(async () => {
    app = creaPrismaServiceApplicativo()
    await app.onModuleInit()
    await owner.istatComune.createMany({
      data: [
        {
          code: ISTAT,
          name: "Città Sant'Angelo Prova",
          provinciaSigla: 'ZZ',
          updatedAt: new Date(),
        },
        {
          code: ISTAT_SENZA_PUNTO,
          name: 'Senza Punto',
          provinciaSigla: 'ZZ',
          updatedAt: new Date(),
        },
      ],
    })
    await owner.coordinateComune.create({
      data: { codiceIstat: ISTAT, latitudine: CENTRO.lat, longitudine: CENTRO.lon, fonte: 'TEST' },
    })
  })

  beforeEach(() => {
    delete process.env.GEOCODIFICA_ESTERNA_ATTIVA
    porta = new PortaFinta()
    const repo = new CoordinateSediRepository()
    seed = { inCorso: false }
    job = new CalcoloCoordinateService(
      sistema as unknown as PrismaSistemaService,
      app,
      repo,
      porta,
      seed as ReferenceDataSeederService
    )
    coordinate = new CoordinateSediService(app, repo)
    ditte = new DitteService(app, new DittaPrismaRepository())
  })

  afterAll(async () => {
    if (interruttorePrima === undefined) delete process.env.GEOCODIFICA_ESTERNA_ATTIVA
    else process.env.GEOCODIFICA_ESTERNA_ATTIVA = interruttorePrima
    if (tenantCreati.length) await cancellaAziendeDiProva(owner, tenantCreati)
    await owner.coordinateComune.deleteMany({
      where: { codiceIstat: { in: [ISTAT, ISTAT_TARDIVO] } },
    })
    await owner.istatComune.deleteMany({
      where: { code: { in: [ISTAT, ISTAT_SENZA_PUNTO, ISTAT_TARDIVO] } },
    })
    await Promise.all([owner.$disconnect(), sistema.$disconnect(), app.$disconnect()])
  })

  const accendi = () => {
    process.env.GEOCODIFICA_ESTERNA_ATTIVA = 'true'
  }

  const azienda = async () => {
    const t = await owner.tenant.create({
      data: { partitaIva: partitaIvaUnica(), ragioneSociale: 'Coordinate SRL', country: 'IT' },
    })
    tenantCreati.push(t.id)
    return t.id
  }

  const nuovaVia = () => `Via Prova ${randomUUID()}`

  const produttore = (tenantId: string, dati: DatiDittaDiTest = {}) =>
    creaDittaConRuolo(owner, tenantId, 'PRODUTTORE', {
      via: nuovaVia(),
      civico: '7',
      cap: '71100',
      comune: "CITTA' SANT’ANGELO  PROVA",
      provincia: 'zz',
      ...dati,
    })

  const sede = (id: string) => owner.sedeDitta.findUniqueOrThrow({ where: { id } })

  const hashDi = async (id: string) => {
    const [r] = await owner.$queryRaw<{ hash: string }[]>`
      SELECT indirizzo_sede_hash(via, civico, cap, comune, provincia) AS hash
      FROM sedi_ditte WHERE id = ${id}::uuid`
    return r.hash
  }

  /** Sposta indietro l'ultimo calcolo di una sede. */
  const invecchia = (id: string, minuti: number) =>
    owner.$executeRaw`
      UPDATE sedi_ditte SET coordinate_aggiornate_il = now() - ${minuti} * interval '1 minute'
      WHERE id = ${id}::uuid`

  /** Svuota la coda (anche delle sedi lasciate da altre suite). */
  const svuota = async () => {
    // Due giri a vuoto di fila: una sede cambiata durante il calcolo si scrive solo al giro dopo.
    let vuoti = 0
    for (let giro = 0; giro < 50; giro++) {
      vuoti = (await job.calcolaPendenti(500)).elaborate === 0 ? vuoti + 1 : 0
      if (vuoti === 2) return
    }
    throw new Error('la coda non si svuota')
  }

  const attesaCentro = {
    coordinateOrigine: 'CENTRO_COMUNE',
    coordinateDaConfermare: false,
    coordinateAggiornateIl: expect.any(Date),
  }

  it('persona fisica col kill switch acceso: porta mai chiamata, centro del comune', async () => {
    accendi()
    const t = await azienda()
    const p = await produttore(t, { partitaIva: null, codiceFiscale: CF_PERSONA_VALIDO })
    await svuota()

    const s = await sede(p.sedeId)
    expect(porta.per(s.via)).toEqual([])
    expect(s).toMatchObject(attesaCentro)
    expect(Number(s.latitudine)).toBe(CENTRO.lat)
    expect(Number(s.longitudine)).toBe(CENTRO.lon)
    expect(s.coordinateIndirizzoHash).toBe(await hashDi(p.sedeId))
    expect(
      await owner.cacheGeocodifica.count({ where: { indirizzoHash: await hashDi(p.sedeId) } })
    ).toBe(0)
  })

  it('kill switch assente: nessuna chiamata, nemmeno per un’azienda', async () => {
    const t = await azienda()
    const p = await produttore(t)
    await svuota()
    expect(porta.chiamate).toEqual([])
    expect(await sede(p.sedeId)).toMatchObject(attesaCentro)
  })

  it('azienda col kill switch acceso: geocodifica, poi cache per lo stesso indirizzo in un’altra azienda', async () => {
    accendi()
    const via = nuovaVia()
    const a = await produttore(await azienda(), { via })
    await svuota()
    const b = await produttore(await azienda(), { via: ` ${via.toUpperCase()} ` })
    await svuota()

    expect(porta.per(via)).toEqual([
      expect.objectContaining({ via, civico: '7', cap: '71100', provincia: 'ZZ' }),
    ])
    expect(porta.per(via.toUpperCase())).toEqual([])
    for (const p of [a, b]) {
      const s = await sede(p.sedeId)
      expect(s.coordinateOrigine).toBe('GEOCODIFICA')
      expect([Number(s.latitudine), Number(s.longitudine)]).toEqual([TROVATO.lat, TROVATO.lon])
    }
    const colonne = await owner.$queryRaw<{ column_name: string }[]>`
      SELECT column_name FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'cache_geocodifica'
        AND data_type IN ('text', 'character varying', 'character', 'json', 'jsonb')`
    expect(colonne.map(c => c.column_name)).toEqual(['indirizzo_hash'])
  })

  it('non trovato: centro del comune e riga vuota in cache, senza una seconda richiesta', async () => {
    accendi()
    porta.risposta = async () => null
    const via = nuovaVia()
    const a = await produttore(await azienda(), { via })
    await svuota()
    const b = await produttore(await azienda(), { via })
    await svuota()

    expect(porta.per(via)).toHaveLength(1)
    expect(await sede(a.sedeId)).toMatchObject(attesaCentro)
    expect(await sede(b.sedeId)).toMatchObject(attesaCentro)
    expect(
      await owner.cacheGeocodifica.findUnique({ where: { indirizzoHash: await hashDi(a.sedeId) } })
    ).toMatchObject({ latitudine: null, longitudine: null })
  })

  it('porta che lancia: centro del comune e nessuna riga in cache', async () => {
    accendi()
    porta.risposta = async () => {
      throw new Error('rete')
    }
    const p = await produttore(await azienda())
    await svuota()
    expect(await sede(p.sedeId)).toMatchObject(attesaCentro)
    expect(
      await owner.cacheGeocodifica.count({ where: { indirizzoHash: await hashDi(p.sedeId) } })
    ).toBe(0)
  })

  it.each([
    ['assente da istat_comuni', 'Comune Inesistente'],
    ['senza coordinate', 'Senza Punto'],
  ])('comune %s: coordinate mancanti, e il giro dopo non la rielabora', async (_n, comune) => {
    const p = await produttore(await azienda(), { comune })
    await svuota()
    const s = await sede(p.sedeId)
    expect(s).toMatchObject({ latitudine: null, longitudine: null, coordinateOrigine: null })
    expect(s.coordinateIndirizzoHash).toBe(await hashDi(p.sedeId))
    expect(await job.calcolaPendenti(500)).toEqual({
      elaborate: 0,
      geocodificate: 0,
      centroComune: 0,
      mancanti: 0,
      daConfermare: 0,
    })
  })

  it('i conteggi separano geocodificate, centro del comune, mancanti e da confermare', async () => {
    await svuota()
    accendi()
    const t = await azienda()
    const manuale = await produttore(t)
    await coordinate.impostaManuale(t, manuale.sedeId, { lat: 1, lon: 2 })
    await owner.sedeDitta.update({ where: { id: manuale.sedeId }, data: { civico: '99' } })
    await produttore(t)
    await produttore(t, { partitaIva: null, codiceFiscale: CF_PERSONA_VALIDO })
    await produttore(t, {
      partitaIva: null,
      codiceFiscale: CF_PERSONA_ALTRO,
      comune: 'Comune Inesistente',
    })
    expect(await job.calcolaPendenti()).toEqual({
      elaborate: 4,
      geocodificate: 1,
      centroComune: 1,
      mancanti: 1,
      daConfermare: 1,
    })
  })

  it('sede MANUALE con la via cambiata: punto invariato e da confermare; ricalcola la rimette in coda', async () => {
    const t = await azienda()
    const p = await produttore(t)
    const vista = await coordinate.impostaManuale(t, p.sedeId, { lat: 40.1234567, lon: 14.5 })
    expect(vista).toMatchObject({
      sedeId: p.sedeId,
      dittaId: p.dittaId,
      latitudine: 40.123457,
      longitudine: 14.5,
      origine: 'MANUALE',
      daConfermare: false,
      personaFisica: false,
    })
    await svuota()
    expect(await sede(p.sedeId)).toMatchObject({ coordinateOrigine: 'MANUALE' })

    const prima = await sede(p.sedeId)
    await TenantContext.run({ tenantId: t }, () =>
      ditte.aggiornaSede(p.dittaId, p.sedeId, {
        indirizzo: {
          via: nuovaVia(),
          civico: prima.civico,
          cap: prima.cap,
          citta: prima.comune,
          provincia: 'FG',
        },
      })
    )
    await svuota()
    const dopo = await sede(p.sedeId)
    expect(dopo).toMatchObject({ coordinateOrigine: 'MANUALE', coordinateDaConfermare: true })
    expect([Number(dopo.latitudine), Number(dopo.longitudine)]).toEqual([40.123457, 14.5])
    const daSistemare = await coordinate.elenca(t, 'da-sistemare')
    expect(daSistemare.map(s => [s.sedeId, s.daConfermare])).toEqual([[p.sedeId, true]])

    // confermare il punto lo toglie dall'elenco
    await coordinate.impostaManuale(t, p.sedeId, { lat: 40.2, lon: 14.6 })
    expect(await coordinate.elenca(t, 'da-sistemare')).toEqual([])

    await owner.sedeDitta.update({ where: { id: p.sedeId }, data: { provincia: 'ZZ' } })
    expect(await coordinate.ricalcola(t, p.sedeId)).toMatchObject({
      latitudine: null,
      longitudine: null,
      origine: null,
      daConfermare: false,
    })
    await svuota()
    expect(await sede(p.sedeId)).toMatchObject(attesaCentro)
  })

  it('un punto messo a mano durante la geocodifica non viene sovrascritto', async () => {
    accendi()
    const t = await azienda()
    const via = nuovaVia()
    const p = await produttore(t, { via })
    porta.risposta = async i => {
      if (i.via === via) await coordinate.impostaManuale(t, p.sedeId, { lat: 1, lon: 2 })
      return TROVATO
    }
    await svuota()
    const s = await sede(p.sedeId)
    expect(s).toMatchObject({ coordinateOrigine: 'MANUALE', coordinateDaConfermare: false })
    expect(Number(s.latitudine)).toBe(1)
  })

  it('indirizzo cambiato durante la geocodifica: il punto vecchio non resta sul nuovo indirizzo', async () => {
    accendi()
    const t = await azienda()
    const via = nuovaVia()
    const nuova = nuovaVia()
    const p = await produttore(t, { via })
    porta.risposta = async i => {
      if (i.via !== via) return { lat: 42, lon: 16 }
      await owner.sedeDitta.update({ where: { id: p.sedeId }, data: { via: nuova } })
      return TROVATO
    }
    await svuota()
    expect(porta.per(nuova)).toHaveLength(1)
    expect(Number((await sede(p.sedeId)).latitudine)).toBe(42)
  })

  it('P.IVA tolta dopo la selezione del lotto: l’indirizzo non esce', async () => {
    await svuota()
    accendi()
    const t = await azienda()
    const primaVia = nuovaVia()
    const secondaVia = nuovaVia()
    const [a, b] = [
      await produttore(t, { via: primaVia }),
      await produttore(t, { via: secondaVia }),
    ]
    porta.risposta = async i => {
      const altra = i.via === primaVia ? b : a
      await owner.ditta.update({
        where: { id: altra.dittaId },
        data: { partitaIva: null, codiceFiscale: CF_PERSONA_VALIDO },
      })
      return TROVATO
    }
    expect(await job.calcolaPendenti()).toMatchObject({ geocodificate: 1, centroComune: 1 })
    expect(porta.per(primaVia).length + porta.per(secondaVia).length).toBe(1)
  })

  it('due giri non si sovrappongono', async () => {
    accendi()
    const via = nuovaVia()
    await produttore(await azienda(), { via })
    let sblocca!: () => void
    const fermo = new Promise<void>(r => (sblocca = r))
    let partita!: () => void
    const inCorso = new Promise<void>(r => (partita = r))
    porta.risposta = async () => {
      partita()
      await fermo
      return TROVATO
    }
    const primo = job.calcolaPendenti(500)
    await inCorso
    expect((await job.calcolaPendenti(500)).elaborate).toBe(0)
    sblocca()
    expect((await primo).elaborate).toBeGreaterThan(0)
    expect(porta.per(via)).toHaveLength(1)
  })

  describe('nuovi tentativi (R20)', () => {
    it('errore del servizio: dopo piu di un’ora si riprova e diventa GEOCODIFICA', async () => {
      accendi()
      porta.risposta = async () => {
        throw new Error('rete')
      }
      const p = await produttore(await azienda())
      await svuota()
      const { via } = await sede(p.sedeId)
      expect(porta.per(via)).toHaveLength(1)

      porta.risposta = async () => TROVATO
      await invecchia(p.sedeId, 55)
      await svuota()
      expect(await sede(p.sedeId)).toMatchObject(attesaCentro)

      await invecchia(p.sedeId, 61)
      await svuota()
      expect(porta.per(via)).toHaveLength(2)
      expect(await sede(p.sedeId)).toMatchObject({ coordinateOrigine: 'GEOCODIFICA' })
    })

    it('kill switch acceso dopo: la sede ferma al centro del comune si geocodifica', async () => {
      const p = await produttore(await azienda())
      await svuota()
      await invecchia(p.sedeId, 61)
      await svuota()
      // Spento: non e' nemmeno in coda.
      const ferma = await sede(p.sedeId)
      expect(ferma).toMatchObject(attesaCentro)
      expect(Date.now() - ferma.coordinateAggiornateIl!.getTime()).toBeGreaterThan(3_600_000)

      accendi()
      await svuota()
      expect(porta.per(ferma.via)).toHaveLength(1)
      expect(await sede(p.sedeId)).toMatchObject({ coordinateOrigine: 'GEOCODIFICA' })
    })

    it('comuni riempiti dopo: la sede senza punto prende il centro del comune', async () => {
      const comune = `Comune Tardivo ${randomUUID().slice(0, 8)}`
      const p = await produttore(await azienda(), { comune })
      await svuota()
      expect((await sede(p.sedeId)).coordinateOrigine).toBeNull()

      await owner.istatComune.create({
        data: { code: ISTAT_TARDIVO, name: comune, provinciaSigla: 'ZZ' },
      })
      await owner.coordinateComune.create({
        data: { codiceIstat: ISTAT_TARDIVO, latitudine: 42, longitudine: 13, fonte: 'TEST' },
      })
      await svuota()
      expect((await sede(p.sedeId)).coordinateOrigine).toBeNull()
      await invecchia(p.sedeId, 61)
      await svuota()
      expect(await sede(p.sedeId)).toMatchObject(attesaCentro)
    })

    it('«non trovato» in cache: non si richiede; dopo 90 giorni si, e la cache si aggiorna', async () => {
      accendi()
      porta.risposta = async () => null
      const p = await produttore(await azienda())
      await svuota()
      const { via } = await sede(p.sedeId)
      const indirizzoHash = await hashDi(p.sedeId)

      porta.risposta = async () => TROVATO
      await invecchia(p.sedeId, 61)
      await owner.cacheGeocodifica.update({
        where: { indirizzoHash },
        data: { createdAt: new Date(Date.now() - 89 * 86_400_000) },
      })
      await svuota()
      expect(porta.per(via)).toHaveLength(1)

      await owner.cacheGeocodifica.update({
        where: { indirizzoHash },
        data: { createdAt: new Date(Date.now() - 91 * 86_400_000) },
      })
      await svuota()
      expect(porta.per(via)).toHaveLength(2)
      expect(await sede(p.sedeId)).toMatchObject({ coordinateOrigine: 'GEOCODIFICA' })
      const riga = await owner.cacheGeocodifica.findUniqueOrThrow({ where: { indirizzoHash } })
      expect(Number(riga.latitudine)).toBe(TROVATO.lat)
      expect(Date.now() - riga.createdAt.getTime()).toBeLessThan(600_000)
    })

    it('punto trovato in cache da un’altra sede: vale anche per quella ferma al centro', async () => {
      const via = nuovaVia()
      const a = await produttore(await azienda(), { via })
      await svuota()
      accendi()
      const b = await produttore(await azienda(), { via })
      await svuota()
      expect(await sede(b.sedeId)).toMatchObject({ coordinateOrigine: 'GEOCODIFICA' })
      await invecchia(a.sedeId, 61)
      await svuota()
      expect(await sede(a.sedeId)).toMatchObject({ coordinateOrigine: 'GEOCODIFICA' })
      expect(porta.per(via)).toHaveLength(1)
    })

    it('persona fisica ferma al centro del comune: non torna in coda e non esce', async () => {
      const p = await produttore(await azienda(), {
        partitaIva: null,
        codiceFiscale: CF_PERSONA_VALIDO,
      })
      await svuota()
      accendi()
      await invecchia(p.sedeId, 61)
      const prima = await sede(p.sedeId)
      await svuota()
      expect(await sede(p.sedeId)).toEqual(prima)
      expect(porta.per(prima.via)).toEqual([])
    })

    it('un punto messo a mano durante il nuovo tentativo vince, e cosi ricalcola', async () => {
      const t = await azienda()
      const [m, r] = [await produttore(t), await produttore(t)]
      await svuota()
      await invecchia(m.sedeId, 61)
      await invecchia(r.sedeId, 61)
      accendi()
      const viaMano = (await sede(m.sedeId)).via
      const viaRicalcolo = (await sede(r.sedeId)).via
      porta.risposta = async i => {
        if (i.via === viaMano) await coordinate.impostaManuale(t, m.sedeId, { lat: 40, lon: 14 })
        // Impostata e azzerata durante la richiesta: origine e hash tornano nulli, il momento no.
        if (i.via === viaRicalcolo && porta.per(viaRicalcolo).length === 1) {
          await coordinate.impostaManuale(t, r.sedeId, { lat: 40, lon: 14 })
          await coordinate.ricalcola(t, r.sedeId)
        }
        return TROVATO
      }
      await svuota()
      expect(await sede(m.sedeId)).toMatchObject({ coordinateOrigine: 'MANUALE' })
      expect(await sede(r.sedeId)).toMatchObject({ coordinateOrigine: 'GEOCODIFICA' })
      expect(porta.per(viaRicalcolo)).toHaveLength(1)
    })

    it('calcolo scritto da un altro processo durante la richiesta, stessa origine: non si sovrascrive', async () => {
      const p = await produttore(await azienda())
      await svuota()
      await invecchia(p.sedeId, 61)
      const { via } = await sede(p.sedeId)
      accendi()
      porta.risposta = async i => {
        if (i.via === via) {
          await owner.sedeDitta.update({
            where: { id: p.sedeId },
            data: { latitudine: 40.5, coordinateAggiornateIl: new Date() },
          })
        }
        return null
      }
      await svuota()
      const dopo = await sede(p.sedeId)
      expect(dopo.coordinateOrigine).toBe('CENTRO_COMUNE')
      expect(Number(dopo.latitudine)).toBe(40.5)
    })
  })

  it('dopo 3 errori di fila il servizio non si chiama piu fino a fine giro', async () => {
    await svuota()
    accendi()
    const t = await azienda()
    const sedi = [] as string[]
    for (let i = 0; i < 5; i++) sedi.push((await produttore(t)).sedeId)
    porta.risposta = async () => {
      throw new Error('rete')
    }
    expect(await job.calcolaPendenti()).toMatchObject({ elaborate: 5, centroComune: 5 })
    expect(porta.chiamate).toHaveLength(3)

    // Il giro dopo riparte da zero; un successo azzera il conto.
    for (const id of sedi) await invecchia(id, 61)
    porta.chiamate = []
    porta.risposta = async () => {
      if (porta.chiamate.length === 3) return TROVATO
      throw new Error('rete')
    }
    expect(await job.calcolaPendenti()).toMatchObject({ geocodificate: 1, centroComune: 4 })
    expect(porta.chiamate).toHaveLength(5)
  })

  it('gli indirizzi rifiutati non fermano il servizio per gli altri', async () => {
    await svuota()
    accendi()
    const t = await azienda()
    for (let i = 0; i < 5; i++) await produttore(t)
    porta.risposta = async () => {
      if (porta.chiamate.length === 5) return TROVATO
      throw new GeocodificaNonRiuscitaError('HTTP 400', true)
    }
    expect(await job.calcolaPendenti()).toMatchObject({ geocodificate: 1, centroComune: 4 })
    expect(porta.chiamate).toHaveLength(5)
  })

  it('errore dopo la risposta: la richiesta esterna non si ripete', async () => {
    await svuota()
    accendi()
    const p = await produttore(await azienda())
    const guasto = jest
      .spyOn(CoordinateSediRepository.prototype, 'scriviCalcolo')
      .mockRejectedValueOnce(new Error('guasto'))
    try {
      expect(await job.calcolaPendenti()).toMatchObject({ geocodificate: 0, centroComune: 1 })
    } finally {
      guasto.mockRestore()
    }
    // Il centro del comune c'e' gia': si riprova dopo un'ora, con la risposta gia' in cache.
    await invecchia(p.sedeId, 61)
    expect((await job.calcolaPendenti()).geocodificate).toBe(1)
    expect(porta.per((await sede(p.sedeId)).via)).toHaveLength(1)
  })

  it('indirizzo cambiato e «ricalcola» passano davanti ai nuovi tentativi, ma non dopo un errore', async () => {
    await svuota()
    const t = await azienda()
    const vecchia = await produttore(t, { comune: 'Comune Inesistente' })
    const cambiata = await produttore(t)
    const ricalcolata = await produttore(t)
    await svuota()
    await invecchia(vecchia.sedeId, 90)
    await owner.sedeDitta.update({ where: { id: cambiata.sedeId }, data: { via: nuovaVia() } })
    await coordinate.ricalcola(t, ricalcolata.sedeId)
    const coda = async () =>
      (
        await new CoordinateSediRepository().elencaPendenti(
          sistema as unknown as PrismaSistemaService,
          10,
          false
        )
      ).map(s => s.id)
    expect(await coda()).toEqual([ricalcolata.sedeId, cambiata.sedeId, vecchia.sedeId])

    const guasto = jest
      .spyOn(CoordinateSediRepository.prototype, 'scriviCalcolo')
      .mockRejectedValue(new Error('guasto'))
    try {
      await job.calcolaPendenti()
    } finally {
      guasto.mockRestore()
    }
    await invecchia(vecchia.sedeId, 90)
    const dopo = await coda()
    expect(dopo[0]).toBe(vecchia.sedeId)
    expect(dopo).toHaveLength(3)
  })

  it('il tetto conta solo le richieste esterne: cache e centro del comune passano comunque', async () => {
    await svuota()
    accendi()
    const t = await azienda()
    const inCache = nuovaVia()
    await produttore(t, { via: inCache })
    await svuota()
    porta.chiamate = []

    await produttore(t)
    await produttore(t)
    await produttore(t, { via: inCache })
    await produttore(t, { partitaIva: null, codiceFiscale: CF_PERSONA_VALIDO })
    expect(await job.calcolaPendenti(1)).toMatchObject({
      elaborate: 4,
      geocodificate: 2,
      centroComune: 2,
    })
    expect(porta.chiamate).toHaveLength(1)
    // L'altra ha gia' il centro del comune, ma resta in coda per la sua richiesta.
    expect(await job.calcolaPendenti()).toMatchObject({ elaborate: 1, geocodificate: 1 })
  })

  it('le sedi mai calcolate passano davanti; una sede che va in errore finisce in fondo', async () => {
    await svuota()
    const t = await azienda()
    const p = await produttore(t)
    const guasto = jest
      .spyOn(CoordinateSediRepository.prototype, 'centroDelComune')
      .mockRejectedValueOnce(new Error('guasto'))
    try {
      expect((await job.calcolaPendenti()).elaborate).toBe(0)
    } finally {
      guasto.mockRestore()
    }
    expect(await sede(p.sedeId)).toMatchObject({
      coordinateIndirizzoHash: null,
      coordinateAggiornateIl: expect.any(Date),
    })
    const nuova = await produttore(t)
    const coda = await new CoordinateSediRepository().elencaPendenti(
      sistema as unknown as PrismaSistemaService,
      10,
      false
    )
    expect(coda.map(s => s.id)).toEqual([nuova.sedeId, p.sedeId])
  })

  it('le sedi non attive restano fuori', async () => {
    const p = await produttore(await azienda())
    await owner.sedeDitta.update({
      where: { id: p.sedeId },
      data: { attiva: false, principale: false },
    })
    await svuota()
    expect((await sede(p.sedeId)).coordinateIndirizzoHash).toBeNull()
  })

  it('i depositi in uso si calcolano anche se disattivati, come nella pagina; le altre sedi spente no', async () => {
    const t = await azienda()
    const { partitaIva } = await owner.tenant.findUniqueOrThrow({ where: { id: t } })
    const nelComune = { comune: "Città Sant'Angelo Prova", provincia: 'ZZ' }
    const trasportatore = (dati: DatiDittaDiTest = {}) =>
      creaDittaConRuolo(owner, t, 'TRASPORTATORE', { via: nuovaVia(), ...nelComune, ...dati })
    const conMezzo = async (attivo: boolean, targa: string) => {
      const r = await trasportatore()
      await owner.automezzo.create({
        data: { tenantId: t, targa, trasportatoreId: r.ruoloId, creatoDa: randomUUID(), attivo },
      })
      return r
    }
    const spegni = (id: string) =>
      owner.sedeDitta.update({ where: { id }, data: { attiva: false, principale: false } })

    // Il principale non ha mezzi ne' deposito scelto, e la sua sede e' chiusa: vale quella del ruolo.
    const principale = await trasportatore({ partitaIva })
    await spegni(principale.sedeId)
    // Deposito scelto, poi disattivato.
    const scelto = await conMezzo(true, 'DE002PO')
    const { id: _id, ...sedeScelto } = await sede(scelto.sedeId)
    const deposito = await owner.sedeDitta.create({
      data: { ...sedeScelto, via: nuovaVia(), principale: false, attiva: false },
    })
    await owner.trasportatore.update({
      where: { id: scelto.ruoloId },
      data: { depositoSedeId: deposito.id },
    })
    // Fuori: mezzo spento, nessun mezzo, produttore chiuso.
    const fuori = [await conMezzo(false, 'DE003PO'), await trasportatore(), await produttore(t)]
    for (const f of fuori) await spegni(f.sedeId)

    await svuota()
    for (const id of [principale.sedeId, deposito.id]) {
      expect(await sede(id)).toMatchObject(attesaCentro)
    }
    for (const f of fuori) expect((await sede(f.sedeId)).coordinateIndirizzoHash).toBeNull()

    await coordinate.impostaManuale(t, deposito.id, { lat: 1, lon: 2 })
    await coordinate.ricalcola(t, deposito.id)
    await svuota()
    expect(await sede(deposito.id)).toMatchObject(attesaCentro)
    // Stessa definizione della pagina delle coordinate: niente deposito in elenco che il job salta.
    const spente = (await coordinate.elenca(t, 'tutte')).map(s => s.sedeId).sort()
    expect(spente).toEqual([principale.sedeId, deposito.id].sort())
  })

  describe('molte sedi con la geocodifica accesa: subito il centro del comune, poi l’affinamento', () => {
    // Si svuota a interruttore acceso: le sedi in attesa lasciate da un altro test conterebbero qui.
    it('finite le richieste del giro le altre hanno gia il centro, e si affinano senza aspettare un’ora', async () => {
      accendi()
      await svuota()
      porta.chiamate.length = 0
      const t = await azienda()
      const sedi: string[] = []
      for (let i = 0; i < 4; i++) sedi.push((await produttore(t)).sedeId)
      const origini = async () =>
        (await Promise.all(sedi.map(sede))).map(s => s.coordinateOrigine).sort()

      expect(await job.calcolaPendenti(1)).toMatchObject({
        elaborate: 4,
        geocodificate: 1,
        centroComune: 3,
      })
      expect(await origini()).toEqual(
        ['CENTRO_COMUNE', 'CENTRO_COMUNE', 'CENTRO_COMUNE', 'GEOCODIFICA'].sort()
      )
      expect(await job.calcolaPendenti(2)).toMatchObject({ elaborate: 2, geocodificate: 2 })
      expect(await job.calcolaPendenti(30)).toMatchObject({ elaborate: 1, geocodificate: 1 })
      expect(await origini()).toEqual(Array(4).fill('GEOCODIFICA'))
      expect(porta.chiamate).toHaveLength(4)
      expect((await job.calcolaPendenti()).elaborate).toBe(0)
    })

    it('il centro e gia scritto quando parte la prima richiesta', async () => {
      accendi()
      await svuota()
      porta.chiamate.length = 0
      const t = await azienda()
      const sedi = [await produttore(t), await produttore(t), await produttore(t)]
      const durante: (string | null)[][] = []
      porta.risposta = async () => {
        durante.push(
          (await Promise.all(sedi.map(s => sede(s.sedeId)))).map(s => s.coordinateOrigine)
        )
        return TROVATO
      }
      await job.calcolaPendenti()
      expect(durante[0]).toEqual(['CENTRO_COMUNE', 'CENTRO_COMUNE', 'CENTRO_COMUNE'])
    })

    it('indirizzo cambiato: il punto vecchio non resta mentre si aspetta la richiesta', async () => {
      accendi()
      const p = await produttore(await azienda())
      await svuota()
      expect((await sede(p.sedeId)).coordinateOrigine).toBe('GEOCODIFICA')
      await owner.sedeDitta.update({ where: { id: p.sedeId }, data: { via: nuovaVia() } })
      await job.calcolaPendenti(0)
      const s = await sede(p.sedeId)
      expect(s.coordinateOrigine).toBe('CENTRO_COMUNE')
      expect(Number(s.latitudine)).toBe(CENTRO.lat)
      await svuota()
      expect((await sede(p.sedeId)).coordinateOrigine).toBe('GEOCODIFICA')
    })

    it('una sede nuova prende il centro anche con una coda di affinamenti piu lunga del giro', async () => {
      accendi()
      await svuota()
      porta.chiamate.length = 0
      const t = await azienda()
      for (let i = 0; i < 3; i++) await produttore(t)
      await job.calcolaPendenti(0)
      const nuova = await produttore(t)
      expect(await job.calcolaPendenti(0)).toMatchObject({ elaborate: 1, centroComune: 1 })
      expect((await sede(nuova.sedeId)).coordinateOrigine).toBe('CENTRO_COMUNE')
    })

    it('le sedi gia al centro si rileggono solo quante servono alle richieste del giro', async () => {
      accendi()
      await svuota()
      const t = await azienda()
      for (let i = 0; i < 4; i++) await produttore(t)
      await job.calcolaPendenti(0)
      const letture = jest.spyOn(CoordinateSediRepository.prototype, 'leggiPendente')
      try {
        expect((await job.calcolaPendenti(0)).elaborate).toBe(0)
        // Solo il conteggio: stampare gli argomenti (il client Prisma) bloccherebbe jest per minuti.
        expect(letture.mock.calls.length).toBe(0)
        expect(await job.calcolaPendenti(1)).toMatchObject({ elaborate: 1, geocodificate: 1 })
        expect(letture.mock.calls.length).toBe(1)
      } finally {
        letture.mockRestore()
      }
    })

    it('interruttore spento durante l’attesa: la sede resta al centro e nulla esce', async () => {
      accendi()
      await svuota()
      porta.chiamate.length = 0
      const p = await produttore(await azienda())
      await job.calcolaPendenti(0)
      delete process.env.GEOCODIFICA_ESTERNA_ATTIVA
      expect((await job.calcolaPendenti()).elaborate).toBe(0)
      expect((await sede(p.sedeId)).coordinateOrigine).toBe('CENTRO_COMUNE')
      expect(porta.chiamate).toEqual([])
    })

    it('comune senza coordinate: resta in coda per la richiesta e non blocca le altre', async () => {
      accendi()
      await svuota()
      porta.chiamate.length = 0
      const p = await produttore(await azienda(), { comune: 'Comune Inesistente' })
      expect(await job.calcolaPendenti(0)).toMatchObject({ elaborate: 1, mancanti: 1 })
      expect((await job.calcolaPendenti(0)).elaborate).toBe(0)
      expect(await job.calcolaPendenti(1)).toMatchObject({ geocodificate: 1 })
      expect((await sede(p.sedeId)).coordinateOrigine).toBe('GEOCODIFICA')
    })
  })

  it('salvare una sede non chiama la geocodifica e non calcola: ci pensa il job', async () => {
    accendi()
    const t = await azienda()
    const p = await produttore(t)
    const giro = jest.spyOn(job, 'calcolaPendenti')
    await TenantContext.run({ tenantId: t }, () =>
      ditte.aggiornaSede(p.dittaId, p.sedeId, {
        indirizzo: {
          via: nuovaVia(),
          civico: '1',
          cap: '71100',
          citta: 'Foggia',
          provincia: 'FG',
        },
      })
    )
    expect(giro).not.toHaveBeenCalled()
    expect(porta.chiamate).toEqual([])
    expect((await sede(p.sedeId)).coordinateIndirizzoHash).toBeNull()
  })

  it('elenco: solo sedi attive di ditte produttrici della propria azienda', async () => {
    const t = await azienda()
    const p = await produttore(t, {
      ragioneSociale: 'Alfa',
      partitaIva: null,
      codiceFiscale: CF_PERSONA_VALIDO,
    })
    const messa = await produttore(t, { ragioneSociale: 'Beta' })
    await creaDittaConRuolo(owner, t, 'TRASPORTATORE')
    const spenta = await produttore(t)
    await owner.sedeDitta.update({
      where: { id: spenta.sedeId },
      data: { attiva: false, principale: false },
    })
    await produttore(await azienda())
    await coordinate.impostaManuale(t, messa.sedeId, { lat: 1, lon: 2 })

    const tutte = await coordinate.elenca(t, 'tutte')
    expect(tutte.map(s => s.sedeId)).toEqual([p.sedeId, messa.sedeId])
    const s = await sede(p.sedeId)
    expect(tutte[0]).toEqual({
      sedeId: p.sedeId,
      dittaId: p.dittaId,
      ragioneSociale: 'Alfa',
      denominazione: null,
      indirizzo: `${s.via} 7, 71100`,
      comune: s.comune,
      provincia: s.provincia,
      latitudine: null,
      longitudine: null,
      origine: null,
      daConfermare: false,
      personaFisica: true,
    })
    expect((await coordinate.elenca(t, 'da-sistemare')).map(x => x.sedeId)).toEqual([p.sedeId])
  })

  it('elenco: anche i depositi dei trasportatori dell’azienda che non sono produttori', async () => {
    const t = await azienda()
    const { partitaIva } = await owner.tenant.findUniqueOrThrow({ where: { id: t } })
    const principale = await creaDittaConRuolo(owner, t, 'TRASPORTATORE', {
      ragioneSociale: 'Alfa',
      partitaIva,
    })
    const conMezzo = await creaDittaConRuolo(owner, t, 'TRASPORTATORE', { ragioneSociale: 'Beta' })
    await owner.automezzo.create({
      data: {
        tenantId: t,
        targa: 'DE001PO',
        trasportatoreId: conMezzo.ruoloId,
        creatoDa: randomUUID(),
      },
    })
    const { id: _id, ...sedeBeta } = await sede(conMezzo.sedeId)
    const deposito = await owner.sedeDitta.create({
      data: { ...sedeBeta, denominazione: 'Deposito', principale: false },
    })
    await owner.trasportatore.update({
      where: { id: conMezzo.ruoloId },
      data: { depositoSedeId: deposito.id },
    })
    await creaDittaConRuolo(owner, t, 'TRASPORTATORE', { ragioneSociale: 'Terzi' })

    const ids = async (filtro: 'tutte' | 'da-sistemare') =>
      (await coordinate.elenca(t, filtro)).map(s => s.sedeId)
    expect(await ids('tutte')).toEqual([principale.sedeId, deposito.id])
    await coordinate.impostaManuale(t, principale.sedeId, { lat: 1, lon: 2 })
    expect(await ids('da-sistemare')).toEqual([deposito.id])
  })

  it('il giro programmato aspetta la fine del seed dei comuni', async () => {
    const giro = jest.spyOn(job, 'calcolaPendenti').mockResolvedValue({
      elaborate: 0,
      geocodificate: 0,
      centroComune: 0,
      mancanti: 0,
      daConfermare: 0,
    })
    seed.inCorso = true
    await job.giroProgrammato()
    expect(giro).not.toHaveBeenCalled()
    seed.inCorso = false
    await job.giroProgrammato()
    expect(giro).toHaveBeenCalledTimes(1)
  })

  it('sede di un’altra azienda: SedeNonTrovataError e nessuna scrittura', async () => {
    const altra = await produttore(await azienda())
    const t = await azienda()
    await expect(coordinate.impostaManuale(t, altra.sedeId, { lat: 1, lon: 2 })).rejects.toThrow(
      SedeNonTrovataError
    )
    await expect(coordinate.ricalcola(t, altra.sedeId)).rejects.toThrow(SedeNonTrovataError)
    expect((await sede(altra.sedeId)).coordinateOrigine).toBeNull()
  })
})
