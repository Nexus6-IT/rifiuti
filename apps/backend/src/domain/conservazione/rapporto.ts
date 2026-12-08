import { confrontaImpronte, type DifferenzaImpronta, type ImprontaDocumento } from './impronte'
import type { StatoPacchetto, TipoEventoPacchetto } from './codici'

export interface EsitoRapporto {
  /** Il rapporto porta sempre a CONSERVATO: il conservatore ha preso in carico qualcosa. */
  statoFinale: Extract<StatoPacchetto, 'CONSERVATO'>
  rapportoCorrisponde: boolean
  differenze: DifferenzaImpronta[]
  eventi: TipoEventoPacchetto[]
  /** Avviso agli ADMIN: decide il responsabile della conservazione, non si riversa da soli. */
  avvisaAdmin: boolean
}

/** Applica la regola del rapporto non corrispondente (piano conservazione §4.4). */
export function valutaRapporto(
  attese: readonly ImprontaDocumento[],
  impronteRapporto: Readonly<Record<string, string>>
): EsitoRapporto {
  const { corrisponde, differenze } = confrontaImpronte(attese, impronteRapporto)
  return {
    statoFinale: 'CONSERVATO',
    rapportoCorrisponde: corrisponde,
    differenze,
    eventi: corrisponde
      ? ['RAPPORTO_RICEVUTO']
      : ['RAPPORTO_RICEVUTO', 'RAPPORTO_NON_CORRISPONDENTE'],
    avvisaAdmin: !corrisponde,
  }
}
