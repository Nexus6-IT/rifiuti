/**
 * FIR in viaggio P11 — `fir_copie_cartacee_rentri` contro un Postgres reale, collegato COME `wasteflow_app` (RLS
 * ENABLE+FORCE): isolamento fra aziende, nessuna cancellazione, chiave esterna composta con `fir_id` NULLABLE (la copia
 * cartacea puo' riguardare un FIR che in WasteFlow non c'e'), coerenza verso/stato/conferma e il repository Prisma (una
 * decisione dell'utente non la cancella una lettura dell'ente).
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
import { CopieCartaceeRentriPrismaRepository } from '../../infrastructure/persistence/copie-cartacee-rentri.repository'
import { FIRPrismaRepository } from '../../infrastructure/persistence/fir-prisma.repository'
import {
  PrismaService,
  creaPrismaServiceApplicativo,
} from '../../infrastructure/persistence/prisma.service'
import { partitaIvaUnica } from '../../test-support/anagrafiche-di-test'
import { NuovaCopiaCartacea } from './copie-cartacee-rentri.port'

describe('FIR in viaggio P11 — fir_copie_cartacee_rentri, Postgres reale, ruolo wasteflow_app', () => {
  const owner = new PrismaClient({ datasourceUrl: urlProprietario })
  let app: PrismaService
  let repo: CopieCartaceeRentriPrismaRepository
  const tenantCreati: string[] = []
  const REG = '11111111-1111-4111-8111-111111111111'

  interface Azienda {
    t: string
    fir: string
  }

  async function azienda(): Promise<Azienda> {
    const t = (
      await owner.tenant.create({
        data: { partitaIva: partitaIvaUnica(), ragioneSociale: 'Copie SRL', country: 'IT' },
      })
    ).id
    tenantCreati.push(t)
    const sigla = partitaIvaUnica()
    const utente = (
      await owner.user.create({
        data: {
          tenantId: t,
          keycloakId: `kc-cp-${sigla}`,
          fiscalCode: `CPU${sigla}`.slice(0, 16),
          firstName: 'Prova',
          lastName: 'Copie',
          email: `cp-${sigla}@example.test`,
          role: 'OPERATOR',
        },
      })
    ).id
    const fir = FIR.create({
      produttoreId: REG,
      rifiuto: { cerCode: '150101', quantita: 100 },
      trasportatoreId: REG,
      destinatarioId: REG,
      tenantId: t,
      creatoDaUserId: utente,
    } as any)
    await new FIRPrismaRepository(owner as any, owner as any).save(fir)
    return { t, fir: fir.id }
  }

  const nelTenant = <R>(tenantId: string, fn: () => Promise<R>) =>
    TenantContext.run({ tenantId }, async () => await fn())

  const da = (a: Azienda, extra: Partial<NuovaCopiaCartacea> = {}): NuovaCopiaCartacea => ({
    firId: a.fir,
    numeroFir: 'ABCD 123456 X',
    verso: 'RICEVUTA',
    ruolo: 'PRODUTTORE',
    stato: 'DA_CONFERMARE',
    identificativoEnte: 'cart-1',
    ...extra,
  })

  beforeAll(async () => {
    app = creaPrismaServiceApplicativo()
    await app.onModuleInit()
    repo = new CopieCartaceeRentriPrismaRepository(app)
    const [r] = await app.$queryRaw<{ u: string }[]>`SELECT current_user AS u`
    expect(r.u).toBe('wasteflow_app')
  })

  afterAll(async () => {
    for (const t of tenantCreati) {
      try {
        await owner.fIR.deleteMany({ where: { tenantId: t } })
        await owner.user.deleteMany({ where: { tenantId: t } })
        await owner.tenant.delete({ where: { id: t } })
      } catch (e) {
        console.error(`pulizia copie: azienda ${t} non cancellata`, e)
      }
    }
    await owner.$disconnect()
    await app.$disconnect()
  })

  it('RLS ENABLE+FORCE con isolamento_azienda e sola_lettura', async () => {
    const [t] = await owner.$queryRawUnsafe<{ rls: boolean; forzata: boolean }[]>(
      `SELECT relrowsecurity AS rls, relforcerowsecurity AS forzata FROM pg_class
       WHERE relname = 'fir_copie_cartacee_rentri' AND relnamespace = 'public'::regnamespace`
    )
    expect(t).toEqual({ rls: true, forzata: true })
    const policy = await owner.$queryRawUnsafe<{ policyname: string }[]>(
      `SELECT policyname FROM pg_policies WHERE tablename = 'fir_copie_cartacee_rentri' ORDER BY policyname`
    )
    expect(policy.map(p => p.policyname)).toEqual(['isolamento_azienda', 'sola_lettura'])
  })

  it('registra e rilegge una copia ricevuta, con i filtri', async () => {
    const a = await azienda()
    const c = await nelTenant(a.t, () => repo.registra(a.t, da(a, { caricataIl: new Date() })))
    expect(c).toMatchObject({ firId: a.fir, verso: 'RICEVUTA', stato: 'DA_CONFERMARE' })
    expect(await nelTenant(a.t, () => repo.trova(a.t, c.id))).toMatchObject({ id: c.id })
    expect(
      (await nelTenant(a.t, () => repo.elenca(a.t, { stato: 'DA_CONFERMARE' }))).map(x => x.id)
    ).toEqual([c.id])
    expect(await nelTenant(a.t, () => repo.elenca(a.t, { verso: 'CARICATA' }))).toEqual([])
    expect(await nelTenant(a.t, () => repo.elenca(a.t, { numeroFir: 'ALTRO' }))).toEqual([])
  })

  it('una copia per identificativo, verso e ruolo: la seconda scrittura aggiorna, un altro ruolo ne crea una nuova', async () => {
    const a = await azienda()
    const c1 = await nelTenant(a.t, () => repo.registra(a.t, da(a)))
    const c2 = await nelTenant(a.t, () => repo.registra(a.t, da(a, { numIscrSito: 'OP1' })))
    expect(c2.id).toBe(c1.id)
    expect(c2.numIscrSito).toBe('OP1')
    await nelTenant(a.t, () => repo.registra(a.t, da(a, { ruolo: 'TRASPORTATORE' })))
    expect(await nelTenant(a.t, () => repo.elenca(a.t))).toHaveLength(2)
  })

  it('fir_id nullo: la copia di un FIR che non e in WasteFlow si registra e si rilegge', async () => {
    const a = await azienda()
    const c = await nelTenant(a.t, () => repo.registra(a.t, da(a, { firId: null })))
    expect(c.firId).toBeNull()
    expect(await nelTenant(a.t, () => repo.trova(a.t, c.id))).toMatchObject({ firId: null })
  })

  it('la presa visione data non si ritira da una lettura dell ente: CONFERMATA non torna DA_CONFERMARE', async () => {
    const a = await azienda()
    await nelTenant(a.t, () => repo.registra(a.t, da(a)))
    const quando = new Date()
    await nelTenant(a.t, () =>
      repo.registra(a.t, da(a, { stato: 'CONFERMATA', confermataIl: quando }))
    )
    // Lettura dell'ente che mostra la copia non confermata, con data null esplicita: CHECK conferma_coerente rispettato.
    const dopo = await nelTenant(a.t, () =>
      repo.registra(a.t, da(a, { stato: 'DA_CONFERMARE', confermataIl: null }))
    )
    expect(dopo.stato).toBe('CONFERMATA')
    expect(dopo.confermataIl).toEqual(quando)
    const [riga] = await owner.$queryRawUnsafe<{ stato: string; confermata_il: Date | null }[]>(
      `SELECT stato, confermata_il FROM fir_copie_cartacee_rentri WHERE id = '${dopo.id}'::uuid`
    )
    expect(riga.stato).toBe('CONFERMATA')
    expect(riga.confermata_il).not.toBeNull()
  })

  it('il respingimento azzera la data di conferma e una lettura dell ente non lo cancella', async () => {
    const a = await azienda()
    await nelTenant(a.t, () =>
      repo.registra(a.t, da(a, { stato: 'CONFERMATA', confermataIl: new Date() }))
    )
    const r = await nelTenant(a.t, () =>
      repo.registra(a.t, da(a, { stato: 'RESPINTA', confermataIl: null }))
    )
    expect(r).toMatchObject({ stato: 'RESPINTA', confermataIl: null })
    const dopo = await nelTenant(a.t, () => repo.registra(a.t, da(a, { stato: 'DA_CONFERMARE' })))
    expect(dopo).toMatchObject({ stato: 'RESPINTA', confermataIl: null })
    // Se l'ente mostra la presa visione (data presente) prevale.
    const quando = new Date()
    const conf = await nelTenant(a.t, () =>
      repo.registra(a.t, da(a, { stato: 'CONFERMATA', confermataIl: quando }))
    )
    expect(conf).toMatchObject({ stato: 'CONFERMATA' })
    expect(conf.confermataIl).toEqual(quando)
  })

  it('la copia caricata registra nome, tipo, dimensione e impronta, mai il file', async () => {
    const a = await azienda()
    const c = await nelTenant(a.t, () =>
      repo.registra(a.t, {
        firId: a.fir,
        numeroFir: 'ABCD 1 X',
        verso: 'CARICATA',
        ruolo: 'TRASPORTATORE',
        stato: 'CARICATA',
        identificativoEnte: 'mia-1',
        numIscrSito: 'OP1234ABC000002-AB0002',
        nomeFile: 'scansione.pdf',
        mime: 'application/pdf',
        dimensioneByte: 1234,
        sha256: 'a'.repeat(64),
        dataEmissione: new Date('2026-11-20T00:00:00Z'),
        produttoreDenominazione: 'Produttore SRL',
        caricataIl: new Date(),
      })
    )
    expect(c).toMatchObject({
      nomeFile: 'scansione.pdf',
      mime: 'application/pdf',
      dimensioneByte: 1234,
    })
    const colonne = await owner.$queryRawUnsafe<{ column_name: string }[]>(
      `SELECT column_name FROM information_schema.columns WHERE table_name = 'fir_copie_cartacee_rentri'`
    )
    expect(colonne.map(x => x.column_name)).not.toContain('contenuto')
    expect(colonne.map(x => x.column_name)).not.toContain('file_content')
  })

  it('da un’altra unità locale il tentativo incerto resta dov’è, e liberando tornano momento e riga di prima', async () => {
    const a = await azienda()
    const richiesta = {
      firId: a.fir,
      numeroFir: 'ABCD 9 X',
      sha256: 'b'.repeat(64),
      numIscrSito: 'OP1234ABC000002-AB0002',
      nomeFile: 'scansione.pdf',
      mime: 'application/pdf' as const,
      dimensioneByte: 10,
      dataEmissione: new Date('2026-11-20T00:00:00Z'),
      produttoreDenominazione: 'Produttore SRL',
      margineMs: 0,
      nuovoInvioConfermato: true,
    }
    const prima = await nelTenant(a.t, () => repo.prenotaInvio(a.t, richiesta))
    const altrove = await nelTenant(a.t, () =>
      repo.prenotaInvio(a.t, { ...richiesta, numIscrSito: 'OP1234ABC000003-AB0003' })
    )
    if (prima.esito !== 'PRENOTATA' || altrove.esito !== 'PRENOTATA') throw new Error('attese')
    expect(altrove.prenotazione.identificativo).not.toBe(prima.prenotazione.identificativo)
    await nelTenant(a.t, () => repo.liberaInvio(a.t, altrove.prenotazione))

    // La stessa unità riusa la sua riga; rifiutato, tornano il momento del tentativo di prima.
    const ancora = await nelTenant(a.t, () => repo.prenotaInvio(a.t, richiesta))
    if (ancora.esito !== 'PRENOTATA') throw new Error(ancora.esito)
    expect(ancora.prenotazione.identificativo).toBe(prima.prenotazione.identificativo)
    await nelTenant(a.t, () => repo.liberaInvio(a.t, ancora.prenotazione))

    const righe = await nelTenant(a.t, () => repo.elenca(a.t, { numeroFir: 'ABCD 9 X' }))
    expect(righe).toHaveLength(2)
    expect(righe.find(r => r.numIscrSito === 'OP1234ABC000002-AB0002')?.caricataIl).toEqual(
      prima.prenotazione.presaIl
    )
    expect(righe.find(r => r.numIscrSito === 'OP1234ABC000003-AB0003')?.caricataIl).toBeNull()
  })

  it("un altro tenant non vede le copie dell'azienda, nemmeno passando il tenant giusto nel filtro", async () => {
    const a = await azienda()
    const b = await azienda()
    const c = await nelTenant(a.t, () => repo.registra(a.t, da(a)))
    expect(await nelTenant(b.t, () => repo.elenca(a.t))).toEqual([])
    expect(await nelTenant(b.t, () => repo.trova(a.t, c.id))).toBeNull()
  })

  it("con il contesto di un'altra azienda la scrittura e' rifiutata dalla RLS", async () => {
    const a = await azienda()
    const b = await azienda()
    await expect(nelTenant(b.t, () => repo.registra(a.t, da(a)))).rejects.toThrow()
  })

  it('chiave composta, verso, ruolo, stato, mime, dimensione e coerenza: rifiutati dal database', async () => {
    const a = await azienda()
    const b = await azienda()
    const base = {
      numeroFir: 'ABCD 1 X',
      verso: 'RICEVUTA',
      ruolo: 'PRODUTTORE',
      stato: 'DA_CONFERMARE',
      identificativoEnte: 'x',
    }
    const crea = (extra: Record<string, unknown>) =>
      owner.firCopiaCartaceaRentri.create({
        data: { ...base, tenantId: a.t, firId: a.fir, ...extra },
      })
    // FIR di un altro tenant
    await expect(
      owner.firCopiaCartaceaRentri.create({ data: { ...base, tenantId: b.t, firId: a.fir } })
    ).rejects.toThrow()
    await expect(crea({ verso: 'BOH' })).rejects.toThrow()
    await expect(crea({ ruolo: 'DESTINATARIO' })).rejects.toThrow()
    await expect(crea({ stato: 'BOH' })).rejects.toThrow()
    await expect(crea({ mime: 'application/zip' })).rejects.toThrow()
    await expect(crea({ dimensioneByte: 5 * 1024 * 1024 + 1 })).rejects.toThrow()
    await expect(crea({ dimensioneByte: 0 })).rejects.toThrow()
    await expect(crea({ sha256: 'XYZ' })).rejects.toThrow()
    // Una copia caricata e' sempre CARICATA e del trasportatore; una ricevuta non e' mai «CARICATA».
    await expect(crea({ verso: 'CARICATA', stato: 'DA_CONFERMARE' })).rejects.toThrow()
    await expect(
      crea({ verso: 'CARICATA', stato: 'CARICATA', ruolo: 'PRODUTTORE' })
    ).rejects.toThrow()
    await expect(crea({ stato: 'CARICATA' })).rejects.toThrow()
    // CONFERMATA senza data di conferma, o data senza CONFERMATA.
    await expect(crea({ stato: 'CONFERMATA' })).rejects.toThrow()
    await expect(crea({ confermataIl: new Date() })).rejects.toThrow()
    await expect(crea({ stato: 'RESPINTA', confermataIl: new Date() })).rejects.toThrow()
  })

  it('il ruolo applicativo non cancella ne svuota la tabella, ma aggiorna', async () => {
    const a = await azienda()
    const c = await nelTenant(a.t, () => repo.registra(a.t, da(a)))
    await expect(
      nelTenant(a.t, () =>
        app.$executeRawUnsafe(`DELETE FROM fir_copie_cartacee_rentri WHERE id = '${c.id}'::uuid`)
      )
    ).rejects.toThrow(/permission denied/i)
    await expect(
      nelTenant(a.t, () => app.$executeRawUnsafe(`TRUNCATE fir_copie_cartacee_rentri`))
    ).rejects.toThrow(/permission denied/i)
    expect(await nelTenant(a.t, () => repo.elenca(a.t))).toHaveLength(1)
  })

  it('cancellando il FIR la copia collegata va via; quella senza FIR resta', async () => {
    const a = await azienda()
    await nelTenant(a.t, () => repo.registra(a.t, da(a)))
    const libera = await nelTenant(a.t, () =>
      repo.registra(a.t, da(a, { firId: null, identificativoEnte: 'libera-1' }))
    )
    await owner.fIR.deleteMany({ where: { id: a.fir } })
    expect((await nelTenant(a.t, () => repo.elenca(a.t))).map(x => x.id)).toEqual([libera.id])
  })
})
