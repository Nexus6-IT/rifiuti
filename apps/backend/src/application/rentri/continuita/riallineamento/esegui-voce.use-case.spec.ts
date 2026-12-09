import { EseguiVoceUseCase } from './esegui-voce.use-case'
import type { EsecutoreVoce, EsitoEsecuzione, PorteRiallineamento } from './esecutori'
import type { VoceEsecuzione } from './esecuzione-riallineamento.repository'

const voce = (id: string): VoceEsecuzione => ({
  id,
  tenantId: 't1',
  periodoId: 'p1',
  tipo: 'FIR_DIGITALE_DA_VERIFICARE',
  oggettoTipo: 'FIR',
  oggettoId: `f-${id}`,
  stato: 'DA_FARE',
  scadenza: null,
  tentativi: 0,
  bloccataFino: null,
  riferimento: null,
})

function costruisci(
  n: number,
  esito: () => Promise<EsitoEsecuzione> = async () => ({ tipo: 'FATTA', prova: 'ok' })
) {
  const lock = new Date('2026-12-10T10:10:00Z')
  const repository = {
    vociAperte: jest.fn().mockResolvedValue(Array.from({ length: n }, (_, i) => voce(`v${i}`))),
    prendiInCarico: jest.fn().mockResolvedValue(lock),
    chiudi: jest.fn().mockResolvedValue('SCRITTA'),
    chiudiLocale: jest.fn().mockResolvedValue('SCRITTA'),
    registraErrore: jest.fn().mockResolvedValue({ esito: 'SCRITTA', stato: 'DA_FARE' }),
    rilascia: jest.fn().mockResolvedValue('SCRITTA'),
  }
  const esecutore: EsecutoreVoce = { servizio: 'FORMULARI', esegui: jest.fn(esito) }
  const uc = new EseguiVoceUseCase(
    repository as never,
    {} as PorteRiallineamento,
    { FIR_DIGITALE_DA_VERIFICARE: esecutore },
    60_000
  )
  return { uc, repository, esecutore }
}

const FORMULARI = new Set(['FORMULARI'] as const)

describe('EseguiVoceUseCase', () => {
  it('maxVoci: al massimo N prese in carico, le altre SALTATE', async () => {
    const { uc, repository } = costruisci(5)
    const r = await uc.eseguiAzienda('t1', { serviziEseguibili: FORMULARI, maxVoci: 2 })
    expect(repository.prendiInCarico).toHaveBeenCalledTimes(2)
    expect(r.esiti.FATTA).toBe(2)
    expect(r.esiti.SALTATA).toBe(3)
  })

  it('continuitaRiaccesa: dopo la prima voce la continuita si riaccende, le successive non partono', async () => {
    const { uc, repository, esecutore } = costruisci(3)
    const riaccesa = jest.fn().mockResolvedValueOnce(false).mockResolvedValue(true)
    const r = await uc.eseguiAzienda('t1', {
      serviziEseguibili: FORMULARI,
      continuitaRiaccesa: riaccesa,
    })
    expect(esecutore.esegui).toHaveBeenCalledTimes(1)
    expect(repository.prendiInCarico).toHaveBeenCalledTimes(1)
    expect(r.esiti.FATTA).toBe(1)
    expect(r.esiti.SALTATA).toBe(2)
  })

  it("voce chiusa da altri durante l'esecuzione: NON_NOSTRA, mai contata come FATTA", async () => {
    const { uc, repository } = costruisci(1)
    repository.chiudi.mockResolvedValue('PERSA')
    const r = await uc.eseguiAzienda('t1', { serviziEseguibili: FORMULARI })
    expect(r.esiti.NON_NOSTRA).toBe(1)
    expect(r.esiti.FATTA).toBe(0)
  })

  it('stessa regola per RIMANDATA, errore e rilascio persi', async () => {
    const rimandata = costruisci(1, async () => ({ tipo: 'RIMANDATA', motivo: 'x' }))
    rimandata.repository.rilascia.mockResolvedValue('PERSA')
    expect(
      (await rimandata.uc.eseguiAzienda('t1', { serviziEseguibili: FORMULARI })).esiti.NON_NOSTRA
    ).toBe(1)
    const errore = costruisci(1, async () => ({ tipo: 'ERRORE', codice: 'X', messaggio: 'x' }))
    errore.repository.registraErrore.mockResolvedValue({ esito: 'PERSA', stato: null })
    expect(
      (await errore.uc.eseguiAzienda('t1', { serviziEseguibili: FORMULARI })).esiti.NON_NOSTRA
    ).toBe(1)
  })

  it('ERRORE: DA_FARE = ERRORE, IN_ERRORE = IN_ERRORE', async () => {
    const e = costruisci(1, async () => ({ tipo: 'ERRORE', codice: 'X', messaggio: 'x' }))
    expect((await e.uc.eseguiAzienda('t1', { serviziEseguibili: FORMULARI })).esiti.ERRORE).toBe(1)
    e.repository.registraErrore.mockResolvedValue({ esito: 'SCRITTA', stato: 'IN_ERRORE' })
    expect((await e.uc.eseguiAzienda('t1', { serviziEseguibili: FORMULARI })).esiti.IN_ERRORE).toBe(
      1
    )
  })
})
