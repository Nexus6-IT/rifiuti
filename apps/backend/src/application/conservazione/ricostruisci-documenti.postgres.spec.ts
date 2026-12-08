/**
 * `ricostruisciDocumenti` (C5, usato poi da C6 e C7) contro un Postgres reale, COME `wasteflow_app`: rilegge i byte
 * dalle sorgenti e ricontrolla le impronte; una sorgente alterata o sparita da` SORGENTE_ALTERATA.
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

import { Test } from '@nestjs/testing'
import { TenantContext } from '../../core/context/tenant-context'
import {
  PrismaService,
  creaPrismaServiceApplicativo,
} from '../../infrastructure/persistence/prisma.service'
import { cancellaAziendeDiProva } from '../../test-support/cancella-azienda-di-prova'
import {
  XML_REGISTRO,
  creaAziendaRegistro,
  creaEsportazione,
  creaFir,
  creaXfir,
  sha,
} from '../../test-support/conservazione-di-test'
import { PreparaPacchettiService, VERIFICA_MODULO_CONSERVAZIONE } from './prepara-pacchetti.service'
import { SorgenteAlteraError, ricostruisciDocumenti } from './ricostruisci-documenti'

describe('ricostruisciDocumenti — Postgres reale', () => {
  const owner = new PrismaClient({ datasourceUrl: urlProprietario })
  let app: PrismaService
  let servizio: PreparaPacchettiService
  const tenantCreati: string[] = []

  beforeAll(async () => {
    app = creaPrismaServiceApplicativo()
    await app.onModuleInit()
    const modulo = await Test.createTestingModule({
      providers: [
        PreparaPacchettiService,
        { provide: PrismaService, useValue: app },
        { provide: VERIFICA_MODULO_CONSERVAZIONE, useValue: { attivo: async () => true } },
      ],
    }).compile()
    servizio = modulo.get(PreparaPacchettiService)
  })
  afterAll(async () => {
    if (tenantCreati.length > 0) await cancellaAziendeDiProva(owner, tenantCreati)
    await app.onModuleDestroy()
    await owner.$disconnect()
  })

  const ricostruisci = (tenantId: string, pacchettoId: string) =>
    TenantContext.run({ tenantId }, async () =>
      app.$transaction(async tx => ricostruisciDocumenti(tx, tenantId, pacchettoId))
    )

  async function scenario() {
    const s = await creaAziendaRegistro(owner, { annotazioni: 3 })
    tenantCreati.push(s.tenantId)
    await creaEsportazione(owner, s)
    const f = await creaFir(owner, s.tenantId, s.userId)
    const x = await creaXfir(owner, s.tenantId, f.firId)
    await servizio.preparaAzienda(s.tenantId, { creatoDa: null })
    const righe = await owner.$queryRawUnsafe<{ id: string; tipo: string }[]>(
      `SELECT id::text, tipo_documento::text AS tipo FROM pacchetti_conservazione WHERE tenant_id = $1::uuid`,
      s.tenantId
    )
    const idDi = (tipo: string) => righe.find(r => r.tipo === tipo)?.id as string
    return { s, x, registro: idDi('REGISTRO'), fir: idDi('FIR') }
  }

  it('riporta i byte come preparati, con le impronte e i metadati del pacchetto', async () => {
    const { s, x, registro, fir } = await scenario()
    const [reg] = await ricostruisci(s.tenantId, registro)
    expect(reg.contenuto.toString('utf8')).toBe(XML_REGISTRO)
    expect(reg.sha256).toBe(sha(Buffer.from(XML_REGISTRO, 'utf8')))
    expect(reg.tipoMime).toBe('application/xml')
    expect(reg.metadati['classe_documentale']).toBe('CL-REG')
    const [doc] = await ricostruisci(s.tenantId, fir)
    expect(doc.contenuto.equals(x.contenuto)).toBe(true)
    expect(doc.sha256).toBe(x.sha256)
  })

  it('sorgente alterata (sha diverso): SORGENTE_ALTERATA, simulato con un UPDATE del superutente su una tabella senza trigger', async () => {
    const { s, x, fir } = await scenario()
    await owner.$executeRawUnsafe(
      `UPDATE fir_xfir_rentri SET contenuto = $2 WHERE id = $1::uuid`,
      x.id,
      Buffer.from('contenuto diverso')
    )
    const errore = await ricostruisci(s.tenantId, fir).catch((e: unknown) => e)
    expect(errore).toBeInstanceOf(SorgenteAlteraError)
    expect(errore).toMatchObject({ codice: 'SORGENTE_ALTERATA', motivo: 'SHA_DIVERSO' })
  })

  it('sorgente sparita: SORGENTE_ALTERATA con motivo MANCANTE', async () => {
    const { s, x, fir } = await scenario()
    await owner.$executeRawUnsafe(`DELETE FROM fir_xfir_rentri WHERE id = $1::uuid`, x.id)
    const errore = await ricostruisci(s.tenantId, fir).catch((e: unknown) => e)
    expect(errore).toMatchObject({ codice: 'SORGENTE_ALTERATA', motivo: 'MANCANTE' })
  })

  it('RLS: un`altra azienda non ricostruisce il pacchetto', async () => {
    const { registro } = await scenario()
    const b = await creaAziendaRegistro(owner, { annotazioni: 1 })
    tenantCreati.push(b.tenantId)
    expect(await ricostruisci(b.tenantId, registro)).toEqual([])
  })
})
