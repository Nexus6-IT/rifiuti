import { FIR } from '../../domain/fir/aggregates/fir.aggregate'
import {
  VistaSenzaFirLocaleInMemoria,
  VistaSenzaFirLocaleRedis,
  chiaveVistaSenzaFirLocale,
  chiaveFirmaAvviso,
  TTL_FIRMA_AVVISO_S,
  firmaConteggi,
  AvvisoCopieRentri,
  SOGLIA_GIRI_DIGITALI_INCOMPLETI,
  chiaveGiriIncompleti,
  VistaSenzaFirLocaleNonDisponibile,
  TTL_VISTA_SENZA_FIR_S,
} from './aggiorna-copie-rentri.avviso'
import { AggiornaCopieCartaceeRentriUseCase } from './aggiorna-copie-cartacee-rentri.use-case'
import { AggiornaCopieRentriUseCase } from './aggiorna-copie-rentri.use-case'
import { CopieCartaceeRentriInMemoria } from './copie-cartacee-rentri.in-memoria'
import { CopieRentriInMemoria } from './copie-rentri.in-memoria'

/** Avviso delle copie da gestire (Q2 = A): vista delle copie senza FIR locale e chiamata dell'avviso dai due giri. */
describe('copie RENTRI da gestire: vista e avviso', () => {
  const TENANT = 'tenant-1'
  const CF = '01234567890'
  const NUMERO = 'BCDFG000001BC'
  const logger: any = {
    setContext: jest.fn(),
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  }
  const prisma: any = {
    tenant: { findUnique: jest.fn().mockResolvedValue({ codiceFiscale: null, partitaIva: CF }) },
  }

  function fir(): FIR {
    const f = FIR.create({
      produttoreId: 'p',
      trasportatoreId: 't',
      destinatarioId: 'd',
      tenantId: TENANT,
      rifiuto: { cerCode: '150101', quantita: 100 },
      destinatario: { ragioneSociale: 'Dest', partitaIva: CF },
    } as any)
    f.emetti('FIR-TEST-000001', { firmatario: 'x', timestamp: new Date(), certificato: 'c' })
    f.markRENTRISynced(NUMERO)
    f.applyRentriStato('Accettato')
    return f
  }

  const paging = { page: 1, pageSize: 100, pageCount: 1, totalRecordCount: 0 }

  describe('firma dei conteggi', () => {
    it('e il testo che si confronta fra un giro e l altro', () => {
      expect(
        firmaConteggi({ digitaliDaConfermare: 3, cartaceeDaConfermare: 2, senzaFirLocale: 1 })
      ).toBe('copie-rentri:3.2.1')
    })
  })

  describe('vista delle copie senza FIR locale', () => {
    const copie = [{ numeroFir: 'X1', identificativoEnte: 'e1', ruolo: 'PRODUTTORE' as const }]

    it('mai salvata (o scaduta) vale null, non un elenco vuoto: non si confonde con «nessuna copia»', async () => {
      expect(await new VistaSenzaFirLocaleInMemoria().leggi(TENANT)).toBeNull()
    })

    it('in memoria: la firma dell ultimo avviso si salva e si rilegge per azienda', async () => {
      const v = new VistaSenzaFirLocaleInMemoria()
      expect(await v.leggiFirma(TENANT)).toBeNull()
      await v.salvaFirma(TENANT, 'copie-rentri:1.0.0')
      expect(await v.leggiFirma(TENANT)).toBe('copie-rentri:1.0.0')
      expect(await v.leggiFirma('altra')).toBeNull()
    })

    it('in memoria: salva sostituendo il giro prima, una per azienda', async () => {
      const v = new VistaSenzaFirLocaleInMemoria()
      await v.salva(TENANT, copie)
      await v.salva('altra', [])
      expect(await v.leggi(TENANT)).toEqual(copie)
      await v.salva(TENANT, [])
      expect(await v.leggi(TENANT)).toEqual([])
    })

    it('su Redis: chiave per azienda, JSON, scadenza di 7 giorni; un valore guasto vale vuoto', async () => {
      const dati = new Map<string, string>()
      const cliente = {
        set: jest.fn(async (k: string, v: string) => void dati.set(k, v)),
        get: jest.fn(async (k: string) => dati.get(k) ?? null),
      }
      const v = new VistaSenzaFirLocaleRedis(() => cliente as any)
      await v.salva(TENANT, copie)
      expect(cliente.set).toHaveBeenCalledWith(
        chiaveVistaSenzaFirLocale(TENANT),
        JSON.stringify(copie),
        'EX',
        TTL_VISTA_SENZA_FIR_S
      )
      expect(TTL_VISTA_SENZA_FIR_S).toBe(7 * 24 * 3600)
      expect(await v.leggi(TENANT)).toEqual(copie)
      dati.set(chiaveVistaSenzaFirLocale(TENANT), '{non json')
      expect(await v.leggi(TENANT)).toBeNull()
      expect(await v.leggi('altra')).toBeNull()
    })

    it('su Redis: la firma sta in una chiave a parte, con una scadenza lunga', async () => {
      const dati = new Map<string, string>()
      const cliente = {
        set: jest.fn(async (k: string, v: string) => void dati.set(k, v)),
        get: jest.fn(async (k: string) => dati.get(k) ?? null),
      }
      const v = new VistaSenzaFirLocaleRedis(() => cliente as any)
      expect(await v.leggiFirma(TENANT)).toBeNull()
      await v.salvaFirma(TENANT, 'copie-rentri:2.0.1')
      expect(cliente.set).toHaveBeenCalledWith(
        chiaveFirmaAvviso(TENANT),
        'copie-rentri:2.0.1',
        'EX',
        TTL_FIRMA_AVVISO_S
      )
      expect(await v.leggiFirma(TENANT)).toBe('copie-rentri:2.0.1')
      expect(chiaveFirmaAvviso(TENANT)).not.toBe(chiaveVistaSenzaFirLocale(TENANT))
    })
  })

  describe('conteggio dei giri digitali incompleti', () => {
    it('in memoria: incrementa, azzera, per azienda', async () => {
      const v = new VistaSenzaFirLocaleInMemoria()
      expect(await v.incrementaGiriIncompleti(TENANT)).toBe(1)
      expect(await v.incrementaGiriIncompleti(TENANT)).toBe(2)
      expect(await v.incrementaGiriIncompleti('altra')).toBe(1)
      await v.azzeraGiriIncompleti(TENANT)
      expect(await v.incrementaGiriIncompleti(TENANT)).toBe(1)
    })

    it('su Redis: INCR con scadenza, DEL all azzeramento', async () => {
      const cliente = {
        incr: jest.fn().mockResolvedValue(3),
        expire: jest.fn().mockResolvedValue(1),
        del: jest.fn().mockResolvedValue(1),
      }
      const v = new VistaSenzaFirLocaleRedis(() => cliente as any)
      expect(await v.incrementaGiriIncompleti(TENANT)).toBe(3)
      expect(cliente.incr).toHaveBeenCalledWith(chiaveGiriIncompleti(TENANT))
      expect(cliente.expire).toHaveBeenCalledWith(chiaveGiriIncompleti(TENANT), expect.any(Number))
      await v.azzeraGiriIncompleti(TENANT)
      expect(cliente.del).toHaveBeenCalledWith(chiaveGiriIncompleti(TENANT))
    })

    it('la soglia e di 4 giri (24 ore con il giro ogni 6)', () => {
      expect(SOGLIA_GIRI_DIGITALI_INCOMPLETI).toBe(4)
    })

    it('segnaGiro del use case: giro completo azzera, incompleto conta; un guasto di Redis vale 0', async () => {
      const vista = new VistaSenzaFirLocaleInMemoria()
      const uc = new AggiornaCopieRentriUseCase(
        {} as any,
        {} as any,
        new CopieRentriInMemoria(),
        prisma,
        logger,
        vista
      )
      expect(await uc.segnaGiro(TENANT, false)).toBe(1)
      expect(await uc.segnaGiro(TENANT, false)).toBe(2)
      expect(await uc.segnaGiro(TENANT, true)).toBe(0)
      expect(await uc.segnaGiro(TENANT, false)).toBe(1)
      const rotto = new AggiornaCopieRentriUseCase(
        {} as any,
        {} as any,
        new CopieRentriInMemoria(),
        prisma,
        logger,
        new VistaSenzaFirLocaleNonDisponibile()
      )
      expect(await rotto.segnaGiro(TENANT, false)).toBe(0)
    })
  })

  describe('avviso: nessuna chiamata a Redis dentro la transazione del database', () => {
    it('legge prima, scrive la firma solo dopo il commit', async () => {
      const eventi: string[] = []
      const vista = {
        leggi: jest.fn(async () => (eventi.push('leggi'), [])),
        leggiFirma: jest.fn(async () => (eventi.push('leggiFirma'), null)),
        salvaFirma: jest.fn(async () => void eventi.push('salvaFirma')),
        salva: jest.fn(),
      }
      const tx = {
        $executeRaw: jest.fn(async () => void eventi.push('lock')),
        firCopiaRentri: { count: jest.fn().mockResolvedValue(1) },
        firCopiaCartaceaRentri: { count: jest.fn().mockResolvedValue(0) },
        notification: {
          findFirst: jest.fn().mockResolvedValue(null),
          createMany: jest.fn(async () => void eventi.push('createMany')),
          updateMany: jest.fn(),
        },
        user: { findMany: jest.fn().mockResolvedValue([{ id: 'u1' }]) },
      }
      const db = {
        $transaction: jest.fn(async (fn: (t: unknown) => Promise<unknown>) => {
          eventi.push('tx-inizio')
          const r = await fn(tx)
          eventi.push('commit')
          return r
        }),
      }
      const a = new AvvisoCopieRentri(db as any, vista as any, logger)
      expect(await a.valuta(TENANT)).toBe(1)
      expect(eventi).toEqual([
        'leggi',
        'leggiFirma',
        'tx-inizio',
        'lock',
        'createMany',
        'commit',
        'salvaFirma',
      ])
    })

    it('se il commit fallisce la firma non si salva', async () => {
      const vista = {
        leggi: jest.fn().mockResolvedValue([]),
        leggiFirma: jest.fn().mockResolvedValue(null),
        salvaFirma: jest.fn(),
      }
      const tx = {
        $executeRaw: jest.fn(),
        firCopiaRentri: { count: jest.fn().mockResolvedValue(1) },
        firCopiaCartaceaRentri: { count: jest.fn().mockResolvedValue(0) },
        notification: {
          findFirst: jest.fn().mockResolvedValue(null),
          createMany: jest.fn(),
          updateMany: jest.fn(),
        },
        user: { findMany: jest.fn().mockResolvedValue([{ id: 'u1' }]) },
      }
      const db = {
        $transaction: jest.fn(async (fn: (t: unknown) => Promise<unknown>) => {
          await fn(tx)
          throw new Error('commit fallito')
        }),
      }
      const a = new AvvisoCopieRentri(db as any, vista as any, logger)
      await expect(a.valuta(TENANT)).rejects.toThrow('commit fallito')
      expect(vista.salvaFirma).not.toHaveBeenCalled()
    })
  })

  describe('Redis non disponibile: mai una memoria locale che diverge', () => {
    it('la vista senza Redis non salva e non legge: lancia', async () => {
      const v = new VistaSenzaFirLocaleNonDisponibile()
      await expect(v.salva(TENANT, [])).rejects.toThrow(/Redis/)
      await expect(v.leggi(TENANT)).rejects.toThrow(/Redis/)
      await expect(v.leggiFirma(TENANT)).rejects.toThrow(/Redis/)
      await expect(v.salvaFirma(TENANT, 'x')).rejects.toThrow(/Redis/)
    })

    it('la vista su Redis lancia quando Redis e giu (non finge un elenco vuoto)', async () => {
      const cliente = {
        get: jest.fn().mockRejectedValue(new Error('ECONNREFUSED')),
        set: jest.fn().mockRejectedValue(new Error('ECONNREFUSED')),
      }
      const v = new VistaSenzaFirLocaleRedis(() => cliente as any)
      await expect(v.leggi(TENANT)).rejects.toThrow('ECONNREFUSED')
      await expect(v.salva(TENANT, [])).rejects.toThrow('ECONNREFUSED')
    })

    it('senzaFirLocale del use case: elenco vuoto e un avviso, mai un errore', async () => {
      const uc = new AggiornaCopieRentriUseCase(
        {} as any,
        {} as any,
        new CopieRentriInMemoria(),
        prisma,
        logger,
        new VistaSenzaFirLocaleNonDisponibile()
      )
      logger.warn.mockClear()
      expect(await uc.senzaFirLocale(TENANT)).toEqual([])
      expect(logger.warn).toHaveBeenCalled()
    })

    it('il giro con Redis giu non avvisa (i conteggi non sarebbero quelli veri) e non fallisce', async () => {
      const firRepo = { findByRentriNumeroFir: jest.fn().mockResolvedValue(null) }
      const client = {
        elencaCopieDigitaliPerSoggetto: jest.fn().mockResolvedValue({ risultati: [], paging }),
      }
      const avvisi = { valuta: jest.fn() }
      const uc = new AggiornaCopieRentriUseCase(
        firRepo as any,
        client as any,
        new CopieRentriInMemoria(),
        prisma,
        logger,
        new VistaSenzaFirLocaleNonDisponibile(),
        avvisi as any
      )
      await expect(uc.execute(TENANT)).resolves.toMatchObject({ lette: 0 })
      expect(avvisi.valuta).not.toHaveBeenCalled()
    })
  })

  describe('giro delle copie digitali', () => {
    function costruisci(firs: FIR[], risultati: unknown[]) {
      const firRepo = {
        findById: jest.fn(async (id: string) => firs.find(f => f.id === id) ?? null),
        findByRentriNumeroFir: jest.fn(
          async (_t: string, n: string) => firs.find(f => f.rentriNumeroFir === n) ?? null
        ),
      }
      const client = {
        elencaCopieDigitaliPerSoggetto: jest.fn().mockResolvedValue({ risultati, paging }),
      }
      const vista = new VistaSenzaFirLocaleInMemoria()
      const avvisi = { valuta: jest.fn().mockResolvedValue(0) }
      const uc = new AggiornaCopieRentriUseCase(
        firRepo as any,
        client as any,
        new CopieRentriInMemoria(),
        prisma,
        logger,
        vista,
        avvisi as any
      )
      return { uc, vista, avvisi, client }
    }
    const orfana = {
      identificativo: 'copia-9',
      numero_fir: 'ZZZZZ000009ZZ',
      produttore: { identificativo: CF, data_conferma: null },
    }

    it('un giro completo salva la vista delle copie senza FIR locale e chiede l avviso', async () => {
      const { uc, vista, avvisi } = costruisci([fir()], [orfana])
      await uc.execute(TENANT)
      expect(await vista.leggi(TENANT)).toEqual([
        { numeroFir: 'ZZZZZ000009ZZ', identificativoEnte: 'copia-9', ruolo: 'PRODUTTORE' },
      ])
      expect(await uc.senzaFirLocale(TENANT)).toHaveLength(1)
      expect(avvisi.valuta).toHaveBeenCalledTimes(1)
      expect(avvisi.valuta).toHaveBeenCalledWith(TENANT, undefined)
    })

    it('la vista e sostituita a ogni giro: l orfana scomparsa non resta', async () => {
      const { uc, vista } = costruisci([fir()], [])
      await vista.salva(TENANT, [
        { numeroFir: 'VECCHIA', identificativoEnte: 'v', ruolo: 'PRODUTTORE' },
      ])
      await uc.execute(TENANT)
      expect(await vista.leggi(TENANT)).toEqual([])
    })

    it('la lettura di un solo FIR (azione dell utente) non tocca la vista e non avvisa', async () => {
      const f = fir()
      const { uc, vista, avvisi } = costruisci([f], [orfana])
      await vista.salva(TENANT, [
        { numeroFir: 'PRIMA', identificativoEnte: 'p', ruolo: 'PRODUTTORE' },
      ])
      await uc.execute(TENANT, { firId: f.id })
      expect((await vista.leggi(TENANT))?.map(c => c.numeroFir)).toEqual(['PRIMA'])
      expect(avvisi.valuta).not.toHaveBeenCalled()
    })

    it('un giro parziale (400/403/404 assorbito) NON sovrascrive la vista e NON avvisa', async () => {
      const f = fir()
      const { uc, vista, avvisi, client } = costruisci([f], [orfana])
      await vista.salva(TENANT, [
        { numeroFir: 'PRIMA', identificativoEnte: 'p', ruolo: 'PRODUTTORE' },
      ])
      client.elencaCopieDigitaliPerSoggetto.mockRejectedValue(
        Object.assign(new Error('vietato'), { status: 403 })
      )
      const esito = await uc.execute(TENANT)
      expect(esito.completo).toBe(false)
      expect((await vista.leggi(TENANT))?.map(c => c.numeroFir)).toEqual(['PRIMA'])
      expect(avvisi.valuta).not.toHaveBeenCalled()
    })

    it('un giro completo e marcato completo', async () => {
      const { uc } = costruisci([fir()], [])
      expect((await uc.execute(TENANT)).completo).toBe(true)
    })

    it('con avvisa:false salva la vista ma non avvisa; avvisa() lo fa una volta, senza lanciare', async () => {
      const { uc, vista, avvisi } = costruisci([fir()], [orfana])
      await uc.execute(TENANT, { avvisa: false })
      expect(await vista.leggi(TENANT)).toHaveLength(1)
      expect(avvisi.valuta).not.toHaveBeenCalled()
      await uc.avvisa(TENANT)
      expect(avvisi.valuta).toHaveBeenCalledTimes(1)
      avvisi.valuta.mockRejectedValue(new Error('db giu'))
      await expect(uc.avvisa(TENANT)).resolves.toBeUndefined()
    })

    it('se la vista non si salva (Redis giu) il giro e parziale: nessun avviso', async () => {
      const { uc, avvisi } = costruisci([fir()], [orfana])
      const vistaRotta = new VistaSenzaFirLocaleNonDisponibile()
      const rotto = new AggiornaCopieRentriUseCase(
        {
          findByRentriNumeroFir: jest.fn().mockResolvedValue(null),
        } as any,
        {
          elencaCopieDigitaliPerSoggetto: jest
            .fn()
            .mockResolvedValue({ risultati: [orfana], paging }),
        } as any,
        new CopieRentriInMemoria(),
        prisma,
        logger,
        vistaRotta,
        avvisi as any
      )
      expect((await rotto.execute(TENANT)).completo).toBe(false)
      expect(avvisi.valuta).not.toHaveBeenCalled()
      void uc
    })

    it('un guasto dell avviso non fa fallire il giro', async () => {
      const { uc, avvisi } = costruisci([fir()], [orfana])
      avvisi.valuta.mockRejectedValue(new Error('db giu'))
      await expect(uc.execute(TENANT)).resolves.toMatchObject({ lette: 1 })
      expect(logger.warn).toHaveBeenCalled()
    })
  })

  describe('giro delle copie cartacee', () => {
    function costruisci() {
      const client = {
        elencaCopieCartaceePerSoggetto: jest.fn().mockResolvedValue({ risultati: [], paging }),
      }
      const avvisi = { valuta: jest.fn().mockResolvedValue(0) }
      const uc = new AggiornaCopieCartaceeRentriUseCase(
        { findByRentriNumeroFir: jest.fn() } as any,
        client as any,
        new CopieCartaceeRentriInMemoria(),
        prisma,
        logger,
        avvisi as any
      )
      return { uc, avvisi }
    }

    it('un giro parziale (403 assorbito) e marcato non completo e non avvisa', async () => {
      const { uc, avvisi } = costruisci()
      const client = (uc as any).copieClient
      client.elencaCopieCartaceePerSoggetto.mockRejectedValue(
        Object.assign(new Error('vietato'), { status: 403 })
      )
      const esito = await uc.execute(TENANT)
      expect(esito.completo).toBe(false)
      expect(avvisi.valuta).not.toHaveBeenCalled()
    })

    it('con avvisa:false non avvisa; avvisa() si', async () => {
      const { uc, avvisi } = costruisci()
      expect((await uc.execute(TENANT, { avvisa: false })).completo).toBe(true)
      expect(avvisi.valuta).not.toHaveBeenCalled()
      await uc.avvisa(TENANT)
      expect(avvisi.valuta).toHaveBeenCalledWith(TENANT, undefined)
    })

    it('un giro completo chiede l avviso; con il numero FIR no', async () => {
      const { uc, avvisi } = costruisci()
      await uc.execute(TENANT, { numeroFir: NUMERO })
      expect(avvisi.valuta).not.toHaveBeenCalled()
      await uc.execute(TENANT)
      expect(avvisi.valuta).toHaveBeenCalledWith(TENANT, undefined)
    })

    it('un guasto dell avviso non fa fallire il giro', async () => {
      const { uc, avvisi } = costruisci()
      avvisi.valuta.mockRejectedValue(new Error('db giu'))
      await expect(uc.execute(TENANT)).resolves.toMatchObject({ lette: 0 })
    })
  })
})
