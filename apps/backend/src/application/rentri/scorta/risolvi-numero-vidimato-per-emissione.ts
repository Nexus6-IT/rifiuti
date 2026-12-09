import { Injectable } from '@nestjs/common'
import { FIR } from '../../../domain/fir/aggregates/fir.aggregate'
import { ModuliAttiviService } from '../../admin/moduli-attivi.service'
import { RentriModalitaLegameService } from '../../../infrastructure/rentri/rentri-modalita-legame.service'
import { RentriUnitaLocaleService } from '../../../infrastructure/rentri/rentri-unita-locale.service'
import {
  consumoObbligatorio,
  RichiestaNumeroVidimato,
  SorgenteNumeroVidimato,
} from './numero-vidimato-per-emissione'

/**
 * Un FIR e' soggetto a RENTRI (porta un numero vidimato) quando valgono TUTTE le condizioni con
 * cui l'emissione avvierebbe la trasmissione automatica (`TrasmettiFIRSecondoModalitaUseCase`):
 * modulo `rentri` attivo, modalita' AUTOMATICA o IBRIDA, certificato configurato, FIR non
 * bloccato all'invio (importato): consumo obbligatorio. In MANUALE (FIR cartaceo vidimato) il
 * consumo e' «se c'e'»: `obbligatorio: false`, senza bisogno del certificato; scorta vuota = nessun
 * consumo e nessun errore, l'utente puo' ancora usare il portale.
 *
 * La sede e' la principale del tenant, il blocco e' `codiceBloccoPredefinito` se configurato
 * (valore dichiarato una volta, mai indovinato). Senza sede principale non c'e' da dove
 * consumare: nessun consumo, e sara' la trasmissione a segnalare il dato mancante.
 */
@Injectable()
export class RisolviNumeroVidimatoPerEmissione extends SorgenteNumeroVidimato {
  constructor(
    private readonly moduli: ModuliAttiviService,
    private readonly modalitaLegame: RentriModalitaLegameService,
    private readonly unitaLocale: RentriUnitaLocaleService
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
    const richiesta = await this.risolvi(tenantId)
    return richiesta && consumoObbligatorio(richiesta) ? richiesta : null
  }

  private async risolvi(tenantId: string): Promise<RichiestaNumeroVidimato | null> {
    const attivi = await this.moduli.moduliAttivi(tenantId)
    if (!attivi.includes('rentri')) return null

    const { modalitaLegame, certificatoConfigurato } =
      await this.modalitaLegame.getForTenant(tenantId)
    const manuale = modalitaLegame === 'MANUALE'
    // AUTOMATICA/IBRIDA: serve il certificato (parte la trasmissione). MANUALE: il FIR e' stampato
    // e vidimato virtualmente, il certificato non c'entra.
    if (!manuale && !certificatoConfigurato) return null

    const sede = await this.unitaLocale.getPrincipale(tenantId)
    if (!sede?.numIscrSito) return null

    return {
      numIscrSito: sede.numIscrSito,
      ...(sede.codiceBloccoPredefinito ? { codiceBlocco: sede.codiceBloccoPredefinito } : {}),
      ...(manuale ? { obbligatorio: false } : {}),
    }
  }
}
