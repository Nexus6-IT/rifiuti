import { Module } from '@nestjs/common'
import { ModuliAttiviModule } from '../../application/admin/moduli-attivi.module'
import { ModuliAttiviService } from '../../application/admin/moduli-attivi.service'
import { EsclusioniConservazioneStore } from '../../application/conservazione/esclusioni-conservazione.store'
import { ElaboraVersamentoService } from '../../application/conservazione/elabora-versamento.service'
import {
  PreparaPacchettiService,
  VERIFICA_MODULO_CONSERVAZIONE,
  type VerificaModuloConservazione,
} from '../../application/conservazione/prepara-pacchetti.service'
import { AuthModule } from '../../auth/auth.module'
import { PrismaModule } from '../../infrastructure/database/prisma.module'
import { ConservazionePreparazioneJob } from '../../infrastructure/jobs/conservazione-preparazione.job'
import { ConservazioneVersamentoJob } from '../../infrastructure/jobs/conservazione-versamento.job'
import { RuoloEffettivoModule } from '../me/ruolo-effettivo.module'
import { ConservazioneConfigurazioneModule } from './conservazione-configurazione.module'
import { PreparaConservazioneController } from './prepara-conservazione.controller'

/**
 * Preparazione e versamento dei pacchetti (C6). «Prepara ora» (ADMIN), job di preparazione (ogni ora) e job di
 * versamento (ogni minuto, spento di default: `CONSERVAZIONE_VERSAMENTI_ATTIVI`). Il modulo commerciale e'
 * `conservazione`: `VERIFICA_MODULO_CONSERVAZIONE` e' il collegamento di C5 al catalogo dei moduli. I job sono
 * provider senza export, cosi' il loro `@Cron` non si registra due volte; l'unico `CONSERVATORI` e il registro stanno
 * in `ConservazioneConfigurazioneModule`.
 */
@Module({
  imports: [
    PrismaModule,
    AuthModule,
    RuoloEffettivoModule,
    ModuliAttiviModule,
    ConservazioneConfigurazioneModule,
  ],
  controllers: [PreparaConservazioneController],
  providers: [
    {
      provide: VERIFICA_MODULO_CONSERVAZIONE,
      inject: [ModuliAttiviService],
      useFactory: (moduli: ModuliAttiviService): VerificaModuloConservazione => ({
        attivo: async tenantId =>
          (await moduli.tenantConModulo([tenantId], 'conservazione')).has(tenantId),
      }),
    },
    PreparaPacchettiService,
    ElaboraVersamentoService,
    EsclusioniConservazioneStore,
    ConservazionePreparazioneJob,
    ConservazioneVersamentoJob,
  ],
  exports: [PreparaPacchettiService, ElaboraVersamentoService],
})
export class ConservazioneVersamentoModule {}
