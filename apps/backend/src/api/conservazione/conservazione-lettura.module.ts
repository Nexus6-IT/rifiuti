import { Module } from '@nestjs/common'
import { LetturaConservazioneService } from '../../application/conservazione/lettura-conservazione.service'
import { RiprovaPacchettoService } from '../../application/conservazione/riprova-pacchetto.service'
import { RiscaricaXfirService } from '../../application/conservazione/riscarica-xfir.service'
import { RentriSyncModule } from '../../application/rentri/rentri-sync.module'
import { ModuliAttiviModule } from '../../application/admin/moduli-attivi.module'
import { AuthModule } from '../../auth/auth.module'
import { PrismaModule } from '../../infrastructure/database/prisma.module'
import { RuoloEffettivoModule } from '../me/ruolo-effettivo.module'
import { ConservazioneConfigurazioneModule } from './conservazione-configurazione.module'
import { PacchettiConservazioneController } from './pacchetti-conservazione.controller'

/**
 * Lettura dei pacchetti, download di indice e rapporto, riepilogo, «Riprova» e «Annulla» (C7) e «Riscarica xFIR»
 * (G2 della pila 7: il caso d'uso di download arriva da `RentriSyncModule`, che lo esporta).
 * Non tocca i moduli di configurazione, versamento e avvisi.
 */
@Module({
  imports: [
    ConservazioneConfigurazioneModule,
    PrismaModule,
    AuthModule,
    RuoloEffettivoModule,
    ModuliAttiviModule,
    RentriSyncModule,
  ],
  controllers: [PacchettiConservazioneController],
  providers: [LetturaConservazioneService, RiprovaPacchettoService, RiscaricaXfirService],
  exports: [LetturaConservazioneService, RiprovaPacchettoService, RiscaricaXfirService],
})
export class ConservazioneLetturaModule {}
