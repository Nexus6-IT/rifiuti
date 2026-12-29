import { Module } from '@nestjs/common'
import { GiriCoordinateModule } from './giri-coordinate.module'
import { GiriPianificazioneModule } from './giri-pianificazione.module'
import { GiriZoneModule } from './giri-zone.module'

/** Pianificazione dei giri di raccolta. */
@Module({
  imports: [GiriCoordinateModule, GiriZoneModule, GiriPianificazioneModule],
})
export class GiriModule {}
