/**
 * Stato dell'ente (K5) contro un Postgres reale:
 * - storico `rentri_stato_ente_eventi` scritto dal ruolo di SISTEMA, solo inserimento, leggibile dall'applicativo;
 * - avvisi RENTRI_ENTE_NON_DISPONIBILE agli ADMIN delle aziende col modulo `rentri`, idempotenti, promemoria a 24 h;
 * - scenario completo del servizio (guasto -> NON_DISPONIBILE -> ripresa) con client di `/status` scriptato.
 * La tabella e' append-only: le righe di prova restano. Per non dipendere dai residui di altre esecuzioni
 * gli istanti di prova stanno nel futuro (anno 2200+), crescenti fra una esecuzione e l'altra.
 */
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
      new ModuliAttiviService(new ContrattoGruppoService(app))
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
      const t1 = istante()
      const e1 = await repo.inserisci({
        servizio: 'ANAGRAFICHE',
        statoDa: 'SCONOSCIUTO',
        statoA: 'OPERATIVO',
        fonte: 'SONDA',
        riepilogo: { finestra: { totale: 0 } },
        createdAt: t1,
      })
      const t2 = istante()
      const e2 = await repo.inserisci({
        servizio: 'ANAGRAFICHE',
        statoDa: 'OPERATIVO',
        statoA: 'NON_DISPONIBILE',
        fonte: 'PASSIVO',
        riepilogo: { motivo: 'QUOTA_INDISPONIBILE' },
        messaggioEnte: 'Guasto',
        createdAt: t2,
      })
      expect(e1.id).not.toBe(e2.id)
      const ultimo = await repo.ultimoPerServizio('ANAGRAFICHE')
      expect(ultimo).toMatchObject({
        id: e2.id,
        statoA: 'NON_DISPONIBILE',
        messaggioEnte: 'Guasto',
        riepilogo: { motivo: 'QUOTA_INDISPONIBILE' },
      })
    })

    it('la DICHIARAZIONE esige l utente e solo lei lo ammette (CHECK della tabella)', async () => {
      await expect(
        repo.inserisci({
          servizio: 'CODIFICHE',
          statoDa: 'SCONOSCIUTO',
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
          statoDa: 'SCONOSCIUTO',
          statoA: 'NON_DISPONIBILE',
          fonte: 'DICHIARAZIONE',
          riepilogo: { dichiarazione: true },
          dichiaratoDa: su.id,
          createdAt: istante(),
        })
        expect(e.dichiaratoDa).toBe(su.id)
      }
    })

    it('append-only anche per il sistema; l applicativo legge ma non scrive', async () => {
      const e = await repo.inserisci({
        servizio: 'DATI_REGISTRI',
        statoDa: 'SCONOSCIUTO',
        statoA: 'OPERATIVO',
        fonte: 'PASSIVO',
        riepilogo: {},
        createdAt: istante(),
      })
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
      return repo.inserisci({
        servizio,
        statoDa: 'OPERATIVO',
        statoA: 'NON_DISPONIBILE',
        fonte: 'SONDA',
        riepilogo: {},
        messaggioEnte: 'Manutenzione straordinaria',
        createdAt: istante(),
      })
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
      expect(a[0].message).toContain('Formulari')
      expect(a[0].message).toContain('Manutenzione straordinaria')
      expect(await avvisiDi(senza, ev.id)).toHaveLength(0)

      // Ripetere non duplica.
      await avvisi.avvisaNonDisponibile(ev)
      expect(await avvisiDi(con, ev.id)).toHaveLength(2)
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
