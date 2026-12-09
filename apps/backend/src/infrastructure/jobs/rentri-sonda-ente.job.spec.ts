import { RentriSondaEnteJob } from './rentri-sonda-ente.job'

describe('RentriSondaEnteJob', () => {
  it('delega sonda e valutazione al servizio', async () => {
    const stato: any = {
      eseguiSonda: jest.fn().mockResolvedValue({ sondati: 6, errori: 0 }),
      valuta: jest.fn().mockResolvedValue({ valutati: 6, saltati: 0, transizioni: [] }),
    }
    const job = new RentriSondaEnteJob(stato)
    expect(await job.eseguiSonda()).toEqual({ sondati: 6, errori: 0 })
    expect((await job.eseguiValutazione())?.valutati).toBe(6)
  })

  it('un errore non esce dal job', async () => {
    const stato: any = {
      eseguiSonda: jest.fn().mockRejectedValue(new Error('x')),
      valuta: jest.fn().mockRejectedValue(new Error('y')),
    }
    const job = new RentriSondaEnteJob(stato)
    expect(await job.eseguiSonda()).toBeNull()
    expect(await job.eseguiValutazione()).toBeNull()
  })

  it('salta il giro se il precedente e in corso', async () => {
    let sblocca!: () => void
    const stato: any = {
      eseguiSonda: jest.fn(() => new Promise(r => (sblocca = () => r({ sondati: 0, errori: 0 })))),
    }
    const job = new RentriSondaEnteJob(stato)
    const primo = job.eseguiSonda()
    expect(await job.eseguiSonda()).toBeNull()
    expect(stato.eseguiSonda).toHaveBeenCalledTimes(1)
    sblocca()
    await primo
  })
})
