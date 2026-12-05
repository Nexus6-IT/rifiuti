import { Module } from '@nestjs/common'
import { ArchivioImportatoService } from '../../application/migrazione/archivio/archivio-importato.service'
import { AuthModule } from '../../auth/auth.module'
import { PrismaModule } from '../../infrastructure/persistence/prisma.module'
import { ArchivioImportatoController } from './archivio-importato.controller'

/**
 * ArchivioImportatoModule: consultazione in sola lettura degli anni precedenti al taglio (I11).
 * Nessun provider di scrittura: l'archivio si carica solo con la CLI `migrazione:carica`.
 */
@Module({
  imports: [PrismaModule, AuthModule],
  controllers: [ArchivioImportatoController],
  providers: [ArchivioImportatoService],
})
export class ArchivioImportatoModule {}
