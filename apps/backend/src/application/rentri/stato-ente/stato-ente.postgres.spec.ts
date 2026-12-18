/**
 * Stato dell'ente (K5) contro un Postgres reale:
 * - storico `rentri_stato_ente_eventi` scritto dal ruolo di SISTEMA, solo inserimento, leggibile dall'applicativo;
 * - avvisi RENTRI_ENTE_NON_DISPONIBILE agli ADMIN delle aziende col modulo `rentri`, idempotenti, promemoria a 24 h;
 * - scenario completo del servizio (guasto -> NON_DISPONIBILE -> ripresa) con client di `/status` scriptato.
 * La tabella e' append-only: le righe di prova restano. Per non dipendere dai residui di altre esecuzioni
 * gli istanti di prova stanno nel futuro (anno 2200+), crescenti fra una esecuzione e l'altra.
 */
import { randomUUID } from 'crypto'
import { PrismaClient } from '@prisma/client'
import {
  PrismaService,
  creaPrismaServiceApplicativo,
} from '../../../infrastructure/persistence/prisma.service'
import { urlComeRuolo } from '../../../infrastructure/database/client-come-ruolo'
import { eDatabaseDiTestLocale } from '../../../test-support/database-di-test'
import { partitaIvaUnica } from '../../../test-support/anagrafiche-di-test'
import { TenantContext } from '../../../core/context/tenant-context'
import { cancellaAziendeDiProva } from '../../../test-support/cancella-azienda-di-prova'

const urlProprietario =
  process.env.DATABASE_URL ??
  'postgresql://wasteflow:wasteflow_ci@127.0.0.1:55438/wasteflow_ci?schema=public'
process.env.DATABASE_URL =
  urlComeRuolo(
    'wasteflow_app',
    process.env.DB_APP_PASSWORD ?? 'wasteflow_app_dev',
    urlProprietario
  ) + `&application_name=stato-ente-${process.pid}&connection_limit=10`
process.env.DATABASE_URL_SISTEMA = urlComeRuolo(
  'wasteflow_sistema',
  process.env.DB_SISTEMA_PASSWORD ?? 'wasteflow_sistema_dev',
  urlProprietario
)

import {
  SERVIZI_RENTRI,
  type ServizioRentri,
  type StatoEnte,
} from '../../../domain/rentri/continuita/codici'
import { SONDA_VUOTA } from './stato-ente.redis'
import { ModuliAttiviService } from '../../admin/moduli-attivi.service'
import { ContrattoGruppoService } from '../../billing/contratto-gruppo.service'
import { PrismaSistemaService } from '../../../infrastructure/persistence/prisma-sistema.service'
import {
  AvvisiStatoEnteService,
  SOGLIA_PROMEMORIA_CONTINUITA_MS,
} from './avvisi-stato-ente.service'
import { AvvisiEmailStatoEnteService } from './avvisi-email-stato-ente.service'
import { DestinatariAdminAziendaService } from '../../notifications/destinatari-admin-azienda'
import { EventiStatoEnteRepository } from './eventi-stato-ente.repository'
import { StatoEnteRentriService } from './stato-ente-rentri.service'

/** Istanti di prova nel futuro, monotoni fra esecuzioni diverse. */
// 1 s reale = 5000 s di prova: una esecuzione (< 1 h di tempo simulato) non si sovrappone alla successiva.
const BASE = Date.UTC(2200, 0, 1) + (Date.now() - Date.UTC(2026, 0, 1)) * 5000
let contatore = 0
const istante = (): Date => new Date(BASE + 1000 * ++contatore)

describe('Stato ente RENTRI — Postgres reale', () => {
  const owner = new PrismaClient({ datasourceUrl: urlProprietario })
  let app: PrismaService
  let sistema: PrismaSistemaService
  let repo: EventiStatoEnteRepository
  let avvisi: AvvisiStatoEnteService
  const tenantCreati: string[] = []

  beforeAll(async () => {
    expect(eDatabaseDiTestLocale(urlProprietario)).toBe(true)
    app = creaPrismaServiceApplicativo()
    await app.onModuleInit()
    sistema = new PrismaSistemaService()
    repo = new EventiStatoEnteRepository(sistema)
    avvisi = new AvvisiStatoEnteService(
      sistema,
      app,
      new ModuliAttiviService(new ContrattoGruppoService(app)),
      // Email spente di default (RENTRI_AVVISI_EMAIL_ATTIVI): qui si provano gli avvisi in app.
      {
        avvisaTransizione: jest.fn(),
        promemoriaContinuita: jest.fn(),
      } as unknown as AvvisiEmailStatoEnteService
    )
  })

  afterAll(async () => {
    await owner.$executeRawUnsafe(
      `DELETE FROM notifications WHERE tenant_id = ANY($1::uuid[])`,
      tenantCreati
    )
    if (tenantCreati.length > 0) await cancellaAziendeDiProva(owner, tenantCreati)
    await owner.$disconnect()
    await app.onModuleDestroy()
    await sistema.$disconnect()
  }, 120_000)

  interface Az {
    id: string
    admin: string[]
  }
  async function azienda(
    tier: 'ENTERPRISE' | 'TRIAL',
    ruoli: ('ADMIN' | 'OPERATOR')[] = ['ADMIN']
  ): Promise<Az> {
    const t = await owner.tenant.create({
      data: {
        partitaIva: partitaIvaUnica(),
        ragioneSociale: 'Stato ente SRL',
        country: 'IT',
        subscriptionTier: tier,
      },
    })
    tenantCreati.push(t.id)
    const admin: string[] = []
    for (const [i, role] of ruoli.entries()) {
      const n = partitaIvaUnica()
      const u = await owner.user.create({
        data: {
          tenantId: t.id,
          keycloakId: `kc-ente-${n}-${i}`,
          fiscalCode: `ENT${n}${i}`.slice(0, 16),
          firstName: 'Ente',
          lastName: `U${i}`,
          email: `ente-${n}-${i}@example.test`,
          role,
        },
      })
      if (role === 'ADMIN') admin.push(u.id)
    }
    return { id: t.id, admin }
  }

  /** Porta il servizio allo stato `a` nello storico (se non ci e' gia'), con istanti nel futuro. */
  async function portaA(servizio: ServizioRentri, a: StatoEnte): Promise<void> {
    const ultimo = await repo.ultimoPerServizio(servizio)
    const da = ultimo?.statoA ?? 'SCONOSCIUTO'
    if (da === a) return
    const e = await repo.inserisci({
      servizio,
      statoDa: da,
      statoA: a,
      fonte: 'PASSIVO',
      riepilogo: {},
      createdAt: istante(),
    })
    expect(e).not.toBeNull()
  }

  const avvisiDi = (az: Az, entitaId?: string) =>
    owner.notification.findMany({
      where: {
        tenantId: az.id,
        type: 'RENTRI_ENTE_NON_DISPONIBILE',
        ...(entitaId ? { relatedEntityId: entitaId } : {}),
      },
    })

  describe('storico degli eventi', () => {
    it('il ruolo di sistema inserisce e rilegge l ultimo; il corpo non porta id di azienda', async () => {
      await portaA('ANAGRAFICHE', 'OPERATIVO')
      const e2 = await repo.inserisci({
        servizio: 'ANAGRAFICHE',
        statoDa: 'OPERATIVO',
        statoA: 'NON_DISPONIBILE',
        fonte: 'PASSIVO',
        riepilogo: { motivo: 'QUOTA_INDISPONIBILE' },
        messaggioEnte: 'Guasto',
        createdAt: istante(),
      })
      expect(e2).not.toBeNull()
      expect(await repo.ultimoPerServizio('ANAGRAFICHE')).toMatchObject({
        id: e2!.id,
        statoA: 'NON_DISPONIBILE',
        messaggioEnte: 'Guasto',
        riepilogo: { motivo: 'QUOTA_INDISPONIBILE' },
      })
    })

    it('la DICHIARAZIONE esige l utente e solo lei lo ammette (CHECK della tabella)', async () => {
      await portaA('CODIFICHE', 'OPERATIVO')
      await expect(
        repo.inserisci({
          servizio: 'CODIFICHE',
          statoDa: 'OPERATIVO',
          statoA: 'NON_DISPONIBILE',
          fonte: 'DICHIARAZIONE',
          riepilogo: {},
          createdAt: istante(),
        })
      ).rejects.toThrow()
      const su = await owner.user.findFirst({ select: { id: true } })
      if (su) {
        const e = await repo.inserisci({
          servizio: 'CODIFICHE',
          statoDa: 'OPERATIVO',
          statoA: 'NON_DISPONIBILE',
          fonte: 'DICHIARAZIONE',
          riepilogo: { dichiarazione: true, motivo: 'prova' },
          dichiaratoDa: su.id,
          createdAt: istante(),
        })
        expect(e?.dichiaratoDa).toBe(su.id)
      }
    })

    it('due inserimenti concorrenti della stessa transizione: un solo evento (advisory lock + guardia)', async () => {
      await portaA('DATI_REGISTRI', 'OPERATIVO')
      const prima = await owner.rentriStatoEnteEvento.count({
        where: { servizio: 'DATI_REGISTRI' },
      })
      const t = istante()
      const nuovo = () =>
        repo.inserisci({
          servizio: 'DATI_REGISTRI',
          statoDa: 'OPERATIVO',
          statoA: 'NON_DISPONIBILE',
          fonte: 'SONDA',
          riepilogo: {},
          createdAt: t,
        })
      // Intreccio forzato: ogni inserimento attende 300 ms DOPO il controllo e PRIMA dell'insert. Senza
      // l'advisory lock tutti leggerebbero lo stesso ultimo stato e inserirebbero (verificato togliendolo).
      repo.pausaDopoControlloPerTest = () => new Promise(r => setTimeout(r, 300))
      let esiti: Awaited<ReturnType<typeof nuovo>>[]
      try {
        esiti = await Promise.all([nuovo(), nuovo(), nuovo(), nuovo()])
      } finally {
        repo.pausaDopoControlloPerTest = null
      }
      expect(esiti.filter(e => e !== null)).toHaveLength(1)
      expect(
        await owner.rentriStatoEnteEvento.count({ where: { servizio: 'DATI_REGISTRI' } })
      ).toBe(prima + 1)
    })

    it('ultimiPerServizio: una riga per servizio, la piu recente, uguale a ultimoPerServizio', async () => {
      await portaA('ANAGRAFICHE', 'OPERATIVO')
      await portaA('FORMULARI', 'OPERATIVO')
      const ultimaA = await repo.inserisci({
        servizio: 'ANAGRAFICHE',
        statoDa: (await repo.ultimoPerServizio('ANAGRAFICHE'))!.statoA,
        statoA: 'LENTO',
        fonte: 'SONDA',
        riepilogo: { motivo: 'SONDA_WARNING' },
        createdAt: istante(),
      })
      const mappa = await repo.ultimiPerServizio()
      expect(mappa.get('ANAGRAFICHE')).toEqual(await repo.ultimoPerServizio('ANAGRAFICHE'))
      expect(mappa.get('ANAGRAFICHE')?.id).toBe(ultimaA!.id)
      expect(mappa.get('FORMULARI')).toEqual(await repo.ultimoPerServizio('FORMULARI'))
    })

    it('ultimiEventi: ordine decrescente, filtro per servizio e limite', async () => {
      await portaA('ANAGRAFICHE', 'OPERATIVO')
      const t1 = istante()
      const a = await repo.inserisci({
        servizio: 'ANAGRAFICHE',
        statoDa: 'OPERATIVO',
        statoA: 'LENTO',
        fonte: 'SONDA',
        riepilogo: {},
        createdAt: t1,
      })
      await portaA('FORMULARI', 'OPERATIVO')
      const altro = await repo.inserisci({
        servizio: 'FORMULARI',
        statoDa: 'OPERATIVO',
        statoA: 'LENTO',
        fonte: 'SONDA',
        riepilogo: {},
        createdAt: istante(),
      })
      const b = await repo.inserisci({
        servizio: 'ANAGRAFICHE',
        statoDa: 'LENTO',
        statoA: 'OPERATIVO',
        fonte: 'PASSIVO',
        riepilogo: {},
        createdAt: istante(),
      })
      const due = await repo.ultimiEventi('ANAGRAFICHE', 2)
      expect(due.map(e => e.id)).toEqual([b!.id, a!.id])
      expect(due.map(e => e.id)).not.toContain(altro!.id)
      expect(due.every(e => e.servizio === 'ANAGRAFICHE')).toBe(true)
      const tutti = await repo.ultimiEventi(undefined, 200)
      expect(tutti.length).toBeGreaterThanOrEqual(2)
      for (let i = 1; i < tutti.length; i++) {
        expect(tutti[i - 1].createdAt.getTime()).toBeGreaterThanOrEqual(
          tutti[i].createdAt.getTime()
        )
      }
    })

    it('statoDa diverso dall ultimo stato noto: non inserisce', async () => {
      await portaA('VIDIMAZIONE_FORMULARI', 'OPERATIVO')
      const e = await repo.inserisci({
        servizio: 'VIDIMAZIONE_FORMULARI',
        statoDa: 'LENTO',
        statoA: 'NON_DISPONIBILE',
        fonte: 'PASSIVO',
        riepilogo: {},
        createdAt: istante(),
      })
      expect(e).toBeNull()
    })

    it('append-only anche per il sistema; l applicativo legge ma non scrive', async () => {
      await portaA('DATI_REGISTRI', 'OPERATIVO')
      const e = (await repo.ultimoPerServizio('DATI_REGISTRI'))!
      await expect(
        sistema.$executeRawUnsafe(
          `UPDATE rentri_stato_ente_eventi SET fonte='SONDA' WHERE id = $1::uuid`,
          e.id
        )
      ).rejects.toThrow()
      await expect(
        sistema.$executeRawUnsafe(`DELETE FROM rentri_stato_ente_eventi WHERE id = $1::uuid`, e.id)
      ).rejects.toThrow()
      await expect(
        app.$executeRawUnsafe(
          `INSERT INTO rentri_stato_ente_eventi (servizio, stato_da, stato_a, fonte, riepilogo)
           VALUES ('FORMULARI','SCONOSCIUTO','OPERATIVO','PASSIVO','{}'::jsonb)`
        )
      ).rejects.toThrow(/permission denied|permesso/i)
      const letti = await app.$queryRawUnsafe<{ id: string }[]>(
        `SELECT id::text AS id FROM rentri_stato_ente_eventi WHERE id = $1::uuid`,
        e.id
      )
      expect(letti).toHaveLength(1)
    })
  })

  describe('avvisi agli ADMIN', () => {
    async function evento(servizio: ServizioRentri = 'FORMULARI') {
      await portaA(servizio, 'OPERATIVO')
      const e = await repo.inserisci({
        servizio,
        statoDa: 'OPERATIVO',
        statoA: 'NON_DISPONIBILE',
        fonte: 'SONDA',
        riepilogo: {},
        messaggioEnte: 'Manutenzione straordinaria',
        createdAt: istante(),
      })
      return e!
    }

    it('solo le aziende col modulo rentri, solo gli ADMIN, una volta per evento', async () => {
      const con = await azienda('ENTERPRISE', ['ADMIN', 'ADMIN', 'OPERATOR'])
      const senza = await azienda('TRIAL', ['ADMIN'])
      const ev = await evento()

      const r1 = await avvisi.avvisaNonDisponibile(ev)
      expect(r1.avvisiCreati).toBeGreaterThanOrEqual(2)
      const a = await avvisiDi(con, ev.id)
      expect(a.map(n => n.userId).sort()).toEqual([...con.admin].sort())
      expect(a[0]).toMatchObject({
        title: 'Servizio RENTRI non disponibile',
        relatedEntityType: 'RentriStatoEnteEvento',
      })
      expect(a[0].message).toContain('Secondo le verifiche di WasteFlow')
      expect(a[0].message).toContain('Formulari')
      expect(a[0].message).toContain(
        'Messaggio pubblicato dall’ente sul servizio: Manutenzione straordinaria'
      )
      expect(a[0].message).not.toContain('Comunicazione dell’ente')
      expect(await avvisiDi(senza, ev.id)).toHaveLength(0)

      // Ripetere non duplica.
      await avvisi.avvisaNonDisponibile(ev)
      expect(await avvisiDi(con, ev.id)).toHaveLength(2)
    })

    it('dichiarazione del SUPER_ADMIN: «Segnalazione della piattaforma» con il motivo, mai «Comunicazione dell ente»', async () => {
      const az = await azienda('ENTERPRISE')
      await portaA('ANAGRAFICHE', 'OPERATIVO')
      const e = await repo.inserisci({
        servizio: 'ANAGRAFICHE',
        statoDa: 'OPERATIVO',
        statoA: 'NON_DISPONIBILE',
        fonte: 'DICHIARAZIONE',
        riepilogo: { dichiarazione: true, motivo: 'Avviso ufficiale del 9 dicembre' },
        dichiaratoDa: randomUUID(),
        createdAt: istante(),
      })
      await avvisi.avvisaNonDisponibile(e!)
      const [n] = await avvisiDi(az, e!.id)
      expect(n.message).toContain('Segnalazione della piattaforma WasteFlow')
      expect(n.message).toContain('Motivo: Avviso ufficiale del 9 dicembre')
      expect(n.message).not.toMatch(/Secondo le verifiche|Comunicazione dell/)
    })

    it('un nuovo evento (nuova transizione) avvisa di nuovo; una ripresa non avvisa', async () => {
      const az = await azienda('ENTERPRISE')
      const e1 = await evento('CA_RENTRI')
      await avvisi.avvisaNonDisponibile(e1)
      const e2 = await evento('CA_RENTRI')
      await avvisi.avvisaNonDisponibile(e2)
      expect(await avvisiDi(az)).toHaveLength(2)
      await avvisi.avvisaNonDisponibile({ ...e2, id: e2.id, statoA: 'IN_RIPRESA' })
      expect(await avvisiDi(az)).toHaveLength(2)
    })

    it('un avviso e visibile solo all azienda destinataria (RLS)', async () => {
      const a = await azienda('ENTERPRISE')
      const b = await azienda('ENTERPRISE')
      const ev = await evento()
      await avvisi.avvisaNonDisponibile(ev)
      const viste = await TenantContext.run({ tenantId: b.id }, () =>
        app.notification.findMany({ where: { relatedEntityId: ev.id } })
      )
      // Nel contesto di B (anche se la lettura non e' filtrata per utente) non compare mai l'avviso di A.
      expect(viste.every(n => n.tenantId === b.id)).toBe(true)
      expect(await avvisiDi(a, ev.id)).toHaveLength(1)
      expect(await avvisiDi(b, ev.id)).toHaveLength(1)
    })

    it('promemoria a 24 h: solo per periodi aperti da oltre 24 h, una volta al giorno', async () => {
      const az = await azienda('ENTERPRISE')
      const giovane = await azienda('ENTERPRISE')
      const ora = new Date()
      const mkPeriodo = async (tenantId: string, aperto: Date) =>
        (
          await owner.$queryRawUnsafe<{ id: string }[]>(
            `INSERT INTO rentri_continuita_periodi (tenant_id, aperto_il, motivo_apertura, stato_ente_all_apertura)
             VALUES ($1::uuid, $2::timestamptz, 'prova', '{}'::jsonb) RETURNING id::text AS id`,
            tenantId,
            aperto
          )
        )[0].id
      const vecchio = await mkPeriodo(
        az.id,
        new Date(ora.getTime() - SOGLIA_PROMEMORIA_CONTINUITA_MS - 60_000)
      )
      const recente = await mkPeriodo(giovane.id, new Date(ora.getTime() - 3_600_000))

      await avvisi.promemoriaContinuita(ora)
      expect(await avvisiDi(az, vecchio)).toHaveLength(1)
      expect(await avvisiDi(giovane, recente)).toHaveLength(0)
      // Stesso giorno: niente di nuovo.
      await avvisi.promemoriaContinuita(new Date(ora.getTime() + 3_600_000))
      expect(await avvisiDi(az, vecchio)).toHaveLength(1)
      // Il giorno dopo il promemoria si ripete.
      await avvisi.promemoriaContinuita(
        new Date(ora.getTime() + SOGLIA_PROMEMORIA_CONTINUITA_MS + 120_000)
      )
      expect(await avvisiDi(az, vecchio)).toHaveLength(2)
    })
  })

  describe('avvisi email (RENTRI_AVVISI_EMAIL_ATTIVI) con i destinatari veri', () => {
    const originale = process.env.RENTRI_AVVISI_EMAIL_ATTIVI
    afterEach(() => {
      if (originale === undefined) delete process.env.RENTRI_AVVISI_EMAIL_ATTIVI
      else process.env.RENTRI_AVVISI_EMAIL_ATTIVI = originale
    })

    it('una email per ADMIN attivo di ogni azienda col modulo, mai agli OPERATOR ne ad altre aziende; ripetendo non rimanda', async () => {
      process.env.RENTRI_AVVISI_EMAIL_ATTIVI = 'true'
      await portaA('DATI_REGISTRI', 'OPERATIVO')
      const a = await azienda('ENTERPRISE', ['ADMIN', 'ADMIN', 'OPERATOR'])
      const b = await azienda('ENTERPRISE', ['ADMIN'])
      const senzaModulo = await azienda('TRIAL', ['ADMIN'])
      const inviate: Array<{ to: string; subject: string }> = []
      const chiavi = new Set<string>()
      const email = new AvvisiEmailStatoEnteService(
        {
          sendEmail: async (m: { to: string; subject: string }) => void inviate.push(m),
        } as never,
        { render: async () => '<p>html</p>' } as never,
        {
          acquisisci: async (c: string) => !chiavi.has(c) && (chiavi.add(c), true),
          rilascia: async (c: string) => void chiavi.delete(c),
        },
        // Il costruttore dei destinatari prende il client di sistema (master) o quello con RLS (pila 14, P1):
        // entrambi leggono `users`; qui basta il client di sistema.
        new (DestinatariAdminAziendaService as unknown as new (
          c: unknown
        ) => DestinatariAdminAziendaService)(sistema)
      )
      const servizio = new AvvisiStatoEnteService(
        sistema,
        app,
        new ModuliAttiviService(new ContrattoGruppoService(app)),
        email
      )
      const e = await repo.inserisci({
        servizio: 'DATI_REGISTRI',
        statoDa: 'OPERATIVO',
        statoA: 'NON_DISPONIBILE',
        fonte: 'PASSIVO',
        riepilogo: {},
        createdAt: istante(),
      })
      expect(e).not.toBeNull()

      await servizio.avvisaNonDisponibile(e!)
      // Il DB e' condiviso con i test precedenti: altre aziende col modulo ricevono la loro email; qui contano le nostre.
      const nostri = await owner.user.findMany({
        where: { tenantId: { in: [a.id, b.id, senzaModulo.id] } },
        select: { email: true, role: true, tenantId: true },
      })
      const attesi = nostri
        .filter(u => u.role === 'ADMIN' && u.tenantId !== senzaModulo.id)
        .map(u => u.email)
        .sort()
      const nostreInviate = inviate.filter(m => nostri.some(u => u.email === m.to))
      expect(nostreInviate.map(m => m.to).sort()).toEqual(attesi)
      expect(attesi).toHaveLength(3)
      expect(inviate.every(m => m.subject === '[WasteFlow] Servizio RENTRI non disponibile')).toBe(
        true
      )
      expect(await avvisiDi(senzaModulo)).toHaveLength(0)

      const prima = inviate.length
      await servizio.avvisaNonDisponibile(e!)
      expect(inviate).toHaveLength(prima)
    })
  })

  describe('scenario completo del servizio (client di /status scriptato)', () => {
    it('guasto -> due giri -> NON_DISPONIBILE con un evento e un avviso; poi ripresa e rientro', async () => {
      process.env.RENTRI_SONDA_ENTE_ATTIVA = 'true'
      try {
        const az = await azienda('ENTERPRISE')

        // Stati in memoria al posto di Redis (la CI Postgres non ha Redis): stessa interfaccia.
        const stati = new Map<ServizioRentri, { stato: StatoEnte; dal: Date | null }>()
        const sonde = new Map<ServizioRentri, any>()
        let ora = istante()
        const disp: any = {
          finestra: async () => ({
            totale: 0,
            ok: 0,
            lenti: 0,
            indisponibili: 0,
            aziendeConIndisponibili: 0,
            okConsecutivi: 0,
            ultimoIndisponibileIl: null,
          }),
          leggiStato: async (s: ServizioRentri) =>
            stati.get(s) ?? { stato: 'SCONOSCIUTO', dal: null },
          scriviStato: async (s: ServizioRentri, stato: StatoEnte, da: Date) =>
            void stati.set(s, { stato, dal: da }),
        }
        const redis: any = {
          leggiStatoGrezzo: async (s: ServizioRentri) => stati.get(s) ?? null,
          acquisisciLock: async () => 'tok',
          rilasciaLock: async () => undefined,
          leggiSonda: async (s: ServizioRentri) => sonde.get(s) ?? { ...SONDA_VUOTA },
          registraSonda: async (s: ServizioRentri, d: any) => {
            const a = sonde.get(s) ?? { ...SONDA_VUOTA }
            sonde.set(s, {
              ...a,
              fallitiConsecutivi: d.esito === 'FALLITA' ? a.fallitiConsecutivi + 1 : 0,
              okConsecutivi: d.esito === 'OK' ? a.okConsecutivi + 1 : 0,
              warning: d.esito === 'LENTA',
              ultimaValidaMs: d.ora,
              ultimoEsito: d.esito,
              ultimoEsitoMs: d.ora,
              warnings: d.warnings,
              planned: d.planned,
            })
          },
        }
        let giu = false
        const status: any = {
          leggi: async (s: ServizioRentri) =>
            giu && s === 'FORMULARI'
              ? {
                  tipo: 'RISPOSTA',
                  status: 503,
                  durataMs: 5,
                  stato: null,
                  warnings: [],
                  planned: [],
                }
              : {
                  tipo: 'RISPOSTA',
                  status: 200,
                  durataMs: 5,
                  stato: 'Ok',
                  warnings: [],
                  planned: [],
                },
        }
        const svc = new StatoEnteRentriService(disp, redis, repo, avvisi, status)
        svc.orologio = () => ora
        const passo = async (ms = 120_000) => {
          await svc.eseguiSonda()
          ora = new Date(ora.getTime() + 30_000)
          await svc.valuta()
          ora = new Date(ora.getTime() + ms - 30_000)
        }

        // Baseline: ogni servizio OPERATIVO nello storico e in memoria.
        for (const s of SERVIZI_RENTRI) {
          const ultimo = await repo.ultimoPerServizio(s)
          const dal = istante()
          if ((ultimo?.statoA ?? 'SCONOSCIUTO') !== 'OPERATIVO') {
            await repo.inserisci({
              servizio: s,
              statoDa: ultimo?.statoA ?? 'SCONOSCIUTO',
              statoA: 'OPERATIVO',
              fonte: 'PASSIVO',
              riepilogo: {},
              createdAt: dal,
            })
          }
          const effettivo = (await repo.ultimoPerServizio(s))!
          stati.set(s, { stato: 'OPERATIVO', dal: effettivo.createdAt })
        }
        ora = istante()

        const prima = await owner.rentriStatoEnteEvento.count({ where: { servizio: 'FORMULARI' } })
        giu = true
        await passo()
        expect(await owner.rentriStatoEnteEvento.count({ where: { servizio: 'FORMULARI' } })).toBe(
          prima
        )
        await passo()
        const ev = await repo.ultimoPerServizio('FORMULARI')
        expect(ev).toMatchObject({
          statoDa: 'OPERATIVO',
          statoA: 'NON_DISPONIBILE',
          fonte: 'SONDA',
        })
        expect(await owner.rentriStatoEnteEvento.count({ where: { servizio: 'FORMULARI' } })).toBe(
          prima + 1
        )
        expect(await avvisiDi(az, ev!.id)).toHaveLength(1)
        // Gli altri servizi non si sono mossi.
        expect((await repo.ultimoPerServizio('CODIFICHE'))?.statoA).toBe('OPERATIVO')

        // Un altro giro col guasto: nessun evento in piu', nessun avviso in piu'.
        await passo()
        expect(await owner.rentriStatoEnteEvento.count({ where: { servizio: 'FORMULARI' } })).toBe(
          prima + 1
        )
        expect(await avvisiDi(az, ev!.id)).toHaveLength(1)

        // Guasto tolto: due sonde OK -> IN_RIPRESA, poi dopo il rientro OPERATIVO.
        giu = false
        await passo()
        await passo()
        expect((await repo.ultimoPerServizio('FORMULARI'))?.statoA).toBe('IN_RIPRESA')
        ora = new Date(ora.getTime() + 700_000)
        await passo()
        expect((await repo.ultimoPerServizio('FORMULARI'))?.statoA).toBe('OPERATIVO')
        expect(await avvisiDi(az)).toHaveLength(1)
      } finally {
        delete process.env.RENTRI_SONDA_ENTE_ATTIVA
      }
    }, 60_000)
  })
})
