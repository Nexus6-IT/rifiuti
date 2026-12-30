import { DomainException } from '../../domain/shared/domain-exception'

/** Dopo un esito incerto non si ripete il POST finche' l'ente potrebbe ancora elaborarlo. */
export const MARGINE_ESITO_INCERTO_MS = 10 * 60 * 1000

/**
 * Termine complessivo di un invio (POST, ritentativi e attesa dell'esito) dalla prenotazione. Sta dentro il margine
 * con lo spazio per l'ultima richiesta gia' partita: quando il margine scade nessun nostro POST e' ancora in volo.
 */
export const DURATA_MASSIMA_INVIO_MS = MARGINE_ESITO_INCERTO_MS - 2 * 60 * 1000

/**
 * 409: inviare potrebbe lasciare due copie presso l'ente (invio vecchio senza esito, elenco di un'unita' locale non
 * controllabile, o copia che una persona ha indicato come diversa). Serve la conferma esplicita di una persona.
 */
export const CODICE_POSSIBILE_DOPPIONE = 'COPIA_CARTACEA_POSSIBILE_DOPPIONE'

interface InvioSenzaEsito {
  partitoIl: Date
  nomeFile: string | null
}

/** «di «a.pdf» del 29/12/2026, 10:15». */
function qualeInvio(o: InvioSenzaEsito): string {
  const quando = o.partitoIl.toLocaleString('it-IT', {
    timeZone: 'Europe/Rome',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  })
  return `${o.nomeFile ? `di «${o.nomeFile}» ` : ''}del ${quando}`
}

export function errorePossibileDoppione(o: InvioSenzaEsito): DomainException {
  return DomainException.businessRuleViolation(
    CODICE_POSSIBILE_DOPPIONE,
    `L'invio ${qualeInvio(o)} per questo FIR è rimasto senza esito e l'ente non mostra la copia. Se l'ente è solo in ritardo, un nuovo invio la caricherebbe due volte. Controlla sul portale RENTRI, poi conferma se vuoi inviare lo stesso.`
  )
}

/** Una copia presso l'ente che nessun nostro esito conferma, con i dati che aiutano a riconoscerla. */
export interface CopiaDaRiconoscere {
  identificativo: string
  /** ISO 8601, come `caricataIl`; `null` se l'ente non da' una data leggibile. */
  dataEmissione: string | null
  caricataIl: string | null
  caricataDa: string | null
  unitaLocale: string | null
  produttore: string | null
  note: string | null
}

export const CODICE_COPIA_DA_VERIFICARE = 'COPIA_CARTACEA_DA_VERIFICARE'

/** 409: l'ente ha gia' una copia e non sappiamo se e' quella. `metadata.copie` porta i dati per riconoscerla. */
export function erroreCopiaDaVerificare(o: {
  copie: CopiaDaRiconoscere[]
  inSospeso: { nomeFile: string | null } | null
}): DomainException {
  const nome = o.inSospeso?.nomeFile ? ` di «${o.inSospeso.nomeFile}»` : ''
  const nostro = o.inSospeso ? ` Può venire dal nostro invio${nome} rimasto senza esito.` : ''
  const messaggio = `Presso l'ente c'è già una copia per questo FIR, ma non è certo che sia la tua.${nostro} Indica se è quella giusta: fino ad allora la scansione non viene inviata.`
  return new DomainException(messaggio, 'BUSINESS_RULE_VIOLATION', {
    rule: CODICE_COPIA_DA_VERIFICARE,
    details: messaggio,
    copie: o.copie,
  })
}

/**
 * 409: le copie presso l'ente non sono questa. Inviarla ne aggiunge un'altra: lo si conferma. La stessa conferma vale
 * anche per un nostro invio senza esito, quindi il testo lo dice.
 */
export function erroreCopiaInPiu(
  inSospeso: InvioSenzaEsito | null,
  sediNonControllate: string[] = []
): DomainException {
  const nostro = inSospeso
    ? ` Inoltre l'invio ${qualeInvio(inSospeso)} è rimasto senza esito: se l'ente è solo in ritardo, può comparire anche quella copia.`
    : ''
  const sedi =
    sediNonControllate.length > 0
      ? ` L'unità locale ${sediNonControllate.join(', ')}, da cui è partito un invio, oggi è rifiutata dall'ente o non è più attiva.`
      : ''
  return DomainException.businessRuleViolation(
    CODICE_POSSIBILE_DOPPIONE,
    `Presso l'ente c'è già una copia per questo FIR, che hai indicato come diversa dalla tua. Se invii la tua, presso l'ente ci sarà una copia in più.${nostro}${sedi} Conferma solo se è quello che vuoi.`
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
