/**
 * Aggancio come NUOVO di un formulario RENTRI di terzi — Postgres reale, ruolo `wasteflow_app`.
 *
 * Difetto riprodotto: `CreaFIRDaDettaglioRENTRIUseCase` passava il codice fiscale RENTRI come
 * `produttoreId/trasportatoreId/destinatarioId` e il repository scriveva quel testo di 11 caratteri in
 * colonne UUID (`Error creating UUID, invalid length`): il FIR non si salvava mai. Ora le controparti si
 * risolvono nelle anagrafiche locali del tenant (ditta per P.IVA/CF, poi riga di ruolo) e, se non ci
 * sono, l'aggancio e' rifiutato con un errore tipizzato prima di scrivere qualsiasi cosa.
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
import { DomainException } from '../../domain/shared/domain-exception'
import { FIRPrismaRepository } from '../../infrastructure/persistence/fir-prisma.repository'
import {
  PrismaService,
  creaPrismaServiceApplicativo,
} from '../../infrastructure/persistence/prisma.service'
import { FormularioModel } from '../../infrastructure/rentri/rentri-api.client'
import { creaDittaConRuolo, partitaIvaUnica } from '../../test-support/anagrafiche-di-test'
import { CreaFIRDaDettaglioRENTRIUseCase } from './crea-fir-da-dettaglio-rentri.use-case'

describe('CreaFIRDaDettaglioRENTRIUseCase — Postgres reale, ruolo wasteflow_app', () => {
  const owner = new PrismaClient({ datasourceUrl: urlProprietario })
  let app: PrismaService
  let useCase: CreaFIRDaDettaglioRENTRIUseCase
  let firRepo: FIRPrismaRepository
  const tenantCreati: string[] = []

  async function azienda(): Promise<{ t: string; utente: string }> {
    const t = (
      await owner.tenant.create({
        data: { partitaIva: partitaIvaUnica(), ragioneSociale: 'Aggancio SRL', country: 'IT' },
      })
    ).id
    tenantCreati.push(t)
    const sigla = partitaIvaUnica()
    const utente = (
      await owner.user.create({
        data: {
          tenantId: t,
          keycloakId: `kc-ag-${sigla}`,
          fiscalCode: `AGG${sigla}`.slice(0, 16),
          firstName: 'Prova',
          lastName: 'Aggancio',
          email: `ag-${sigla}@example.test`,
          role: 'OPERATOR',
        },
      })
    ).id
    return { t, utente }
  }

  function dettaglio(cf: { p: string; t: string; d: string }): FormularioModel {
    return {
      stato_formulario: 'InserimentoTrasportoSuccessivo',
      dati_partenza: {
        produttore: { denominazione: 'Produttore Terzo', codice_fiscale: cf.p },
        destinatario: {
          denominazione: 'Destinatario Terzo',
          codice_fiscale: cf.d,
          attivita: 'R13',
        },
        trasportatori: [
          {
            denominazione: 'Trasportatore Terzo',
            codice_fiscale: cf.t,
            tipo_trasporto: 'Terrestre',
          },
        ],
        rifiuto: { codice_eer: '150101', quantita: { valore: 120, unita_misura: 'kg' } },
      },
    } as unknown as FormularioModel
  }

  const nelTenant = <R>(tenantId: string, userId: string, fn: () => Promise<R>) =>
    TenantContext.run({ tenantId, userId }, async () => await fn())

  beforeAll(async () => {
    app = creaPrismaServiceApplicativo()
    await app.onModuleInit()
    useCase = new CreaFIRDaDettaglioRENTRIUseCase(app)
    firRepo = new FIRPrismaRepository(app as any, app as any)
  })

  afterAll(async () => {
    for (const t of tenantCreati) {
      try {
        await owner.fIR.deleteMany({ where: { tenantId: t } })
        await owner.produttore.deleteMany({ where: { tenantId: t } })
        await owner.trasportatore.deleteMany({ where: { tenantId: t } })
        await owner.destinatario.deleteMany({ where: { tenantId: t } })
        await owner.sedeDitta.deleteMany({ where: { tenantId: t } })
        await owner.ditta.deleteMany({ where: { tenantId: t } })
        await owner.user.deleteMany({ where: { tenantId: t } })
        await owner.tenant.delete({ where: { id: t } })
      } catch (e) {
        console.error(`pulizia aggancio: azienda ${t} non cancellata`, e)
      }
    }
    await owner.$disconnect()
    await app.$disconnect()
  })

  it('controparti presenti in anagrafica: il FIR si salva con gli id locali (non il codice fiscale)', async () => {
    const { t, utente } = await azienda()
    const cf = { p: partitaIvaUnica(), t: partitaIvaUnica(), d: partitaIvaUnica() }
    const p = await creaDittaConRuolo(owner, t, 'PRODUTTORE', { partitaIva: cf.p })
    const tr = await creaDittaConRuolo(owner, t, 'TRASPORTATORE', { partitaIva: cf.t })
    const d = await creaDittaConRuolo(owner, t, 'DESTINATARIO', { partitaIva: cf.d })

    const salvato = await nelTenant(t, utente, async () => {
      const fir = await useCase.creaDaDettaglio(t, utente, dettaglio(cf), 'RENTRI-1')
      await firRepo.save(fir)
      return firRepo.findById(fir.id)
    })

    expect(salvato).not.toBeNull()
    expect(salvato!.produttoreId).toBe(p.ruoloId)
    expect(salvato!.trasportatoreId).toBe(tr.ruoloId)
    expect(salvato!.destinatarioId).toBe(d.ruoloId)
  })

  it('controparte assente in anagrafica: errore tipizzato, nessun FIR scritto', async () => {
    const { t, utente } = await azienda()
    const cf = { p: partitaIvaUnica(), t: partitaIvaUnica(), d: partitaIvaUnica() }
    await creaDittaConRuolo(owner, t, 'PRODUTTORE', { partitaIva: cf.p })
    await creaDittaConRuolo(owner, t, 'TRASPORTATORE', { partitaIva: cf.t })
    // il destinatario non esiste

    const esito = await nelTenant(t, utente, () =>
      useCase.creaDaDettaglio(t, utente, dettaglio(cf), 'RENTRI-2').then(
        () => null,
        (e: unknown) => e
      )
    )

    expect(esito).toBeInstanceOf(DomainException)
    expect((esito as DomainException).code).toBe('CONTROPARTE_NON_TROVATA')
    expect((esito as DomainException).metadata).toMatchObject({ ruolo: 'DESTINATARIO' })
    expect(await owner.fIR.count({ where: { tenantId: t } })).toBe(0)
  })

  it('la ditta esiste ma senza il ruolo richiesto: rifiutata come non trovata', async () => {
    const { t, utente } = await azienda()
    const cf = { p: partitaIvaUnica(), t: partitaIvaUnica(), d: partitaIvaUnica() }
    // la stessa P.IVA e' censita solo come produttore, ma il formulario la usa anche come destinatario
    await creaDittaConRuolo(owner, t, 'PRODUTTORE', { partitaIva: cf.p })
    await creaDittaConRuolo(owner, t, 'TRASPORTATORE', { partitaIva: cf.t })
    await creaDittaConRuolo(owner, t, 'PRODUTTORE', { partitaIva: cf.d })

    const esito = await nelTenant(t, utente, () =>
      useCase.creaDaDettaglio(t, utente, dettaglio(cf), 'RENTRI-3').then(
        () => null,
        (e: unknown) => e
      )
    )
    expect((esito as DomainException).code).toBe('CONTROPARTE_NON_TROVATA')
  })

  it('una controparte di un altro tenant non vale (isolamento)', async () => {
    const a = await azienda()
    const b = await azienda()
    const cf = { p: partitaIvaUnica(), t: partitaIvaUnica(), d: partitaIvaUnica() }
    await creaDittaConRuolo(owner, b.t, 'PRODUTTORE', { partitaIva: cf.p })
    await creaDittaConRuolo(owner, b.t, 'TRASPORTATORE', { partitaIva: cf.t })
    await creaDittaConRuolo(owner, b.t, 'DESTINATARIO', { partitaIva: cf.d })

    const esito = await nelTenant(a.t, a.utente, () =>
      useCase.creaDaDettaglio(a.t, a.utente, dettaglio(cf), 'RENTRI-4').then(
        () => null,
        (e: unknown) => e
      )
    )
    expect((esito as DomainException).code).toBe('CONTROPARTE_NON_TROVATA')
  })
})
