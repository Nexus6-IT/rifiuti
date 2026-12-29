import { ConfigModule } from '@nestjs/config'
import { Test } from '@nestjs/testing'
import { CalcoloCoordinateService } from '../application/giri/coordinate/calcolo-coordinate.service'
import { ReferenceDataModule } from '../application/reference-data/reference-data.module'
import { GiriCoordinateModule } from './giri-coordinate.module'

describe('GiriCoordinateModule (DI wiring)', () => {
  it('risolve il job insieme al modulo dei dati di riferimento', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true }),
        ReferenceDataModule,
        GiriCoordinateModule,
      ],
    }).compile()

    expect(moduleRef.get(CalcoloCoordinateService, { strict: false })).toBeDefined()

    await moduleRef.close()
  })
})
