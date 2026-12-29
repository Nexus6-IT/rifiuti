import { Module } from '@nestjs/common'
import { RuoloEffettivoModule } from '../api/me/ruolo-effettivo.module'
import { ZoneController } from '../api/giri/zone.controller'
import { ComuniService } from '../application/giri/zone/comuni.service'
import { DepositiService } from '../application/giri/zone/depositi.service'
import { ZoneService } from '../application/giri/zone/zone.service'
import { ReferenceDataModule } from '../application/reference-data/reference-data.module'
import { AuthModule } from '../auth/auth.module'
import { PrismaModule } from '../infrastructure/persistence/prisma.module'

/** Zone di raccolta, mezzi per zona e depositi. */
@Module({
  imports: [PrismaModule, AuthModule, RuoloEffettivoModule, ReferenceDataModule],
  controllers: [ZoneController],
  providers: [ZoneService, DepositiService, ComuniService],
})
export class GiriZoneModule {}
