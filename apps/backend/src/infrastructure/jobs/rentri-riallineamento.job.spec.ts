import * as Sentry from '@sentry/node'
import type { ServizioRentri, StatoEnte } from '../../domain/rentri/continuita/codici'
import { RentriRiallineamentoJob, VOCI_PER_AZIENDA_PER_GIRO } from './rentri-riallineamento.job'

jest.mock('@sentry/node', () => ({ captureException: jest.fn() }))

type Stato = { stato: StatoEnte; dal: Date | null; precedente?: StatoEnte }
const minutiFa = (m: number) => new Date(Date.now() - m * 60_000)
const OK: Stato = { stato: 'OPERATIVO', dal: minutiFa(120) }
const GIU: Stato = { stato: 'NON_DISPONIBILE', dal: minutiFa(30) }
const RIPRESA: Stato = { stato: 'IN_RIPRESA', dal: minutiFa(2) }
const LENTO: Stato = { stato: 'LENTO', dal: minutiFa(20) }
const RIPARTENZA: Stato = { stato: 'OPERATIVO', dal: minutiFa(3), precedente: 'IN_RIPRESA' }

function costruisci(
  stati: Partial<Record<ServizioRentri, Stato>> | Stato,
  o: {
    conVoci?: string[]
    daRigenerare?: string[]
    continuita?: Set<string>
    senzaModulo?: Set<string>
  } = {}
) {
  const perServizio = (s: ServizioRentri): Stato =>
    'stato' in stati ? (stati as Stato) : ((stati as Record<string, Stato>)[s] ?? OK)
  const repository = {
    tenantConVociAperte: jest.fn().mockResolvedValue(o.conVoci ?? ['t1']),
    tenantConElenchiDaRigenerare: jest.fn().mockResolvedValue(o.daRigenerare ?? []),
    periodiChiusiSenzaElenco: jest.fn().mockResolvedValue([]),
  }
  const esegui = { eseguiAzienda: jest.fn().mockResolvedValue({ esiti: {} }) }
  const costruisciElenco = {
    execute: jest.fn().mockResolvedValue({}),
    ricostruisciPerAnnulliMancanti: jest.fn().mockResolvedValue([]),
  }
  const continuita = {
    perTenant: jest.fn(async (t: string) => (o.continuita?.has(t) ? { id: 'p' } : null)),
  }
  const moduli = {
    tenantConModulo: jest.fn(
      async (ids: string[]) => new Set(ids.filter(i => !o.senzaModulo?.has(i)))
    ),
  }
  const disponibilita = { leggiStato: jest.fn(async (s: ServizioRentri) => perServizio(s)) }
  const job = new RentriRiallineamentoJob(
    repository as never,
    esegui as never,
    costruisciElenco as never,
    continuita as never,
    moduli as never,
    disponibilita as never
  )
  return { job, repository, esegui, costruisciElenco, continuita, moduli }
}

const serviziDi = (esegui: { eseguiAzienda: jest.Mock }, chiamata = 0) =>
  [...(esegui.eseguiAzienda.mock.calls[chiamata][1].serviziEseguibili as Set<string>)].sort()

describe('RentriRiallineamentoJob', () => {
  beforeEach(() => jest.clearAllMocks())

  it('ente operativo: esegue le voci per entrambi i servizi, con la ricostruzione degli elenchi prima', async () => {
    const { job, esegui, costruisciElenco } = costruisci(OK)
    await job.giro()
    expect(costruisciElenco.ricostruisciPerAnnulliMancanti).toHaveBeenCalledWith('t1')
    expect(serviziDi(esegui)).toEqual(['DATI_REGISTRI', 'FORMULARI'])
    expect(esegui.eseguiAzienda.mock.calls[0][1].maxVoci).toBe(VOCI_PER_AZIENDA_PER_GIRO)
  })

  it.each([
    ['non disponibile', GIU],
    ['in ripresa', RIPRESA],
    ['lento', LENTO],
  ])(
    'ente %s: nessun servizio eseguibile (i controlli locali girano comunque)',
    async (_n, stato) => {
      const { job, esegui } = costruisci(stato)
      await job.giro()
      expect(esegui.eseguiAzienda).toHaveBeenCalledTimes(1)
      expect(serviziDi(esegui)).toEqual([])
    }
  )

  it('guasto di un solo servizio: gli altri restano eseguibili', async () => {
    const { job, esegui } = costruisci({ FORMULARI: GIU, DATI_REGISTRI: OK })
    await job.giro()
    expect(serviziDi(esegui)).toEqual(['DATI_REGISTRI'])
  })

  it('ripartenza graduale: un quarto delle voci per azienda e delle aziende', async () => {
    const aziende = Array.from({ length: 12 }, (_, i) => `t${String(i).padStart(2, '0')}`)
    const { job, esegui } = costruisci(RIPARTENZA, { conVoci: aziende })
    await job.giro()
    // default 5 aziende per giro * 0,25 = 2 (arrotondato per eccesso)
    expect(esegui.eseguiAzienda).toHaveBeenCalledTimes(2)
    expect(esegui.eseguiAzienda.mock.calls[0][1].maxVoci).toBe(
      Math.ceil(VOCI_PER_AZIENDA_PER_GIRO / 4)
    )
  })

  it('azienda in continuita: le automatiche si sospendono (nessun servizio), il resto passa', async () => {
    const { job, esegui, costruisciElenco } = costruisci(OK, {
      conVoci: ['t1', 't2'],
      continuita: new Set(['t1']),
    })
    await job.giro()
    expect(serviziDi(esegui, 0)).toEqual([])
    expect(serviziDi(esegui, 1)).toEqual(['DATI_REGISTRI', 'FORMULARI'])
    expect(costruisciElenco.ricostruisciPerAnnulliMancanti).toHaveBeenCalledTimes(2)
  })

  it('la continuita si riaccende durante il giro: la callback lo dice', async () => {
    const { job, esegui, continuita } = costruisci(OK)
    await job.giro()
    const callback = esegui.eseguiAzienda.mock.calls[0][1].continuitaRiaccesa
    expect(await callback()).toBe(false)
    continuita.perTenant.mockResolvedValueOnce({ id: 'p' })
    expect(await callback()).toBe(true)
  })

  it('aziende in giro: al massimo 5, a rotazione fra i giri', async () => {
    const aziende = Array.from({ length: 8 }, (_, i) => `t${i}`)
    const { job, esegui } = costruisci(OK, { conVoci: aziende })
    await job.giro()
    const primo = esegui.eseguiAzienda.mock.calls.map(c => c[0])
    expect(primo).toEqual(['t0', 't1', 't2', 't3', 't4'])
    esegui.eseguiAzienda.mockClear()
    await job.giro()
    expect(esegui.eseguiAzienda.mock.calls.map(c => c[0])).toEqual(['t5', 't6', 't7', 't0', 't1'])
  })

  it('aziende senza il modulo rentri: saltate; nessun candidato: nessuna lettura dello stato', async () => {
    const { job, esegui } = costruisci(OK, { conVoci: ['t1', 't2'], senzaModulo: new Set(['t2']) })
    await job.giro()
    expect(esegui.eseguiAzienda.mock.calls.map(c => c[0])).toEqual(['t1'])
    const vuoto = costruisci(OK, { conVoci: [] })
    expect(await vuoto.job.giro()).toEqual({ tenantTotali: 0, tenantConErrore: 0 })
  })

  it('unisce le aziende con elenchi da ricostruire a quelle con voci, senza doppioni', async () => {
    const { job, esegui } = costruisci(OK, { conVoci: ['t2', 't1'], daRigenerare: ['t1', 't3'] })
    await job.giro()
    expect(esegui.eseguiAzienda.mock.calls.map(c => c[0])).toEqual(['t1', 't2', 't3'])
  })

  it("un periodo senza elenco si costruisce; un errore su un periodo o un'azienda non ferma gli altri e si segnala", async () => {
    const { job, esegui, repository, costruisciElenco } = costruisci(OK, { conVoci: ['t1', 't2'] })
    repository.periodiChiusiSenzaElenco.mockImplementation(async (t: string) =>
      t === 't1' ? ['p1', 'p2'] : []
    )
    costruisciElenco.execute.mockImplementation(async ({ periodoId }: { periodoId: string }) => {
      if (periodoId === 'p1') throw new Error('guasto')
      return {}
    })
    esegui.eseguiAzienda.mockImplementation(async (t: string) => {
      if (t === 't2') throw new Error('azienda in errore')
      return { esiti: {} }
    })
    const esito = await job.giro()
    expect(costruisciElenco.execute).toHaveBeenCalledTimes(2) // p2 dopo l'errore su p1
    expect(esito).toEqual({ tenantTotali: 2, tenantConErrore: 1 })
    expect(Sentry.captureException).toHaveBeenCalledTimes(2)
  })

  it("M4: un guasto nella ricostruzione degli elenchi non salta le voci dell'azienda", async () => {
    const { job, esegui, repository, costruisciElenco } = costruisci(OK)
    repository.periodiChiusiSenzaElenco.mockRejectedValue(new Error('lettura fallita'))
    costruisciElenco.ricostruisciPerAnnulliMancanti.mockRejectedValue(new Error('annulli'))
    const esito = await job.giro()
    expect(esegui.eseguiAzienda).toHaveBeenCalledTimes(1)
    expect(esito).toEqual({ tenantTotali: 1, tenantConErrore: 0 })
  })

  it('due giri sovrapposti nello stesso processo: il secondo salta', async () => {
    const { job, esegui } = costruisci(OK)
    let sblocca!: () => void
    esegui.eseguiAzienda.mockImplementationOnce(
      () => new Promise(r => (sblocca = () => r({ esiti: {} })))
    )
    const primo = job.giro()
    await new Promise(r => setTimeout(r, 20))
    expect(await job.giro()).toBeNull()
    sblocca()
    await primo
    expect(esegui.eseguiAzienda).toHaveBeenCalledTimes(1)
  })

  it('senza il servizio di disponibilita (nessuna informazione): si esegue, come negli altri job', async () => {
    const { job, esegui } = costruisci(OK)
    ;(job as unknown as { disponibilita: undefined }).disponibilita = undefined
    await job.giro()
    expect(serviziDi(esegui)).toEqual(['DATI_REGISTRI', 'FORMULARI'])
  })
})
