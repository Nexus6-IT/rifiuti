/**
 * Riconciliazione dell'import: il nome di chi ha sbloccato un lotto si risolve col client di
 * sistema (ruolo `wasteflow_sistema`), anche quando l'utente e' un SUPER_ADMIN di piattaforma con
 * un tenant diverso da quello dell'azienda. Controller vero, client di sistema vero, Postgres vero;
 * finto solo il servizio di riconciliazione (il rapporto e' fornito gia' costruito).
 *
 * Eseguire con `npm run test:postgres`.
 */
import { randomUUID } from 'node:crypto'
import { PrismaClient } from '@prisma/client'
import { urlComeRuolo } from '../../infrastructure/database/client-come-ruolo'

const urlProprietario =
  process.env.DATABASE_URL ??
  'postgresql://wasteflow:wasteflow_ci@127.0.0.1:55432/wasteflow_ci?schema=public'
process.env.DATABASE_URL_SISTEMA = urlComeRuolo(
  'wasteflow_sistema',
  process.env.DB_SISTEMA_PASSWORD ?? 'wasteflow_sistema_dev',
  urlProprietario
)

import { RiconciliazioneService } from '../../application/migrazione/riconciliazione/riconciliazione.service'
import type { RapportoLetto } from '../../application/migrazione/riconciliazione/riconciliazione.service'
import { PrismaSistemaService } from '../../infrastructure/persistence/prisma-sistema.service'
import { cancellaAziendeDiProva } from '../../test-support/cancella-azienda-di-prova'
import { RiconciliazioneImportController } from './riconciliazione-import.controller'

describe('RiconciliazioneImportController: nome di chi ha sbloccato (Postgres reale, ruolo sistema)', () => {
  const owner = new PrismaClient({ datasourceUrl: urlProprietario })
  const run = randomUUID().replace(/-/g, '')
  const sfx = Date.now().toString().slice(-8)
  const tenantIds: string[] = []
  const userIds: string[] = []
  let sistema: PrismaSistemaService
  let controller: RiconciliazioneImportController
  let azienda = ''
  let superAdmin = ''
  let senzaNome = ''

  const rapporto = (...sbloccatoDa: string[]): RapportoLetto =>
    ({
      id: 'r',
      lotti: sbloccatoDa.map((id, i) => ({
        id: `l${i}`,
        sblocco: { sbloccatoDa: id, sbloccatoDaNome: null },
      })),
    }) as unknown as RapportoLetto

  beforeAll(async () => {
    sistema = new PrismaSistemaService()
    await sistema.$connect()
    const [{ u }] = await sistema.$queryRaw<{ u: string }[]>`SELECT current_user::text AS u`
    expect(u).toBe('wasteflow_sistema')

    const tenant = async (tag: string) => {
      const t = await owner.tenant.create({
        data: { partitaIva: `R${tag}${sfx}`.slice(0, 11), ragioneSociale: `Ric ${tag} ${run}` },
      })
      tenantIds.push(t.id)
      return t.id
    }
    azienda = await tenant('A')
    const piattaforma = await tenant('P')
    const utente = async (tag: string, nome: string, cognome: string, cf: string) => {
      const x = await owner.user.create({
        data: {
          tenantId: piattaforma,
          keycloakId: `kc-ric-${tag}-${run}`,
          fiscalCode: cf,
          firstName: nome,
          lastName: cognome,
          email: `ric-${tag}-${run}@example.it`,
          role: 'SUPER_ADMIN',
        },
      })
      userIds.push(x.id)
      return x.id
    }
    superAdmin = await utente('sa', 'Maria', 'Rossi', 'RSSMRA00A00A001Z')
    senzaNome = await utente('vuoto', '', '', 'VTOVTO00A00A002Z')

    const servizio = { leggi: jest.fn() } as unknown as RiconciliazioneService
    ;(servizio.leggi as jest.Mock).mockImplementation(async () => rapporto(superAdmin, senzaNome))
    controller = new RiconciliazioneImportController(servizio, sistema)
  })

  afterAll(async () => {
    await owner.user.deleteMany({ where: { id: { in: userIds } } })
    await cancellaAziendeDiProva(owner, tenantIds)
    await sistema.$disconnect()
    await owner.$disconnect()
  })

  it("il SUPER_ADMIN di piattaforma, con tenant diverso da quello dell'azienda, ha il nome risolto", async () => {
    const r = await controller.leggi(randomUUID(), { tenantId: azienda } as never)
    expect(r.lotti[0].sblocco?.sbloccatoDaNome).toBe('Maria Rossi')
  })

  it("senza nome ne' cognome ripiega sull'email", async () => {
    const r = await controller.leggi(randomUUID(), { tenantId: azienda } as never)
    expect(r.lotti[1].sblocco?.sbloccatoDaNome).toBe(`ric-vuoto-${run}@example.it`)
  })
})
