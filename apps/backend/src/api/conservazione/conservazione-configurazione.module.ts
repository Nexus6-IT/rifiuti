import { Module } from '@nestjs/common'
import { CONSERVATORI } from '../../application/conservazione/conservatore.port'
import { ConfigurazioneConservazioneService } from '../../application/conservazione/configurazione-conservazione.service'
import { RegistroConservatori } from '../../application/conservazione/registro-conservatori'
import { AuthModule } from '../../auth/auth.module'
import { PrismaModule } from '../../infrastructure/database/prisma.module'
import { ConservatoreFake } from '../../infrastructure/conservazione/fake/conservatore-fake'
import { RuoloEffettivoModule } from '../me/ruolo-effettivo.module'
import { ConfigurazioneConservazioneController } from './configurazione-conservazione.controller'

/**
 * Configurazione della conservazione per azienda (C4) e registro dei conservatori. Ospita l'unico
 * `CONSERVATORI` (oggi solo il `fake`, rifiutato in produzione da `RegistroConservatori`: l'adattatore
 * reale si aggiunge qui) ed esporta registro e servizio ai moduli di versamento, lettura e avvisi.
 */
@Module({
  imports: [PrismaModule, AuthModule, RuoloEffettivoModule],
  controllers: [ConfigurazioneConservazioneController],
  providers: [
    { provide: CONSERVATORI, useFactory: () => [new ConservatoreFake()] },
    RegistroConservatori,
    ConfigurazioneConservazioneService,
  ],
  exports: [RegistroConservatori, ConfigurazioneConservazioneService],
})
export class ConservazioneConfigurazioneModule {}
