import { createHash } from 'crypto'
import { Injectable } from '@nestjs/common'
import { ModuleRef } from '@nestjs/core'
import { TenantContext } from '../../../../core/context/tenant-context'
import { LoggerService } from '../../../../core/logger/logger.service'
import { DomainException } from '../../../../domain/shared/domain-exception'
import {
  CaricaCopiaCartaceaUseCase,
  type ComandoCaricaCopiaCartacea,
  type ConfermaCopiaCartacea,
} from '../../carica-copia-cartacea.use-case'
import { normalizzaNumeroFir } from '../../copia-cartacea-condizioni'
import { MARGINE_ESITO_INCERTO_MS, erroreInvioInSospeso } from '../../invio-copia-in-sospeso'
import {
  CODICE_COPIA_DA_CONFERMARE,
  CODICE_COPIA_GIA_REGISTRATA,
  MESSAGGIO_COPIA_DA_CONFERMARE,
  MESSAGGIO_COPIA_GIA_REGISTRATA,
  type CopiaDifferitaConFile,
} from './copia-differita'
import { CopieDifferiteRepository } from './copie-differite.repository'

export interface EsitoCaricaCopiaDifferita {
  copiaId: string
  /** `true` se la stessa scansione era gia' registrata presso l'ente: nessun secondo caricamento. */
  giaPresente: boolean
}

/**
 * Codice da conservare per un errore: la regola di dominio o un codice generico. MAI il messaggio: per un errore di
 * rete porta con se' la richiesta, che contiene il file.
 */
export function codiceErroreCopiaDifferita(errore: unknown): string {
  if (errore instanceof DomainException) {
    const regola = errore.metadata?.rule
    return typeof regola === 'string' && regola ? regola : (errore.code ?? 'ERRORE_DI_DOMINIO')
  }
  const status = (errore as { status?: unknown } | null)?.status
  return typeof status === 'number' ? `RENTRI_HTTP_${status}` : 'ERRORE_IMPREVISTO'
}

/**
 * «Carica la scansione salvata» (pila 14, P3a): invia all'ente la scansione salvata in continuita' con il caso d'uso
 * di sempre (`CaricaCopiaCartaceaUseCase`: stesse condizioni, stesso controllo «gia' presente», stessa gestione
 * dell'esito incerto, che e' per impronta e quindi sicura da ripetere). Esito ok: `CARICATA`, copia registrata,
 * file cancellato (solo se l'esito del nostro invio l'ha confermata; altrimenti il file resta). Errore: `IN_ERRORE` col solo codice, file conservato, errore originale rilanciato.
 * Il caso d'uso del caricamento sta nel modulo della sync, che importa quello della continuita': si risolve al primo
 * uso con `ModuleRef` per non creare un ciclo.
 */
@Injectable()
export class CaricaCopiaDifferitaUseCase {
  private caricatore: CaricaCopiaCartaceaUseCase | null = null

  constructor(
    private readonly repository: CopieDifferiteRepository,
    private readonly moduleRef: ModuleRef,
    private readonly logger: LoggerService
  ) {
    this.logger.setContext('CaricaCopiaDifferitaUseCase')
  }

  private caricaCopia(): CaricaCopiaCartaceaUseCase {
    if (!this.caricatore) {
      const trovato = this.moduleRef.get(CaricaCopiaCartaceaUseCase, { strict: false })
      if (!trovato) throw new Error('CaricaCopiaCartaceaUseCase non disponibile nel contesto')
      this.caricatore = trovato
    }
    return this.caricatore
  }

  /** `conferma` arriva solo dal gesto di una persona: il job di riallineamento non la passa mai. */
  async execute(
    tenantId: string,
    id: string,
    conferma?: ConfermaCopiaCartacea
  ): Promise<EsitoCaricaCopiaDifferita> {
    const riga = await this.repository.leggiConFile(tenantId, id)
    if (!riga) throw DomainException.notFound('CopiaCartaceaDifferita', id)
    if (riga.stato === 'CARICATA' || riga.stato === 'ANNULLATA') {
      throw DomainException.businessRuleViolation(
        'COPIA_DIFFERITA_NON_CARICABILE',
        riga.stato === 'CARICATA'
          ? 'Questa scansione è già stata caricata.'
          : 'Questa scansione è stata annullata: non si carica.'
      )
    }
    // Un FIR annullato dopo il salvataggio non ha piu' una copia da caricare: la scansione si annulla e il file si cancella.
    if (await this.repository.firAnnullato(tenantId, riga.firId)) {
      await this.repository.annulla(tenantId, id)
      throw DomainException.businessRuleViolation(
        'COPIA_DIFFERITA_FIR_ANNULLATO',
        'Il FIR è stato annullato: la scansione salvata è stata scartata.'
      )
    }

    // Copia gia' inviata a mano con un altro file: un secondo invio la duplicherebbe per il produttore.
    const altri = await this.repository.altriInvii(
      tenantId,
      riga.firId,
      normalizzaNumeroFir(riga.numeroFir),
      createHash('sha256').update(riga.file).digest('hex')
    )
    if (altri.registrata && !conferma?.ancheSeRegistrata) {
      throw DomainException.businessRuleViolation(
        CODICE_COPIA_GIA_REGISTRATA,
        MESSAGGIO_COPIA_GIA_REGISTRATA
      )
    }
    // Un altro file e' partito da poco e l'esito non e' noto: si aspetta, come per lo stesso file.
    if (altri.incerta && Date.now() - altri.incerta.dal.getTime() < MARGINE_ESITO_INCERTO_MS) {
      throw erroreInvioInSospeso({
        partitoIl: altri.incerta.dal,
        altroFile: { nomeFile: altri.incerta.nomeFile },
      })
    }

    // Claim atomico: chi non ottiene la riga (altro clic, job, altra scheda) non chiama l'ente.
    if (!(await this.repository.reclama(tenantId, id))) {
      throw DomainException.businessRuleViolation(
        'COPIA_DIFFERITA_IN_CORSO',
        'Questa scansione è già in caricamento: attendi l’esito prima di riprovare.'
      )
    }
    try {
      // Dal job di riallineamento non c'e' un contesto: senza, la RLS nasconderebbe unita' locale e FIR dell'azienda.
      const esito = await TenantContext.run(
        { tenantId },
        async () => await this.caricaCopia().execute({ ...comandoDa(riga), conferma })
      )
      // Se nel frattempo un altro giro l'ha chiusa, il risultato e' lo stesso: la copia e' registrata.
      const chiusura = await this.repository.segnaCaricata(tenantId, id, esito.copia.id)
      if (chiusura === 'DA_CONFERMARE') {
        // L'ha appena riconosciuta l'utente: e' registrata. Il file non e' provato uguale, quindi lo elimina lui.
        if (conferma?.copiaRiconosciuta) {
          await this.repository.rilascia(tenantId, id)
          return { copiaId: esito.copia.id, giaPresente: true }
        }
        throw DomainException.businessRuleViolation(
          CODICE_COPIA_DA_CONFERMARE,
          MESSAGGIO_COPIA_DA_CONFERMARE
        )
      }
      this.logger.info('Scansione salvata caricata presso l’ente', {
        tenantId,
        firId: riga.firId,
        copiaDifferitaId: id,
        giaPresente: esito.giaPresente,
      })
      return { copiaId: esito.copia.id, giaPresente: esito.giaPresente }
    } catch (errore) {
      const codice = codiceErroreCopiaDifferita(errore)
      await this.repository.segnaErrore(tenantId, id, codice)
      // Solo il codice: un errore qualunque puo' portare con se' la richiesta, e la richiesta contiene il file.
      this.logger.warn('Caricamento della scansione salvata non riuscito', {
        tenantId,
        firId: riga.firId,
        copiaDifferitaId: id,
        codice,
      })
      throw errore
    }
  }
}

function comandoDa(riga: CopiaDifferitaConFile): ComandoCaricaCopiaCartacea {
  const d = riga.dati
  return {
    tenantId: riga.tenantId,
    firId: riga.firId,
    file: { nomeFile: riga.nomeFile, contenuto: riga.file, mimeDichiarato: riga.mime },
    numeroFir: d.numeroFir,
    dataEmissione: new Date(d.dataEmissione),
    produttore: d.produttore,
    trasportatori: d.trasportatori,
    intermediari: d.intermediari,
    note: d.note ?? null,
    soloSeUnica: true,
  }
}
