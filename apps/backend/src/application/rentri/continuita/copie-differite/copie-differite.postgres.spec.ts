/**
 * Scansioni del FIR cartaceo salvate in continuita' (pila 14, P3a, migration `20261218110000`) su Postgres reale.
 * Il proprietario (superuser) prova CHECK, unico parziale e FK, che valgono anche per lui; `wasteflow_app` (RLS
 * ENABLE+FORCE, dentro il `TenantContext`) prova isolamento, privilegi, repository, casi d'uso e porte del
 * riallineamento. Il caricamento all'ente e' un doppio: nessuna chiamata di rete. Dati sintetici.
 *
 * Eseguire con `npm run test:postgres` (o jest con `jest.postgres.config.js`).
 */
import { PrismaClient } from '@prisma/client'
import { urlComeRuolo } from '../../../../infrastructure/database/client-come-ruolo'

const urlProprietario =
  process.env.DATABASE_URL ??
  'postgresql://wasteflow:wasteflow_ci@127.0.0.1:55901/wasteflow_ci?schema=public'
process.env.DATABASE_URL = urlComeRuolo(
  'wasteflow_app',
  process.env.DB_APP_PASSWORD ?? 'wasteflow_app_dev',
  urlProprietario
)
process.env.DATABASE_URL_SISTEMA = urlComeRuolo(
  'wasteflow_sistema',
  process.env.DB_SISTEMA_PASSWORD ?? 'wasteflow_sistema_dev',
  urlProprietario
)

import { createHash, randomUUID } from 'crypto'
import { TenantContext } from '../../../../core/context/tenant-context'
import { DomainException } from '../../../../domain/shared/domain-exception'
import { FIR } from '../../../../domain/fir/aggregates/fir.aggregate'
import { CopieCartaceeRentriPrismaRepository } from '../../../../infrastructure/persistence/copie-cartacee-rentri.repository'
import { FIRPrismaRepository } from '../../../../infrastructure/persistence/fir-prisma.repository'
import { PrismaSistemaService } from '../../../../infrastructure/persistence/prisma-sistema.service'
import {
  PrismaService,
  creaPrismaServiceApplicativo,
} from '../../../../infrastructure/persistence/prisma.service'
import { eDatabaseDiTestLocale } from '../../../../test-support/database-di-test'
import { partitaIvaUnica } from '../../../../test-support/anagrafiche-di-test'
import { cancellaAziendeDiProva } from '../../../../test-support/cancella-azienda-di-prova'
import {
  CaricaCopiaCartaceaUseCase,
  identificativoInvio,
  type ComandoCaricaCopiaCartacea,
  type ConfermaCopiaCartacea,
} from '../../carica-copia-cartacea.use-case'
import { eInvioInSospeso } from '../../copie-cartacee-rentri.port'
import { trovaFirIdPerNumeroVidimato } from '../../scorta/numero-vidimato-per-emissione'
import { ContinuitaAttivaService } from '../continuita-attiva.service'
import { PeriodiContinuitaRepository } from '../periodi-continuita.repository'
import { EsecuzioneRiallineamentoRepository } from '../riallineamento/esecuzione-riallineamento.repository'
import { EseguiVoceUseCase } from '../riallineamento/esegui-voce.use-case'
import { creaEsecutori } from '../riallineamento/esecutori'
import { LeggiElencoRiallineamentoUseCase } from '../riallineamento/leggi-elenco.use-case'
import { PorteRiallineamentoRentri } from '../riallineamento/porte-riallineamento'
import { RiallineamentiRepository } from '../riallineamento/riallineamenti.repository'
import { AnnullaCopiaDifferitaUseCase } from './annulla-copia-differita.use-case'
import { CaricaCopiaDifferitaUseCase } from './carica-copia-differita.use-case'
import { CopieDifferiteRepository } from './copie-differite.repository'
import { SalvaCopiaDifferitaUseCase } from './salva-copia-differita.use-case'

const REG = '11111111-1111-4111-8111-111111111111'
const PDF = Buffer.from('%PDF-1.4\n%sintetico\n', 'latin1')
const SHA_PDF = createHash('sha256').update(PDF).digest('hex')
const logger = { setContext: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() }

describe('Scansioni salvate in continuita (P3a) — Postgres reale, ruolo wasteflow_app', () => {
  const owner = new PrismaClient({ datasourceUrl: urlProprietario })
  let app: PrismaService
  let sistema: PrismaSistemaService
  let periodi: PeriodiContinuitaRepository
  let repo: CopieDifferiteRepository
  let salva: SalvaCopiaDifferitaUseCase
  let continuita: ContinuitaAttivaService
  const creati: string[] = []
  let n = 0

  interface Az {
    tenantId: string
    adminId: string
    periodoId: string
    partitaIva: string
  }

  /** Azienda con un periodo di continuita' APERTO. */
  async function azienda(nome: string): Promise<Az> {
    const piva = partitaIvaUnica()
    const t = await owner.tenant.create({
      data: { partitaIva: piva, ragioneSociale: nome, country: 'IT' },
    })
    creati.push(t.id)
    const k = `${Date.now()}-${++n}-${Math.round(Math.random() * 1e6)}`
    const admin = await owner.user.create({
      data: {
        tenantId: t.id,
        keycloakId: `kc-p3a-${k}`,
        fiscalCode: `P3A${n}ADMIN`.slice(0, 16),
        firstName: 'Mario',
        lastName: 'Rossi',
        email: `p3a-${k}@example.com`,
        role: 'ADMIN',
      },
    })
    const p = await periodi.apri(t.id, {
      apertoDa: admin.id,
      motivo: 'ente non disponibile',
      statoEnte: { FORMULARI: 'NON_DISPONIBILE' },
    })
    return { tenantId: t.id, adminId: admin.id, periodoId: p.id, partitaIva: piva }
  }

  const chiudi = (az: Az) =>
    periodi.chiudi(az.tenantId, { chiusoDa: az.adminId, motivo: 'ente tornato' })

  /** FIR emesso nel periodo; `trasportatore` = l'azienda e' il trasportatore (il codice fiscale coincide). */
  async function creaFir(
    az: Az,
    o: {
      periodoId?: string | null
      trasportatore?: boolean
      annullato?: boolean
      /** Numero vidimato consumato (USATO); `null` = nessuno. Default: `XYZW123456BC` per i FIR di continuita'. */
      numero?: string | null
    } = {}
  ): Promise<string> {
    const f = FIR.create({
      produttoreId: REG,
      rifiuto: { cerCode: '150101', quantita: 100 },
      trasportatoreId: REG,
      destinatarioId: REG,
      tenantId: az.tenantId,
      creatoDaUserId: az.adminId,
    } as never)
    await new FIRPrismaRepository(owner as never, owner as never).save(f)
    const periodoId = o.periodoId === undefined ? az.periodoId : o.periodoId
    if (periodoId) {
      await owner.$executeRaw`
        UPDATE firs SET status = 'AWAITING_CARRIER'::fir_status, continuita_periodo_id = ${periodoId}::uuid
         WHERE id = ${f.id}::uuid`
    }
    const numero = o.numero === undefined ? 'XYZW123456BC' : o.numero
    if (periodoId && numero) await consuma(az, f.id, numero)
    const cf = o.trasportatore === false ? '98765432109' : az.partitaIva
    await owner.$executeRaw`UPDATE firs SET carrier_codice_fiscale = ${cf} WHERE id = ${f.id}::uuid`
    if (o.annullato) {
      await owner.$executeRaw`UPDATE firs SET status = 'CANCELLED'::fir_status WHERE id = ${f.id}::uuid`
    }
    return f.id
  }

  /** Il numero vidimato `numero` consumato dal FIR (come fa l'emissione in continuita'). */
  const consuma = (az: Az, firId: string, numero: string) =>
    owner.rentriNumeroVidimato.create({
      data: {
        tenantId: az.tenantId,
        numIscrSito: 'OP0001P3A000001-MI0001',
        codiceBlocco: `B${randomUUID().slice(0, 8)}`,
        progressivo: 1,
        numeroFir: numero,
        qrCodeBytes: 'AAAA',
        stato: 'USATO',
        firId,
        dataVidimazione: new Date(),
        dataConsumo: new Date(),
      },
      select: { id: true },
    })

  const riga = (az: Az, firId: string, extra: Record<string, unknown> = {}) => ({
    tenantId: az.tenantId,
    firId,
    periodoId: az.periodoId,
    numeroFir: 'XYZW123456BC',
    dati: { numeroFir: 'XYZW123456BC' },
    file: PDF,
    nomeFile: 'scan.pdf',
    mime: 'application/pdf',
    dimensioneByte: PDF.length,
    sha256: 'a'.repeat(64),
    ...extra,
  })

  const comando = (az: Az, firId: string, extra: Record<string, unknown> = {}) => ({
    tenantId: az.tenantId,
    userId: az.adminId,
    firId,
    file: { nomeFile: 'scan.pdf', contenuto: PDF, mimeDichiarato: 'application/pdf' },
    numeroFir: 'XYZW 123456 BC',
    dataEmissione: new Date('2026-12-10T00:00:00.000Z'),
    produttore: { codiceFiscale: '12345678903', denominazione: 'Produttore Srl' },
    trasportatori: [{ codiceFiscale: az.partitaIva, denominazione: 'Noi Srl' }],
    ...extra,
  })

  async function errore(p: Promise<unknown>): Promise<string> {
    try {
      await p
    } catch (e) {
      return String((e as Error).message)
    }
    throw new Error('attesa una violazione, non e arrivata')
  }

  const lettura = (id: string) =>
    owner.$queryRaw<Array<{ stato: string; file_nullo: boolean; copia_id: string | null }>>`
      SELECT stato, (file IS NULL) AS file_nullo, copia_id::text AS copia_id
        FROM rentri_copie_cartacee_differite WHERE id = ${id}::uuid`.then(r => r[0])

  beforeAll(async () => {
    expect(eDatabaseDiTestLocale(urlProprietario)).toBe(true)
    app = creaPrismaServiceApplicativo()
    await app.onModuleInit()
    sistema = new PrismaSistemaService()
    const [r] = await app.$queryRaw<{ u: string }[]>`SELECT current_user AS u`
    expect(r.u).toBe('wasteflow_app')
    periodi = new PeriodiContinuitaRepository(app)
    repo = new CopieDifferiteRepository(app)
    continuita = new ContinuitaAttivaService(periodi)
    salva = new SalvaCopiaDifferitaUseCase(repo, continuita, logger as never)
  })

  afterAll(async () => {
    if (creati.length > 0) await cancellaAziendeDiProva(owner, creati)
    await owner.$disconnect()
    await app?.$disconnect()
    await sistema?.$disconnect()
  })

  describe('schema', () => {
    it('RLS abilitata e forzata, le due policy standard, nel catalogo delle tabelle con tenant_id', async () => {
      const r = await owner.$queryRaw<Array<{ s: boolean; f: boolean }>>`
        SELECT relrowsecurity AS s, relforcerowsecurity AS f FROM pg_class
         WHERE relname = 'rentri_copie_cartacee_differite' AND relnamespace = 'public'::regnamespace`
      expect(r).toEqual([{ s: true, f: true }])
      const policy = await owner.$queryRaw<Array<{ p: string }>>`
        SELECT policyname AS p FROM pg_policies
         WHERE schemaname = 'public' AND tablename = 'rentri_copie_cartacee_differite' ORDER BY 1`
      expect(policy).toEqual([{ p: 'isolamento_azienda' }, { p: 'sola_lettura' }])
      const colonna = await owner.$queryRaw<Array<{ n: bigint }>>`
        SELECT count(*)::bigint AS n FROM information_schema.columns
         WHERE table_name = 'rentri_copie_cartacee_differite' AND column_name = 'tenant_id'`
      expect(Number(colonna[0].n)).toBe(1)
    })

    it('privilegi: senza DELETE e TRUNCATE per i due ruoli applicativi', async () => {
      for (const ruolo of ['wasteflow_app', 'wasteflow_sistema']) {
        const r = await owner.$queryRawUnsafe<Array<Record<string, boolean>>>(
          `SELECT has_table_privilege('${ruolo}','rentri_copie_cartacee_differite','INSERT') AS i,
                  has_table_privilege('${ruolo}','rentri_copie_cartacee_differite','UPDATE') AS u,
                  has_table_privilege('${ruolo}','rentri_copie_cartacee_differite','DELETE') AS d,
                  has_table_privilege('${ruolo}','rentri_copie_cartacee_differite','TRUNCATE') AS t`
        )
        expect([ruolo, r[0]]).toEqual([ruolo, { i: true, u: true, d: false, t: false }])
      }
    })

    it('CHECK: il file c e solo in attesa (DA_CARICARE/IN_ERRORE), mai a CARICATA/ANNULLATA', async () => {
      const az = await azienda('Check SRL')
      const fir = await creaFir(az)
      expect(
        await errore(
          owner.rentriCopiaCartaceaDifferita.create({
            data: riga(az, fir, { stato: 'CARICATA' }),
          })
        )
      ).toContain('file_check')
      expect(
        await errore(
          owner.rentriCopiaCartaceaDifferita.create({
            data: riga(az, fir, { stato: 'ANNULLATA' }),
          })
        )
      ).toContain('file_check')
      expect(
        await errore(
          owner.rentriCopiaCartaceaDifferita.create({
            data: riga(az, fir, { file: null }),
          })
        )
      ).toContain('file_check')
      expect(
        await errore(
          owner.rentriCopiaCartaceaDifferita.create({
            data: riga(az, fir, { file: null, stato: 'IN_ERRORE' }),
          })
        )
      ).toContain('file_check')
      // Quelle ammesse.
      await owner.rentriCopiaCartaceaDifferita.create({
        data: riga(az, fir, { file: null, stato: 'CARICATA' }),
      })
    })

    it('CHECK: dimensione entro 5 MB e coerente col file; stato fra i quattro', async () => {
      const az = await azienda('Dimensione SRL')
      const fir = await creaFir(az)
      const grande = Buffer.alloc(5 * 1024 * 1024 + 1, 1)
      expect(
        await errore(
          owner.rentriCopiaCartaceaDifferita.create({
            data: riga(az, fir, { file: grande, dimensioneByte: grande.length }),
          })
        )
      ).toContain('dimensione_check')
      expect(
        await errore(
          owner.rentriCopiaCartaceaDifferita.create({
            data: riga(az, fir, { dimensioneByte: PDF.length + 1 }),
          })
        )
      ).toContain('dimensione_check')
      expect(
        await errore(
          owner.rentriCopiaCartaceaDifferita.create({
            data: riga(az, fir, { dimensioneByte: 0 }),
          })
        )
      ).toContain('dimensione_check')
      expect(
        await errore(
          owner.rentriCopiaCartaceaDifferita.create({
            data: riga(az, fir, { stato: 'BOH' }),
          })
        )
      ).toContain('stato_check')
      const esatto = Buffer.concat([PDF, Buffer.alloc(5 * 1024 * 1024 - PDF.length, 1)])
      await owner.rentriCopiaCartaceaDifferita.create({
        data: riga(az, fir, { file: esatto, dimensioneByte: esatto.length }),
      })
    })

    it('unico parziale: una sola in attesa per FIR; dopo ANNULLATA o CARICATA se ne puo salvare un altra', async () => {
      const az = await azienda('Unico SRL')
      const fir = await creaFir(az)
      const prima = await owner.rentriCopiaCartaceaDifferita.create({ data: riga(az, fir) })
      expect(
        await errore(owner.rentriCopiaCartaceaDifferita.create({ data: riga(az, fir) }))
      ).toContain('Unique constraint failed')
      expect(
        await errore(
          owner.rentriCopiaCartaceaDifferita.create({
            data: riga(az, fir, { stato: 'IN_ERRORE' }),
          })
        )
      ).toContain('Unique constraint failed')
      await owner.rentriCopiaCartaceaDifferita.update({
        where: { id: prima.id },
        data: { stato: 'ANNULLATA', file: null },
      })
      await owner.rentriCopiaCartaceaDifferita.create({ data: riga(az, fir) })
      // Un altro FIR della stessa azienda non e toccato.
      await owner.rentriCopiaCartaceaDifferita.create({ data: riga(az, await creaFir(az)) })
    })

    it('FK composte: il FIR e il periodo devono essere della stessa azienda', async () => {
      const a = await azienda('Fk A SRL')
      const b = await azienda('Fk B SRL')
      const firB = await creaFir(b)
      expect(
        await errore(owner.rentriCopiaCartaceaDifferita.create({ data: riga(a, firB) }))
      ).toContain('fir_fkey')
      const firA = await creaFir(a)
      expect(
        await errore(
          owner.rentriCopiaCartaceaDifferita.create({
            data: riga(a, firA, { periodoId: b.periodoId }),
          })
        )
      ).toContain('periodo_fkey')
    })
  })

  it('provenienza della copia: solo i due valori previsti, nullo ammesso', async () => {
    const az = await azienda('Provenienza check SRL')
    const crea = (provenienza: string | null) =>
      owner.firCopiaCartaceaRentri.create({
        data: {
          tenantId: az.tenantId,
          numeroFir: 'XYZW123456BC',
          verso: 'CARICATA',
          ruolo: 'TRASPORTATORE',
          stato: 'CARICATA',
          identificativoEnte: `ente-${randomUUID()}`,
          provenienza,
        },
      })
    for (const p of ['ESITO_INVIO', 'ELENCO_ENTE', null]) await crea(p)
    expect(await errore(crea('BOH'))).toContain('provenienza_valida')
  })

  describe('isolamento fra aziende (RLS)', () => {
    it('un altra azienda non vede ne scrive le scansioni; il proprietario di quel FIR si', async () => {
      const a = await azienda('Rls A SRL')
      const b = await azienda('Rls B SRL')
      const firA = await creaFir(a)
      const salvata = await repo.salva(a.tenantId, {
        firId: firA,
        periodoId: a.periodoId,
        numeroFir: 'XYZW123456BC',
        dati: { numeroFir: 'XYZW123456BC' } as never,
        file: PDF,
        nomeFile: 'scan.pdf',
        mime: 'application/pdf',
        sha256: 'b'.repeat(64),
        salvataDa: a.adminId,
      })
      const conta = (t: string) =>
        TenantContext.run(
          { tenantId: t },
          async () => await app.db.rentriCopiaCartaceaDifferita.count()
        )
      expect(await conta(a.tenantId)).toBe(1)
      expect(await conta(b.tenantId)).toBe(0)
      // Senza contesto di azienda: nessuna riga.
      expect(
        await app.db.rentriCopiaCartaceaDifferita.findMany({ where: { id: salvata.id } })
      ).toHaveLength(0)
      // Un'altra azienda non legge, non annulla, non segna: nessuna riga toccata.
      expect(await repo.leggi(b.tenantId, salvata.id)).toBeNull()
      expect(await repo.leggiConFile(b.tenantId, salvata.id)).toBeNull()
      expect(await repo.annulla(b.tenantId, salvata.id)).toBe(false)
      expect(await repo.segnaErrore(b.tenantId, salvata.id, 'X')).toBe(false)
      expect((await lettura(salvata.id)).stato).toBe('DA_CARICARE')
      // WITH CHECK: scrivere una riga dell'azienda A dal contesto di B e' respinto.
      await expect(
        TenantContext.run({ tenantId: b.tenantId }, async () =>
          app.db.rentriCopiaCartaceaDifferita.create({
            data: {
              ...riga(a, firA),
              dati: {},
            } as never,
          })
        )
      ).rejects.toThrow()
    })
  })

  describe('repository', () => {
    it('salva, elenca senza file, legge con il file, segna caricata (file cancellato)', async () => {
      const az = await azienda('Repo SRL')
      const fir = await creaFir(az)
      const s = await repo.salva(az.tenantId, {
        firId: fir,
        periodoId: az.periodoId,
        numeroFir: 'XYZW123456BC',
        dati: { numeroFir: 'XYZW123456BC' } as never,
        file: PDF,
        nomeFile: 'scan.pdf',
        mime: 'application/pdf',
        sha256: SHA_PDF,
        salvataDa: az.adminId,
      })
      expect(s).toMatchObject({ stato: 'DA_CARICARE', dimensioneByte: PDF.length, copiaId: null })
      const elenco = await repo.elenca(az.tenantId)
      expect(elenco).toHaveLength(1)
      expect(elenco[0]).not.toHaveProperty('file')
      const conFile = await repo.leggiConFile(az.tenantId, s.id)
      expect(conFile?.file.equals(PDF)).toBe(true)

      // Un secondo salvataggio per lo stesso FIR e' il 409 di dominio.
      await expect(
        repo.salva(az.tenantId, {
          firId: fir,
          periodoId: az.periodoId,
          numeroFir: 'XYZW123456BC',
          dati: { numeroFir: 'XYZW123456BC' } as never,
          file: PDF,
          nomeFile: 'altra.pdf',
          mime: 'application/pdf',
          sha256: 'd'.repeat(64),
          salvataDa: null,
        })
      ).rejects.toMatchObject({ metadata: { rule: 'COPIA_DIFFERITA_GIA_SALVATA' } })

      const copia = await owner.firCopiaCartaceaRentri.create({
        data: {
          tenantId: az.tenantId,
          firId: fir,
          numeroFir: 'XYZW123456BC',
          verso: 'CARICATA',
          ruolo: 'TRASPORTATORE',
          stato: 'CARICATA',
          identificativoEnte: `ente-${randomUUID()}`,
          sha256: SHA_PDF,
          provenienza: 'ESITO_INVIO',
        },
        select: { id: true },
      })
      expect(await repo.segnaCaricata(az.tenantId, s.id, copia.id)).toBe('CARICATA')
      expect(await lettura(s.id)).toEqual({
        stato: 'CARICATA',
        file_nullo: true,
        copia_id: copia.id,
      })
      // Chiusa: non si ri-segna, non si annulla, non si segna errore.
      expect(await repo.segnaCaricata(az.tenantId, s.id, copia.id)).toBe('NON_APERTA')
      expect(await repo.annulla(az.tenantId, s.id)).toBe(false)
      expect(await repo.segnaErrore(az.tenantId, s.id, 'X')).toBe(false)
      expect(await repo.caricataPerFir(az.tenantId, fir)).toBe(true)
      expect((await repo.perFir(az.tenantId, [fir])).get(fir)?.stato).toBe('CARICATA')
    })

    it('segnaErrore tiene il file e il solo codice; annulla cancella il file', async () => {
      const az = await azienda('Errore SRL')
      const fir = await creaFir(az)
      const crea = (firId: string) =>
        repo.salva(az.tenantId, {
          firId,
          periodoId: az.periodoId,
          numeroFir: 'XYZW123456BC',
          dati: { numeroFir: 'XYZW123456BC' } as never,
          file: PDF,
          nomeFile: 'scan.pdf',
          mime: 'application/pdf',
          sha256: 'e'.repeat(64),
          salvataDa: null,
        })
      const s = await crea(fir)
      expect(await repo.segnaErrore(az.tenantId, s.id, 'COPIA_CARTACEA_RIFIUTATA_DALL_ENTE')).toBe(
        true
      )
      expect(await lettura(s.id)).toMatchObject({ stato: 'IN_ERRORE', file_nullo: false })
      expect((await repo.leggi(az.tenantId, s.id))?.erroreCodice).toBe(
        'COPIA_CARTACEA_RIFIUTATA_DALL_ENTE'
      )
      // IN_ERRORE e ancora in attesa: si annulla.
      expect(await repo.annulla(az.tenantId, s.id)).toBe(true)
      expect(await lettura(s.id)).toEqual({ stato: 'ANNULLATA', file_nullo: true, copia_id: null })
      expect(await repo.annulla(az.tenantId, s.id)).toBe(false)
      // perFir ignora le annullate.
      expect((await repo.perFir(az.tenantId, [fir])).size).toBe(0)
      const fir2 = await creaFir(az)
      const s2 = await crea(fir2)
      expect(await repo.annulla(az.tenantId, s2.id)).toBe(true)
      expect((await lettura(s2.id)).file_nullo).toBe(true)
    })

    it('leggiFirPerSalvataggio: periodo, annullato, trasportatore', async () => {
      const az = await azienda('Fir SRL')
      const buono = await creaFir(az)
      const altro = await creaFir(az, { trasportatore: false })
      const digitale = await creaFir(az, { periodoId: null })
      const annullato = await creaFir(az, { annullato: true })
      expect(await repo.leggiFirPerSalvataggio(az.tenantId, buono)).toEqual({
        annullato: false,
        continuitaPeriodoId: az.periodoId,
        aziendaTrasportatrice: true,
        numeroVidimato: 'XYZW123456BC',
      })
      expect((await repo.leggiFirPerSalvataggio(az.tenantId, altro))?.aziendaTrasportatrice).toBe(
        false
      )
      expect(
        (await repo.leggiFirPerSalvataggio(az.tenantId, digitale))?.continuitaPeriodoId
      ).toBeNull()
      expect((await repo.leggiFirPerSalvataggio(az.tenantId, annullato))?.annullato).toBe(true)
      expect(await repo.firAnnullato(az.tenantId, annullato)).toBe(true)
      expect(await repo.firAnnullato(az.tenantId, buono)).toBe(false)
      // Un FIR di un'altra azienda non esiste per questa.
      const b = await azienda('Fir B SRL')
      expect(await repo.leggiFirPerSalvataggio(b.tenantId, buono)).toBeNull()
    })
  })

  describe('casi d uso', () => {
    it('salva: con continuita accesa e FIR del periodo si salva; senza periodo aperto 409', async () => {
      const az = await azienda('Salva SRL')
      const fir = await creaFir(az)
      const s = await salva.execute(comando(az, fir))
      expect(s).toMatchObject({ stato: 'DA_CARICARE', numeroFir: 'XYZW123456BC' })
      expect((await lettura(s.id)).file_nullo).toBe(false)

      await chiudi(az)
      continuita.invalida(az.tenantId) // come fa la disattivazione: la cache di 5 s non vale piu'
      const nuovoFir = await creaFir(az, { periodoId: null })
      await expect(salva.execute(comando(az, nuovoFir))).rejects.toMatchObject({
        metadata: { rule: 'CONTINUITA_NON_ATTIVA' },
      })
    })

    it('salva: senza firId il FIR e quello del periodo che ha consumato il numero (separatori ininfluenti)', async () => {
      const az = await azienda('PerNumero SRL')
      const fir = await creaFir(az, { numero: 'XYZW-123456/BC' })
      const altro = await creaFir(az, { numero: 'ABCD 777777 FG' })
      expect(await repo.trovaFirPerNumero(az.tenantId, az.periodoId, 'XYZW123456BC')).toBe(fir)
      expect(await repo.trovaFirPerNumero(az.tenantId, az.periodoId, 'QQQQ000001BC')).toBeNull()
      expect((await repo.leggiFirPerSalvataggio(az.tenantId, fir))?.numeroVidimato).toBe(
        'XYZW-123456/BC'
      )
      const s = await salva.execute(comando(az, undefined as never))
      expect(s.firId).toBe(fir)
      // Un numero che appartiene a un altro FIR non si lega a quello indicato.
      await expect(
        salva.execute(comando(az, altro, { numeroFir: 'XYZW 123456 BC' }))
      ).rejects.toMatchObject({ metadata: { rule: 'COPIA_DIFFERITA_FIR_NON_IDONEO' } })
      // Un'altra azienda non trova il FIR dal numero.
      const b = await azienda('PerNumero B SRL')
      expect(await repo.trovaFirPerNumero(b.tenantId, b.periodoId, 'XYZW123456BC')).toBeNull()
    })

    it('trovaFirIdPerNumeroVidimato: anche a periodo chiuso, senza separatori, solo della propria azienda (RLS)', async () => {
      const az = await azienda('Manuale SRL')
      const b = await azienda('Manuale B SRL')
      const fir = await creaFir(az, { numero: 'XYZW-123456/BC' })
      await chiudi(az)
      const cerca = (contesto: string, tenantId: string, numero = 'XYZW123456BC') =>
        TenantContext.run(
          { tenantId: contesto },
          async () => await trovaFirIdPerNumeroVidimato(app, tenantId, numero)
        )
      expect(await cerca(az.tenantId, az.tenantId)).toBe(fir)
      expect(await cerca(az.tenantId, az.tenantId, 'QQQQ000001BC')).toBeNull()
      expect(await cerca(b.tenantId, b.tenantId)).toBeNull()
      expect(await cerca(b.tenantId, az.tenantId)).toBeNull()
      await consuma(az, await creaFir(az, { numero: null }), 'XYZW 123456 BC')
      expect(await cerca(az.tenantId, az.tenantId)).toBeNull()
    })

    it('altriInvii: copie nostre con un altro file, anche rimaste senza FIR, e tentativi incerti', async () => {
      const az = await azienda('AltriInvii SRL')
      const b = await azienda('AltriInvii B SRL')
      const [mia, altra] = ['a'.repeat(64), 'b'.repeat(64)]
      const NUMERO = 'XYZW123456BC'
      const copia = (
        firId: string | null,
        identificativoEnte: string,
        sha256: string,
        extra = {}
      ) =>
        owner.firCopiaCartaceaRentri.create({
          data: {
            tenantId: az.tenantId,
            firId,
            numeroFir: NUMERO,
            verso: 'CARICATA',
            ruolo: 'TRASPORTATORE',
            stato: 'CARICATA',
            identificativoEnte: `${identificativoEnte}${randomUUID().slice(0, 20)}`,
            sha256,
            ...extra,
          },
        })
      const fir = await creaFir(az)
      const altri = (tenantId = az.tenantId) => repo.altriInvii(tenantId, fir, NUMERO, mia)
      expect(await altri()).toEqual({ registrata: false, incerta: null })
      const quando = new Date('2026-12-20T10:00:00.000Z')
      await copia(fir, 'incerta:', mia, { caricataIl: new Date('2026-12-21T10:00:00.000Z') })
      expect(await altri()).toEqual({ registrata: false, incerta: null })
      await copia(null, 'incerta:', altra, { caricataIl: quando })
      expect(await altri()).toEqual({ registrata: false, incerta: { dal: quando, nomeFile: null } })
      // Senza FIR ma con un altro numero: non c'entra.
      await copia(null, 'altro-numero-', altra, { numeroFir: 'ABCD777777FG' })
      expect((await altri()).registrata).toBe(false)
      await copia(null, 'orfana-', altra)
      expect((await altri()).registrata).toBe(true)
      expect(await altri(b.tenantId)).toEqual({ registrata: false, incerta: null })
      // Lo stesso file e' gia' registrato: si prosegue, il caso d'uso risponde «gia' presente» senza inviare.
      await copia(fir, 'stessa-', mia)
      expect(await altri()).toEqual({ registrata: false, incerta: null })
    })

    it('caricamento manuale di un FIR di continuita: copia legata, ricollegata se orfana, e voce trovata gia fatta', async () => {
      const az = await azienda('Manuale completo SRL')
      const fir = await creaFir(az, { numero: 'XYZW-123456/BC' })
      const porte = new PorteRiallineamentoRentri(
        app,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        repo,
        {} as never
      )
      const client = {
        elencaCopieCartaceeCaricate: jest.fn().mockResolvedValue({ risultati: [], paging: {} }),
        caricaCopiaCartacea: jest.fn().mockResolvedValue({ transazioneId: 'tx' }),
        attendiEsitoCaricamento: jest
          .fn()
          .mockResolvedValue({ errore: false, esito: { identificativo: `ente-${randomUUID()}` } }),
      }
      const uc = new CaricaCopiaCartaceaUseCase(
        new FIRPrismaRepository(app, app as never),
        client as never,
        new CopieCartaceeRentriPrismaRepository(app),
        {} as never,
        { getPrincipale: async () => ({ numIscrSito: 'OP0001P3A000001-MI0001' }) } as never,
        { moduliAttivi: async () => ['rentri'] } as never,
        app,
        logger as never
      )
      const { firId: _senza, userId: _utente, ...manuale } = comando(az, fir)
      const carica = () =>
        TenantContext.run({ tenantId: az.tenantId }, async () => await uc.execute(manuale))
      expect(await porte.copiaCartaceaRegistrata(az.tenantId, fir)).toBe(false)
      const prima = await carica()
      expect(prima).toMatchObject({ giaPresente: false, copia: { firId: fir } })
      expect(await porte.copiaCartaceaRegistrata(az.tenantId, fir)).toBe(true)
      // Come le copie registrate prima della correzione: senza FIR. La voce si chiude lo stesso, per numero.
      await owner.firCopiaCartaceaRentri.update({
        where: { id: prima.copia.id },
        data: { firId: null },
      })
      expect(await porte.copiaCartaceaRegistrata(az.tenantId, fir)).toBe(true)
      const dopo = await carica()
      expect(dopo).toMatchObject({ giaPresente: true, copia: { id: prima.copia.id, firId: fir } })
      expect(dopo.copia).toMatchObject({ nomeFile: 'scan.pdf', sha256: SHA_PDF, stato: 'CARICATA' })
      expect(client.caricaCopiaCartacea).toHaveBeenCalledTimes(1)
    })

    it('salva: FIR senza numero vidimato = non idoneo (fail closed), anche con firId esplicito', async () => {
      const az = await azienda('SenzaNumero SRL')
      const fir = await creaFir(az, { numero: null })
      await expect(salva.execute(comando(az, fir))).rejects.toMatchObject({
        metadata: { rule: 'COPIA_DIFFERITA_FIR_NON_IDONEO' },
      })
      expect(await repo.elenca(az.tenantId)).toHaveLength(0)
    })

    it('salva: FIR di un altro periodo, digitale, annullato o di un altro trasportatore = non idoneo', async () => {
      const az = await azienda('NonIdoneo SRL')
      const casi = [
        await creaFir(az, { periodoId: null }),
        await creaFir(az, { annullato: true }),
        await creaFir(az, { trasportatore: false }),
        randomUUID(),
      ]
      for (const firId of casi) {
        await expect(salva.execute(comando(az, firId))).rejects.toMatchObject({
          metadata: { rule: 'COPIA_DIFFERITA_FIR_NON_IDONEO' },
        })
      }
      expect(await repo.elenca(az.tenantId)).toHaveLength(0)
    })

    it('carica: invia con i dati salvati, segna CARICATA col riferimento alla copia e cancella il file', async () => {
      const az = await azienda('Carica SRL')
      const fir = await creaFir(az)
      const s = await salva.execute(comando(az, fir, { note: 'nota di prova' }))
      const copia = await owner.firCopiaCartaceaRentri.create({
        data: {
          tenantId: az.tenantId,
          firId: fir,
          numeroFir: 'XYZW123456BC',
          verso: 'CARICATA',
          ruolo: 'TRASPORTATORE',
          stato: 'CARICATA',
          identificativoEnte: `ente-${randomUUID()}`,
          sha256: SHA_PDF,
          provenienza: 'ESITO_INVIO',
        },
        select: { id: true },
      })
      const esegui = jest.fn().mockResolvedValue({ copia: { id: copia.id }, giaPresente: false })
      const carica = new CaricaCopiaDifferitaUseCase(
        repo,
        { get: () => ({ execute: esegui }) } as never,
        logger as never
      )
      expect(await carica.execute(az.tenantId, s.id)).toEqual({
        copiaId: copia.id,
        giaPresente: false,
      })
      const cmd = esegui.mock.calls[0][0]
      expect(cmd.numeroFir).toBe('XYZW123456BC')
      expect(cmd.note).toBe('nota di prova')
      expect(cmd.trasportatori[0].codiceFiscale).toBe(az.partitaIva)
      expect(cmd.file.contenuto.equals(PDF)).toBe(true)
      expect(await lettura(s.id)).toEqual({
        stato: 'CARICATA',
        file_nullo: true,
        copia_id: copia.id,
      })
      // Una seconda richiesta non ricarica.
      await expect(carica.execute(az.tenantId, s.id)).rejects.toMatchObject({
        metadata: { rule: 'COPIA_DIFFERITA_NON_CARICABILE' },
      })
      expect(esegui).toHaveBeenCalledTimes(1)
    })

    it('carica: errore dell ente = IN_ERRORE col solo codice (file tenuto), poi riprova e riesce', async () => {
      const az = await azienda('Riprova SRL')
      const fir = await creaFir(az)
      const s = await salva.execute(comando(az, fir))
      const copia = await owner.firCopiaCartaceaRentri.create({
        data: {
          tenantId: az.tenantId,
          firId: fir,
          numeroFir: 'XYZW123456BC',
          verso: 'CARICATA',
          ruolo: 'TRASPORTATORE',
          stato: 'CARICATA',
          identificativoEnte: `ente-${randomUUID()}`,
          sha256: SHA_PDF,
          provenienza: 'ESITO_INVIO',
        },
        select: { id: true },
      })
      const esegui = jest
        .fn()
        .mockRejectedValueOnce(Object.assign(new Error('file_content=JVBERi0x'), { status: 503 }))
        .mockResolvedValueOnce({ copia: { id: copia.id }, giaPresente: false })
      const carica = new CaricaCopiaDifferitaUseCase(
        repo,
        { get: () => ({ execute: esegui }) } as never,
        logger as never
      )
      await expect(carica.execute(az.tenantId, s.id)).rejects.toThrow()
      const dopo = await repo.leggi(az.tenantId, s.id)
      expect(dopo).toMatchObject({ stato: 'IN_ERRORE', erroreCodice: 'RENTRI_HTTP_503' })
      expect(JSON.stringify(dopo)).not.toContain('JVBERi0x')
      expect((await lettura(s.id)).file_nullo).toBe(false)
      await carica.execute(az.tenantId, s.id)
      expect((await lettura(s.id)).stato).toBe('CARICATA')
    })

    it('carica: FIR annullato nel frattempo = nessuna chiamata, la scansione resta con l avviso; la elimina l utente', async () => {
      const az = await azienda('Annullato SRL')
      const fir = await creaFir(az)
      const s = await salva.execute(comando(az, fir))
      await owner.$executeRaw`UPDATE firs SET status = 'CANCELLED'::fir_status WHERE id = ${fir}::uuid`
      const esegui = jest.fn()
      const carica = new CaricaCopiaDifferitaUseCase(
        repo,
        { get: () => ({ execute: esegui }) } as never,
        logger as never
      )
      await expect(carica.execute(az.tenantId, s.id)).rejects.toMatchObject({
        metadata: { rule: 'COPIA_DIFFERITA_FIR_ANNULLATO' },
      })
      expect(esegui).not.toHaveBeenCalled()
      expect(await lettura(s.id)).toMatchObject({ stato: 'DA_CARICARE', file_nullo: false })
      expect((await repo.leggi(az.tenantId, s.id))?.avviso).toBe('FIR_ANNULLATO')
      await new AnnullaCopiaDifferitaUseCase(repo, logger as never).execute(az.tenantId, s.id)
      expect(await lettura(s.id)).toMatchObject({ stato: 'ANNULLATA', file_nullo: true })
      expect((await repo.leggi(az.tenantId, s.id))?.avviso).toBeNull()
    })

    it('carica: due richieste in parallelo fanno UNA sola chiamata all ente; l altra e 409 IN_CORSO', async () => {
      const az = await azienda('Concorrenza SRL')
      const fir = await creaFir(az)
      const s = await salva.execute(comando(az, fir))
      const copia = await owner.firCopiaCartaceaRentri.create({
        data: {
          tenantId: az.tenantId,
          firId: fir,
          numeroFir: 'XYZW123456BC',
          verso: 'CARICATA',
          ruolo: 'TRASPORTATORE',
          stato: 'CARICATA',
          identificativoEnte: `ente-${randomUUID()}`,
          sha256: SHA_PDF,
          provenienza: 'ESITO_INVIO',
        },
        select: { id: true },
      })
      // L'ente risponde lentamente: la seconda richiesta parte mentre la prima e ancora in volo.
      const esegui = jest.fn(async () => {
        await new Promise(r => setTimeout(r, 300))
        return { copia: { id: copia.id }, giaPresente: false }
      })
      const carica = new CaricaCopiaDifferitaUseCase(
        repo,
        { get: () => ({ execute: esegui }) } as never,
        logger as never
      )
      const esiti = await Promise.allSettled([
        carica.execute(az.tenantId, s.id),
        carica.execute(az.tenantId, s.id),
        carica.execute(az.tenantId, s.id),
      ])
      expect(esegui).toHaveBeenCalledTimes(1)
      expect(esiti.filter(e => e.status === 'fulfilled')).toHaveLength(1)
      const respinti = esiti.filter(e => e.status === 'rejected') as PromiseRejectedResult[]
      expect(respinti).toHaveLength(2)
      for (const r of respinti) expect(r.reason.metadata.rule).toBe('COPIA_DIFFERITA_IN_CORSO')
      expect((await lettura(s.id)).stato).toBe('CARICATA')
    })

    it('claim: IN_CORSO si riprende solo se abbandonato da piu di 15 minuti; da CARICATA o ANNULLATA mai', async () => {
      const az = await azienda('Claim SRL')
      const fir = await creaFir(az)
      const s = await salva.execute(comando(az, fir))
      expect(await repo.reclama(az.tenantId, s.id)).toBe(true)
      expect((await lettura(s.id)).stato).toBe('IN_CORSO')
      expect(await repo.reclama(az.tenantId, s.id)).toBe(false)
      // Un IN_CORSO non si elimina: il file serve al caricamento in atto.
      expect(await repo.annulla(az.tenantId, s.id)).toBe(false)
      await owner.$executeRaw`
        UPDATE rentri_copie_cartacee_differite SET aggiornata_il = now() - interval '16 minutes'
         WHERE id = ${s.id}::uuid`
      expect(await repo.reclama(az.tenantId, s.id)).toBe(true)
      // Altra azienda: nessun effetto.
      const b = await azienda('Claim B SRL')
      expect(await repo.reclama(b.tenantId, s.id)).toBe(false)
      // L'esito di un tentativo fallito riporta a IN_ERRORE (file tenuto) e si puo riprendere.
      expect(await repo.segnaErrore(az.tenantId, s.id, 'RENTRI_HTTP_503')).toBe(true)
      expect(await lettura(s.id)).toMatchObject({ stato: 'IN_ERRORE', file_nullo: false })
      expect(await repo.reclama(az.tenantId, s.id)).toBe(true)
      await owner.$executeRaw`
        UPDATE rentri_copie_cartacee_differite SET stato = 'CARICATA', file = NULL WHERE id = ${s.id}::uuid`
      expect(await repo.reclama(az.tenantId, s.id)).toBe(false)
    })

    it('unico parziale: una scansione IN_CORSO conta come in attesa', async () => {
      const az = await azienda('UnicoCorso SRL')
      const fir = await creaFir(az)
      const s = await salva.execute(comando(az, fir))
      await repo.reclama(az.tenantId, s.id)
      await expect(salva.execute(comando(az, fir))).rejects.toMatchObject({
        metadata: { rule: 'COPIA_DIFFERITA_GIA_SALVATA' },
      })
    })

    it('carica: errore dell ente dopo il claim riporta IN_ERRORE e la riprova riesce', async () => {
      const az = await azienda('DopoClaim SRL')
      const fir = await creaFir(az)
      const s = await salva.execute(comando(az, fir))
      const esegui = jest
        .fn()
        .mockRejectedValueOnce(new Error('rete'))
        .mockResolvedValueOnce({
          copia: {
            id: (
              await owner.firCopiaCartaceaRentri.create({
                data: {
                  tenantId: az.tenantId,
                  firId: fir,
                  numeroFir: 'XYZW123456BC',
                  verso: 'CARICATA',
                  ruolo: 'TRASPORTATORE',
                  stato: 'CARICATA',
                  identificativoEnte: `ente-${randomUUID()}`,
                  sha256: SHA_PDF,
                  provenienza: 'ESITO_INVIO',
                },
                select: { id: true },
              })
            ).id,
          },
          giaPresente: false,
        })
      const carica = new CaricaCopiaDifferitaUseCase(
        repo,
        { get: () => ({ execute: esegui }) } as never,
        logger as never
      )
      await expect(carica.execute(az.tenantId, s.id)).rejects.toThrow('rete')
      expect((await lettura(s.id)).stato).toBe('IN_ERRORE')
      await carica.execute(az.tenantId, s.id)
      expect((await lettura(s.id)).stato).toBe('CARICATA')
    })

    it('elimina: ANNULLATA col file cancellato; una gia caricata non si elimina', async () => {
      const az = await azienda('Elimina SRL')
      const s = await salva.execute(comando(az, await creaFir(az)))
      const annulla = new AnnullaCopiaDifferitaUseCase(repo, logger as never)
      await annulla.execute(az.tenantId, s.id)
      expect(await lettura(s.id)).toMatchObject({ stato: 'ANNULLATA', file_nullo: true })
      await expect(annulla.execute(az.tenantId, s.id)).rejects.toBeInstanceOf(DomainException)
      await expect(annulla.execute(az.tenantId, randomUUID())).rejects.toMatchObject({
        code: 'NOT_FOUND',
      })
    })
  })

  function costruisci(carica: (c: ComandoCaricaCopiaCartacea) => unknown) {
    const caricaDiff = new CaricaCopiaDifferitaUseCase(
      repo,
      { get: () => ({ execute: carica }) } as never,
      logger as never
    )
    const porte = new PorteRiallineamentoRentri(
      app,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      repo,
      caricaDiff
    )
    const uc = new EseguiVoceUseCase(
      new EsecuzioneRiallineamentoRepository(app, sistema),
      porte,
      creaEsecutori(porte)
    )
    return { porte, uc }
  }

  describe('prenotazione dell invio: mai due POST della stessa copia', () => {
    const SITO = 'OP0001P3A000001-MI0001'
    const ALTRO_PDF = Buffer.from('%PDF-1.4\n%altro file\n', 'latin1')
    const MINUTI = 60_000

    /** Ente finto con memoria: conta i POST, puo' acquisire la copia e fallire dopo, puo' tenerne uno in sospeso. */
    function enteFinto() {
      const copie: Array<Record<string, unknown>> = []
      const stato = {
        post: 0,
        /** Errore restituito DOPO l'eventuale acquisizione. */
        errore: null as (Error & { status?: number }) | null,
        acquisisce: true,
        elencoNonDisponibile: false,
        blocco: Promise.resolve(),
        copie,
      }
      const client = {
        caricaCopiaCartacea: jest.fn(async (_sito: string, corpo: Record<string, unknown>) => {
          stato.post++
          const id = `ente-${randomUUID()}`
          await stato.blocco
          if (stato.acquisisce) {
            copie.push({
              identificativo: id,
              numero_fir: corpo.numero_fir,
              data_emissione: corpo.data_emissione,
              data_caricamento: new Date().toISOString(),
              produttore: corpo.produttore,
            })
          }
          if (stato.errore) throw stato.errore
          return { transazioneId: id }
        }),
        attendiEsitoCaricamento: jest.fn(async (id: string) => ({
          errore: false,
          esito: { identificativo: id },
        })),
        elencaCopieCartaceeCaricate: jest.fn(async () => {
          if (stato.elencoNonDisponibile) {
            throw Object.assign(new Error('non disponibile'), { status: 503 })
          }
          return { risultati: [...copie], paging: {} }
        }),
      }
      return { stato, client }
    }

    function casiDUso(client: unknown) {
      const manuale = new CaricaCopiaCartaceaUseCase(
        new FIRPrismaRepository(app, app as never),
        client as never,
        new CopieCartaceeRentriPrismaRepository(app),
        {} as never,
        { getPrincipale: async () => ({ numIscrSito: SITO }) } as never,
        { moduliAttivi: async () => ['rentri'] } as never,
        app,
        logger as never
      )
      const differito = new CaricaCopiaDifferitaUseCase(
        repo,
        { get: () => manuale } as never,
        logger as never
      )
      return { manuale, differito }
    }

    async function scenarioInvio(nome: string) {
      const az = await azienda(nome)
      const fir = await creaFir(az)
      const scansione = await salva.execute(comando(az, fir))
      await chiudi(az)
      const ente = enteFinto()
      const uc = casiDUso(ente.client)
      const { firId: _f, userId: _u, ...dati } = comando(az, fir)
      const aMano = (contenuto: Buffer = PDF, conferma?: ConfermaCopiaCartacea) =>
        TenantContext.run(
          { tenantId: az.tenantId },
          async () =>
            await uc.manuale.execute({
              ...dati,
              file: { nomeFile: 'mano.pdf', contenuto, mimeDichiarato: 'application/pdf' },
              conferma,
            })
        )
      const differita = (conferma?: ConfermaCopiaCartacea) =>
        uc.differito.execute(az.tenantId, scansione.id, conferma)
      const audit = () =>
        owner.activityLog.findMany({
          where: { tenantId: az.tenantId, action: { startsWith: 'RENTRI_COPIA_CARTACEA_' } },
          orderBy: { createdAt: 'asc' },
        })
      const righe = () =>
        owner.firCopiaCartaceaRentri.findMany({
          where: { tenantId: az.tenantId },
          orderBy: { rilevataIl: 'asc' },
        })
      /** Sposta indietro nel tempo i tentativi incerti (e le copie dell'ente), come se fossero passati i minuti. */
      const passano = async (minuti: number) => {
        await owner.$executeRaw`
          UPDATE fir_copie_cartacee_rentri
             SET caricata_il = caricata_il - make_interval(mins => ${minuti}::int),
                 rilevata_il = rilevata_il - make_interval(mins => ${minuti}::int)
           WHERE tenant_id = ${az.tenantId}::uuid`
        for (const c of ente.stato.copie) {
          c.data_caricamento = new Date(
            new Date(c.data_caricamento as string).getTime() - minuti * MINUTI
          ).toISOString()
        }
      }
      return {
        az,
        fir,
        scansione,
        ente: ente.stato,
        client: ente.client,
        aMano,
        differita,
        manuale: uc.manuale,
        audit,
        righe,
        passano,
        /** La conferma di un nuovo invio, con l'invio senza esito che la domanda mostra in questo momento. */
        confermato: async (): Promise<ConfermaCopiaCartacea> => {
          const [ultimo] = (await righe())
            .filter(eInvioInSospeso)
            .sort((x, y) => y.caricataIl!.getTime() - x.caricataIl!.getTime())
          return {
            userId: null,
            doppioneConfermato: {
              nonVerificate: [],
              principale: SITO,
              invioInSospeso: identificativoInvio(ultimo as never),
            },
          }
        },
      }
    }

    const regola = (e: unknown) => (e as DomainException).metadata?.rule
    const incerto = () => Object.assign(new Error('Bad Gateway'), { status: 502 })

    /** Le due esecuzioni partono insieme e il POST di chi arriva resta appeso finche' l'altra non ha finito. */
    async function insieme(
      ente: { blocco: Promise<void> },
      a: () => Promise<unknown>,
      b: () => Promise<unknown>
    ) {
      let sblocca: () => void = () => undefined
      ente.blocco = new Promise<void>(r => (sblocca = r))
      const pa = a()
      const pb = b()
      const primo = Promise.race([pa, pb].map(p => p.then(() => 1).catch(() => 1)))
      await Promise.race([primo, new Promise(r => setTimeout(r, 3000))])
      sblocca()
      return Promise.allSettled([pa, pb])
    }

    it('caricamento a mano e scansione salvata insieme, stesso file: un POST solo', async () => {
      const s = await scenarioInvio('Insieme SRL')
      const esiti = await insieme(s.ente, () => s.aMano(), s.differita)
      expect(s.ente.post).toBe(1)
      const respinti = esiti.filter(e => e.status === 'rejected') as PromiseRejectedResult[]
      expect(respinti).toHaveLength(1)
      expect(regola(respinti[0].reason)).toBe('COPIA_CARTACEA_ELABORAZIONE_NON_CONCLUSA')
      const righe = await s.righe()
      expect(righe).toHaveLength(1)
      expect(righe[0].identificativoEnte).toMatch(/^ente-/)
      // Chi e' stato respinto riprova: la copia c'e' gia', nessun POST in piu' e la scansione si chiude.
      await s.differita().catch(() => undefined)
      expect(s.ente.post).toBe(1)
      expect(await lettura(s.scansione.id)).toMatchObject({ stato: 'CARICATA', file_nullo: true })
    })

    it('due caricamenti a mano insieme dello stesso file: un POST solo', async () => {
      const s = await scenarioInvio('DueMano SRL')
      const esiti = await insieme(
        s.ente,
        () => s.aMano(),
        () => s.aMano()
      )
      expect(s.ente.post).toBe(1)
      expect(esiti.filter(e => e.status === 'fulfilled')).toHaveLength(1)
    })

    it('insieme con file DIVERSI: la scansione salvata non parte accanto a quella a mano', async () => {
      const s = await scenarioInvio('InsiemeDiversi SRL')
      await insieme(s.ente, () => s.aMano(ALTRO_PDF), s.differita)
      expect(s.ente.post).toBe(1)
    })

    it('processo caduto dopo il POST: la prenotazione resta e il nuovo tentativo non lo ripete', async () => {
      const s = await scenarioInvio('Caduto SRL')
      s.ente.blocco = new Promise<void>(() => undefined) // non risponde mai
      void s.aMano().catch(() => undefined)
      await new Promise<void>((ok, ko) => {
        const limite = Date.now() + 10_000
        const guarda = () =>
          s.ente.post === 1
            ? ok()
            : Date.now() > limite
              ? ko(new Error('nessun POST'))
              : void setTimeout(guarda, 20)
        guarda()
      })
      const e = await s.differita().catch(x => x)
      expect(regola(e)).toBe('COPIA_CARTACEA_ELABORAZIONE_NON_CONCLUSA')
      expect(s.ente.post).toBe(1)
    })

    it('rifiuto certo dell ente (400): la prenotazione si libera e si puo riprovare subito', async () => {
      const s = await scenarioInvio('Rifiuto SRL')
      s.ente.acquisisce = false
      s.ente.errore = Object.assign(new Error('bad'), { status: 400 })
      expect(regola(await s.aMano().catch(x => x))).toBe('COPIA_CARTACEA_RIFIUTATA_DALL_ENTE')
      s.ente.acquisisce = true
      s.ente.errore = null
      expect(await s.aMano()).toMatchObject({ giaPresente: false, copia: { firId: s.fir } })
      expect(s.ente.post).toBe(2)
      expect(await s.righe()).toHaveLength(1)
    })

    describe('esito incerto (punti 2 e 3)', () => {
      const riconosco = (identificativo: unknown): ConfermaCopiaCartacea => ({
        userId: null,
        copiaRiconosciuta: String(identificativo),
      })

      it('un ALTRO file dall esito incerto e poi arrivato all ente: non si attribuisce, si chiede', async () => {
        const s = await scenarioInvio('AltroFile SRL')
        s.ente.errore = incerto()
        await s.aMano(ALTRO_PDF).catch(() => undefined) // l'ente l'ha acquisita, noi non lo sappiamo
        s.ente.errore = null
        await s.passano(11)
        const [{ identificativo }] = s.ente.copie
        const e = await s.differita().catch(x => x)
        expect(regola(e)).toBe('COPIA_CARTACEA_DA_VERIFICARE')
        expect(e.metadata.copie).toMatchObject([{ identificativo }])
        expect(s.ente.post).toBe(1)
        expect(await lettura(s.scansione.id)).toMatchObject({ file_nullo: false, copia_id: null })
        // La riconosce chi ha caricato l'altro file: prende il posto del suo invio in sospeso.
        await s.aMano(ALTRO_PDF, riconosco(identificativo))
        expect(await s.righe()).toMatchObject([
          {
            identificativoEnte: identificativo,
            sha256: createHash('sha256').update(ALTRO_PDF).digest('hex'),
            firId: s.fir,
            provenienza: 'ELENCO_ENTE',
          },
        ])
        // Ora la scansione salvata e' di troppo: lo decide l'utente, il file resta.
        expect(regola(await s.differita().catch(x => x))).toBe(
          'COPIA_DIFFERITA_COPIA_GIA_REGISTRATA'
        )
        expect(s.ente.post).toBe(1)
        expect(await lettura(s.scansione.id)).toMatchObject({ file_nullo: false, copia_id: null })
      })

      /** W: caricata dal portale dell'ente, non da noi. */
      const dalPortale = () => ({
        identificativo: `portale-${randomUUID()}`,
        numero_fir: 'XYZW123456BC',
        data_emissione: '2026-12-10T00:00:00.000Z',
        data_caricamento: new Date().toISOString(),
        produttore: { codice_fiscale: '12345678903' },
      })

      it('X senza esito, W dal portale: nessun invio finche l utente non risponde; «e questa» registra e tiene il file', async () => {
        const s = await scenarioInvio('PortaleDopo SRL')
        s.ente.acquisisce = false
        s.ente.errore = incerto()
        await s.differita().catch(() => undefined)
        await s.passano(11)
        const w = dalPortale()
        s.ente.copie.push(w)
        for (const conferma of [undefined, await s.confermato()]) {
          expect(regola(await s.differita(conferma).catch(x => x))).toBe(
            'COPIA_CARTACEA_DA_VERIFICARE'
          )
        }
        expect(s.ente.post).toBe(1)
        expect(await s.audit()).toHaveLength(0)
        expect(await lettura(s.scansione.id)).toMatchObject({ file_nullo: false, copia_id: null })

        expect(await s.differita(riconosco(w.identificativo))).toMatchObject({ giaPresente: true })
        expect(s.ente.post).toBe(1)
        expect(await lettura(s.scansione.id)).toEqual({
          stato: 'DA_CARICARE',
          file_nullo: false,
          copia_id: null,
        })
        expect(await s.righe()).toMatchObject([
          { identificativoEnte: w.identificativo, provenienza: 'ELENCO_ENTE' },
        ])
        expect(await s.audit()).toMatchObject([
          {
            action: 'RENTRI_COPIA_CARTACEA_RICONOSCIUTA',
            firId: s.fir,
            metadata: { copiaRiconosciuta: w.identificativo },
          },
        ])
        // Riprovare senza altre conferme non invia e non cancella.
        expect(regola(await s.differita().catch(x => x))).toBe('COPIA_DIFFERITA_DA_CONFERMARE')
        expect(s.ente.post).toBe(1)
        expect((await lettura(s.scansione.id)).file_nullo).toBe(false)
        // Era un'altra: con la conferma dedicata il file parte, una volta sola, e la scansione si chiude.
        s.ente.acquisisce = true
        s.ente.errore = null
        const anche = { userId: null, ancheSeRegistrata: true }
        expect(await s.differita(anche)).toMatchObject({ giaPresente: false })
        expect(s.ente.post).toBe(2)
        expect(await lettura(s.scansione.id)).toMatchObject({ stato: 'CARICATA', file_nullo: true })
      })

      it('«non e questa»: serve anche la conferma del doppione, poi parte un invio solo; tutto nell audit', async () => {
        const s = await scenarioInvio('NonQuesta SRL')
        const w = dalPortale()
        s.ente.copie.push(w)
        const no = { userId: null, copieEscluse: [w.identificativo] }
        expect(regola(await s.differita(no).catch(x => x))).toBe(
          'COPIA_CARTACEA_POSSIBILE_DOPPIONE'
        )
        expect(s.ente.post).toBe(0)
        expect(
          await s.differita({
            ...no,
            doppioneConfermato: (await s.confermato()).doppioneConfermato,
          })
        ).toMatchObject({ giaPresente: false })
        expect(s.ente.post).toBe(1)
        expect(await lettura(s.scansione.id)).toMatchObject({ stato: 'CARICATA', file_nullo: true })
        expect((await s.audit()).map(a => a.action)).toEqual([
          'RENTRI_COPIA_CARTACEA_NON_RICONOSCIUTA',
          'RENTRI_COPIA_CARTACEA_NUOVO_INVIO_CONFERMATO',
        ])
      })

      it('riconoscimento: la copia e la traccia si scrivono insieme o per niente', async () => {
        const s = await scenarioInvio('TracciaInsieme SRL')
        const w = dalPortale()
        s.ente.copie.push(w)
        // Utente inesistente: la traccia viola la FK e la registrazione si annulla con lei.
        const rotta = { ...riconosco(w.identificativo), userId: randomUUID() }
        await expect(s.aMano(PDF, rotta)).rejects.toThrow()
        expect(await s.righe()).toHaveLength(0)
        expect(await s.audit()).toHaveLength(0)
        await s.aMano(PDF, { ...rotta, userId: s.az.adminId })
        expect(await s.righe()).toHaveLength(1)
        expect(await s.audit()).toMatchObject([
          { action: 'RENTRI_COPIA_CARTACEA_RICONOSCIUTA', userId: s.az.adminId, firId: s.fir },
        ])
      })

      it('due colleghi riconoscono la stessa copia per due file diversi: vale il primo', async () => {
        const s = await scenarioInvio('DueColleghi SRL')
        const w = dalPortale()
        s.ente.copie.push(w)
        const registro = new CopieCartaceeRentriPrismaRepository(app)
        const base = {
          numeroFir: 'XYZW123456BC',
          verso: 'CARICATA' as const,
          ruolo: 'TRASPORTATORE' as const,
          stato: 'CARICATA' as const,
          identificativoEnte: w.identificativo,
          provenienza: 'ELENCO_ENTE' as const,
        }
        await s.aMano(ALTRO_PDF, riconosco(w.identificativo))
        const altra = await TenantContext.run({ tenantId: s.az.tenantId }, async () =>
          registro.registra(s.az.tenantId, { ...base, sha256: SHA_PDF })
        )
        expect(altra.sha256).toBe(createHash('sha256').update(ALTRO_PDF).digest('hex'))
        expect(await s.audit()).toHaveLength(1)
        expect(regola(await s.aMano(PDF, riconosco(w.identificativo)).catch(x => x))).toBe(
          'COPIA_CARTACEA_SCELTA_NON_VALIDA'
        )
      })

      it('W gia presso l ente, X a mano riconosciuta in W: la scansione salvata resta con l avviso', async () => {
        const s = await scenarioInvio('PortalePrima SRL')
        const w = dalPortale()
        s.ente.copie.push(w)
        expect(regola(await s.aMano().catch(x => x))).toBe('COPIA_CARTACEA_DA_VERIFICARE')
        expect(await s.aMano(PDF, riconosco(w.identificativo))).toMatchObject({ giaPresente: true })
        expect(await lettura(s.scansione.id)).toMatchObject({ file_nullo: false, copia_id: null })
        expect((await repo.leggi(s.az.tenantId, s.scansione.id))?.avviso).toBe('COPIA_GIA_CARICATA')
      })

      it('copia dal nostro invio: ESITO_INVIO, che un adozione dall elenco non abbassa ne riscrive', async () => {
        const s = await scenarioInvio('Provenienza SRL')
        const { copia } = await s.aMano()
        expect(copia.provenienza).toBe('ESITO_INVIO')
        const registro = new CopieCartaceeRentriPrismaRepository(app)
        const dopo = await TenantContext.run({ tenantId: s.az.tenantId }, async () =>
          registro.registra(s.az.tenantId, {
            numeroFir: copia.numeroFir,
            verso: 'CARICATA',
            ruolo: 'TRASPORTATORE',
            stato: 'CARICATA',
            identificativoEnte: copia.identificativoEnte,
            sha256: 'f'.repeat(64),
            provenienza: 'ELENCO_ENTE',
          })
        )
        expect(dopo).toMatchObject({ provenienza: 'ESITO_INVIO', sha256: SHA_PDF })
        await s.differita()
        expect(await lettura(s.scansione.id)).toMatchObject({ stato: 'CARICATA', file_nullo: true })
      })

      it('lo stesso a mano: il nuovo file e un caricamento voluto, ognuno con la sua copia', async () => {
        const s = await scenarioInvio('AltroFileMano SRL')
        s.ente.errore = incerto()
        await s.aMano(ALTRO_PDF).catch(() => undefined)
        s.ente.errore = null
        const [tardiva] = s.ente.copie.splice(0) // acquisita, ma l'elenco non la mostra ancora
        await s.passano(11)
        expect(regola(await s.aMano().catch(x => x))).toBe('COPIA_CARTACEA_POSSIBILE_DOPPIONE')
        expect(s.ente.post).toBe(1)
        expect(await s.aMano(PDF, await s.confermato())).toMatchObject({
          giaPresente: false,
          copia: { sha256: SHA_PDF },
        })
        expect(s.ente.post).toBe(2)
        // La copia dell'altro file, se arriva, resta senza esito: non e' stata attribuita a questo.
        const righe = await s.righe()
        expect(righe.map(r => r.identificativoEnte)).not.toContain(tardiva.identificativo)
        expect(righe.map(r => r.identificativoEnte)).toContain(s.ente.copie[0].identificativo)
      })

      it('il margine riparte al secondo tentativo incerto', async () => {
        const s = await scenarioInvio('Margine SRL')
        s.ente.errore = incerto()
        s.ente.acquisisce = false
        await s.aMano().catch(() => undefined)
        await s.passano(11)
        await s.aMano(PDF, await s.confermato()).catch(() => undefined) // confermato: di nuovo incerto
        expect(s.ente.post).toBe(2)
        for (const minuti of [0, 9]) {
          await s.passano(minuti)
          expect(regola(await s.aMano().catch(x => x))).toBe(
            'COPIA_CARTACEA_ELABORAZIONE_NON_CONCLUSA'
          )
          expect(s.ente.post).toBe(2)
        }
      })

      it('la copia del PRIMO tentativo compare dopo il secondo: si chiede, nessun terzo POST', async () => {
        const s = await scenarioInvio('PrimoTardi SRL')
        s.ente.errore = incerto()
        await s.aMano().catch(() => undefined)
        const [tardiva] = s.ente.copie.splice(0) // acquisita, ma l'elenco non la mostra ancora
        s.ente.acquisisce = false
        await s.passano(11)
        await s.aMano(PDF, await s.confermato()).catch(() => undefined)
        expect(s.ente.post).toBe(2)
        tardiva.data_caricamento = new Date(Date.now() - 11 * MINUTI).toISOString()
        s.ente.copie.push(tardiva)
        await s.passano(11)
        expect(regola(await s.aMano().catch(x => x))).toBe('COPIA_CARTACEA_DA_VERIFICARE')
        expect(await s.aMano(PDF, riconosco(tardiva.identificativo))).toMatchObject({
          giaPresente: true,
          copia: { identificativoEnte: tardiva.identificativo },
        })
        expect(s.ente.post).toBe(2)
      })

      it('job: margine passato ed elenco vuoto, si ferma e chiede una persona; col gesto e la conferma parte', async () => {
        const originale = process.env.RENTRI_COPIA_DIFFERITA_AUTOMATICA
        process.env.RENTRI_COPIA_DIFFERITA_AUTOMATICA = 'true'
        try {
          const s = await scenarioInvio('JobFermo SRL')
          const { id: voceId } = await owner.rentriRiallineamento.create({
            data: {
              tenantId: s.az.tenantId,
              periodoId: s.az.periodoId,
              tipo: 'COPIA_CARTACEA',
              oggettoTipo: 'FIR',
              oggettoId: s.fir,
            },
          })
          const voce = () => owner.rentriRiallineamento.findUniqueOrThrow({ where: { id: voceId } })
          const giro = async () => {
            await owner.$executeRaw`
              UPDATE rentri_riallineamenti SET bloccata_fino = NULL WHERE id = ${voceId}::uuid`
            await costruisci(c => s.manuale.execute(c)).uc.eseguiAzienda(s.az.tenantId, {
              serviziEseguibili: new Set(['FORMULARI']),
            })
          }
          s.ente.acquisisce = false
          s.ente.errore = incerto()
          await giro()
          expect(s.ente.post).toBe(1)
          expect((await voce()).stato).toBe('DA_FARE') // riprovabile
          await s.passano(11)
          s.ente.acquisisce = true
          s.ente.errore = null
          await giro()
          expect(await voce()).toMatchObject({
            stato: 'IN_ERRORE',
            ultimoErroreCodice: 'COPIA_CARTACEA_POSSIBILE_DOPPIONE',
          })
          expect((await voce()).ultimoErrore).toContain('Serve una persona')
          await giro()
          expect(s.ente.post).toBe(1)
          expect(await lettura(s.scansione.id)).toMatchObject({ file_nullo: false })
          expect(await s.audit()).toHaveLength(0)

          expect(await s.differita(await s.confermato())).toMatchObject({ giaPresente: false })
          expect(s.ente.post).toBe(2)
          expect(await lettura(s.scansione.id)).toMatchObject({
            stato: 'CARICATA',
            file_nullo: true,
          })
          expect(await s.audit()).toMatchObject([
            { action: 'RENTRI_COPIA_CARTACEA_NUOVO_INVIO_CONFERMATO', firId: s.fir },
          ])
        } finally {
          if (originale === undefined) delete process.env.RENTRI_COPIA_DIFFERITA_AUTOMATICA
          else process.env.RENTRI_COPIA_DIFFERITA_AUTOMATICA = originale
        }
      })

      it('tentativo incerto e elenco dell ente non leggibile: non si ritenta alla cieca', async () => {
        const s = await scenarioInvio('AllaCieca SRL')
        s.ente.errore = incerto()
        await s.aMano().catch(() => undefined)
        s.ente.errore = null
        s.ente.elencoNonDisponibile = true
        await s.passano(11)
        expect(regola(await s.differita().catch(x => x))).toBe(
          'COPIA_CARTACEA_ELENCO_NON_LEGGIBILE'
        )
        expect(s.ente.post).toBe(1)
      })
    })
  })

  describe('riallineamento (porte, esecutore, elenco)', () => {
    const originale = process.env.RENTRI_COPIA_DIFFERITA_AUTOMATICA
    afterEach(() => {
      if (originale === undefined) delete process.env.RENTRI_COPIA_DIFFERITA_AUTOMATICA
      else process.env.RENTRI_COPIA_DIFFERITA_AUTOMATICA = originale
    })

    /** Azienda con un FIR in continuita' e la scansione salvata, periodo CHIUSO e voce COPIA_CARTACEA. */
    async function scenario(nome: string, opzioni: { scansione?: boolean } = {}) {
      const az = await azienda(nome)
      const fir = await creaFir(az)
      const scansione = opzioni.scansione === false ? null : await salva.execute(comando(az, fir))
      await chiudi(az)
      const v = await owner.rentriRiallineamento.create({
        data: {
          tenantId: az.tenantId,
          periodoId: az.periodoId,
          tipo: 'COPIA_CARTACEA',
          oggettoTipo: 'FIR',
          oggettoId: fir,
        },
      })
      return { az, fir, scansione, voceId: v.id }
    }

    const statoVoce = (id: string) =>
      owner.rentriRiallineamento.findUniqueOrThrow({ where: { id } })

    it('flag spento: la voce resta a gesto, nessun caricamento, la scansione resta in attesa', async () => {
      delete process.env.RENTRI_COPIA_DIFFERITA_AUTOMATICA
      const { az, scansione, voceId } = await scenario('Spento SRL')
      const carica = jest.fn()
      const { uc } = costruisci(carica)
      const r = await uc.eseguiAzienda(az.tenantId, { serviziEseguibili: new Set(['FORMULARI']) })
      expect(r.esiti.SALTATA).toBe(1)
      expect(carica).not.toHaveBeenCalled()
      expect((await statoVoce(voceId)).stato).toBe('DA_FARE')
      expect((await lettura((scansione as { id: string }).id)).stato).toBe('DA_CARICARE')
    })

    it('flag acceso con la scansione salvata: la carica, la voce e FATTA e i byte sono cancellati', async () => {
      process.env.RENTRI_COPIA_DIFFERITA_AUTOMATICA = 'true'
      const { az, fir, scansione, voceId } = await scenario('Acceso SRL')
      const copia = await owner.firCopiaCartaceaRentri.create({
        data: {
          tenantId: az.tenantId,
          firId: fir,
          numeroFir: 'XYZW123456BC',
          verso: 'CARICATA',
          ruolo: 'TRASPORTATORE',
          stato: 'CARICATA',
          identificativoEnte: `ente-${randomUUID()}`,
          sha256: SHA_PDF,
          provenienza: 'ESITO_INVIO',
        },
        select: { id: true },
      })
      const carica = jest.fn().mockResolvedValue({ copia: { id: copia.id }, giaPresente: false })
      // La copia registrata chiuderebbe la voce con il controllo locale: si prova il percorso dell'esecutore.
      const { uc } = costruisci(carica)
      jest
        .spyOn(PorteRiallineamentoRentri.prototype, 'copiaCartaceaRegistrata')
        .mockResolvedValueOnce(false)
      const r = await uc.eseguiAzienda(az.tenantId, { serviziEseguibili: new Set(['FORMULARI']) })
      expect(r.esiti.FATTA).toBe(1)
      expect(carica).toHaveBeenCalledTimes(1)
      expect((await statoVoce(voceId)).stato).toBe('FATTA')
      expect(await lettura((scansione as { id: string }).id)).toMatchObject({
        stato: 'CARICATA',
        file_nullo: true,
      })
    })

    it('flag acceso senza scansione: IN_ERRORE definitivo che richiede una persona, nessuna chiamata', async () => {
      process.env.RENTRI_COPIA_DIFFERITA_AUTOMATICA = 'true'
      const { az, voceId } = await scenario('SenzaScansione SRL', { scansione: false })
      const carica = jest.fn()
      const { uc } = costruisci(carica)
      const r = await uc.eseguiAzienda(az.tenantId, { serviziEseguibili: new Set(['FORMULARI']) })
      expect(r.esiti.IN_ERRORE).toBe(1)
      expect(carica).not.toHaveBeenCalled()
      expect(await statoVoce(voceId)).toMatchObject({
        stato: 'IN_ERRORE',
        ultimoErroreCodice: 'RIALLINEAMENTO_RICHIEDE_INTERVENTO',
      })
    })

    it('flag acceso, rifiuto dell ente: la voce va IN_ERRORE col codice e la scansione resta IN_ERRORE col file', async () => {
      process.env.RENTRI_COPIA_DIFFERITA_AUTOMATICA = 'true'
      const { az, scansione, voceId } = await scenario('Rifiuto SRL')
      const carica = jest
        .fn()
        .mockRejectedValue(
          DomainException.businessRuleViolation(
            'COPIA_CARTACEA_RIFIUTATA_DALL_ENTE',
            'cf 12345678903'
          )
        )
      const { uc } = costruisci(carica)
      const r = await uc.eseguiAzienda(az.tenantId, { serviziEseguibili: new Set(['FORMULARI']) })
      expect(r.esiti.IN_ERRORE).toBe(1)
      const voce = await statoVoce(voceId)
      expect(voce.ultimoErroreCodice).toBe('COPIA_CARTACEA_RIFIUTATA_DALL_ENTE')
      expect(String(voce.ultimoErrore)).not.toContain('12345678903')
      expect(await lettura((scansione as { id: string }).id)).toMatchObject({
        stato: 'IN_ERRORE',
        file_nullo: false,
      })
    })

    it('FIR annullato: la voce e NON_DOVUTA, la scansione resta con l avviso (decisione 3)', async () => {
      delete process.env.RENTRI_COPIA_DIFFERITA_AUTOMATICA
      const { az, fir, scansione, voceId } = await scenario('FirAnnullato SRL')
      await owner.$executeRaw`UPDATE firs SET status = 'CANCELLED'::fir_status WHERE id = ${fir}::uuid`
      const { uc } = costruisci(jest.fn())
      const r = await uc.eseguiAzienda(az.tenantId, { serviziEseguibili: new Set(['FORMULARI']) })
      expect(r.esiti.NON_DOVUTA).toBe(1)
      expect((await statoVoce(voceId)).stato).toBe('NON_DOVUTA')
      const id = (scansione as { id: string }).id
      expect(await lettura(id)).toMatchObject({ stato: 'DA_CARICARE', file_nullo: false })
      expect((await repo.leggi(az.tenantId, id))?.avviso).toBe('FIR_ANNULLATO')
    })

    it('FIR annullato in continuita: la voce NUMERO_DA_ANNULLARE non tocca la scansione, che resta con l avviso', async () => {
      delete process.env.RENTRI_COPIA_DIFFERITA_AUTOMATICA
      const az = await azienda('AnnulloContinuita SRL')
      const fir = await creaFir(az)
      const scansione = await salva.execute(comando(az, fir))
      await owner.$executeRaw`UPDATE firs SET status = 'CANCELLED'::fir_status WHERE id = ${fir}::uuid`
      await chiudi(az)
      const v = await owner.rentriRiallineamento.create({
        data: {
          tenantId: az.tenantId,
          periodoId: az.periodoId,
          tipo: 'NUMERO_DA_ANNULLARE',
          oggettoTipo: 'FIR',
          oggettoId: fir,
        },
      })
      const { uc } = costruisci(jest.fn())
      await uc.eseguiAzienda(az.tenantId, { serviziEseguibili: new Set(['FORMULARI']) })
      expect(await lettura(scansione.id)).toMatchObject({ stato: 'DA_CARICARE', file_nullo: false })
      expect((await repo.elenca(az.tenantId))[0].avviso).toBe('FIR_ANNULLATO')
      expect((await statoVoce(v.id)).stato).toBe('DA_FARE')
    })

    it('scansione caricata col clic (flag spento): il controllo locale chiude la voce FATTA', async () => {
      delete process.env.RENTRI_COPIA_DIFFERITA_AUTOMATICA
      const { az, scansione, voceId } = await scenario('Clic SRL')
      await owner.$executeRaw`
        UPDATE rentri_copie_cartacee_differite SET stato = 'CARICATA', file = NULL
         WHERE id = ${(scansione as { id: string }).id}::uuid`
      const { uc } = costruisci(jest.fn())
      const r = await uc.eseguiAzienda(az.tenantId, { serviziEseguibili: new Set() })
      expect(r.esiti.FATTA).toBe(1)
      expect((await statoVoce(voceId)).stato).toBe('FATTA')
    })

    /** Copia certa presso l'ente per il FIR, come dopo un caricamento a mano. */
    const copiaCerta = (
      az: Az,
      fir: string,
      sha256: string,
      provenienza: string | null = 'ESITO_INVIO'
    ) =>
      owner.firCopiaCartaceaRentri.create({
        data: {
          tenantId: az.tenantId,
          firId: fir,
          numeroFir: 'XYZW123456BC',
          verso: 'CARICATA',
          ruolo: 'TRASPORTATORE',
          stato: 'CARICATA',
          identificativoEnte: `ente-${randomUUID()}`,
          sha256,
          provenienza,
        },
        select: { id: true },
      })
    const inErrore = (id: string) => owner.$executeRaw`
      UPDATE rentri_riallineamenti SET stato = 'IN_ERRORE', tentativi = 5,
             ultimo_errore_codice = 'RIALLINEAMENTO_RICHIEDE_INTERVENTO'
       WHERE id = ${id}::uuid`
    const giro = (uc: EseguiVoceUseCase, az: Az) =>
      uc.eseguiAzienda(az.tenantId, { serviziEseguibili: new Set(['FORMULARI']) })

    it('voce gia IN_ERRORE: la copia caricata a mano la chiude, e l azienda entra nel giro', async () => {
      delete process.env.RENTRI_COPIA_DIFFERITA_AUTOMATICA
      const { az, fir, voceId } = await scenario('ErroreChiusa SRL', { scansione: false })
      await owner.$executeRaw`UPDATE rentri_riallineamenti SET stato = 'IN_CORSO' WHERE id = ${voceId}::uuid`
      await inErrore(voceId)
      await copiaCerta(az, fir, 'c'.repeat(64))
      const esecuzione = new EsecuzioneRiallineamentoRepository(app, sistema)
      expect(await esecuzione.tenantConVociAperte(new Date())).toContain(az.tenantId)
      const { uc } = costruisci(jest.fn())
      expect((await giro(uc, az)).esiti.FATTA).toBe(1)
      expect((await statoVoce(voceId)).stato).toBe('FATTA')
      expect(await esecuzione.tenantConVociAperte(new Date())).not.toContain(az.tenantId)
    })

    it('azienda con sole voci IN_ERRORE che nulla ha risolto: non occupa la rotazione', async () => {
      const { az, fir, voceId } = await scenario('SoloErrore SRL', { scansione: false })
      await owner.$executeRaw`UPDATE rentri_riallineamenti SET stato = 'IN_CORSO' WHERE id = ${voceId}::uuid`
      await inErrore(voceId)
      const esecuzione = new EsecuzioneRiallineamentoRepository(app, sistema)
      const inGiro = async () =>
        (await esecuzione.tenantConVociAperte(new Date())).includes(az.tenantId)
      expect(await inGiro()).toBe(false)
      // Una copia incerta non risolve nulla; una registrata senza FIR ma con il numero vidimato si'.
      const c = await copiaCerta(az, fir, 'c'.repeat(64))
      const segna = (data: object) =>
        owner.firCopiaCartaceaRentri.update({ where: { id: c.id }, data })
      await segna({ identificativoEnte: 'incerta:x' })
      expect(await inGiro()).toBe(false)
      await segna({ identificativoEnte: `ente-${randomUUID()}`, firId: null })
      expect(await inGiro()).toBe(true)
      await segna({ numeroFir: 'ZZZZ999999ZZ' })
      expect(await inGiro()).toBe(false)
      await owner.$executeRaw`UPDATE firs SET status = 'CANCELLED'::fir_status WHERE id = ${fir}::uuid`
      expect(await inGiro()).toBe(true)
    })

    it('voce gia IN_ERRORE senza copia: resta IN_ERRORE e non si riesegue, neanche a flag acceso', async () => {
      process.env.RENTRI_COPIA_DIFFERITA_AUTOMATICA = 'true'
      const { az, voceId } = await scenario('ErroreResta SRL')
      await owner.$executeRaw`UPDATE rentri_riallineamenti SET stato = 'IN_CORSO' WHERE id = ${voceId}::uuid`
      await inErrore(voceId)
      const carica = jest.fn()
      const { uc } = costruisci(carica)
      const r = await giro(uc, az)
      expect(carica).not.toHaveBeenCalled()
      expect(Object.values(r.esiti).reduce((a, b) => a + b, 0)).toBe(0)
      expect(await statoVoce(voceId)).toMatchObject({ stato: 'IN_ERRORE', tentativi: 5 })
    })

    it.each([
      ['stesso file dal nostro invio', SHA_PDF, 'ESITO_INVIO'],
      ['stessa impronta, riconosciuta nell elenco', SHA_PDF, 'ELENCO_ENTE'],
      ['stessa impronta, provenienza non nota', SHA_PDF, null],
      ['un altro file', 'd'.repeat(64), 'ESITO_INVIO'],
    ])(
      'copia caricata a mano (%s): la voce si chiude, la scansione resta con l avviso e la elimina l utente',
      async (_nome, sha256, provenienza) => {
        delete process.env.RENTRI_COPIA_DIFFERITA_AUTOMATICA
        const { az, fir, scansione, voceId } = await scenario('GiaCaricata SRL')
        const id = (scansione as { id: string }).id
        expect((await repo.leggi(az.tenantId, id))?.avviso).toBeNull()
        await copiaCerta(az, fir, sha256, provenienza)
        await giro(costruisci(jest.fn()).uc, az)
        expect((await statoVoce(voceId)).stato).toBe('FATTA')
        expect(await lettura(id)).toEqual({
          stato: 'DA_CARICARE',
          file_nullo: false,
          copia_id: null,
        })
        expect((await repo.elenca(az.tenantId))[0].avviso).toBe('COPIA_GIA_CARICATA')
        await new AnnullaCopiaDifferitaUseCase(repo, logger as never).execute(az.tenantId, id)
        expect(await lettura(id)).toMatchObject({ stato: 'ANNULLATA', file_nullo: true })
      }
    )

    it('avviso: conta la copia rimasta senza FIR con lo stesso numero, non un invio senza esito ne la copia di altri', async () => {
      const { az, fir, scansione } = await scenario('Avviso SRL')
      const id = (scansione as { id: string }).id
      const avviso = async () => (await repo.perFir(az.tenantId, [fir])).get(fir)?.avviso
      const c = await copiaCerta(az, fir, 'd'.repeat(64))
      const segna = (data: object) =>
        owner.firCopiaCartaceaRentri.update({ where: { id: c.id }, data })
      await segna({ identificativoEnte: 'incerta:x' })
      expect(await avviso()).toBeNull()
      await segna({ identificativoEnte: `ente-${randomUUID()}`, firId: null })
      expect(await avviso()).toBe('COPIA_GIA_CARICATA')
      await segna({ numeroFir: 'ZZZZ999999ZZ' })
      expect(await avviso()).toBeNull()
      await segna({ firId: fir, verso: 'RICEVUTA', stato: 'DA_CONFERMARE' })
      expect(await avviso()).toBeNull()
      // Durante un caricamento in atto non si dice niente.
      await segna({ verso: 'CARICATA', stato: 'CARICATA' })
      await repo.reclama(az.tenantId, id)
      expect(await avviso()).toBeNull()
    })

    it('voce segnata come non dovuta: la scansione resta con l avviso e si puo ancora caricare', async () => {
      const { az, scansione, voceId } = await scenario('NonDovuta SRL')
      const id = (scansione as { id: string }).id
      await owner.$executeRaw`
        UPDATE rentri_riallineamenti SET stato = 'NON_DOVUTA', motivo_chiusura = 'fatta sul portale',
               chiusa_da = ${az.adminId}::uuid
         WHERE id = ${voceId}::uuid`
      expect((await repo.leggi(az.tenantId, id))?.avviso).toBe('NON_DOVUTA')
      const elenco = await new LeggiElencoRiallineamentoUseCase(
        new RiallineamentiRepository(app),
        repo
      ).execute(az.tenantId, az.periodoId)
      expect(elenco.voci[0].scansioneSalvata).toMatchObject({ avviso: 'NON_DOVUTA' })
      expect(await lettura(id)).toMatchObject({ stato: 'DA_CARICARE', file_nullo: false })
    })

    const abbandona = (id: string) => owner.$executeRaw`
      UPDATE rentri_copie_cartacee_differite
         SET stato = 'IN_CORSO', aggiornata_il = now() - interval '16 minutes' WHERE id = ${id}::uuid`

    it('IN_CORSO abbandonato con un altra copia registrata: si vede in errore e si puo eliminare', async () => {
      const { az, fir, scansione } = await scenario('Bloccata SRL')
      const id = (scansione as { id: string }).id
      await copiaCerta(az, fir, 'e'.repeat(64))
      const annulla = new AnnullaCopiaDifferitaUseCase(repo, logger as never)
      // Caricamento davvero in atto: non si elimina, e il messaggio lo dice.
      await repo.reclama(az.tenantId, id)
      await expect(annulla.execute(az.tenantId, id)).rejects.toMatchObject({
        metadata: { rule: 'COPIA_DIFFERITA_IN_CORSO' },
      })
      await abbandona(id)
      expect((await repo.leggi(az.tenantId, id))?.stato).toBe('IN_ERRORE')
      const esegui = jest.fn()
      const carica = new CaricaCopiaDifferitaUseCase(
        repo,
        { get: () => ({ execute: esegui }) } as never,
        logger as never
      )
      await expect(carica.execute(az.tenantId, id)).rejects.toMatchObject({
        metadata: { rule: 'COPIA_DIFFERITA_COPIA_GIA_REGISTRATA' },
      })
      expect(esegui).not.toHaveBeenCalled()
      await annulla.execute(az.tenantId, id)
      expect(await lettura(id)).toMatchObject({ stato: 'ANNULLATA', file_nullo: true })
    })

    it('IN_CORSO abbandonato: il job (flag acceso) lo riprende', async () => {
      process.env.RENTRI_COPIA_DIFFERITA_AUTOMATICA = 'true'
      const { az, fir, scansione, voceId } = await scenario('Ripresa SRL')
      const id = (scansione as { id: string }).id
      await abbandona(id)
      const esegui = jest.fn().mockImplementation(async () => ({
        copia: await copiaCerta(az, fir, SHA_PDF),
        giaPresente: false,
      }))
      await giro(costruisci(esegui).uc, az)
      expect(esegui).toHaveBeenCalledTimes(1)
      expect((await statoVoce(voceId)).stato).toBe('FATTA')
      expect((await lettura(id)).stato).toBe('CARICATA')
    })

    it('elenco: la voce espone la scansione salvata (mai il file) e AUTOMATICA solo con flag acceso e scansione in attesa', async () => {
      const { az, scansione } = await scenario('Elenco SRL')
      const leggi = new LeggiElencoRiallineamentoUseCase(new RiallineamentiRepository(app), repo)
      delete process.env.RENTRI_COPIA_DIFFERITA_AUTOMATICA
      const spento = await leggi.execute(az.tenantId, az.periodoId)
      expect(spento.voci[0]).toMatchObject({
        tipo: 'COPIA_CARTACEA',
        esecuzione: 'GESTO',
        scansioneSalvata: {
          id: (scansione as { id: string }).id,
          numeroFir: (scansione as { numeroFir: string }).numeroFir,
          nomeFile: 'scan.pdf',
          stato: 'DA_CARICARE',
        },
      })
      expect(JSON.stringify(spento)).not.toContain('JVBER')
      process.env.RENTRI_COPIA_DIFFERITA_AUTOMATICA = 'true'
      const acceso = await leggi.execute(az.tenantId, az.periodoId)
      expect(acceso.voci[0].esecuzione).toBe('AUTOMATICA')
      // Senza scansione: a gesto anche con il flag acceso.
      const senza = await scenario('ElencoSenza SRL', { scansione: false })
      const elencoSenza = await leggi.execute(senza.az.tenantId, senza.az.periodoId)
      expect(elencoSenza.voci[0]).toMatchObject({ esecuzione: 'GESTO', scansioneSalvata: null })
    })
  })
})
