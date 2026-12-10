import type { StatoEnte } from './codici'
import type { Soglie } from './soglie'

/** Conteggi della finestra scorrevole di UN servizio (segnale passivo). */
export interface FinestraEsiti {
  totale: number
  ok: number
  /** LENTO + CONGESTIONE. */
  lenti: number
  indisponibili: number
  /** Aziende distinte che hanno visto INDISPONIBILE (solo il conteggio). */
  aziendeConIndisponibili: number
  /** Esiti OK reali consecutivi dopo l'ultimo non-OK. */
  okConsecutivi: number
  ultimoIndisponibileIl: Date | null
}

/** Stato delle ultime sonde (`attiva=false`: sonda spenta, nessun dato). */
export interface SondeRecenti {
  attiva: boolean
  fallitiConsecutivi: number
  okConsecutivi: number
  /** L'ultima risposta di `/status` era `Warning`. */
  warning: boolean
}

export interface StatoPrecedente {
  stato: StatoEnte
  /** Da quando si trova in questo stato. */
  dal: Date
}

export type MotivoTransizione =
  | 'NESSUNA'
  | 'PRIMO_ESITO_OK'
  | 'QUOTA_INDISPONIBILE'
  | 'SONDE_FALLITE'
  | 'QUOTA_LENTO'
  | 'SONDA_WARNING'
  | 'RIENTRO_LENTO'
  | 'RIENTRO_LENTO_SONDA'
  | 'RIPRESA'
  | 'RIENTRO_COMPLETO'
  | 'NUOVO_INDISPONIBILE'

export interface RisultatoValutazione {
  stato: StatoEnte
  dal: Date
  cambiato: boolean
  motivo: MotivoTransizione
}

/**
 * Valuta lo stato dell'ente per UN servizio con isteresi (§3.3 del piano).
 * Pura: stesso input, stesso output; l'ora arriva da fuori.
 */
export function valutaStatoEnte(
  precedente: StatoPrecedente,
  finestra: FinestraEsiti,
  sonde: SondeRecenti,
  ora: Date,
  soglie: Soglie
): RisultatoValutazione {
  const cambia = (stato: StatoEnte, motivo: MotivoTransizione): RisultatoValutazione => ({
    stato,
    dal: ora,
    cambiato: true,
    motivo,
  })
  const resta: RisultatoValutazione = {
    stato: precedente.stato,
    dal: precedente.dal,
    cambiato: false,
    motivo: 'NESSUNA',
  }

  const trascorsoS = (ora.getTime() - precedente.dal.getTime()) / 1000
  const decidibile = finestra.totale >= soglie.minEsiti

  const quotaIndisp = finestra.totale > 0 ? finestra.indisponibili / finestra.totale : 0
  const quotaLenti = finestra.totale > 0 ? finestra.lenti / finestra.totale : 0

  // Passivo: serve campione sufficiente e almeno `aziendeMin` aziende distinte.
  // Con una sola azienda decide solo la sonda, dopo `sondeFallite` fallimenti
  // consecutivi (`sondeGiu`), come da piano §3.3.
  const passivoGiu =
    decidibile &&
    quotaIndisp >= soglie.quotaIndisponibile &&
    finestra.aziendeConIndisponibili >= soglie.aziendeMin
  const sondeGiu = sonde.attiva && sonde.fallitiConsecutivi >= soglie.sondeFallite

  switch (precedente.stato) {
    case 'SCONOSCIUTO':
    case 'OPERATIVO':
    case 'LENTO': {
      if (passivoGiu) return cambia('NON_DISPONIBILE', 'QUOTA_INDISPONIBILE')
      if (sondeGiu) return cambia('NON_DISPONIBILE', 'SONDE_FALLITE')

      if (precedente.stato === 'SCONOSCIUTO') {
        if (finestra.ok > 0 || (sonde.attiva && sonde.okConsecutivi >= 1)) {
          return cambia('OPERATIVO', 'PRIMO_ESITO_OK')
        }
        return resta
      }

      if (precedente.stato === 'OPERATIVO') {
        if (decidibile && quotaLenti >= soglie.quotaLento) return cambia('LENTO', 'QUOTA_LENTO')
        if (sonde.attiva && sonde.warning) return cambia('LENTO', 'SONDA_WARNING')
        return resta
      }

      // LENTO: esce solo dopo un'intera finestra sotto la quota di rientro (traffico o sola sonda).
      if (
        finestra.totale > 0 &&
        quotaLenti < soglie.quotaRientroLento &&
        !(sonde.attiva && sonde.warning) &&
        trascorsoS >= soglie.finestraS
      ) {
        return cambia('OPERATIVO', 'RIENTRO_LENTO')
      }
      // Anche con la sola sonda: senza traffico delle aziende `finestra.totale` resta 0 e il ramo
      // passivo non scatterebbe mai. Serve sonda accesa, senza Warning, con gli ok consecutivi
      // richiesti e un'intera finestra trascorsa; se c'e' traffico, la sua quota di lenti deve
      // essere sotto la soglia di rientro.
      if (
        sonde.attiva &&
        !sonde.warning &&
        sonde.okConsecutivi >= soglie.sondeOk &&
        trascorsoS >= soglie.finestraS &&
        (finestra.totale === 0 || quotaLenti < soglie.quotaRientroLento)
      ) {
        return cambia('OPERATIVO', 'RIENTRO_LENTO_SONDA')
      }
      return resta
    }

    case 'NON_DISPONIBILE': {
      if (
        (sonde.attiva && sonde.okConsecutivi >= soglie.sondeOk) ||
        finestra.okConsecutivi >= soglie.esitiOkRipresa
      ) {
        return cambia('IN_RIPRESA', 'RIPRESA')
      }
      return resta
    }

    case 'IN_RIPRESA': {
      const nuovoIndisp =
        (finestra.ultimoIndisponibileIl !== null &&
          finestra.ultimoIndisponibileIl.getTime() > precedente.dal.getTime()) ||
        (sonde.attiva && sonde.fallitiConsecutivi >= 1)
      if (nuovoIndisp) return cambia('NON_DISPONIBILE', 'NUOVO_INDISPONIBILE')
      if (trascorsoS >= soglie.rientroS) return cambia('OPERATIVO', 'RIENTRO_COMPLETO')
      return resta
    }
  }
}
