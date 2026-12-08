import { Module } from '@nestjs/common'
import { LetturaConservazioneService } from '../../application/conservazione/lettura-conservazione.service'
import { RiprovaPacchettoService } from '../../application/conservazione/riprova-pacchetto.service'
import { AuthModule } from '../../auth/auth.module'
import { PrismaModule } from '../../infrastructure/database/prisma.module'
import { RuoloEffettivoModule } from '../me/ruolo-effettivo.module'
import { ConservazioneConfigurazioneModule } from './conservazione-configurazione.module'
import { PacchettiConservazioneController } from './pacchetti-conservazione.controller'

/**
 * Lettura dei pacchetti, download di indice e rapporto, riepilogo, «Riprova» e «Annulla» (C7).
 * Non tocca i moduli di configurazione, versamento e avvisi.
 */
@Module({
  imports: [ConservazioneConfigurazioneModule, PrismaModule, AuthModule, RuoloEffettivoModule],
  controllers: [PacchettiConservazioneController],
  providers: [LetturaConservazioneService, RiprovaPacchettoService],
  exports: [LetturaConservazioneService, RiprovaPacchettoService],
})
export class ConservazioneLetturaModule {}
