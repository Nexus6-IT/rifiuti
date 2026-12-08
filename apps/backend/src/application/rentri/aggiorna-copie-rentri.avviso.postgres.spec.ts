/**
 * Avviso «copie RENTRI da gestire» contro un Postgres reale, collegato COME `wasteflow_app` (RLS): il valore dell'enum
 * `notification_type`, una notifica per cambio dei conteggi, solo agli ADMIN, nessun dato del FIR e nessun doppione
 * quando due giri partono insieme.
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

import { TenantContext } from '../../core/context/tenant-context'
import { FIR } from '../../domain/fir/aggregates/fir.aggregate'
import { CopieRentriPrismaRepository } from '../../infrastructure/persistence/copie-rentri.repository'
import { CopieCartaceeRentriPrismaRepository } from '../../infrastructure/persistence/copie-cartacee-rentri.repository'
import { FIRPrismaRepository } from '../../infrastructure/persistence/fir-prisma.repository'
import {
  PrismaService,
  creaPrismaServiceApplicativo,
} from '../../infrastructure/persistence/prisma.service'
import { partitaIvaUnica } from '../../test-support/anagrafiche-di-test'
import {
  AvvisoCopieRentri,
  VistaSenzaFirLocaleInMemoria,
  VistaSenzaFirLocaleNonDisponibile,
} from './aggiorna-copie-rentri.avviso'

describe('Avviso copie RENTRI da gestire — Postgres reale, ruolo wasteflow_app', () => {
  const owner = new PrismaClient({ datasourceUrl: urlProprietario })
  let app: PrismaService
  let digitali: CopieRentriPrismaRepository
  let cartacee: CopieCartaceeRentriPrismaRepository
  const logger = { setContext: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() }
  const tenantCreati: string[] = []
  const REG = '11111111-1111-4111-8111-111111111111'

  interface Azienda {
    t: string
    fir: string
    admin: string
    operatore: string
  }

  async function utente(t: string, role: 'ADMIN' | 'OPERATOR'): Promise<string> {
    const sigla = partitaIvaUnica()
    return (
      await owner.user.create({
        data: {
          tenantId: t,
          keycloakId: `kc-av-${sigla}`,
          fiscalCode: `AVU${sigla}`.slice(0, 16),
          firstName: 'Prova',
          lastName: 'Avviso',
          email: `av-${sigla}@example.test`,
          role,
        },
      })
    ).id
  }

  async function azienda(): Promise<Azienda> {
    const t = (
      await owner.tenant.create({
        data: { partitaIva: partitaIvaUnica(), ragioneSociale: 'Avviso SRL', country: 'IT' },
      })
    ).id
    tenantCreati.push(t)
    const admin = await utente(t, 'ADMIN')
    const operatore = await utente(t, 'OPERATOR')
    const fir = FIR.create({
      produttoreId: REG,
      rifiuto: { cerCode: '150101', quantita: 100 },
      trasportatoreId: REG,
      destinatarioId: REG,
      tenantId: t,
      creatoDaUserId: admin,
    } as any)
    await new FIRPrismaRepository(owner as any, owner as any).save(fir)
    return { t, fir: fir.id, admin, operatore }
  }

  const nelTenant = <R>(tenantId: string, fn: () => Promise<R>) =>
    TenantContext.run({ tenantId }, async () => await fn())

  /** La vista dell'azienda e' gia' stata scritta da un giro completo (altrimenti l'avviso non valuta). */
  const avviso = async (t: string, vista = new VistaSenzaFirLocaleInMemoria()) => {
    if ((await vista.leggi(t)) === null) await vista.salva(t, [])
    return new AvvisoCopieRentri(app, vista, logger as never)
  }

  const notifiche = (t: string) =>
    owner.notification.findMany({ where: { tenantId: t, type: 'COPIE_RENTRI_DA_GESTIRE' } })

  let progressivo = 0
  const digitale = (a: Azienda, ruolo: 'PRODUTTORE' | 'TRASPORTATORE' | 'INTERMEDIARIO') =>
    nelTenant(a.t, () =>
      digitali.registra(a.t, {
        firId: a.fir,
        numeroFir: 'ABCD 123456 X',
        ruolo,
        stato: 'DA_CONFERMARE',
        identificativoEnte: `d-${++progressivo}`,
      })
    )
  const cartacea = (a: Azienda, firId: string | null) =>
    nelTenant(a.t, () =>
      cartacee.registra(a.t, {
        firId,
        numeroFir: `NUM${++progressivo}`,
        verso: 'RICEVUTA',
        ruolo: 'PRODUTTORE',
        stato: 'DA_CONFERMARE',
        identificativoEnte: `c-${progressivo}`,
      })
    )

  beforeAll(async () => {
    app = creaPrismaServiceApplicativo()
    await app.onModuleInit()
    digitali = new CopieRentriPrismaRepository(app)
    cartacee = new CopieCartaceeRentriPrismaRepository(app)
  })

  afterAll(async () => {
    for (const t of tenantCreati) {
      try {
        await owner.notification.deleteMany({ where: { tenantId: t } })
        await owner.firCopiaCartaceaRentri.deleteMany({ where: { tenantId: t } })
        await owner.fIR.deleteMany({ where: { tenantId: t } })
        await owner.user.deleteMany({ where: { tenantId: t } })
        await owner.tenant.delete({ where: { id: t } })
      } catch (e) {
        console.error(`pulizia avviso copie: azienda ${t} non cancellata`, e)
      }
    }
    await owner.$disconnect()
    await app.$disconnect()
  })

  it("l'enum notification_type contiene COPIE_RENTRI_DA_GESTIRE", async () => {
    const r = await owner.$queryRawUnsafe<{ enumlabel: string }[]>(
      `SELECT e.enumlabel FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid WHERE t.typname = 'notification_type'`
    )
    expect(r.map(x => x.enumlabel)).toContain('COPIE_RENTRI_DA_GESTIRE')
  })

  it('senza copie da gestire non crea niente', async () => {
    const a = await azienda()
    expect(await nelTenant(a.t, async () => (await avviso(a.t)).valuta(a.t))).toBe(0)
    expect(await notifiche(a.t)).toHaveLength(0)
  })

  it('crea una notifica per ADMIN, solo con i conteggi, e non la ripete se non cambia niente', async () => {
    const a = await azienda()
    await digitale(a, 'PRODUTTORE')
    await digitale(a, 'TRASPORTATORE')
    await cartacea(a, a.fir)
    await cartacea(a, null)
    const vista = new VistaSenzaFirLocaleInMemoria()
    await vista.salva(a.t, [{ numeroFir: 'ZZZ999', identificativoEnte: 'x', ruolo: 'PRODUTTORE' }])
    const servizio = await avviso(a.t, vista)

    expect(await nelTenant(a.t, () => servizio.valuta(a.t))).toBe(1)
    const n = await notifiche(a.t)
    expect(n).toHaveLength(1)
    expect(n[0].userId).toBe(a.admin)
    expect(n[0].severity).toBe('WARNING')
    expect(n[0].message).toContain('2 copie digitali')
    expect(n[0].message).toContain('1 copia cartacea')
    expect(n[0].message).toContain('2 copie senza FIR')
    // nessun dato del FIR
    expect(n[0].message + n[0].title).not.toMatch(/ZZZ999|NUM|ABCD/)

    expect(await nelTenant(a.t, () => servizio.valuta(a.t))).toBe(0)
    expect(await notifiche(a.t)).toHaveLength(1)
  })

  it('una nuova notifica solo quando i conteggi cambiano; tornati a zero, un nuovo giro riavvisa', async () => {
    const a = await azienda()
    await digitale(a, 'PRODUTTORE')
    const servizio = await avviso(a.t)
    expect(await nelTenant(a.t, () => servizio.valuta(a.t))).toBe(1)
    await digitale(a, 'TRASPORTATORE')
    expect(await nelTenant(a.t, () => servizio.valuta(a.t))).toBe(1)
    expect(await notifiche(a.t)).toHaveLength(2)

    await owner.firCopiaRentri.deleteMany({ where: { tenantId: a.t } })
    expect(await nelTenant(a.t, () => servizio.valuta(a.t))).toBe(0)
    await digitale(a, 'PRODUTTORE')
    await digitale(a, 'TRASPORTATORE')
    // stessi conteggi dell'ultima volta, ma in mezzo e' tornato tutto a posto: e' un fatto nuovo
    expect(await nelTenant(a.t, () => servizio.valuta(a.t))).toBe(1)
  })

  it('due giri insieme producono una sola notifica', async () => {
    const a = await azienda()
    await digitale(a, 'PRODUTTORE')
    const servizio = await avviso(a.t)
    const esiti = await Promise.all(
      [1, 2, 3, 4].map(() => nelTenant(a.t, () => servizio.valuta(a.t)))
    )
    expect(esiti.reduce((s, x) => s + x, 0)).toBe(1)
    expect(await notifiche(a.t)).toHaveLength(1)
  })

  it('non avvisa gli altri ruoli e non guarda le copie di un’altra azienda', async () => {
    const a = await azienda()
    const b = await azienda()
    await digitale(b, 'PRODUTTORE')
    expect(await nelTenant(a.t, async () => (await avviso(a.t)).valuta(a.t))).toBe(0)
    await nelTenant(b.t, async () => (await avviso(b.t)).valuta(b.t))
    expect((await notifiche(b.t)).map(n => n.userId)).toEqual([b.admin])
    expect(await notifiche(a.t)).toHaveLength(0)
  })

  it('vista assente o scaduta (null): non valuta, non avvisa e non tocca la firma', async () => {
    const a = await azienda()
    await digitale(a, 'PRODUTTORE')
    const vista = new VistaSenzaFirLocaleInMemoria() // mai salvata
    const servizio = new AvvisoCopieRentri(app, vista, logger as never)
    expect(await nelTenant(a.t, () => servizio.valuta(a.t))).toBe(0)
    expect(await notifiche(a.t)).toHaveLength(0)
    expect(await vista.leggiFirma(a.t)).toBeNull()
  })

  it('la notifica cancellata o ripulita non fa riavvisare: conta la firma salvata con la vista', async () => {
    const a = await azienda()
    await digitale(a, 'PRODUTTORE')
    const vista = new VistaSenzaFirLocaleInMemoria()
    const servizio = await avviso(a.t, vista)
    expect(await nelTenant(a.t, () => servizio.valuta(a.t))).toBe(1)
    expect(await vista.leggiFirma(a.t)).toBe('copie-rentri:1.0.0')
    await owner.notification.deleteMany({ where: { tenantId: a.t } })
    expect(await nelTenant(a.t, () => servizio.valuta(a.t))).toBe(0)
    expect(await notifiche(a.t)).toHaveLength(0)
    // un cambio vero avvisa comunque, anche in calo
    await digitale(a, 'TRASPORTATORE')
    expect(await nelTenant(a.t, () => servizio.valuta(a.t))).toBe(1)
    await owner.firCopiaRentri.deleteMany({
      where: { tenantId: a.t, ruolo: 'TRASPORTATORE' },
    })
    expect(await nelTenant(a.t, () => servizio.valuta(a.t))).toBe(1)
  })

  it('se la firma non si legge da Redis si ripiega sull ultima notifica, anche letta', async () => {
    const a = await azienda()
    await digitale(a, 'PRODUTTORE')
    const vista = new VistaSenzaFirLocaleInMemoria()
    const servizio = await avviso(a.t, vista)
    expect(await nelTenant(a.t, () => servizio.valuta(a.t))).toBe(1)
    await owner.notification.updateMany({
      where: { tenantId: a.t },
      data: { isRead: true, readAt: new Date() },
    })
    vista.leggiFirma = async () => {
      throw new Error('Redis giu')
    }
    expect(await nelTenant(a.t, () => servizio.valuta(a.t))).toBe(0)
  })

  it('se il commit fallisce la firma non si salva e il giro dopo avvisa', async () => {
    const a = await azienda()
    await digitale(a, 'PRODUTTORE')
    const vista = new VistaSenzaFirLocaleInMemoria()
    await vista.salva(a.t, [])
    const dbCheFallisce = {
      $transaction: async (fn: (tx: unknown) => Promise<unknown>) => {
        await app.$transaction(async tx => {
          await fn(tx)
          throw new Error('commit fallito') // annulla tutto: come un commit che non riesce
        })
      },
    }
    const rotto = new AvvisoCopieRentri(dbCheFallisce as never, vista, logger as never)
    await expect(nelTenant(a.t, () => rotto.valuta(a.t))).rejects.toThrow('commit fallito')
    expect(await notifiche(a.t)).toHaveLength(0)
    expect(await vista.leggiFirma(a.t)).toBeNull()
    const buono = new AvvisoCopieRentri(app, vista, logger as never)
    expect(await nelTenant(a.t, () => buono.valuta(a.t))).toBe(1)
    expect(await vista.leggiFirma(a.t)).toBe('copie-rentri:1.0.0')
  })

  it('digitali non disponibili: avvisa con le sole cartacee, senza leggere la vista', async () => {
    const a = await azienda()
    await digitale(a, 'PRODUTTORE') // non deve contare
    await cartacea(a, a.fir)
    await cartacea(a, null)
    const servizio = new AvvisoCopieRentri(
      app,
      new VistaSenzaFirLocaleNonDisponibile(),
      logger as never
    )
    expect(await nelTenant(a.t, () => servizio.valuta(a.t, { digitaliNonDisponibili: true }))).toBe(
      1
    )
    const [n] = await notifiche(a.t)
    expect(n.message).toContain('copie digitali non disponibili')
    expect(n.message).toContain('1 copia cartacea')
    expect(n.message).toContain('1 copia senza FIR')
    expect(n.relatedEntityType).toBe('copie-rentri:?.1.1')
    // stessi conteggi: nessun doppione; poi le digitali tornano e la firma cambia
    expect(await nelTenant(a.t, () => servizio.valuta(a.t, { digitaliNonDisponibili: true }))).toBe(
      0
    )
    expect(await notifiche(a.t)).toHaveLength(1)
    const vista = new VistaSenzaFirLocaleInMemoria()
    await vista.salva(a.t, [])
    expect(
      await nelTenant(a.t, () => new AvvisoCopieRentri(app, vista, logger as never).valuta(a.t))
    ).toBe(1)
  })
})
