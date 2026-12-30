import { Injectable } from '@nestjs/common'
import { FIR } from '../../../domain/fir/aggregates/fir.aggregate'
import { ModuliAttiviService } from '../../admin/moduli-attivi.service'
import { RentriModalitaLegameService } from '../../../infrastructure/rentri/rentri-modalita-legame.service'
import { RentriUnitaLocaleService } from '../../../infrastructure/rentri/rentri-unita-locale.service'
import { ContinuitaAttivaService } from '../continuita/continuita-attiva.service'
import { NumeroVidimatoNonOttenibileInContinuitaError } from '../continuita/continuita-errori'
import {
  consumoObbligatorio,
  RichiestaNumeroVidimato,
  SorgenteNumeroVidimato,
} from './numero-vidimato-per-emissione'
import { SedePrincipaleNonAttivaError } from './sede-principale-non-attiva'

/**
 * Un FIR e' soggetto a RENTRI (porta un numero vidimato) quando valgono TUTTE le condizioni con
 * cui l'emissione avvierebbe la trasmissione automatica (`TrasmettiFIRSecondoModalitaUseCase`):
 * modulo `rentri` attivo, modalita' AUTOMATICA o IBRIDA, certificato configurato, FIR non
 * bloccato all'invio (importato): consumo obbligatorio. In MANUALE (FIR cartaceo vidimato) il
 * consumo e' «se c'e'»: `obbligatorio: false`, senza bisogno del certificato; scorta vuota = nessun
 * consumo e nessun errore, l'utente puo' ancora usare il portale.
 *
 * Con la principale non attiva l'emissione e' rifiutata (`SedePrincipaleNonAttivaError`).
 * La sede e' la principale del tenant, il blocco e' `codiceBloccoPredefinito` se configurato
 * (valore dichiarato una volta, mai indovinato). Senza sede principale non c'e' da dove
 * consumare: nessun consumo, e sara' la trasmissione a segnalare il dato mancante.
 */
@Injectable()
export class RisolviNumeroVidimatoPerEmissione extends SorgenteNumeroVidimato {
  constructor(
    private readonly moduli: ModuliAttiviService,
    private readonly modalitaLegame: RentriModalitaLegameService,
    private readonly unitaLocale: RentriUnitaLocaleService,
    /**
     * Continuita' RENTRI (K6). Con un periodo aperto il consumo e' SEMPRE obbligatorio (anche in MANUALE) e il
     * periodo viaggia con la richiesta. Assente = nessuna continuita' (test e contesti senza K6).
     */
    private readonly continuita?: ContinuitaAttivaService
  ) {
    super()
  }

  async perEmissione(fir: FIR, tenantId: string): Promise<RichiestaNumeroVidimato | null> {
    if (fir.bloccatoInvio) return null
    return this.risolvi(tenantId)
  }

  /**
   * Le stesse condizioni senza un FIR in mano: serve all'avviso preventivo nel form («questa
   * emissione consumera' la scorta?»), che non deve mai promettere un blocco che l'emissione
   * non applica. In MANUALE il consumo c'e' ma NON e' obbligatorio (scorta vuota = nessun
   * errore): niente da promettere, quindi `null`.
   */
  async perTenant(tenantId: string): Promise<RichiestaNumeroVidimato | null> {
    try {
      const richiesta = await this.risolvi(tenantId)
      return richiesta && consumoObbligatorio(richiesta) ? richiesta : null
    } catch (errore) {
      // Avviso preventivo: in continuita' senza sede non c'e' nulla da promettere, l'emissione dara' l'errore.
      if (errore instanceof NumeroVidimatoNonOttenibileInContinuitaError) return null
      throw errore
    }
  }

  continuitaCambiata(tenantId: string): void {
    this.continuita?.invalida(tenantId)
  }

  private async risolvi(tenantId: string): Promise<RichiestaNumeroVidimato | null> {
    const attivi = await this.moduli.moduliAttivi(tenantId)
    if (!attivi.includes('rentri')) return null

    // Con la principale non attiva non nasce nessun FIR nuovo, in nessuna modalità: il numero
    // sarebbe intestato a quella sede, e senza numero il FIR non deve uscire.
    const principale = await this.unitaLocale.getPrincipale(tenantId)
    if (principale?.attiva === false) {
      throw new SedePrincipaleNonAttivaError(principale.statoEnte)
    }

    // Continuita' (K6, §4.1): letta PRIMA del certificato. Con un periodo aperto il numero si consuma dalla scorta
    // locale (obbligatorio, come in MANUALE) e il certificato non serve; senza sede principale l'emissione non puo'
    // nascere (mai un FIR senza numero e senza periodo).
    const periodo = await this.continuita?.perTenant(tenantId)
    if (periodo) {
      const sedeContinuita = principale
      if (!sedeContinuita?.numIscrSito) {
        throw new NumeroVidimatoNonOttenibileInContinuitaError(
          "In continuità l'emissione consuma un numero vidimato della sede principale, ma l'azienda non ha una " +
            'sede principale con numero di iscrizione al sito: configurala prima di emettere.'
        )
      }
      return {
        numIscrSito: sedeContinuita.numIscrSito,
        ...(sedeContinuita.codiceBloccoPredefinito
          ? { codiceBlocco: sedeContinuita.codiceBloccoPredefinito }
          : {}),
        obbligatorio: true,
        continuitaPeriodoId: periodo.id,
      }
    }

    const { modalitaLegame, certificatoConfigurato } =
      await this.modalitaLegame.getForTenant(tenantId)
    const manuale = modalitaLegame === 'MANUALE'
    // AUTOMATICA/IBRIDA: serve il certificato (parte la trasmissione). MANUALE: il FIR e' stampato
    // e vidimato virtualmente, il certificato non c'entra.
    if (!manuale && !certificatoConfigurato) return null

    const sede = principale
    if (!sede?.numIscrSito) return null

    return {
      numIscrSito: sede.numIscrSito,
      ...(sede.codiceBloccoPredefinito ? { codiceBlocco: sede.codiceBloccoPredefinito } : {}),
      ...(manuale ? { obbligatorio: false } : {}),
    }
  }
}
