/**
 * Collegamento di una parte del FIR all'anagrafica (G9, pila 7), contro un Postgres reale COME
 * `wasteflow_app` (RLS ENABLE+FORCE) dentro il `TenantContext`. Il proprietario prepara le righe e
 * legge cio' che e' stato scritto. Pulizia per id esatti delle aziende create qui.
 */
import { PrismaClient } from '@prisma/client'
import { ConflictException, NotFoundException, UnprocessableEntityException } from '@nestjs/common'
import { urlComeRuolo } from '../database/client-come-ruolo'
import { eDatabaseDiTestLocale } from '../../test-support/database-di-test'

const urlProprietario =
  process.env.DATABASE_URL ??
  'postgresql://wasteflow:wasteflow_ci@127.0.0.1:55671/wasteflow_ci?schema=public'
process.env.DATABASE_URL = urlComeRuolo(
  'wasteflow_app',
  process.env.DB_APP_PASSWORD ?? 'wasteflow_app_dev',
  urlProprietario
)

import { TenantContext } from '../../core/context/tenant-context'
import { FirNonTrovatoError } from '../../core/domain/errors'
import { FIR } from '../../domain/fir/aggregates/fir.aggregate'
import { CollegaParteRegistroUseCase } from '../../application/fir/use-cases/collega-parte-registro.use-case'
import { cancellaAziendeDiProva } from '../../test-support/cancella-azienda-di-prova'
import {
  CF_PERSONA_ALTRO,
  CF_PERSONA_VALIDO,
  creaDittaConRuolo,
  partitaIvaUnica,
} from '../../test-support/anagrafiche-di-test'
import { FIRPrismaRepository } from './fir-prisma.repository'
import { PrismaService, creaPrismaServiceApplicativo } from './prisma.service'

describe('Collega parte FIR all anagrafica - Postgres reale, ruolo wasteflow_app', () => {
  const owner = new PrismaClient({ datasourceUrl: urlProprietario })
  let app: PrismaService
  let repo: FIRPrismaRepository
  let uc: CollegaParteRegistroUseCase
  const tenantCreati: string[] = []
  let n = 0

  const nel = <R>(tenantId: string, fn: () => Promise<R>) =>
    TenantContext.run({ tenantId }, async () => await fn())

  async function azienda() {
    const suffisso = `${Date.now()}${++n}`.slice(-9)
    const t = await owner.tenant.create({
      data: { partitaIva: `CP${suffisso}`, ragioneSociale: 'Collega parte SRL', country: 'IT' },
    })
    tenantCreati.push(t.id)
    const u = await owner.user.create({
      data: {
        tenantId: t.id,
        keycloakId: `kc-cp-${suffisso}`,
        fiscalCode: 'RSSMRA80A01H501U',
        firstName: 'Mario',
        lastName: 'Rossi',
        email: `cp-${suffisso}@example.com`,
        role: 'OPERATOR',
      },
    })
    return { tenantId: t.id, userId: u.id }
  }

  /** FIR con le tre parti SENZA riferimento al registro, come un FIR importato. */
  async function firSenzaRiferimenti(
    az: { tenantId: string; userId: string },
    o: {
      pivaProduttore?: string
      cfProduttore?: string
      stato?: 'DRAFT' | 'AWAITING_CARRIER' | 'COMPLETED' | 'CANCELLED' | 'AWAITING_PRODUCER'
    } = {}
  ): Promise<string> {
    const fir = FIR.create({
      produttoreId: '',
      rifiuto: { cerCode: '150101', quantita: 10 },
      trasportatoreId: '',
      destinatarioId: '',
      tenantId: az.tenantId,
      creatoDaUserId: az.userId,
      produttore: {
        ragioneSociale: 'Produttore firmato SRL',
        partitaIva: o.pivaProduttore ?? '',
        codiceFiscale: o.cfProduttore,
        indirizzo: 'Via del Documento 1',
      },
      trasportatore: {
        ragioneSociale: 'Trasporti firmati SPA',
        partitaIva: pivaTrasp,
        targaVeicolo: 'AB123CD',
      },
      destinatario: {
        ragioneSociale: 'Impianto firmato SRL',
        partitaIva: pivaDest,
        indirizzo: 'Via Impianto 2',
      },
    })
    await new FIRPrismaRepository(
      Object.create(owner, { db: { value: owner } }) as any,
      owner as any
    ).save(fir)
    await owner.fIR.update({
      where: { id: fir.id },
      data: { status: o.stato ?? 'AWAITING_CARRIER' },
    })
    return fir.id
  }

  const pivaTrasp = partitaIvaUnica()
  const pivaDest = partitaIvaUnica()

  const riga = (id: string) => owner.fIR.findUniqueOrThrow({ where: { id } })
  const collega = (
    az: { tenantId: string; userId: string },
    firId: string,
    ruolo: 'PRODUTTORE' | 'TRASPORTATORE' | 'DESTINATARIO',
    registroId: string
  ) =>
    nel(az.tenantId, () =>
      uc.collega({ tenantId: az.tenantId, firId, ruolo, registroId, userId: az.userId })
    )

  beforeAll(() => {
    expect(eDatabaseDiTestLocale(urlProprietario)).toBe(true)
    app = creaPrismaServiceApplicativo()
    repo = new FIRPrismaRepository(app, owner as any)
    uc = new CollegaParteRegistroUseCase(repo)
  })

  afterAll(async () => {
    if (tenantCreati.length > 0) {
      const where = { tenantId: { in: tenantCreati } }
      await owner.fIR.deleteMany({ where })
      await owner.user.deleteMany({ where })
      await cancellaAziendeDiProva(owner, tenantCreati)
    }
    await owner.$disconnect()
    await (app as any).$disconnect?.()
  })

  it('imposta solo il riferimento: lo snapshot non cambia, la versione sale, l audit e scritto', async () => {
    const az = await azienda()
    const piva = partitaIvaUnica()
    const firId = await firSenzaRiferimenti(az, { pivaProduttore: piva })
    const prima = await riga(firId)
    const { ruoloId, dittaId } = await creaDittaConRuolo(owner, az.tenantId, 'PRODUTTORE', {
      partitaIva: piva,
      ragioneSociale: 'Nome attuale in anagrafica SRL',
    })

    const esito = await collega(az, firId, 'PRODUTTORE', ruoloId)

    const dopo = await riga(firId)
    expect(dopo.producerId).toBe(ruoloId)
    expect(dopo.carrierId).toBeNull()
    expect(dopo.receiverId).toBeNull()
    expect(esito.versione).toBe(prima.versione + 1)
    expect(dopo.versione).toBe(prima.versione + 1)
    // Snapshot invariato, anche se l'anagrafica ha oggi un altro nome.
    const { producerId: _p, versione: _v, updatedAt: _u, ...snapPrima } = prima
    const { producerId: _p2, versione: _v2, updatedAt: _u2, ...snapDopo } = dopo
    expect(snapDopo).toEqual(snapPrima)
    expect(dopo.producerName).toBe('Produttore firmato SRL')

    const audit = await owner.activityLog.findMany({
      where: { firId, action: 'FIR_PARTE_COLLEGATA_ANAGRAFICA' },
    })
    expect(audit).toHaveLength(1)
    expect(audit[0].userId).toBe(az.userId)
    expect(audit[0].tenantId).toBe(az.tenantId)
    expect(audit[0].metadata).toMatchObject({
      ruolo: 'PRODUTTORE',
      registroId: ruoloId,
      dittaId,
      versionePrecedente: prima.versione,
      versioneNuova: prima.versione + 1,
    })
    // Nessun identificativo fiscale nell'audit.
    expect(JSON.stringify(audit[0].metadata)).not.toContain(piva)
  })

  it('collega anche trasportatore e destinatario, e un privato per codice fiscale', async () => {
    const az = await azienda()
    const firId = await firSenzaRiferimenti(az, { cfProduttore: CF_PERSONA_VALIDO })
    const priv = await creaDittaConRuolo(owner, az.tenantId, 'PRODUTTORE', {
      partitaIva: null,
      codiceFiscale: CF_PERSONA_VALIDO,
    })
    const tr = await creaDittaConRuolo(owner, az.tenantId, 'TRASPORTATORE', {
      partitaIva: pivaTrasp,
    })
    const de = await creaDittaConRuolo(owner, az.tenantId, 'DESTINATARIO', { partitaIva: pivaDest })

    await collega(az, firId, 'PRODUTTORE', priv.ruoloId)
    await collega(az, firId, 'TRASPORTATORE', tr.ruoloId)
    await collega(az, firId, 'DESTINATARIO', de.ruoloId)

    const dopo = await riga(firId)
    expect([dopo.producerId, dopo.carrierId, dopo.receiverId]).toEqual([
      priv.ruoloId,
      tr.ruoloId,
      de.ruoloId,
    ])
  })

  it('un FIR di un altra azienda: 404 e nessuna scrittura', async () => {
    const a = await azienda()
    const b = await azienda()
    const piva = partitaIvaUnica()
    const firId = await firSenzaRiferimenti(a, { pivaProduttore: piva })
    const mia = await creaDittaConRuolo(owner, b.tenantId, 'PRODUTTORE', { partitaIva: piva })

    await expect(collega(b, firId, 'PRODUTTORE', mia.ruoloId)).rejects.toBeInstanceOf(
      FirNonTrovatoError
    )
    await expect(
      nel(b.tenantId, () => uc.candidati({ tenantId: b.tenantId, firId, ruolo: 'PRODUTTORE' }))
    ).rejects.toBeInstanceOf(FirNonTrovatoError)
    expect((await riga(firId)).producerId).toBeNull()
  })

  it('un identificativo diverso: 422 e il FIR resta com era', async () => {
    const az = await azienda()
    const firId = await firSenzaRiferimenti(az, { pivaProduttore: partitaIvaUnica() })
    const altra = await creaDittaConRuolo(owner, az.tenantId, 'PRODUTTORE', {
      partitaIva: partitaIvaUnica(),
    })
    const prima = await riga(firId)

    await expect(collega(az, firId, 'PRODUTTORE', altra.ruoloId)).rejects.toBeInstanceOf(
      UnprocessableEntityException
    )
    expect(await riga(firId)).toEqual(prima)
    expect(await owner.activityLog.count({ where: { firId } })).toBe(0)
  })

  it('un codice fiscale diverso con la stessa partita IVA: 422', async () => {
    const az = await azienda()
    const piva = partitaIvaUnica()
    const firId = await firSenzaRiferimenti(az, {
      pivaProduttore: piva,
      cfProduttore: CF_PERSONA_VALIDO,
    })
    const altra = await creaDittaConRuolo(owner, az.tenantId, 'PRODUTTORE', {
      partitaIva: piva,
      codiceFiscale: CF_PERSONA_ALTRO,
    })
    await expect(collega(az, firId, 'PRODUTTORE', altra.ruoloId)).rejects.toBeInstanceOf(
      UnprocessableEntityException
    )
  })

  it('un anagrafica di un altra azienda e invisibile (RLS): 404', async () => {
    const a = await azienda()
    const b = await azienda()
    const piva = partitaIvaUnica()
    const firId = await firSenzaRiferimenti(a, { pivaProduttore: piva })
    const altrui = await creaDittaConRuolo(owner, b.tenantId, 'PRODUTTORE', { partitaIva: piva })

    await expect(collega(a, firId, 'PRODUTTORE', altrui.ruoloId)).rejects.toBeInstanceOf(
      NotFoundException
    )
    expect((await riga(firId)).producerId).toBeNull()
  })

  it('una parte gia collegata: 409, anche con la stessa riga', async () => {
    const az = await azienda()
    const piva = partitaIvaUnica()
    const firId = await firSenzaRiferimenti(az, { pivaProduttore: piva })
    const a = await creaDittaConRuolo(owner, az.tenantId, 'PRODUTTORE', { partitaIva: piva })
    await collega(az, firId, 'PRODUTTORE', a.ruoloId)
    const versione = (await riga(firId)).versione

    await expect(collega(az, firId, 'PRODUTTORE', a.ruoloId)).rejects.toBeInstanceOf(
      ConflictException
    )
    expect((await riga(firId)).versione).toBe(versione)
    expect(await owner.activityLog.count({ where: { firId } })).toBe(1)
  })

  it.each([
    ['DRAFT', 'FIR_PARTE_BOZZA'],
    ['CANCELLED', 'FIR_PARTE_ANNULLATO'],
  ] as const)('FIR %s: 409 %s e nessuna scrittura', async (stato, codice) => {
    const az = await azienda()
    const piva = partitaIvaUnica()
    const firId = await firSenzaRiferimenti(az, { pivaProduttore: piva, stato })
    const a = await creaDittaConRuolo(owner, az.tenantId, 'PRODUTTORE', { partitaIva: piva })

    await expect(collega(az, firId, 'PRODUTTORE', a.ruoloId)).rejects.toMatchObject({
      response: expect.objectContaining({ codice }),
    })
    expect((await riga(firId)).producerId).toBeNull()
  })

  it('una bozza non modificabile (in attesa della firma del produttore) si collega', async () => {
    const az = await azienda()
    const piva = partitaIvaUnica()
    const firId = await firSenzaRiferimenti(az, {
      pivaProduttore: piva,
      stato: 'AWAITING_PRODUCER',
    })
    const a = await creaDittaConRuolo(owner, az.tenantId, 'PRODUTTORE', { partitaIva: piva })
    await collega(az, firId, 'PRODUTTORE', a.ruoloId)
    expect((await riga(firId)).producerId).toBe(a.ruoloId)
  })

  it('una bozza con firme (non modificabile) si collega', async () => {
    const az = await azienda()
    const piva = partitaIvaUnica()
    const firId = await firSenzaRiferimenti(az, { pivaProduttore: piva, stato: 'DRAFT' })
    await owner.fIRSignature.create({
      data: {
        firId,
        tenantId: az.tenantId,
        userId: az.userId,
        role: 'PRODUTTORE',
        signedAt: new Date(),
        signatureValue: 'firma-di-prova',
        certificateHash: 'a'.repeat(64),
        documentHash: 'b'.repeat(64),
      },
    })
    const a = await creaDittaConRuolo(owner, az.tenantId, 'PRODUTTORE', { partitaIva: piva })
    await collega(az, firId, 'PRODUTTORE', a.ruoloId)
    expect((await riga(firId)).producerId).toBe(a.ruoloId)
  })

  it('una bozza legata a RENTRI (non modificabile) si collega', async () => {
    const az = await azienda()
    const piva = partitaIvaUnica()
    const firId = await firSenzaRiferimenti(az, { pivaProduttore: piva, stato: 'DRAFT' })
    await owner.fIR.update({
      where: { id: firId },
      data: { rentriNumeroFir: `RENTRI-${Date.now()}` },
    })
    const a = await creaDittaConRuolo(owner, az.tenantId, 'PRODUTTORE', { partitaIva: piva })
    await collega(az, firId, 'PRODUTTORE', a.ruoloId)
    expect((await riga(firId)).producerId).toBe(a.ruoloId)
  })

  it.each(['COMPLETED', 'AWAITING_CARRIER'] as const)(
    'FIR %s annullato all ente (rentri_stato_formulario Annullato): 409 FIR_PARTE_ANNULLATO',
    async stato => {
      const az = await azienda()
      const piva = partitaIvaUnica()
      const firId = await firSenzaRiferimenti(az, { pivaProduttore: piva, stato })
      await owner.fIR.update({ where: { id: firId }, data: { rentriStatoFormulario: 'Annullato' } })
      const a = await creaDittaConRuolo(owner, az.tenantId, 'PRODUTTORE', { partitaIva: piva })

      await expect(collega(az, firId, 'PRODUTTORE', a.ruoloId)).rejects.toMatchObject({
        response: expect.objectContaining({ codice: 'FIR_PARTE_ANNULLATO' }),
      })
      expect((await riga(firId)).producerId).toBeNull()
    }
  )

  it('la sede del FIR e di un altra ditta: 422, e le candidate la escludono', async () => {
    const az = await azienda()
    const piva = partitaIvaUnica()
    const firId = await firSenzaRiferimenti(az, {
      pivaProduttore: piva,
      cfProduttore: CF_PERSONA_VALIDO,
    })
    const perPiva = await creaDittaConRuolo(owner, az.tenantId, 'PRODUTTORE', { partitaIva: piva })
    const perCf = await creaDittaConRuolo(owner, az.tenantId, 'PRODUTTORE', {
      partitaIva: null,
      codiceFiscale: CF_PERSONA_VALIDO,
    })
    await owner.fIR.update({ where: { id: firId }, data: { producerSedeId: perCf.sedeId } })

    await expect(collega(az, firId, 'PRODUTTORE', perPiva.ruoloId)).rejects.toMatchObject({
      response: expect.objectContaining({ codice: 'ANAGRAFICA_SEDE_NON_CORRISPONDE' }),
    })
    const c = await nel(az.tenantId, () =>
      uc.candidati({ tenantId: az.tenantId, firId, ruolo: 'PRODUTTORE' })
    )
    expect(c.map(x => x.id)).toEqual([perCf.ruoloId])
    await collega(az, firId, 'PRODUTTORE', perCf.ruoloId)
    expect((await riga(firId)).producerId).toBe(perCf.ruoloId)
  })

  it('dopo il collegamento il FIR riletto espone il riferimento (il trasbordo parziale lo esige)', async () => {
    const az = await azienda()
    const piva = partitaIvaUnica()
    const firId = await firSenzaRiferimenti(az, { pivaProduttore: piva })
    const a = await creaDittaConRuolo(owner, az.tenantId, 'PRODUTTORE', { partitaIva: piva })
    await collega(az, firId, 'PRODUTTORE', a.ruoloId)
    const riletto = await nel(az.tenantId, () => repo.findById(firId))
    expect(riletto?.produttoreId).toBe(a.ruoloId)
  })

  it.each(['AWAITING_CARRIER', 'COMPLETED'] as const)('FIR %s: ammesso', async stato => {
    const az = await azienda()
    const piva = partitaIvaUnica()
    const firId = await firSenzaRiferimenti(az, { pivaProduttore: piva, stato })
    const a = await creaDittaConRuolo(owner, az.tenantId, 'PRODUTTORE', { partitaIva: piva })
    await collega(az, firId, 'PRODUTTORE', a.ruoloId)
    expect((await riga(firId)).producerId).toBe(a.ruoloId)
  })

  it('due collegamenti concorrenti della stessa parte: uno solo vince', async () => {
    const az = await azienda()
    const piva = partitaIvaUnica()
    // Due ditte valide per lo stesso snapshot: una per partita IVA, l'altra per codice fiscale.
    const firId = await firSenzaRiferimenti(az, {
      pivaProduttore: piva,
      cfProduttore: CF_PERSONA_VALIDO,
    })
    const a = await creaDittaConRuolo(owner, az.tenantId, 'PRODUTTORE', { partitaIva: piva })
    const b = await creaDittaConRuolo(owner, az.tenantId, 'PRODUTTORE', {
      partitaIva: null,
      codiceFiscale: CF_PERSONA_VALIDO,
    })

    const esiti = await Promise.allSettled([
      collega(az, firId, 'PRODUTTORE', a.ruoloId),
      collega(az, firId, 'PRODUTTORE', b.ruoloId),
    ])
    expect(esiti.filter(e => e.status === 'fulfilled')).toHaveLength(1)
    const rifiutato = esiti.find(e => e.status === 'rejected') as PromiseRejectedResult
    expect(rifiutato.reason).toBeInstanceOf(ConflictException)
    expect(await owner.activityLog.count({ where: { firId } })).toBe(1)
  })

  describe('candidati', () => {
    it('per partita IVA e per codice fiscale, solo del ruolo e solo della propria azienda', async () => {
      const a = await azienda()
      const b = await azienda()
      const piva = partitaIvaUnica()
      const firId = await firSenzaRiferimenti(a, { pivaProduttore: piva })
      const giusta = await creaDittaConRuolo(owner, a.tenantId, 'PRODUTTORE', { partitaIva: piva })
      await creaDittaConRuolo(owner, a.tenantId, 'PRODUTTORE', { partitaIva: partitaIvaUnica() })
      // Stessa ditta anche destinatario: una riga di un altro ruolo non e' una candidata produttore.
      const sede = await owner.sedeDitta.findFirstOrThrow({ where: { dittaId: giusta.dittaId } })
      await owner.destinatario.create({
        data: {
          tenantId: a.tenantId,
          dittaId: giusta.dittaId,
          sedeId: sede.id,
          numeroAutorizzazione: 'AUT-X',
        },
      })
      await creaDittaConRuolo(owner, b.tenantId, 'PRODUTTORE', { partitaIva: piva }) // altra azienda

      const c = await nel(a.tenantId, () =>
        uc.candidati({ tenantId: a.tenantId, firId, ruolo: 'PRODUTTORE' })
      )
      expect(c.map(x => x.id)).toEqual([giusta.ruoloId])
      expect(c[0]).toMatchObject({ partitaIva: piva })
    })

    it('zero candidate: elenco vuoto', async () => {
      const az = await azienda()
      const firId = await firSenzaRiferimenti(az, { pivaProduttore: partitaIvaUnica() })
      await expect(
        nel(az.tenantId, () => uc.candidati({ tenantId: az.tenantId, firId, ruolo: 'PRODUTTORE' }))
      ).resolves.toEqual([])
    })
  })
})
