import { Injectable } from '@nestjs/common'
import { PrismaService } from '../../../infrastructure/persistence/prisma.service'
import { DomainException } from '../../../domain/shared/domain-exception'
import {
  DatiDestinatarioRentri,
  DatoMancantePerRentriError,
  mappaDestinatario,
} from './mappa-parti'
import { RisolutoreComuneIstat } from './risolutore-comune-istat'

/** Il destinatario scelto dal registro, pronto per il contratto e per lo snapshot locale. */
export interface DestinatarioSuccessivoRisolto {
  destinatarioId: string
  sedeId: string
  denominazione: string
  /** Identificativo fiscale inviato all'ente (CF della ditta se c'e', altrimenti P.IVA). */
  codiceFiscale: string
  /** Indirizzo in una riga, per lo snapshot e per la lettura. */
  indirizzo: string
  /** `DatiDestinatarioFormularioModel`: denominazione, codice fiscale, indirizzo strutturato. */
  corpo: DatiDestinatarioRentri
}

/** Porta: risolve il destinatario scelto dall'utente nel registro dell'azienda. */
export abstract class IRisolviDestinatarioSuccessivo {
  /**
   * @throws DomainException NOT_FOUND se il destinatario (o la sede) non e' dell'azienda
   * @throws DatoMancantePerRentriError se manca un dato che il contratto richiede (mai un valore inventato)
   */
  abstract risolvi(
    tenantId: string,
    destinatarioId: string,
    sedeId?: string
  ): Promise<DestinatarioSuccessivoRisolto>
}

interface IndirizzoRegistro {
  via: string
  civico: string
  cap: string
  comune: string
  provincia: string
}

/**
 * Legge dal registro il destinatario (con la ditta) e la sede, e ne costruisce il corpo del contratto: stesse
 * regole del destinatario di partenza (`CostruisciPayloadRentri`), FAIL-CLOSED. La sede scelta deve essere di
 * QUELLA ditta; senza sede indicata si usa la predefinita del destinatario.
 */
@Injectable()
export class RisolviDestinatarioSuccessivo extends IRisolviDestinatarioSuccessivo {
  private readonly risolutoreComune: RisolutoreComuneIstat

  constructor(private readonly prisma: PrismaService) {
    super()
    this.risolutoreComune = new RisolutoreComuneIstat(this.prisma)
  }

  async risolvi(
    tenantId: string,
    destinatarioId: string,
    sedeId?: string
  ): Promise<DestinatarioSuccessivoRisolto> {
    const riga = await this.prisma.db.destinatario.findFirst({
      where: { id: destinatarioId, tenantId },
      include: { ditta: true, sede: true },
    })
    if (!riga) {
      throw DomainException.notFound('Destinatario', destinatarioId)
    }
    if (!riga.ditta) {
      throw new DatoMancantePerRentriError(
        'destinatario',
        'ditta',
        'la riga di registro non ha una ditta'
      )
    }

    let sede: IndirizzoRegistro | null = riga.sede
    let sedeUsata: string = riga.sedeId
    if (sedeId) {
      const scelta = await this.prisma.db.sedeDitta.findFirst({
        where: { id: sedeId, tenantId, dittaId: riga.dittaId },
      })
      if (!scelta) {
        throw DomainException.notFound('Sede del destinatario', sedeId)
      }
      sede = scelta
      sedeUsata = scelta.id
    }
    if (!sede) {
      throw new DatoMancantePerRentriError(
        'destinatario',
        'sede',
        'il destinatario non ha una sede'
      )
    }

    const codiceFiscale = riga.ditta.codiceFiscale ?? riga.ditta.partitaIva ?? ''
    const corpo = await mappaDestinatario(
      {
        ragioneSociale: riga.ditta.ragioneSociale,
        partitaIVA: codiceFiscale,
        indirizzo: {
          via: sede.via,
          civico: sede.civico,
          cap: sede.cap,
          comune: sede.comune,
          provincia: sede.provincia,
        },
      },
      this.risolutoreComune
    )
    return {
      destinatarioId: riga.id,
      sedeId: sedeUsata,
      denominazione: corpo.denominazione,
      codiceFiscale: corpo.codice_fiscale,
      indirizzo: `${sede.via} ${sede.civico}, ${sede.cap} ${sede.comune} (${sede.provincia})`.slice(
        0,
        500
      ),
      corpo,
    }
  }
}
