import { EvidenzeDbService } from './evidenze-db.service'

describe('EvidenzeDbService', () => {
  it('evidenze: letture dal client di sistema', async () => {
    const data = new Date('2026-10-01T00:00:00Z')
    const sistema: any = {
      rENTRISyncLog: { findFirst: jest.fn().mockResolvedValue({ createdAt: data }) },
      rentriCodificaSemplice: {
        aggregate: jest.fn().mockResolvedValue({ _max: { updatedAt: data } }),
      },
      cERCode: { aggregate: jest.fn().mockResolvedValue({ _max: { updatedAt: data } }) },
      notification: { aggregate: jest.fn().mockResolvedValue({ _max: { createdAt: data } }) },
      fIR: { aggregate: jest.fn().mockResolvedValue({ _max: { createdAt: data } }) },
      activityLog: { aggregate: jest.fn().mockResolvedValue({ _max: { createdAt: data } }) },
      backupSchedule: { findFirst: jest.fn().mockResolvedValue(null) },
      backupHistory: { findFirst: jest.fn() },
      tenant: { findMany: jest.fn().mockResolvedValue([{ id: 't1' }]) },
      rentriCredential: { findMany: jest.fn().mockResolvedValue([]) },
      $queryRaw: jest.fn().mockResolvedValue([{ '?column?': 1 }]),
    }
    // Unico client iniettato: se il service ne chiedesse un altro, non compilerebbe.
    const service = new EvidenzeDbService(sistema)

    for (const chiave of [
      'riconciliazione-rentri',
      'codifiche-rentri',
      'dati-riferimento',
      'notifiche',
    ] as const) {
      expect(await service.ultimoEffetto(chiave)).toEqual(data)
    }
    expect(await service.freschezza()).toHaveLength(4)
    await service.credenziali()
    expect(sistema.rentriCredential.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { tenantId: { in: ['t1'] } } })
    )
    await service.verificaConnessione()
    expect(sistema.$queryRaw).toHaveBeenCalled()
  })

  describe('verificaCatalogoCausali', () => {
    it('riporta il numero di causali se il catalogo ha righe', async () => {
      const sistema = { causaleRegistro: { count: jest.fn().mockResolvedValue(11) } }
      const service = new EvidenzeDbService(sistema as never)
      await expect(service.verificaCatalogoCausali()).resolves.toBe(
        '11 causali di sistema presenti'
      )
    })

    it('solleva se il catalogo e\x27 vuoto, cosi\x27 la voce di stato diventa error', async () => {
      const sistema = { causaleRegistro: { count: jest.fn().mockResolvedValue(0) } }
      const service = new EvidenzeDbService(sistema as never)
      await expect(service.verificaCatalogoCausali()).rejects.toThrow('causali_registro')
    })
  })

  describe('verificaNumerazioneFatturazione', () => {
    it('senza violazioni la voce e\x27 sana', async () => {
      const sistema = { $queryRaw: jest.fn().mockResolvedValue([]) }
      const service = new EvidenzeDbService(sistema as never)
      await expect(service.verificaNumerazioneFatturazione()).resolves.toContain('nessuna')
    })

    it('con violazioni solleva riportando solo i conteggi, mai gli id delle aziende', async () => {
      const sistema = {
        $queryRaw: jest.fn().mockResolvedValue([
          { tenant_id: 'azienda-segreta-1', violazioni: 2 },
          { tenant_id: 'azienda-segreta-2', violazioni: 1 },
        ]),
      }
      const service = new EvidenzeDbService(sistema as never)
      const errore = await service.verificaNumerazioneFatturazione().catch((e: Error) => e)
      expect((errore as Error).message).toBe(
        'Numerazione delle fatture non coerente: 3 violazioni in 2 aziende'
      )
      expect((errore as Error).message).not.toContain('azienda-segreta')
    })
  })
  describe('verificaTrasmissioniSdi', () => {
    it('senza trasmissioni bloccate la voce e\x27 sana', async () => {
      const sistema = { $queryRaw: jest.fn().mockResolvedValue([{ incerte: 0, bloccate: 0 }]) }
      const service = new EvidenzeDbService(sistema as never)
      await expect(service.verificaTrasmissioniSdi()).resolves.toContain('nessuna')
    })

    it('con trasmissioni ferme solleva riportando solo i conteggi', async () => {
      const sistema = { $queryRaw: jest.fn().mockResolvedValue([{ incerte: 2, bloccate: 1 }]) }
      const service = new EvidenzeDbService(sistema as never)
      const errore = await service.verificaTrasmissioniSdi().catch((e: Error) => e)
      expect((errore as Error).message).toBe(
        'Trasmissioni SDI ferme da oltre un\x27ora: 2 con esito incerto, 1 in invio'
      )
    })
  })

  describe('verificaPacchettiConservazione', () => {
    it('senza pacchetti in difficolta la voce e\x27 sana', async () => {
      const sistema = {
        $queryRaw: jest
          .fn()
          .mockResolvedValue([{ incerti: 0, errori: 0, rifiutati: 0, fermi: 0, da_gestire: 0 }]),
      }
      const service = new EvidenzeDbService(sistema as never)
      await expect(service.verificaPacchettiConservazione()).resolves.toContain('nessun')
    })

    it('con pacchetti in difficolta solleva riportando solo i conteggi', async () => {
      const sistema = {
        $queryRaw: jest
          .fn()
          .mockResolvedValue([{ incerti: 2, errori: 1, rifiutati: 3, fermi: 4, da_gestire: 0 }]),
      }
      const service = new EvidenzeDbService(sistema as never)
      const errore = await service.verificaPacchettiConservazione().catch((e: Error) => e)
      expect((errore as Error).message).toBe(
        "Pacchetti di conservazione in difficolta: 2 incerti da oltre un'ora, 1 in errore di versamento, 3 rifiutati, 4 in versamento da oltre 15 minuti"
      )
    })

    it('la sorgente alterata si conta a parte: voce sana, con la nota «da gestire»', async () => {
      const sistema = {
        $queryRaw: jest
          .fn()
          .mockResolvedValue([{ incerti: 0, errori: 0, rifiutati: 0, fermi: 0, da_gestire: 2 }]),
      }
      const service = new EvidenzeDbService(sistema as never)
      await expect(service.verificaPacchettiConservazione()).resolves.toContain(
        '2 da gestire a mano (sorgente alterata)'
      )
    })
  })
})
