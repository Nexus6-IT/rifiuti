import { Injectable } from '@nestjs/common'
import { LoggerService } from '../../core/logger/logger.service'
import { verificaFirNonBloccato } from '../../domain/fir/guardia-invio-rentri'
import { IFIRRepository } from '../../domain/fir/repositories/fir-repository.interface'
import { DomainException } from '../../domain/shared/domain-exception'
import { PrismaService } from '../../infrastructure/persistence/prisma.service'
import { RentriCopieClient } from '../../infrastructure/rentri/rentri-copie.client'
import { RentriUnitaLocaleService } from '../../infrastructure/rentri/rentri-unita-locale.service'
import { ModuliAttiviService } from '../admin/moduli-attivi.service'
import {
  CopiaCartaceaRentri,
  ICopieCartaceeRentriRepository,
  ruoloCartaceaPerContratto,
} from './copie-cartacee-rentri.port'
import { dettaglioErroreEnte } from './errore-ente-sanificato'
import { codiceFiscaleDaInterrogare } from './soggetto-tenant-rentri'

export interface ComandoConfermaCopiaCartacea {
  tenantId: string
  /** La riga della copia nel registro (la copia puo' non avere un FIR locale). */
  copiaId: string
  /** `true` = respinge la copia (annulla una conferma precedente presso l'ente). */
  respingi?: boolean
}

export interface EsitoConfermaCopiaCartacea {
  copia: CopiaCartaceaRentri
  /** `true` se la decisione era gia' registrata: nessuna chiamata all'ente. */
  giaDecisa: boolean
}

/**
 * Conferma o respingimento di una copia cartacea ricevuta (FIR in viaggio, P11): produttore, trasportatore o
 * intermediario danno la presa visione (`PUT /copia-cartacea/conferma/{cf}`) o la respingono (`respingi: true`, che
 * per il contratto annulla una conferma precedente). E' SEMPRE un gesto dell'utente: nessun job la chiama. Una riga per
 * ruolo: se l'azienda compare in piu' ruoli decide ruolo per ruolo.
 */
@Injectable()
export class ConfermaCopiaCartaceaUseCase {
  constructor(
    private readonly firRepository: IFIRRepository,
    private readonly copieClient: RentriCopieClient,
    private readonly copie: ICopieCartaceeRentriRepository,
    private readonly unitaLocale: RentriUnitaLocaleService,
    private readonly moduli: ModuliAttiviService,
    private readonly prisma: PrismaService,
    private readonly logger: LoggerService
  ) {
    this.logger.setContext('ConfermaCopiaCartaceaUseCase')
  }

  async execute(comando: ComandoConfermaCopiaCartacea): Promise<EsitoConfermaCopiaCartacea> {
    const { tenantId, copiaId } = comando
    const respingi = comando.respingi === true
    const copia = await this.copie.trova(tenantId, copiaId)
    if (!copia) throw DomainException.notFound('Copia cartacea', copiaId)
    if (copia.verso !== 'RICEVUTA') {
      throw DomainException.businessRuleViolation(
        'COPIA_CARTACEA_NON_RICEVUTA',
        'Questa copia l’hai caricata tu: la confermano o la respingono gli altri soggetti del formulario.'
      )
    }
    if (!(await this.moduli.moduliAttivi(tenantId)).includes('rentri')) {
      throw DomainException.businessRuleViolation(
        'MODULO_NON_ATTIVO',
        "Il modulo RENTRI non è attivo per l'azienda: la copia non può essere gestita."
      )
    }
    // Se il FIR e' in WasteFlow vale la guardia dei FIR importati; senza FIR locale non c'e' nulla da guardare.
    if (copia.firId) {
      const fir = await this.firRepository.findById(copia.firId)
      if (fir && fir.tenantId === tenantId) verificaFirNonBloccato(fir)
    }

    // Per il contratto `respingi` annulla una conferma precedente: su una copia non confermata l'ente non ha nulla da
    // annullare e una richiesta non valida ripetuta espone al ban (423). Si ferma qui, senza chiamare l'ente.
    if (respingi && copia.stato !== 'CONFERMATA') {
      throw DomainException.businessRuleViolation(
        'COPIA_CARTACEA_NON_CONFERMATA',
        'Si può annullare solo una conferma già data: questa copia non risulta confermata.'
      )
    }
    if (!respingi && copia.stato === 'CONFERMATA') return { copia, giaDecisa: true }

    const cf = await codiceFiscaleDaInterrogare(this.prisma, tenantId)
    if (!cf) {
      throw DomainException.businessRuleViolation(
        'CODICE_FISCALE_MANCANTE',
        "Mancano il codice fiscale e la partita IVA dell'azienda: la copia si conferma a nome del soggetto."
      )
    }
    const sito = copia.numIscrSito ?? (await this.unitaLocale.getPrincipale(tenantId))?.numIscrSito

    try {
      await this.copieClient.confermaCopiaCartacea(
        cf,
        {
          identificativo: copia.identificativoEnte,
          ...(sito ? { num_iscr_sito: sito } : {}),
          ruolo: ruoloCartaceaPerContratto(copia.ruolo),
          ...(respingi ? { respingi: true } : {}),
        },
        tenantId
      )
    } catch (errore) {
      const status = (errore as { status?: unknown } | null)?.status
      if (status === 403 || status === 404) {
        throw DomainException.businessRuleViolation(
          'COPIA_CARTACEA_NON_CONSENTITA',
          "L'ente non consente questa operazione: la copia non c'è più o non è destinata a questa azienda."
        )
      }
      if (status === 400) {
        throw DomainException.businessRuleViolation(
          'COPIA_CARTACEA_RIFIUTATA_DALL_ENTE',
          `L'ente non accetta l'operazione: ${dettaglioErroreEnte(errore) || 'richiesta non valida'}.`
        )
      }
      throw errore
    }

    const registrata = await this.copie.registra(tenantId, {
      firId: copia.firId,
      numeroFir: copia.numeroFir,
      verso: 'RICEVUTA',
      ruolo: copia.ruolo,
      stato: respingi ? 'RESPINTA' : 'CONFERMATA',
      identificativoEnte: copia.identificativoEnte,
      numIscrSito: sito ?? copia.numIscrSito,
      confermataIl: respingi ? null : new Date(),
    })
    this.logger.info(
      respingi
        ? 'Copia cartacea del formulario respinta'
        : 'Copia cartacea del formulario confermata',
      { tenantId, copiaId, ruolo: copia.ruolo }
    )
    return { copia: registrata, giaDecisa: false }
  }
}
