import { ConflictException, Injectable, Logger } from '@nestjs/common'
import {
  SERVIZI_RENTRI,
  type ServizioRentri,
  type StatoEnte,
} from '../../../domain/rentri/continuita/codici'
import { DisponibilitaRentriService } from '../../../infrastructure/rentri/disponibilita/disponibilita-rentri.service'
import { sanificaMessaggioEnte } from '../../../infrastructure/rentri/rentri-status.client'
import { EventiStatoEnteRepository, type EventoStatoEnte } from './eventi-stato-ente.repository'
import { StatoEnteRentriService } from './stato-ente-rentri.service'

export type StatoDichiarabile = Extract<StatoEnte, 'NON_DISPONIBILE' | 'OPERATIVO'>

export interface DichiarazioneDisservizio {
  /** Vuoto o assente: tutti i servizi. */
  servizi?: readonly ServizioRentri[]
  stato: StatoDichiarabile
  /** Testo libero (es. avviso ufficiale dell'ente): sanificato, al massimo 500 caratteri. */
  messaggio?: string
  /** Utente SUPER_ADMIN che dichiara. */
  utenteId: string
}

export interface EsitoDichiarazioneServizio {
  servizio: ServizioRentri
  /** `null` se il servizio era gia' in quello stato (nessuna transizione da registrare). */
  evento: EventoStatoEnte | null
}

/**
 * Un SUPER_ADMIN dichiara il disservizio (o il ritorno alla normalita') dell'ente per tutta la
 * piattaforma (Q1). Non accende la continuita' di nessuna azienda: scrive lo stato (Redis, K4) e un
 * evento `DICHIARAZIONE` con l'utente, e avvisa gli ADMIN come per un guasto rilevato. Una
 * dichiarazione di NON_DISPONIBILE non si scioglie da sola: resta fino a una dichiarazione OPERATIVO.
 * Se il servizio e' gia' in quello stato non c'e' transizione (la tabella vieta `stato_da = stato_a`):
 * nessun evento, e quindi nemmeno la tenuta della dichiarazione.
 */
@Injectable()
export class DichiaraDisservizioUseCase {
  private readonly logger = new Logger(DichiaraDisservizioUseCase.name)

  constructor(
    private readonly stato: StatoEnteRentriService,
    private readonly eventi: EventiStatoEnteRepository,
    private readonly disponibilita: DisponibilitaRentriService
  ) {}

  async execute(d: DichiarazioneDisservizio): Promise<EsitoDichiarazioneServizio[]> {
    const servizi =
      d.servizi && d.servizi.length > 0 ? [...new Set(d.servizi)] : [...SERVIZI_RENTRI]
    const messaggio = d.messaggio ? sanificaMessaggioEnte(d.messaggio) || null : null

    const esiti = await this.stato.conLockValutazione(async () => {
      const fatti: EsitoDichiarazioneServizio[] = []
      for (const servizio of servizi) {
        const ultimo = await this.eventi.ultimoPerServizio(servizio)
        const statoDa: StatoEnte = ultimo?.statoA ?? 'SCONOSCIUTO'
        if (statoDa === d.stato) {
          fatti.push({ servizio, evento: null })
          continue
        }
        const ora = new Date()
        // Prima lo stato (idempotente), poi lo storico: se Redis non risponde (esito incerto) non si
        // registra nulla e il SUPER_ADMIN riprova; la riconciliazione ripara il caso inverso.
        await this.disponibilita.scriviStato(servizio, d.stato, ora, statoDa)
        const evento = await this.eventi.inserisci({
          servizio,
          statoDa,
          statoA: d.stato,
          fonte: 'DICHIARAZIONE',
          riepilogo: { dichiarazione: true },
          messaggioEnte: messaggio,
          dichiaratoDa: d.utenteId,
          createdAt: ora,
        })
        this.logger.log(`Stato ente ${servizio}: dichiarato ${d.stato} (era ${statoDa})`)
        await this.stato.avvisaSeNonDisponibile(evento)
        fatti.push({ servizio, evento })
      }
      return fatti
    })
    if (esiti === null) {
      throw new ConflictException(
        'Una valutazione dello stato dell’ente è in corso: riprova fra qualche secondo.'
      )
    }
    return esiti
  }
}
