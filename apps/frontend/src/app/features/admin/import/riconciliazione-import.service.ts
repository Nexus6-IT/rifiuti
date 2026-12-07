import { Injectable, inject } from '@angular/core'
import { HttpClient, HttpParams } from '@angular/common/http'
import { Observable } from 'rxjs'

import { environment } from '../../../../environments/environment'

export type EsitoVoce = 'OK' | 'DIFFERENZA'
export type EsitoConfronto = 'OK' | 'DIFFERENZE' | 'NON_APPLICABILE' | 'NON_VERIFICATO'
export type EsitoCampione = 'CORRISPONDE' | 'NON_CORRISPONDE'

export interface VoceConfronto {
  chiave: string
  descrizione: string
  sorgente: number | string | null
  destinazione: number | string | null
  esito: EsitoVoce
}

export interface ConfrontoRiconciliazione {
  numero: 1 | 2 | 3 | 4 | 5
  titolo: string
  esito: EsitoConfronto
  nota?: string
  voci: VoceConfronto[]
}

export interface Accettazione {
  motivo: string
  da: string
  il: string
}

export interface CampioneRiga {
  id: string
  tipo: 'MOVIMENTO' | 'FIR'
  riferimentoId: string
  legacyKey: string | null
  esito: EsitoCampione | null
  nota: string | null
}

export interface ValutazioneChiusura {
  chiudibile: boolean
  differenzeAperte: string[]
  campioniSenzaEsito: number
  campioniNonCorrispondono: number
}

/** Un lotto del rapporto con lo stato dello sblocco dell'invio (I9). */
export interface LottoDelRapporto {
  id: string
  ambito: 'ANAGRAFICHE' | 'REGISTRO' | 'GIACENZE' | 'FIR' | 'ADDEBITI' | 'CONTRATTI' | 'ARCHIVIO'
  archivio: string
  stato: 'IN_CORSO' | 'COMPLETATO' | 'FALLITO' | 'ANNULLATO'
  sblocco: {
    sbloccatoIl: string
    sbloccatoDa: string
    /** Nome (o email) di chi ha sbloccato; `null` se l'utente non c'e' piu'. */
    sbloccatoDaNome: string | null
    giaSuRentri: number
    daTrasmettere: number
    nonTrasmissibili: number
    firSbloccati: number
  } | null
}

/** Cosa produrrebbe lo sblocco: i conteggi per esito, senza cambiare nulla. */
export interface AnteprimaSblocco {
  giaSuRentri: number
  daTrasmettere: number
  nonTrasmissibili: number
  firSbloccati: number
  /** Inizio dell'obbligo dell'azienda usato (`YYYY-MM-DD`). */
  obbligoDal: string
}

export interface EsitoSblocco extends AnteprimaSblocco {
  sbloccoId: string
}

/** Cosa cancellerebbe l'annullamento di un lotto (I10), per tabella, senza cambiare nulla. */
export interface AnteprimaAnnullamento {
  cancellate: Record<string, number>
}

export interface EsitoAnnullamento extends AnteprimaAnnullamento {
  annullamentoId: string
}

/** Un lotto FALLITO dell'azienda (non sta in nessun rapporto): righe parziali da annullare. */
export interface LottoFallito {
  id: string
  ambito: LottoDelRapporto['ambito']
  archivio: string
  stato: 'FALLITO'
  errore: string | null
  avviatoIl: string
}

export interface RapportoRiconciliazione {
  id: string
  radiceId: string
  versione: number
  stato: 'APERTO' | 'CHIUSO'
  lottiImportIds: string[]
  esiti: {
    archivioSorgente: string
    confronti: ConfrontoRiconciliazione[]
    campione: { seme: string; richiesti: number; movimenti: number; fir: number }
    accettazioni: Record<string, Accettazione>
  }
  hashRapporto: string
  chiusoIl: string | null
  campioni: CampioneRiga[]
  verbali: Array<{
    id: string
    versioneRapporto: number
    nomeFile: string
    dimensione: number
    sha256: string
    createdAt: string
  }>
  valutazione: ValutazioneChiusura
  lotti: LottoDelRapporto[]
  /** Inizio dell'obbligo RENTRI dell'azienda (`YYYY-MM-DD`), null se non impostato. */
  obbligoRegistroRentriDal: string | null
}

export interface RiepilogoRapporto {
  radiceId: string
  versione: number
  stato: 'APERTO' | 'CHIUSO'
  archivio: string
  lottiImportIds: string[]
  creatoIl: string
  chiudibile: boolean
  differenzeAperte: number
  campioniSenzaEsito: number
  verbali: number
}

/**
 * Client HTTP di `admin/import/rapporti` e `admin/import/lotti` (SUPER_ADMIN; prefix globale gia' in `apiUrl`). L'azienda si
 * indica sempre: il backend esegue ogni operazione nel suo contesto, con la sua RLS.
 */
@Injectable({ providedIn: 'root' })
export class RiconciliazioneImportService {
  private readonly http = inject(HttpClient)
  private readonly API_URL = `${environment.apiUrl}/admin/import/rapporti`
  private readonly URL_LOTTI = `${environment.apiUrl}/admin/import/lotti`

  elenca(tenantId: string): Observable<RiepilogoRapporto[]> {
    return this.http.get<RiepilogoRapporto[]>(this.API_URL, {
      params: new HttpParams().set('tenantId', tenantId),
    })
  }

  leggi(tenantId: string, radiceId: string): Observable<RapportoRiconciliazione> {
    return this.http.get<RapportoRiconciliazione>(`${this.API_URL}/${radiceId}`, {
      params: new HttpParams().set('tenantId', tenantId),
    })
  }

  esitoCampione(
    tenantId: string,
    radiceId: string,
    campioneId: string,
    esito: EsitoCampione,
    nota?: string
  ): Observable<void> {
    return this.http.post<void>(`${this.API_URL}/${radiceId}/campioni/${campioneId}/esito`, {
      tenantId,
      esito,
      nota,
    })
  }

  accetta(
    tenantId: string,
    radiceId: string,
    versione: number,
    chiave: string,
    motivo: string
  ): Observable<RapportoRiconciliazione> {
    return this.http.post<RapportoRiconciliazione>(
      `${this.API_URL}/${radiceId}/differenze/accetta`,
      {
        tenantId,
        versione,
        chiave,
        motivo,
      }
    )
  }

  chiudi(
    tenantId: string,
    radiceId: string,
    versione: number
  ): Observable<RapportoRiconciliazione> {
    return this.http.post<RapportoRiconciliazione>(`${this.API_URL}/${radiceId}/chiudi`, {
      tenantId,
      versione,
    })
  }

  caricaVerbale(
    tenantId: string,
    radiceId: string,
    versione: number,
    file: File
  ): Observable<RapportoRiconciliazione> {
    return this.http.post<RapportoRiconciliazione>(`${this.API_URL}/${radiceId}/verbale`, file, {
      headers: { 'Content-Type': 'application/pdf' },
      params: new HttpParams()
        .set('tenantId', tenantId)
        .set('versione', String(versione))
        .set('nomeFile', file.name),
    })
  }

  /** Primo passaggio dello sblocco: i conteggi che produrrebbe, senza cambiare nulla. */
  anteprimaSblocco(
    tenantId: string,
    lottoId: string,
    radiceId: string,
    versione: number
  ): Observable<AnteprimaSblocco> {
    return this.http.post<AnteprimaSblocco>(`${this.URL_LOTTI}/${lottoId}/sblocca/anteprima`, {
      tenantId,
      rapportoId: radiceId,
      versione,
    })
  }

  /** Secondo passaggio: sblocca l'invio del lotto. `conferma` e' true solo dopo il clic esplicito. */
  sblocca(
    tenantId: string,
    lottoId: string,
    radiceId: string,
    versione: number,
    conferma: boolean
  ): Observable<EsitoSblocco> {
    return this.http.post<EsitoSblocco>(`${this.URL_LOTTI}/${lottoId}/sblocca`, {
      tenantId,
      rapportoId: radiceId,
      versione,
      conferma,
    })
  }

  /** I lotti FALLITO dell'azienda (I10): si annullano come gli altri, ma non stanno in nessun rapporto. */
  lottiFalliti(tenantId: string): Observable<LottoFallito[]> {
    return this.http.get<LottoFallito[]>(`${this.URL_LOTTI}/falliti`, {
      params: new HttpParams().set('tenantId', tenantId),
    })
  }

  /** Primo passaggio dell'annullamento (I10): le righe che cancellerebbe, o le dipendenze (409). Non cambia nulla. */
  anteprimaAnnullamento(
    tenantId: string,
    lottoId: string,
    motivo: string
  ): Observable<AnteprimaAnnullamento> {
    return this.http.post<AnteprimaAnnullamento>(`${this.URL_LOTTI}/${lottoId}/annulla/anteprima`, {
      tenantId,
      motivo,
    })
  }

  /** Secondo passaggio: annulla il lotto. `conferma` e' true solo dopo il clic esplicito. */
  annullaLotto(
    tenantId: string,
    lottoId: string,
    motivo: string,
    conferma: boolean
  ): Observable<EsitoAnnullamento> {
    return this.http.post<EsitoAnnullamento>(`${this.URL_LOTTI}/${lottoId}/annulla`, {
      tenantId,
      motivo,
      conferma,
    })
  }

  /** Imposta (o toglie, con null) il giorno d'inizio dell'obbligo RENTRI dell'azienda (SUPER_ADMIN). */
  impostaObbligo(
    tenantId: string,
    obbligoDal: string | null
  ): Observable<{ obbligoDal: string | null }> {
    return this.http.put<{ obbligoDal: string | null }>(
      `${environment.apiUrl}/admin/import/aziende/${tenantId}/obbligo-rentri`,
      { obbligoDal }
    )
  }
}
