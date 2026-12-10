/**
 * Destinatari degli avvisi agli amministratori di un'azienda (H5, G1 M2) contro un Postgres reale: ADMIN attivi,
 * proprietario attivo, ADMIN da associazione consulente valida; mai i disabilitati, mai altre aziende. Le letture
 * cross-azienda passano dal ruolo `wasteflow_sistema`; i dati di prova li prepara il proprietario.
 */
import { PrismaClient } from '@prisma/client'
import { clientComeRuolo } from '../../infrastructure/database/client-come-ruolo'
import { cancellaAziendeDiProva } from '../../test-support/cancella-azienda-di-prova'
import { partitaIvaUnica } from '../../test-support/anagrafiche-di-test'
import { DestinatariAdminAziendaService } from './destinatari-admin-azienda'

describe('DestinatariAdminAziendaService — Postgres reale', () => {
  const owner = new PrismaClient()
  const sistema = clientComeRuolo(
    'wasteflow_sistema',
    process.env.DB_SISTEMA_PASSWORD ?? 'wasteflow_sistema_dev'
  )
  const servizio = new DestinatariAdminAziendaService(sistema as never)
  const tenantCreati: string[] = []
  const sigla = partitaIvaUnica()

  async function azienda(nome: string): Promise<string> {
    const t = await owner.tenant.create({
      data: { partitaIva: partitaIvaUnica(), ragioneSociale: nome, country: 'IT' },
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
      })
    ).id
  }

  afterAll(async () => {
    await cancellaAziendeDiProva(owner, tenantCreati)
    await owner.$disconnect()
    await sistema.$disconnect()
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

  it("il proprietario dell'azienda riceve, anche se non e ADMIN e sta in un'altra azienda; disabilitato no", async () => {
    const t = await azienda('Dest B')
    const altra = await azienda('Dest B altra')
    const proprietario = await utente(altra, 'OPERATOR', 'owner@dest.test')
    await utente(t, 'ADMIN', 'admin@dest.test')
    await owner.tenant.update({ where: { id: t }, data: { ownerUserId: proprietario } })
    expect(await servizio.emailAdmin(t)).toEqual(['admin@dest.test', 'owner@dest.test'])

    await owner.user.update({
      where: { id: proprietario },
      data: { disabilitatoIl: new Date() },
    })
    expect(await servizio.emailAdmin(t)).toEqual(['admin@dest.test'])
  })

  it("l'ADMIN da associazione consulente valida riceve; scaduta, non attiva o con ruolo non ADMIN no", async () => {
    const cliente = await azienda('Dest C cliente')
    const studio = await azienda('Dest C studio')
    const valido = await utente(studio, 'ADMIN', 'consulente@dest.test')
    const scaduto = await utente(studio, 'ADMIN', 'scaduto@dest.test')
    const spento = await utente(studio, 'ADMIN', 'spento@dest.test')
    const soloLettura = await utente(studio, 'ADMIN', 'lettura@dest.test')
    const disabilitato = await utente(studio, 'ADMIN', 'disab@dest.test', new Date())
    const ruoloAdmin = await owner.role.create({
      data: { tenantId: cliente, name: 'ADMIN', createdBy: valido },
    })
    const ruoloLettura = await owner.role.create({
      data: { tenantId: cliente, name: 'VIEWER', createdBy: valido },
    })
    const assoc = (id: string, roleId: string, extra: object = {}) =>
      owner.consultantTenantAssociation.create({
        data: { consultantUserId: id, tenantId: cliente, roleId, addedBy: valido, ...extra },
      })
    await assoc(valido, ruoloAdmin.id)
    await assoc(scaduto, ruoloAdmin.id, { expiresAt: new Date('2026-01-01T00:00:00Z') })
    await assoc(spento, ruoloAdmin.id, { isActive: false })
    await assoc(soloLettura, ruoloLettura.id)
    await assoc(disabilitato, ruoloAdmin.id)

    expect(await servizio.emailAdmin(cliente)).toEqual(['consulente@dest.test'])
    // Lo studio vede solo i propri ADMIN attivi: l'associazione non gli porta nessun altro indirizzo.
    expect(await servizio.emailAdmin(studio)).toEqual([
      'consulente@dest.test',
      'lettura@dest.test',
      'scaduto@dest.test',
      'spento@dest.test',
    ])
  })

  it('stesso indirizzo da piu vie (ADMIN + proprietario + consulente) compare una volta; indirizzi vuoti scartati', async () => {
    const t = await azienda('Dest D')
    const admin = await utente(t, 'ADMIN', 'unico@dest.test')
    await utente(t, 'ADMIN', '   ')
    await owner.tenant.update({ where: { id: t }, data: { ownerUserId: admin } })
    expect(await servizio.emailAdmin(t)).toEqual(['unico@dest.test'])
  })

  it('azienda senza nessuno: elenco vuoto', async () => {
    const t = await azienda('Dest E')
    expect(await servizio.emailAdmin(t)).toEqual([])
  })
})
