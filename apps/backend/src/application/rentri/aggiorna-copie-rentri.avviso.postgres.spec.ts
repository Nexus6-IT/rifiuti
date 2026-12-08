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
import { AvvisoCopieRentri, VistaSenzaFirLocaleInMemoria } from './aggiorna-copie-rentri.avviso'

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

  const avviso = (vista = new VistaSenzaFirLocaleInMemoria()) =>
    new AvvisoCopieRentri(app, vista, logger as never)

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
    expect(await nelTenant(a.t, () => avviso().valuta(a.t))).toBe(0)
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
    const servizio = avviso(vista)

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
    const servizio = avviso()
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
    const servizio = avviso()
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
    expect(await nelTenant(a.t, () => avviso().valuta(a.t))).toBe(0)
    await nelTenant(b.t, () => avviso().valuta(b.t))
    expect((await notifiche(b.t)).map(n => n.userId)).toEqual([b.admin])
    expect(await notifiche(a.t)).toHaveLength(0)
  })
})
