/**
 * Riepilogo email giornaliero della conservazione (G1): orchestrazione (conteggi -> destinatari -> chiave del
 * giorno -> invio) con lettura dei conteggi e store finti, e rendering REALE del template. I predicati SQL stanno
 * nella spec Postgres, la chiave su Redis nella spec Redis.
 */
import { Logger } from '@nestjs/common'
import { Test } from '@nestjs/testing'
import { LoggerService } from '../../core/logger/logger.service'
import { segnalaErroreJob } from '../../core/monitoring/segnala-errore-job'
import { DestinatariAdminAziendaService } from '../notifications/destinatari-admin-azienda'
import { PrismaService } from '../../infrastructure/persistence/prisma.service'
import { EmailService } from '../../infrastructure/email/email.service'
import { TemplateService } from '../../infrastructure/email/template.service'
import {
  RIEPILOGO_CONSERVAZIONE_STORE,
  RiepilogoEmailConservazioneService,
  type ConteggiRiepilogo,
  type RiepilogoGiornalieroStore,
} from './riepilogo-email-conservazione.service'

jest.mock('../../core/monitoring/segnala-errore-job', () => ({ segnalaErroreJob: jest.fn() }))

const logger = {
  setContext: jest.fn(),
  info: jest.fn(),
  warn: jest.fn(),
  error: jest.fn(),
  debug: jest.fn(),
} as unknown as LoggerService

class StoreInMemoria implements RiepilogoGiornalieroStore {
  guasto = false
  readonly chiavi = new Set<string>()
  acquisisci(tenantId: string, giorno: string): Promise<boolean> {
    if (this.guasto) return Promise.reject(new Error('redis giu'))
    const k = `${tenantId}:${giorno}`
    if (this.chiavi.has(k)) return Promise.resolve(false)
    this.chiavi.add(k)
    return Promise.resolve(true)
  }
  rilascia(tenantId: string, giorno: string): Promise<void> {
    this.chiavi.delete(`${tenantId}:${giorno}`)
    return Promise.resolve()
  }
}

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i
const ZERO: ConteggiRiepilogo = {
  pacchettiInErrore: 0,
  pacchettiRifiutati: 0,
  registriInScadenza: 0,
}
const T = '11111111-2222-4333-8444-555555555555'
const LUNEDI = new Date('2026-12-07T06:00:00.000Z')
const MARTEDI = new Date('2026-12-08T06:00:00.000Z')

describe('RiepilogoEmailConservazioneService', () => {
  const urlOriginale = process.env.PUBLIC_URL
  let service: RiepilogoEmailConservazioneService
  let store: StoreInMemoria
  let sendEmail: jest.Mock
  let stato: { conteggi: ConteggiRiepilogo; destinatari: string[] } | null

  beforeEach(async () => {
    ;(segnalaErroreJob as jest.Mock).mockClear()
    process.env.PUBLIC_URL = 'https://app.esempio.test'
    store = new StoreInMemoria()
    sendEmail = jest.fn().mockResolvedValue(undefined)
    stato = {
      conteggi: { pacchettiInErrore: 0, pacchettiRifiutati: 2, registriInScadenza: 1 },
      destinatari: ['admin@esempio.test'],
    }
    const modulo = await Test.createTestingModule({
      providers: [
        RiepilogoEmailConservazioneService,
        TemplateService,
        { provide: LoggerService, useValue: logger },
        { provide: EmailService, useValue: { sendEmail } },
        { provide: RIEPILOGO_CONSERVAZIONE_STORE, useValue: store },
        { provide: PrismaService, useValue: {} },
        { provide: DestinatariAdminAziendaService, useValue: { emailAdmin: jest.fn() } },
      ],
    }).compile()
    service = modulo.get(RiepilogoEmailConservazioneService)
    jest.spyOn(service, 'leggiStato').mockImplementation(async () => stato)
    // `initializeTemplates` gira in background nel costruttore del TemplateService.
    await new Promise(r => setImmediate(r))
  })
  afterEach(() => {
    if (urlOriginale === undefined) delete process.env.PUBLIC_URL
    else process.env.PUBLIC_URL = urlOriginale
    jest.restoreAllMocks()
  })

  it('2 rifiutati e 1 registro in scadenza: UNA email con i conteggi e il link', async () => {
    const esito = await service.giroAzienda(T, LUNEDI)
    expect(esito).toMatchObject({ esito: 'INVIATA', destinatari: 1 })
    expect(sendEmail).toHaveBeenCalledTimes(1)
    const m = sendEmail.mock.calls[0][0]
    expect(m.to).toBe('admin@esempio.test')
    expect(m.senzaDatiNeiLog).toBe(true)
    expect(m.subject).toContain('Conservazione')
    expect(m.html).toContain('2 pacchetti rifiutati dal conservatore')
    expect(m.html).toContain('1 registro in scadenza')
    expect(m.html).not.toContain('versamento non riuscito')
    expect(m.html).toContain('https://app.esempio.test/conservazione/pacchetti')
    expect(m.text).toContain('2 pacchetti rifiutati dal conservatore')
    expect(m.text).toContain('https://app.esempio.test/conservazione/pacchetti')
  })

  it('singolare e plurale: 1 pacchetto, 3 pacchetti', async () => {
    stato = {
      conteggi: { pacchettiInErrore: 1, pacchettiRifiutati: 0, registriInScadenza: 3 },
      destinatari: ['a@esempio.test'],
    }
    await service.giroAzienda(T, LUNEDI)
    const m = sendEmail.mock.calls[0][0]
    expect(m.text).toContain('1 pacchetto con versamento non riuscito')
    expect(m.text).toContain('3 registri in scadenza')
  })

  it('il corpo non contiene identificativi: nessun UUID, nessun indirizzo, nessun numero di FIR', async () => {
    stato = {
      conteggi: { pacchettiInErrore: 4, pacchettiRifiutati: 5, registriInScadenza: 6 },
      destinatari: ['segreto.nome@esempio.test'],
    }
    await service.giroAzienda(T, LUNEDI)
    const m = sendEmail.mock.calls[0][0]
    for (const testo of [m.html as string, m.text as string, m.subject as string]) {
      expect(testo).not.toMatch(UUID)
      expect(testo).not.toContain(T)
      expect(testo).not.toContain('segreto.nome')
      expect(testo).not.toMatch(/\bFIR\b/)
      expect(testo).not.toMatch(/\b\d{11}\b/) // partita IVA
      expect(testo).not.toMatch(/\.(xml|pdf|zip)\b/i)
    }
  })

  it('tutti zero: nessuna email e nessuna chiave presa', async () => {
    stato = { conteggi: ZERO, destinatari: ['a@esempio.test'] }
    expect(await service.giroAzienda(T, LUNEDI)).toMatchObject({ esito: 'NESSUN_AVVISO' })
    expect(sendEmail).not.toHaveBeenCalled()
    expect(store.chiavi.size).toBe(0)
  })

  it('azienda senza configurazione o senza ADMIN: nessuna email', async () => {
    stato = null
    expect(await service.giroAzienda(T, LUNEDI)).toMatchObject({ esito: 'NON_APPLICABILE' })
    stato = { conteggi: { ...ZERO, pacchettiRifiutati: 1 }, destinatari: [] }
    expect(await service.giroAzienda(T, LUNEDI)).toMatchObject({ esito: 'SENZA_DESTINATARI' })
    // Avvisi aperti e nessuno a cui scriverli: va a Bugsink, non solo nel log (H5).
    expect(segnalaErroreJob).toHaveBeenCalledWith(
      'riepilogoEmailConservazione',
      expect.any(Error),
      { tenantId: T }
    )
    expect(sendEmail).not.toHaveBeenCalled()
    expect(store.chiavi.size).toBe(0)
  })

  it('due giri nello stesso giorno di Roma: una sola email; il giorno dopo ne parte un altra', async () => {
    expect(await service.giroAzienda(T, LUNEDI)).toMatchObject({ esito: 'INVIATA' })
    expect(await service.giroAzienda(T, new Date(LUNEDI.getTime() + 3_600_000))).toMatchObject({
      esito: 'GIA_INVIATA',
    })
    expect(sendEmail).toHaveBeenCalledTimes(1)
    expect(await service.giroAzienda(T, MARTEDI)).toMatchObject({ esito: 'INVIATA' })
    expect(sendEmail).toHaveBeenCalledTimes(2)
  })

  it('il giorno e quello di Roma, non UTC: 23:30 UTC del lunedi e gia martedi', async () => {
    await service.giroAzienda(T, new Date('2026-12-07T22:30:00.000Z')) // 23:30 a Roma, lunedi
    const dopo = await service.giroAzienda(T, new Date('2026-12-07T23:30:00.000Z')) // 00:30 a Roma, martedi
    expect(dopo).toMatchObject({ esito: 'INVIATA' })
  })

  it('Redis giu: niente email (meglio un giorno saltato che due), si riprova al giro dopo', async () => {
    const avviso = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)
    store.guasto = true
    expect(await service.giroAzienda(T, LUNEDI)).toMatchObject({ esito: 'REDIS_NON_DISPONIBILE' })
    expect(sendEmail).not.toHaveBeenCalled()
    expect(avviso).toHaveBeenCalledWith(expect.stringContaining('Redis non disponibile'))
    store.guasto = false
    expect(await service.giroAzienda(T, LUNEDI)).toMatchObject({ esito: 'INVIATA' })
  })

  it('errore SMTP: la chiave si rilascia e l errore risale; il giro dopo rimanda', async () => {
    sendEmail.mockRejectedValueOnce(new Error('smtp giu'))
    await expect(service.giroAzienda(T, LUNEDI)).rejects.toThrow('smtp giu')
    expect(store.chiavi.size).toBe(0)
    expect(await service.giroAzienda(T, LUNEDI)).toMatchObject({ esito: 'INVIATA' })
  })

  it('piu ADMIN: una email a testa (nessun indirizzo visibile agli altri); se ne parte almeno una la chiave resta', async () => {
    stato = {
      conteggi: { ...ZERO, pacchettiInErrore: 1 },
      destinatari: ['a@esempio.test', 'b@esempio.test'],
    }
    sendEmail.mockRejectedValueOnce(new Error('smtp'))
    const esito = await service.giroAzienda(T, LUNEDI)
    expect(esito).toMatchObject({ esito: 'INVIATA', destinatari: 1, falliti: 1 })
    expect(sendEmail.mock.calls.map(c => c[0].to)).toEqual(['a@esempio.test', 'b@esempio.test'])
    expect(store.chiavi.size).toBe(1)
  })
})
