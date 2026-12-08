/**
 * DI di AdminImportModule: col modulo vero il controller della riconciliazione riceve il client
 * di sistema (serve per il nome di chi ha sbloccato un lotto). Un provider mancante deve far
 * fallire l'avvio, non restituire `null`.
 */
import { ConfigModule } from '@nestjs/config'
import { Test } from '@nestjs/testing'
import { RiconciliazioneImportController } from '../../api/admin/riconciliazione-import.controller'
import { PrismaSistemaService } from '../../infrastructure/persistence/prisma-sistema.service'
import { AdminImportModule } from './admin-import.module'

describe('AdminImportModule (DI)', () => {
  it('il controller della riconciliazione ha il client di sistema definito', async () => {
    const ref = await Test.createTestingModule({
      imports: [ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true }), AdminImportModule],
    }).compile()
    const controller = ref.get(RiconciliazioneImportController)
    expect((controller as unknown as { sistema?: unknown }).sistema).toBeInstanceOf(
      PrismaSistemaService
    )
    await ref.close()
  })
})
