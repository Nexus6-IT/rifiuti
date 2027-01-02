/** Migration dei comuni sostituiti contro un Postgres reale. */
import { PrismaClient } from '@prisma/client'
import { of } from 'rxjs'
import { RisolutoreComuneIstat } from '../rentri/mappatura/risolutore-comune-istat'
import { ReferenceDataSeederService } from './reference-data-seeder.service'
import { ReferenceDataService } from './reference-data.service'

const url =
  process.env.DATABASE_URL ??
  'postgresql://wasteflow:wasteflow_ci@127.0.0.1:55438/wasteflow_ci?schema=public'

describe('istat_comuni.sostituito_da — Postgres reale', () => {
  const db = new PrismaClient({ datasourceUrl: url })
  afterAll(() => db.$disconnect())

  it('colonna facoltativa di 6 caratteri, senza valore predefinito', async () => {
    const righe = await db.$queryRawUnsafe(
      `SELECT data_type, character_maximum_length::int AS lunghezza, is_nullable, column_default
         FROM information_schema.columns
        WHERE table_name = 'istat_comuni' AND column_name = 'sostituito_da'`
    )
    expect(righe).toEqual([
      {
        data_type: 'character varying',
        lunghezza: 6,
        is_nullable: 'YES',
        column_default: null,
      },
    ])
  })

  it('all’avvio allinea una tabella già piena, senza sostituito_da', async () => {
    const codici = ['997201', '997202', '997203']
    await db.istatComune.deleteMany({ where: { code: { in: codici } } })
    await db.istatComune.createMany({
      data: codici.map(code => ({ code, name: `Prova ${code}`, provinciaSigla: 'ZZ' })),
    })
    const prima = await db.istatComune.findUnique({ where: { code: '997203' } })
    const csv = [
      'h',
      '997201;Prova 997201;ZZ;;;997202',
      '997202;Prova 997202;ZZ;;;',
      '997203;Prova 997203;ZZ;;;',
    ].join('\n')
    const assente = { url: null, localFile: '', separator: ';', hasHeader: true }
    const seeder = new ReferenceDataSeederService(
      { get: () => of({ data: csv }) } as never,
      db as never,
      {
        ateco: assente,
        nazioni: assente,
        province: assente,
        cer: assente,
        coordinateComuni: assente,
        comuni: { ...assente, url: 'https://example/comuni.csv' },
        seedOnBootIfEmpty: false,
      },
      { setContext: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() } as never
    )

    try {
      await seeder.seedIfEmpty()

      const dopo = await db.istatComune.findMany({
        where: { code: { in: codici } },
        orderBy: { code: 'asc' },
      })
      expect(dopo.map(c => c.sostituitoDa)).toEqual(['997202', null, null])
      // Le righe uguali al CSV non si riscrivono.
      expect(dopo[2].updatedAt).toEqual(prima?.updatedAt)
    } finally {
      await db.istatComune.deleteMany({ where: { code: { in: codici } } })
    }
  })

  describe('ricerche e risoluzione per nome', () => {
    // 'Colle Sostituito' passa da XA a XB; 'Fuso Uguale' cambia codice e tiene nome e provincia.
    const righe = [
      { code: '997211', name: 'Colle Sostituito', provinciaSigla: 'XA', sostituitoDa: '997212' },
      { code: '997212', name: 'Colle Sostituito', provinciaSigla: 'XB', sostituitoDa: null },
      { code: '997213', name: 'Fuso Uguale', provinciaSigla: 'XA', sostituitoDa: '997214' },
      { code: '997214', name: 'Fuso Uguale', provinciaSigla: 'XA', sostituitoDa: null },
    ]
    const codici = righe.map(r => r.code)
    const servizio = new ReferenceDataService(db as never)

    beforeAll(async () => {
      await db.istatComune.deleteMany({ where: { code: { in: codici } } })
      await db.istatComune.createMany({ data: righe })
    })
    afterAll(() => db.istatComune.deleteMany({ where: { code: { in: codici } } }))

    it('la ricerca per la scelta mostra solo i comuni attuali', async () => {
      const trovati = [
        ...(await servizio.searchComuni('Colle Sostituito')),
        ...(await servizio.searchComuni('Fuso Uguale')),
      ]
      expect(trovati.map(c => c.code)).toEqual(['997212', '997214'])
    })

    it.each([
      ['Colle Sostituito', 'XA', '997212'],
      ['Colle Sostituito', 'XB', '997212'],
      ['colle sostituito', undefined, '997212'],
      ['Fuso Uguale', 'XA', '997214'],
    ])('%s (%s) vale il codice %s', async (nome, sigla, atteso) => {
      expect((await servizio.findComuneByName(nome, sigla))?.code).toBe(atteso)
    })

    it('preferisce la riga attuale a quella superata', async () => {
      expect(await servizio.findComuneByName('Fuso Uguale')).toMatchObject({
        code: '997214',
        sostituitoDa: null,
      })
    })

    it('RENTRI riceve il codice del successore', async () => {
      const risolutore = new RisolutoreComuneIstat({ db } as never)
      expect(await risolutore.risolvi('Colle Sostituito', 'XA')).toBe('997212')
      expect(await risolutore.risolvi('Fuso Uguale', 'XA')).toBe('997214')
    })
  })
})
