import { createHash } from 'crypto'
import { Injectable } from '@nestjs/common'
import { LoggerService } from '../../../../core/logger/logger.service'
import { stessoNumeroFir } from '../../../../domain/rentri/numero-fir'
import { DomainException } from '../../../../domain/shared/domain-exception'
import {
  nomeFileSicuro,
  normalizzaNumeroFir,
  verificaCondizioniCopiaCartacea,
  type SoggettoCopiaCartaceaInput,
} from '../../copia-cartacea-condizioni'
import { ContinuitaAttivaService } from '../continuita-attiva.service'
import type { CopiaDifferitaMeta, DatiCopiaDifferita } from './copia-differita'
import { CopieDifferiteRepository } from './copie-differite.repository'

export interface ComandoSalvaCopiaDifferita {
  tenantId: string
  userId: string | null
  /**
   * Il FIR a cui appartiene la scansione. Se manca lo si ricava dal numero (il FIR del periodo che ha consumato quel
   * numero vidimato): l'utente indica il numero, come per il caricamento normale.
   */
  firId?: string
  /** Il file NON si registra nei log: qui entra solo per essere controllato e salvato. */
  file: { nomeFile: string; contenuto: Buffer; mimeDichiarato?: string | null }
  numeroFir: string
  dataEmissione: Date
  produttore: SoggettoCopiaCartaceaInput
  trasportatori?: SoggettoCopiaCartaceaInput[]
  intermediari?: SoggettoCopiaCartaceaInput[]
  note?: string | null
}

/**
 * «Salva la scansione» (pila 14, P3a): in continuita' RENTRI l'ente non si chiama (la rotta di caricamento e'
 * bloccata), quindi la scansione del FIR cartaceo si salva in locale e si carica al ritorno con un clic. Equivale al
 * gesto di oggi: nessuna chiamata all'ente e nessuna affermazione sui termini (piano continuita' §7, L4 e L6).
 *
 * Ammesso solo con un periodo di continuita' aperto e per un FIR cartaceo di quel periodo, non annullato, dove
 * l'azienda e' fra i trasportatori (le stesse condizioni della voce `COPIA_CARTACEA`). Le condizioni del contratto
 * (PDF/JPG/PNG dai primi byte, 5 MB, dati minimi) si controllano PRIMA di salvare: una scansione che l'ente
 * rifiuterebbe non va in attesa per settimane. Senza continuita' si usa il caricamento normale (409).
 * Il file non finisce mai nei log ne' negli errori.
 */
@Injectable()
export class SalvaCopiaDifferitaUseCase {
  constructor(
    private readonly repository: CopieDifferiteRepository,
    private readonly continuita: ContinuitaAttivaService,
    private readonly logger: LoggerService
  ) {
    this.logger.setContext('SalvaCopiaDifferitaUseCase')
  }

  async execute(comando: ComandoSalvaCopiaDifferita): Promise<CopiaDifferitaMeta> {
    const { tenantId } = comando

    const periodo = await this.continuita.perTenant(tenantId)
    if (!periodo) {
      throw DomainException.businessRuleViolation(
        'CONTINUITA_NON_ATTIVA',
        'La continuità RENTRI non è attiva: la copia cartacea si carica direttamente all’ente.'
      )
    }

    const numeroFir = normalizzaNumeroFir(comando.numeroFir)
    const mime = verificaCondizioniCopiaCartacea({
      nomeFile: comando.file.nomeFile,
      contenuto: comando.file.contenuto,
      mimeDichiarato: comando.file.mimeDichiarato,
      numeroFir,
      dataEmissione: comando.dataEmissione,
      produttore: comando.produttore,
      trasportatori: comando.trasportatori,
      intermediari: comando.intermediari,
      note: comando.note,
    })

    const nonIdoneo = (): DomainException =>
      DomainException.businessRuleViolation(
        'COPIA_DIFFERITA_FIR_NON_IDONEO',
        'La scansione si salva per un FIR cartaceo emesso nella continuità in corso, non annullato, di cui la tua azienda è trasportatore e che porta questo numero.'
      )
    const firId =
      comando.firId ?? (await this.repository.trovaFirPerNumero(tenantId, periodo.id, numeroFir))
    if (!firId) throw nonIdoneo()
    const fir = await this.repository.leggiFirPerSalvataggio(tenantId, firId)
    if (
      !fir ||
      fir.annullato ||
      fir.continuitaPeriodoId !== periodo.id ||
      !fir.aziendaTrasportatrice ||
      // La scansione deve portare il numero vidimato del FIR a cui la si lega: la voce di riallineamento si chiude per FIR.
      // Fail closed: senza numero vidimato non si puo' provare che la scansione sia di quel FIR.
      fir.numeroVidimato === null ||
      !stessoNumeroFir(fir.numeroVidimato, numeroFir)
    ) {
      throw nonIdoneo()
    }

    const dati: DatiCopiaDifferita = {
      numeroFir,
      dataEmissione: comando.dataEmissione.toISOString(),
      produttore: comando.produttore,
      ...(comando.trasportatori?.length ? { trasportatori: comando.trasportatori } : {}),
      ...(comando.intermediari?.length ? { intermediari: comando.intermediari } : {}),
      ...(comando.note?.trim() ? { note: comando.note.trim() } : {}),
    }
    const salvata = await this.repository.salva(tenantId, {
      firId,
      periodoId: periodo.id,
      numeroFir,
      dati,
      file: comando.file.contenuto,
      nomeFile: nomeFileSicuro(comando.file.nomeFile, mime),
      mime,
      sha256: createHash('sha256').update(comando.file.contenuto).digest('hex'),
      salvataDa: comando.userId,
    })
    // Nel log: solo gli identificativi e la dimensione, mai il file, il nome, i codici fiscali o il numero del FIR.
    this.logger.info('Scansione del FIR cartaceo salvata in continuità', {
      tenantId,
      firId,
      copiaDifferitaId: salvata.id,
      dimensioneByte: comando.file.contenuto.length,
    })
    return salvata
  }
}
