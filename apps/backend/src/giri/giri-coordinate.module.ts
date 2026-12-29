import { Module } from '@nestjs/common'
import { CoordinateController } from '../api/giri/coordinate.controller'
import { RuoloEffettivoModule } from '../api/me/ruolo-effettivo.module'
import { CalcoloCoordinateService } from '../application/giri/coordinate/calcolo-coordinate.service'
import { CoordinateSediRepository } from '../application/giri/coordinate/coordinate-sedi.repository'
import { CoordinateSediService } from '../application/giri/coordinate/coordinate-sedi.service'
import { GEOCODIFICA } from '../application/giri/coordinate/geocodifica.porta'
import { ReferenceDataModule } from '../application/reference-data/reference-data.module'
import { AuthModule } from '../auth/auth.module'
import { LimitatoreUnSecondo } from '../infrastructure/geocodifica/limitatore-un-secondo'
import { NominatimAdapter } from '../infrastructure/geocodifica/nominatim.adapter'
import { PrismaModule } from '../infrastructure/persistence/prisma.module'

/**
 * Coordinate delle sedi (geocodifica, centro del comune, punti manuali). Il job e il limitatore sono
 * provider senza export: una sola istanza, quindi un solo `@Cron` e una sola coda di richieste.
 */
@Module({
  imports: [PrismaModule, AuthModule, RuoloEffettivoModule, ReferenceDataModule],
  controllers: [CoordinateController],
  providers: [
    CoordinateSediRepository,
    CoordinateSediService,
    CalcoloCoordinateService,
    LimitatoreUnSecondo,
    { provide: GEOCODIFICA, useClass: NominatimAdapter },
  ],
})
export class GiriCoordinateModule {}
