import { RentriTrasmissioniSospeseJob } from './rentri-trasmissioni-sospese.job'
import * as Sentry from '@sentry/node'
import { RentriRiconciliazioneJob, RiconciliazioneInPausaError } from './rentri-riconciliazione.job'
import { RentriRifornimentoScortaJob } from './rentri-rifornimento-scorta.job'
import { RentriRegistroTrasmissioneJob } from './rentri-registro-trasmissione.job'
import { RentriRegistroEsportazioneJob } from './rentri-registro-esportazione.job'
import type { ServizioRentri, StatoEnte } from '../../domain/rentri/continuita/codici'
import { VARIABILE_INVII_REGISTRO } from '../../application/rentri/registro/invii-registro-attivi'
import { VARIABILE_ESPORTAZIONI_AUTOMATICHE } from '../../application/rentri/registro/esportazioni-automatiche-attive'

jest.mock('@sentry/node', () => ({ captureException: jest.fn() }))

/**
 * K7: pausa dei job RENTRI e ripartenza graduale. Lo stato dell'ente lo scrive K5 (sonda): qui si
 * simula con un lettore finto, come farebbe `DisponibilitaRentriService.leggiStato`.
 */
const logger: any = {
  setContext: jest.fn(),
  info: jest.fn(),
  warn: jest.fn(),
  error: jest.fn(),
  debug: jest.fn(),
}

const minutiFa = (m: number) => new Date(Date.now() - m * 60_000)

type Stato = { stato: StatoEnte; dal: Date | null; precedente?: StatoEnte }
const GIU: Stato = { stato: 'NON_DISPONIBILE', dal: minutiFa(30) }
const RIPRESA: Stato = { stato: 'IN_RIPRESA', dal: minutiFa(2) }
const OK: Stato = { stato: 'OPERATIVO', dal: minutiFa(120) }
const RIPARTENZA: Stato = { stato: 'OPERATIVO', dal: minutiFa(3), precedente: 'IN_RIPRESA' }
const FLAP: Stato = { stato: 'OPERATIVO', dal: minutiFa(3), precedente: 'LENTO' }

function disponibilita(stato: Stato) {
  return { leggiStato: jest.fn(async (_s: ServizioRentri) => stato) }
}

const moduli = () => ({
  tenantConModulo: jest.fn(async (ids: readonly string[]) => new Set(ids)),
})
const aziende = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `t${i + 1}` }))

describe('K7 - RentriTrasmissioniSospeseJob', () => {
  function build(stato: Stato) {
    const firRepo = { elencaTrasmissioniRentriSospese: jest.fn().mockResolvedValue([]) }
    const d = disponibilita(stato)
    const job = new RentriTrasmissioniSospeseJob(
      firRepo as any,
      { addSyncJob: jest.fn(), getJobState: jest.fn() } as any,
      logger,
      { getForTenant: jest.fn() } as any,
      moduli() as any,
      { tenant: { findMany: jest.fn().mockResolvedValue(aziende(2)) } } as any,
      d as any
    )
    return { job, firRepo, d }
  }

  it("ente giu' o in ripresa: nessuna lettura dei FIR, nessun accodamento", async () => {
    for (const stato of [GIU, RIPRESA]) {
      const { job, firRepo, d } = build(stato)
      await job.riprendi()
      expect(firRepo.elencaTrasmissioniRentriSospese).not.toHaveBeenCalled()
      expect(d.leggiStato).toHaveBeenCalledWith('FORMULARI')
    }
  })

  it('ente operativo: lotto abituale (100); ripartenza: un quarto (25)', async () => {
    const ok = build(OK)
    await ok.job.riprendi()
    expect(ok.firRepo.elencaTrasmissioniRentriSospese.mock.calls[0][1]).toBe(100)
    const rip = build(RIPARTENZA)
    await rip.job.riprendi()
    expect(rip.firRepo.elencaTrasmissioniRentriSospese.mock.calls[0][1]).toBe(25)
  })
})

describe('K7 - RentriRiconciliazioneJob', () => {
  function build(stato: Stato, n = 8) {
    const execute = jest.fn().mockResolvedValue({
      controllati: 0,
      corretti: 0,
      segnalati: 0,
      nessunaDivergenza: 0,
    })
    const sistema = { tenant: { findMany: jest.fn().mockResolvedValue(aziende(n)) } }
    const d = disponibilita(stato)
    const job = new RentriRiconciliazioneJob(
      sistema as any,
      { execute } as any,
      logger,
      { haCredenziale: jest.fn().mockResolvedValue(true) } as any,
      moduli() as any,
      undefined,
      undefined,
      d as any
    )
    return { job, execute, sistema, d }
  }

  it("ente giu' o in ripresa: nessuna chiamata al client, nemmeno l'elenco delle aziende", async () => {
    for (const stato of [GIU, RIPRESA]) {
      const { job, execute, sistema } = build(stato)
      // Il rilancio manuale vede un esito esplicito di giro non eseguito, non uno 0/0 che sembra un successo.
      await expect(job.riconcilia()).rejects.toBeInstanceOf(RiconciliazioneInPausaError)
      expect(execute).not.toHaveBeenCalled()
      expect(sistema.tenant.findMany).not.toHaveBeenCalled()
      // Il cron invece non segnala l'errore a Bugsink (stato atteso)
      await expect(job.eseguiRiconciliazione()).resolves.toBeUndefined()
      expect(Sentry.captureException).not.toHaveBeenCalled()
    }
  })

  it('ente operativo: tutte le aziende; ripartenza: un quarto (2 su 8)', async () => {
    const ok = build(OK)
    await ok.job.riconcilia()
    expect(ok.execute).toHaveBeenCalledTimes(8)
    const rip = build(RIPARTENZA)
    await rip.job.riconcilia()
    expect(rip.execute).toHaveBeenCalledTimes(2)
  })
})

describe('K7 - rotazione delle aziende in ripartenza', () => {
  it('giri ridotti consecutivi coprono aziende diverse (offset che avanza), non sempre le prime', async () => {
    const execute = jest.fn().mockResolvedValue({
      controllati: 0,
      corretti: 0,
      segnalati: 0,
      nessunaDivergenza: 0,
    })
    const job = new RentriRiconciliazioneJob(
      { tenant: { findMany: jest.fn().mockResolvedValue(aziende(8)) } } as any,
      { execute } as any,
      logger,
      { haCredenziale: jest.fn().mockResolvedValue(true) } as any,
      moduli() as any,
      undefined,
      undefined,
      disponibilita(RIPARTENZA) as any
    )
    for (let i = 0; i < 4; i++) await job.riconcilia()
    expect(execute.mock.calls.map(c => c[0])).toEqual([
      't1',
      't2',
      't3',
      't4',
      't5',
      't6',
      't7',
      't8',
    ])
  })

  it('flap LENTO->OPERATIVO: nessuna riduzione del lotto', async () => {
    const execute = jest.fn().mockResolvedValue({
      controllati: 0,
      corretti: 0,
      segnalati: 0,
      nessunaDivergenza: 0,
    })
    const job = new RentriRiconciliazioneJob(
      { tenant: { findMany: jest.fn().mockResolvedValue(aziende(8)) } } as any,
      { execute } as any,
      logger,
      { haCredenziale: jest.fn().mockResolvedValue(true) } as any,
      moduli() as any,
      undefined,
      undefined,
      disponibilita(FLAP) as any
    )
    await job.riconcilia()
    expect(execute).toHaveBeenCalledTimes(8)
  })
})

describe('K7 - RentriRifornimentoScortaJob', () => {
  const sede = {
    numIscrSito: 'OP1',
    codiceBloccoPredefinito: 'BLK',
    dimensioneScortaDesiderata: 10,
  }
  function build(stato: Stato, n = 8) {
    const avviaVidimazione = {
      execute: jest.fn().mockResolvedValue({ richiesti: 1, riusciti: 1, falliti: 0 }),
    }
    const d = disponibilita(stato)
    const job = new RentriRifornimentoScortaJob(
      { tenant: { findMany: jest.fn().mockResolvedValue(aziende(n)) } } as any,
      { listForTenant: jest.fn().mockResolvedValue([sede]) } as any,
      { contaTotaleDisponibili: jest.fn().mockResolvedValue(0) } as any,
      avviaVidimazione as any,
      logger,
      { haCredenziale: jest.fn().mockResolvedValue(true) } as any,
      moduli() as any,
      d as any
    )
    return { job, avviaVidimazione, d }
  }

  it("vidimazione giu' o in ripresa: nessuna vidimazione richiesta", async () => {
    for (const stato of [GIU, RIPRESA]) {
      const { job, avviaVidimazione, d } = build(stato)
      await job.eseguiRifornimento()
      expect(avviaVidimazione.execute).not.toHaveBeenCalled()
      expect(d.leggiStato).toHaveBeenCalledWith('VIDIMAZIONE_FORMULARI')
    }
  })

  it('ente operativo: tutte le aziende; ripartenza: un quarto (2 su 8)', async () => {
    const ok = build(OK)
    await ok.job.eseguiRifornimento()
    expect(ok.avviaVidimazione.execute).toHaveBeenCalledTimes(8)
    const rip = build(RIPARTENZA)
    await rip.job.eseguiRifornimento()
    expect(rip.avviaVidimazione.execute).toHaveBeenCalledTimes(2)
  })
})

describe('K7 - RentriRegistroTrasmissioneJob', () => {
  const salvata = process.env[VARIABILE_INVII_REGISTRO]
  afterEach(() => {
    if (salvata === undefined) delete process.env[VARIABILE_INVII_REGISTRO]
    else process.env[VARIABILE_INVII_REGISTRO] = salvata
  })

  function build(stato: Stato, n = 8) {
    const chiamate: string[] = []
    const repo = {
      stalliInInvio: jest.fn(async () => chiamate.push('stalli')),
      adottaAutomatiche: jest.fn(async () => chiamate.push('automatiche')),
      adottaCorrezioni: jest.fn(async () => chiamate.push('correzioni')),
    }
    const trasmetti = {
      riprendiAttese: jest.fn(async () => chiamate.push('ripresa')),
      trasmettiRegistro: jest.fn(async () => {
        chiamate.push('invio')
        return { esito: 'NIENTE' }
      }),
    }
    const d = disponibilita(stato)
    const job = new RentriRegistroTrasmissioneJob(
      { tenant: { findMany: jest.fn().mockResolvedValue(aziende(n)) } } as any,
      {
        registroRifiuti: { findMany: jest.fn().mockResolvedValue([{ id: 'r1' }]) },
      } as any,
      { haCredenziale: jest.fn().mockResolvedValue(true) } as any,
      repo as any,
      trasmetti as any,
      logger,
      moduli() as any,
      d as any
    )
    return { job, trasmetti, chiamate, d }
  }

  it("ente giu': nessuna chiamata all'ente (ne' ripresa ne' invii), restano le fasi locali", async () => {
    const { job, trasmetti, chiamate, d } = build(GIU, 2)
    await job.eseguiTrasmissione()
    expect(trasmetti.riprendiAttese).not.toHaveBeenCalled()
    expect(trasmetti.trasmettiRegistro).not.toHaveBeenCalled()
    expect(chiamate.filter(c => c === 'stalli')).toHaveLength(2)
    expect(chiamate.filter(c => c === 'automatiche')).toHaveLength(2)
    expect(d.leggiStato).toHaveBeenCalledWith('DATI_REGISTRI')
  })

  it("ente in ripresa: come giu'", async () => {
    const { job, trasmetti } = build(RIPRESA, 2)
    await job.eseguiTrasmissione()
    expect(trasmetti.riprendiAttese).not.toHaveBeenCalled()
    expect(trasmetti.trasmettiRegistro).not.toHaveBeenCalled()
  })

  it('ente operativo: come oggi (ripresa e invio per ogni azienda)', async () => {
    const { job, trasmetti } = build(OK, 3)
    await job.eseguiTrasmissione()
    expect(trasmetti.riprendiAttese).toHaveBeenCalledTimes(3)
    expect(trasmetti.trasmettiRegistro).toHaveBeenCalledTimes(3)
  })

  it('ripartenza: un quarto delle aziende (2 su 8)', async () => {
    const { job, trasmetti } = build(RIPARTENZA, 8)
    await job.eseguiTrasmissione()
    expect(trasmetti.trasmettiRegistro).toHaveBeenCalledTimes(2)
  })

  it("RENTRI_REGISTRO_INVII_ATTIVI=false: con l'ente operativo il registro resta fermo ma la ripresa degli esiti continua (21/11)", async () => {
    process.env[VARIABILE_INVII_REGISTRO] = 'false'
    const { job, trasmetti } = build(OK, 3)
    await job.eseguiTrasmissione()
    expect(trasmetti.trasmettiRegistro).not.toHaveBeenCalled()
    expect(trasmetti.riprendiAttese).toHaveBeenCalledTimes(3)
  })

  it('RENTRI_REGISTRO_INVII_ATTIVI=false e ripartenza: nessun invio, ripresa solo sul lotto ridotto', async () => {
    process.env[VARIABILE_INVII_REGISTRO] = 'false'
    const { job, trasmetti } = build(RIPARTENZA, 8)
    await job.eseguiTrasmissione()
    expect(trasmetti.trasmettiRegistro).not.toHaveBeenCalled()
    expect(trasmetti.riprendiAttese).toHaveBeenCalledTimes(2)
  })
})

describe('K7 - RentriRegistroEsportazioneJob', () => {
  const salvate: Record<string, string | undefined> = {}
  const VARIABILI = [VARIABILE_ESPORTAZIONI_AUTOMATICHE, VARIABILE_INVII_REGISTRO]
  beforeEach(() => {
    for (const v of VARIABILI) salvate[v] = process.env[v]
    process.env[VARIABILE_ESPORTAZIONI_AUTOMATICHE] = 'true'
    delete process.env[VARIABILE_INVII_REGISTRO]
  })
  afterEach(() => {
    for (const v of VARIABILI) {
      if (salvate[v] === undefined) delete process.env[v]
      else process.env[v] = salvate[v]
    }
  })

  function build(stato: Stato) {
    const sistema = { tenant: { findMany: jest.fn().mockResolvedValue(aziende(2)) } }
    const d = disponibilita(stato)
    const job = new RentriRegistroEsportazioneJob(
      sistema as any,
      {} as any,
      { haCredenziale: jest.fn().mockResolvedValue(false) } as any,
      {} as any,
      {} as any,
      logger,
      moduli() as any,
      d as any
    )
    return { job, sistema, d }
  }

  it("ente giu' o in ripresa: giro saltato, nemmeno l'elenco delle aziende", async () => {
    for (const stato of [GIU, RIPRESA]) {
      const { job, sistema, d } = build(stato)
      await job.eseguiEsportazione()
      expect(sistema.tenant.findMany).not.toHaveBeenCalled()
      expect(d.leggiStato).toHaveBeenCalledWith('DATI_REGISTRI')
    }
  })

  it('ente operativo: il giro parte', async () => {
    const { job, sistema } = build(OK)
    await job.eseguiEsportazione()
    expect(sistema.tenant.findMany).toHaveBeenCalledTimes(1)
  })

  it("interruttore invii spento: giro fermo anche con l'ente operativo, senza nemmeno leggere lo stato", async () => {
    process.env[VARIABILE_INVII_REGISTRO] = 'false'
    const { job, sistema, d } = build(OK)
    await job.eseguiEsportazione()
    expect(sistema.tenant.findMany).not.toHaveBeenCalled()
    expect(d.leggiStato).not.toHaveBeenCalled()
  })
})
