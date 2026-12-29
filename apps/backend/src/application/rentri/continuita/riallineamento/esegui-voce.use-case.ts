import { Injectable, Logger } from '@nestjs/common'
import { segnalaErroreJob } from '../../../../core/monitoring/segnala-errore-job'
import type { ServizioRentri } from '../../../../domain/rentri/continuita/codici'
import { ordinaVoci } from '../../../../domain/rentri/continuita/ordine-riallineamento'
import {
  EsecuzioneRiallineamentoRepository,
  type EsitoScrittura,
  type VoceEsecuzione,
} from './esecuzione-riallineamento.repository'
import {
  CONTROLLI_LOCALI,
  type EsitoEsecuzione,
  type Esecutori,
  type PorteRiallineamento,
} from './esecutori'

/** Durata del lock sulla voce: un worker caduto la libera dopo questo tempo (§5.3). */
export const DURATA_LOCK_VOCE_MS = 10 * 60 * 1000

/** Cosa succede a una voce in un giro. */
export type EsitoVoce =
  | 'FATTA'
  | 'FATTA_ALTROVE'
  | 'NON_DOVUTA'
  | 'RIMANDATA'
  | 'ERRORE'
  | 'IN_ERRORE'
  /** Un altro giro la ha presa, o e' stata chiusa da altri mentre lavoravamo. */
  | 'NON_NOSTRA'
  /** A gesto, oppure il servizio dell'ente non e' operativo: non toccata. */
  | 'SALTATA'

export interface RiepilogoAzienda {
  tenantId: string
  esiti: Record<EsitoVoce, number>
}

export interface OpzioniAzienda {
  /**
   * Servizi per cui l'ente e' operativo (e la quota di ripartenza lo permette): le voci automatiche degli altri
   * servizi restano come sono. Vuoto = nessuna chiamata all'ente (continuita' riaccesa, ente giu' o in ripresa).
   */
  serviziEseguibili: ReadonlySet<ServizioRentri>
  /** Tetto di voci automatiche per azienda in questo giro (ripartenza graduale). Default: tutte. */
  maxVoci?: number
  /** Chiamata a monte: la continuita' si e' riaccesa durante il giro? Se si', ci si ferma. */
  continuitaRiaccesa?: () => Promise<boolean>
}

function esitiVuoti(): Record<EsitoVoce, number> {
  return {
    FATTA: 0,
    FATTA_ALTROVE: 0,
    NON_DOVUTA: 0,
    RIMANDATA: 0,
    ERRORE: 0,
    IN_ERRORE: 0,
    NON_NOSTRA: 0,
    SALTATA: 0,
  }
}

/**
 * Esecuzione del riallineamento di UNA azienda (K8b). Due passi:
 * 1. controlli locali (nessuna chiamata all'ente, sempre): un FIR annullato rende non dovute le voci di trasmissione
 *    e di copia, una copia cartacea gia' registrata chiude la sua voce, anche se a gesto;
 * 2. voci automatiche nell'ordine di §5.3 (`ordinaVoci`): ognuna si prende con un lock a scadenza, passa dal suo
 *    esecutore e finisce `FATTA`/`FATTA_ALTROVE`/`NON_DOVUTA`, torna `DA_FARE` (in attesa) o va in errore. Il quinto
 *    errore, o un errore definitivo, la lascia `IN_ERRORE` per l'utente.
 * Un errore su una voce non ferma le altre.
 */
@Injectable()
export class EseguiVoceUseCase {
  private readonly logger = new Logger(EseguiVoceUseCase.name)

  constructor(
    private readonly repository: EsecuzioneRiallineamentoRepository,
    private readonly porte: PorteRiallineamento,
    private readonly esecutori: Esecutori,
    private readonly durataLockMs: number = DURATA_LOCK_VOCE_MS
  ) {}

  async eseguiAzienda(
    tenantId: string,
    opzioni: OpzioniAzienda,
    adesso: Date = new Date()
  ): Promise<RiepilogoAzienda> {
    const esiti = esitiVuoti()
    const aperte = await this.repository.vociAperte(tenantId, adesso)

    // Passo 1: controlli locali, anche per le voci a gesto.
    const restanti: VoceEsecuzione[] = []
    for (const voce of aperte) {
      const chiusa = await this.controlloLocale(tenantId, voce)
      if (chiusa) esiti[chiusa]++
      // Una voce IN_ERRORE si guarda solo in locale: rieseguirla spetta all'utente («Riprova»).
      else if (voce.stato !== 'IN_ERRORE') restanti.push(voce)
    }

    // Passo 2: automatiche, in ordine.
    const automatiche = restanti.filter(v => this.esecutori[v.tipo] !== undefined)
    esiti.SALTATA += restanti.length - automatiche.length
    const ordinate = ordinaVoci(
      automatiche.map(v => ({
        id: v.id,
        tenantId: v.tenantId,
        tipo: v.tipo,
        scadenza: v.scadenza,
        riferimento: v.riferimento,
        progressivo: null,
      }))
    )
    const perId = new Map(automatiche.map(v => [v.id, v]))
    let eseguite = 0
    for (const { id } of ordinate) {
      const voce = perId.get(id) as VoceEsecuzione
      const esecutore = this.esecutori[voce.tipo]
      if (!esecutore || !opzioni.serviziEseguibili.has(esecutore.servizio)) {
        esiti.SALTATA++
        continue
      }
      if (opzioni.maxVoci !== undefined && eseguite >= opzioni.maxVoci) {
        esiti.SALTATA++
        continue
      }
      // La continuita' puo' riaccendersi mentre si lavora: le voci automatiche si sospendono.
      if (opzioni.continuitaRiaccesa && (await opzioni.continuitaRiaccesa())) {
        esiti.SALTATA++
        continue
      }
      eseguite++
      esiti[await this.eseguiVoce(tenantId, voce)]++
    }
    return { tenantId, esiti }
  }

  /** Chiude la voce se il controllo locale lo decide. Ritorna l'esito contato, o `null` se resta aperta. */
  private async controlloLocale(
    tenantId: string,
    voce: VoceEsecuzione
  ): Promise<'FATTA' | 'NON_DOVUTA' | null> {
    const controllo = CONTROLLI_LOCALI[voce.tipo]
    if (!controllo) return null
    try {
      const chiusura = await controllo({ tenantId, voce }, this.porte)
      if (!chiusura) return null
      const scritta = await this.repository.chiudiLocale(tenantId, voce.id, {
        stato: chiusura.tipo,
        motivo: chiusura.tipo === 'FATTA' ? chiusura.prova : chiusura.motivo,
      })
      return scritta === 'SCRITTA' ? chiusura.tipo : null
    } catch (errore) {
      this.segnala('controlloLocaleRiallineamento', errore, tenantId, voce)
      return null
    }
  }

  /** Esegue UNA voce automatica. Mai un'eccezione: un guasto diventa un errore della voce. */
  async eseguiVoce(tenantId: string, voce: VoceEsecuzione): Promise<EsitoVoce> {
    const esecutore = this.esecutori[voce.tipo]
    if (!esecutore) return 'SALTATA'
    const lock = await this.repository.prendiInCarico(tenantId, voce.id, this.durataLockMs)
    if (!lock) return 'NON_NOSTRA'

    let esito: EsitoEsecuzione
    try {
      esito = await esecutore.esegui({ tenantId, voce })
    } catch (errore) {
      this.segnala('eseguiVoceRiallineamento', errore, tenantId, voce)
      esito = {
        tipo: 'ERRORE',
        codice: 'RIALLINEAMENTO_ERRORE_ESECUZIONE',
        messaggio: errore instanceof Error ? errore.message : String(errore),
      }
    }
    return this.applica(tenantId, voce, lock, esito)
  }

  private async applica(
    tenantId: string,
    voce: VoceEsecuzione,
    lock: Date,
    esito: EsitoEsecuzione
  ): Promise<EsitoVoce> {
    const soloSeNostra = (scritta: EsitoScrittura, esitoVoce: EsitoVoce): EsitoVoce =>
      scritta === 'SCRITTA' ? esitoVoce : 'NON_NOSTRA'
    try {
      switch (esito.tipo) {
        case 'FATTA':
          return soloSeNostra(
            await this.repository.chiudi(tenantId, voce.id, lock, {
              stato: 'FATTA',
              motivo: esito.prova,
            }),
            'FATTA'
          )
        case 'FATTA_ALTROVE':
          return soloSeNostra(
            await this.repository.chiudi(tenantId, voce.id, lock, {
              stato: 'FATTA_ALTROVE',
              motivo: esito.prova,
            }),
            'FATTA_ALTROVE'
          )
        case 'NON_DOVUTA':
          return soloSeNostra(
            await this.repository.chiudi(tenantId, voce.id, lock, {
              stato: 'NON_DOVUTA',
              motivo: esito.motivo,
            }),
            'NON_DOVUTA'
          )
        case 'RIMANDATA':
          return soloSeNostra(await this.repository.rilascia(tenantId, voce.id, lock), 'RIMANDATA')
        case 'ERRORE': {
          const r = await this.repository.registraErrore(tenantId, voce.id, lock, {
            codice: esito.codice,
            messaggio: esito.messaggio,
            definitivo: esito.definitivo,
          })
          if (r.esito === 'PERSA') return 'NON_NOSTRA'
          return r.stato === 'IN_ERRORE' ? 'IN_ERRORE' : 'ERRORE'
        }
      }
    } catch (errore) {
      // La scrittura dell'esito e' fallita: la voce resta `IN_CORSO` e si riprende alla scadenza del lock.
      this.segnala('applicaEsitoRiallineamento', errore, tenantId, voce)
      return 'NON_NOSTRA'
    }
  }

  private segnala(job: string, errore: unknown, tenantId: string, voce: VoceEsecuzione): void {
    this.logger.error(
      `Riallineamento RENTRI: ${job} fallito (azienda ${tenantId}, voce ${voce.id}, ${voce.tipo})`,
      errore instanceof Error ? errore.stack : String(errore)
    )
    segnalaErroreJob(job, errore, { tenantId, voceId: voce.id, tipo: voce.tipo })
  }
}
