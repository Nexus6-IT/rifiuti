import { Injectable, Logger } from '@nestjs/common'
import { segnalaErroreJob } from '../../../../core/monitoring/segnala-errore-job'
import { rifiutoPericoloso } from '../../../../domain/fir/rifiuto-pericoloso'
import { soggettoCoincide } from '../../soggetto-tenant-rentri'
import type { PeriodoContinuita } from '../periodi-continuita.repository'
import { AvvisiRiallineamentoService } from './avvisi-riallineamento.service'
import {
  PeriodoContinuitaApertoError,
  PeriodoContinuitaNonTrovatoError,
} from './riallineamento-errori'
import {
  CandidatiElenco,
  NuovaVoce,
  RiallineamentiRepository,
  SoggettoFir,
} from './riallineamenti.repository'
import { calcolaScadenzaVoce } from './scadenze-riallineamento'

/**
 * Le voci dell'elenco di un periodo CHIUSO (piano §5.2, decisione Q2 = opzione 1: i FIR emessi su carta restano
 * cartacei, al ritorno si fanno solo gli adempimenti dovuti, senza creare il formulario digitale).
 *
 * - FIR cartaceo annullato in continuita'  -> `NUMERO_DA_ANNULLARE` (e nessun'altra voce per quel FIR);
 * - FIR cartaceo non annullato, con rifiuto pericoloso, dove l'azienda compare fra i soggetti -> `TRASMISSIONE_PERICOLOSO`;
 * - FIR cartaceo non annullato dove l'azienda e' fra i trasportatori -> `COPIA_CARTACEA`;
 * - registro con annotazioni rimaste in coda o sospese nel periodo -> `TRASMISSIONE_REGISTRO` (oggetto = il registro).
 *
 * - FIR digitale ancora incerto o in sospeso alla chiusura -> `FIR_DIGITALE_DA_VERIFICARE` (senza scadenza).
 *
 * NON generata: `OPERAZIONE_SOSPESA` (i 409 del periodo non si registrano: l'API lo dichiara con `tipiNonGenerati`).
 * `elenco_completo_il` vuol dire «elenco costruito dai dati disponibili», non «tutte le operazioni rifiutate sono
 * elencate». Funzione pura: l'ordine delle voci e' quello dei candidati.
 */
export function costruisciVoci(
  periodo: PeriodoContinuita,
  candidati: CandidatiElenco,
  env: Readonly<Record<string, string | undefined>> = process.env
): NuovaVoce[] {
  if (!periodo.chiusoIl) throw new PeriodoContinuitaApertoError()
  const chiusoIl = periodo.chiusoIl
  const sonoIo = (s: SoggettoFir) =>
    soggettoCoincide(candidati.identificativiAzienda, s.codiceFiscale, s.partitaIva)
  const voci: NuovaVoce[] = []

  for (const fir of candidati.fir) {
    if (fir.annullato) {
      voci.push({
        tipo: 'NUMERO_DA_ANNULLARE',
        oggettoTipo: 'FIR',
        oggettoId: fir.id,
        scadenza: calcolaScadenzaVoce('NUMERO_DA_ANNULLARE', { chiusoIl }, env),
      })
      continue
    }
    const pericoloso = rifiutoPericoloso({
      cerCode: fir.cerCode,
      caratteristichePericolo: fir.caratteristichePericolo,
    })
    const compare =
      sonoIo(fir.produttore) || fir.trasportatori.some(sonoIo) || sonoIo(fir.destinatario)
    if (pericoloso && compare) {
      voci.push({
        tipo: 'TRASMISSIONE_PERICOLOSO',
        oggettoTipo: 'FIR',
        oggettoId: fir.id,
        scadenza: calcolaScadenzaVoce('TRASMISSIONE_PERICOLOSO', { chiusoIl }, env),
      })
    }
    if (fir.trasportatori.some(sonoIo)) {
      voci.push({
        tipo: 'COPIA_CARTACEA',
        oggettoTipo: 'FIR',
        oggettoId: fir.id,
        scadenza: calcolaScadenzaVoce('COPIA_CARTACEA', { chiusoIl }, env),
      })
    }
  }

  for (const firId of candidati.firDigitali) {
    voci.push({
      tipo: 'FIR_DIGITALE_DA_VERIFICARE',
      oggettoTipo: 'FIR',
      oggettoId: firId,
      scadenza: calcolaScadenzaVoce('FIR_DIGITALE_DA_VERIFICARE', { chiusoIl }, env),
    })
  }

  for (const registro of candidati.registri) {
    voci.push({
      tipo: 'TRASMISSIONE_REGISTRO',
      oggettoTipo: 'REGISTRO',
      oggettoId: registro.registroId,
      scadenza: calcolaScadenzaVoce(
        'TRASMISSIONE_REGISTRO',
        { chiusoIl, annotazionePiuVecchia: registro.annotazionePiuVecchia },
        env
      ),
    })
  }
  return voci
}

export interface EsitoCostruzioneElenco {
  periodoId: string
  /** Voci nate in questa chiamata. */
  nate: number
  /** Voci del periodo dopo la chiamata. */
  totale: number
  /** Vero se e' la prima volta che l'elenco del periodo viene completato. */
  elencoSegnato: boolean
}

export interface CostruisciElencoInput {
  tenantId: string
  periodoId: string
}

/**
 * Costruisce (o ricostruisce, senza doppioni) l'elenco di riallineamento di un periodo chiuso. Chiamato dalla
 * chiusura (`DisattivaContinuitaUseCase`) e, in sicurezza, dal job di riallineamento per i periodi chiusi senza
 * elenco completo (K8b). Si puo' richiamare anche su un periodo con l'elenco gia' completo (idempotente: nessun
 * doppione, l'avviso di nascita non si ripete e, se era fallito, si ritenta qui). Gli avvisi agli ADMIN non si duplicano.
 */
@Injectable()
export class CostruisciElencoUseCase {
  private readonly logger = new Logger(CostruisciElencoUseCase.name)

  constructor(
    private readonly repository: RiallineamentiRepository,
    private readonly avvisi: AvvisiRiallineamentoService
  ) {}

  async execute(input: CostruisciElencoInput): Promise<EsitoCostruzioneElenco> {
    const periodo = await this.repository.trovaPeriodo(input.tenantId, input.periodoId)
    if (!periodo) throw new PeriodoContinuitaNonTrovatoError()
    if (!periodo.chiusoIl) throw new PeriodoContinuitaApertoError()

    const candidati = await this.repository.leggiCandidati(input.tenantId, periodo)
    const voci = costruisciVoci(periodo, candidati)
    const esito = await this.repository.generaElenco(input.tenantId, periodo.id, voci)

    // L'avviso e' a parte e idempotente: un guasto non toglie l'elenco, e una nuova chiamata lo ritenta.
    try {
      await this.avvisi.nascitaElenco(input.tenantId, periodo.id, esito.totale)
    } catch (errore) {
      this.logger.error(
        `Avviso di nascita dell'elenco di riallineamento non creato (periodo ${periodo.id})`,
        errore instanceof Error ? errore.stack : String(errore)
      )
      segnalaErroreJob('avvisoNascitaElencoRiallineamento', errore, { tenantId: input.tenantId })
    }
    return { periodoId: periodo.id, ...esito }
  }

  /**
   * K8b la chiama a ogni giro per azienda: ricostruisce i periodi chiusi che hanno un FIR annullato senza la voce
   * `NUMERO_DA_ANNULLARE` (annullamento dopo la chiusura). Dopo la ricostruzione la condizione non vale piu'.
   */
  async ricostruisciPerAnnulliMancanti(tenantId: string): Promise<EsitoCostruzioneElenco[]> {
    const periodi = await this.repository.periodiConAnnulliSenzaVoce(tenantId)
    const esiti: EsitoCostruzioneElenco[] = []
    for (const periodoId of periodi) {
      // Un periodo in errore non ferma gli altri della stessa azienda (n4 del ricontrollo K8a): si registra e si
      // prosegue; la condizione resta vera e il giro dopo riprova.
      try {
        esiti.push(await this.execute({ tenantId, periodoId }))
      } catch (errore) {
        this.logger.error(
          `Ricostruzione dell'elenco di riallineamento fallita (azienda ${tenantId}, periodo ${periodoId})`,
          errore instanceof Error ? errore.stack : String(errore)
        )
        segnalaErroreJob('ricostruisciPerAnnulliMancanti', errore, { tenantId, periodoId })
      }
    }
    return esiti
  }
}
