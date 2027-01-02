import { of } from 'rxjs'
import * as Sentry from '@sentry/node'
import { ReferenceDataSeederService } from './reference-data-seeder.service'
import { parseCsv } from './csv.util'
import { ReferenceDataConfig } from './reference-data.config'

jest.mock('@sentry/node', () => ({ captureException: jest.fn() }))

describe('csv.util', () => {
  it('parsa righe con separatore ; e gestisce le virgolette', () => {
    const rows = parseCsv('a;b;c\n"x;y";z;w', ';')
    expect(rows[0]).toEqual(['a', 'b', 'c'])
    expect(rows[1]).toEqual(['x;y', 'z', 'w'])
  })
})

describe('ReferenceDataSeederService', () => {
  let http: any
  let prisma: any
  let logger: any
  let config: ReferenceDataConfig

  const baseSource = { separator: ';', hasHeader: true, localFile: null as string | null }

  beforeEach(() => {
    jest.clearAllMocks()
    http = { get: jest.fn() }
    prisma = {
      atecoCode: { upsert: jest.fn().mockResolvedValue({}), count: jest.fn().mockResolvedValue(0) },
      istatNazione: {
        upsert: jest.fn().mockResolvedValue({}),
        count: jest.fn().mockResolvedValue(0),
      },
      istatProvincia: {
        upsert: jest.fn().mockResolvedValue({}),
        count: jest.fn().mockResolvedValue(0),
      },
      istatComune: {
        findMany: jest.fn().mockResolvedValue([]),
        upsert: jest.fn().mockResolvedValue({}),
        count: jest.fn().mockResolvedValue(0),
      },
      cERCode: { upsert: jest.fn().mockResolvedValue({}), count: jest.fn().mockResolvedValue(0) },
      coordinateComune: {
        findMany: jest.fn().mockResolvedValue([]),
        upsert: jest.fn().mockResolvedValue({}),
        count: jest.fn().mockResolvedValue(0),
      },
    }
    logger = { setContext: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() }
    config = {
      ateco: { url: null, ...baseSource },
      nazioni: { url: null, ...baseSource },
      province: { url: null, ...baseSource },
      comuni: { url: null, ...baseSource },
      cer: { url: null, ...baseSource, separator: ',' },
      coordinateComuni: { url: null, ...baseSource },
      seedOnBootIfEmpty: false,
    }
  })

  function make() {
    return new ReferenceDataSeederService(http, prisma, config, logger)
  }

  it.each(['riuscito', 'fallito'])('inCorso resta vero fino alla fine del seed %s', async esito => {
    config.seedOnBootIfEmpty = true
    let chiudi!: () => void
    prisma.coordinateComune.count.mockReturnValue(
      new Promise((ok, ko) => {
        chiudi = () => (esito === 'riuscito' ? ok(0) : ko(new Error('database spento')))
      })
    )
    const seeder = make()
    expect(seeder.inCorso).toBe(false)
    await seeder.onModuleInit()
    expect(seeder.inCorso).toBe(true)
    chiudi()
    await new Promise(r => setTimeout(r, 20))
    expect(seeder.inCorso).toBe(false)
  })

  it('senza seed all’avvio non è mai in corso', async () => {
    const seeder = make()
    await seeder.onModuleInit()
    expect(seeder.inCorso).toBe(false)
  })

  it('seedComuni: scarica, salta header e fa upsert per ogni riga', async () => {
    config.comuni.url = 'https://example/comuni.csv'
    http.get.mockReturnValue(
      of({
        data: 'codice;nome;sigla;catastale;cap\n058091;Roma;RM;H501;00100\n015146;Milano;MI;F205;20100\n',
      })
    )

    const n = await make().seedComuni()

    expect(n).toBe(2)
    expect(prisma.istatComune.upsert).toHaveBeenCalledTimes(2)
    const firstArg = prisma.istatComune.upsert.mock.calls[0][0]
    expect(firstArg.where).toEqual({ code: '058091' })
    expect(firstArg.create).toMatchObject({
      code: '058091',
      name: 'Roma',
      provinciaSigla: 'RM',
      codiceCatastale: 'H501',
      cap: '00100',
    })
  })

  it('salta il dataset se la sorgente non è configurata (nessun errore)', async () => {
    const n = await make().seedComuni()
    expect(n).toBe(0)
    expect(http.get).not.toHaveBeenCalled()
    expect(prisma.istatComune.upsert).not.toHaveBeenCalled()
  })

  it('il reseed CSV non sovrascrive fonte/presenteInRentri di una riga già allineata da RENTRI', async () => {
    const store = new Map<string, any>()
    store.set('15 01 01', {
      code: '15 01 01',
      description: 'vecchia',
      isPericoloso: false,
      category: '15',
      subcategory: '01',
      fonte: 'rentri',
      presenteInRentri: false,
      rimossoDaRentriAl: new Date('2026-01-01'),
    })

    prisma.cERCode.upsert = jest.fn(async ({ where, create, update }: any) => {
      const esistente = store.get(where.code)
      const risultato = esistente ? { ...esistente, ...update } : { ...create }
      store.set(where.code, risultato)
      return risultato
    })

    config.cer.url = 'https://example/cer.csv'
    http.get.mockReturnValue(
      of({
        data: 'code,description,isPericoloso,category,subcategory\n15 01 01,Imballaggi in carta e cartone (CSV),false,15,01\n',
      })
    )

    await make().seedCer()

    const riga = store.get('15 01 01')
    expect(riga.fonte).toBe('rentri') // non sovrascritto dal reseed CSV
    expect(riga.presenteInRentri).toBe(false) // non sovrascritto dal reseed CSV
    expect(riga.description).toBe('Imballaggi in carta e cartone (CSV)') // la descrizione la aggiorna comunque (comportamento invariato)
  })

  describe('coordinate dei comuni', () => {
    const CSV = 'code;lat;lon\n058091;41.893056;12.482778\n015146;45.466944;9.190000\n'

    beforeEach(() => {
      config.coordinateComuni.url = 'https://example/coordinate-comuni.csv'
      http.get.mockReturnValue(of({ data: CSV }))
    })

    it('tabella vuota: upsert di tutte le righe con la fonte', async () => {
      await make().seedIfEmpty()

      expect(prisma.coordinateComune.upsert).toHaveBeenCalledTimes(2)
      const valori = { latitudine: '41.893056', longitudine: '12.482778', fonte: 'wikidata-cc0' }
      expect(prisma.coordinateComune.upsert.mock.calls[0][0]).toEqual({
        where: { codiceIstat: '058091' },
        create: { codiceIstat: '058091', ...valori },
        update: valori,
      })
    })

    const presenti = (...codici: string[]) =>
      prisma.coordinateComune.findMany.mockResolvedValue(
        codici.map(codiceIstat => ({ codiceIstat }))
      )

    it('tabella con meno righe del CSV (seed interrotto): si completa con le sole mancanti', async () => {
      presenti('058091')

      await make().seedIfEmpty()

      expect(prisma.coordinateComune.upsert.mock.calls.map((c: any) => c[0].where)).toEqual([
        { codiceIstat: '015146' },
      ])
    })

    it('un codice nuovo entra anche se la tabella ha gia’ tante righe quante il CSV', async () => {
      presenti('058091', '041033', '041060')

      await make().seedIfEmpty()

      expect(prisma.coordinateComune.upsert.mock.calls.map((c: any) => c[0].where)).toEqual([
        { codiceIstat: '015146' },
      ])
    })

    it('le righe scartate o ripetute non fanno ripetere il seed a ogni avvio', async () => {
      http.get.mockReturnValue(
        of({ data: `${CSV}058091;41.893056;12.482778\n001001;nord;7.000000\n` })
      )
      presenti('058091', '015146')

      await make().seedIfEmpty()

      expect(prisma.coordinateComune.upsert).not.toHaveBeenCalled()
    })

    it('tabella piena: nessuna scrittura', async () => {
      presenti('058091', '015146', '041033')

      await make().seedIfEmpty()

      expect(prisma.coordinateComune.upsert).not.toHaveBeenCalled()
    })

    it('riga non valida: scartata e contata nel log, le altre caricate', async () => {
      http.get.mockReturnValue(
        of({
          data: `${CSV}001001;nord;7.000000\n001002;45.000000;\n001003;95.000000;7.000000\n`,
        })
      )

      await expect(make().seedCoordinateComuni()).resolves.toBe(2)

      expect(prisma.coordinateComune.upsert).toHaveBeenCalledTimes(2)
      expect(logger.warn).toHaveBeenCalledWith(
        'Coordinate dei comuni: 3 righe scartate perché non valide'
      )
    })
  })

  describe('comuni aggiunti al CSV dopo il primo seed', () => {
    const CSV = 'h\n058091;Roma;RM;H501;00100\n099030;Montecopiolo;RN;F478;47868\n'
    const presenti = (...codici: string[]) =>
      prisma.istatComune.findMany.mockResolvedValue(
        codici.map(code => ({ code, sostituitoDa: null }))
      )

    beforeEach(() => {
      config.comuni.url = 'https://example/comuni.csv'
      http.get.mockReturnValue(of({ data: CSV }))
    })

    it.each([
      ['meno righe', ['058091']],
      ['tante righe quante il CSV, ma con un codice superato', ['058091', '041033']],
      ['piu’ righe del CSV', ['058091', '041033', '041060']],
    ])('entrano all’avvio con %s in tabella', async (_caso, codici) => {
      presenti(...codici)

      await make().seedIfEmpty()

      expect(prisma.istatComune.upsert.mock.calls.map((c: any) => c[0].where)).toEqual([
        { code: '099030' },
      ])
    })

    it('codici del CSV gia’ tutti presenti: nessuna scrittura', async () => {
      presenti('058091', '099030', '041033')

      await make().seedIfEmpty()

      expect(prisma.istatComune.upsert).not.toHaveBeenCalled()
    })

    describe('sostituitoDa', () => {
      const CON_SOSTITUZIONE =
        'h\n041033;Montecopiolo;PU;F478;61014;099030\n099030;Montecopiolo;RN;F478;47868;\n058091;Roma;RM;H501;00100;\n'
      const inTabella = (...righe: Array<[string, string | null]>) =>
        prisma.istatComune.findMany.mockResolvedValue(
          righe.map(([code, sostituitoDa]) => ({ code, sostituitoDa }))
        )
      const scritti = () =>
        prisma.istatComune.upsert.mock.calls.map((c: any) => [
          c[0].where.code,
          c[0].create.sostituitoDa,
          c[0].update.sostituitoDa,
        ])

      beforeEach(() => http.get.mockReturnValue(of({ data: CON_SOSTITUZIONE })))

      it('all’avvio allinea solo le righe presenti che differiscono dal CSV', async () => {
        inTabella(['041033', null], ['099030', null], ['058091', null])

        await make().seedIfEmpty()

        expect(scritti()).toEqual([['041033', '099030', '099030']])
      })

      it('toglie una sostituzione che il CSV non dichiara più', async () => {
        inTabella(['041033', '099030'], ['099030', null], ['058091', '099030'])

        await make().seedIfEmpty()

        expect(scritti()).toEqual([['058091', null, null]])
      })

      it.each(['nota libera', '1234567', '09903'])(
        'una sesta colonna che non è un codice (%s) non è una sostituzione',
        async valore => {
          http.get.mockReturnValue(of({ data: `h\n058091;Roma;RM;H501;00100;${valore}\n` }))
          inTabella(['058091', null])
          await make().seedIfEmpty()
          expect(prisma.istatComune.upsert).not.toHaveBeenCalled()

          await make().seedComuni()
          expect(scritti()).toEqual([['058091', null, null]])
        }
      )

      it('un CSV esterno a 5 colonne vale come nessuna sostituzione', async () => {
        http.get.mockReturnValue(of({ data: 'h\n058091;Roma;RM;H501;00100\n' }))
        inTabella(['058091', null])
        await make().seedIfEmpty()
        expect(prisma.istatComune.upsert).not.toHaveBeenCalled()

        await make().seedComuni()
        expect(scritti()).toEqual([['058091', null, null]])
      })
    })

    it('un errore nel completamento arriva a Bugsink', async () => {
      prisma.istatComune.findMany.mockRejectedValue(new Error('database spento'))

      await make().seedIfEmpty()

      expect(Sentry.captureException).toHaveBeenCalledWith(expect.any(Error), {
        tags: { job: 'seedDatiDiRiferimento', dataset: 'comuni' },
      })
    })
  })

  it('seedIfEmpty popola solo i dataset vuoti', async () => {
    prisma.atecoCode.count.mockResolvedValue(5) // ateco già popolato → skip
    config.ateco.url = 'https://example/ateco.csv'
    config.nazioni.url = 'https://example/naz.csv'
    http.get.mockReturnValue(of({ data: 'h\n001;Italia;ITA\n' }))

    await make().seedIfEmpty()

    expect(prisma.atecoCode.upsert).not.toHaveBeenCalled() // ateco saltato
    expect(prisma.istatNazione.upsert).toHaveBeenCalled() // nazioni popolato
  })

  it('scheduledRefresh segnala a Bugsink un errore del refresh', async () => {
    const service = make()
    jest.spyOn(service, 'reseedAll').mockRejectedValue(new Error('rete'))
    await expect(service.scheduledRefresh()).resolves.toBeUndefined()
    expect(Sentry.captureException).toHaveBeenCalledWith(expect.any(Error), {
      tags: { job: 'scheduledRefresh' },
    })
  })

  it('un dataset che fallisce dentro safe() arriva a Bugsink con il nome del dataset', async () => {
    config.comuni.url = 'https://example/comuni.csv'
    http.get.mockImplementation(() => {
      throw new Error('rete')
    })
    await make().reseedAll('comuni')
    expect(Sentry.captureException).toHaveBeenCalledWith(expect.any(Error), {
      tags: { job: 'seedDatiDiRiferimento', dataset: 'comuni' },
    })
  })
})
