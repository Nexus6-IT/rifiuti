/** Migration dei comuni sostituiti contro un Postgres reale. */
import { PrismaClient } from '@prisma/client'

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
})
