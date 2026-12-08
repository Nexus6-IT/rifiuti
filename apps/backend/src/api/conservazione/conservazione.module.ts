import { Module } from '@nestjs/common'
import { ConservazioneAvvisiModule } from './conservazione-avvisi.module'
import { ConservazioneConfigurazioneModule } from './conservazione-configurazione.module'
import { ConservazioneLetturaModule } from './conservazione-lettura.module'
import { ConservazioneVersamentoModule } from './conservazione-versamento.module'

/**
 * Conservazione a norma tramite il conservatore del cliente (piano H). Aggrega i sotto-moduli, uno
 * per pezzo, cosi' i file delle onde successive restano disgiunti. Modulo commerciale `conservazione`
 * (`@RichiedeModulo`); l'interruttore vero e' `versamento_attivo` per azienda (spento di default).
 */
@Module({
  imports: [
    ConservazioneConfigurazioneModule,
    ConservazioneVersamentoModule,
    ConservazioneLetturaModule,
    ConservazioneAvvisiModule,
  ],
})
export class ConservazioneModule {}
