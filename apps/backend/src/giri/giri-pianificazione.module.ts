import { Module } from '@nestjs/common'
import { PianificazioneController } from '../api/giri/pianificazione.controller'
import { RuoloEffettivoModule } from '../api/me/ruolo-effettivo.module'
import { PushCampoService } from '../application/campo/push-campo.service'
import { CaricaInputRepository } from '../application/giri/pianificazione/carica-input.repository'
import { ConfermaGiriService } from '../application/giri/pianificazione/conferma-giri.service'
import { PianificazioneGiriService } from '../application/giri/pianificazione/pianificazione-giri.service'
import { NOTIFICA_GIRO } from '../application/ritiri/notifica-giro.porta'
import { AuthModule } from '../auth/auth.module'
import { CampoModule } from '../campo/campo.module'
import { PrismaModule } from '../infrastructure/persistence/prisma.module'

/** Proposta, valutazione e conferma dei giri. */
@Module({
  imports: [PrismaModule, AuthModule, RuoloEffettivoModule, CampoModule],
  controllers: [PianificazioneController],
  providers: [
    CaricaInputRepository,
    PianificazioneGiriService,
    ConfermaGiriService,
    // Avviso push «giro modificato», come in RitiriModule: spento se mancano le chiavi VAPID.
    { provide: NOTIFICA_GIRO, useExisting: PushCampoService },
  ],
})
export class GiriPianificazioneModule {}
