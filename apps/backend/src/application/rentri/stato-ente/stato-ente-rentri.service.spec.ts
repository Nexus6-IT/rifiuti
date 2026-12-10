import type { ServizioRentri, StatoEnte } from '../../../domain/rentri/continuita/codici'
import type { FinestraEsiti } from '../../../domain/rentri/continuita/valuta-stato-ente'
import type { EsitoStatus } from '../../../infrastructure/rentri/rentri-status.client'
import type { EventoStatoEnte, NuovoEventoStatoEnte } from './eventi-stato-ente.repository'
import { SONDA_VUOTA, type SondaDaRegistrare, type SondaLetta } from './stato-ente.redis'
import { StatoEnteRentriService } from './stato-ente-rentri.service'

const T0 = new Date('2026-12-09T10:00:00Z')
const vuota = (): FinestraEsiti => ({
  totale: 0,
  ok: 0,
  lenti: 0,
  indisponibili: 0,
  aziendeConIndisponibili: 0,
  okConsecutivi: 0,
  ultimoIndisponibileIl: null,
})

/** Mondo in memoria: rilevatore K4, Redis della sonda, storico, avvisi e client di `/status`. */
function mondo() {
  const stati = new Map<ServizioRentri, { stato: StatoEnte; dal: Date | null }>()
  const finestre = new Map<ServizioRentri, FinestraEsiti>()
  const sonde = new Map<ServizioRentri, SondaLetta>()
  const eventi: EventoStatoEnte[] = []
  const locks = new Set<string>()
  const w = {
    scriviStatoRifiuta: false,
    finestraRifiuta: false,
    lockRifiutato: false,
    statoIllegibile: false,
    insertDuplicato: false,
  }
  let esitoStatus: EsitoStatus = {
    tipo: 'RISPOSTA',
    status: 200,
    durataMs: 5,
    stato: 'Ok',
    warnings: [],
    planned: [],
  }

  const disponibilita: any = {
    finestra: jest.fn(async (s: ServizioRentri) => {
      if (w.finestraRifiuta) throw new Error('Redis non risponde')
      return finestre.get(s) ?? vuota()
    }),
    leggiStato: jest.fn(
      async (s: ServizioRentri) => stati.get(s) ?? { stato: 'SCONOSCIUTO', dal: null }
    ),
    scriviStato: jest.fn(async (s: ServizioRentri, stato: StatoEnte, da: Date, _p?: StatoEnte) => {
      if (w.scriviStatoRifiuta) throw new Error('timeout')
      stati.set(s, { stato, dal: da })
    }),
  }
  const redis: any = {
    leggiStatoGrezzo: jest.fn(async (s: ServizioRentri) => {
      if (w.statoIllegibile) throw new Error('Redis non risponde')
      const x = stati.get(s)
      return x && x.dal ? { stato: x.stato, dal: x.dal } : null
    }),
    acquisisciLock: jest.fn(async (g: string) => {
      if (w.lockRifiutato || locks.has(g)) return null
      locks.add(g)
      return 'tok'
    }),
    rilasciaLock: jest.fn(async (g: string) => void locks.delete(g)),
    leggiSonda: jest.fn(async (s: ServizioRentri) => sonde.get(s) ?? { ...SONDA_VUOTA }),
    registraSonda: jest.fn(async (s: ServizioRentri, d: SondaDaRegistrare) => {
      const a = sonde.get(s) ?? { ...SONDA_VUOTA }
      sonde.set(s, {
        ...a,
        fallitiConsecutivi: d.esito === 'FALLITA' ? a.fallitiConsecutivi + 1 : 0,
        okConsecutivi: d.esito === 'OK' ? a.okConsecutivi + 1 : 0,
        warning: d.esito === 'LENTA',
        ultimaValidaMs: d.esito === 'NON_VALUTABILE' ? a.ultimaValidaMs : d.ora,
        ultimoEsito: d.esito,
        ultimoEsitoMs: d.ora,
        warnings: d.warnings,
        planned: d.planned,
      })
    }),
  }
  const repo: any = {
    ultimiEventi: jest.fn(async (servizio: ServizioRentri | undefined, limite: number) =>
      [...eventi]
        .filter(e => !servizio || e.servizio === servizio)
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
        .slice(0, limite)
    ),
    ultimoPerServizio: jest.fn(
      async (s: ServizioRentri) => [...eventi].reverse().find(e => e.servizio === s) ?? null
    ),
    ultimiPerServizio: jest.fn(async () => {
      const mappa = new Map<ServizioRentri, EventoStatoEnte>()
      for (const e of eventi) mappa.set(e.servizio, e)
      return mappa
    }),
    inserisci: jest.fn(async (n: NuovoEventoStatoEnte) => {
      const ultimoStato = [...eventi].reverse().find(x => x.servizio === n.servizio)?.statoA
      if (w.insertDuplicato || (ultimoStato ?? 'SCONOSCIUTO') !== n.statoDa) return null
      const e: EventoStatoEnte = {
        id: `ev-${eventi.length + 1}`,
        messaggioEnte: null,
        dichiaratoDa: null,
        ...n,
      } as EventoStatoEnte
      eventi.push(e)
      return e
    }),
  }
  const avvisi: any = {
    avvisaNonDisponibile: jest.fn(async () => ({ aziende: 1, avvisiCreati: 1 })),
    promemoriaContinuita: jest.fn(async () => ({ aziende: 0, avvisiCreati: 0 })),
  }
  const status: any = { leggi: jest.fn(async () => esitoStatus) }
  const svc = new StatoEnteRentriService(disponibilita, redis, repo, avvisi, status)
  let ora = T0
  svc.orologio = () => ora
  return {
    svc,
    stati,
    finestre,
    sonde,
    eventi,
    w,
    disponibilita,
    redis,
    repo,
    avvisi,
    status,
    avanza: (ms: number) => (ora = new Date(ora.getTime() + ms)),
    imposta: (e: EsitoStatus) => (esitoStatus = e),
  }
}

const KO: EsitoStatus = {
  tipo: 'RISPOSTA',
  status: 503,
  durataMs: 5,
  stato: null,
  warnings: [],
  planned: [],
}
const OK: EsitoStatus = {
  tipo: 'RISPOSTA',
  status: 200,
  durataMs: 5,
  stato: 'Ok',
  warnings: [],
  planned: [],
}

describe('StatoEnteRentriService', () => {
  const env = { ...process.env }
  afterEach(() => {
    process.env = { ...env }
  })

  describe('sonda', () => {
    it('spenta di default: nessuna chiamata all ente', async () => {
      delete process.env.RENTRI_SONDA_ENTE_ATTIVA
      const m = mondo()
      expect(await m.svc.eseguiSonda()).toBeNull()
      expect(m.status.leggi).not.toHaveBeenCalled()
      expect(m.redis.acquisisciLock).not.toHaveBeenCalled()
    })

    it('con RENTRI_SONDA_ENTE_ATTIVA=false resta spenta', async () => {
      process.env.RENTRI_SONDA_ENTE_ATTIVA = 'false'
      const m = mondo()
      expect(await m.svc.eseguiSonda()).toBeNull()
      expect(m.status.leggi).not.toHaveBeenCalled()
    })

    it('accesa: una chiamata per servizio e un lock', async () => {
      process.env.RENTRI_SONDA_ENTE_ATTIVA = 'true'
      const m = mondo()
      expect(await m.svc.eseguiSonda()).toEqual({ sondati: 6, errori: 0 })
      expect(m.status.leggi).toHaveBeenCalledTimes(6)
      expect(m.redis.rilasciaLock).toHaveBeenCalledWith('sonda', 'tok')
    })

    it('seconda istanza con il lock gia preso: nessuna chiamata', async () => {
      process.env.RENTRI_SONDA_ENTE_ATTIVA = 'true'
      const m = mondo()
      m.w.lockRifiutato = true
      expect(await m.svc.eseguiSonda()).toBeNull()
      expect(m.status.leggi).not.toHaveBeenCalled()
    })
  })

  describe('valutazione', () => {
    beforeEach(() => {
      process.env.RENTRI_SONDA_ENTE_ATTIVA = 'true'
    })

    async function giro(m: ReturnType<typeof mondo>, e: EsitoStatus) {
      m.imposta(e)
      await m.svc.eseguiSonda()
      m.avanza(30_000)
      const r = await m.svc.valuta()
      m.avanza(90_000)
      return r
    }

    it('due sonde fallite su formulari -> NON_DISPONIBILE, un evento SONDA, un avviso', async () => {
      const m = mondo()
      // Prima un esito buono: SCONOSCIUTO -> OPERATIVO.
      await giro(m, OK)
      expect(m.eventi.map(e => [e.servizio, e.statoA])).toContainEqual(['FORMULARI', 'OPERATIVO'])
      const base = m.eventi.length
      await giro(m, KO)
      expect(m.eventi.slice(base)).toHaveLength(0)
      await giro(m, KO)
      const giu = m.eventi.filter(e => e.statoA === 'NON_DISPONIBILE')
      expect(giu).toHaveLength(6)
      expect(giu[0]).toMatchObject({ fonte: 'SONDA', statoDa: 'OPERATIVO' })
      expect(JSON.stringify(giu[0].riepilogo)).not.toMatch(/tenant|azienda-/i)
      expect(m.avvisi.avvisaNonDisponibile).toHaveBeenCalledTimes(6)
      // Il giro dopo non ripete nulla.
      await giro(m, KO)
      expect(m.eventi.filter(e => e.statoA === 'NON_DISPONIBILE')).toHaveLength(6)
    })

    it('/status 403: stato SCONOSCIUTO, nessun errore, nessun evento', async () => {
      const m = mondo()
      for (let i = 0; i < 4; i++) {
        await giro(m, { ...KO, status: 403 })
      }
      expect(m.eventi).toHaveLength(0)
      expect(m.disponibilita.scriviStato).not.toHaveBeenCalled()
      expect((await m.svc.leggi()).servizi.every(s => s.stato === 'SCONOSCIUTO')).toBe(true)
    })

    it('403 dopo un periodo OPERATIVO non genera transizioni spurie', async () => {
      const m = mondo()
      await giro(m, OK)
      const base = m.eventi.length
      await giro(m, { ...KO, status: 401 })
      await giro(m, { ...KO, status: 401 })
      expect(m.eventi.slice(base)).toHaveLength(0)
    })

    it('Warning -> LENTO senza avviso di continuita', async () => {
      const m = mondo()
      await giro(m, OK)
      const base = m.eventi.length
      await giro(m, { ...OK, stato: 'Warning', warnings: ['Rallentamenti'] } as EsitoStatus)
      const e = m.eventi.slice(base).find(x => x.servizio === 'FORMULARI')
      expect(e).toMatchObject({ statoA: 'LENTO', fonte: 'SONDA', messaggioEnte: 'Rallentamenti' })
      expect(m.avvisi.avvisaNonDisponibile).not.toHaveBeenCalled()
    })

    it('LENTO per Warning della sonda -> OPERATIVO con la sola sonda, senza traffico: evento SONDA', async () => {
      const m = mondo()
      await giro(m, OK)
      await giro(m, { ...OK, stato: 'Warning', warnings: ['Rallentamenti'] } as EsitoStatus)
      expect(m.eventi.filter(e => e.statoA === 'LENTO')).toHaveLength(6)
      const base = m.eventi.length
      for (let i = 0; i < 6; i++) await giro(m, OK)
      const rientri = m.eventi.slice(base).filter(e => e.statoA === 'OPERATIVO')
      expect(rientri).toHaveLength(6)
      expect(rientri[0]).toMatchObject({ statoDa: 'LENTO', fonte: 'SONDA' })
      expect(rientri[0].riepilogo).toMatchObject({ motivo: 'RIENTRO_LENTO_SONDA' })
    })

    it('Planned: la manutenzione e visibile in lettura, nessuna transizione', async () => {
      const m = mondo()
      await giro(m, { ...OK, stato: 'Planned', planned: ['Sabato 20-22'] } as EsitoStatus)
      const v = await m.svc.leggi()
      expect(v.servizi[0].manutenzioni).toEqual(['Sabato 20-22'])
      expect(v.continuitaConsigliata).toBe(false)
    })

    it('guasto tolto: IN_RIPRESA e poi OPERATIVO dopo il rientro (orologio finto)', async () => {
      const m = mondo()
      await giro(m, OK)
      await giro(m, KO)
      await giro(m, KO)
      expect(m.stati.get('FORMULARI')?.stato).toBe('NON_DISPONIBILE')
      await giro(m, OK)
      await giro(m, OK)
      expect(m.stati.get('FORMULARI')?.stato).toBe('IN_RIPRESA')
      m.avanza(700_000)
      await giro(m, OK)
      expect(m.stati.get('FORMULARI')?.stato).toBe('OPERATIVO')
      expect(m.eventi.filter(e => e.servizio === 'FORMULARI').map(e => e.statoA)).toEqual([
        'OPERATIVO',
        'NON_DISPONIBILE',
        'IN_RIPRESA',
        'OPERATIVO',
      ])
    })

    it('ogni transizione scrive lo stato con il precedente (per K7)', async () => {
      const m = mondo()
      await giro(m, OK)
      await giro(m, KO)
      await giro(m, KO)
      await giro(m, OK)
      await giro(m, OK)
      m.avanza(700_000)
      await giro(m, OK)
      const chiamate = m.disponibilita.scriviStato.mock.calls
        .filter((c: any[]) => c[0] === 'FORMULARI')
        .map((c: any[]) => [c[1], c[3]])
      expect(chiamate).toEqual([
        ['OPERATIVO', 'SCONOSCIUTO'],
        ['NON_DISPONIBILE', 'OPERATIVO'],
        ['IN_RIPRESA', 'NON_DISPONIBILE'],
        ['OPERATIVO', 'IN_RIPRESA'],
      ])
    })

    it('scriviStato rifiuta: nessuna transizione registrata, nessun avviso; il giro dopo riesce', async () => {
      const m = mondo()
      await giro(m, OK)
      const base = m.eventi.length
      await giro(m, KO)
      m.w.scriviStatoRifiuta = true
      const r = await giro(m, KO)
      expect(r?.saltati).toBe(6)
      expect(m.eventi.slice(base)).toHaveLength(0)
      expect(m.avvisi.avvisaNonDisponibile).not.toHaveBeenCalled()
      m.w.scriviStatoRifiuta = false
      await giro(m, KO)
      expect(m.eventi.filter(e => e.statoA === 'NON_DISPONIBILE')).toHaveLength(6)
    })

    it('finestra rifiuta: il servizio si salta, nessun evento', async () => {
      const m = mondo()
      m.w.finestraRifiuta = true
      const r = await giro(m, OK)
      expect(r).toMatchObject({ valutati: 0, saltati: 6 })
      expect(m.eventi).toHaveLength(0)
    })

    it('lock gia preso da un altro: nessuna valutazione', async () => {
      const m = mondo()
      m.w.lockRifiutato = true
      expect(await m.svc.valuta()).toBeNull()
      expect(m.repo.inserisci).not.toHaveBeenCalled()
    })

    it('riconciliazione: stato in Redis senza evento (scrittura in ritardo) -> evento registrato', async () => {
      const m = mondo()
      m.stati.set('CODIFICHE', { stato: 'NON_DISPONIBILE', dal: new Date(T0.getTime() - 1000) })
      await m.svc.valuta()
      const e = m.eventi.find(x => x.servizio === 'CODIFICHE')
      expect(e).toMatchObject({
        statoDa: 'SCONOSCIUTO',
        statoA: 'NON_DISPONIBILE',
        fonte: 'PASSIVO',
      })
      expect(e?.riepilogo).toMatchObject({ riconciliato: true })
      expect(m.avvisi.avvisaNonDisponibile).toHaveBeenCalledTimes(1)
    })

    it('Redis svuotato: vale lo storico e Redis si ripristina (senza nuovi eventi)', async () => {
      const m = mondo()
      m.eventi.push({
        id: 'ev-0',
        servizio: 'FORMULARI',
        statoDa: 'OPERATIVO',
        statoA: 'NON_DISPONIBILE',
        fonte: 'PASSIVO',
        riepilogo: {},
        messaggioEnte: null,
        dichiaratoDa: null,
        createdAt: new Date(T0.getTime() - 60_000),
      })
      await m.svc.valuta()
      expect(m.stati.get('FORMULARI')?.stato).toBe('NON_DISPONIBILE')
    })

    it('disservizio dichiarato: la valutazione automatica non lo scioglie', async () => {
      const m = mondo()
      m.eventi.push({
        id: 'ev-d',
        servizio: 'FORMULARI',
        statoDa: 'OPERATIVO',
        statoA: 'NON_DISPONIBILE',
        fonte: 'DICHIARAZIONE',
        riepilogo: {},
        messaggioEnte: null,
        dichiaratoDa: 'u1',
        createdAt: T0,
      })
      m.stati.set('FORMULARI', { stato: 'NON_DISPONIBILE', dal: T0 })
      m.finestre.set('FORMULARI', { ...vuota(), totale: 10, ok: 10, okConsecutivi: 10 })
      await m.svc.valuta()
      expect(m.stati.get('FORMULARI')?.stato).toBe('NON_DISPONIBILE')
      expect(m.eventi.filter(e => e.servizio === 'FORMULARI')).toHaveLength(1)
    })

    it('avvisi non consegnati si ripetono al giro dopo', async () => {
      const m = mondo()
      m.stati.set('CODIFICHE', { stato: 'NON_DISPONIBILE', dal: new Date(T0.getTime() - 1000) })
      m.avvisi.avvisaNonDisponibile.mockRejectedValueOnce(new Error('una azienda in errore'))
      await m.svc.valuta()
      await m.svc.valuta()
      expect(m.avvisi.avvisaNonDisponibile).toHaveBeenCalledTimes(2)
      await m.svc.valuta()
      expect(m.avvisi.avvisaNonDisponibile).toHaveBeenCalledTimes(2)
    })

    it('promemoria a 24 h solo con formulari e ca-rentri operativi', async () => {
      const m = mondo()
      await m.svc.valuta()
      expect(m.avvisi.promemoriaContinuita).not.toHaveBeenCalled()
      m.stati.set('FORMULARI', { stato: 'OPERATIVO', dal: T0 })
      m.stati.set('CA_RENTRI', { stato: 'OPERATIVO', dal: T0 })
      m.eventi.push(
        ...(['FORMULARI', 'CA_RENTRI'] as const).map(
          (servizio, i): EventoStatoEnte => ({
            id: `e${i}`,
            servizio,
            statoDa: 'SCONOSCIUTO',
            statoA: 'OPERATIVO',
            fonte: 'PASSIVO',
            riepilogo: {},
            messaggioEnte: null,
            dichiaratoDa: null,
            createdAt: T0,
          })
        )
      )
      await m.svc.valuta()
      expect(m.avvisi.promemoriaContinuita).toHaveBeenCalledTimes(1)
    })
  })

  describe('Redis e storico (B1)', () => {
    const evento = (
      servizio: ServizioRentri,
      statoA: StatoEnte,
      createdAt: Date,
      extra = {}
    ): EventoStatoEnte => ({
      id: `ev-${servizio}-${statoA}`,
      servizio,
      statoDa: 'OPERATIVO',
      statoA,
      fonte: 'PASSIVO',
      riepilogo: {},
      messaggioEnte: null,
      dichiaratoDa: null,
      createdAt,
      ...extra,
    })

    it('Redis PIU VECCHIO dello storico (snapshot): nessun evento e nessun avviso su piu giri, Redis riallineato', async () => {
      const m = mondo()
      const t5 = new Date(T0.getTime() - 60_000)
      m.eventi.push(evento('FORMULARI', 'OPERATIVO', t5))
      m.stati.set('FORMULARI', {
        stato: 'NON_DISPONIBILE',
        dal: new Date(T0.getTime() - 3_600_000),
      })
      for (let i = 0; i < 3; i++) {
        await m.svc.valuta()
        m.avanza(60_000)
      }
      expect(m.eventi.filter(e => e.servizio === 'FORMULARI')).toHaveLength(1)
      expect(m.avvisi.avvisaNonDisponibile).not.toHaveBeenCalled()
      expect(m.stati.get('FORMULARI')).toMatchObject({ stato: 'OPERATIVO', dal: t5 })
    })

    it('Redis piu NUOVO dello storico con stato diverso: evento ricostruito, dichiarato incerto', async () => {
      const m = mondo()
      m.eventi.push(evento('FORMULARI', 'OPERATIVO', new Date(T0.getTime() - 120_000)))
      m.stati.set('FORMULARI', { stato: 'NON_DISPONIBILE', dal: new Date(T0.getTime() - 60_000) })
      await m.svc.valuta()
      const nuovi = m.eventi.filter(e => e.servizio === 'FORMULARI')
      expect(nuovi).toHaveLength(2)
      expect(nuovi[1]).toMatchObject({
        statoA: 'NON_DISPONIBILE',
        riepilogo: { riconciliato: true, fonteIncerta: true },
      })
      // La transizione piu nuova di Redis non e mai sovrascritta.
      expect(m.stati.get('FORMULARI')?.stato).toBe('NON_DISPONIBILE')
    })

    it('Redis illeggibile (errore, non «nessuno stato»): il servizio si salta, nessuna scrittura', async () => {
      const m = mondo()
      m.eventi.push(evento('FORMULARI', 'OPERATIVO', new Date(T0.getTime() - 60_000)))
      m.w.statoIllegibile = true
      const r = await m.svc.valuta()
      expect(r).toMatchObject({ valutati: 0, saltati: 6 })
      expect(m.disponibilita.scriviStato).not.toHaveBeenCalled()
      expect(m.repo.inserisci).not.toHaveBeenCalled()
    })
  })

  describe('scadenza del passivo senza sonda (I1)', () => {
    const giu = (
      m: ReturnType<typeof mondo>,
      fonte: 'PASSIVO' | 'SONDA' | 'DICHIARAZIONE' = 'PASSIVO'
    ) => {
      m.eventi.push({
        id: 'ev-giu',
        servizio: 'FORMULARI',
        statoDa: 'OPERATIVO',
        statoA: 'NON_DISPONIBILE',
        fonte,
        riepilogo: {},
        messaggioEnte: null,
        dichiaratoDa: fonte === 'DICHIARAZIONE' ? 'u' : null,
        createdAt: T0,
      })
      m.stati.set('FORMULARI', { stato: 'NON_DISPONIBILE', dal: T0 })
    }
    beforeEach(() => {
      delete process.env.RENTRI_SONDA_ENTE_ATTIVA
    })

    it('prima di 15 minuti resta NON_DISPONIBILE; dopo 15 minuti senza fallimenti torna SCONOSCIUTO con un evento', async () => {
      const m = mondo()
      giu(m)
      m.avanza(14 * 60_000)
      await m.svc.valuta()
      expect(m.stati.get('FORMULARI')?.stato).toBe('NON_DISPONIBILE')
      m.avanza(2 * 60_000)
      await m.svc.valuta()
      expect(m.stati.get('FORMULARI')?.stato).toBe('SCONOSCIUTO')
      const e = m.eventi.at(-1)
      expect(e).toMatchObject({
        servizio: 'FORMULARI',
        statoDa: 'NON_DISPONIBILE',
        statoA: 'SCONOSCIUTO',
        riepilogo: { motivo: 'NESSUNA_EVIDENZA_RECENTE' },
      })
      expect(m.disponibilita.scriviStato).toHaveBeenCalledWith(
        'FORMULARI',
        'SCONOSCIUTO',
        expect.any(Date),
        'NON_DISPONIBILE'
      )
      // Nessun avviso di «non disponibile» per la scadenza.
      expect(m.avvisi.avvisaNonDisponibile).not.toHaveBeenCalledTimes(2)
    })

    it('con un fallimento recente nella finestra resta NON_DISPONIBILE', async () => {
      const m = mondo()
      giu(m)
      m.avanza(20 * 60_000)
      m.finestre.set('FORMULARI', {
        ...vuota(),
        totale: 2,
        indisponibili: 2,
        ultimoIndisponibileIl: new Date(T0.getTime() + 19 * 60_000),
      })
      await m.svc.valuta()
      expect(m.stati.get('FORMULARI')?.stato).toBe('NON_DISPONIBILE')
    })

    it('un disservizio dichiarato non scade', async () => {
      const m = mondo()
      giu(m, 'DICHIARAZIONE')
      m.avanza(3_600_000)
      await m.svc.valuta()
      expect(m.stati.get('FORMULARI')?.stato).toBe('NON_DISPONIBILE')
    })

    it('con la sonda attiva vale la valutazione normale (nessuna scadenza)', async () => {
      process.env.RENTRI_SONDA_ENTE_ATTIVA = 'true'
      const m = mondo()
      giu(m, 'SONDA')
      m.avanza(20 * 60_000)
      m.sonde.set('FORMULARI', {
        ...SONDA_VUOTA,
        fallitiConsecutivi: 3,
        ultimaValidaMs: m.svc.orologio().getTime(),
      })
      await m.svc.valuta()
      expect(m.stati.get('FORMULARI')?.stato).toBe('NON_DISPONIBILE')
    })
  })

  describe('avvisi ricavati dallo storico (I3, I2)', () => {
    it('una nuova istanza (nessuna memoria) riavvisa le aziende mancanti dell evento recente', async () => {
      const m = mondo()
      m.eventi.push({
        id: 'ev-r',
        servizio: 'FORMULARI',
        statoDa: 'OPERATIVO',
        statoA: 'NON_DISPONIBILE',
        fonte: 'SONDA',
        riepilogo: {},
        messaggioEnte: null,
        dichiaratoDa: null,
        createdAt: new Date(T0.getTime() - 600_000),
      })
      m.stati.set('FORMULARI', { stato: 'NON_DISPONIBILE', dal: new Date(T0.getTime() - 600_000) })
      await m.svc.valuta()
      expect(m.avvisi.avvisaNonDisponibile).toHaveBeenCalledTimes(1)
      expect(m.avvisi.avvisaNonDisponibile.mock.calls[0][0].id).toBe('ev-r')
      // Dopo un esito buono, non si ripete ad ogni giro.
      m.avanza(60_000)
      await m.svc.valuta()
      expect(m.avvisi.avvisaNonDisponibile).toHaveBeenCalledTimes(1)
    })

    it('evento piu vecchio di 24 h: nessun avviso', async () => {
      const m = mondo()
      const vecchio = new Date(T0.getTime() - 25 * 3_600_000)
      m.eventi.push({
        id: 'ev-v',
        servizio: 'FORMULARI',
        statoDa: 'OPERATIVO',
        statoA: 'NON_DISPONIBILE',
        fonte: 'SONDA',
        riepilogo: {},
        messaggioEnte: null,
        dichiaratoDa: null,
        createdAt: vecchio,
      })
      m.stati.set('FORMULARI', { stato: 'NON_DISPONIBILE', dal: vecchio })
      await m.svc.valuta()
      expect(m.avvisi.avvisaNonDisponibile).not.toHaveBeenCalled()
    })

    it('transizione gia scritta da un altra istanza (insert guardato): nessun doppione e nessun avviso', async () => {
      process.env.RENTRI_SONDA_ENTE_ATTIVA = 'true'
      const m = mondo()
      m.stati.set('FORMULARI', { stato: 'OPERATIVO', dal: new Date(T0.getTime() - 1_000_000) })
      m.eventi.push({
        id: 'ev-o',
        servizio: 'FORMULARI',
        statoDa: 'SCONOSCIUTO',
        statoA: 'OPERATIVO',
        fonte: 'PASSIVO',
        riepilogo: {},
        messaggioEnte: null,
        dichiaratoDa: null,
        createdAt: new Date(T0.getTime() - 1_000_000),
      })
      m.sonde.set('FORMULARI', {
        ...SONDA_VUOTA,
        fallitiConsecutivi: 3,
        ultimaValidaMs: T0.getTime(),
      })
      m.w.insertDuplicato = true
      await m.svc.valuta()
      expect(m.eventi.filter(e => e.servizio === 'FORMULARI')).toHaveLength(1)
      expect(m.avvisi.avvisaNonDisponibile).not.toHaveBeenCalled()
    })
  })

  describe('leggi', () => {
    it('continuita consigliata solo per formulari e ca-rentri giu', async () => {
      const m = mondo()
      m.stati.set('ANAGRAFICHE', { stato: 'NON_DISPONIBILE', dal: T0 })
      expect((await m.svc.leggi()).continuitaConsigliata).toBe(false)
      m.stati.set('CA_RENTRI', { stato: 'NON_DISPONIBILE', dal: T0 })
      const v = await m.svc.leggi()
      expect(v.continuitaConsigliata).toBe(true)
      expect(v.servizi.find(s => s.servizio === 'CA_RENTRI')?.continuitaConsigliata).toBe(true)
    })

    describe('lettura degli ultimi eventi con una sola query (H3)', () => {
      it('chiama ultimiPerServizio una volta e mai ultimoPerServizio', async () => {
        const m = mondo()
        await m.svc.leggi()
        expect(m.repo.ultimiPerServizio).toHaveBeenCalledTimes(1)
        expect(m.repo.ultimoPerServizio).not.toHaveBeenCalled()
      })

      it('con la query che rifiuta la vista si costruisce senza fonte e il logger riceve un warn', async () => {
        const m = mondo()
        m.repo.ultimiPerServizio.mockRejectedValueOnce(new Error('db giu'))
        const warn = jest.spyOn((m.svc as any).logger, 'warn').mockImplementation(() => undefined)
        const v = await m.svc.leggi()
        expect(v.servizi.length).toBeGreaterThan(0)
        expect(v.servizi.every(s => s.fonte === null)).toBe(true)
        expect(warn).toHaveBeenCalledTimes(1)
        expect(String(warn.mock.calls[0][0])).toContain('db giu')
        expect(m.repo.ultimoPerServizio).not.toHaveBeenCalled()
      })
    })

    describe('fonte dell ultimo evento', () => {
      const ev = (servizio: ServizioRentri, fonte: any, riepilogo = {}): EventoStatoEnte => ({
        id: `e-${servizio}-${fonte}`,
        servizio,
        statoDa: 'OPERATIVO',
        statoA: 'NON_DISPONIBILE',
        fonte,
        riepilogo,
        messaggioEnte: null,
        dichiaratoDa: null,
        createdAt: T0,
      })
      it('una dichiarazione con motivo uguale al codice di scadenza resta DICHIARAZIONE (m3)', async () => {
        const m = mondo()
        m.eventi.push(ev('FORMULARI', 'DICHIARAZIONE', { motivo: 'NESSUNA_EVIDENZA_RECENTE' }))
        const v = await m.svc.leggi()
        expect(v.servizi.find(x => x.servizio === 'FORMULARI')?.fonte).toBe('DICHIARAZIONE')
      })

      it('PASSIVO, SONDA, DICHIARAZIONE e SCADENZA (motivo NESSUNA_EVIDENZA_RECENTE); null senza eventi', async () => {
        const m = mondo()
        m.eventi.push(
          ev('FORMULARI', 'PASSIVO'),
          ev('CA_RENTRI', 'SONDA'),
          ev('CODIFICHE', 'DICHIARAZIONE', { motivo: 'x' }),
          ev('ANAGRAFICHE', 'PASSIVO', { motivo: 'NESSUNA_EVIDENZA_RECENTE' })
        )
        const v = await m.svc.leggi()
        const f = (s: string) => v.servizi.find(x => x.servizio === s)?.fonte
        expect(f('FORMULARI')).toBe('PASSIVO')
        expect(f('CA_RENTRI')).toBe('SONDA')
        expect(f('CODIFICHE')).toBe('DICHIARAZIONE')
        expect(f('ANAGRAFICHE')).toBe('SCADENZA')
        expect(f('DATI_REGISTRI')).toBeNull()
      })
    })

    describe('storico', () => {
      it('ultime transizioni in ordine decrescente, senza id di utente ne di azienda, con limite di default 50 e tetto 200', async () => {
        const m = mondo()
        for (let i = 0; i < 3; i++) {
          m.eventi.push({
            id: `s${i}`,
            servizio: 'FORMULARI',
            statoDa: 'OPERATIVO',
            statoA: 'NON_DISPONIBILE',
            fonte: i === 2 ? 'DICHIARAZIONE' : 'SONDA',
            riepilogo:
              i === 2
                ? { dichiarazione: true, motivo: 'Avviso ufficiale' }
                : { motivo: 'SONDE_FALLITE' },
            messaggioEnte: i === 0 ? 'Guasto' : null,
            dichiaratoDa: i === 2 ? 'utente-segreto' : null,
            createdAt: new Date(T0.getTime() + i * 1000),
          })
        }
        const r = await m.svc.storico({})
        expect(r.map(x => x.id)).toEqual(['s2', 's1', 's0'])
        expect(r[0]).toEqual({
          id: 's2',
          servizio: 'FORMULARI',
          da: 'OPERATIVO',
          a: 'NON_DISPONIBILE',
          quando: new Date(T0.getTime() + 2000).toISOString(),
          fonte: 'DICHIARAZIONE',
          motivo: 'Avviso ufficiale',
          messaggioEnte: null,
        })
        expect(JSON.stringify(r)).not.toContain('utente-segreto')
        expect(r[2]).toMatchObject({
          fonte: 'SONDA',
          motivo: 'SONDE_FALLITE',
          messaggioEnte: 'Guasto',
        })
        expect(m.repo.ultimiEventi).toHaveBeenLastCalledWith(undefined, 50)
        await m.svc.storico({ servizio: 'CODIFICHE', limite: 9999 })
        expect(m.repo.ultimiEventi).toHaveBeenLastCalledWith('CODIFICHE', 200)
        await m.svc.storico({ limite: 0 })
        expect(m.repo.ultimiEventi).toHaveBeenLastCalledWith(undefined, 1)
      })
    })
  })
})
