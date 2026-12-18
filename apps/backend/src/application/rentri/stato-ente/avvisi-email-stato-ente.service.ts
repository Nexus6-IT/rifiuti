// Avvisi EMAIL del disservizio RENTRI agli amministratori (pila 14, P3b; piano continuita' §9 punto 5).
//
// Gli avvisi in app (`AvvisiStatoEnteService`) restano com'erano. L'email si aggiunge solo con
// `RENTRI_AVVISI_EMAIL_ATTIVI=true` (L5/L8: il testo del rilevamento non e' validato dal legale):
//  - alla transizione a NON_DISPONIBILE di un servizio: una email per azienda e per evento;
//  - promemoria a continuita' accesa da oltre 24 ore con l'ente di nuovo operativo: una ogni 24 ore per periodo
//    (chiave con scadenza 24 h: parte insieme all'avviso in app, non a mezzanotte, e si ripete a distanza di un giorno).
// Destinatari: gli ADMIN attivi dell'azienda (`DestinatariAdminAziendaService`, stessa regola della
// conservazione), una email a testa. Una sola email per azienda e chiave anche con piu' istanze: `SET NX EX`
// su Redis; se Redis non risponde non si invia e si riprova al giro dopo; se l'SMTP fallisce per tutti la chiave
// si rilascia. Il testo e' generico: servizi coinvolti e conseguenze operative, mai numeri di FIR, dati di altre
// aziende, nome dell'azienda, ne' frasi su termini, proroghe o legittimita' del cartaceo (L1, L4, L8); il testo
// libero della dichiarazione e il messaggio dell'ente non entrano mai nell'email.
import { Inject, Injectable, Logger } from '@nestjs/common'
import { segnalaErroreJob } from '../../../core/monitoring/segnala-errore-job'
import { EmailService } from '../../../infrastructure/email/email.service'
import { TemplateService } from '../../../infrastructure/email/template.service'
import { DestinatariAdminAziendaService } from '../../notifications/destinatari-admin-azienda'
import { avvisiEmailRentriAttivi } from './avvisi-email-attivi'
import {
  AVVISI_EMAIL_STATO_ENTE_STORE,
  chiaveAvvisoTransizione,
  chiavePromemoriaContinuita,
  SCADENZA_CHIAVE_PROMEMORIA_SECONDI,
} from './avvisi-email-stato-ente.store'
import type { AvvisiEmailStore } from './avvisi-email-stato-ente.store'
import { EFFETTI_EMAIL, ETICHETTE } from './etichette-servizi-ente'
import type { EventoStatoEnte } from './eventi-stato-ente.repository'

const URL_PAGINA = '/rentri/continuita'
export const OGGETTO_EMAIL_ENTE_NON_DISPONIBILE = '[WasteFlow] Servizio RENTRI non disponibile'
export const OGGETTO_EMAIL_PROMEMORIA_CONTINUITA = '[WasteFlow] Continuità RENTRI ancora attiva'

export type EsitoEmailAvviso =
  | { esito: 'SPENTO' }
  | { esito: 'INVIATA'; destinatari: number; falliti: number }
  | { esito: 'GIA_INVIATA' }
  | { esito: 'SENZA_DESTINATARI' }
  | { esito: 'REDIS_NON_DISPONIBILE' }

const QUANDO_ROMA = {
  format(data: Date): string {
    const f = (opzioni: Intl.DateTimeFormatOptions) =>
      new Intl.DateTimeFormat('it-IT', { timeZone: 'Europe/Rome', ...opzioni }).format(data)
    return `${f({ day: '2-digit', month: '2-digit' })} alle ${f({ hour: '2-digit', minute: '2-digit' })}`
  },
}

interface ContenutoEmail {
  oggetto: string
  titolo: string
  paragrafi: string[]
}

/** Testo della transizione: solo servizio, ora e conseguenze operative. */
export function contenutoNonDisponibile(evento: EventoStatoEnte): ContenutoEmail {
  const servizio = ETICHETTE[evento.servizio]
  const quando = QUANDO_ROMA.format(evento.createdAt)
  return {
    oggetto: OGGETTO_EMAIL_ENTE_NON_DISPONIBILE,
    titolo: 'Servizio RENTRI non disponibile',
    paragrafi: [
      `Secondo le verifiche di WasteFlow il servizio «${servizio}» dell’ente RENTRI risulta non disponibile dal ${quando}.`,
      EFFETTI_EMAIL[evento.servizio],
      'Non ripetere le operazioni: lo stato si controlla dalla pagina Continuità RENTRI.',
    ],
  }
}

export function contenutoPromemoriaContinuita(): ContenutoEmail {
  return {
    oggetto: OGGETTO_EMAIL_PROMEMORIA_CONTINUITA,
    titolo: 'Continuità RENTRI ancora attiva',
    paragrafi: [
      'La continuità RENTRI della tua azienda è accesa da oltre 24 ore e, secondo le verifiche di WasteFlow, l’ente risulta di nuovo operativo.',
      'Dalla pagina Continuità RENTRI puoi controllare lo stato e, se non serve più, spegnerla.',
    ],
  }
}

@Injectable()
export class AvvisiEmailStatoEnteService {
  private readonly logger = new Logger(AvvisiEmailStatoEnteService.name)

  constructor(
    private readonly email: EmailService,
    private readonly templates: TemplateService,
    @Inject(AVVISI_EMAIL_STATO_ENTE_STORE) private readonly store: AvvisiEmailStore,
    private readonly destinatariAdmin: DestinatariAdminAziendaService
  ) {}

  /**
   * Email della transizione a NON_DISPONIBILE per UNA azienda. Da chiamare FUORI da un contesto tenant
   * (la lettura dei destinatari apre il proprio). Lancia solo se l'invio fallisce per tutti (chiave rilasciata).
   */
  avvisaTransizione(tenantId: string, evento: EventoStatoEnte): Promise<EsitoEmailAvviso> {
    if (evento.statoA !== 'NON_DISPONIBILE') return Promise.resolve({ esito: 'SPENTO' })
    return this.invia(
      tenantId,
      chiaveAvvisoTransizione(tenantId, evento.id),
      contenutoNonDisponibile(evento)
    )
  }

  /** Promemoria di continuita' per UNA azienda e un periodo: al massimo uno al giorno (giorno di Roma). */
  promemoriaContinuita(tenantId: string, periodoId: string): Promise<EsitoEmailAvviso> {
    return this.invia(
      tenantId,
      chiavePromemoriaContinuita(tenantId, periodoId),
      contenutoPromemoriaContinuita(),
      SCADENZA_CHIAVE_PROMEMORIA_SECONDI
    )
  }

  private async invia(
    tenantId: string,
    chiave: string,
    contenuto: ContenutoEmail,
    scadenzaChiaveSecondi?: number
  ): Promise<EsitoEmailAvviso> {
    if (!avvisiEmailRentriAttivi()) return { esito: 'SPENTO' }

    try {
      if (!(await this.store.acquisisci(chiave, scadenzaChiaveSecondi)))
        return { esito: 'GIA_INVIATA' }
    } catch {
      // Il warn lo scrive il chiamante, una volta per giro (non una per azienda o periodo).
      return { esito: 'REDIS_NON_DISPONIBILE' }
    }

    let destinatari: string[]
    try {
      destinatari = await this.destinatariAdmin.emailAdmin(tenantId)
    } catch (errore: unknown) {
      await this.store.rilascia(chiave)
      throw errore
    }
    if (destinatari.length === 0) {
      // La chiave resta: un solo avviso al log e a Bugsink per evento/giorno, non uno a ogni giro.
      this.logger.warn(
        `Avviso email RENTRI azienda ${tenantId}: nessun amministratore a cui scrivere`
      )
      segnalaErroreJob(
        'avvisiEmailStatoEnteRentri',
        new Error('Avviso email RENTRI senza destinatari'),
        { tenantId }
      )
      return { esito: 'SENZA_DESTINATARI' }
    }

    let inviate = 0
    let falliti = 0
    let ultimoErrore: unknown
    try {
      const pannelloUrl = `${process.env.PUBLIC_URL || 'https://wasteflow.app'}${URL_PAGINA}`
      const html = await this.templates.render('avviso-ente-rentri', {
        subject: contenuto.oggetto,
        titolo: contenuto.titolo,
        paragrafi: contenuto.paragrafi,
        pannelloUrl,
      })
      const text = [
        'Gentile amministratore,',
        '',
        ...contenuto.paragrafi.flatMap(p => [p, '']),
        `Apri la pagina Continuità RENTRI: ${pannelloUrl}`,
      ].join('\n')
      // Una email a testa: nessun indirizzo e' visibile agli altri.
      for (const to of destinatari) {
        try {
          await this.email.sendEmail({
            to,
            subject: contenuto.oggetto,
            html,
            text,
            senzaDatiNeiLog: true,
          })
          inviate++
        } catch (errore: unknown) {
          falliti++
          ultimoErrore = errore
        }
      }
    } catch (errore: unknown) {
      await this.store.rilascia(chiave)
      throw errore
    }
    if (inviate === 0) {
      await this.store.rilascia(chiave)
      throw ultimoErrore instanceof Error ? ultimoErrore : new Error('invio dell’avviso fallito')
    }
    if (falliti > 0) {
      this.logger.warn(
        `Avviso email RENTRI azienda ${tenantId}: ${falliti} destinatari su ${destinatari.length} non raggiunti`
      )
    }
    return { esito: 'INVIATA', destinatari: inviate, falliti }
  }
}
