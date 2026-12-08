import { Injectable } from '@angular/core'
import { HttpClient } from '@angular/common/http'
import { Observable, forkJoin, map } from 'rxjs'
import { environment } from '../../../environments/environment'

export type RuoloCopiaDaGestire = 'PRODUTTORE' | 'TRASPORTATORE' | 'INTERMEDIARIO'

/** Una copia da confermare, di un FIR che e' in WasteFlow. */
export interface CopiaDaConfermare {
  id: string
  firId: string
  numeroFir: string
  ruolo: RuoloCopiaDaGestire
  stato: string
  rilevataIl: string
}

/** Una copia che l'ente mostra all'azienda e di cui non c'e' un FIR in WasteFlow. */
export interface CopiaSenzaFir {
  tipo: 'DIGITALE' | 'CARTACEA'
  numeroFir: string
  ruolo: RuoloCopiaDaGestire
}

export interface DaGestire {
  digitaliDaConfermare: CopiaDaConfermare[]
  cartaceeDaConfermare: CopiaDaConfermare[]
  senzaFirLocale: CopiaSenzaFir[]
}

interface CopiaCartaceaElenco {
  id: string
  firId: string | null
  numeroFir: string
  ruolo: RuoloCopiaDaGestire
  stato: string
  rilevataIl: string
}

/**
 * La scheda «Da gestire»: tre letture di dati LOCALI (nessuna chiamata all'ente, che si interroga solo con i
 * pulsanti «Controlla le copie»). Le digitali da confermare e quelle senza FIR vengono dall'ultimo giro; le cartacee
 * stanno nello stesso registro, con `firId` nullo quando il formulario non e' in WasteFlow.
 */
@Injectable({ providedIn: 'root' })
export class RentriCopieDaGestireService {
  private readonly API_URL = `${environment.apiUrl}/rentri`

  constructor(private readonly http: HttpClient) {}

  carica(): Observable<DaGestire> {
    return forkJoin({
      digitali: this.http.get<(CopiaDaConfermare & { firId: string })[]>(
        `${this.API_URL}/copie/da-confermare`
      ),
      senzaFirDigitali: this.http.get<{ numeroFir: string; ruolo: RuoloCopiaDaGestire }[]>(
        `${this.API_URL}/copie/senza-fir-locale`
      ),
      cartacee: this.http.get<CopiaCartaceaElenco[]>(`${this.API_URL}/copie-cartacee`, {
        params: { verso: 'RICEVUTA', stato: 'DA_CONFERMARE' },
      }),
    }).pipe(
      map(({ digitali, senzaFirDigitali, cartacee }) => ({
        digitaliDaConfermare: digitali,
        cartaceeDaConfermare: cartacee.filter(c => c.firId).map(c => c as CopiaDaConfermare),
        senzaFirLocale: [
          ...senzaFirDigitali.map(c => ({
            tipo: 'DIGITALE' as const,
            numeroFir: c.numeroFir,
            ruolo: c.ruolo,
          })),
          ...cartacee
            .filter(c => !c.firId)
            .map(c => ({ tipo: 'CARTACEA' as const, numeroFir: c.numeroFir, ruolo: c.ruolo })),
        ],
      }))
    )
  }
}
