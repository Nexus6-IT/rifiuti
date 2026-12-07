import { LoggerService } from '../../core/logger/logger.service'
import { ScaricaXfirUseCase } from './scarica-xfir.use-case'
import { IXfirRentriRepository } from './xfir-rentri.port'
import { ILimiteRitentativiXfir, LimiteRitentativiXfirInMemoria } from './limite-ritentativi-xfir'

/**
 * Stati del formulario con cui il ciclo di vita si chiude presso l'ente: l'xFIR e' completo di tutte le firme.
 * `Accettato` (anche parziale per intero) e `RespintoAccettatoParzialmente`.
 */
const STATI_FINALI = new Set(['Accettato', 'RespintoAccettatoParzialmente'])

export function haEsitoFinale(stato: string | null | undefined): boolean {
  return !!stato && STATI_FINALI.has(stato)
}

/** Pausa minima fra due ritentativi sullo stesso FIR quando lo stato e' gia' finale ma manca l'xFIR in archivio. */
export const PAUSA_RITENTATIVO_XFIR_MS = 5 * 60 * 1000

/**
 * Download automatico dell'xFIR all'esito finale (FIR in viaggio, P9, T3). Si chiama dopo che lo stato letto
 * dall'ente e' stato applicato al FIR e salvato: se il FIR e' PASSATO a uno stato finale, scarica e archivia
 * l'xFIR. **Best effort**: un errore (ente giu', rete, xFIR non ancora pronto) non fa mai fallire l'operazione che
 * ha letto lo stato; si logga un avviso e l'utente puo' scaricarlo a mano.
 *
 * Scarica quando lo stato e' CAMBIATO verso uno finale, ma anche quando e' finale da prima e **non c'e' nessuna
 * versione archiviata con stato finale** (il primo tentativo era fallito: ente giu', xFIR non ancora rigenerato): il ritentativo e'
 * limitato a uno ogni {@link PAUSA_RITENTATIVO_XFIR_MS} per FIR, cosi' le riletture frequenti non martellano l'ente.
 *
 * I chiamanti usano {@link avvia}: il download NON allunga mai la risposta dell'operazione che ha letto lo stato.
 */
export class ArchiviaXfirAEsitoFinale {
  constructor(
    private readonly scarica: ScaricaXfirUseCase,
    private readonly archivio: IXfirRentriRepository,
    private readonly logger: LoggerService,
    private readonly pausaRitentativoMs: number = PAUSA_RITENTATIVO_XFIR_MS,
    /** Limite dei ritentativi: in produzione su Redis (condiviso fra istanze e riavvii), di norma in memoria nei test. */
    private readonly limite: ILimiteRitentativiXfir = new LimiteRitentativiXfirInMemoria()
  ) {
    this.logger.setContext('ArchiviaXfirAEsitoFinale')
  }

  /**
   * Lancia {@link dopoCambioStato} SENZA attenderlo: chi chiama risponde subito. Non lancia mai e non logga dati
   * personali (solo gli id e il messaggio dell'errore).
   */
  avvia(
    fir: { id: string; tenantId: string },
    statoPrima: string | null | undefined,
    statoDopo: string | null | undefined
  ): void {
    this.dopoCambioStato(fir, statoPrima, statoDopo).catch(errore => {
      this.logger.warn("Download automatico dell'xFIR non avviato", {
        firId: fir.id,
        tenantId: fir.tenantId,
        errore: errore instanceof Error ? errore.message : String(errore),
      })
    })
  }

  async dopoCambioStato(
    fir: { id: string; tenantId: string },
    statoPrima: string | null | undefined,
    statoDopo: string | null | undefined
  ): Promise<void> {
    if (!haEsitoFinale(statoDopo)) return
    try {
      if (statoPrima === statoDopo) {
        if (!(await this.limite.provaAcquisire(fir.tenantId, fir.id, this.pausaRitentativoMs)))
          return
        if (await this.archivio.haVersioneConStato(fir.tenantId, fir.id, [...STATI_FINALI])) {
          await this.limite.rilascia(fir.tenantId, fir.id)
          return
        }
      }
      await this.scarica.execute({ firId: fir.id, tenantId: fir.tenantId, origine: 'AUTOMATICO' })
      // Scaricato: la voce non serve piu' (e non si accumula).
      await this.limite.rilascia(fir.tenantId, fir.id)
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
