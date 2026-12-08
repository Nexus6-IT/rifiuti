import { Module } from '@nestjs/common'
import { ConservazioneConfigurazioneModule } from './conservazione-configurazione.module'

/** Scheletro vuoto (C4): lo riempie il pezzo che ne e' proprietario, senza toccare gli altri moduli. */
@Module({ imports: [ConservazioneConfigurazioneModule] })
export class ConservazioneVersamentoModule {}
