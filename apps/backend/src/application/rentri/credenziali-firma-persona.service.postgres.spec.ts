/**
 * App campo C1 (T3, T6) — servizio delle credenziali di firma per persona contro un Postgres reale,
 * collegato COME `wasteflow_app`. L'ente e' un doppio pilotabile (la prova contro la fake RENTRI
 * sta nell'oracolo del client e nell'e2e).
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
import {
  PrismaService,
  creaPrismaServiceApplicativo,
} from '../../infrastructure/persistence/prisma.service'
import type { EsitoStatoCredenzialiFirma } from '../../infrastructure/rentri/rentri-api.client'
import { cancellaAziendeDiProva } from '../../test-support/cancella-azienda-di-prova'
import { creaAziendaCampo, type AziendaCampo } from '../../test-support/campo-di-test'
import { AutistiService } from '../campo/autisti.service'
import { UserAdminService } from '../admin/user-admin.service'
import { RisolviCredenzialeFirma } from './risolvi-credenziale-firma'
import {
  AZIONE_REGISTRATA,
  AZIONE_REVOCATA,
  AZIONE_REVOCATA_AUTOMATICA,
  AZIONE_SOSTITUITA,
  AZIONE_VERIFICATA,
  CredenzialiFirmaPersonaService,
} from './credenziali-firma-persona.service'
import {
  CredenzialePersonaDatiNonValidiError,
  CredenzialePersonaDifformeError,
  CredenzialePersonaEnteNonRaggiungibileError,
  CredenzialePersonaGiaAttivaError,
  CredenzialePersonaInUsoError,
  CredenzialePersonaNonAttivaError,
  CredenzialePersonaNonTrovataError,
  CredenzialePersonaNonTrovataPressoEnteError,
  CredenzialePersonaRevocataError,
  CredenzialePersonaUtenteNonTrovatoError,
} from './errori-credenziali-persona'

describe('App campo C1 — servizio credenziali di firma per persona, Postgres reale', () => {
  const owner = new PrismaClient({ datasourceUrl: urlProprietario })
  let app: PrismaService
  const creati: string[] = []
  let progressivo = 0
  const codice = () => `SVC${String(++progressivo).padStart(6, '0')}`

  /** Ente pilotabile: ritorna `esito` (o lancia) e conta le chiamate. */
  let esitoEnte: EsitoStatoCredenzialiFirma | Error
  const chiamate: string[] = []
  const ente = {
    leggiStatoCredenzialiFirma: async (_t: string, id: string) => {
      chiamate.push(id)
      if (esitoEnte instanceof Error) throw esitoEnte
      return esitoEnte
    },
  }
  let credenzialeAzienda: string | null = null
  const servizio = () =>
    new CredenzialiFirmaPersonaService(app, ente, {
      getCredentialsIdFirmaRemota: async () => credenzialeAzienda,
    })

  const nelTenant = <R>(t: string, fn: () => Promise<R>) =>
    TenantContext.run({ tenantId: t }, async () => await fn())
  const azienda = async (): Promise<AziendaCampo> => {
    const a = await creaAziendaCampo(owner)
    creati.push(a.t)
    return a
  }
  const cfDi = async (utenteId: string) =>
    (await owner.user.findUniqueOrThrow({ where: { id: utenteId } })).fiscalCode
  const enteOk = async (
    utenteId: string,
    extra: Partial<Extract<EsitoStatoCredenzialiFirma, { esito: 'TROVATA' }>> = {}
  ) => {
    esitoEnte = {
      esito: 'TROVATA',
      userName: await cfDi(utenteId),
      stato: 'Attivo',
      siti: 2,
      abbinataSoloSoggetto: false,
      ...extra,
    }
  }
  const log = (a: AziendaCampo, action: string) =>
    owner.activityLog.findMany({ where: { tenantId: a.t, action } })
  const righe = (a: AziendaCampo) =>
    owner.credenzialeFirmaPersona.findMany({
      where: { tenantId: a.t },
      orderBy: { creataIl: 'asc' },
    })

  beforeAll(async () => {
    app = creaPrismaServiceApplicativo()
    await app.onModuleInit()
    const [r] = await app.$queryRaw<{ u: string }[]>`SELECT current_user AS u`
    expect(r.u).toBe('wasteflow_app')
  })
  beforeEach(() => {
    chiamate.length = 0
    credenzialeAzienda = null
  })
  afterAll(async () => {
    for (const t of creati) {
      try {
        await cancellaAziendeDiProva(owner, t)
      } catch (e) {
        console.error(`pulizia servizio credenziali persona: azienda ${t} non cancellata`, e)
      }
    }
    await owner.$disconnect()
    await app.$disconnect()
  })

  describe('registra', () => {
    it("verifica presso l'ente, salva e scrive l'audit senza codice fiscale ne codice completo", async () => {
      const a = await azienda()
      await enteOk(a.utente1)
      const id = codice()

      const v = await servizio().registra(a.t, a.admin, { utenteId: a.utente1, credentialsId: id })

      expect(v.stato).toBe('ATTIVA')
      expect(v.credentialsIdMascherato).toBe(`******${id.slice(-3)}`)
      expect(chiamate).toEqual([id])
      const [riga] = await righe(a)
      expect(riga.credentialsId).toBe(id)
      expect(riga.sitiAbilitati).toBe(2)
      const audit = await log(a, AZIONE_REGISTRATA)
      expect(audit).toHaveLength(1)
      const testo = JSON.stringify(audit)
      expect(testo).not.toContain(await cfDi(a.utente1))
      expect(testo).not.toContain(id)
    })

    it('codice fiscale diverso: 422 e niente salvato', async () => {
      const a = await azienda()
      await enteOk(a.utente1, { userName: 'ZZZZZZ00A00A000A' })
      await expect(
        servizio().registra(a.t, a.admin, { utenteId: a.utente1, credentialsId: codice() })
      ).rejects.toBeInstanceOf(CredenzialePersonaDifformeError)
      expect(await righe(a)).toHaveLength(0)
      expect(await log(a, AZIONE_REGISTRATA)).toHaveLength(0)
    })

    it('credenziale abbinata al solo soggetto: rifiutata come personale', async () => {
      const a = await azienda()
      await enteOk(a.utente1, { userName: null, abbinataSoloSoggetto: true })
      await expect(
        servizio().registra(a.t, a.admin, { utenteId: a.utente1, credentialsId: codice() })
      ).rejects.toBeInstanceOf(CredenzialePersonaDifformeError)
    })

    it("stato non Attivo presso l'ente: 422 non attiva", async () => {
      const a = await azienda()
      await enteOk(a.utente1, { stato: 'Inattivo' })
      await expect(
        servizio().registra(a.t, a.admin, { utenteId: a.utente1, credentialsId: codice() })
      ).rejects.toBeInstanceOf(CredenzialePersonaNonAttivaError)
    })

    it("codice sconosciuto o rifiutato dall'ente: 422 non trovata", async () => {
      const a = await azienda()
      for (const esito of [
        { esito: 'NON_TROVATA' },
        { esito: 'NON_CONSENTITA' },
        { esito: 'NON_VALIDA' },
      ] as const) {
        esitoEnte = esito
        await expect(
          servizio().registra(a.t, a.admin, { utenteId: a.utente1, credentialsId: codice() })
        ).rejects.toBeInstanceOf(CredenzialePersonaNonTrovataPressoEnteError)
      }
      expect(await righe(a)).toHaveLength(0)
    })

    it('ente irraggiungibile: 503 e niente salvato (D4)', async () => {
      const a = await azienda()
      esitoEnte = new Error('ECONNRESET')
      await expect(
        servizio().registra(a.t, a.admin, { utenteId: a.utente1, credentialsId: codice() })
      ).rejects.toBeInstanceOf(CredenzialePersonaEnteNonRaggiungibileError)
      expect(await righe(a)).toHaveLength(0)
    })

    it("formato del codice errato: dati non validi, senza chiamare l'ente", async () => {
      const a = await azienda()
      await expect(
        servizio().registra(a.t, a.admin, { utenteId: a.utente1, credentialsId: 'corto' })
      ).rejects.toBeInstanceOf(CredenzialePersonaDatiNonValidiError)
      expect(chiamate).toHaveLength(0)
    })

    it('seconda credenziale per la stessa persona: 409 gia attiva', async () => {
      const a = await azienda()
      await enteOk(a.utente1)
      await servizio().registra(a.t, a.admin, { utenteId: a.utente1, credentialsId: codice() })
      await expect(
        servizio().registra(a.t, a.admin, { utenteId: a.utente1, credentialsId: codice() })
      ).rejects.toBeInstanceOf(CredenzialePersonaGiaAttivaError)
    })

    it("stesso codice attivo su un'altra persona: 409 in uso", async () => {
      const a = await azienda()
      const id = codice()
      await enteOk(a.utente1)
      await servizio().registra(a.t, a.admin, { utenteId: a.utente1, credentialsId: id })
      await enteOk(a.utente2)
      await expect(
        servizio().registra(a.t, a.admin, { utenteId: a.utente2, credentialsId: id })
      ).rejects.toBeInstanceOf(CredenzialePersonaInUsoError)
    })

    it("utente di un'altra azienda: non trovato", async () => {
      const a = await azienda()
      const b = await azienda()
      await enteOk(b.utente1)
      await expect(
        servizio().registra(a.t, a.admin, { utenteId: b.utente1, credentialsId: codice() })
      ).rejects.toBeInstanceOf(CredenzialePersonaUtenteNonTrovatoError)
    })

    it('autista disattivato: dati non validi', async () => {
      const a = await azienda()
      await owner.autista.update({
        where: { id_tenantId: { id: a.autista1, tenantId: a.t } },
        data: { attivo: false },
      })
      await enteOk(a.utente1)
      await expect(
        servizio().registra(a.t, a.admin, { utenteId: a.utente1, credentialsId: codice() })
      ).rejects.toBeInstanceOf(CredenzialePersonaDatiNonValidiError)
    })
  })

  describe('registrazioni concorrenti', () => {
    it('stessa persona, due codici diversi in parallelo: una riga ATTIVA e un solo errore pulito', async () => {
      const a = await azienda()
      await enteOk(a.utente1)
      const esiti = await Promise.allSettled([
        servizio().registra(a.t, a.admin, { utenteId: a.utente1, credentialsId: codice() }),
        servizio().registra(a.t, a.admin, { utenteId: a.utente1, credentialsId: codice() }),
      ])
      expect(esiti.filter(e => e.status === 'fulfilled')).toHaveLength(1)
      const rifiutata = esiti.find(e => e.status === 'rejected') as PromiseRejectedResult
      expect(rifiutata.reason).toBeInstanceOf(CredenzialePersonaGiaAttivaError)
      expect((await righe(a)).filter(r => r.stato === 'ATTIVA')).toHaveLength(1)
    })

    it('stesso codice su due persone in parallelo: una riga ATTIVA e un solo errore pulito', async () => {
      const a = await azienda()
      await enteOk(a.utente1)
      const cf1 = await cfDi(a.utente1)
      const cf2 = await cfDi(a.utente2)
      // L'ente risponde col CF della persona che sta chiedendo: si pilota con un ente per chiamata.
      const enteDi = (cf: string) => ({
        leggiStatoCredenzialiFirma: async () => ({
          esito: 'TROVATA' as const,
          userName: cf,
          stato: 'Attivo',
          siti: 1,
          abbinataSoloSoggetto: false,
        }),
      })
      const s1 = new CredenzialiFirmaPersonaService(app, enteDi(cf1) as any, {
        getCredentialsIdFirmaRemota: async () => null,
      })
      const s2 = new CredenzialiFirmaPersonaService(app, enteDi(cf2) as any, {
        getCredentialsIdFirmaRemota: async () => null,
      })
      const stesso = codice()
      const esiti = await Promise.allSettled([
        s1.registra(a.t, a.admin, { utenteId: a.utente1, credentialsId: stesso }),
        s2.registra(a.t, a.admin, { utenteId: a.utente2, credentialsId: stesso }),
      ])
      expect(esiti.filter(e => e.status === 'fulfilled')).toHaveLength(1)
      const rifiutata = esiti.find(e => e.status === 'rejected') as PromiseRejectedResult
      expect(rifiutata.reason).toBeInstanceOf(CredenzialePersonaInUsoError)
      expect((await righe(a)).filter(r => r.stato === 'ATTIVA')).toHaveLength(1)
    })
  })

  describe('sostituisci', () => {
    it('rotazione atomica: la vecchia REVOCATA «sostituita», la nuova ATTIVA con sostituisce_id', async () => {
      const a = await azienda()
      await enteOk(a.utente1)
      const prima = await servizio().registra(a.t, a.admin, {
        utenteId: a.utente1,
        credentialsId: codice(),
      })

      const nuova = await servizio().sostituisci(a.t, a.admin, prima.id, {
        credentialsId: codice(),
      })

      const r = await righe(a)
      expect(r.map(x => x.stato)).toEqual(['REVOCATA', 'ATTIVA'])
      expect(r[0].motivoRevoca).toBe('sostituita')
      expect(nuova.sostituisceId).toBe(prima.id)
      expect(await log(a, AZIONE_SOSTITUITA)).toHaveLength(1)
    })

    it('se la nuova non passa la verifica, la vecchia resta attiva', async () => {
      const a = await azienda()
      await enteOk(a.utente1)
      const prima = await servizio().registra(a.t, a.admin, {
        utenteId: a.utente1,
        credentialsId: codice(),
      })
      await enteOk(a.utente1, { stato: 'Revocato' })

      await expect(
        servizio().sostituisci(a.t, a.admin, prima.id, { credentialsId: codice() })
      ).rejects.toBeInstanceOf(CredenzialePersonaNonAttivaError)

      expect((await righe(a)).map(x => x.stato)).toEqual(['ATTIVA'])
    })

    it("un codice gia attivo su un'altra persona annulla tutta la rotazione", async () => {
      const a = await azienda()
      const altro = codice()
      await enteOk(a.utente2)
      await servizio().registra(a.t, a.admin, { utenteId: a.utente2, credentialsId: altro })
      await enteOk(a.utente1)
      const prima = await servizio().registra(a.t, a.admin, {
        utenteId: a.utente1,
        credentialsId: codice(),
      })

      await expect(
        servizio().sostituisci(a.t, a.admin, prima.id, { credentialsId: altro })
      ).rejects.toBeInstanceOf(CredenzialePersonaInUsoError)

      const mia = (await righe(a)).find(x => x.id === prima.id)
      expect(mia?.stato).toBe('ATTIVA')
    })

    it('su una credenziale revocata: 409', async () => {
      const a = await azienda()
      await enteOk(a.utente1)
      const prima = await servizio().registra(a.t, a.admin, {
        utenteId: a.utente1,
        credentialsId: codice(),
      })
      await servizio().revoca(a.t, a.admin, prima.id, 'prova')
      await expect(
        servizio().sostituisci(a.t, a.admin, prima.id, { credentialsId: codice() })
      ).rejects.toBeInstanceOf(CredenzialePersonaRevocataError)
    })
  })

  describe('revoca', () => {
    it('revoca con motivo e audit; e idempotente (nessun secondo audit)', async () => {
      const a = await azienda()
      await enteOk(a.utente1)
      const c = await servizio().registra(a.t, a.admin, {
        utenteId: a.utente1,
        credentialsId: codice(),
      })

      const v1 = await servizio().revoca(a.t, a.admin, c.id, 'telefono perso')
      const v2 = await servizio().revoca(a.t, a.admin, c.id, 'altro')

      expect(v1.stato).toBe('REVOCATA')
      expect(v2.motivoRevoca).toBe('telefono perso')
      expect(await log(a, AZIONE_REVOCATA)).toHaveLength(1)
      // non chiama l'ente
      expect(chiamate).toHaveLength(1)
    })

    it("id di un'altra azienda: non trovata", async () => {
      const a = await azienda()
      const b = await azienda()
      await enteOk(b.utente1)
      const c = await servizio().registra(b.t, b.admin, {
        utenteId: b.utente1,
        credentialsId: codice(),
      })
      await expect(servizio().revoca(a.t, a.admin, c.id)).rejects.toBeInstanceOf(
        CredenzialePersonaNonTrovataError
      )
    })

    it("dopo la revoca la persona ne puo collegare un'altra", async () => {
      const a = await azienda()
      await enteOk(a.utente1)
      const c = await servizio().registra(a.t, a.admin, {
        utenteId: a.utente1,
        credentialsId: codice(),
      })
      await servizio().revoca(a.t, a.admin, c.id)
      await expect(
        servizio().registra(a.t, a.admin, { utenteId: a.utente1, credentialsId: codice() })
      ).resolves.toBeDefined()
    })
  })

  describe('verificaOra', () => {
    it("ancora attiva: aggiorna la verifica e scrive l'audit", async () => {
      const a = await azienda()
      await enteOk(a.utente1)
      const c = await servizio().registra(a.t, a.admin, {
        utenteId: a.utente1,
        credentialsId: codice(),
      })
      await enteOk(a.utente1, { siti: 5 })

      const v = await servizio().verificaOra(a.t, a.admin, c.id)

      expect(v.stato).toBe('ATTIVA')
      expect(v.sitiAbilitati).toBe(5)
      expect(await log(a, AZIONE_VERIFICATA)).toHaveLength(1)
    })

    it("revocata o inattiva presso l'ente: revoca automatica con audit dedicato", async () => {
      const a = await azienda()
      await enteOk(a.utente1)
      const c = await servizio().registra(a.t, a.admin, {
        utenteId: a.utente1,
        credentialsId: codice(),
      })
      await enteOk(a.utente1, { stato: 'Revocato' })

      const v = await servizio().verificaOra(a.t, a.admin, c.id)

      expect(v.stato).toBe('REVOCATA')
      expect(await log(a, AZIONE_REVOCATA_AUTOMATICA)).toHaveLength(1)
    })

    it("403 dell'ente non e una prova: non revoca, segnala ente non raggiungibile", async () => {
      const a = await azienda()
      await enteOk(a.utente1)
      const c = await servizio().registra(a.t, a.admin, {
        utenteId: a.utente1,
        credentialsId: codice(),
      })
      esitoEnte = { esito: 'NON_CONSENTITA' }
      await expect(servizio().verificaOra(a.t, a.admin, c.id)).rejects.toBeInstanceOf(
        CredenzialePersonaEnteNonRaggiungibileError
      )
      expect((await righe(a))[0].stato).toBe('ATTIVA')
    })
  })

  describe('elenca e mia', () => {
    it('elenca solo la propria azienda, con il codice mascherato e il nome', async () => {
      const a = await azienda()
      const b = await azienda()
      await enteOk(a.utente1)
      await servizio().registra(a.t, a.admin, { utenteId: a.utente1, credentialsId: codice() })
      await enteOk(b.utente1)
      await servizio().registra(b.t, b.admin, { utenteId: b.utente1, credentialsId: codice() })

      const elenco = await servizio().elenca(a.t)

      expect(elenco).toHaveLength(1)
      expect(elenco[0].credentialsIdMascherato).toMatch(/^\*{6}[A-Z0-9]{3}$/)
      expect(elenco[0].nome).toContain('Prova')
    })

    it('mia: PERSONA se ha la sua, AZIENDA altrimenti, NESSUNA senza niente', async () => {
      const a = await azienda()
      expect(await servizio().mia(a.t, a.utente1)).toMatchObject({
        origine: 'NESSUNA',
        presente: false,
      })

      credenzialeAzienda = 'AZIENDA01'
      expect(await servizio().mia(a.t, a.utente1)).toMatchObject({
        origine: 'AZIENDA',
        presente: true,
        finale: 'A01',
      })

      await enteOk(a.utente1)
      const id = codice()
      await servizio().registra(a.t, a.admin, { utenteId: a.utente1, credentialsId: id })
      const mia = await servizio().mia(a.t, a.utente1)
      expect(mia).toMatchObject({ origine: 'PERSONA', finale: id.slice(-3) })
      expect(JSON.stringify(mia)).not.toContain(id)
    })
  })

  describe('revoca automatica (T6)', () => {
    it("revocaPerUtente revoca l'attiva nella transazione del chiamante, con audit", async () => {
      const a = await azienda()
      await enteOk(a.utente1)
      await servizio().registra(a.t, a.admin, { utenteId: a.utente1, credentialsId: codice() })

      const esito = await nelTenant(a.t, () =>
        app.$transaction(tx =>
          servizio().revocaPerUtente(tx, a.t, a.utente1, 'autista disattivato', a.admin)
        )
      )

      expect(esito).toBe(true)
      expect((await righe(a))[0].stato).toBe('REVOCATA')
      expect(await log(a, AZIONE_REVOCATA_AUTOMATICA)).toHaveLength(1)
    })

    it('nessuna credenziale attiva: nessun effetto', async () => {
      const a = await azienda()
      const esito = await nelTenant(a.t, () =>
        app.$transaction(tx =>
          servizio().revocaPerUtente(tx, a.t, a.utente1, 'autista disattivato', null)
        )
      )
      expect(esito).toBe(false)
      expect(await log(a, AZIONE_REVOCATA_AUTOMATICA)).toHaveLength(0)
    })

    it("disattivare l'autista revoca la sua credenziale nella stessa transazione, con audit (D5)", async () => {
      const a = await azienda()
      await enteOk(a.utente1)
      await servizio().registra(a.t, a.admin, { utenteId: a.utente1, credentialsId: codice() })
      const autisti = new AutistiService(app, servizio())

      await nelTenant(a.t, () =>
        autisti.aggiorna(a.t, a.autista1, { nome: 'Uno', cognome: 'Prova', attivo: false }, a.admin)
      )

      expect((await righe(a))[0]).toMatchObject({
        stato: 'REVOCATA',
        motivoRevoca: 'autista disattivato',
      })
      expect(await log(a, AZIONE_REVOCATA_AUTOMATICA)).toHaveLength(1)
    })

    it('un autista senza credenziale, o ancora attivo, non tocca nulla', async () => {
      const a = await azienda()
      await enteOk(a.utente1)
      await servizio().registra(a.t, a.admin, { utenteId: a.utente1, credentialsId: codice() })
      const autisti = new AutistiService(app, servizio())

      // ancora attivo: nessun effetto
      await nelTenant(a.t, () =>
        autisti.aggiorna(
          a.t,
          a.autista1,
          { nome: 'Uno', cognome: 'Prova', userId: a.utente1, attivo: true },
          a.admin
        )
      )
      // altro autista (senza credenziale) disattivato: nessun effetto sulla credenziale del primo
      await nelTenant(a.t, () =>
        autisti.aggiorna(a.t, a.autista2, { nome: 'Due', cognome: 'Prova', attivo: false }, a.admin)
      )

      expect((await righe(a))[0].stato).toBe('ATTIVA')
      expect(await log(a, AZIONE_REVOCATA_AUTOMATICA)).toHaveLength(0)
    })

    it("disabilitare l'utente dall'amministrazione revoca la sua credenziale, con audit (D5, M2)", async () => {
      const a = await azienda()
      await enteOk(a.utente1)
      await servizio().registra(a.t, a.admin, { utenteId: a.utente1, credentialsId: codice() })
      const keycloak = { disableUser: jest.fn().mockResolvedValue(undefined) }
      const logger: any = { setContext: jest.fn(), error: jest.fn(), warn: jest.fn() }
      const admin = new UserAdminService(
        app,
        {} as any,
        keycloak as any,
        logger,
        {} as any,
        servizio(),
        { revokeAllRefreshTokens: jest.fn(), impostaEpocaSessione: jest.fn() } as any
      )

      await nelTenant(a.t, () =>
        admin.setEnabled({ id: a.admin, tenantId: a.t, role: 'ADMIN' }, a.utente1, false)
      )

      expect(keycloak.disableUser).toHaveBeenCalledTimes(1)
      expect((await righe(a))[0]).toMatchObject({
        stato: 'REVOCATA',
        motivoRevoca: 'utente disabilitato',
      })
      expect(await log(a, AZIONE_REVOCATA_AUTOMATICA)).toHaveLength(1)
    })

    it('abilitare (enabled=true) non revoca nulla', async () => {
      const a = await azienda()
      await enteOk(a.utente1)
      await servizio().registra(a.t, a.admin, { utenteId: a.utente1, credentialsId: codice() })
      const keycloak = {
        disableUser: jest.fn(),
        enableUser: jest.fn().mockResolvedValue(undefined),
      }
      const logger: any = { setContext: jest.fn(), error: jest.fn(), warn: jest.fn() }
      const admin = new UserAdminService(
        app,
        {} as any,
        keycloak as any,
        logger,
        {} as any,
        servizio(),
        { revokeAllRefreshTokens: jest.fn(), impostaEpocaSessione: jest.fn() } as any
      )
      await nelTenant(a.t, () =>
        admin.setEnabled({ id: a.admin, tenantId: a.t, role: 'ADMIN' }, a.utente1, true)
      )
      expect((await righe(a))[0].stato).toBe('ATTIVA')
    })

    it("cambiare l'utente collegato all'autista revoca la credenziale di quello che esce", async () => {
      const a = await azienda()
      await enteOk(a.utente1)
      await servizio().registra(a.t, a.admin, { utenteId: a.utente1, credentialsId: codice() })
      const autisti = new AutistiService(app, servizio())

      await nelTenant(a.t, () =>
        autisti.aggiorna(a.t, a.autista1, { nome: 'Uno', cognome: 'Prova', userId: null }, a.admin)
      )

      expect((await righe(a))[0].stato).toBe('REVOCATA')
      expect(await log(a, AZIONE_REVOCATA_AUTOMATICA)).toHaveLength(1)
    })

    it("verificaOra con 400 dell'ente (NON_VALIDA) non revoca: 503", async () => {
      const a = await azienda()
      await enteOk(a.utente1)
      const v = await servizio().registra(a.t, a.admin, {
        utenteId: a.utente1,
        credentialsId: codice(),
      })
      esitoEnte = { esito: 'NON_VALIDA' }
      await expect(servizio().verificaOra(a.t, a.admin, v.id)).rejects.toBeInstanceOf(
        CredenzialePersonaEnteNonRaggiungibileError
      )
      expect((await righe(a))[0].stato).toBe('ATTIVA')
    })

    it('se la transazione del chiamante fallisce, la revoca non resta', async () => {
      const a = await azienda()
      await enteOk(a.utente1)
      await servizio().registra(a.t, a.admin, { utenteId: a.utente1, credentialsId: codice() })
      await expect(
        nelTenant(a.t, () =>
          app.$transaction(async tx => {
            await servizio().revocaPerUtente(tx, a.t, a.utente1, 'autista disattivato', null)
            throw new Error('rollback')
          })
        )
      ).rejects.toThrow('rollback')
      expect((await righe(a))[0].stato).toBe('ATTIVA')
    })
  })

  describe('risolutore della credenziale di firma (T4)', () => {
    const risolutore = () =>
      new RisolviCredenzialeFirma(app, {
        getCredentialsIdFirmaRemota: async () => credenzialeAzienda,
      })

    it("la personale attiva vince sulla credenziale dell'azienda", async () => {
      const a = await azienda()
      credenzialeAzienda = 'AZIENDA01'
      await enteOk(a.utente1)
      const id = codice()
      const v = await servizio().registra(a.t, a.admin, { utenteId: a.utente1, credentialsId: id })

      expect(await risolutore().risolvi(a.t, a.utente1)).toEqual({
        credentialsId: id,
        origine: 'PERSONA',
        credenzialePersonaId: v.id,
      })
    })

    it("senza credenziale personale (o senza utente) vale quella dell'azienda; senza nessuna, null", async () => {
      const a = await azienda()
      credenzialeAzienda = 'AZIENDA01'
      expect(await risolutore().risolvi(a.t, a.utente1)).toEqual({
        credentialsId: 'AZIENDA01',
        origine: 'AZIENDA',
      })
      expect(await risolutore().risolvi(a.t)).toMatchObject({ origine: 'AZIENDA' })
      credenzialeAzienda = null
      expect(await risolutore().risolvi(a.t, a.utente1)).toBeNull()
    })

    it('una credenziale revocata non si usa', async () => {
      const a = await azienda()
      credenzialeAzienda = 'AZIENDA01'
      await enteOk(a.utente1)
      const v = await servizio().registra(a.t, a.admin, {
        utenteId: a.utente1,
        credentialsId: codice(),
      })
      await servizio().revoca(a.t, a.admin, v.id)
      expect(await risolutore().risolvi(a.t, a.utente1)).toMatchObject({ origine: 'AZIENDA' })
    })

    it('un autista disattivato viene ignorato anche se la revoca non e ancora passata', async () => {
      const a = await azienda()
      credenzialeAzienda = 'AZIENDA01'
      await enteOk(a.utente1)
      await servizio().registra(a.t, a.admin, { utenteId: a.utente1, credentialsId: codice() })
      await owner.autista.update({
        where: { id_tenantId: { id: a.autista1, tenantId: a.t } },
        data: { attivo: false },
      })
      expect(await risolutore().risolvi(a.t, a.utente1)).toMatchObject({ origine: 'AZIENDA' })
    })

    it("la credenziale di un'altra azienda non si vede", async () => {
      const a = await azienda()
      const b = await azienda()
      await enteOk(b.utente1)
      await servizio().registra(b.t, b.admin, { utenteId: b.utente1, credentialsId: codice() })
      credenzialeAzienda = null
      expect(await risolutore().risolvi(a.t, b.utente1)).toBeNull()
    })
  })
})
