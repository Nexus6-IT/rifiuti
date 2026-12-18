import * as Sentry from '@sentry/node'
import { AvvisiEmailStatoEnteService } from './avvisi-email-stato-ente.service'
import type { AvvisiEmailStore } from './avvisi-email-stato-ente.store'
import type { EventoStatoEnte } from './eventi-stato-ente.repository'
import { ETICHETTE } from './etichette-servizi-ente'
import { SERVIZI_RENTRI } from '../../../domain/rentri/continuita/codici'

jest.mock('@sentry/node', () => ({ captureException: jest.fn() }))
const captureException = Sentry.captureException as unknown as jest.Mock

const T = '11111111-2222-4333-8444-555555555555'
const EV = 'evento-1'

function evento(extra: Partial<EventoStatoEnte> = {}): EventoStatoEnte {
  return {
    id: EV,
    servizio: 'FORMULARI',
    statoDa: 'OPERATIVO',
    statoA: 'NON_DISPONIBILE',
    fonte: 'SONDA',
    riepilogo: { motivo: 'TESTO LIBERO DEL SUPER_ADMIN' },
    messaggioEnte: 'MESSAGGIO DELL ENTE: proroga dei termini',
    dichiaratoDa: null,
    createdAt: new Date('2026-12-09T09:30:00Z'),
    ...extra,
  }
}

function costruisci(destinatari: string[] = ['a@x.it', 'b@x.it']) {
  const chiavi = new Set<string>()
  const store: jest.Mocked<AvvisiEmailStore> = {
    acquisisci: jest.fn(async (c: string) => {
      if (chiavi.has(c)) return false
      chiavi.add(c)
      return true
    }),
    rilascia: jest.fn(async (c: string) => {
      chiavi.delete(c)
    }),
  }
  const email = { sendEmail: jest.fn().mockResolvedValue(undefined) }
  const templates = {
    render: jest.fn(async (_n: string, d: Record<string, unknown>) =>
      JSON.stringify({ titolo: d.titolo, paragrafi: d.paragrafi, url: d.pannelloUrl })
    ),
  }
  const destinatariAdmin = { emailAdmin: jest.fn().mockResolvedValue(destinatari) }
  const service = new AvvisiEmailStatoEnteService(
    email as any,
    templates as any,
    store,
    destinatariAdmin as any
  )
  return { service, store, email, templates, destinatariAdmin }
}

describe('AvvisiEmailStatoEnteService', () => {
  const originale = process.env.RENTRI_AVVISI_EMAIL_ATTIVI
  beforeEach(() => {
    process.env.RENTRI_AVVISI_EMAIL_ATTIVI = 'true'
    jest.clearAllMocks()
  })
  afterAll(() => {
    if (originale === undefined) delete process.env.RENTRI_AVVISI_EMAIL_ATTIVI
    else process.env.RENTRI_AVVISI_EMAIL_ATTIVI = originale
  })

  it('flag spento (assente o diverso da true): nessuna email, nessuna chiave, nessuna lettura', async () => {
    const c = costruisci()
    for (const v of [undefined, 'false', 'TRUE', '1']) {
      if (v === undefined) delete process.env.RENTRI_AVVISI_EMAIL_ATTIVI
      else process.env.RENTRI_AVVISI_EMAIL_ATTIVI = v
      expect(await c.service.avvisaTransizione(T, evento())).toEqual({ esito: 'SPENTO' })
      expect(await c.service.promemoriaContinuita(T, 'p1', new Date())).toEqual({
        esito: 'SPENTO',
      })
    }
    expect(c.store.acquisisci).not.toHaveBeenCalled()
    expect(c.destinatariAdmin.emailAdmin).not.toHaveBeenCalled()
    expect(c.email.sendEmail).not.toHaveBeenCalled()
  })

  it('transizione diversa da NON_DISPONIBILE: niente', async () => {
    const c = costruisci()
    const r = await c.service.avvisaTransizione(T, evento({ statoA: 'OPERATIVO' }))
    expect(r).toEqual({ esito: 'SPENTO' })
    expect(c.email.sendEmail).not.toHaveBeenCalled()
  })

  it('una email a testa a ogni ADMIN, con senzaDatiNeiLog e un solo destinatario per messaggio', async () => {
    const c = costruisci()
    const r = await c.service.avvisaTransizione(T, evento())
    expect(r).toEqual({ esito: 'INVIATA', destinatari: 2, falliti: 0 })
    expect(c.destinatariAdmin.emailAdmin).toHaveBeenCalledWith(T)
    expect(c.email.sendEmail).toHaveBeenCalledTimes(2)
    expect(c.email.sendEmail.mock.calls.map(([a]) => a.to)).toEqual(['a@x.it', 'b@x.it'])
    for (const [a] of c.email.sendEmail.mock.calls) expect(a.senzaDatiNeiLog).toBe(true)
  })

  it('ripetizione dello stesso evento (anche da un altra istanza): una sola email per azienda', async () => {
    const c = costruisci()
    await c.service.avvisaTransizione(T, evento())
    const di_nuovo = await c.service.avvisaTransizione(T, evento())
    expect(di_nuovo).toEqual({ esito: 'GIA_INVIATA' })
    expect(c.email.sendEmail).toHaveBeenCalledTimes(2)
    // un altro evento, o un'altra azienda, hanno chiavi diverse
    await c.service.avvisaTransizione(T, evento({ id: 'evento-2' }))
    await c.service.avvisaTransizione('altra', evento())
    expect(c.email.sendEmail).toHaveBeenCalledTimes(6)
    expect(c.store.acquisisci.mock.calls.map(([k]) => k)).toEqual([
      `rentri:ente-email:${T}:evento-1`,
      `rentri:ente-email:${T}:evento-1`,
      `rentri:ente-email:${T}:evento-2`,
      `rentri:ente-email:altra:evento-1`,
    ])
  })

  it('promemoria: una al giorno (giorno di Roma) per periodo, chiave rentri:continuita-email', async () => {
    const c = costruisci()
    const mattina = new Date('2026-12-10T08:00:00Z')
    const sera = new Date('2026-12-10T20:00:00Z')
    const dopo = new Date('2026-12-11T08:00:00Z')
    expect((await c.service.promemoriaContinuita(T, 'p1', mattina)).esito).toBe('INVIATA')
    expect((await c.service.promemoriaContinuita(T, 'p1', sera)).esito).toBe('GIA_INVIATA')
    expect((await c.service.promemoriaContinuita(T, 'p2', sera)).esito).toBe('INVIATA')
    expect((await c.service.promemoriaContinuita(T, 'p1', dopo)).esito).toBe('INVIATA')
    expect(c.store.acquisisci.mock.calls.map(([k]) => k)).toEqual([
      `rentri:continuita-email:${T}:p1:2026-12-10`,
      `rentri:continuita-email:${T}:p1:2026-12-10`,
      `rentri:continuita-email:${T}:p2:2026-12-10`,
      `rentri:continuita-email:${T}:p1:2026-12-11`,
    ])
  })

  it('Redis giu: nessuna email, nessuna eccezione, si riprova al giro dopo', async () => {
    const c = costruisci()
    c.store.acquisisci.mockRejectedValueOnce(new Error('ECONNREFUSED'))
    expect(await c.service.avvisaTransizione(T, evento())).toEqual({
      esito: 'REDIS_NON_DISPONIBILE',
    })
    expect(c.email.sendEmail).not.toHaveBeenCalled()
    expect((await c.service.avvisaTransizione(T, evento())).esito).toBe('INVIATA')
  })

  it('SMTP parziale: gli altri ricevono, la chiave resta, il fallimento e contato', async () => {
    const c = costruisci()
    c.email.sendEmail.mockRejectedValueOnce(new Error('smtp'))
    const r = await c.service.avvisaTransizione(T, evento())
    expect(r).toEqual({ esito: 'INVIATA', destinatari: 1, falliti: 1 })
    expect(c.store.rilascia).not.toHaveBeenCalled()
  })

  it('SMTP giu per tutti: lancia e rilascia la chiave, cosi il giro dopo riprova', async () => {
    const c = costruisci()
    c.email.sendEmail.mockRejectedValue(new Error('smtp giu'))
    await expect(c.service.avvisaTransizione(T, evento())).rejects.toThrow('smtp giu')
    expect(c.store.rilascia).toHaveBeenCalledWith(`rentri:ente-email:${T}:${EV}`)
    c.email.sendEmail.mockResolvedValue(undefined)
    expect((await c.service.avvisaTransizione(T, evento())).esito).toBe('INVIATA')
  })

  it('template che non si rende: lancia e rilascia la chiave', async () => {
    const c = costruisci()
    c.templates.render.mockRejectedValueOnce(new Error('template'))
    await expect(c.service.avvisaTransizione(T, evento())).rejects.toThrow('template')
    expect(c.store.rilascia).toHaveBeenCalled()
  })

  it('lettura dei destinatari che fallisce: lancia e rilascia la chiave', async () => {
    const c = costruisci()
    c.destinatariAdmin.emailAdmin.mockRejectedValueOnce(new Error('db'))
    await expect(c.service.avvisaTransizione(T, evento())).rejects.toThrow('db')
    expect(c.store.rilascia).toHaveBeenCalled()
  })

  it('senza destinatari: nessuna email, warn e Bugsink con il solo id azienda, chiave tenuta (un solo avviso)', async () => {
    const c = costruisci([])
    const warn = jest.spyOn((c.service as any).logger, 'warn').mockImplementation()
    expect(await c.service.avvisaTransizione(T, evento())).toEqual({
      esito: 'SENZA_DESTINATARI',
    })
    expect(c.email.sendEmail).not.toHaveBeenCalled()
    expect(warn).toHaveBeenCalledTimes(1)
    expect(captureException).toHaveBeenCalledTimes(1)
    expect(captureException.mock.calls[0][1]).toEqual({
      tags: { job: 'avvisiEmailStatoEnteRentri', tenantId: T },
    })
    expect(c.store.rilascia).not.toHaveBeenCalled()
    // al giro dopo: GIA_INVIATA, nessun secondo avviso a Bugsink
    expect((await c.service.avvisaTransizione(T, evento())).esito).toBe('GIA_INVIATA')
    expect(captureException).toHaveBeenCalledTimes(1)
  })

  describe('testo delle email', () => {
    const VIETATI = [
      /termin/i,
      /proroga|prorog/i,
      /cartace/i,
      /legittim/i,
      /l[’']ente ha dichiarato/i,
      /FIR n/i,
      /numero FIR/i,
      /TESTO LIBERO/,
      /MESSAGGIO DELL ENTE/,
      /srl|s\.r\.l|spa\b/i,
      /Azienda Prova/,
    ]

    function tutto(c: ReturnType<typeof costruisci>): string {
      return c.email.sendEmail.mock.calls
        .map(([a]) => `${a.subject}\n${a.html}\n${a.text}`)
        .join('\n---\n')
    }

    it.each(SERVIZI_RENTRI)('transizione %s: servizio ed effetto, nessun dato vietato', async s => {
      const c = costruisci(['a@x.it'])
      await c.service.avvisaTransizione(T, evento({ servizio: s }))
      const [a] = c.email.sendEmail.mock.calls[0]
      expect(a.subject).toBe('[WasteFlow] Servizio RENTRI non disponibile')
      expect(a.text).toContain(`«${ETICHETTE[s]}»`)
      expect(a.text).toContain('Secondo le verifiche di WasteFlow')
      expect(a.text).toContain('09/12 alle 10:30')
      expect(a.text).toContain('/rentri/continuita')
      for (const re of VIETATI) expect(tutto(c)).not.toMatch(re)
    })

    it('fonte DICHIARAZIONE o PASSIVO: stesso testo, mai il motivo libero ne il messaggio dell ente', async () => {
      for (const fonte of ['DICHIARAZIONE', 'PASSIVO'] as const) {
        const c = costruisci(['a@x.it'])
        await c.service.avvisaTransizione(T, evento({ fonte, dichiaratoDa: 'u1' }))
        for (const re of VIETATI) expect(tutto(c)).not.toMatch(re)
      }
    })

    it('oggetto senza il nome dell azienda e promemoria senza frasi su termini o cartaceo', async () => {
      const c = costruisci(['a@x.it'])
      await c.service.promemoriaContinuita(T, 'p1', new Date('2026-12-10T08:00:00Z'))
      const [a] = c.email.sendEmail.mock.calls[0]
      expect(a.subject).toBe('[WasteFlow] Continuità RENTRI ancora attiva')
      expect(a.text).toContain('secondo le verifiche di WasteFlow')
      for (const re of VIETATI) expect(tutto(c)).not.toMatch(re)
    })
  })
})
