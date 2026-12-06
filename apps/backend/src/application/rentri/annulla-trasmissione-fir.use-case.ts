import { Injectable } from '@nestjs/common'
import { LoggerService } from '../../core/logger/logger.service'
import { verificaFirNonBloccato } from '../../domain/fir/guardia-invio-rentri'
import { IFIRRepository } from '../../domain/fir/repositories/fir-repository.interface'
import { DomainException } from '../../domain/shared/domain-exception'
import { RentriTrasmissioniClient } from '../../infrastructure/rentri/rentri-trasmissioni.client'
import { ModuliAttiviService } from '../admin/moduli-attivi.service'
import { ITrasmissioniRentriRepository, TrasmissioneRentri } from './trasmissioni-rentri.port'

/** Chi puo' annullare una trasmissione: l'operazione non e' reversibile presso l'ente (come la sostituzione eREGI E6). */
export const RUOLI_ANNULLA_TRASMISSIONE: readonly string[] = ['SUPER_ADMIN', 'ADMIN']

export interface ComandoAnnullaTrasmissione {
  trasmissioneId: string
  tenantId: string
  /** Ruolo EFFETTIVO dell'utente nell'azienda selezionata: solo un amministratore annulla. */
  ruolo: string
}

export interface EsitoAnnullaTrasmissione {
  trasmissione: TrasmissioneRentri
  /** `true` se l'ente la dava gia' per annullata: niente di nuovo da annullare, il registro si allinea. */
  giaAnnullataPressoEnte: boolean
}

/**
 * Annulla una trasmissione dei dati di un FIR pericoloso (`DELETE trasmissioni/operatore/{sito}/{id}/annulla`, FIR in
 * viaggio P12). L'operazione NON e' reversibile presso l'ente: chi la richiede deve averla confermata. Si annulla solo
 * una trasmissione `TRASMESSA` (le altre non hanno nulla da annullare presso l'ente). Se l'ente risponde 400 perche'
 * la trasmissione risulta gia' annullata, il registro locale si allinea senza errore.
 */
@Injectable()
export class AnnullaTrasmissioneFirUseCase {
  constructor(
    private readonly firRepository: IFIRRepository,
    private readonly client: RentriTrasmissioniClient,
    private readonly trasmissioni: ITrasmissioniRentriRepository,
    private readonly moduli: ModuliAttiviService,
    private readonly logger: LoggerService
  ) {
    this.logger.setContext('AnnullaTrasmissioneFirUseCase')
  }

  async execute(comando: ComandoAnnullaTrasmissione): Promise<EsitoAnnullaTrasmissione> {
    const { trasmissioneId, tenantId } = comando
    if (!RUOLI_ANNULLA_TRASMISSIONE.includes(comando.ruolo)) {
      throw DomainException.businessRuleViolation(
        'TRASMISSIONE_ANNULLAMENTO_SOLO_ADMIN',
        'Solo un amministratore dell’azienda può annullare una trasmissione: l’annullamento presso l’ente non si può annullare a sua volta.'
      )
    }
    const riga = await this.trasmissioni.leggi(tenantId, trasmissioneId)
    if (!riga) throw DomainException.notFound('Trasmissione', trasmissioneId)
    if (!(await this.moduli.moduliAttivi(tenantId)).includes('rentri')) {
      throw DomainException.businessRuleViolation(
        'MODULO_NON_ATTIVO',
        "Il modulo RENTRI non è attivo per l'azienda: la trasmissione non può essere annullata."
      )
    }
    const fir = await this.firRepository.findById(riga.firId)
    if (!fir || fir.tenantId !== tenantId) throw DomainException.notFound('FIR', riga.firId)
    verificaFirNonBloccato(fir)

    if (riga.stato !== 'TRASMESSA' || !riga.identificativoEnte) {
      throw DomainException.businessRuleViolation(
        'TRASMISSIONE_NON_ANNULLABILE',
        riga.stato === 'ANNULLATA'
          ? 'Questa trasmissione è già annullata.'
          : 'Si annulla solo una trasmissione già inviata all’ente: questa non lo è stata.'
      )
    }

    let giaAnnullataPressoEnte = false
    try {
      await this.client.annullaTrasmissione(riga.numIscrSito, riga.identificativoEnte, tenantId)
    } catch (errore) {
      const status = (errore as { status?: unknown } | null)?.status
      if (status === 404) {
        throw DomainException.businessRuleViolation(
          'TRASMISSIONE_NON_TROVATA_PRESSO_ENTE',
          "L'ente non trova questa trasmissione: verifica sul portale prima di riprovare."
        )
      }
      if (status === 403) {
        throw DomainException.businessRuleViolation(
          'TRASMISSIONE_NON_CONSENTITA',
          "L'ente non consente a questa unità locale di annullare la trasmissione."
        )
      }
      // 400 = «gia' annullata» (l'unica condizione di Bad Request che il contratto lascia intendere).
      if (status === 400) {
        giaAnnullataPressoEnte = true
      } else {
        throw errore
      }
    }

    const annullata = await this.trasmissioni.segnaAnnullata(tenantId, trasmissioneId)
    if (!annullata) {
      const attuale = await this.trasmissioni.leggi(tenantId, trasmissioneId)
      if (attuale?.stato === 'ANNULLATA') return { trasmissione: attuale, giaAnnullataPressoEnte }
      throw DomainException.businessRuleViolation(
        'TRASMISSIONE_NON_ANNULLABILE',
        'La trasmissione non risulta più annullabile: ricarica l’elenco.'
      )
    }
    this.logger.info('Trasmissione dei dati del FIR pericoloso annullata', {
      tenantId,
      firId: riga.firId,
      trasmissioneId,
      giaAnnullataPressoEnte,
    })
    return { trasmissione: annullata, giaAnnullataPressoEnte }
  }
}
