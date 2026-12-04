import { Injectable } from '@nestjs/common'
import { LoggerService } from '../../core/logger/logger.service'
import { DomainException } from '../../domain/shared/domain-exception'
import { IFIRRepository } from '../../domain/fir/repositories/fir-repository.interface'
import {
  OpzioniPollingXfir,
  RentriXfirClient,
  XfirPollingScadutoError,
} from '../../infrastructure/rentri/xfir/rentri-xfir.client'
import { ScaricaXfirUseCase } from './scarica-xfir.use-case'
import {
  EsitoValidazioneXfirArchiviato,
  IXfirRentriRepository,
  XfirArchiviatoSintesi,
} from './xfir-rentri.port'

export interface ComandoValidaXfir {
  firId: string
  tenantId: string
}

export interface EsitoValidaXfir {
  /** `true` se l'ente non ha trovato errori nell'xFIR. */
  valido: boolean
  errore: boolean
  validazione: EsitoValidazioneXfirArchiviato['validazione']
  /** `true` se non c'era un xFIR in archivio e lo si e' scaricato prima di validarlo. */
  scaricatoOra: boolean
  xfir: XfirArchiviatoSintesi
}

/**
 * Fa validare all'ente l'ultimo xFIR archiviato (`POST /xfir/valida` + polling, FIR in viaggio P9) e salva l'esito
 * sulla versione. La validazione e' SOLO quella dell'ente: in locale non si legge il contenuto dello ZIP. Senza un
 * xFIR in archivio lo scarica prima (una sola richiesta dell'utente). Se il polling non conclude entro il limite
 * risponde 409 `XFIR_VALIDAZIONE_NON_CONCLUSA` e non scrive nulla: si riprova.
 */
@Injectable()
export class ValidaXfirUseCase {
  constructor(
    private readonly firRepository: IFIRRepository,
    private readonly xfirClient: RentriXfirClient,
    private readonly archivio: IXfirRentriRepository,
    private readonly scarica: ScaricaXfirUseCase,
    private readonly logger: LoggerService,
    private readonly polling?: OpzioniPollingXfir
  ) {
    this.logger.setContext('ValidaXfirUseCase')
  }

  async execute(comando: ComandoValidaXfir): Promise<EsitoValidaXfir> {
    const { firId, tenantId } = comando

    const fir = await this.firRepository.findById(firId)
    if (!fir || fir.tenantId !== tenantId) {
      throw DomainException.notFound('FIR', firId)
    }

    let xfir = await this.archivio.ultimo(tenantId, firId)
    let scaricatoOra = false
    if (!xfir) {
      await this.scarica.execute({ firId, tenantId, origine: 'MANUALE' })
      xfir = await this.archivio.ultimo(tenantId, firId)
      scaricatoOra = true
    }
    if (!xfir) {
      throw DomainException.businessRuleViolation(
        'XFIR_NON_DISPONIBILE',
        "Nessun xFIR da validare: l'ente non ne ha restituito uno."
      )
    }

    let esitoEnte: Awaited<ReturnType<RentriXfirClient['attendiEsitoValidazione']>>
    let transazioneId: string
    try {
      const avvio = await this.xfirClient.validaXfir(tenantId, xfir.contenuto.toString('base64'))
      transazioneId = avvio.transazioneId
      esitoEnte = await this.xfirClient.attendiEsitoValidazione(
        tenantId,
        transazioneId,
        this.polling
      )
    } catch (errore) {
      throw this.traduciErrore(errore)
    }

    if (typeof esitoEnte?.errore !== 'boolean') {
      throw DomainException.businessRuleViolation(
        'XFIR_VALIDAZIONE_ESITO_ILLEGGIBILE',
        "La risposta dell'ente sulla validazione non è leggibile: nessun esito salvato."
      )
    }

    const esito: EsitoValidazioneXfirArchiviato = {
      errore: esitoEnte.errore,
      validazione: esitoEnte.validazione ?? [],
      transazioneId,
    }
    await this.archivio.registraEsito(tenantId, firId, xfir.id, esito)

    this.logger.info('xFIR validato dall’ente', {
      firId,
      tenantId,
      xfirId: xfir.id,
      errore: esito.errore,
      messaggi: esito.validazione.length,
    })

    const { contenuto: _contenuto, ...sintesi } = xfir
    return {
      valido: !esito.errore,
      errore: esito.errore,
      validazione: esito.validazione,
      scaricatoOra,
      xfir: { ...sintesi, esitoValidazione: esito, validatoIl: new Date() },
    }
  }

  private traduciErrore(errore: unknown): unknown {
    const status = (errore as { status?: unknown } | null)?.status
    if (status === 403) {
      return DomainException.businessRuleViolation(
        'XFIR_NON_CONSENTITO',
        "L'ente non consente a questa azienda di validare l'xFIR."
      )
    }
    if (status === 404) {
      return DomainException.businessRuleViolation(
        'XFIR_VALIDAZIONE_NON_TROVATA',
        "L'ente non trova la validazione richiesta (transazione sconosciuta): riprova la validazione."
      )
    }
    if (errore instanceof XfirPollingScadutoError) {
      return DomainException.businessRuleViolation(
        'XFIR_VALIDAZIONE_NON_CONCLUSA',
        "L'ente non ha ancora concluso la validazione: riprova fra qualche istante."
      )
    }
    return errore
  }
}
