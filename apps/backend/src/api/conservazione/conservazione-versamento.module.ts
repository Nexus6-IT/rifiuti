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
import { RiconciliaVersamentiService } from '../../application/conservazione/riconcilia-versamenti.service'
import { AuthModule } from '../../auth/auth.module'
import { PrismaModule } from '../../infrastructure/database/prisma.module'
import { ConservazionePreparazioneJob } from '../../infrastructure/jobs/conservazione-preparazione.job'
import { ConservazioneRiconciliazioneJob } from '../../infrastructure/jobs/conservazione-riconciliazione.job'
import { ConservazioneVersamentoJob } from '../../infrastructure/jobs/conservazione-versamento.job'
import { RuoloEffettivoModule } from '../me/ruolo-effettivo.module'
import { ConservazioneConfigurazioneModule } from './conservazione-configurazione.module'
import { PreparaConservazioneController } from './prepara-conservazione.controller'

/**
 * Preparazione, versamento e riconciliazione dei pacchetti (C6, C8). «Prepara ora» (ADMIN), job di preparazione (ogni
 * ora), job di versamento (ogni minuto, spento di default: `CONSERVAZIONE_VERSAMENTI_ATTIVI`) e job di riconciliazione
 * (ogni 15 minuti, sempre acceso: chiude cio' che e' gia' partito, non versa nulla). Il modulo commerciale e'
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
    RiconciliaVersamentiService,
    ConservazionePreparazioneJob,
    ConservazioneVersamentoJob,
    ConservazioneRiconciliazioneJob,
  ],
  exports: [PreparaPacchettiService, ElaboraVersamentoService, RiconciliaVersamentiService],
})
export class ConservazioneVersamentoModule {}
