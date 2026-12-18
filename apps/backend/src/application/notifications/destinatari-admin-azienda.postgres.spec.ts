/**
 * Destinatari degli avvisi agli amministratori di un'azienda (H5, G1 M2, pila 14) contro un Postgres reale: solo gli
 * ADMIN attivi dell'azienda stessa. Mai disabilitati, OPERATOR, SUPER_ADMIN, proprietario non ADMIN, consulenti con
 * associazione valida, ADMIN della madre, ne' utenti di altre aziende. La lettura passa dal ruolo `wasteflow_app`
 * (RLS nel contesto dell'azienda); i dati di prova li prepara il proprietario.
 */
import { PrismaClient } from '@prisma/client'
import { urlComeRuolo } from '../../infrastructure/database/client-come-ruolo'
import { TenantContext } from '../../core/context/tenant-context'
import { creaPrismaServiceApplicativo } from '../../infrastructure/persistence/prisma.service'
import { cancellaAziendeDiProva } from '../../test-support/cancella-azienda-di-prova'
import { partitaIvaUnica } from '../../test-support/anagrafiche-di-test'
import { DestinatariAdminAziendaService } from './destinatari-admin-azienda'

const urlProprietario = process.env.DATABASE_URL as string
process.env.DATABASE_URL = urlComeRuolo(
  'wasteflow_app',
  process.env.DB_APP_PASSWORD ?? 'wasteflow_app_dev',
  urlProprietario
)

describe('DestinatariAdminAziendaService — Postgres reale', () => {
  const owner = new PrismaClient({ datasourceUrl: urlProprietario })
  const app = creaPrismaServiceApplicativo()
  const servizio = new DestinatariAdminAziendaService(app)
  const tenantCreati: string[] = []
  const sigla = partitaIvaUnica()

  async function azienda(nome: string, parentTenantId?: string): Promise<string> {
    const t = await owner.tenant.create({
      data: {
        partitaIva: partitaIvaUnica(),
        ragioneSociale: nome,
        country: 'IT',
        ...(parentTenantId ? { parentTenantId } : {}),
      },
      select: { id: true },
    })
    tenantCreati.push(t.id)
    return t.id
  }

  let n = 0
  async function utente(
    tenantId: string,
    role: 'ADMIN' | 'OPERATOR' | 'SUPER_ADMIN',
    email: string,
    disabilitatoIl: Date | null = null
  ): Promise<string> {
    n++
    return (
      await owner.user.create({
        data: {
          tenantId,
          keycloakId: `kc-dest-${sigla}-${n}`,
          fiscalCode: `DST${sigla}${n}`.slice(0, 16),
          firstName: 'Prova',
          lastName: 'Destinatari',
          email,
          role,
          disabilitatoIl,
        },
        select: { id: true },
      })
    ).id
  }

  beforeAll(async () => {
    await app.onModuleInit()
  })

  afterAll(async () => {
    await cancellaAziendeDiProva(owner, tenantCreati)
    await owner.$disconnect()
    await app.onModuleDestroy()
  })

  it('ADMIN attivi si, disabilitati no, OPERATOR e SUPER_ADMIN no; ordinati e deduplicati', async () => {
    const t = await azienda('Dest A')
    await utente(t, 'ADMIN', 'b@dest.test')
    await utente(t, 'ADMIN', 'a@dest.test')
    await utente(t, 'ADMIN', 'ex@dest.test', new Date('2026-12-01T00:00:00Z'))
    await utente(t, 'OPERATOR', 'op@dest.test')
    await utente(t, 'SUPER_ADMIN', 'sa@dest.test')
    expect(await servizio.emailAdmin(t)).toEqual(['a@dest.test', 'b@dest.test'])
  })

  it("il proprietario che e ADMIN di un'altra azienda o non e ADMIN non riceve", async () => {
    const t = await azienda('Dest B')
    const altra = await azienda('Dest B altra')
    const proprietario = await utente(altra, 'ADMIN', 'owner@dest.test')
    await utente(t, 'ADMIN', 'admin@dest.test')
    await owner.tenant.update({ where: { id: t }, data: { ownerUserId: proprietario } })
    expect(await servizio.emailAdmin(t)).toEqual(['admin@dest.test'])

    const operatore = await utente(t, 'OPERATOR', 'owner-op@dest.test')
    await owner.tenant.update({ where: { id: t }, data: { ownerUserId: operatore } })
    expect(await servizio.emailAdmin(t)).toEqual(['admin@dest.test'])
  })

  it("il proprietario che e ADMIN dell'azienda stessa riceve una sola volta", async () => {
    const t = await azienda('Dest B2')
    const admin = await utente(t, 'ADMIN', 'unico@dest.test')
    await owner.tenant.update({ where: { id: t }, data: { ownerUserId: admin } })
    expect(await servizio.emailAdmin(t)).toEqual(['unico@dest.test'])
  })

  it('un consulente con associazione ADMIN valida non riceve; azienda con soli consulenti: elenco vuoto', async () => {
    const cliente = await azienda('Dest C cliente')
    const studio = await azienda('Dest C studio')
    const consulente = await utente(studio, 'ADMIN', 'consulente@dest.test')
    const ruoloAdmin = await owner.role.create({
      data: { tenantId: cliente, name: 'ADMIN', createdBy: consulente },
      select: { id: true },
    })
    await owner.consultantTenantAssociation.create({
      data: {
        consultantUserId: consulente,
        tenantId: cliente,
        roleId: ruoloAdmin.id,
        addedBy: consulente,
      },
      select: { id: true },
    })
    expect(await servizio.emailAdmin(cliente)).toEqual([])
    // Lo studio vede solo i propri ADMIN: l'associazione non porta indirizzi in nessuna delle due direzioni.
    expect(await servizio.emailAdmin(studio)).toEqual(['consulente@dest.test'])
  })

  it("gli ADMIN dell'azienda madre non ricevono per la figlia (e viceversa)", async () => {
    const madre = await azienda('Dest M madre')
    const figlia = await azienda('Dest M figlia', madre)
    await utente(madre, 'ADMIN', 'madre@dest.test')
    await utente(figlia, 'ADMIN', 'figlia@dest.test')
    expect(await servizio.emailAdmin(figlia)).toEqual(['figlia@dest.test'])
    expect(await servizio.emailAdmin(madre)).toEqual(['madre@dest.test'])
  })

  it('un ADMIN di un altro tenant non si vede nemmeno dentro un contesto diverso', async () => {
    const a = await azienda('Dest R a')
    const b = await azienda('Dest R b')
    await utente(a, 'ADMIN', 'ra@dest.test')
    await utente(b, 'ADMIN', 'rb@dest.test')
    // Contesto di `b` e richiesta per `a`: il servizio rifiuta, non legge cross-azienda.
    await expect(TenantContext.run({ tenantId: b }, () => servizio.emailAdmin(a))).rejects.toThrow()
    // Nel contesto di `a`, la lettura diretta con il client applicativo non vede gli utenti di `b`.
    const visti = await TenantContext.run(
      { tenantId: a },
      async () => await app.user.findMany({ select: { email: true } })
    )
    expect(visti.map(u => u.email)).toEqual(['ra@dest.test'])
    expect(await servizio.emailAdmin(a)).toEqual(['ra@dest.test'])
  })

  it('indirizzi vuoti scartati', async () => {
    const t = await azienda('Dest D')
    await utente(t, 'ADMIN', 'solo@dest.test')
    await utente(t, 'ADMIN', '   ')
    expect(await servizio.emailAdmin(t)).toEqual(['solo@dest.test'])
  })

  it('azienda senza nessuno: elenco vuoto', async () => {
    const t = await azienda('Dest E')
    expect(await servizio.emailAdmin(t)).toEqual([])
  })
})
