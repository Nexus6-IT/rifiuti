/**
 * Esecuzione del riallineamento (K8b) su Postgres reale, collegato COME `wasteflow_app` (RLS ENABLE+FORCE) e dentro
 * il `TenantContext`: presa in carico con lock a scadenza (due giri insieme = una sola esecuzione), worker caduto,
 * voce chiusa da altri mentre si lavora, errori fino a `IN_ERRORE`, controlli locali, voci a gesto mai eseguite,
 * RLS, selezione delle aziende e le query SQL delle porte (registro, copie cartacee, FIR incerti). Il proprietario
 * prepara i dati. Nessuna chiamata all'ente (porte finte).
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

import { randomUUID } from 'crypto'
import { TenantContext } from '../../../../core/context/tenant-context'
import { FIR } from '../../../../domain/fir/aggregates/fir.aggregate'
import type { RiallineamentoTipo } from '../../../../domain/rentri/continuita/codici'
import { FIRPrismaRepository } from '../../../../infrastructure/persistence/fir-prisma.repository'
import { PrismaSistemaService } from '../../../../infrastructure/persistence/prisma-sistema.service'
import {
  PrismaService,
  creaPrismaServiceApplicativo,
} from '../../../../infrastructure/persistence/prisma.service'
import { eDatabaseDiTestLocale } from '../../../../test-support/database-di-test'
import { partitaIvaUnica } from '../../../../test-support/anagrafiche-di-test'
import { cancellaAziendeDiProva } from '../../../../test-support/cancella-azienda-di-prova'
import { PeriodiContinuitaRepository } from '../periodi-continuita.repository'
import { EsecuzioneRiallineamentoRepository } from './esecuzione-riallineamento.repository'
import { EseguiVoceUseCase } from './esegui-voce.use-case'
import type { EsecutoreVoce, EsitoEsecuzione, PorteRiallineamento } from './esecutori'
import { PorteRiallineamentoRentri } from './porte-riallineamento'
import { CopieDifferiteRepository } from '../copie-differite/copie-differite.repository'
import { RiallineamentiRepository } from './riallineamenti.repository'

const REG = '11111111-1111-4111-8111-111111111111'
const TUTTI = new Set(['FORMULARI', 'DATI_REGISTRI'] as const)
/** Il caricamento all'ente non si prova qui (porte finte): ogni test che lo usa lo sostituisce. */
const caricaDifferitaFinta = { execute: async () => ({ copiaId: 'x', giaPresente: false }) }

describe('Esecuzione del riallineamento RENTRI (K8b, Postgres reale, ruolo wasteflow_app)', () => {
  const owner = new PrismaClient({ datasourceUrl: urlProprietario })
  let app: PrismaService
  let sistema: PrismaSistemaService
  let periodi: PeriodiContinuitaRepository
  let esecuzione: EsecuzioneRiallineamentoRepository
  let candidati: RiallineamentiRepository
  const creati: string[] = []
  let n = 0

  interface Az {
    tenantId: string
    adminId: string
    periodoId: string
    partitaIva: string
    registroId: string
  }

  /** Azienda con un periodo di continuita' gia' chiuso (le voci stanno su un periodo chiuso). */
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
        keycloakId: `kc-k8b-${k}`,
        fiscalCode: `K8B${n}ADMIN`.slice(0, 16),
        firstName: 'Mario',
        lastName: 'Rossi',
        email: `k8b-${k}@example.com`,
        role: 'ADMIN',
      },
    })
    const sede = await owner.rentriUnitaLocale.create({
      data: {
        tenantId: t.id,
        numIscrSito: `OP0001K8B${String(n).padStart(5, '0')}-MI0001`,
        denominazione: 'Sede',
        principale: true,
      },
    })
    const registro = await owner.registroRifiuti.create({
      data: {
        tenantId: t.id,
        unitaLocaleId: sede.id,
        descrizione: `Registro ${nome}`,
        identificativoRentri: `R${String(n).padStart(10, '0')}`,
        invioRentriAutomaticoDal: new Date('2020-01-01T00:00:00Z'),
      },
    })
    const p = await periodi.apri(t.id, {
      apertoDa: admin.id,
      motivo: 'ente non disponibile',
      statoEnte: { FORMULARI: 'NON_DISPONIBILE' },
    })
    return {
      tenantId: t.id,
      adminId: admin.id,
      periodoId: p.id,
      partitaIva: piva,
      registroId: registro.id,
    }
  }

  const chiudiPeriodo = (az: Az) =>
    periodi.chiudi(az.tenantId, { chiusoDa: az.adminId, motivo: 'ente tornato' })

  async function voce(
    az: Az,
    tipo: RiallineamentoTipo,
    oggettoId: string = randomUUID(),
    oggettoTipo = 'FIR'
  ): Promise<string> {
    const v = await owner.rentriRiallineamento.create({
      data: { tenantId: az.tenantId, periodoId: az.periodoId, tipo, oggettoTipo, oggettoId },
    })
    return v.id
  }

  const leggiVoce = (id: string) => owner.rentriRiallineamento.findUniqueOrThrow({ where: { id } })

  /** FIR di prova: bozza, poi (se `periodoId`) emesso in continuita' nello stesso UPDATE (trigger K3). */
  async function creaFir(
    az: Az,
    o: {
      periodoId?: string
      sync?: string
      errore?: string
      tentativi?: number
      annullato?: boolean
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
    if (o.periodoId) {
      await owner.$executeRaw`
        UPDATE firs SET status = 'AWAITING_CARRIER'::fir_status, continuita_periodo_id = ${o.periodoId}::uuid
         WHERE id = ${f.id}::uuid`
    }
    if (o.sync) {
      await owner.$executeRaw`
        UPDATE firs SET status = 'AWAITING_CARRIER'::fir_status,
               rentri_sync_status = ${o.sync}::rentri_sync_status,
               rentri_last_sync_error_code = ${o.errore ?? null},
               rentri_last_sync_error = ${o.errore ? 'errore di prova' : null},
               rentri_sync_attempts = ${o.tentativi ?? 1}
         WHERE id = ${f.id}::uuid`
    }
    if (o.annullato) {
      await owner.$executeRaw`UPDATE firs SET status = 'CANCELLED'::fir_status WHERE id = ${f.id}::uuid`
    }
    return f.id
  }

  /** Porte finte: tutte le risposte stanno in `stato`; le chiamate si contano. */
  function porteFinte(stato: Partial<Record<string, unknown>> = {}) {
    const chiamate: string[] = []
    const porte: PorteRiallineamento = {
      leggiFirDigitale: async () => null,
      firAnnullato: async () => (stato.firAnnullato as boolean | undefined) ?? false,
      formularioPressoEnte: async () => false,
      adottaFormulario: async () => true,
      annotazioniDaPersona: async () => 0,
      copiaCartaceaRegistrata: async () => (stato.copiaRegistrata as boolean | undefined) ?? false,
      scansioneDifferita: async () =>
        (stato.scansione as
          | { id: string; stato: 'DA_CARICARE' | 'CARICATA' | 'IN_ERRORE' }
          | undefined) ?? null,
      caricaScansioneDifferita: async () => {
        chiamate.push('caricaScansioneDifferita')
        return { ok: true as const }
      },
      annullaScansioniDifferite: async () => {
        chiamate.push('annullaScansioniDifferite')
      },
      chiudiScansioneGiaRegistrata: async () => undefined,
      annotazioniDaTrasmettere: async () => 0,
      trasmettiRegistro: async () => undefined,
      inviiRegistroAttivi: () => true,
    }
    return { porte, chiamate }
  }

  function esecutoreChe(
    risultato: () => Promise<EsitoEsecuzione>,
    chiamate: string[] = []
  ): EsecutoreVoce {
    return {
      servizio: 'FORMULARI',
      esegui: async () => {
        chiamate.push('esegui')
        return risultato()
      },
    }
  }

  const caso = (
    esecutore: EsecutoreVoce,
    porte: PorteRiallineamento = porteFinte().porte,
    tipo: RiallineamentoTipo = 'FIR_DIGITALE_DA_VERIFICARE'
  ) => new EseguiVoceUseCase(esecuzione, porte, { [tipo]: esecutore })

  beforeAll(async () => {
    expect(eDatabaseDiTestLocale(urlProprietario)).toBe(true)
    app = creaPrismaServiceApplicativo()
    await app.onModuleInit()
    sistema = new PrismaSistemaService()
    const [r] = await app.$queryRaw<{ u: string }[]>`SELECT current_user AS u`
    expect(r.u).toBe('wasteflow_app')
    periodi = new PeriodiContinuitaRepository(app)
    esecuzione = new EsecuzioneRiallineamentoRepository(app, sistema)
    candidati = new RiallineamentiRepository(app)
  })

  afterAll(async () => {
    if (creati.length > 0) await cancellaAziendeDiProva(owner, creati)
    await owner.$disconnect()
    await app?.$disconnect()
    await sistema?.$disconnect()
  })

  describe('presa in carico e lock', () => {
    it('due prese in carico insieme: ne vince una sola, la voce e IN_CORSO con il lock', async () => {
      const a = await azienda('Lock A SRL')
      await chiudiPeriodo(a)
      const id = await voce(a, 'FIR_DIGITALE_DA_VERIFICARE')
      const [x, y] = await Promise.all([
        esecuzione.prendiInCarico(a.tenantId, id, 60_000),
        esecuzione.prendiInCarico(a.tenantId, id, 60_000),
      ])
      expect([x, y].filter(l => l !== null)).toHaveLength(1)
      const v = await leggiVoce(id)
      expect(v.stato).toBe('IN_CORSO')
      expect(v.bloccataFino).not.toBeNull()
      // Lock ancora valido: nessuno la riprende.
      expect(await esecuzione.prendiInCarico(a.tenantId, id, 60_000)).toBeNull()
    })

    it('worker caduto: dopo la scadenza del lock la voce si riprende; il vecchio possessore perde (PERSA)', async () => {
      const a = await azienda('Lock B SRL')
      await chiudiPeriodo(a)
      const id = await voce(a, 'FIR_DIGITALE_DA_VERIFICARE')
      const vecchio = await esecuzione.prendiInCarico(a.tenantId, id, 60_000)
      expect(vecchio).not.toBeNull()
      await owner.$executeRaw`UPDATE rentri_riallineamenti SET bloccata_fino = now() - interval '1 minute' WHERE id = ${id}::uuid`
      const nuovo = await esecuzione.prendiInCarico(a.tenantId, id, 60_000)
      expect(nuovo).not.toBeNull()
      // Il worker "morto" si sveglia: il suo esito non sovrascrive quello del nuovo possessore.
      expect(
        await esecuzione.chiudi(a.tenantId, id, vecchio as Date, {
          stato: 'FATTA',
          motivo: 'tardi',
        })
      ).toBe('PERSA')
      expect((await leggiVoce(id)).stato).toBe('IN_CORSO')
      expect(
        await esecuzione.chiudi(a.tenantId, id, nuovo as Date, { stato: 'FATTA', motivo: 'ok' })
      ).toBe('SCRITTA')
      expect((await leggiVoce(id)).stato).toBe('FATTA')
    })

    it("«non dovuta» su un lock scaduto: l'esito tardivo del worker vivo non cambia la voce", async () => {
      const a = await azienda('Lock C SRL')
      await chiudiPeriodo(a)
      const id = await voce(a, 'FIR_DIGITALE_DA_VERIFICARE')
      const lock = await esecuzione.prendiInCarico(a.tenantId, id, 60_000)
      await owner.$executeRaw`UPDATE rentri_riallineamenti SET bloccata_fino = now() - interval '1 minute' WHERE id = ${id}::uuid`
      await owner.$executeRaw`UPDATE rentri_riallineamenti SET stato = 'NON_DOVUTA', motivo_chiusura = 'ADMIN' WHERE id = ${id}::uuid`
      expect(
        await esecuzione.chiudi(a.tenantId, id, lock as Date, { stato: 'FATTA', motivo: 'tardi' })
      ).toBe('PERSA')
      expect(
        (
          await esecuzione.registraErrore(a.tenantId, id, lock as Date, {
            codice: 'X',
            messaggio: 'x',
          })
        ).esito
      ).toBe('PERSA')
      expect((await leggiVoce(id)).stato).toBe('NON_DOVUTA')
    })

    it("RLS: un'altra azienda non prende la voce", async () => {
      const a = await azienda('Lock D SRL')
      const b = await azienda('Lock E SRL')
      await chiudiPeriodo(a)
      const id = await voce(a, 'FIR_DIGITALE_DA_VERIFICARE')
      expect(await esecuzione.prendiInCarico(b.tenantId, id, 60_000)).toBeNull()
      expect((await leggiVoce(id)).stato).toBe('DA_FARE')
    })
  })

  describe('esecuzione di una voce', () => {
    it("ente tornato, due giri concorrenti: l'esecutore parte una sola volta e la voce e FATTA", async () => {
      const a = await azienda('Concorrenza SRL')
      await chiudiPeriodo(a)
      const id = await voce(a, 'FIR_DIGITALE_DA_VERIFICARE')
      const chiamate: string[] = []
      const uc = caso(
        esecutoreChe(async () => {
          await new Promise(r => setTimeout(r, 150))
          return { tipo: 'FATTA', prova: 'adottato' }
        }, chiamate)
      )
      const [r1, r2] = await Promise.all([
        uc.eseguiAzienda(a.tenantId, { serviziEseguibili: TUTTI }),
        uc.eseguiAzienda(a.tenantId, { serviziEseguibili: TUTTI }),
      ])
      expect(chiamate).toHaveLength(1)
      expect(r1.esiti.FATTA + r2.esiti.FATTA).toBe(1)
      const v = await leggiVoce(id)
      expect(v.stato).toBe('FATTA')
      expect(v.motivoChiusura).toBe('adottato')
      expect(v.bloccataFino).toBeNull()
    })

    it('ente giu: nessuna voce toccata (nessuna presa in carico, nessun tentativo)', async () => {
      const a = await azienda('Ente giu SRL')
      await chiudiPeriodo(a)
      const id = await voce(a, 'FIR_DIGITALE_DA_VERIFICARE')
      const chiamate: string[] = []
      const uc = caso(esecutoreChe(async () => ({ tipo: 'FATTA', prova: 'x' }), chiamate))
      const r = await uc.eseguiAzienda(a.tenantId, { serviziEseguibili: new Set() })
      expect(chiamate).toHaveLength(0)
      expect(r.esiti.SALTATA).toBe(1)
      const v = await leggiVoce(id)
      expect(v.stato).toBe('DA_FARE')
      expect(v.tentativi).toBe(0)
    })

    it('errori: un tentativo alla volta, al quinto la voce resta IN_ERRORE e non si riprende da sola', async () => {
      const a = await azienda('Errori SRL')
      await chiudiPeriodo(a)
      const id = await voce(a, 'FIR_DIGITALE_DA_VERIFICARE')
      const chiamate: string[] = []
      const uc = caso(
        esecutoreChe(async () => {
          throw new Error('ente non risponde')
        }, chiamate)
      )
      for (let i = 1; i <= 4; i++) {
        await uc.eseguiAzienda(a.tenantId, { serviziEseguibili: TUTTI })
        const v = await leggiVoce(id)
        expect([v.stato, v.tentativi]).toEqual(['DA_FARE', i])
        expect(v.ultimoErroreCodice).toBe('RIALLINEAMENTO_ERRORE_ESECUZIONE')
      }
      const r = await uc.eseguiAzienda(a.tenantId, { serviziEseguibili: TUTTI })
      expect(r.esiti.IN_ERRORE).toBe(1)
      const v = await leggiVoce(id)
      expect([v.stato, v.tentativi]).toEqual(['IN_ERRORE', 5])
      await uc.eseguiAzienda(a.tenantId, { serviziEseguibili: TUTTI })
      expect(chiamate).toHaveLength(5)
    })

    it('errore definitivo (numero diverso): IN_ERRORE subito, con il codice', async () => {
      const a = await azienda('Definitivo SRL')
      await chiudiPeriodo(a)
      const id = await voce(a, 'FIR_DIGITALE_DA_VERIFICARE')
      const uc = caso(
        esecutoreChe(async () => ({
          tipo: 'ERRORE',
          codice: 'RENTRI_NUMERO_FIR_DIVERSO',
          messaggio: 'numero diverso',
          definitivo: true,
        }))
      )
      await uc.eseguiAzienda(a.tenantId, { serviziEseguibili: TUTTI })
      const v = await leggiVoce(id)
      expect([v.stato, v.tentativi, v.ultimoErroreCodice]).toEqual([
        'IN_ERRORE',
        1,
        'RENTRI_NUMERO_FIR_DIVERSO',
      ])
    })

    it('«riprova» di K8a: dopo IN_ERRORE la voce torna DA_FARE e si esegue di nuovo', async () => {
      const a = await azienda('Riprova SRL')
      await chiudiPeriodo(a)
      const id = await voce(a, 'FIR_DIGITALE_DA_VERIFICARE')
      let esito: EsitoEsecuzione = { tipo: 'ERRORE', codice: 'X', messaggio: 'x', definitivo: true }
      const uc = caso(esecutoreChe(async () => esito))
      await uc.eseguiAzienda(a.tenantId, { serviziEseguibili: TUTTI })
      expect((await leggiVoce(id)).stato).toBe('IN_ERRORE')
      await candidatiRiprova(a.tenantId, id)
      esito = { tipo: 'FATTA', prova: 'ok' }
      await uc.eseguiAzienda(a.tenantId, { serviziEseguibili: TUTTI })
      expect((await leggiVoce(id)).stato).toBe('FATTA')
    })

    async function candidatiRiprova(tenantId: string, id: string) {
      await candidati.riprova(
        tenantId,
        id,
        (await owner.user.findFirstOrThrow({ where: { tenantId } })).id
      )
    }

    it('RIMANDATA: torna DA_FARE senza contare un errore', async () => {
      const a = await azienda('Rimandata SRL')
      await chiudiPeriodo(a)
      const id = await voce(a, 'FIR_DIGITALE_DA_VERIFICARE')
      const uc = caso(esecutoreChe(async () => ({ tipo: 'RIMANDATA', motivo: 'in attesa' })))
      const r = await uc.eseguiAzienda(a.tenantId, { serviziEseguibili: TUTTI })
      expect(r.esiti.RIMANDATA).toBe(1)
      const v = await leggiVoce(id)
      expect([v.stato, v.tentativi, v.bloccataFino]).toEqual(['DA_FARE', 0, null])
    })

    it('FATTA_ALTROVE e NON_DOVUTA di sistema: terminali, con la prova in motivo_chiusura, chiusa_da vuoto', async () => {
      const a = await azienda('Terminali SRL')
      await chiudiPeriodo(a)
      const id1 = await voce(a, 'FIR_DIGITALE_DA_VERIFICARE')
      await caso(
        esecutoreChe(async () => ({ tipo: 'FATTA_ALTROVE', prova: "gia sull'ente" }))
      ).eseguiAzienda(a.tenantId, { serviziEseguibili: TUTTI })
      const v1 = await leggiVoce(id1)
      expect([v1.stato, v1.motivoChiusura, v1.chiusaDa]).toEqual([
        'FATTA_ALTROVE',
        "gia sull'ente",
        null,
      ])
      const id2 = await voce(a, 'FIR_DIGITALE_DA_VERIFICARE')
      await caso(
        esecutoreChe(async () => ({ tipo: 'NON_DOVUTA', motivo: 'annullato' }))
      ).eseguiAzienda(a.tenantId, { serviziEseguibili: TUTTI })
      expect((await leggiVoce(id2)).stato).toBe('NON_DOVUTA')
    })
  })

  describe('controlli locali e voci a gesto', () => {
    it("NUMERO_DA_ANNULLARE e OPERAZIONE_SOSPESA non si toccano mai; il pericoloso cartaceo (a gesto) resta com'e", async () => {
      const a = await azienda('Gesti SRL')
      await chiudiPeriodo(a)
      const ids = [
        await voce(a, 'NUMERO_DA_ANNULLARE'),
        await voce(a, 'OPERAZIONE_SOSPESA'),
        await voce(a, 'TRASMISSIONE_PERICOLOSO'),
      ]
      const chiamate: string[] = []
      const uc = new EseguiVoceUseCase(esecuzione, porteFinte().porte, {
        FIR_DIGITALE_DA_VERIFICARE: esecutoreChe(
          async () => ({ tipo: 'FATTA', prova: 'x' }),
          chiamate
        ),
      })
      await uc.eseguiAzienda(a.tenantId, { serviziEseguibili: TUTTI })
      expect(chiamate).toHaveLength(0)
      for (const id of ids) {
        const v = await leggiVoce(id)
        expect([v.stato, v.tentativi]).toEqual(['DA_FARE', 0])
      }
    })

    it('COPIA_CARTACEA: si chiude se la copia risulta gia registrata, altrimenti resta a gesto', async () => {
      const a = await azienda('Copia SRL')
      await chiudiPeriodo(a)
      const fatta = await voce(a, 'COPIA_CARTACEA')
      const da = await voce(a, 'COPIA_CARTACEA')
      const porte = porteFinte().porte
      porte.copiaCartaceaRegistrata = async (_t, firId) =>
        firId === (await leggiVoce(fatta)).oggettoId
      await new EseguiVoceUseCase(esecuzione, porte, {}).eseguiAzienda(a.tenantId, {
        serviziEseguibili: TUTTI,
      })
      expect((await leggiVoce(fatta)).stato).toBe('FATTA')
      expect((await leggiVoce(da)).stato).toBe('DA_FARE')
    })

    it('FIR annullato dopo la nascita: pericoloso e copia diventano NON_DOVUTA (anche a gesto)', async () => {
      const a = await azienda('Annullato SRL')
      await chiudiPeriodo(a)
      const p = await voce(a, 'TRASMISSIONE_PERICOLOSO')
      const c = await voce(a, 'COPIA_CARTACEA')
      const num = await voce(a, 'NUMERO_DA_ANNULLARE')
      await new EseguiVoceUseCase(
        esecuzione,
        porteFinte({ firAnnullato: true }).porte,
        {}
      ).eseguiAzienda(a.tenantId, { serviziEseguibili: new Set() })
      expect((await leggiVoce(p)).stato).toBe('NON_DOVUTA')
      expect((await leggiVoce(p)).motivoChiusura).toMatch(/annullato/)
      expect((await leggiVoce(c)).stato).toBe('NON_DOVUTA')
      expect((await leggiVoce(num)).stato).toBe('DA_FARE') // mai in automatico
    })
  })

  describe('selezione delle aziende', () => {
    it('tenantConVociAperte: DA_FARE e IN_CORSO scaduto si; IN_CORSO valido, IN_ERRORE e terminali no', async () => {
      const da = await azienda('Sel DA SRL')
      const scaduto = await azienda('Sel SCADUTO SRL')
      const valido = await azienda('Sel VALIDO SRL')
      const errore = await azienda('Sel ERRORE SRL')
      const gesto = await azienda('Sel NUMERO SRL')
      for (const az of [da, scaduto, valido, errore, gesto]) await chiudiPeriodo(az)
      await voce(da, 'FIR_DIGITALE_DA_VERIFICARE')
      const vs = await voce(scaduto, 'FIR_DIGITALE_DA_VERIFICARE')
      await esecuzione.prendiInCarico(scaduto.tenantId, vs, 60_000)
      await owner.$executeRaw`UPDATE rentri_riallineamenti SET bloccata_fino = now() - interval '1 minute' WHERE id = ${vs}::uuid`
      const vv = await voce(valido, 'FIR_DIGITALE_DA_VERIFICARE')
      await esecuzione.prendiInCarico(valido.tenantId, vv, 60_000)
      const ve = await voce(errore, 'FIR_DIGITALE_DA_VERIFICARE')
      await esecuzione.prendiInCarico(errore.tenantId, ve, 60_000)
      await esecuzione.registraErrore(
        errore.tenantId,
        ve,
        (await leggiVoce(ve)).bloccataFino as Date,
        {
          codice: 'X',
          messaggio: 'x',
          definitivo: true,
        }
      )
      await voce(gesto, 'NUMERO_DA_ANNULLARE')
      const t = await esecuzione.tenantConVociAperte(new Date())
      expect(t).toContain(da.tenantId)
      expect(t).toContain(scaduto.tenantId)
      expect(t).not.toContain(valido.tenantId)
      expect(t).not.toContain(errore.tenantId)
      // NUMERO_DA_ANNULLARE e' a gesto, ma il job ne applica il controllo locale (scarta la scansione salvata, P3a).
      expect(t).toContain(gesto.tenantId)
    })

    it('tenantConElenchiDaRigenerare: periodo chiuso senza elenco, o FIR annullato dopo senza la sua voce', async () => {
      const senza = await azienda('Elenco senza SRL')
      await chiudiPeriodo(senza)
      expect(await esecuzione.periodiChiusiSenzaElenco(senza.tenantId)).toEqual([senza.periodoId])
      expect(await esecuzione.tenantConElenchiDaRigenerare()).toContain(senza.tenantId)

      const completo = await azienda('Elenco completo SRL')
      await chiudiPeriodo(completo)
      await owner.$executeRaw`UPDATE rentri_continuita_periodi SET elenco_completo_il = now() WHERE id = ${completo.periodoId}::uuid`
      expect(await esecuzione.tenantConElenchiDaRigenerare()).not.toContain(completo.tenantId)

      const fir = await creaFir(completo, { periodoId: completo.periodoId })
      expect(await esecuzione.tenantConElenchiDaRigenerare()).not.toContain(completo.tenantId)
      await owner.$executeRaw`UPDATE firs SET status = 'CANCELLED'::fir_status WHERE id = ${fir}::uuid`
      expect(await esecuzione.tenantConElenchiDaRigenerare()).toContain(completo.tenantId)
    })
  })

  describe('porte: le query SQL su dati veri', () => {
    let porte: PorteRiallineamentoRentri
    let modalita: 'MANUALE' | 'AUTOMATICA' | 'IBRIDA' = 'AUTOMATICA'
    beforeAll(() => {
      const repoFir = new FIRPrismaRepository(app, sistema)
      porte = new PorteRiallineamentoRentri(
        app,
        {} as never,
        { getForTenant: async () => ({ modalitaLegame: modalita }) } as never,
        {} as never,
        { get: () => repoFir } as never,
        new CopieDifferiteRepository(app),
        caricaDifferitaFinta as never
      )
    })
    beforeEach(() => {
      modalita = 'AUTOMATICA'
    })

    const statoFir = (id: string) =>
      owner.fIR.findUniqueOrThrow({
        where: { id },
        select: {
          rentriSyncStatus: true,
          rentriNumeroFir: true,
          rentriNumeroFirProposto: true,
          rentriOrigineLegame: true,
          rentriTransazioneInAttesa: true,
        },
      })

    it('I3: adottaFormulario (AUTOMATICA): il FIR incerto diventa SYNCED col numero, transazione azzerata, origine TRASMESSO_DA_NOI', async () => {
      const a = await azienda('Adozione AUTO SRL')
      const fir = await creaFir(a, {
        sync: 'PERMANENTLY_FAILED',
        errore: 'RENTRI_TRASMISSIONE_INCERTA',
      })
      expect(await porte.adottaFormulario(a.tenantId, fir, 'BCDFGH00001JK')).toBe(true)
      expect(await statoFir(fir)).toMatchObject({
        rentriSyncStatus: 'SYNCED',
        rentriNumeroFir: 'BCDFGH00001JK',
        rentriTransazioneInAttesa: null,
        rentriOrigineLegame: 'TRASMESSO_DA_NOI',
      })
    })

    it('I3: adottaFormulario (IBRIDA): solo una proposta di legame, il numero ufficiale resta vuoto', async () => {
      modalita = 'IBRIDA'
      const a = await azienda('Adozione IBRIDA SRL')
      const fir = await creaFir(a, {
        sync: 'PERMANENTLY_FAILED',
        errore: 'RENTRI_TRASMISSIONE_INCERTA',
      })
      expect(await porte.adottaFormulario(a.tenantId, fir, 'BCDFGH00002JK')).toBe(true)
      expect(await statoFir(fir)).toMatchObject({
        rentriSyncStatus: 'SYNCED',
        rentriNumeroFir: null,
        rentriNumeroFirProposto: 'BCDFGH00002JK',
      })
      // I1: ora e una proposta in attesa; l'esecutore non la adotta mai (SYNCED), la legge soltanto.
      const letto = await porte.leggiFirDigitale(a.tenantId, fir)
      expect(letto).toMatchObject({
        syncStatus: 'SYNCED',
        numeroFir: null,
        numeroProposto: 'BCDFGH00002JK',
        modalita: 'IBRIDA',
      })
    })

    it('I3: adottaFormulario non adotta un FIR in SYNCING o gia SYNCED', async () => {
      const a = await azienda('Adozione NO SRL')
      const syncing = await creaFir(a, { sync: 'SYNCING' })
      expect(await porte.adottaFormulario(a.tenantId, syncing, 'BCDFGH00003JK')).toBe(false)
      expect((await statoFir(syncing)).rentriSyncStatus).toBe('SYNCING')
      expect((await statoFir(syncing)).rentriNumeroFir).toBeNull()
    })

    it('I3: adottaFormulario con il FIR modificato fra lettura e scrittura (verificaVersione): false, nulla scritto', async () => {
      const a = await azienda('Adozione VERSIONE SRL')
      const fir = await creaFir(a, {
        sync: 'PERMANENTLY_FAILED',
        errore: 'RENTRI_TRASMISSIONE_INCERTA',
      })
      const repoFir = new FIRPrismaRepository(app, sistema)
      const originale = repoFir.findById.bind(repoFir)
      // Un altro attore tocca la riga subito dopo la lettura dell'adozione.
      jest.spyOn(repoFir, 'findById').mockImplementationOnce(async id => {
        const f = await originale(id)
        await owner.$executeRaw`UPDATE firs SET versione = versione + 1 WHERE id = ${id}::uuid`
        return f
      })
      const porteVersione = new PorteRiallineamentoRentri(
        app,
        {} as never,
        { getForTenant: async () => ({ modalitaLegame: 'AUTOMATICA' }) } as never,
        {} as never,
        { get: () => repoFir } as never,
        new CopieDifferiteRepository(app),
        caricaDifferitaFinta as never
      )
      expect(await porteVersione.adottaFormulario(a.tenantId, fir, 'BCDFGH00004JK')).toBe(false)
      expect((await statoFir(fir)).rentriNumeroFir).toBeNull()
    })

    it('I4: annotazioniDaPersona conta solo rifiutate, non trasmissibili e incerte', async () => {
      const a = await azienda('Da persona SRL')
      const riga = async (stato: string) => {
        const m = await owner.wasteMovement.create({
          data: {
            tenantId: a.tenantId,
            registroId: a.registroId,
            progressiveYear: 2026,
            progressiveNumber: ++n,
            cerCode: '15 01 01',
            unit: 'KG',
            wastePhysicalState: 'Solido',
            type: 'CARICO',
            movementDate: new Date(),
            registrationDate: new Date(),
            causale: 'PRODUZIONE_INTERNA',
            quantity: 100,
          } as never,
        })
        await owner.movimentoTrasmissioneRentri.create({
          data: {
            tenantId: a.tenantId,
            movimentoId: m.id,
            registroId: a.registroId,
            tipo: 'CARICO',
            origine: 'MANUALE',
            stato,
          } as never,
        })
      }
      await riga('DA_TRASMETTERE')
      await riga('RIFIUTATA')
      await riga('NON_TRASMISSIBILE')
      await chiudiPeriodo(a)
      expect(await porte.annotazioniDaTrasmettere(a.tenantId, a.registroId)).toBe(3)
      expect(await porte.annotazioniDaPersona(a.tenantId, a.registroId)).toBe(2)
    })

    it("copiaCartaceaRegistrata: solo la copia caricata da noi e registrata, non l'esito incerto", async () => {
      const a = await azienda('Porte copia SRL')
      const fir = await creaFir(a, { periodoId: a.periodoId })
      expect(await porte.copiaCartaceaRegistrata(a.tenantId, fir)).toBe(false)
      const copia = (identificativoEnte: string, extra: Record<string, unknown> = {}) =>
        owner.firCopiaCartaceaRentri.create({
          data: {
            tenantId: a.tenantId,
            firId: fir,
            numeroFir: 'XYZ 123456/24 AB1',
            verso: 'CARICATA',
            ruolo: 'TRASPORTATORE',
            stato: 'CARICATA',
            identificativoEnte,
            ...extra,
          } as never,
        })
      await copia('incerta:abcdef')
      expect(await porte.copiaCartaceaRegistrata(a.tenantId, fir)).toBe(false)
      await copia('ID-ENTE-1')
      expect(await porte.copiaCartaceaRegistrata(a.tenantId, fir)).toBe(true)
    })

    it('annotazioniDaTrasmettere: conta quelle in coda o in attesa di esito fino alla chiusura, non le trasmesse ne le successive', async () => {
      const a = await azienda('Porte registro SRL')
      expect(await porte.annotazioniDaTrasmettere(a.tenantId, a.registroId)).toBe(0) // nessun periodo chiuso
      const movimento = async (stato: 'DA_TRASMETTERE' | 'TRASMESSA' | 'ATTESA_ESITO') => {
        const m = await owner.wasteMovement.create({
          data: {
            tenantId: a.tenantId,
            registroId: a.registroId,
            progressiveYear: 2026,
            progressiveNumber: ++n,
            cerCode: '15 01 01',
            unit: 'KG',
            wastePhysicalState: 'Solido',
            type: 'CARICO',
            movementDate: new Date(),
            registrationDate: new Date(),
            causale: 'PRODUZIONE_INTERNA',
            quantity: 100,
          } as never,
        })
        const t = await owner.movimentoTrasmissioneRentri.create({
          data: {
            tenantId: a.tenantId,
            movimentoId: m.id,
            registroId: a.registroId,
            tipo: 'CARICO',
            origine: 'MANUALE',
            stato,
            bloccatoInvio: stato === 'TRASMESSA',
            motivoBlocco: stato === 'TRASMESSA' ? 'prova' : null,
            ...(stato === 'ATTESA_ESITO' ? { transazioneId: randomUUID() } : {}),
          } as never,
        })
        return t.id
      }
      const primeDue = [await movimento('DA_TRASMETTERE'), await movimento('ATTESA_ESITO')]
      await movimento('TRASMESSA')
      await chiudiPeriodo(a)
      expect(await porte.annotazioniDaTrasmettere(a.tenantId, a.registroId)).toBe(2)
      await movimento('DA_TRASMETTERE') // nata dopo la chiusura: non e' di questo riallineamento
      expect(await porte.annotazioniDaTrasmettere(a.tenantId, a.registroId)).toBe(2)
      await owner.movimentoTrasmissioneRentri.updateMany({
        where: { tenantId: a.tenantId, id: { in: primeDue } },
        data: { stato: 'TRASMESSA', bloccatoInvio: true, motivoBlocco: 'prova' } as never,
      })
      expect(await porte.annotazioniDaTrasmettere(a.tenantId, a.registroId)).toBe(0)
    })

    it('leggiFirDigitale e firAnnullato leggono lo stato locale', async () => {
      const a = await azienda('Porte FIR SRL')
      const fir = await creaFir(a, {
        sync: 'PERMANENTLY_FAILED',
        errore: 'RENTRI_TRASMISSIONE_INCERTA',
      })
      const s = await porte.leggiFirDigitale(a.tenantId, fir)
      expect(s).toMatchObject({
        syncStatus: 'PERMANENTLY_FAILED',
        erroreCodice: 'RENTRI_TRASMISSIONE_INCERTA',
        numeroFir: null,
        numeroVidimato: null,
      })
      expect(await porte.firAnnullato(a.tenantId, fir)).toBe(false)
      await owner.$executeRaw`UPDATE firs SET status = 'CANCELLED'::fir_status WHERE id = ${fir}::uuid`
      expect(await porte.firAnnullato(a.tenantId, fir)).toBe(true)
      const altra = await azienda('Porte FIR altra SRL')
      expect(await porte.leggiFirDigitale(altra.tenantId, fir)).toBeNull() // RLS
    })
  })

  describe('n3: FIR_DIGITALE_DA_VERIFICARE solo per gli incerti veri', () => {
    it('un fallimento definitivo (contenuto rifiutato) non genera la voce, un esito incerto si', async () => {
      const a = await azienda('N3 SRL')
      const incerto = await creaFir(a, {
        sync: 'PERMANENTLY_FAILED',
        errore: 'RENTRI_TRASMISSIONE_INCERTA',
      })
      const senzaNumero = await creaFir(a, {
        sync: 'PERMANENTLY_FAILED',
        errore: 'RENTRI_MISSING_NUMERO_FIR',
      })
      const inCorso = await creaFir(a, { sync: 'SYNCING', errore: undefined })
      const validazione = await creaFir(a, {
        sync: 'PERMANENTLY_FAILED',
        errore: 'RENTRI_VALIDATION_ERROR',
      })
      const permessi = await creaFir(a, { sync: 'PERMANENTLY_FAILED', errore: 'RENTRI_FORBIDDEN' })
      const certificato = await creaFir(a, {
        sync: 'FAILED',
        errore: 'RENTRI_CERTIFICATO_MANCANTE',
      })
      const chiuso = await chiudiPeriodo(a)
      const c = await candidati.leggiCandidati(a.tenantId, chiuso)
      expect([...c.firDigitali].sort()).toEqual([incerto, senzaNumero, inCorso].sort())
      expect(c.firDigitali).not.toContain(validazione)
      expect(c.firDigitali).not.toContain(permessi)
      expect(c.firDigitali).not.toContain(certificato)
    })
  })

  describe('contesto', () => {
    it("le scritture dell'esecuzione passano dal TenantContext dell'azienda", async () => {
      const a = await azienda('Contesto SRL')
      await chiudiPeriodo(a)
      const id = await voce(a, 'FIR_DIGITALE_DA_VERIFICARE')
      // Nel contesto di un'altra azienda la UPDATE non trova la riga (RLS), anche col tenantId giusto nella query.
      const altra = await azienda('Contesto altra SRL')
      const letti = await TenantContext.run({ tenantId: altra.tenantId }, () =>
        app.rentriRiallineamento.findMany({ where: { id } })
      )
      expect(letti).toHaveLength(0)
    })
  })
})
