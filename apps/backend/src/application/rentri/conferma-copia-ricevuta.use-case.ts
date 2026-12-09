import { Injectable } from '@nestjs/common'
import { LoggerService } from '../../core/logger/logger.service'
import {
  verificaFirNonBloccato,
  verificaFirNonCartaceoContinuita,
} from '../../domain/fir/guardia-invio-rentri'
import { IFIRRepository } from '../../domain/fir/repositories/fir-repository.interface'
import { DomainException } from '../../domain/shared/domain-exception'
import { RentriCopieClient } from '../../infrastructure/rentri/rentri-copie.client'
import { RentriUnitaLocaleService } from '../../infrastructure/rentri/rentri-unita-locale.service'
import { ModuliAttiviService } from '../admin/moduli-attivi.service'
import { AggiornaCopieRentriUseCase } from './aggiorna-copie-rentri.use-case'
import {
  CopiaRentri,
  ICopieRentriRepository,
  RUOLI_CONFERMA,
  RuoloCopia,
  ruoloPerContratto,
} from './copie-rentri.port'

export interface ComandoConfermaCopia {
  firId: string
  tenantId: string
  /** Il ruolo in cui si conferma: un FIR in cui l'azienda e' produttore E trasportatore ha due conferme. */
  ruolo: RuoloCopia
}

export interface EsitoConfermaCopia {
  copia: CopiaRentri
  /** `true` se la presa visione era gia' registrata: nessuna chiamata all'ente. */
  giaConfermata: boolean
}

/**
 * Conferma della presa visione della copia digitale (FIR in viaggio, P10): produttore, trasportatore o
 * intermediario confermano di aver ricevuto la copia (`PUT /copia-digitale/conferma/{num_iscr_sito}/{id}?ruolo=`).
 * E' SEMPRE un gesto dell'utente: nessun job la chiama. Un ruolo per volta (uno per ogni ruolo in cui l'azienda
 * compare). Se la copia non risulta ancora da confermare in locale si rilegge prima dall'ente.
 */
@Injectable()
export class ConfermaCopiaRicevutaUseCase {
  constructor(
    private readonly firRepository: IFIRRepository,
    private readonly copieClient: RentriCopieClient,
    private readonly copie: ICopieRentriRepository,
    private readonly aggiorna: AggiornaCopieRentriUseCase,
    private readonly unitaLocale: RentriUnitaLocaleService,
    private readonly moduli: ModuliAttiviService,
    private readonly logger: LoggerService
  ) {
    this.logger.setContext('ConfermaCopiaRicevutaUseCase')
  }

  async execute(comando: ComandoConfermaCopia): Promise<EsitoConfermaCopia> {
    const { firId, tenantId, ruolo } = comando
    if (!RUOLI_CONFERMA.includes(ruolo)) {
      throw DomainException.businessRuleViolation(
        'COPIA_RUOLO_NON_VALIDO',
        'La presa visione la danno produttore, trasportatore o intermediario: il destinatario la restituisce.'
      )
    }
    const fir = await this.firRepository.findById(firId)
    if (!fir || fir.tenantId !== tenantId) {
      throw DomainException.notFound('FIR', firId)
    }
    if (!fir.rentriNumeroFir) {
      throw DomainException.businessRuleViolation(
        'FIR_NON_LEGATO_RENTRI',
        'Questo FIR non è legato a un formulario RENTRI: non c’è alcuna copia da confermare.'
      )
    }
    if (!(await this.moduli.moduliAttivi(tenantId)).includes('rentri')) {
      throw DomainException.businessRuleViolation(
        'MODULO_NON_ATTIVO',
        "Il modulo RENTRI non è attivo per l'azienda: la copia non può essere confermata."
      )
    }
    verificaFirNonBloccato(fir)
    verificaFirNonCartaceoContinuita(fir)

    let copia = await this.trova(tenantId, firId, ruolo)
    if (!copia || copia.stato === 'DA_CONFERMARE') {
      // Rilettura: la copia puo' essere stata confermata altrove, o non ancora rilevata.
      await this.aggiorna.execute(tenantId, { firId })
      copia = await this.trova(tenantId, firId, ruolo)
    }
    if (!copia) {
      throw DomainException.businessRuleViolation(
        'COPIA_NON_DISPONIBILE',
        "L'ente non ha reso disponibile alla tua azienda una copia di questo formulario in questo ruolo: " +
          'il destinatario potrebbe non averla ancora restituita.'
      )
    }
    if (copia.stato === 'CONFERMATA') return { copia, giaConfermata: true }

    const sito = copia.numIscrSito ?? (await this.unitaLocale.getPrincipale(tenantId))?.numIscrSito
    if (!sito) {
      throw DomainException.businessRuleViolation(
        'UNITA_LOCALE_MANCANTE',
        'Configura prima la tua unità locale RENTRI: la presa visione si conferma a nome di un’unità locale.'
      )
    }

    try {
      await this.copieClient.confermaCopiaDigitale(
        sito,
        copia.identificativoEnte,
        { ruolo: ruoloPerContratto(ruolo) as string },
        tenantId
      )
    } catch (errore) {
      const status = (errore as { status?: unknown } | null)?.status
      if (status === 403 || status === 404) {
        throw DomainException.businessRuleViolation(
          'COPIA_NON_CONSENTITA',
          "L'ente non consente questa conferma: la copia non c'è più o non è destinata a questa unità locale."
        )
      }
      throw errore
    }

    const confermata = await this.copie.registra(tenantId, {
      firId,
      numeroFir: copia.numeroFir,
      ruolo,
      stato: 'CONFERMATA',
      identificativoEnte: copia.identificativoEnte,
      numIscrSito: sito,
      confermataIl: new Date(),
    })
    this.logger.info('Presa visione della copia digitale confermata', { firId, tenantId, ruolo })
    return { copia: confermata, giaConfermata: false }
  }

  private async trova(
    tenantId: string,
    firId: string,
    ruolo: RuoloCopia
  ): Promise<CopiaRentri | undefined> {
    return (await this.copie.elenca(tenantId, firId)).find(c => c.ruolo === ruolo)
  }
}
