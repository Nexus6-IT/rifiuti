import { Injectable } from '@nestjs/common'

import { PrismaSistemaService } from '../../../infrastructure/persistence/prisma-sistema.service'
import { ChiaveEvidenza, LettoreEvidenze } from './probes/job-schedulati.probe'
import { MisuraFreschezza } from './probes/freschezza.probe'
import { StatoCredenziale } from './probes/credenziali.probe'
import { calcolaGiorniAllaScadenzaCertificato } from '../../../infrastructure/rentri/rentri-certificato-scadenza.util'
import { MESSAGGIO_CATALOGO_CAUSALI_VUOTO } from '../../registro/causali/catalogo-causali-avvio.service'
import { ABBONAMENTO_OPERATIVO_DEL_GRUPPO } from '../../billing/contratto-gruppo.service'
import { escludiPiattaforma } from '../../../core/context/azienda-piattaforma'

/**
 * Le letture in banca dati che alimentano la pagina «Stato del sistema».
 *
 * USA IL CLIENT DI SISTEMA (`PrismaSistemaService`, BYPASSRLS), NON quello
 * applicativo: questa pagina misura la PIATTAFORMA, non un'azienda — ogni
 * lettura attraversa tutte le aziende, e con le policy attive il client
 * normale risponderebbe a una domanda diversa da quella posta. E' anche il
 * motivo per cui la pagina e' riservata al SUPER_ADMIN (v. controller):
 * mostrare dati di sistema a un ADMIN di tenant sarebbe una fuga di
 * informazioni fra aziende.
 *
 * Ogni lettura e' un aggregato (`_max`/`findFirst` su indice): nessuna
 * scansione di tabella, nessun carico apprezzabile ad ogni apertura della
 * pagina — che comunque risponde da cache per la maggior parte delle volte.
 */
@Injectable()
export class EvidenzeDbService implements LettoreEvidenze {
  constructor(private readonly sistema: PrismaSistemaService) {}

  async ultimoEffetto(chiave: ChiaveEvidenza): Promise<Date | null> {
    switch (chiave) {
      case 'riconciliazione-rentri': {
        const riga = await this.sistema.rENTRISyncLog.findFirst({
          where: { origine: 'RICONCILIAZIONE' },
          orderBy: { createdAt: 'desc' },
          select: { createdAt: true },
        })
        return riga?.createdAt ?? null
      }
      case 'codifiche-rentri': {
        const aggregato = await this.sistema.rentriCodificaSemplice.aggregate({
          _max: { updatedAt: true },
        })
        return aggregato._max.updatedAt ?? null
      }
      case 'dati-riferimento': {
        const aggregato = await this.sistema.cERCode.aggregate({ _max: { updatedAt: true } })
        return aggregato._max.updatedAt ?? null
      }
      case 'notifiche': {
        const aggregato = await this.sistema.notification.aggregate({ _max: { createdAt: true } })
        return aggregato._max.createdAt ?? null
      }
    }
  }

  /**
   * Misure di freschezza. Solo il backup ha una cadenza attesa, e viene letta
   * dalla pianificazione attiva invece di essere scritta a mano qui: se
   * qualcuno cambia la frequenza dei backup, la soglia della pagina cambia
   * con lei — altrimenti la pagina allarmerebbe (o tacerebbe) sulla base di
   * un numero che nessuno ha piu' aggiornato.
   */
  async freschezza(): Promise<MisuraFreschezza[]> {
    const [ultimoFir, ultimaTrasmissione, ultimaAttivita, backup] = await Promise.all([
      this.sistema.fIR.aggregate({ _max: { createdAt: true } }),
      this.sistema.rENTRISyncLog.findFirst({
        where: { status: 'SUCCESS' },
        orderBy: { createdAt: 'desc' },
        select: { createdAt: true },
      }),
      this.sistema.activityLog.aggregate({ _max: { createdAt: true } }),
      this.misuraBackup(),
    ])

    return [
      {
        key: 'ultimo-fir',
        label: 'Ultimo formulario emesso',
        ultimo: ultimoFir._max.createdAt ?? null,
        descrizioneEvento: 'ultimo formulario emesso',
      },
      {
        key: 'ultima-trasmissione-rentri',
        label: 'Ultima trasmissione RENTRI riuscita',
        ultimo: ultimaTrasmissione?.createdAt ?? null,
        descrizioneEvento: 'ultima trasmissione riuscita',
      },
      {
        key: 'ultima-attivita',
        label: "Ultima attivita' registrata",
        ultimo: ultimaAttivita._max.createdAt ?? null,
        descrizioneEvento: "ultima attivita' registrata",
      },
      backup,
    ]
  }

  /**
   * Credenziali RENTRI delle sole aziende con abbonamento operativo (radice del gruppo) — stesso insieme che
   * il job giornaliero di scadenza considera (`RentriCertificatoScadenzaJob`):
   * allarmare sul certificato scaduto di un'azienda cessata sarebbe rumore.
   *
   * Legge il solo `certificatePem` (dato pubblico del certificato): la chiave
   * privata cifrata non viene nemmeno caricata in memoria per fare questo
   * conto.
   */
  async credenziali(): Promise<StatoCredenziale[]> {
    const tenantAttivi = await this.sistema.tenant.findMany({
      where: escludiPiattaforma({ OR: ABBONAMENTO_OPERATIVO_DEL_GRUPPO }),
      select: { id: true },
    })

    const credenziali = await this.sistema.rentriCredential.findMany({
      where: { tenantId: { in: tenantAttivi.map(t => t.id) } },
      select: { tenantId: true, certificatePem: true },
    })

    return credenziali.map(credenziale => {
      const giorni = calcolaGiorniAllaScadenzaCertificato(credenziale.certificatePem)
      return {
        key: credenziale.tenantId,
        label: 'Certificato RENTRI',
        giorniAllaScadenza: giorni,
        scadenzaAl: giorni === null ? null : new Date(Date.now() + giorni * 86_400_000),
        presente: true,
      }
    })
  }

  /** Verifica di raggiungibilita' della banca dati: contatto reale, non config. */
  async verificaConnessione(): Promise<string> {
    await this.sistema.$queryRaw`SELECT 1`
    return 'query SELECT 1 eseguita'
  }

  /** Il catalogo di sistema delle causali deve avere righe: vuoto = MUD che esclude tutto. */
  async verificaCatalogoCausali(): Promise<string> {
    const righe = await this.sistema.causaleRegistro.count()
    if (righe === 0) {
      throw new Error(MESSAGGIO_CATALOGO_CAUSALI_VUOTO)
    }
    return `${righe} causali di sistema presenti`
  }

  /**
   * Sonda della numerazione senza buchi (fatturazione, Q41): chiama la funzione SQL
   * `fatturazione_violazioni_numerazione()` col client di sistema (il ruolo applicativo non puo'
   * eseguirla). Restituisce solo conteggi per azienda, nessun dato dei documenti; le aziende senza
   * violazioni non compaiono.
   */
  async violazioniNumerazione(): Promise<{ tenantId: string; violazioni: number }[]> {
    const righe = await this.sistema.$queryRaw<{ tenant_id: string; violazioni: number }[]>`
      SELECT tenant_id::text AS tenant_id, violazioni
      FROM fatturazione_violazioni_numerazione()
      WHERE violazioni > 0
      ORDER BY tenant_id`
    return righe.map(r => ({ tenantId: r.tenant_id, violazioni: Number(r.violazioni) }))
  }

  /**
   * Voce di stato della numerazione: solleva se una azienda ha violazioni, cosi' la voce diventa
   * `error`. Il messaggio riporta solo i conteggi, mai gli id delle aziende.
   */
  async verificaNumerazioneFatturazione(): Promise<string> {
    const violazioni = await this.violazioniNumerazione()
    if (violazioni.length > 0) {
      const totale = violazioni.reduce((somma, r) => somma + r.violazioni, 0)
      throw new Error(
        `Numerazione delle fatture non coerente: ${totale} violazioni in ${violazioni.length} aziende`
      )
    }
    return 'nessuna violazione della numerazione delle fatture'
  }

  /**
   * Voce di stato delle trasmissioni SDI (4.5f T1): solleva se ci sono trasmissioni `INCERTA` (esito
   * dell'invio ignoto) o `IN_INVIO` (presa in carico e mai conclusa: il job e' morto a meta') ferme da
   * oltre un'ora, su tutte le aziende. Scarti ed errori d'invio sono lavoro dell'azienda (avvisi in-app
   * agli ADMIN), non guasti della piattaforma: qui non contano. Solo conteggi, mai id o nomi.
   */
  async verificaTrasmissioniSdi(): Promise<string> {
    const [r] = await this.sistema.$queryRaw<{ incerte: number; bloccate: number }[]>`
      SELECT count(*) FILTER (WHERE stato = 'INCERTA')::int AS incerte,
             count(*) FILTER (WHERE stato = 'IN_INVIO')::int AS bloccate
      FROM trasmissioni_sdi
      WHERE stato IN ('INCERTA', 'IN_INVIO') AND updated_at < now() - interval '1 hour'`
    const incerte = Number(r?.incerte ?? 0)
    const bloccate = Number(r?.bloccate ?? 0)
    if (incerte + bloccate > 0) {
      throw new Error(
        `Trasmissioni SDI ferme da oltre un'ora: ${incerte} con esito incerto, ${bloccate} in invio`
      )
    }
    return "nessuna trasmissione SDI ferma da oltre un'ora"
  }

  /**
   * Voce di stato dei pacchetti di conservazione (C9, §4.9): solleva se, su tutte le aziende, ci sono pacchetti
   * `INCERTO` da oltre un'ora, `ERRORE_VERSAMENTO` o `RIFIUTATO`, o `IN_VERSAMENTO` fermi da oltre 15 minuti (il job
   * di versamento e' morto a meta'). Contano SOLO i pacchetti dell'ambiente corrente della configurazione e solo
   * l'ultimo di ogni catena (un `RIFIUTATO` gia' sostituito da «Riprova» non e' piu' un guasto); `ANNULLATO` non e' mai
   * un guasto. Un `ERRORE_VERSAMENTO` per `SORGENTE_ALTERATA` NON e' un guasto della piattaforma e «Riprova» non lo
   * sblocca (serve una decisione umana): si conta a parte come «da gestire» e non tiene la voce rossa per sempre.
   * «Da quanto» dell'INCERTO e' l'ultimo evento di ingresso nello stato (non `updated_at`, che la riconciliazione tocca
   * a ogni giro). Il lavoro per l'azienda ha gli avvisi in-app agli ADMIN: qui e' la spia per la piattaforma. Solo
   * conteggi, mai id, nomi o contenuti.
   */
  async verificaPacchettiConservazione(): Promise<string> {
    const [r] = await this.sistema.$queryRaw<
      {
        incerti: number
        errori: number
        rifiutati: number
        fermi: number
        da_gestire: number
      }[]
    >`
      SELECT count(*) FILTER (WHERE p.stato = 'INCERTO'
                                AND COALESCE(ev.ingresso, p.created_at) < now() - interval '1 hour')::int AS incerti,
             count(*) FILTER (WHERE p.stato = 'ERRORE_VERSAMENTO'
                                AND p.ultimo_errore_codice IS DISTINCT FROM 'SORGENTE_ALTERATA')::int AS errori,
             count(*) FILTER (WHERE p.stato = 'RIFIUTATO')::int AS rifiutati,
             count(*) FILTER (WHERE p.stato = 'IN_VERSAMENTO'
                                AND COALESCE(p.prenotato_il, p.updated_at) < now() - interval '15 minutes')::int AS fermi,
             count(*) FILTER (WHERE p.stato = 'ERRORE_VERSAMENTO'
                                AND p.ultimo_errore_codice = 'SORGENTE_ALTERATA')::int AS da_gestire
      FROM pacchetti_conservazione p
      JOIN configurazioni_conservazione c ON c.tenant_id = p.tenant_id AND c.ambiente = p.ambiente
      LEFT JOIN LATERAL (
        SELECT e.creato_il AS ingresso
        FROM eventi_pacchetto_conservazione e
        WHERE e.tenant_id = p.tenant_id AND e.pacchetto_id = p.id AND e.stato_a = p.stato
        ORDER BY e.ordine DESC LIMIT 1
      ) ev ON true
      WHERE p.stato IN ('INCERTO', 'ERRORE_VERSAMENTO', 'RIFIUTATO', 'IN_VERSAMENTO')
        AND NOT EXISTS (SELECT 1 FROM pacchetti_conservazione s
                        WHERE s.tenant_id = p.tenant_id AND s.sostituisce_id = p.id)`
    const incerti = Number(r?.incerti ?? 0)
    const errori = Number(r?.errori ?? 0)
    const rifiutati = Number(r?.rifiutati ?? 0)
    const fermi = Number(r?.fermi ?? 0)
    const daGestire = Number(r?.da_gestire ?? 0)
    const nota = daGestire > 0 ? `; ${daGestire} da gestire a mano (sorgente alterata)` : ''
    if (incerti + errori + rifiutati + fermi > 0) {
      throw new Error(
        `Pacchetti di conservazione in difficolta: ${incerti} incerti da oltre un'ora, ${errori} in errore di versamento, ${rifiutati} rifiutati, ${fermi} in versamento da oltre 15 minuti${nota}`
      )
    }
    return `nessun pacchetto di conservazione incerto, in errore, rifiutato o fermo in versamento${nota}`
  }

  private async misuraBackup(): Promise<MisuraFreschezza> {
    const pianificazione = await this.sistema.backupSchedule.findFirst({
      where: { isActive: true },
      orderBy: { nextRunAt: 'asc' },
      select: { frequency: true },
    })

    const base = {
      key: 'ultimo-backup',
      label: 'Ultimo backup riuscito',
      descrizioneEvento: 'ultimo backup riuscito',
    }

    if (!pianificazione) {
      return {
        ...base,
        ultimo: null,
        spenta: {
          motivo:
            'Nessuna pianificazione di backup attiva: nulla da rispettare, nulla da misurare.',
        },
      }
    }

    const ultimo = await this.sistema.backupHistory.findFirst({
      where: { status: 'SUCCESS' },
      orderBy: { completedAt: 'desc' },
      select: { completedAt: true },
    })

    return {
      ...base,
      ultimo: ultimo?.completedAt ?? null,
      cadenzaAttesaMs: CADENZA_BACKUP_MS[pianificazione.frequency],
    }
  }
}

/** Cadenza attesa per frequenza dichiarata nella pianificazione di backup. */
const CADENZA_BACKUP_MS: Record<string, number> = {
  HOURLY: 3_600_000,
  DAILY: 24 * 3_600_000,
  WEEKLY: 7 * 24 * 3_600_000,
  MONTHLY: 31 * 24 * 3_600_000,
}
