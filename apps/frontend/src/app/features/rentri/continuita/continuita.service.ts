import { Injectable } from '@angular/core'
import { HttpClient, HttpParams } from '@angular/common/http'
import { Observable } from 'rxjs'
import { environment } from '../../../../environments/environment'
import type { ConfermaCaricamento, DatiCopiaCartacea } from '../rentri-copie-cartacee.service'

export type ServizioRentri =
  | 'FORMULARI'
  | 'CA_RENTRI'
  | 'VIDIMAZIONE_FORMULARI'
  | 'DATI_REGISTRI'
  | 'ANAGRAFICHE'
  | 'CODIFICHE'

export type StatoEnte = 'SCONOSCIUTO' | 'OPERATIVO' | 'LENTO' | 'NON_DISPONIBILE' | 'IN_RIPRESA'

export type FonteStato = 'PASSIVO' | 'SONDA' | 'DICHIARAZIONE' | 'SCADENZA'

/** Una transizione dello stato dell'ente (`GET /rentri/stato-ente/storico`): dato globale, non di un'azienda. */
export interface TransizioneStorico {
  id: string
  servizio: ServizioRentri
  da: StatoEnte
  a: StatoEnte
  quando: string
  fonte: FonteStato
  motivo: string | null
  messaggioEnte: string | null
}

export interface StatoServizio {
  servizio: ServizioRentri
  stato: StatoEnte
  dal: string | null
  /** Chi ha deciso lo stato attuale; `null` se mai valutato. */
  fonte: FonteStato | null
  ultimoEsitoIl: string | null
  messaggioEnte: string | null
  manutenzioni: string[]
  continuitaConsigliata: boolean
}

/** Risposta di `GET /rentri/stato-ente`. */
export interface StatoEnteVista {
  servizi: StatoServizio[]
  continuitaConsigliata: boolean
  aggiornatoIl: string
}

export interface PeriodoContinuita {
  id: string
  apertoIl: string
  apertoDa: string | null
  motivoApertura: string
  statoEnteAllApertura: Record<string, string>
  chiusoIl: string | null
  chiusoDa: string | null
  motivoChiusura: string | null
  elencoCompletoIl: string | null
}

/** Risposta di `GET /rentri/continuita`. */
export interface StatoContinuita {
  periodoAperto: PeriodoContinuita | null
  ultimiPeriodi: PeriodoContinuita[]
}

export type TipoVoce =
  | 'TRASMISSIONE_PERICOLOSO'
  | 'COPIA_CARTACEA'
  | 'TRASMISSIONE_REGISTRO'
  | 'OPERAZIONE_SOSPESA'
  | 'NUMERO_DA_ANNULLARE'
  | 'FIR_DIGITALE_DA_VERIFICARE'

export type StatoVoce =
  | 'DA_FARE'
  | 'IN_CORSO'
  | 'FATTA'
  | 'IN_ERRORE'
  | 'NON_DOVUTA'
  | 'FATTA_ALTROVE'

export type StatoScansione = 'DA_CARICARE' | 'IN_CORSO' | 'CARICATA' | 'IN_ERRORE' | 'ANNULLATA'

/** La scansione del FIR cartaceo salvata in continuita' come la mostra la voce di riallineamento (mai il file). */
export interface ScansioneSalvata {
  id: string
  /** Assente solo con un backend non ancora aggiornato. */
  numeroFir?: string
  nomeFile: string
  salvataIl: string
  stato: StatoScansione
  erroreCodice: string | null
  avviso?: AvvisoScansione | null
}

/** Una scansione salvata in continuita' (`GET /rentri/copie-cartacee/differite`): metadati, mai il file. */
export interface ScansioneDifferita {
  id: string
  firId: string
  numeroFir: string
  nomeFile: string
  mime: string
  dimensioneByte: number
  stato: StatoScansione
  erroreCodice: string | null
  salvataIl: string
  caricataIl: string | null
  avviso?: AvvisoScansione | null
}

/** Perche' una scansione ancora salvata non serve piu'. Non si scarta da sola: la elimina l'utente. */
export type AvvisoScansione = 'FIR_ANNULLATO' | 'COPIA_GIA_CARICATA' | 'NON_DOVUTA'

/** Il testo dell'avviso; `null` se la scansione serve ancora. */
export function testoAvvisoScansione(
  s: { avviso?: AvvisoScansione | null } | null | undefined
): string | null {
  switch (s?.avviso) {
    case 'FIR_ANNULLATO':
      return 'Il FIR è stato annullato: questa scansione non serve più.'
    case 'COPIA_GIA_CARICATA':
      return 'Per il FIR una copia è già registrata presso l’ente: questa scansione non serve più, se la copia è quella giusta.'
    case 'NON_DOVUTA':
      return 'La copia è segnata come non dovuta: questa scansione non serve più.'
    default:
      return null
  }
}

const MOTIVI_SCANSIONE: Readonly<Record<string, string>> = {
  COPIA_CARTACEA_POSSIBILE_DOPPIONE:
    'un invio precedente è senza esito e l’ente non mostra la copia: controlla sul portale RENTRI prima di confermare un nuovo invio',
  COPIA_CARTACEA_DA_VERIFICARE:
    'presso l’ente c’è già una copia per questo FIR: indica se è la tua',
  COPIA_CARTACEA_RIFIUTATA_DALL_ENTE:
    'l’ente ha rifiutato la scansione: controlla sul portale RENTRI il formulario e la sua vidimazione',
  COPIA_CARTACEA_NON_CONSENTITA:
    'l’ente non consente a questa unità locale di caricare la copia: controlla iscrizione, certificato e vidimazione',
  COPIA_CARTACEA_ELABORAZIONE_NON_CONCLUSA: 'l’ente non ne ha ancora dato l’esito',
  COPIA_CARTACEA_ESITO_ILLEGGIBILE: 'l’ente ha accettato il file ma non lo mostra ancora',
  COPIA_CARTACEA_ELENCO_NON_LEGGIBILE: 'l’ente non mostra in questo momento le copie già caricate',
  COPIA_DIFFERITA_IN_CORSO: 'la stessa scansione era già in caricamento',
}

/** Guasti di rete, 5xx, 423, 429 e imprevisti: l'ente non ha detto niente sulla copia. */
const GUASTO_PASSEGGERO = /^(RENTRI_HTTP_(5\d\d|429|423)|ERRORE_IMPREVISTO)$/

/** Perche' l'ultimo caricamento della scansione non e' riuscito, in parole; mai il codice. */
export function motivoErroreScansione(codice: string): string {
  if (GUASTO_PASSEGGERO.test(codice)) return 'l’ente non rispondeva o c’è stato un errore: riprova'
  return (
    MOTIVI_SCANSIONE[codice] ??
    'motivo non disponibile; il pulsante che carica la scansione ripete l’invio'
  )
}

/** La scansione e' ancora in attesa di essere caricata all'ente. */
export function scansioneInAttesa(s: { stato: StatoScansione } | null | undefined): boolean {
  return s?.stato === 'DA_CARICARE' || s?.stato === 'IN_ERRORE'
}

export interface VoceRiallineamento {
  id: string
  periodoId: string
  daPeriodoPrecedente: boolean
  tipo: TipoVoce
  oggettoTipo: string
  oggettoId: string
  stato: StatoVoce
  scadenza: string | null
  scadenzaIndicativa: true
  esecuzione: 'AUTOMATICA' | 'GESTO'
  /** Solo per `COPIA_CARTACEA`: la scansione salvata in continuita' per quel FIR (assente o `null` se non c'e'). */
  scansioneSalvata?: ScansioneSalvata | null
  motivoChiusura: string | null
  tentativi: number
  ultimoErroreCodice: string | null
  ultimoErrore: string | null
  creataIl: string
  aggiornataIl: string
}

/** Risposta di `GET /rentri/riallineamento`. */
export interface ElencoRiallineamento {
  periodo: PeriodoContinuita | null
  terminiIndicativi: true
  tipiNonGenerati: TipoVoce[]
  conteggi: Record<StatoVoce, number>
  voci: VoceRiallineamento[]
}

export const CODICE_MOTIVO_OBBLIGATORIO = 'MOTIVO_CONTINUITA_OBBLIGATORIO'
export const CODICE_IN_CONTINUITA = 'RENTRI_IN_CONTINUITA'

/** Il periodo e' aperto: vero se c'e' un periodo senza chiusura. Accetta anche `null`/`undefined` (stato non ancora letto). */
export function inContinuita(
  stato: Pick<StatoContinuita, 'periodoAperto'> | PeriodoContinuita | null | undefined
): boolean {
  if (!stato) return false
  if ('periodoAperto' in stato)
    return !!stato.periodoAperto && stato.periodoAperto.chiusoIl === null
  return stato.chiusoIl === null
}

/** Ora locale HH:MM di un istante ISO. */
export function oraLocale(iso: string): string {
  const d = new Date(iso)
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

const SERVIZI_CHE_PROPONGONO: readonly ServizioRentri[] = ['FORMULARI', 'CA_RENTRI']

/** Servizi che propongono la continuita' (FORMULARI, CA_RENTRI) e risultano non disponibili. */
export function serviziGiu(stato: StatoEnteVista | null): StatoServizio[] {
  return (stato?.servizi ?? []).filter(
    s => SERVIZI_CHE_PROPONGONO.includes(s.servizio) && s.stato === 'NON_DISPONIBILE'
  )
}

/** Motivo proposto all'attivazione (piano §3.5), modificabile; vuoto se nessun servizio e' giu'. */
export function motivoPredefinito(stato: StatoEnteVista | null): string {
  const dal = serviziGiu(stato)
    .map(s => s.dal)
    .filter((d): d is string => !!d)
    .sort()[0]
  if (serviziGiu(stato).length === 0) return ''
  const dichiarato = serviziGiu(stato).some(s => s.fonte === 'DICHIARAZIONE')
  const chi = dichiarato ? "segnalato dall'amministrazione di WasteFlow" : 'rilevato da WasteFlow'
  return `Ente non disponibile${dal ? ` dalle ${oraLocale(dal)}` : ''}, ${chi}`
}

/** Codice macchina di un errore HTTP del backend (il filtro globale lo mette in `error.error`). */
export function codiceErrore(err: unknown): string | null {
  const e = err as { error?: { error?: string; code?: string } } | null
  return e?.error?.error ?? e?.error?.code ?? null
}

/** Messaggio in italiano di un errore della continuita'; il testo del backend e' gia' in italiano. */
export function messaggioErroreContinuita(err: unknown, ripiego: string): string {
  const e = err as { status?: number; error?: { message?: string | string[] } } | null
  if (codiceErrore(err) === CODICE_IN_CONTINUITA) {
    const m = e?.error?.message
    const testo = Array.isArray(m) ? m.join(' ') : m
    return (
      testo ||
      "Operazione non disponibile durante la continuità RENTRI: emetti il FIR cartaceo oppure chiedi all'amministratore di chiudere la continuità."
    )
  }
  const m = e?.error?.message
  const testo = Array.isArray(m) ? m.filter(x => typeof x === 'string').join(' ') : m
  return typeof testo === 'string' && testo.trim() ? testo : ripiego
}

/**
 * Client della continuita' RENTRI (K5, K6, K8a). Legge solo dati gia' raccolti: nessuna chiamata all'ente.
 * `inContinuita` e' l'helper da usare dove serve sapere se l'azienda e' in continuita'.
 */
@Injectable({ providedIn: 'root' })
export class ContinuitaService {
  private readonly API = `${environment.apiUrl}/rentri`

  constructor(private readonly http: HttpClient) {}

  statoEnte(): Observable<StatoEnteVista> {
    return this.http.get<StatoEnteVista>(`${this.API}/stato-ente`)
  }

  dichiara(dati: {
    stato: 'NON_DISPONIBILE' | 'REVOCA'
    servizi?: ServizioRentri[]
    motivo: string
  }): Observable<{
    servizi: Array<{ servizio: ServizioRentri; esito: 'TRANSIZIONE' | 'GIA_IN_STATO' }>
  }> {
    return this.http.post<{
      servizi: Array<{ servizio: ServizioRentri; esito: 'TRANSIZIONE' | 'GIA_IN_STATO' }>
    }>(`${this.API}/stato-ente/dichiarazione`, dati)
  }

  storico(servizio?: ServizioRentri, limite?: number): Observable<TransizioneStorico[]> {
    let params = new HttpParams()
    if (servizio) params = params.set('servizio', servizio)
    if (limite) params = params.set('limite', String(limite))
    return this.http.get<TransizioneStorico[]>(`${this.API}/stato-ente/storico`, { params })
  }

  continuita(): Observable<StatoContinuita> {
    return this.http.get<StatoContinuita>(`${this.API}/continuita`)
  }

  attiva(motivo?: string): Observable<PeriodoContinuita> {
    return this.http.post<PeriodoContinuita>(`${this.API}/continuita/attiva`, this.corpo(motivo))
  }

  disattiva(motivo?: string): Observable<PeriodoContinuita> {
    return this.http.post<PeriodoContinuita>(`${this.API}/continuita/disattiva`, this.corpo(motivo))
  }

  elenco(periodo?: string): Observable<ElencoRiallineamento> {
    let params = new HttpParams()
    if (periodo) params = params.set('periodo', periodo)
    return this.http.get<ElencoRiallineamento>(`${this.API}/riallineamento`, { params })
  }

  riprova(id: string): Observable<VoceRiallineamento> {
    return this.http.post<VoceRiallineamento>(`${this.API}/riallineamento/${id}/riprova`, {})
  }

  nonDovuta(id: string, motivo: string): Observable<VoceRiallineamento> {
    return this.http.post<VoceRiallineamento>(`${this.API}/riallineamento/${id}/non-dovuta`, {
      motivo,
    })
  }

  private readonly API_COPIE = `${environment.apiUrl}/rentri/copie-cartacee/differite`

  /** Le scansioni salvate in continuita' (dati locali, nessuna chiamata all'ente). */
  scansioniSalvate(): Observable<ScansioneDifferita[]> {
    return this.http.get<ScansioneDifferita[]>(this.API_COPIE)
  }

  /**
   * «Salva la scansione» in continuita': stesso multipart del caricamento (file `copia` + campo `dati`). Nessuna
   * chiamata all'ente: la scansione si carica al ritorno del servizio.
   */
  salvaScansione(
    file: File,
    dati: DatiCopiaCartacea
  ): Observable<{ scansione: ScansioneDifferita }> {
    const corpo = new FormData()
    corpo.append('dati', JSON.stringify(dati))
    corpo.append('copia', file, file.name)
    return this.http.post<{ scansione: ScansioneDifferita }>(this.API_COPIE, corpo)
  }

  /** «Carica la scansione salvata» all'ente: solo a continuita' chiusa. */
  caricaScansione(
    id: string,
    conferma?: ConfermaCaricamento
  ): Observable<{ scansione: ScansioneDifferita | null; giaPresente: boolean }> {
    return this.http.post<{ scansione: ScansioneDifferita | null; giaPresente: boolean }>(
      `${this.API_COPIE}/${id}/carica`,
      conferma ? { conferma } : {}
    )
  }

  /** «Elimina» la scansione salvata: il file si cancella. */
  eliminaScansione(id: string): Observable<{ eliminata: true }> {
    return this.http.delete<{ eliminata: true }>(`${this.API_COPIE}/${id}`)
  }

  private corpo(motivo?: string): { motivo?: string } {
    const m = motivo?.trim()
    return m ? { motivo: m } : {}
  }
}
