import { LoggerService } from '../../core/logger/logger.service'
import { ScaricaXfirUseCase } from './scarica-xfir.use-case'

/**
 * Stati del formulario con cui il ciclo di vita si chiude presso l'ente: l'xFIR e' completo di tutte le firme.
 * `Accettato` (anche parziale per intero) e `RespintoAccettatoParzialmente`.
 */
const STATI_FINALI = new Set(['Accettato', 'RespintoAccettatoParzialmente'])

export function haEsitoFinale(stato: string | null | undefined): boolean {
  return !!stato && STATI_FINALI.has(stato)
}

/**
 * Download automatico dell'xFIR all'esito finale (FIR in viaggio, P9, T3). Si chiama dopo che lo stato letto
 * dall'ente e' stato applicato al FIR e salvato: se il FIR e' PASSATO a uno stato finale, scarica e archivia
 * l'xFIR. **Best effort**: un errore (ente giu', rete, xFIR non ancora pronto) non fa mai fallire l'operazione che
 * ha letto lo stato; si logga un avviso e l'utente puo' scaricarlo a mano.
 */
export class ArchiviaXfirAEsitoFinale {
  constructor(
    private readonly scarica: ScaricaXfirUseCase,
    private readonly logger: LoggerService
  ) {
    this.logger.setContext('ArchiviaXfirAEsitoFinale')
  }

  async dopoCambioStato(
    fir: { id: string; tenantId: string },
    statoPrima: string | null | undefined,
    statoDopo: string | null | undefined
  ): Promise<void> {
    if (!haEsitoFinale(statoDopo) || statoPrima === statoDopo) return
    try {
      await this.scarica.execute({ firId: fir.id, tenantId: fir.tenantId, origine: 'AUTOMATICO' })
    } catch (errore) {
      this.logger.warn(
        "Download automatico dell'xFIR all'esito finale non riuscito: si potra' scaricare a mano",
        {
          firId: fir.id,
          tenantId: fir.tenantId,
          statoDopo,
          errore: errore instanceof Error ? errore.message : String(errore),
        }
      )
    }
  }
}
