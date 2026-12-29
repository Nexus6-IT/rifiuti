import { DomainException } from '../../domain/shared/domain-exception'

/** Dopo un esito incerto non si ripete il POST finche' l'ente potrebbe ancora elaborarlo. */
export const MARGINE_ESITO_INCERTO_MS = 10 * 60 * 1000

/**
 * Termine complessivo di un invio (POST, ritentativi e attesa dell'esito) dalla prenotazione. Sta dentro il margine
 * con lo spazio per l'ultima richiesta gia' partita: quando il margine scade nessun nostro POST e' ancora in volo.
 */
export const DURATA_MASSIMA_INVIO_MS = MARGINE_ESITO_INCERTO_MS - 2 * 60 * 1000

/** 409: un invio vecchio e' senza esito e l'ente non mostra la copia. Serve la conferma esplicita di una persona. */
export const CODICE_POSSIBILE_DOPPIONE = 'COPIA_CARTACEA_POSSIBILE_DOPPIONE'

export function errorePossibileDoppione(o: {
  partitoIl: Date
  nomeFile: string | null
}): DomainException {
  const quando = o.partitoIl.toLocaleString('it-IT', {
    timeZone: 'Europe/Rome',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  })
  const file = o.nomeFile ? ` di «${o.nomeFile}»` : ''
  return DomainException.businessRuleViolation(
    CODICE_POSSIBILE_DOPPIONE,
    `L'invio${file} del ${quando} per questo FIR è rimasto senza esito e l'ente non mostra la copia. Se l'ente è solo in ritardo, un nuovo invio la caricherebbe due volte. Controlla sul portale RENTRI, poi conferma se vuoi inviare lo stesso.`
  )
}

/** Il primo minuto intero in cui si puo' riprovare, ora italiana. */
function oraDaCuiRiprovare(partitoIl: Date): string {
  const minuto = 60_000
  const da = Math.ceil((partitoIl.getTime() + MARGINE_ESITO_INCERTO_MS) / minuto) * minuto
  return new Date(da).toLocaleTimeString('it-IT', {
    timeZone: 'Europe/Rome',
    hour: '2-digit',
    minute: '2-digit',
  })
}

/** 409: un invio per questo FIR e' in atto o senza esito. Dice quale file e da quando si puo' riprovare. */
export function erroreInvioInSospeso(o: {
  partitoIl: Date
  /** `null` = e' questa stessa scansione. */
  altroFile: { nomeFile: string | null } | null
}): DomainException {
  const nome = o.altroFile?.nomeFile ? ` («${o.altroFile.nomeFile}»)` : ''
  const cosa = o.altroFile
    ? `Per questo FIR è in corso il caricamento di un altro file${nome}`
    : 'Questa scansione è già in caricamento'
  return DomainException.businessRuleViolation(
    'COPIA_CARTACEA_ELABORAZIONE_NON_CONCLUSA',
    `${cosa} e l'ente non ne ha ancora dato l'esito: riprova dopo le ${oraDaCuiRiprovare(o.partitoIl)}.${
      o.altroFile ? '' : ' La copia non verrà caricata due volte.'
    }`
  )
}
