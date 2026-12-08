import { FIR } from '../../domain/fir/aggregates/fir.aggregate'
import {
  VistaSenzaFirLocaleInMemoria,
  VistaSenzaFirLocaleRedis,
  chiaveVistaSenzaFirLocale,
  firmaConteggi,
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
      expect(await v.leggi(TENANT)).toEqual([])
      expect(await v.leggi('altra')).toEqual([])
    })
  })

  describe('Redis non disponibile: mai una memoria locale che diverge', () => {
    it('la vista senza Redis non salva e non legge: lancia', async () => {
      const v = new VistaSenzaFirLocaleNonDisponibile()
      await expect(v.salva(TENANT, [])).rejects.toThrow(/Redis/)
      await expect(v.leggi(TENANT)).rejects.toThrow(/Redis/)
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
      return { uc, vista, avvisi }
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
      expect(avvisi.valuta).toHaveBeenCalledWith(TENANT)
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
      expect((await vista.leggi(TENANT)).map(c => c.numeroFir)).toEqual(['PRIMA'])
      expect(avvisi.valuta).not.toHaveBeenCalled()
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

    it('un giro completo chiede l avviso; con il numero FIR no', async () => {
      const { uc, avvisi } = costruisci()
      await uc.execute(TENANT, { numeroFir: NUMERO })
      expect(avvisi.valuta).not.toHaveBeenCalled()
      await uc.execute(TENANT)
      expect(avvisi.valuta).toHaveBeenCalledWith(TENANT)
    })

    it('un guasto dell avviso non fa fallire il giro', async () => {
      const { uc, avvisi } = costruisci()
      avvisi.valuta.mockRejectedValue(new Error('db giu'))
      await expect(uc.execute(TENANT)).resolves.toMatchObject({ lette: 0 })
    })
  })
})
