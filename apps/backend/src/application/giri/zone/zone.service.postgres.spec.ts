/** Zone di raccolta contro un Postgres reale, collegato COME `wasteflow_app` (RLS ENABLE+FORCE). */
import { randomUUID } from 'node:crypto'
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
import { partitaIvaUnica } from '../../../test-support/anagrafiche-di-test'
import { cancellaAziendeDiProva } from '../../../test-support/cancella-azienda-di-prova'
import { ZoneService } from './zone.service'
import {
  ComuneGiaInZonaError,
  ZonaDatiNonValidiError,
  ZonaModificataError,
  ZonaNomeDuplicatoError,
  ZonaNonTrovataError,
  type DatiZona,
} from './zone.tipi'

const COMUNI = [
  { code: '997001', name: 'Borgo Alfa', provinciaSigla: 'ZZ' },
  { code: '997002', name: 'Borgo Beta', provinciaSigla: 'ZZ' },
  { code: '997003', name: 'Borgo Gamma', provinciaSigla: 'ZZ' },
  { code: '997004', name: 'Borgo Vecchio', provinciaSigla: 'ZZ', sostituitoDa: '997006' },
  { code: '997005', name: 'Borgo Antico', provinciaSigla: 'ZZ', sostituitoDa: '997006' },
  { code: '997006', name: 'Borgo Nuovo', provinciaSigla: 'ZZ' },
]

describe('ZoneService — Postgres reale, ruolo wasteflow_app', () => {
  const owner = new PrismaClient({ datasourceUrl: urlProprietario })
  let app: PrismaService
  let zone: ZoneService
  const tenantCreati: string[] = []

  async function azienda(): Promise<string> {
    const t = (
      await owner.tenant.create({
        data: { partitaIva: partitaIvaUnica(), ragioneSociale: 'Zone SRL', country: 'IT' },
      })
    ).id
    tenantCreati.push(t)
    return t
  }

  const mezzo = (t: string, targa = `ZN${randomUUID().slice(0, 6).toUpperCase()}`) =>
    owner.automezzo.create({ data: { tenantId: t, targa, creatoDa: randomUUID() } })

  const dati = (extra: Partial<DatiZona> = {}): DatiZona => ({
    nome: 'Nord',
    giorni: [1, 3, 5],
    codiciIstat: ['997001'],
    automezziIds: [],
    ...extra,
  })

  beforeAll(async () => {
    for (const c of COMUNI) {
      await owner.istatComune.upsert({ where: { code: c.code }, create: c, update: c })
    }
    app = creaPrismaServiceApplicativo({ transactionOptions: { timeout: 30000, maxWait: 30000 } })
    await app.onModuleInit()
    zone = new ZoneService(app)
    const [r] = await app.$queryRaw<{ u: string }[]>`SELECT current_user AS u`
    expect(r.u).toBe('wasteflow_app')
  })

  afterAll(async () => {
    await cancellaAziendeDiProva(owner, tenantCreati)
    await owner.$disconnect()
    await app.$disconnect()
  })

  it('crea: giorni in maschera, comuni con nome e provincia, mezzi con targa', async () => {
    const t = await azienda()
    const m2 = await mezzo(t, 'ZZ222ZZ')
    const m1 = await mezzo(t, 'AA111AA')
    const z = await zone.crea(
      t,
      dati({ codiciIstat: ['997002', '997001'], automezziIds: [m2.id, m1.id] })
    )
    expect(z).toEqual({
      id: z.id,
      nome: 'Nord',
      giorni: [1, 3, 5],
      comuni: [
        { codiceIstat: '997001', nome: 'Borgo Alfa', provincia: 'ZZ' },
        { codiceIstat: '997002', nome: 'Borgo Beta', provincia: 'ZZ' },
      ],
      automezziPreferiti: [
        { id: m1.id, targa: 'AA111AA' },
        { id: m2.id, targa: 'ZZ222ZZ' },
      ],
      versione: 1,
    })
    const [riga] = await owner.$queryRawUnsafe<{ g: number }[]>(
      `SELECT giorni_settimana::int AS g FROM zone_giro WHERE id = '${z.id}'`
    )
    expect(riga.g).toBe(21)
    expect(await zone.elenca(t)).toEqual([z])
  })

  it('elenco ordinato per nome', async () => {
    const t = await azienda()
    for (const [i, nome] of ['sud', 'Est', 'Nord'].entries()) {
      await zone.crea(t, dati({ nome, codiciIstat: [COMUNI[i].code] }))
    }
    expect((await zone.elenca(t)).map(z => z.nome)).toEqual(['Est', 'Nord', 'sud'])
  })

  it('un’azienda non vede e non tocca le zone dell’altra; lo stesso comune è libero', async () => {
    const a = await azienda()
    const b = await azienda()
    const z = await zone.crea(a, dati())
    expect(await zone.elenca(b)).toEqual([])
    await expect(zone.aggiorna(b, z.id, { ...dati(), versione: 1 })).rejects.toBeInstanceOf(
      ZonaNonTrovataError
    )
    await expect(zone.elimina(b, z.id)).rejects.toBeInstanceOf(ZonaNonTrovataError)
    await expect(zone.crea(b, dati())).resolves.toMatchObject({ nome: 'Nord' })
  })

  it('codice ISTAT inesistente e mezzo di un’altra azienda: dati non validi, niente scritto', async () => {
    const a = await azienda()
    const b = await azienda()
    const altrui = await mezzo(b)
    await expect(zone.crea(a, dati({ codiciIstat: ['999999'] }))).rejects.toBeInstanceOf(
      ZonaDatiNonValidiError
    )
    await expect(zone.crea(a, dati({ automezziIds: [altrui.id] }))).rejects.toBeInstanceOf(
      ZonaDatiNonValidiError
    )
    await expect(zone.crea(a, dati({ nome: ' ' }))).rejects.toThrow('Indica il nome della zona.')
    expect(await zone.elenca(a)).toEqual([])
  })

  it('comune già in un’altra zona: errore con il nome della zona, anche in modifica', async () => {
    const t = await azienda()
    await zone.crea(t, dati({ nome: 'Centro' }))
    await expect(zone.crea(t, dati({ nome: 'Sud' }))).rejects.toThrow(/Borgo Alfa.*«Centro»/)
    const sud = await zone.crea(t, dati({ nome: 'Sud', codiciIstat: ['997002'] }))
    await expect(
      zone.aggiorna(t, sud.id, { ...dati({ nome: 'Sud' }), versione: 1 })
    ).rejects.toBeInstanceOf(ComuneGiaInZonaError)
    // La modifica rifiutata non lascia tracce.
    expect((await zone.elenca(t))[1]).toEqual(sud)
  })

  it.each([
    ['vecchio poi nuovo', '997004', '997006'],
    ['nuovo poi vecchio', '997006', '997004'],
    ['due vecchi dello stesso comune', '997004', '997005'],
  ])('lo stesso comune non sta in due zone: %s', async (_caso, primo, secondo) => {
    const t = await azienda()
    await zone.crea(t, dati({ nome: 'Centro', codiciIstat: [primo] }))
    await expect(zone.crea(t, dati({ nome: 'Sud', codiciIstat: [secondo] }))).rejects.toThrow(
      /«Centro»/
    )
    const sud = await zone.crea(t, dati({ nome: 'Sud', codiciIstat: ['997002'] }))
    await expect(
      zone.aggiorna(t, sud.id, { ...dati({ nome: 'Sud', codiciIstat: [secondo] }), versione: 1 })
    ).rejects.toBeInstanceOf(ComuneGiaInZonaError)
  })

  it('zone già salvate con il vecchio e con il nuovo codice si salvano ancora', async () => {
    const t = await azienda()
    const a = await zone.crea(t, dati({ nome: 'A', codiciIstat: ['997004'] }))
    const b = await zone.crea(t, dati({ nome: 'B', codiciIstat: ['997002'] }))
    // Come dati precedenti alla sostituzione: il nuovo codice è già nella seconda zona.
    await owner.$executeRawUnsafe(
      `UPDATE zone_giro_comuni SET codice_istat = '997006' WHERE zona_id = '${b.id}'`
    )
    await expect(
      zone.aggiorna(t, a.id, { ...dati({ nome: 'A1', codiciIstat: ['997004'] }), versione: 1 })
    ).resolves.toMatchObject({ comuni: [{ codiceIstat: '997004', nome: 'Borgo Vecchio' }] })
    await expect(
      zone.aggiorna(t, b.id, { ...dati({ nome: 'B1', codiciIstat: ['997006'] }), versione: 1 })
    ).resolves.toMatchObject({ nome: 'B1' })
  })

  it('nella stessa zona vecchio e nuovo possono stare insieme', async () => {
    const t = await azienda()
    const z = await zone.crea(t, dati({ codiciIstat: ['997004'] }))
    await expect(
      zone.aggiorna(t, z.id, { ...dati({ codiciIstat: ['997004', '997006'] }), versione: 1 })
    ).resolves.toMatchObject({ versione: 2 })
  })

  it('due salvataggi insieme, col codice vecchio e col nuovo: il secondo aspetta ed è rifiutato', async () => {
    const t = await azienda()
    const altra = await zone.crea(t, dati({ nome: 'Veloce', codiciIstat: [] }))
    let lancio!: Promise<unknown>
    let finito = false
    // La prima transazione ha il lock dell'azienda e il codice nuovo non ancora confermato.
    await owner.$transaction(
      async tx => {
        await tx.$executeRawUnsafe(
          `SELECT pg_advisory_xact_lock(hashtextextended('zone_giro:${t}', 0))`
        )
        await tx.$executeRawUnsafe(
          `INSERT INTO zone_giro_comuni (zona_id, tenant_id, codice_istat)
           VALUES ('${altra.id}', '${t}', '997006')`
        )
        lancio = zone
          .crea(t, dati({ nome: 'Lenta', codiciIstat: ['997004'] }))
          .then(
            () => null,
            (e: unknown) => e
          )
          .finally(() => (finito = true))
        for (let i = 0; i < 300 && !finito; i++) {
          const [r] = await owner.$queryRawUnsafe<{ n: number }[]>(
            `SELECT count(*)::int AS n FROM pg_stat_activity
              WHERE datname = current_database() AND wait_event = 'advisory'`
          )
          if (r.n > 0) return
          await new Promise(res => setTimeout(res, 50))
        }
      },
      { timeout: 30000, maxWait: 30000 }
    )
    expect(await lancio).toBeInstanceOf(ComuneGiaInZonaError)
  })

  it('nome già usato, senza distinguere le maiuscole', async () => {
    const t = await azienda()
    await zone.crea(t, dati())
    await expect(
      zone.crea(t, dati({ nome: 'NORD', codiciIstat: ['997002'] }))
    ).rejects.toBeInstanceOf(ZonaNomeDuplicatoError)
  })

  it('modifica con nome E comune già presi: vale l’errore del nome, che è quello violato', async () => {
    const t = await azienda()
    await zone.crea(t, dati({ nome: 'Centro' }))
    const sud = await zone.crea(t, dati({ nome: 'Sud', codiciIstat: ['997002'] }))
    await expect(
      zone.aggiorna(t, sud.id, { ...dati({ nome: 'CENTRO' }), versione: 1 })
    ).rejects.toBeInstanceOf(ZonaNomeDuplicatoError)
  })

  it('corsa: il comune è preso da un altro dopo il controllo → stesso errore, non un guasto', async () => {
    const t = await azienda()
    const altra = await zone.crea(t, dati({ nome: 'Veloce', codiciIstat: [] }))
    let lancio!: Promise<unknown>
    await owner.$transaction(
      async tx => {
        await tx.$executeRawUnsafe(
          `INSERT INTO zone_giro_comuni (zona_id, tenant_id, codice_istat)
           VALUES ('${altra.id}', '${t}', '997001')`
        )
        lancio = zone.crea(t, dati({ nome: 'Lenta' })).catch(e => e)
        // Si aspetta che l'inserimento del servizio resti in coda sull'indice unico.
        for (let i = 0; i < 300; i++) {
          const [r] = await owner.$queryRawUnsafe<{ n: number }[]>(
            `SELECT count(*)::int AS n FROM pg_stat_activity
              WHERE datname = current_database() AND wait_event_type = 'Lock'
                AND query ILIKE '%zone_giro_comuni%'`
          )
          if (r.n > 0) return
          await new Promise(res => setTimeout(res, 50))
        }
        throw new Error('il servizio non è mai rimasto in attesa')
      },
      { timeout: 30000, maxWait: 30000 }
    )
    const errore = (await lancio) as Error
    expect(errore).toBeInstanceOf(ComuneGiaInZonaError)
    expect(errore.message).toContain('«Veloce»')
    expect((await zone.elenca(t)).map(z => z.nome)).toEqual(['Veloce'])
  })

  it('aggiorna sostituisce comuni e mezzi e alza la versione; versione vecchia rifiutata', async () => {
    const t = await azienda()
    const m = await mezzo(t)
    const z = await zone.crea(t, dati({ automezziIds: [m.id] }))
    const nuova = await zone.aggiorna(t, z.id, {
      ...dati({ nome: 'Sud', giorni: [7], codiciIstat: ['997003'] }),
      versione: 1,
    })
    expect(nuova).toMatchObject({
      nome: 'Sud',
      giorni: [7],
      versione: 2,
      comuni: [{ codiceIstat: '997003' }],
      automezziPreferiti: [],
    })
    await expect(zone.aggiorna(t, z.id, { ...dati(), versione: 1 })).rejects.toBeInstanceOf(
      ZonaModificataError
    )
    expect(await zone.elenca(t)).toEqual([nuova])
  })

  it('elimina cancella anche comuni e mezzi preferiti', async () => {
    const t = await azienda()
    const m = await mezzo(t)
    const z = await zone.crea(t, dati({ automezziIds: [m.id] }))
    await zone.elimina(t, z.id)
    for (const tabella of ['zone_giro', 'zone_giro_comuni', 'zone_giro_automezzi']) {
      const [r] = await owner.$queryRawUnsafe<{ n: number }[]>(
        `SELECT count(*)::int AS n FROM ${tabella} WHERE tenant_id = '${t}'`
      )
      expect({ tabella, n: r.n }).toEqual({ tabella, n: 0 })
    }
    await expect(zone.elimina(t, z.id)).rejects.toBeInstanceOf(ZonaNonTrovataError)
  })
})
