import type { FIR } from '../../domain/fir/aggregates/fir.aggregate'
import type { IFIRRepository } from '../../domain/fir/repositories/fir-repository.interface'
import { stessoNumeroFir } from '../../domain/rentri/numero-fir'
import type { PrismaService } from '../../infrastructure/persistence/prisma.service'
import { trovaFirIdPerNumeroVidimato } from './scorta/numero-vidimato-per-emissione'

/**
 * Il FIR dell'azienda con quel numero dell'ente o, se cartaceo di continuita', quello che ha consumato quel numero
 * dalla scorta dei vidimati. `numeroFir` e' gia' normalizzato. `null` se il formulario non e' in WasteFlow.
 */
export async function trovaFirPerNumeroEnte(
  firRepository: Pick<IFIRRepository, 'findByRentriNumeroFir' | 'findById'>,
  prisma: Pick<PrismaService, '$queryRaw'>,
  tenantId: string,
  numeroFir: string
): Promise<FIR | null> {
  const fir = await firRepository.findByRentriNumeroFir(tenantId, numeroFir)
  if (fir) return fir
  const firId = await trovaFirIdPerNumeroVidimato(prisma, tenantId, numeroFir)
  const consumatore = firId ? await firRepository.findById(firId) : null
  if (!consumatore || consumatore.tenantId !== tenantId) return null
  // Numero consumato ma non usato: il FIR si e' poi agganciato a un altro formulario, la copia non e' la sua.
  const { rentriNumeroFir } = consumatore
  return rentriNumeroFir && !stessoNumeroFir(rentriNumeroFir, numeroFir) ? null : consumatore
}
