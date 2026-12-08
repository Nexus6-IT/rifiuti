/**
 * Script di correzione dei riferimenti sporchi (G9, pila 7) contro un Postgres reale. Lettura e scrittura COME
 * `wasteflow_sistema` (il ruolo di produzione: vede tutte le aziende), la scrittura dentro il `TenantContext`.
 * La logica e' in `correggi-riferimenti-parti.ts`; la CLI in `scripts/` e' un involucro sottile.
 */
import { PrismaClient } from '@prisma/client'
import { urlComeRuolo } from '../../infrastructure/database/client-come-ruolo'
import { eDatabaseDiTestLocale } from '../../test-support/database-di-test'

const urlProprietario =
  process.env.DATABASE_URL ??
  'postgresql://wasteflow:wasteflow_ci@127.0.0.1:55671/wasteflow_ci?schema=public'
const urlApp = urlComeRuolo(
  'wasteflow_app',
  process.env.DB_APP_PASSWORD ?? 'wasteflow_app_dev',
  urlProprietario
)
const urlSistema = urlComeRuolo(
  'wasteflow_sistema',
  process.env.DB_SISTEMA_PASSWORD ?? 'wasteflow_sistema_dev',
  urlProprietario
)
process.env.DATABASE_URL = urlSistema

import { FIR } from '../../domain/fir/aggregates/fir.aggregate'
import { FIRPrismaRepository } from '../../infrastructure/persistence/fir-prisma.repository'
import {
  creaPrismaServiceApplicativo,
  PrismaService,
} from '../../infrastructure/persistence/prisma.service'
import { cancellaAziendeDiProva } from '../../test-support/cancella-azienda-di-prova'
import {
  CF_PERSONA_VALIDO,
  creaDittaConRuolo,
  partitaIvaUnica,
} from '../../test-support/anagrafiche-di-test'
import { censisci, correggiRiferimentiPartiFir, leggiArgomenti } from './correggi-riferimenti-parti'

describe('correggi-riferimenti-parti - Postgres reale', () => {
  const owner = new PrismaClient({ datasourceUrl: urlProprietario })
  const sistema = new PrismaClient({ datasourceUrl: urlSistema })
  const clientApp = new PrismaClient({ datasourceUrl: urlApp })
  let app: PrismaService
  const tenantCreati: string[] = []
  let n = 0

  async function azienda() {
    const suffisso = `${Date.now()}${++n}`.slice(-9)
    const t = await owner.tenant.create({
      data: { partitaIva: `CR${suffisso}`, ragioneSociale: 'Correzione SRL', country: 'IT' },
    })
    tenantCreati.push(t.id)
    const u = await owner.user.create({
      data: {
        tenantId: t.id,
        keycloakId: `kc-cr-${suffisso}`,
        fiscalCode: 'RSSMRA80A01H501U',
        firstName: 'Mario',
        lastName: 'Rossi',
        email: `cr-${suffisso}@example.com`,
        role: 'OPERATOR',
      },
    })
    return { tenantId: t.id, userId: u.id }
  }

  async function fir(
    az: { tenantId: string; userId: string },
    o: {
      piva: string
      cf?: string
      status?: 'DRAFT' | 'AWAITING_CARRIER' | 'COMPLETED' | 'CANCELLED'
    }
  ): Promise<string> {
    const f = FIR.create({
      produttoreId: '',
      rifiuto: { cerCode: '150101', quantita: 5 },
      trasportatoreId: '',
      destinatarioId: '',
      tenantId: az.tenantId,
      creatoDaUserId: az.userId,
      produttore: {
        ragioneSociale: 'Produttore firmato',
        partitaIva: o.piva,
        codiceFiscale: o.cf,
        indirizzo: 'Via 1',
      },
      trasportatore: {
        ragioneSociale: 'Trasp',
        partitaIva: partitaIvaUnica(),
        targaVeicolo: 'AB123CD',
      },
      destinatario: { ragioneSociale: 'Dest', partitaIva: partitaIvaUnica(), indirizzo: 'Via 2' },
    })
    await new FIRPrismaRepository(
      Object.create(owner, { db: { value: owner } }) as never,
      owner as never
    ).save(f)
    await owner.fIR.update({
      where: { id: f.id },
      data: { status: o.status ?? 'AWAITING_CARRIER' },
    })
    return f.id
  }

  const riga = (id: string) => owner.fIR.findUniqueOrThrow({ where: { id } })
  const sporcheDi = async (ids: string[]) =>
    (await censisci(owner)).filter(r => ids.includes(r.tenantId))

  beforeAll(() => {
    expect(eDatabaseDiTestLocale(urlProprietario)).toBe(true)
    app = creaPrismaServiceApplicativo()
  })

  afterAll(async () => {
    if (tenantCreati.length > 0) {
      const where = { tenantId: { in: tenantCreati } }
      await owner.fIR.deleteMany({ where })
      await owner.user.deleteMany({ where })
      await cancellaAziendeDiProva(owner, tenantCreati)
    }
    await owner.$disconnect()
    await clientApp.$disconnect()
    await sistema.$disconnect()
  })

  /** Quattro FIR sporchi nei casi che contano e uno pulito. */
  async function scenario() {
    const az = await azienda()
    const pivaUnica = partitaIvaUnica()
    const pivaDoppia = partitaIvaUnica()
    const unica = await creaDittaConRuolo(owner, az.tenantId, 'PRODUTTORE', {
      partitaIva: pivaUnica,
    })
    // Due candidate valide per lo stesso snapshot: una per partita IVA, una per codice fiscale.
    await creaDittaConRuolo(owner, az.tenantId, 'PRODUTTORE', { partitaIva: pivaDoppia })
    await creaDittaConRuolo(owner, az.tenantId, 'PRODUTTORE', {
      partitaIva: null,
      codiceFiscale: CF_PERSONA_VALIDO,
    })
    const sporcoUnico = await fir(az, { piva: pivaUnica })
    const sporcoDoppio = await fir(az, { piva: pivaDoppia, cf: CF_PERSONA_VALIDO })
    const sporcoNessuno = await fir(az, { piva: partitaIvaUnica() })
    const sporcoBozza = await fir(az, { piva: pivaUnica, status: 'DRAFT' })
    const sporcoAnnullato = await fir(az, { piva: pivaUnica, status: 'COMPLETED' })
    await owner.fIR.update({
      where: { id: sporcoAnnullato },
      data: { rentriStatoFormulario: 'Annullato', producerId: az.tenantId },
    })
    const pulito = await fir(az, { piva: pivaUnica })
    await owner.fIR.update({ where: { id: pulito }, data: { producerId: unica.ruoloId } })
    // Riferimenti sporchi: id di azienda e id di utente, come scriveva il codice vecchio.
    await owner.fIR.update({ where: { id: sporcoUnico }, data: { producerId: az.tenantId } })
    await owner.fIR.update({ where: { id: sporcoDoppio }, data: { producerId: az.userId } })
    await owner.fIR.update({ where: { id: sporcoNessuno }, data: { producerId: az.tenantId } })
    await owner.fIR.update({ where: { id: sporcoBozza }, data: { producerId: az.userId } })
    return {
      az,
      unica,
      sporcoUnico,
      sporcoDoppio,
      sporcoNessuno,
      sporcoBozza,
      sporcoAnnullato,
      pulito,
    }
  }

  it('di default non scrive nulla e riporta cosa farebbe', async () => {
    const s = await scenario()
    const ids = [
      s.sporcoUnico,
      s.sporcoDoppio,
      s.sporcoNessuno,
      s.sporcoBozza,
      s.sporcoAnnullato,
      s.pulito,
    ]
    const prima = await Promise.all(ids.map(riga))
    const logPrima = await owner.activityLog.count({ where: { tenantId: s.az.tenantId } })

    const r = await correggiRiferimentiPartiFir({ lettura: sistema, applica: false })

    expect(r.applicato).toBe(false)
    expect(await Promise.all(ids.map(riga))).toEqual(prima)
    expect(await owner.activityLog.count({ where: { tenantId: s.az.tenantId } })).toBe(logPrima)
    const mie = r.righe.filter(x => x.tenantId === s.az.tenantId)
    expect(mie).toHaveLength(5)
    const esiti = Object.fromEntries(mie.map(x => [x.firId, x.esito]))
    // L'anteprima usa le regole dell'applica: la bozza modificabile non verra' ricollegata.
    expect(esiti[s.sporcoUnico]).toBe('DA_AZZERARE_E_RICOLLEGARE')
    expect(esiti[s.sporcoDoppio]).toBe('DA_AZZERARE_SOLO')
    expect(esiti[s.sporcoNessuno]).toBe('DA_AZZERARE_SOLO')
    expect(esiti[s.sporcoBozza]).toBe('DA_AZZERARE_SOLO')
    expect(mie.find(x => x.firId === s.sporcoUnico)).toMatchObject({
      riferimentoE: 'tenant_id',
      candidate: 1,
      candidataId: s.unica.ruoloId,
    })
    expect(mie.find(x => x.firId === s.sporcoDoppio)).toMatchObject({
      riferimentoE: 'users.id',
      riferimentoPrecedente: s.az.userId,
      candidate: 0,
      candidataId: null,
    })
    expect(mie.find(x => x.firId === s.pulito)).toBeUndefined()
  })

  it('con --applica azzera, ricollega solo la corrispondenza unica e il censimento dopo da 0', async () => {
    const s = await scenario()
    const prima = {
      unico: await riga(s.sporcoUnico),
      pulito: await riga(s.pulito),
    }

    const r = await correggiRiferimentiPartiFir({ lettura: sistema, scrittura: app, applica: true })

    const per = (id: string) => r.righe.find(x => x.firId === id)?.esito
    expect(per(s.sporcoUnico)).toBe('AZZERATO_E_RICOLLEGATO')
    // corrispondenza parziale (Gruppo IVA): non si ricollega da sola, lo decide l'utente
    expect(per(s.sporcoDoppio)).toBe('AZZERATO_NESSUNA_CANDIDATA')
    expect(per(s.sporcoAnnullato)).toBe('SALTATO_ANNULLATO')
    expect(per(s.sporcoNessuno)).toBe('AZZERATO_NESSUNA_CANDIDATA')
    expect(per(s.sporcoBozza)).toBe('AZZERATO_STATO_NON_AMMESSO')
    expect(per(s.pulito)).toBeUndefined()

    expect((await riga(s.sporcoUnico)).producerId).toBe(s.unica.ruoloId)
    expect((await riga(s.sporcoDoppio)).producerId).toBeNull()
    // Un documento annullato all'ente non si tocca, nemmeno per ripulirlo.
    expect((await riga(s.sporcoAnnullato)).producerId).toBe(s.az.tenantId)
    expect((await riga(s.sporcoNessuno)).producerId).toBeNull()
    expect((await riga(s.sporcoBozza)).producerId).toBeNull()
    // Il FIR pulito e lo snapshot di quello ricollegato non cambiano.
    expect(await riga(s.pulito)).toEqual(prima.pulito)
    const dopoUnico = await riga(s.sporcoUnico)
    expect(dopoUnico.producerName).toBe(prima.unico.producerName)
    expect(dopoUnico.producerPartitaIva).toBe(prima.unico.producerPartitaIva)
    expect(dopoUnico.versione).toBe(prima.unico.versione + 2) // azzeramento + collegamento

    const azioni = (
      await owner.activityLog.findMany({
        where: { firId: s.sporcoUnico },
        orderBy: { createdAt: 'asc' },
      })
    ).map(a => a.action)
    expect(azioni).toEqual(['FIR_RIFERIMENTO_PARTE_AZZERATO', 'FIR_PARTE_COLLEGATA_ANAGRAFICA'])
    const azzeramento = await owner.activityLog.findFirstOrThrow({
      where: { firId: s.sporcoUnico, action: 'FIR_RIFERIMENTO_PARTE_AZZERATO' },
    })
    expect(azzeramento.metadata).toMatchObject({ riferimentoPrecedente: s.az.tenantId })

    // Restano solo gli annullati (documenti chiusi, non toccati).
    expect((await sporcheDi([s.az.tenantId])).map(r => r.firId)).toEqual([s.sporcoAnnullato])

    // Idempotente: una seconda esecuzione non trova piu' nulla in queste aziende.
    const di_nuovo = await correggiRiferimentiPartiFir({
      lettura: sistema,
      scrittura: app,
      applica: true,
    })
    expect(di_nuovo.righe.filter(x => x.tenantId === s.az.tenantId).map(x => x.esito)).toEqual([
      'SALTATO_ANNULLATO',
    ])
  })

  it('un errore a meta giro annulla solo quella riga: le altre si correggono e il rapporto c e', async () => {
    const az = await azienda()
    const piva = [partitaIvaUnica(), partitaIvaUnica(), partitaIvaUnica()]
    const dit: Array<{ ruoloId: string }> = []
    const firs: string[] = []
    for (const p of piva) {
      dit.push(await creaDittaConRuolo(owner, az.tenantId, 'PRODUTTORE', { partitaIva: p }))
      const id = await fir(az, { piva: p })
      await owner.fIR.update({ where: { id }, data: { producerId: az.tenantId } })
      firs.push(id)
    }
    const prima = await riga(firs[1])

    const r = await correggiRiferimentiPartiFir({
      lettura: sistema,
      scrittura: app,
      applica: true,
      // guasto forzato sulla seconda riga, DOPO l'azzeramento e prima del ricollegamento
      provaInTransazione: async rg => {
        if (rg.firId === firs[1])
          throw Object.assign(new Error('guasto con dato 12345678903'), { code: 'GUASTO_PROVA' })
      },
    })

    const per = (id: string) => r.righe.find(x => x.firId === id)
    expect(per(firs[0])?.esito).toBe('AZZERATO_E_RICOLLEGATO')
    expect(per(firs[2])?.esito).toBe('AZZERATO_E_RICOLLEGATO')
    expect(per(firs[1])).toMatchObject({ esito: 'ERRORE', errore: 'GUASTO_PROVA' })
    expect(r.errori).toBe(1)
    // Nessun messaggio ne identificativo nel rapporto.
    expect(JSON.stringify(r)).not.toContain('12345678903')
    // La riga in errore e rimasta IDENTICA (azzeramento annullato), non azzerata a meta.
    expect(await riga(firs[1])).toEqual(prima)
    expect((await riga(firs[0])).producerId).toBe(dit[0].ruoloId)
    expect((await riga(firs[2])).producerId).toBe(dit[2].ruoloId)
    expect(await owner.activityLog.count({ where: { firId: firs[1] } })).toBe(0)

    // Alla esecuzione dopo la riga si ritrova e si corregge.
    const dopo = await correggiRiferimentiPartiFir({
      lettura: sistema,
      scrittura: app,
      applica: true,
    })
    expect(dopo.righe.find(x => x.firId === firs[1])?.esito).toBe('AZZERATO_E_RICOLLEGATO')
  })

  it('con un ruolo che non vede le aziende (RLS) si ferma invece di dichiarare 0 sporchi', async () => {
    await expect(
      correggiRiferimentiPartiFir({ lettura: clientApp, applica: false })
    ).rejects.toThrow(/plausibilita/)
  })

  describe('argomenti', () => {
    it('senza argomenti e in sola verifica', () => {
      expect(leggiArgomenti([])).toEqual({ applica: false, rapporto: null })
      expect(leggiArgomenti(['--verifica'])).toEqual({ applica: false, rapporto: null })
    })
    it('--applica e esplicito, il rapporto e opzionale', () => {
      expect(leggiArgomenti(['--applica', '--rapporto=/tmp/r.json'])).toEqual({
        applica: true,
        rapporto: '/tmp/r.json',
      })
    })
    it('rifiuta combinazioni e argomenti sconosciuti', () => {
      expect(() => leggiArgomenti(['--applica', '--verifica'])).toThrow()
      expect(() => leggiArgomenti(['--force'])).toThrow()
      expect(() => leggiArgomenti(['--rapporto='])).toThrow()
    })
  })
})
