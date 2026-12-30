/** Depositi per trasportatore contro un Postgres reale, collegato COME `wasteflow_app`. */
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
import { creaDittaConRuolo, partitaIvaUnica } from '../../../test-support/anagrafiche-di-test'
import { cancellaAziendeDiProva } from '../../../test-support/cancella-azienda-di-prova'
import { nelContestoTenant } from '../../pese/nel-contesto-tenant'
import { DepositiService } from './depositi.service'
import { trasportatoriDellAzienda } from './trasportatori-azienda'
import { DepositoDatiNonValidiError, TrasportatoreSenzaDepositoError } from './zone.tipi'

describe('Depositi — Postgres reale, ruolo wasteflow_app', () => {
  const owner = new PrismaClient({ datasourceUrl: urlProprietario })
  let app: PrismaService
  let depositi: DepositiService
  const tenantCreati: string[] = []

  async function azienda() {
    const partitaIva = partitaIvaUnica()
    const t = (
      await owner.tenant.create({
        data: { partitaIva, ragioneSociale: 'Depositi SRL', country: 'IT' },
      })
    ).id
    tenantCreati.push(t)
    return { t, partitaIva }
  }

  const trasportatore = (t: string, ragioneSociale: string, partitaIva?: string) =>
    creaDittaConRuolo(owner, t, 'TRASPORTATORE', { ragioneSociale, partitaIva })

  const mezzo = (t: string, trasportatoreId: string | null, attivo = true) =>
    owner.automezzo.create({
      data: {
        tenantId: t,
        targa: `DP${randomUUID().slice(0, 6).toUpperCase()}`,
        trasportatoreId,
        attivo,
        creatoDa: randomUUID(),
      },
    })

  const altraSede = async (t: string, dittaId: string, attiva = true) =>
    (
      await owner.sedeDitta.create({
        data: {
          tenantId: t,
          dittaId,
          denominazione: 'Piazzale',
          via: 'Via Po',
          civico: '7',
          cap: '10100',
          comune: 'Torino',
          provincia: 'TO',
          attiva,
        },
      })
    ).id

  beforeAll(async () => {
    app = creaPrismaServiceApplicativo({ transactionOptions: { timeout: 30000, maxWait: 30000 } })
    await app.onModuleInit()
    depositi = new DepositiService(app)
    const [r] = await app.$queryRaw<{ u: string }[]>`SELECT current_user AS u`
    expect(r.u).toBe('wasteflow_app')
  })

  afterAll(async () => {
    await cancellaAziendeDiProva(owner, tenantCreati)
    await owner.$disconnect()
    await app.$disconnect()
  })

  it('compaiono il principale e chi ha un mezzo attivo, non gli altri', async () => {
    const { t, partitaIva } = await azienda()
    const principale = await trasportatore(t, 'Casa', partitaIva)
    const conMezzo = await trasportatore(t, 'Con mezzo')
    const senza = await trasportatore(t, 'Senza mezzi')
    const fermo = await trasportatore(t, 'Solo mezzo fermo')
    await mezzo(t, conMezzo.ruoloId)
    await mezzo(t, fermo.ruoloId, false)
    await mezzo(t, null)

    const funzione = await nelContestoTenant(t, () =>
      app.$transaction(tx => trasportatoriDellAzienda(tx, t))
    )
    expect(funzione).toEqual(
      [
        { id: principale.ruoloId, principale: true, depositoSedeId: principale.sedeId },
        { id: conMezzo.ruoloId, principale: false, depositoSedeId: conMezzo.sedeId },
      ].sort((a, b) => (a.id < b.id ? -1 : 1))
    )

    const elenco = await depositi.elenca(t)
    expect(elenco.map(d => d.trasportatoreId)).toEqual([principale.ruoloId, conMezzo.ruoloId])
    expect(elenco[0]).toEqual({
      trasportatoreId: principale.ruoloId,
      ragioneSociale: 'Casa',
      sedeId: principale.sedeId,
      indirizzo: 'Via Roma 1, 00100 Roma (RM)',
      predefinito: true,
      sediDisponibili: [{ id: principale.sedeId, etichetta: 'Via Roma 1, 00100 Roma (RM)' }],
    })
    expect(elenco.map(d => d.trasportatoreId)).not.toContain(senza.ruoloId)
  })

  it('si sceglie una sede della ditta; null torna alla principale', async () => {
    const { t } = await azienda()
    const tr = await trasportatore(t, 'Trasporti')
    await mezzo(t, tr.ruoloId)
    const piazzale = await altraSede(t, tr.dittaId)

    const scelto = await depositi.imposta(t, tr.ruoloId, piazzale)
    expect(scelto).toMatchObject({
      sedeId: piazzale,
      predefinito: false,
      indirizzo: 'Via Po 7, 10100 Torino (TO)',
    })
    expect(scelto.sediDisponibili).toContainEqual({
      id: piazzale,
      etichetta: 'Piazzale - Via Po 7, 10100 Torino (TO)',
    })
    expect(
      await nelContestoTenant(t, () => app.$transaction(tx => trasportatoriDellAzienda(tx, t)))
    ).toEqual([{ id: tr.ruoloId, principale: false, depositoSedeId: piazzale }])

    await expect(depositi.imposta(t, tr.ruoloId, null)).resolves.toMatchObject({
      sedeId: tr.sedeId,
      predefinito: true,
    })
  })

  it('sede di un’altra ditta o non attiva: rifiutata', async () => {
    const { t } = await azienda()
    const tr = await trasportatore(t, 'Trasporti')
    const altra = await trasportatore(t, 'Altra')
    await mezzo(t, tr.ruoloId)
    const chiusa = await altraSede(t, tr.dittaId, false)
    for (const sede of [altra.sedeId, chiusa, randomUUID()]) {
      await expect(depositi.imposta(t, tr.ruoloId, sede)).rejects.toBeInstanceOf(
        DepositoDatiNonValidiError
      )
    }
  })

  it('trasportatore senza mezzi o di un’altra azienda: non trovato', async () => {
    const { t } = await azienda()
    const b = await azienda()
    const senza = await trasportatore(t, 'Senza mezzi')
    const altrui = await trasportatore(b.t, 'Altrui')
    await mezzo(b.t, altrui.ruoloId)
    for (const id of [senza.ruoloId, altrui.ruoloId]) {
      await expect(depositi.imposta(t, id, null)).rejects.toBeInstanceOf(
        TrasportatoreSenzaDepositoError
      )
    }
    expect(await depositi.elenca(t)).toEqual([])
  })
})
