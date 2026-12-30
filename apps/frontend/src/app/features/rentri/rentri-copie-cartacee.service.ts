import { Injectable } from '@angular/core'
import { HttpClient, HttpResponse } from '@angular/common/http'
import { Observable } from 'rxjs'
import { environment } from '../../../environments/environment'

/** Limite del contratto per il file della copia cartacea. */
export const DIMENSIONE_MASSIMA_COPIA_CARTACEA = 5 * 1024 * 1024

/** Tipi ammessi dall'ente; il backend li controlla sul contenuto, qui solo per avvisare prima dell'invio. */
export const TIPI_COPIA_CARTACEA = ['application/pdf', 'image/jpeg', 'image/png']

export type VersoCopiaCartacea = 'CARICATA' | 'RICEVUTA'
export type RuoloCopiaCartacea = 'PRODUTTORE' | 'TRASPORTATORE' | 'INTERMEDIARIO'
export type StatoCopiaCartacea = 'CARICATA' | 'DA_CONFERMARE' | 'CONFERMATA' | 'RESPINTA'

/** Una copia cartacea nel registro locale (`GET /rentri/copie-cartacee`). `firId` e' nullo se il FIR non e' in WasteFlow. */
export interface CopiaCartacea {
  id: string
  firId: string | null
  numeroFir: string
  verso: VersoCopiaCartacea
  ruolo: RuoloCopiaCartacea
  stato: StatoCopiaCartacea
  nomeFile: string | null
  mime: string | null
  dimensioneByte: number | null
  dataEmissione: string | null
  produttoreDenominazione: string | null
  caricataIl: string | null
  confermataIl: string | null
  rilevataIl: string
}

export interface SoggettoCopiaCartacea {
  codiceFiscale: string
  denominazione: string
}

/** Campo `dati` del multipart di `POST /rentri/copie-cartacee`. */
export interface DatiCopiaCartacea {
  numeroFir: string
  /** ISO 8601, non futura. */
  dataEmissione: string
  produttore: SoggettoCopiaCartacea
  trasportatori?: SoggettoCopiaCartacea[]
  intermediari?: SoggettoCopiaCartacea[]
  note?: string
}

/** Le conferme esplicite dell'utente, dopo un 409 che le chiedeva. */
export interface ConfermaCaricamento {
  /**
   * `details.conferma` del 409 sul possibile doppione, rimandato com'è: invia lo stesso, sapendo che la copia può
   * risultare doppia presso l'ente. Vale solo per le unità e la principale mostrate.
   */
  doppioneConfermato?: { nonVerificate: string[]; principale: string; invioInSospeso?: string }
  /** Invia anche se per il FIR risulta già registrata una copia. */
  ancheSeRegistrata?: boolean
  /** «È questa»: l'identificativo della copia presso l'ente. Si registra quella, senza inviare. */
  copiaRiconosciuta?: string
  /** «Nessuna di queste»: gli identificativi delle copie presso l'ente che non sono quella giusta. */
  copieEscluse?: string[]
}

/**
 * Prima dell'invio: dimensione e tipo dichiarato dal browser. E' solo un avviso immediato: l'ente e il backend
 * controllano il contenuto vero del file (i primi byte), non il nome.
 */
export function controllaFileCopiaCartacea(file: { size: number; type: string }): string | null {
  if (file.size === 0) return 'Il file è vuoto.'
  if (file.size > DIMENSIONE_MASSIMA_COPIA_CARTACEA) {
    return 'Il file supera i 5 MB ammessi dall’ente: riduci la scansione.'
  }
  if (!TIPI_COPIA_CARTACEA.includes(file.type)) {
    return 'Sono ammessi solo file PDF, JPG o PNG.'
  }
  return null
}

/**
 * Copie cartacee del FIR (FIR in viaggio, P11). Backend: `rentri-copie-cartacee.controller.ts`. L'elenco e' locale
 * (nessuna chiamata all'ente); `aggiorna` rilegge dall'ente, solo su richiesta dell'utente.
 */
@Injectable({ providedIn: 'root' })
export class RentriCopieCartaceeService {
  private readonly API_URL = `${environment.apiUrl}/rentri/copie-cartacee`

  constructor(private readonly http: HttpClient) {}

  elenco(): Observable<CopiaCartacea[]> {
    return this.http.get<CopiaCartacea[]>(this.API_URL)
  }

  /** «Controlla le copie»: rilegge dall'ente le copie rese disponibili all'azienda. */
  aggiorna(): Observable<{ lette: number; daConfermare: number; copie: CopiaCartacea[] }> {
    return this.http.post<{ lette: number; daConfermare: number; copie: CopiaCartacea[] }>(
      `${this.API_URL}/aggiorna`,
      {}
    )
  }

  /** Il trasportatore carica la scansione: multipart con il file `copia` e il campo `dati` (JSON). */
  carica(
    file: File,
    dati: DatiCopiaCartacea,
    conferma?: ConfermaCaricamento
  ): Observable<{ copia: CopiaCartacea; giaPresente: boolean }> {
    const corpo = new FormData()
    corpo.append('dati', JSON.stringify(conferma ? { ...dati, conferma } : dati))
    corpo.append('copia', file, file.name)
    return this.http.post<{ copia: CopiaCartacea; giaPresente: boolean }>(this.API_URL, corpo)
  }

  /** Conferma (predefinito) o respinge una copia ricevuta. */
  decidi(id: string, respingi: boolean): Observable<{ copia: CopiaCartacea; giaDecisa: boolean }> {
    return this.http.post<{ copia: CopiaCartacea; giaDecisa: boolean }>(
      `${this.API_URL}/${id}/conferma`,
      respingi ? { respingi: true } : {}
    )
  }

  /** Il documento di una copia presso l'ente non ancora registrata, per dire se è quella giusta. */
  scaricaDaRiconoscere(identificativo: string): Observable<HttpResponse<Blob>> {
    return this.http.get(`${this.API_URL}/da-riconoscere/documento`, {
      params: { identificativo },
      responseType: 'blob',
      observe: 'response',
    })
  }

  /** Il documento, chiesto all'ente a ogni richiesta. */
  scarica(id: string): Observable<HttpResponse<Blob>> {
    return this.http.get(`${this.API_URL}/${id}/documento`, {
      responseType: 'blob',
      observe: 'response',
    })
  }
}

/**
 * Il giorno di calendario LOCALE (del browser, in Italia quello di Roma) nel formato 'AAAA-MM-GG'. Non si usa
 * `toISOString()`: darebbe il giorno UTC, che subito dopo mezzanotte e' ancora quello prima.
 */
export function giornoLocale(istante: Date): string {
  const due = (n: number): string => String(n).padStart(2, '0')
  return `${istante.getFullYear()}-${due(istante.getMonth() + 1)}-${due(istante.getDate())}`
}
