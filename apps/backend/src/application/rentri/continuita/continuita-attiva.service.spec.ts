import { ContinuitaAttivaService } from './continuita-attiva.service'
import { PeriodiContinuitaRepository, PeriodoContinuita } from './periodi-continuita.repository'

const T1 = '11111111-1111-4111-8111-111111111111'
const T2 = '22222222-2222-4222-8222-222222222222'

function periodo(tenantId: string): PeriodoContinuita {
  return {
    id: 'p-' + tenantId,
    tenantId,
    apertoIl: new Date('2026-12-09T10:00:00Z'),
    apertoDa: null,
    motivoApertura: 'x',
    statoEnteAllApertura: {},
    chiusoIl: null,
    chiusoDa: null,
    motivoChiusura: null,
    elencoCompletoIl: null,
  }
}

describe('ContinuitaAttivaService (cache breve per azienda)', () => {
  let repo: { trovaAperto: jest.Mock }
  let service: ContinuitaAttivaService
  let adesso: number

  beforeEach(() => {
    adesso = 1_000_000
    jest.spyOn(Date, 'now').mockImplementation(() => adesso)
    repo = { trovaAperto: jest.fn().mockResolvedValue(null) }
    service = new ContinuitaAttivaService(repo as unknown as PeriodiContinuitaRepository)
  })
  afterEach(() => jest.restoreAllMocks())

  it('legge il periodo aperto dal repository e lo tiene 5 secondi', async () => {
    repo.trovaAperto.mockResolvedValue(periodo(T1))
    expect((await service.perTenant(T1))?.id).toBe('p-' + T1)
    adesso += 4_999
    await service.perTenant(T1)
    expect(repo.trovaAperto).toHaveBeenCalledTimes(1)
    adesso += 2
    await service.perTenant(T1)
    expect(repo.trovaAperto).toHaveBeenCalledTimes(2)
  })

  it('tiene in cache anche l assenza di periodo', async () => {
    expect(await service.perTenant(T1)).toBeNull()
    expect(await service.perTenant(T1)).toBeNull()
    expect(repo.trovaAperto).toHaveBeenCalledTimes(1)
  })

  it('la cache e per azienda', async () => {
    repo.trovaAperto.mockImplementation(async (t: string) => (t === T1 ? periodo(T1) : null))
    expect(await service.perTenant(T1)).not.toBeNull()
    expect(await service.perTenant(T2)).toBeNull()
    expect(repo.trovaAperto).toHaveBeenCalledTimes(2)
  })

  it('invalida() forza la rilettura subito, solo per quell azienda', async () => {
    await service.perTenant(T1)
    await service.perTenant(T2)
    repo.trovaAperto.mockClear()
    repo.trovaAperto.mockResolvedValue(periodo(T1))
    service.invalida(T1)
    expect(await service.perTenant(T1)).not.toBeNull()
    await service.perTenant(T2)
    expect(repo.trovaAperto).toHaveBeenCalledTimes(1)
  })

  it('un errore del repository non si mette in cache e si propaga', async () => {
    repo.trovaAperto.mockRejectedValueOnce(new Error('db giu'))
    await expect(service.perTenant(T1)).rejects.toThrow('db giu')
    repo.trovaAperto.mockResolvedValue(periodo(T1))
    expect(await service.perTenant(T1)).not.toBeNull()
  })

  it('due richieste insieme sulla stessa azienda fanno una sola lettura', async () => {
    let sblocca!: (p: PeriodoContinuita | null) => void
    repo.trovaAperto.mockReturnValue(new Promise(r => (sblocca = r)))
    const a = service.perTenant(T1)
    const b = service.perTenant(T1)
    sblocca(null)
    await Promise.all([a, b])
    expect(repo.trovaAperto).toHaveBeenCalledTimes(1)
  })

  it('una lettura partita prima di invalida() non ripopola la cache con il dato vecchio', async () => {
    let sblocca!: (p: PeriodoContinuita | null) => void
    repo.trovaAperto.mockReturnValueOnce(new Promise(r => (sblocca = r)))
    const vecchia = service.perTenant(T1)
    service.invalida(T1)
    sblocca(null) // dato letto PRIMA dell attivazione
    await vecchia
    repo.trovaAperto.mockResolvedValue(periodo(T1))
    expect(await service.perTenant(T1)).not.toBeNull()
  })
})
