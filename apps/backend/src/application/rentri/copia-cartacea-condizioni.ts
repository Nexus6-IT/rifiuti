import { giornoItaliano } from '../../core/time/anno-italiano'
import { riconosciTipoFile } from '../../domain/pese/allegato-pesa'
import { codiceFiscaleSoggettoValido } from '../../domain/shared/codice-fiscale-soggetto'
import { DomainException } from '../../domain/shared/domain-exception'
import { MimeCopiaCartacea } from './copie-cartacee-rentri.port'

/** Limite del contratto per il file della copia cartacea (formulari.yaml r. 3001): 5 MB. */
export const DIMENSIONE_MASSIMA_COPIA_CARTACEA = 5 * 1024 * 1024

/** Pattern di `CopiaCartaceaModel.numero_fir` (formulari.yaml r. 6381-6439). */
export const PATTERN_NUMERO_FIR_CARTACEO =
  /^([BCDFGHJKLMNPQRSTVWXYZ]{4,6})[ \t-/_]*([0-9]+)[ \t-/_]*([BCDFGHJKLMNPQRSTVWXYZ]{1,2})$/

/**
 * Il numero FIR nella forma con cui l'ente lo conserva e lo restituisce: senza spazi, trattini, barre e underscore,
 * in maiuscolo. Il contratto accetta i separatori in ingresso, ma `findByRentriNumeroFir` e i confronti con l'elenco
 * dell'ente lavorano sulla forma compatta.
 */
export function normalizzaNumeroFir(numero: string | null | undefined): string {
  return (numero ?? '').replace(/[\s\-/_]/g, '').toUpperCase()
}

/** Pattern del numero di iscrizione dell'unita' locale (`CopiaCartaceaSoggettoInfo.num_iscr_sito`). */
export const PATTERN_NUM_ISCR_SITO = /^OP[0-9]{4}[A-Z0-9]{3}[0-9]{6}-[A-Z]{2}[0-9]{4}$/

const LUNGHEZZA_MASSIMA_NOTE = 500

const ESTENSIONE: Record<string, string> = {
  'application/pdf': '.pdf',
  'image/jpeg': '.jpg',
  'image/png': '.png',
}

/** Nome del file senza percorso ne' caratteri di controllo e con l'estensione del tipo riconosciuto. */
export function nomeFileSicuro(nome: string | null | undefined, mime: string): string {
  const base = (nome ?? '').split(/[\\/]/).pop() ?? ''
  // eslint-disable-next-line no-control-regex
  const pulito = base.replace(/[\u0000-\u001f\u007f]/g, '').trim()
  const senzaEstensione =
    pulito.replace(/\.[A-Za-z0-9]{1,5}$/, '').slice(0, 200) || 'copia-cartacea'
  return `${senzaEstensione}${ESTENSIONE[mime] ?? ''}`
}

export interface SoggettoCopiaCartaceaInput {
  codiceFiscale: string
  denominazione: string
  numIscrSito?: string | null
  /** Codice ISO 3166-1 alpha-2; assente o `IT` = soggetto italiano. */
  nazioneId?: string | null
}

export interface DatiCopiaCartaceaDaVerificare {
  nomeFile: string
  contenuto: Buffer
  /** Tipo dichiarato dal client: se c'e', deve coincidere con quello riconosciuto dai primi byte. */
  mimeDichiarato?: string | null
  numeroFir: string
  dataEmissione: Date
  produttore: SoggettoCopiaCartaceaInput
  trasportatori?: SoggettoCopiaCartaceaInput[]
  intermediari?: SoggettoCopiaCartaceaInput[]
  note?: string | null
}

function violazione(regola: string, messaggio: string): DomainException {
  return DomainException.businessRuleViolation(regola, messaggio)
}

function verificaSoggetto(s: SoggettoCopiaCartaceaInput, etichetta: string): void {
  const nazione = (s.nazioneId ?? 'IT').trim().toUpperCase() || 'IT'
  const cf = (s.codiceFiscale ?? '').trim().toUpperCase()
  const denominazione = (s.denominazione ?? '').trim()
  if (denominazione === '' || denominazione.length > 1024) {
    throw violazione(
      'COPIA_CARTACEA_DATI_NON_VALIDI',
      `${etichetta}: la denominazione è obbligatoria (al massimo 1024 caratteri).`
    )
  }
  if (nazione === 'IT') {
    if (!codiceFiscaleSoggettoValido(cf)) {
      throw violazione(
        'COPIA_CARTACEA_DATI_NON_VALIDI',
        `${etichetta}: il codice fiscale non è valido (16 caratteri per una persona, 11 cifre per una partita IVA).`
      )
    }
  } else if (cf.length < 5 || cf.length > 20) {
    throw violazione(
      'COPIA_CARTACEA_DATI_NON_VALIDI',
      `${etichetta}: il codice fiscale estero deve avere da 5 a 20 caratteri.`
    )
  }
  if (s.numIscrSito && !PATTERN_NUM_ISCR_SITO.test(s.numIscrSito)) {
    throw violazione(
      'COPIA_CARTACEA_DATI_NON_VALIDI',
      `${etichetta}: il numero di iscrizione dell'unità locale non ha il formato previsto.`
    )
  }
}

/**
 * Le condizioni del contratto sulla copia cartacea che si controllano PRIMA di chiamare l'ente (formulari.yaml
 * r. 3001): formato PDF/JPG/PNG (dai primi byte, mai dal nome o dal tipo dichiarato), al massimo 5 MB, dati minimi
 * (numero FIR nel formato del contratto, data di emissione non futura, produttore) e note entro 500 caratteri. Che la
 * vidimazione non sia annullata lo sa solo l'ente. Restituisce il tipo riconosciuto.
 */
export function verificaCondizioniCopiaCartacea(
  dati: DatiCopiaCartaceaDaVerificare,
  adesso: Date = new Date()
): MimeCopiaCartacea {
  const { contenuto } = dati
  if (!contenuto || contenuto.length === 0) {
    throw violazione(
      'COPIA_CARTACEA_FILE_VUOTO',
      'Il file della copia è vuoto: scegli la scansione.'
    )
  }
  if (contenuto.length > DIMENSIONE_MASSIMA_COPIA_CARTACEA) {
    throw violazione(
      'COPIA_CARTACEA_FILE_TROPPO_GRANDE',
      'Il file supera i 5 MB ammessi dall’ente: riduci la scansione.'
    )
  }
  const reale = riconosciTipoFile(contenuto)
  if (!reale) {
    throw violazione(
      'COPIA_CARTACEA_TIPO_NON_AMMESSO',
      'Sono ammessi solo file PDF, JPG o PNG (il tipo si controlla sul contenuto, non sul nome).'
    )
  }
  if (dati.mimeDichiarato && dati.mimeDichiarato !== reale) {
    throw violazione(
      'COPIA_CARTACEA_TIPO_NON_AMMESSO',
      'Il tipo del file non corrisponde al suo contenuto: carica un vero PDF, JPG o PNG.'
    )
  }
  if (!dati.nomeFile || dati.nomeFile.trim() === '') {
    throw violazione('COPIA_CARTACEA_DATI_NON_VALIDI', 'Il nome del file è obbligatorio.')
  }
  if (!PATTERN_NUMERO_FIR_CARTACEO.test(dati.numeroFir ?? '')) {
    throw violazione(
      'COPIA_CARTACEA_DATI_NON_VALIDI',
      'Il numero del FIR non ha il formato previsto (sigla di consonanti, progressivo, consonanti finali).'
    )
  }
  if (Number.isNaN(dati.dataEmissione?.getTime?.() ?? NaN)) {
    throw violazione('COPIA_CARTACEA_DATI_NON_VALIDI', 'La data di emissione non è valida.')
  }
  // Si confronta il GIORNO di calendario di Roma: «oggi» e' ammesso anche subito dopo mezzanotte, quando l'istante
  // della data scelta (mezzanotte UTC) e' ancora nel futuro.
  if (giornoItaliano(dati.dataEmissione) > giornoItaliano(adesso)) {
    throw violazione(
      'COPIA_CARTACEA_DATI_NON_VALIDI',
      'La data di emissione non può essere successiva a oggi.'
    )
  }
  if (dati.note && dati.note.length > LUNGHEZZA_MASSIMA_NOTE) {
    throw violazione(
      'COPIA_CARTACEA_DATI_NON_VALIDI',
      `Le note possono essere lunghe al massimo ${LUNGHEZZA_MASSIMA_NOTE} caratteri.`
    )
  }
  verificaSoggetto(dati.produttore, 'Produttore')
  dati.trasportatori?.forEach((t, i) => verificaSoggetto(t, `Trasportatore ${i + 1}`))
  dati.intermediari?.forEach((t, i) => verificaSoggetto(t, `Intermediario ${i + 1}`))
  return reale
}
