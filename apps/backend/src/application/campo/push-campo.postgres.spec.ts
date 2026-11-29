/**
 * Web push P7 contro un Postgres reale, collegato COME `wasteflow_app` (RLS ENABLE+FORCE):
 * sottoscrizioni per utente, preferenze, invio solo ai destinatari giusti e solo dell'azienda.
 */
import { PrismaClient } from '@prisma/client'
import { ConfigService } from '@nestjs/config'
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
import { cancellaAziendeDiProva } from '../../test-support/cancella-azienda-di-prova'
import { creaAziendaCampo, type AziendaCampo } from '../../test-support/campo-di-test'
import {
  AutistaNonTrovatoError,
  PushEndpointDiAltroCanaleError,
  PushEndpointDiAltroUtenteError,
  PushEndpointNonAmmessoError,
  PushNonDisponibileError,
} from './errori-campo'
import {
  ENV_VAPID_PRIVATE_KEY,
  ENV_VAPID_PUBLIC_KEY,
  ENV_VAPID_SUBJECT,
  MAX_SOTTOSCRIZIONI_PER_UTENTE,
  PushCampoService,
  type InvioPush,
  type RichiestaPush,
} from './push-campo.service'
import { generaChiaviVapid } from './vapid'

const ep = (n: string) => `https://fcm.googleapis.com/fcm/send/${n}-${crypto.randomUUID()}`

describe('Web push P7 — Postgres reale, ruolo wasteflow_app', () => {
  const owner = new PrismaClient({ datasourceUrl: urlProprietario })
  let app: PrismaService
  const creati: string[] = []
  const chiavi = generaChiaviVapid()

  const azienda = async (): Promise<AziendaCampo> => {
    const a = await creaAziendaCampo(owner)
    creati.push(a.t)
    return a
  }
  const nelTenant = <R>(t: string, fn: () => Promise<R>) =>
    TenantContext.run({ tenantId: t }, async () => await fn())

  /** Invio finto: registra le richieste e risponde con lo status deciso per endpoint. */
  function invioFinto(status: (endpoint: string) => number | Error = () => 201) {
    const richieste: RichiestaPush[] = []
    const invio: InvioPush = {
      async invia(r) {
        richieste.push(r)
        const s = status(r.endpoint)
        if (s instanceof Error) throw s
        return { status: s }
      },
    }
    return { invio, richieste }
  }
  const servizio = (invio?: InvioPush, conChiavi = true) =>
    new PushCampoService(
      app,
      new ConfigService(
        conChiavi
          ? {
              [ENV_VAPID_PUBLIC_KEY]: chiavi.pubblica,
              [ENV_VAPID_PRIVATE_KEY]: chiavi.privata,
              [ENV_VAPID_SUBJECT]: 'mailto:test@example.test',
            }
          : {}
      ),
      invio
    )
  const righe = (a: AziendaCampo) =>
    owner.sottoscrizionePush.findMany({ where: { tenantId: a.t }, orderBy: { creataIl: 'asc' } })

  beforeAll(async () => {
    app = creaPrismaServiceApplicativo()
    await app.onModuleInit()
    const [r] = await app.$queryRaw<{ u: string }[]>`SELECT current_user AS u`
    expect(r.u).toBe('wasteflow_app')
  })

  afterAll(async () => {
    for (const t of creati) {
      try {
        await cancellaAziendeDiProva(owner, t)
      } catch (e) {
        console.error(`pulizia push campo: azienda ${t} non cancellata`, e)
      }
    }
    await owner.$disconnect()
    await app.$disconnect()
  })

  describe('funzione spenta senza chiavi', () => {
    it('nessun errore: non disponibile, chiave nulla, sottoscrizione rifiutata, invio vuoto', async () => {
      const a = await azienda()
      const { invio, richieste } = invioFinto()
      const s = servizio(invio, false)
      expect(s.disponibile()).toBe(false)
      expect(s.chiavePubblica()).toBeNull()
      await expect(
        nelTenant(a.t, () => s.sottoscrivi(a.t, a.utente1, ep('x')))
      ).rejects.toBeInstanceOf(PushNonDisponibileError)
      expect(await righe(a)).toHaveLength(0)
      expect(await nelTenant(a.t, () => s.notificaGiroModificato(a.t, [a.autista1]))).toEqual({
        inviate: 0,
        rimosse: 0,
        fallite: 0,
      })
      expect(richieste).toHaveLength(0)
    })

    it('annulla funziona anche a funzione spenta (si puo sempre ripulire)', async () => {
      const a = await azienda()
      const e = ep('p')
      await servizio().sottoscrivi(a.t, a.utente1, e)
      await servizio(undefined, false).annulla(a.t, a.utente1, e)
      expect(await righe(a)).toHaveLength(0)
    })
  })

  describe('sottoscrizioni', () => {
    it('crea; lo stesso endpoint per lo stesso utente e idempotente, non si duplica', async () => {
      const a = await azienda()
      const s = servizio()
      const e = ep('tel')
      await s.sottoscrivi(a.t, a.utente1, e)
      await s.sottoscrivi(a.t, a.utente1, e)
      const dopo = await righe(a)
      expect(dopo).toHaveLength(1)
      expect(dopo[0].utenteId).toBe(a.utente1)
    })

    it('un endpoint gia di un altro utente della stessa azienda: 409 e la riga non si sposta', async () => {
      const a = await azienda()
      const s = servizio()
      const e = ep('tel')
      await s.sottoscrivi(a.t, a.utente1, e)
      await expect(s.sottoscrivi(a.t, a.utente2, e)).rejects.toBeInstanceOf(
        PushEndpointDiAltroUtenteError
      )
      const dopo = await righe(a)
      expect(dopo).toHaveLength(1)
      expect(dopo[0].utenteId).toBe(a.utente1)
      // Il collega lo libera dal suo telefono: poi l'altro puo registrarlo.
      await s.annulla(a.t, a.utente1, e)
      await s.sottoscrivi(a.t, a.utente2, e)
      expect((await righe(a))[0].utenteId).toBe(a.utente2)
    })

    it('stesso endpoint in un altra azienda: nessun 409, nessuna informazione trapela (unicita per azienda)', async () => {
      const a = await azienda()
      const b = await azienda()
      const s = servizio()
      const e = ep('tel')
      await s.sottoscrivi(a.t, a.utente1, e)
      await s.sottoscrivi(b.t, b.utente1, e)
      expect(await righe(a)).toHaveLength(1)
      expect(await righe(b)).toHaveLength(1)
    })

    it('due registrazioni concorrenti dello stesso endpoint da utenti diversi: ne vince una sola', async () => {
      const a = await azienda()
      const s = servizio()
      const e = ep('gara')
      const esiti = await Promise.allSettled([
        s.sottoscrivi(a.t, a.utente1, e),
        s.sottoscrivi(a.t, a.utente2, e),
      ])
      expect(esiti.filter(x => x.status === 'fulfilled')).toHaveLength(1)
      const persi = esiti.filter(x => x.status === 'rejected') as PromiseRejectedResult[]
      expect(persi[0].reason).toBeInstanceOf(PushEndpointDiAltroUtenteError)
      expect(await righe(a)).toHaveLength(1)
    })

    it('rifiuta endpoint non ammessi (http, localhost, host sconosciuto) senza scrivere', async () => {
      const a = await azienda()
      const s = servizio()
      for (const e of [
        'http://fcm.googleapis.com/x/abcdefgh',
        'https://localhost/abcdefghijk',
        'https://example.org/abcdefghijk',
      ]) {
        await expect(s.sottoscrivi(a.t, a.utente1, e)).rejects.toBeInstanceOf(
          PushEndpointNonAmmessoError
        )
      }
      expect(await righe(a)).toHaveLength(0)
    })

    it(`tetto di ${MAX_SOTTOSCRIZIONI_PER_UTENTE} dispositivi per utente: restano i piu recenti`, async () => {
      const a = await azienda()
      const s = servizio()
      const tutti: string[] = []
      for (let i = 0; i < MAX_SOTTOSCRIZIONI_PER_UTENTE + 2; i++) {
        const e = ep(`d${i}`)
        tutti.push(e)
        await s.sottoscrivi(a.t, a.utente1, e)
      }
      const rimaste = (await righe(a)).map(r => r.endpoint).sort()
      expect(rimaste).toHaveLength(MAX_SOTTOSCRIZIONI_PER_UTENTE)
      expect(rimaste).toEqual(tutti.slice(2).sort())
    })

    it('ri-registrare un dispositivo gia suo lo rende il piu recente: il tetto non lo toglie', async () => {
      const a = await azienda()
      const s = servizio()
      const primo = ep('primo')
      await s.sottoscrivi(a.t, a.utente1, primo)
      for (let i = 0; i < MAX_SOTTOSCRIZIONI_PER_UTENTE - 1; i++) {
        await s.sottoscrivi(a.t, a.utente1, ep(`d${i}`))
      }
      await s.sottoscrivi(a.t, a.utente1, primo)
      await s.sottoscrivi(a.t, a.utente1, ep('ultimo'))
      const suoi = (await righe(a)).map(r => r.endpoint)
      expect(suoi).toHaveLength(MAX_SOTTOSCRIZIONI_PER_UTENTE)
      expect(suoi).toContain(primo)
    })

    it('annulla toglie solo il dispositivo dell utente: non quello di un collega, ne altre aziende', async () => {
      const a = await azienda()
      const b = await azienda()
      const s = servizio()
      const mio = ep('mio')
      const altro = ep('altro')
      await s.sottoscrivi(a.t, a.utente1, mio)
      await s.sottoscrivi(a.t, a.utente2, altro)
      await s.annulla(a.t, a.utente1, altro) // non e suo
      expect(await righe(a)).toHaveLength(2)
      await s.annulla(b.t, b.utente1, mio) // altra azienda: RLS
      expect(await righe(a)).toHaveLength(2)
      await s.annulla(a.t, a.utente1, mio)
      await s.annulla(a.t, a.utente1, mio) // idempotente
      expect((await righe(a)).map(r => r.endpoint)).toEqual([altro])
    })

    it('RLS: senza contesto azienda il ruolo applicativo non vede ne scrive; con l azienda sbagliata non vede', async () => {
      const a = await azienda()
      const b = await azienda()
      await servizio().sottoscrivi(a.t, a.utente1, ep('rls'))
      expect(await app.sottoscrizionePush.count()).toBe(0)
      expect(await nelTenant(b.t, () => app.sottoscrizionePush.count())).toBe(0)
      expect(await nelTenant(a.t, () => app.sottoscrizionePush.count())).toBe(1)
      await expect(
        nelTenant(b.t, () =>
          app.$executeRawUnsafe(
            `INSERT INTO sottoscrizioni_push (tenant_id, utente_id, endpoint) VALUES ('${a.t}', '${a.utente1}', 'https://fcm.googleapis.com/fcm/send/intruso-123456')`
          )
        )
      ).rejects.toThrow()
    })

    it('la chiave esterna composta rifiuta un utente di un altra azienda', async () => {
      const a = await azienda()
      const b = await azienda()
      await expect(servizio().sottoscrivi(a.t, b.utente1, ep('x'))).rejects.toThrow()
      expect(await righe(a)).toHaveLength(0)
    })

    it('CHECK: solo https e lunghezza ragionevole (anche per il proprietario)', async () => {
      const a = await azienda()
      await expect(
        owner.sottoscrizionePush.create({
          data: {
            tenantId: a.t,
            utenteId: a.utente1,
            endpoint: 'http://x.example/abcdefghijklmnop',
          },
        })
      ).rejects.toThrow()
      await expect(
        owner.sottoscrizionePush.create({
          data: { tenantId: a.t, utenteId: a.utente1, endpoint: 'https://x/' + 'a'.repeat(2100) },
        })
      ).rejects.toThrow()
    })
  })

  describe('liberazione d ufficio', () => {
    it('toglie tutti i dispositivi dell autista, non quelli dei colleghi ne di altre aziende, e scrive l activityLog', async () => {
      const a = await azienda()
      const b = await azienda()
      const s = servizio()
      await s.sottoscrivi(a.t, a.utente1, ep('u1a'))
      await s.sottoscrivi(a.t, a.utente1, ep('u1b'))
      await s.sottoscrivi(a.t, a.utente2, ep('u2'))
      await s.sottoscrivi(b.t, b.utente1, ep('b1'))
      const n = await s.liberaDiAutista(a.t, a.admin, a.autista1)
      expect(n).toBe(2)
      expect((await righe(a)).map(r => r.utenteId)).toEqual([a.utente2])
      expect(await righe(b)).toHaveLength(1)
      const log = await owner.activityLog.findMany({
        where: { tenantId: a.t, action: 'CAMPO_PUSH_LIBERATE' },
      })
      expect(log).toHaveLength(1)
      expect(log[0].userId).toBe(a.admin)
      expect(JSON.stringify(log[0].metadata)).toContain(a.autista1)
      // Idempotente: senza dispositivi ritorna 0.
      expect(await s.liberaDiAutista(a.t, a.admin, a.autista1)).toBe(0)
    })

    it('autista di un altra azienda o inesistente: non trovato, nulla cambia', async () => {
      const a = await azienda()
      const b = await azienda()
      const s = servizio()
      await s.sottoscrivi(b.t, b.utente1, ep('b1'))
      await expect(s.liberaDiAutista(a.t, a.admin, b.autista1)).rejects.toBeInstanceOf(
        AutistaNonTrovatoError
      )
      expect(await righe(b)).toHaveLength(1)
    })

    it('dopo la liberazione il collega puo registrare lo stesso telefono', async () => {
      const a = await azienda()
      const s = servizio()
      const e = ep('tel')
      await s.sottoscrivi(a.t, a.utente1, e)
      await s.liberaDiAutista(a.t, a.admin, a.autista1)
      await s.sottoscrivi(a.t, a.utente2, e)
      expect((await righe(a))[0].utenteId).toBe(a.utente2)
    })
  })

  describe('preferenze', () => {
    it('predefinito acceso; si spegne e si riaccende per utente, senza toccare gli altri', async () => {
      const a = await azienda()
      const s = servizio()
      expect(await s.preferenze(a.t, a.utente1)).toEqual({
        giroModificato: true,
        avvisiUfficio: true,
      })
      expect(await s.impostaPreferenze(a.t, a.utente1, { giroModificato: false })).toEqual({
        giroModificato: false,
        avvisiUfficio: true,
      })
      expect(await s.preferenze(a.t, a.utente1)).toEqual({
        giroModificato: false,
        avvisiUfficio: true,
      })
      expect(await s.preferenze(a.t, a.utente2)).toEqual({
        giroModificato: true,
        avvisiUfficio: true,
      })
      await s.impostaPreferenze(a.t, a.utente1, { giroModificato: true })
      expect(await s.preferenze(a.t, a.utente1)).toEqual({
        giroModificato: true,
        avvisiUfficio: true,
      })
    })
  })

  describe('avvisi d ufficio (P8)', () => {
    /** Aggiunge un secondo ADMIN alla stessa azienda. */
    const secondoAdmin = async (a: AziendaCampo): Promise<string> =>
      (
        await owner.user.create({
          data: {
            tenantId: a.t,
            keycloakId: `kc-adm2-${crypto.randomUUID()}`,
            fiscalCode: crypto.randomUUID().replace(/-/g, '').slice(0, 16).toUpperCase(),
            firstName: 'Admin',
            lastName: 'Due',
            email: `adm2-${crypto.randomUUID()}@example.test`,
            role: 'ADMIN',
          },
        })
      ).id

    it('il canale si registra (campo e il predefinito); lo stesso canale e idempotente', async () => {
      const a = await azienda()
      const s = servizio()
      const e = ep('u')
      await s.sottoscrivi(a.t, a.admin, e)
      expect((await righe(a))[0].canale).toBe('campo')
      await s.sottoscrivi(a.t, a.admin, e)
      const e2 = ep('u2')
      await s.sottoscrivi(a.t, a.admin, e2, 'ufficio')
      await s.sottoscrivi(a.t, a.admin, e2, 'ufficio')
      expect((await righe(a)).map(r => r.canale)).toEqual(['campo', 'ufficio'])
    })

    it('il canale di una riga esistente non cambia mai: 409 ENDPOINT_PUSH_DI_ALTRO_CANALE (nei due sensi)', async () => {
      const a = await azienda()
      const s = servizio()
      const eU = ep('uff')
      const eC = ep('cam')
      await s.sottoscrivi(a.t, a.admin, eU, 'ufficio')
      await s.sottoscrivi(a.t, a.admin, eC, 'campo')
      await expect(s.sottoscrivi(a.t, a.admin, eU, 'campo')).rejects.toBeInstanceOf(
        PushEndpointDiAltroCanaleError
      )
      await expect(s.sottoscrivi(a.t, a.admin, eC, 'ufficio')).rejects.toBeInstanceOf(
        PushEndpointDiAltroCanaleError
      )
      const r = await righe(a)
      expect(r.find(x => x.endpoint === eU)?.canale).toBe('ufficio')
      expect(r.find(x => x.endpoint === eC)?.canale).toBe('campo')
    })

    it('avvisa solo gli ADMIN col canale ufficio e l avviso acceso, con topic proprio', async () => {
      const a = await azienda()
      const admin2 = await secondoAdmin(a)
      const { invio, richieste } = invioFinto()
      const s = servizio(invio)
      const eAdmin = ep('adm')
      const eSpento = ep('spento')
      const eCampoAdmin = ep('campoadm')
      const eAutista = ep('aut')
      await s.sottoscrivi(a.t, a.admin, eAdmin, 'ufficio')
      await s.sottoscrivi(a.t, admin2, eSpento, 'ufficio')
      await s.impostaPreferenze(a.t, admin2, { avvisiUfficio: false })
      await s.sottoscrivi(a.t, a.admin, eCampoAdmin, 'campo')
      await s.sottoscrivi(a.t, a.utente1, eAutista, 'ufficio')
      const esito = await nelTenant(a.t, () => s.notificaUfficio(a.t, 'DA_RICONCILIARE'))
      expect(esito).toEqual({ inviate: 1, rimosse: 0, fallite: 0 })
      expect(richieste.map(r => r.endpoint)).toEqual([eAdmin])
      expect(richieste[0].topic).toBe('ufficio-riconciliare')
      await nelTenant(a.t, () => s.notificaUfficio(a.t, 'VOCE_CRITICA'))
      expect(richieste[1].topic).toBe('ufficio-critiche')
    })

    it('l avviso del giro non arriva ai telefoni d ufficio dello stesso utente', async () => {
      const a = await azienda()
      const { invio, richieste } = invioFinto()
      const s = servizio(invio)
      await s.sottoscrivi(a.t, a.utente1, ep('uff'), 'ufficio')
      await nelTenant(a.t, () => s.notificaGiroModificato(a.t, [a.autista1]))
      expect(richieste).toHaveLength(0)
    })

    it('non esce dall azienda e a funzione spenta non fa nulla', async () => {
      const a = await azienda()
      const b = await azienda()
      const { invio, richieste } = invioFinto()
      const s = servizio(invio)
      await s.sottoscrivi(b.t, b.admin, ep('altra'), 'ufficio')
      expect(await nelTenant(a.t, () => s.notificaUfficio(a.t, 'DA_RICONCILIARE'))).toEqual({
        inviate: 0,
        rimosse: 0,
        fallite: 0,
      })
      expect(richieste).toHaveLength(0)
      const spento = servizio(invio, false)
      expect(await spento.notificaUfficio(b.t, 'VOCE_CRITICA')).toEqual({
        inviate: 0,
        rimosse: 0,
        fallite: 0,
      })
      expect(richieste).toHaveLength(0)
    })

    it('le preferenze cambiano solo i campi indicati', async () => {
      const a = await azienda()
      const s = servizio()
      expect(await s.impostaPreferenze(a.t, a.admin, { avvisiUfficio: false })).toEqual({
        giroModificato: true,
        avvisiUfficio: false,
      })
      expect(await s.impostaPreferenze(a.t, a.admin, { giroModificato: false })).toEqual({
        giroModificato: false,
        avvisiUfficio: false,
      })
    })

    it('un canale non ammesso viene rifiutato dal database', async () => {
      const a = await azienda()
      await expect(
        owner.sottoscrizionePush.create({
          data: { tenantId: a.t, utenteId: a.admin, endpoint: ep('x'), canale: 'altro' },
        })
      ).rejects.toThrow()
    })
  })

  describe('invio', () => {
    it('arriva solo ai dispositivi dell autista interessato, senza payload e con firma VAPID', async () => {
      const a = await azienda()
      const { invio, richieste } = invioFinto()
      const s = servizio(invio)
      const e1 = ep('a1')
      const e1b = ep('a1b')
      const e2 = ep('a2')
      await s.sottoscrivi(a.t, a.utente1, e1)
      await s.sottoscrivi(a.t, a.utente1, e1b)
      await s.sottoscrivi(a.t, a.utente2, e2)
      const esito = await s.notificaGiroModificato(a.t, [a.autista1, a.autista1])
      expect(esito).toEqual({ inviate: 2, rimosse: 0, fallite: 0 })
      expect(richieste.map(r => r.endpoint).sort()).toEqual([e1, e1b].sort())
      for (const r of richieste) {
        expect(Object.keys(r).sort()).toEqual(['authorization', 'endpoint', 'topic', 'ttl'])
        expect(r.authorization).toMatch(/^vapid t=.+, k=.+$/)
        expect(JSON.stringify(r)).not.toContain(a.autista1)
        expect(JSON.stringify(r)).not.toContain(a.utente1)
        expect(JSON.stringify(r)).not.toContain(a.t)
      }
      const dopo = await righe(a)
      expect(dopo.filter(r => r.ultimoInvioIl !== null)).toHaveLength(2)
    })

    it('rispetta la preferenza spenta e un autista senza dispositivi', async () => {
      const a = await azienda()
      const { invio, richieste } = invioFinto()
      const s = servizio(invio)
      await s.sottoscrivi(a.t, a.utente1, ep('p1'))
      await s.sottoscrivi(a.t, a.utente2, ep('p2'))
      await s.impostaPreferenze(a.t, a.utente1, { giroModificato: false })
      const esito = await s.notificaGiroModificato(a.t, [a.autista1, a.autista2])
      expect(esito.inviate).toBe(1)
      expect(richieste).toHaveLength(1)
      expect(await s.notificaGiroModificato(a.t, [])).toEqual({
        inviate: 0,
        rimosse: 0,
        fallite: 0,
      })
    })

    it('non invia a un autista disattivato ne a uno senza utente collegato', async () => {
      const a = await azienda()
      const { invio, richieste } = invioFinto()
      const s = servizio(invio)
      await s.sottoscrivi(a.t, a.utente1, ep('dis'))
      await owner.autista.update({ where: { id: a.autista1 }, data: { attivo: false } })
      const senza = await owner.autista.create({
        data: { tenantId: a.t, nome: 'Senza', cognome: 'Utente', creatoDa: a.admin },
      })
      await s.notificaGiroModificato(a.t, [a.autista1, senza.id])
      expect(richieste).toHaveLength(0)
    })

    it('mai verso dispositivi di un altra azienda, anche passando gli id autista di quella', async () => {
      const a = await azienda()
      const b = await azienda()
      const { invio, richieste } = invioFinto()
      const s = servizio(invio)
      await s.sottoscrivi(b.t, b.utente1, ep('b1'))
      await s.notificaGiroModificato(a.t, [b.autista1])
      expect(richieste).toHaveLength(0)
      expect(await s.notificaGiroModificato(b.t, [b.autista1])).toMatchObject({ inviate: 1 })
    })

    it('404 e 410 tolgono la sottoscrizione; 5xx e rete caduta restano e contano come fallite', async () => {
      const a = await azienda()
      const morto = ep('gone')
      const sparito = ep('nf')
      const lento = ep('503')
      const giu = ep('rete')
      const { invio } = invioFinto(e =>
        e === morto ? 410 : e === sparito ? 404 : e === lento ? 503 : new Error('ECONNRESET')
      )
      const s = servizio(invio)
      for (const e of [morto, sparito, lento, giu]) await s.sottoscrivi(a.t, a.utente1, e)
      const esito = await s.notificaGiroModificato(a.t, [a.autista1])
      expect(esito).toEqual({ inviate: 0, rimosse: 2, fallite: 2 })
      expect((await righe(a)).map(r => r.endpoint).sort()).toEqual([lento, giu].sort())
    })

    it('un errore imprevisto non esce mai verso il chiamante', async () => {
      const a = await azienda()
      const s = servizio(invioFinto().invio)
      await s.sottoscrivi(a.t, a.utente1, ep('x'))
      const rotto = new PushCampoService(
        {
          autista: { findMany: () => Promise.reject(new Error('db giu')) },
        } as unknown as PrismaService,
        new ConfigService({
          [ENV_VAPID_PUBLIC_KEY]: chiavi.pubblica,
          [ENV_VAPID_PRIVATE_KEY]: chiavi.privata,
          [ENV_VAPID_SUBJECT]: 'mailto:test@example.test',
        }),
        invioFinto().invio
      )
      await expect(rotto.notificaGiroModificato(a.t, [a.autista1])).resolves.toEqual({
        inviate: 0,
        rimosse: 0,
        fallite: 0,
      })
    })

    it('un endpoint gia in tabella ma non ammesso (inserito dal proprietario) non viene mai chiamato', async () => {
      const a = await azienda()
      const { invio, richieste } = invioFinto()
      await owner.sottoscrizionePush.create({
        data: {
          tenantId: a.t,
          utenteId: a.utente1,
          endpoint: 'https://interno.example.org/hook-123456',
        },
      })
      const esito = await servizio(invio).notificaGiroModificato(a.t, [a.autista1])
      expect(richieste).toHaveLength(0)
      expect(esito.fallite).toBe(1)
    })
  })

  it('cancellare l utente toglie sottoscrizioni e preferenze (cascata)', async () => {
    const a = await azienda()
    const s = servizio()
    await s.sottoscrivi(a.t, a.utente2, ep('c'))
    await s.impostaPreferenze(a.t, a.utente2, { giroModificato: false })
    await owner.autista.delete({ where: { id: a.autista2 } }).catch(() => undefined)
    await owner.user.delete({ where: { id: a.utente2 } })
    expect(await owner.sottoscrizionePush.count({ where: { utenteId: a.utente2 } })).toBe(0)
    expect(await owner.preferenzaPush.count({ where: { utenteId: a.utente2 } })).toBe(0)
  })
})
