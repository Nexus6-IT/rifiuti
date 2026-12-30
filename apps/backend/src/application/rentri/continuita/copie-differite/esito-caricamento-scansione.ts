import { DomainException } from '../../../../domain/shared/domain-exception'
import { CODICE_COPIA_DA_VERIFICARE, CODICE_POSSIBILE_DOPPIONE } from '../../invio-copia-in-sospeso'
import { codiceErroreCopiaDifferita } from './carica-copia-differita.use-case'

/** Esito del caricamento di una scansione salvata come lo vede l'esecutore del riallineamento. */
export type EsitoCaricamentoScansione =
  | { ok: true }
  | { ok: false; codice: string; messaggio: string; definitivo: boolean }

/** Esiti che l'ente puo' ancora chiarire da solo: si riprova (il caricamento e' per impronta, quindi sicuro). */
const CODICI_RIPROVABILI: ReadonlySet<string> = new Set([
  'COPIA_CARTACEA_ELABORAZIONE_NON_CONCLUSA',
  'COPIA_CARTACEA_ESITO_ILLEGGIBILE',
  'COPIA_CARTACEA_ELENCO_NON_LEGGIBILE',
  // Un altro caricamento della stessa scansione e' in atto: si riprova al giro dopo.
  'COPIA_DIFFERITA_IN_CORSO',
])

/** Esiti che chiedono una persona, con il testo che dice cosa fare. Il codice lo mostra l'interfaccia, a parte. */
const MESSAGGI_PER_UNA_PERSONA: Readonly<Record<string, string>> = {
  [CODICE_POSSIBILE_DOPPIONE]:
    'Serve una persona: un invio precedente è senza esito e l’ente non mostra la copia. La scansione non è stata inviata di nuovo. Controlla sul portale RENTRI, poi premi «Carica la scansione salvata» e conferma',
  [CODICE_COPIA_DA_VERIFICARE]:
    'Serve una persona: presso l’ente c’è già una copia per questo FIR e non è certo che sia questa. La scansione non è stata inviata. Premi «Carica la scansione salvata» e indica se è la tua',
  COPIA_CARTACEA_RIFIUTATA_DALL_ENTE:
    'L’ente ha rifiutato la scansione salvata. Controlla sul portale RENTRI il formulario e la sua vidimazione; se il file è sbagliato, eliminalo dalla pagina «Copie cartacee» e carica quello giusto',
  COPIA_CARTACEA_NON_CONSENTITA:
    'L’ente non consente a questa unità locale di caricare la copia. Controlla che l’unità locale sia iscritta per il trasporto, che il certificato sia valido e che la vidimazione del FIR non sia annullata',
}

const MESSAGGIO_GENERICO =
  'La scansione salvata non è stata caricata. Premi «Carica la scansione salvata» per leggere il motivo, o controlla la pagina «Copie cartacee» di RENTRI'

/** Perche' un tentativo da ripetere non e' riuscito, in parole. */
const MOTIVI_RIPROVABILI: Readonly<Record<string, string>> = {
  COPIA_CARTACEA_ELABORAZIONE_NON_CONCLUSA: 'l’ente non ne ha ancora dato l’esito',
  COPIA_CARTACEA_ESITO_ILLEGGIBILE:
    'l’ente ha accettato il file ma non lo mostra ancora fra le copie caricate',
  COPIA_CARTACEA_ELENCO_NON_LEGGIBILE: 'l’ente non mostra in questo momento le copie già caricate',
  COPIA_DIFFERITA_IN_CORSO: 'la stessa scansione è già in caricamento',
}

/**
 * Traduce un errore del caricamento in un esito per la voce. Il messaggio e' SEMPRE fisso: mai il testo dell'errore,
 * che per un guasto di rete puo' portare con se' la richiesta (e quindi il file) e per un rifiuto dell'ente i dati
 * dei soggetti. Rifiuti di dominio e dell'ente = definitivi (serve una persona); guasti di rete, 5xx, 423, 429 e
 * imprevisti = si riprova.
 */
export function traduciErroreScansione(errore: unknown): EsitoCaricamentoScansione {
  const codice = codiceErroreCopiaDifferita(errore)
  const definitivo = errore instanceof DomainException && !CODICI_RIPROVABILI.has(codice)
  return {
    ok: false,
    codice,
    definitivo,
    messaggio: definitivo
      ? (MESSAGGI_PER_UNA_PERSONA[codice] ?? MESSAGGIO_GENERICO)
      : `Caricamento della scansione salvata non concluso: ${MOTIVI_RIPROVABILI[codice] ?? 'l’ente non risponde o c’è stato un errore'}. Si riprova`,
  }
}
