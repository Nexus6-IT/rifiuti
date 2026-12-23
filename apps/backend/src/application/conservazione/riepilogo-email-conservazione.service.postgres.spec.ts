/**
 * Conteggi e destinatari del riepilogo email (G1) contro un Postgres reale, COME `wasteflow_app` (RLS FORCE): gli
 * stessi predicati degli avvisi di C9, ma contando anche i pacchetti GIA' avvisati (l'email si ripete finche' il
 * problema c'e'). Un'azienda non vede i conteggi di un'altra.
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
import { randomUUID } from 'crypto'
import type { StatoPacchetto } from '../../domain/conservazione/codici'
import {
  PrismaService,
  creaPrismaServiceApplicativo,
} from '../../infrastructure/persistence/prisma.service'
import { partitaIvaUnica } from '../../test-support/anagrafiche-di-test'
import { cancellaAziendeDiProva } from '../../test-support/cancella-azienda-di-prova'
import {
  creaAziendaRegistro,
  creaEsportazione,
  type OpzioniConfigurazione,
} from '../../test-support/conservazione-di-test'
import { AvvisiConservazioneService } from './avvisi-conservazione.service'
import { EsclusioniConservazioneStore } from './esclusioni-conservazione.store'
import { PreparaPacchettiService, VERIFICA_MODULO_CONSERVAZIONE } from './prepara-pacchetti.service'
import { RiprovaPacchettoService } from './riprova-pacchetto.service'
import { DestinatariAdminAziendaService } from '../notifications/destinatari-admin-azienda'
import { EmailService } from '../../infrastructure/email/email.service'
import { TemplateService } from '../../infrastructure/email/template.service'
import {
  RIEPILOGO_CONSERVAZIONE_STORE,
  RiepilogoEmailConservazioneService,
  type RiepilogoGiornalieroStore,
} from './riepilogo-email-conservazione.service'

const GIORNO = 24 * 3_600_000

describe('RiepilogoEmailConservazioneService — Postgres reale', () => {
  const owner = new PrismaClient({ datasourceUrl: urlProprietario })
  let app: PrismaService
  let riepilogo: RiepilogoEmailConservazioneService
  let avvisi: AvvisiConservazioneService
  let prepara: PreparaPacchettiService
  let riprova: RiprovaPacchettoService
  let sendEmail: jest.Mock
  const tenantCreati: string[] = []
  const T0 = new Date('2026-06-15T12:00:00.000Z')

  class StoreAperto implements RiepilogoGiornalieroStore {
    private chiavi = new Set<string>()
    acquisisci(t: string, g: string): Promise<boolean> {
      const k = `${t}:${g}`
      if (this.chiavi.has(k)) return Promise.resolve(false)
      this.chiavi.add(k)
      return Promise.resolve(true)
    }
    rilascia(): Promise<void> {
      return Promise.resolve()
    }
  }

  beforeAll(async () => {
    app = creaPrismaServiceApplicativo()
    await app.onModuleInit()
    sendEmail = jest.fn().mockResolvedValue(undefined)
    const modulo = await Test.createTestingModule({
      providers: [
        AvvisiConservazioneService,
        { provide: EsclusioniConservazioneStore, useValue: { leggi: async () => null } },
        PreparaPacchettiService,
        RiprovaPacchettoService,
        RiepilogoEmailConservazioneService,
        DestinatariAdminAziendaService,
        { provide: PrismaService, useValue: app },
        { provide: VERIFICA_MODULO_CONSERVAZIONE, useValue: { attivo: async () => true } },
        { provide: EmailService, useValue: { sendEmail } },
        { provide: TemplateService, useValue: { render: async () => '<p>x</p>' } },
        { provide: RIEPILOGO_CONSERVAZIONE_STORE, useValue: new StoreAperto() },
      ],
    }).compile()
    riepilogo = modulo.get(RiepilogoEmailConservazioneService)
    avvisi = modulo.get(AvvisiConservazioneService)
    prepara = modulo.get(PreparaPacchettiService)
    riprova = modulo.get(RiprovaPacchettoService)
  })
  afterAll(async () => {
    if (tenantCreati.length > 0) await cancellaAziendeDiProva(owner, tenantCreati)
    await app.onModuleDestroy()
    await owner.$disconnect()
  })

  interface Az {
    tenantId: string
    registroId: string
    userId: string
    emailAdmin: string[]
  }

  /** Azienda con registro e configurazione, un ADMIN, un SUPER_ADMIN e (dal registro) un OPERATOR. */
  async function azienda(config: OpzioniConfigurazione | null = {}): Promise<Az> {
    const s = await creaAziendaRegistro(owner, { annotazioni: 3, config: config as never })
    tenantCreati.push(s.tenantId)
    const emailAdmin: string[] = []
    for (const role of ['ADMIN', 'SUPER_ADMIN'] as const) {
      const n = randomUUID().slice(0, 8)
      const email = `riepilogo-${n}@example.test`
      await owner.user.create({
        data: {
          tenantId: s.tenantId,
          keycloakId: `kc-riep-${n}`,
          fiscalCode: `RIE${n}`.slice(0, 16),
          firstName: 'Riepilogo',
          lastName: role,
          email,
          role,
        },
      })
      emailAdmin.push(email)
    }
    await owner.$executeRawUnsafe(
      `UPDATE users SET role = 'OPERATOR' WHERE tenant_id = $1::uuid AND id = $2::uuid`,
      s.tenantId,
      s.userId
    )
    return { ...s, emailAdmin }
  }

  async function pacchettoRegistro(az: Az): Promise<string> {
    await creaEsportazione(owner, az)
    const e = await prepara.preparaAzienda(az.tenantId, { creatoDa: null })
    expect(e.creati).toBe(1)
    return e.pacchetti[0].id
  }

  const PERCORSO: Partial<Record<StatoPacchetto, StatoPacchetto[]>> = {
    INCERTO: ['IN_VERSAMENTO', 'INCERTO'],
    CONSERVATO: ['IN_VERSAMENTO', 'VERSATO', 'CONSERVATO'],
    RIFIUTATO: ['IN_VERSAMENTO', 'RIFIUTATO'],
    ERRORE_VERSAMENTO: ['IN_VERSAMENTO', 'ERRORE_VERSAMENTO'],
    ANNULLATO: ['ANNULLATO'],
  }
  async function portaA(id: string, stato: StatoPacchetto): Promise<void> {
    for (const a of PERCORSO[stato] ?? []) {
      await owner.$executeRawUnsafe(
        `UPDATE pacchetti_conservazione SET
           stato = $2::stato_pacchetto_conservazione,
           id_versamento = CASE WHEN $2 IN ('VERSATO','CONSERVATO') THEN COALESCE(id_versamento, 'VERS-1') ELSE id_versamento END,
           rapporto = CASE WHEN $2 = 'CONSERVATO' THEN COALESCE(rapporto, '\\x41'::bytea) ELSE rapporto END,
           rapporto_sha256 = CASE WHEN $2 = 'CONSERVATO' THEN COALESCE(rapporto_sha256, encode(sha256('\\x41'::bytea), 'hex')) ELSE rapporto_sha256 END,
           rapporto_corrisponde = CASE WHEN $2 = 'CONSERVATO' THEN true ELSE rapporto_corrisponde END,
           motivo_annullamento = CASE WHEN $2 = 'ANNULLATO' THEN 'MANUALE' ELSE motivo_annullamento END,
           ultimo_errore_codice = CASE WHEN $2 IN ('RIFIUTATO','ERRORE_VERSAMENTO') THEN 'E_PROVA' ELSE ultimo_errore_codice END
         WHERE id = $1::uuid`,
        id,
        a
      )
    }
  }
  const scadenzaTraGiorni = (id: string, giorni: number) =>
    owner.$executeRawUnsafe(
      `UPDATE pacchetti_conservazione SET scadenza_versamento = $2::date WHERE id = $1::uuid`,
      id,
      new Date(T0.getTime() + giorni * GIORNO)
    )

  it('2 rifiutati e 1 registro in scadenza: conteggi esatti, destinatari SOLO gli ADMIN (non SUPER_ADMIN ne OPERATOR)', async () => {
    const az = await azienda()
    const a = await pacchettoRegistro(az)
    const b = await pacchettoRegistro(az)
    const c = await pacchettoRegistro(az)
    await scadenzaTraGiorni(a, 300)
    await scadenzaTraGiorni(b, 300)
    await scadenzaTraGiorni(c, 10)
    await portaA(a, 'RIFIUTATO')
    await portaA(b, 'RIFIUTATO')
    const stato = await riepilogo.leggiStato(az.tenantId, T0)
    expect(stato?.conteggi).toEqual({
      pacchettiInErrore: 0,
      pacchettiRifiutati: 2,
      registriInScadenza: 1,
    })
    expect(stato?.destinatari).toEqual([az.emailAdmin[0]])
    expect(stato?.destinatari).not.toContain(az.emailAdmin[1])
  })

  it('un errore di versamento conta a parte; anche se C9 l ha gia avvisato (nuovi E ancora aperti)', async () => {
    const az = await azienda()
    const id = await pacchettoRegistro(az)
    await portaA(id, 'ERRORE_VERSAMENTO')
    expect((await avvisi.giroAzienda(az.tenantId, T0)).avvisiPacchetto).toBe(1)
    expect((await avvisi.giroAzienda(az.tenantId, T0)).avvisiPacchetto).toBe(0)
    expect((await riepilogo.leggiStato(az.tenantId, T0))?.conteggi).toMatchObject({
      pacchettiInErrore: 1,
      pacchettiRifiutati: 0,
    })
  })

  it('INCERTO, CONSERVATO e ANNULLATO non contano; azienda pulita = tutti zero', async () => {
    const az = await azienda()
    const a = await pacchettoRegistro(az)
    const b = await pacchettoRegistro(az)
    const c = await pacchettoRegistro(az)
    await portaA(a, 'INCERTO')
    await portaA(b, 'CONSERVATO')
    await portaA(c, 'ANNULLATO')
    expect((await riepilogo.leggiStato(az.tenantId, T0))?.conteggi).toEqual({
      pacchettiInErrore: 0,
      pacchettiRifiutati: 0,
      registriInScadenza: 0,
    })
    const pulita = await azienda()
    expect((await riepilogo.giroAzienda(pulita.tenantId, T0)).esito).toBe('NESSUN_AVVISO')
  })

  it('un rifiutato gia sostituito da «Riprova» non conta piu', async () => {
    const az = await azienda()
    const id = await pacchettoRegistro(az)
    await portaA(id, 'RIFIUTATO')
    expect((await riepilogo.leggiStato(az.tenantId, T0))?.conteggi.pacchettiRifiutati).toBe(1)
    await riprova.riprova(
      az.tenantId,
      (await owner.user.findFirstOrThrow({ where: { tenantId: az.tenantId, role: 'ADMIN' } })).id,
      id
    )
    expect((await riepilogo.leggiStato(az.tenantId, T0))?.conteggi.pacchettiRifiutati).toBe(0)
  })

  it('registro in scadenza: a 31 giorni no, a 30 si; tutto CONSERVATO no', async () => {
    const az = await azienda()
    const id = await pacchettoRegistro(az)
    await scadenzaTraGiorni(id, 31)
    expect((await riepilogo.leggiStato(az.tenantId, T0))?.conteggi.registriInScadenza).toBe(0)
    await scadenzaTraGiorni(id, 30)
    expect((await riepilogo.leggiStato(az.tenantId, T0))?.conteggi.registriInScadenza).toBe(1)
    await portaA(id, 'CONSERVATO')
    expect((await riepilogo.leggiStato(az.tenantId, T0))?.conteggi.registriInScadenza).toBe(0)
  })

  it('conta solo l ambiente CORRENTE', async () => {
    const az = await azienda({ ambiente: 'TEST' })
    const id = await pacchettoRegistro(az)
    await portaA(id, 'RIFIUTATO')
    await owner.$executeRawUnsafe(
      `UPDATE configurazioni_conservazione SET ambiente = 'PRODUZIONE' WHERE tenant_id = $1::uuid`,
      az.tenantId
    )
    expect((await riepilogo.leggiStato(az.tenantId, T0))?.conteggi.pacchettiRifiutati).toBe(0)
  })

  it('RLS: l azienda B non vede i conteggi ne gli indirizzi di A', async () => {
    const a = await azienda()
    const b = await azienda()
    const id = await pacchettoRegistro(a)
    await portaA(id, 'RIFIUTATO')
    const statoB = await riepilogo.leggiStato(b.tenantId, T0)
    expect(statoB?.conteggi).toEqual({
      pacchettiInErrore: 0,
      pacchettiRifiutati: 0,
      registriInScadenza: 0,
    })
    expect(statoB?.destinatari).toEqual([b.emailAdmin[0]])
    for (const e of a.emailAdmin) expect(statoB?.destinatari).not.toContain(e)
    sendEmail.mockClear()
    expect((await riepilogo.giroAzienda(b.tenantId, T0)).esito).toBe('NESSUN_AVVISO')
    expect(sendEmail).not.toHaveBeenCalled()
  })

  it('destinatari: un solo indirizzo con ADMIN attivo, disabilitato, OPERATOR, proprietario ADMIN altrove, consulente e ADMIN della madre', async () => {
    const az = await azienda()
    const unico = az.emailAdmin[0]
    const altra = await owner.tenant.create({
      data: { partitaIva: partitaIvaUnica(), ragioneSociale: 'Riepilogo altra', country: 'IT' },
      select: { id: true },
    })
    tenantCreati.push(altra.id)
    let k = 0
    const utente = async (
      tenantId: string,
      role: 'ADMIN' | 'OPERATOR',
      disabilitatoIl: Date | null = null
    ): Promise<string> => {
      k++
      const n = randomUUID().slice(0, 8)
      return (
        await owner.user.create({
          data: {
            tenantId,
            keycloakId: `kc-dd-${n}`,
            fiscalCode: `DD${n}${k}`.slice(0, 16),
            firstName: 'Dest',
            lastName: role,
            email: `escluso-${n}@example.test`,
            role,
            disabilitatoIl,
          },
          select: { id: true },
        })
      ).id
    }
    await utente(az.tenantId, 'ADMIN', new Date('2026-12-01T00:00:00Z'))
    await utente(az.tenantId, 'OPERATOR')
    const proprietario = await utente(altra.id, 'ADMIN')
    await owner.tenant.update({ where: { id: az.tenantId }, data: { ownerUserId: proprietario } })
    const consulente = await utente(altra.id, 'ADMIN')
    const ruolo = await owner.role.create({
      data: { tenantId: az.tenantId, name: 'ADMIN', createdBy: consulente },
      select: { id: true },
    })
    await owner.consultantTenantAssociation.create({
      data: {
        consultantUserId: consulente,
        tenantId: az.tenantId,
        roleId: ruolo.id,
        addedBy: consulente,
      },
      select: { id: true },
    })
    const id = await pacchettoRegistro(az)
    await portaA(id, 'RIFIUTATO')
    sendEmail.mockClear()
    expect((await riepilogo.giroAzienda(az.tenantId, T0)).esito).toBe('INVIATA')
    expect(sendEmail.mock.calls.map(c => c[0].to)).toEqual([unico])
  })

  it('azienda con soli consulenti ADMIN: SENZA_DESTINATARI, nessuna email', async () => {
    const az = await azienda()
    await owner.$executeRawUnsafe(
      `UPDATE users SET role = 'OPERATOR' WHERE tenant_id = $1::uuid AND role = 'ADMIN'`,
      az.tenantId
    )
    const id = await pacchettoRegistro(az)
    await portaA(id, 'RIFIUTATO')
    sendEmail.mockClear()
    expect((await riepilogo.giroAzienda(az.tenantId, T0)).esito).toBe('SENZA_DESTINATARI')
    expect(sendEmail).not.toHaveBeenCalled()
  })

  it('azienda senza configurazione: niente', async () => {
    const az = await azienda(null)
    expect(await riepilogo.leggiStato(az.tenantId, T0)).toBeNull()
    expect((await riepilogo.giroAzienda(az.tenantId, T0)).esito).toBe('NON_APPLICABILE')
  })

  it('giro completo: una email all ADMIN con soli conteggi, il secondo giro dello stesso giorno nessuna', async () => {
    const az = await azienda()
    const id = await pacchettoRegistro(az)
    await portaA(id, 'RIFIUTATO')
    sendEmail.mockClear()
    expect((await riepilogo.giroAzienda(az.tenantId, T0)).esito).toBe('INVIATA')
    expect(sendEmail.mock.calls.map(c => c[0].to)).toEqual([az.emailAdmin[0]])
    expect((await riepilogo.giroAzienda(az.tenantId, T0)).esito).toBe('GIA_INVIATA')
    expect(sendEmail).toHaveBeenCalledTimes(1)
  })
})
