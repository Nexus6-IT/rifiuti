import { ConflictException, Injectable, Logger } from '@nestjs/common'
import { InjectQueue } from '@nestjs/bullmq'
import type { Queue } from 'bullmq'
import {
  SERVIZI_RENTRI,
  type ServizioRentri,
  type StatoEnte,
} from '../../../domain/rentri/continuita/codici'
import { AZIENDA_PIATTAFORMA_ID } from '../../../core/context/azienda-piattaforma'
import { AUDIT_QUEUE_JOB_OPTIONS } from '../../../infrastructure/jobs/audit-queue.options'
import { DisponibilitaRentriService } from '../../../infrastructure/rentri/disponibilita/disponibilita-rentri.service'
import { sanificaMessaggioEnte } from '../../../infrastructure/rentri/rentri-status.client'
import { EventiStatoEnteRepository, type EventoStatoEnte } from './eventi-stato-ente.repository'
import { StatoEnteRentriService } from './stato-ente-rentri.service'

/** `NON_DISPONIBILE` dichiara il disservizio; `REVOCA` torna alla valutazione automatica. */
export type StatoDichiarabile = 'NON_DISPONIBILE' | 'REVOCA'

export const AZIONE_AUDIT_DICHIARAZIONE = 'RENTRI_DICHIARA_STATO_ENTE'

export interface DichiarazioneDisservizio {
  /** Vuoto o assente: tutti i servizi. */
  servizi?: readonly ServizioRentri[]
  stato: StatoDichiarabile
  /** Il perche' (obbligatorio): finisce nell'evento, nell'audit e nell'avviso agli ADMIN. */
  motivo: string
  /** Utente SUPER_ADMIN che dichiara. */
  utenteId: string
}

export interface EsitoDichiarazioneServizio {
  servizio: ServizioRentri
  esito: 'TRANSIZIONE' | 'GIA_IN_STATO'
  /** `null` se il servizio era gia' in quello stato (nessuna transizione da registrare). */
  evento: EventoStatoEnte | null
}

/**
 * Un SUPER_ADMIN dichiara il disservizio dell'ente per tutta la piattaforma, oppure lo revoca (Q1).
 * Non accende la continuita' di nessuna azienda. E' una segnalazione della PIATTAFORMA, non una
 * comunicazione dell'ente: l'avviso agli ADMIN la presenta cosi' e il motivo e' obbligatorio.
 *
 * - `NON_DISPONIBILE`: scrive lo stato (K4) e un evento `DICHIARAZIONE`; resta finche' non e' revocata
 *   (la valutazione automatica non la scioglie). Se il servizio e' gia' NON_DISPONIBILE la tabella non
 *   ammette una transizione (`stato_da <> stato_a`): esito `GIA_IN_STATO`, nessun evento.
 * - `REVOCA`: NON afferma che l'ente funzioni; porta lo stato a SCONOSCIUTO e da li' decide la
 *   valutazione normale (evidenza reale). Vale solo per un disservizio dichiarato.
 * - Ogni chiamata lascia una riga di audit generale (chi, quando, perche', esito per servizio), anche
 *   quando non cambia nulla.
 */
@Injectable()
export class DichiaraDisservizioUseCase {
  private readonly logger = new Logger(DichiaraDisservizioUseCase.name)

  constructor(
    private readonly stato: StatoEnteRentriService,
    private readonly eventi: EventiStatoEnteRepository,
    private readonly disponibilita: DisponibilitaRentriService,
    @InjectQueue('audit-logging') private readonly auditQueue: Queue
  ) {}

  async execute(d: DichiarazioneDisservizio): Promise<EsitoDichiarazioneServizio[]> {
    const servizi =
      d.servizi && d.servizi.length > 0 ? [...new Set(d.servizi)] : [...SERVIZI_RENTRI]
    const motivo = sanificaMessaggioEnte(d.motivo)
    if (motivo.length < 10) {
      throw new ConflictException(
        'Il motivo della dichiarazione è obbligatorio (almeno 10 caratteri).'
      )
    }

    const esiti = await this.stato.conLockValutazione(async () => {
      const fatti: EsitoDichiarazioneServizio[] = []
      for (const servizio of servizi) {
        fatti.push(await this.dichiaraServizio(servizio, d.stato, motivo, d.utenteId))
      }
      return fatti
    })
    if (esiti === null) {
      throw new ConflictException(
        'Una valutazione dello stato dell’ente è in corso: riprova fra qualche secondo.'
      )
    }
    await this.registraAudit(d, motivo, esiti)
    return esiti
  }

  private async dichiaraServizio(
    servizio: ServizioRentri,
    richiesto: StatoDichiarabile,
    motivo: string,
    utenteId: string
  ): Promise<EsitoDichiarazioneServizio> {
    const gia: EsitoDichiarazioneServizio = { servizio, esito: 'GIA_IN_STATO', evento: null }
    const ultimo = await this.eventi.ultimoPerServizio(servizio)
    const statoDa: StatoEnte = ultimo?.statoA ?? 'SCONOSCIUTO'
    let statoA: StatoEnte
    if (richiesto === 'NON_DISPONIBILE') {
      if (statoDa === 'NON_DISPONIBILE') return gia
      statoA = 'NON_DISPONIBILE'
    } else {
      // Si revoca solo un disservizio dichiarato: il rilevato non e' nostro da sciogliere.
      if (!(ultimo?.fonte === 'DICHIARAZIONE' && statoDa === 'NON_DISPONIBILE')) return gia
      statoA = 'SCONOSCIUTO'
    }
    const ora = this.stato.orologio()
    // Prima lo stato (idempotente), poi lo storico: se Redis non risponde (esito incerto) non si
    // registra nulla e il SUPER_ADMIN riprova; la riconciliazione ripara il caso inverso.
    await this.disponibilita.scriviStato(servizio, statoA, ora, statoDa)
    const evento = await this.eventi.inserisci({
      servizio,
      statoDa,
      statoA,
      fonte: 'DICHIARAZIONE',
      riepilogo: { dichiarazione: true, motivo },
      dichiaratoDa: utenteId,
      createdAt: ora,
    })
    if (!evento) return gia
    this.logger.log(`Stato ente ${servizio}: dichiarazione ${statoDa} -> ${statoA}`)
    await this.stato.avvisaSeNonDisponibile(evento)
    return { servizio, esito: 'TRANSIZIONE', evento }
  }

  /**
   * Audit generale dell'azienda piattaforma: accoda un job `permission-check` sulla coda `audit-logging`,
   * come gli altri audit; la riga con la catena di hash la scrive il processore della coda (nessuna
   * scrittura diretta sulla tabella). La tabella non ha una colonna per il motivo: va nel testo
   * dell'azione (255 caratteri, coperto dall'hash). Un errore qui non annulla la dichiarazione gia' fatta.
   */
  private async registraAudit(
    d: DichiarazioneDisservizio,
    motivo: string,
    esiti: EsitoDichiarazioneServizio[]
  ): Promise<void> {
    try {
      const sintesi = esiti
        .map(e => `${e.servizio}=${e.esito === 'TRANSIZIONE' ? 'T' : 'G'}`)
        .join(',')
      const azione = Array.from(`${AZIONE_AUDIT_DICHIARAZIONE} ${d.stato} [${sintesi}] ${motivo}`)
        .slice(0, 255)
        .join('')
      await this.auditQueue.add(
        'permission-check',
        {
          type: 'permission-check',
          data: {
            tenantId: AZIENDA_PIATTAFORMA_ID,
            userId: d.utenteId,
            actionAttempted: azione,
            resourceType: 'rentri-stato-ente',
            decision: 'ALLOW',
            spidFiscalCode: '',
            sessionId: '',
            timestamp: this.stato.orologio().toISOString(),
          },
        },
        { attempts: 3, backoff: { type: 'exponential', delay: 1000 }, ...AUDIT_QUEUE_JOB_OPTIONS }
      )
    } catch (errore: unknown) {
      this.logger.error(
        'Audit della dichiarazione di disservizio non accodato',
        errore instanceof Error ? errore.stack : undefined
      )
    }
  }
}
