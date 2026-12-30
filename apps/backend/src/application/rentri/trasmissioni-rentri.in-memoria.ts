import { randomUUID } from 'crypto'
import {
  EsitoRiserva,
  FINESTRA_TRASMISSIONE_IN_CORSO_MS,
  FiltriTrasmissioni,
  ITrasmissioniRentriRepository,
  MOTIVO_ESITO_INCERTO,
  MOTIVO_INCERTA_SUPERATA,
  NuovaTrasmissione,
  OpzioniTrasmessa,
  PaginaTrasmissioni,
  TrasmissioneRentri,
} from './trasmissioni-rentri.port'

const PER_PAGINA_MAX = 200

/** Implementazione in memoria della porta, per i test unitari e l'oracolo (nessun database). */
export class TrasmissioniRentriInMemoria extends ITrasmissioniRentriRepository {
  readonly righe: TrasmissioneRentri[] = []
  /** Per far fallire la scrittura nei test. */
  errore: Error | null = null

  async creaEstratta(tenantId: string, dati: NuovaTrasmissione): Promise<TrasmissioneRentri> {
    if (this.errore) throw this.errore
    const adesso = new Date()
    const nuova: TrasmissioneRentri = {
      id: randomUUID(),
      tenantId,
      firId: dati.firId,
      numeroFir: dati.numeroFir,
      numIscrSito: dati.numIscrSito,
      numIscrSitoProduttore: dati.numIscrSitoProduttore ?? null,
      identificativoEnte: null,
      transazioneEstrazioneId: dati.transazioneEstrazioneId ?? null,
      stato: 'ESTRATTA',
      xfirSha256: dati.xfirSha256 ?? null,
      codiceEer: dati.codiceEer ?? null,
      sostituitaDaId: null,
      errore: null,
      codiceErrore: null,
      utenteId: dati.utenteId ?? null,
      trasmessaIl: null,
      annullataIl: null,
      creataIl: adesso,
      aggiornataIl: adesso,
    }
    this.righe.push(nuova)
    return { ...nuova }
  }

  async riservaEstratta(
    tenantId: string,
    dati: NuovaTrasmissione,
    inVigoreAtteso: string | null
  ): Promise<EsitoRiserva> {
    if (this.errore) throw this.errore
    const limite = Date.now() - FINESTRA_TRASMISSIONE_IN_CORSO_MS
    const delFir = this.righe.filter(r => r.tenantId === tenantId && r.firId === dati.firId)
    if (delFir.some(r => r.stato === 'ESTRATTA' && r.aggiornataIl.getTime() > limite)) {
      return { esito: 'IN_CORSO' }
    }
    const attuale = [...delFir].reverse().find(r => r.stato === 'TRASMESSA')?.id ?? null
    if (attuale !== inVigoreAtteso) return { esito: 'CAMBIATA' }
    // Senza await fra il controllo e l'inserimento: in memoria l'atomicita' e' quella del singolo tick.
    return { esito: 'OK', riga: await this.creaEstratta(tenantId, dati) }
  }

  async collegaTransazione(
    tenantId: string,
    id: string,
    transazioneEstrazioneId: string
  ): Promise<void> {
    if (this.errore) throw this.errore
    const riga = this.trova(tenantId, id)
    if (riga && riga.stato === 'ESTRATTA') {
      riga.transazioneEstrazioneId = transazioneEstrazioneId
      riga.aggiornataIl = new Date()
    }
  }

  async rinnovaFinestra(tenantId: string, id: string): Promise<void> {
    if (this.errore) throw this.errore
    const riga = this.trova(tenantId, id)
    if (riga && riga.stato === 'ESTRATTA') riga.aggiornataIl = new Date()
  }

  async segnaTrasmessa(
    tenantId: string,
    id: string,
    identificativoEnte: string,
    opzioni: OpzioniTrasmessa = {}
  ): Promise<TrasmissioneRentri | null> {
    if (this.errore) throw this.errore
    const riga = this.trova(tenantId, id)
    if (!riga || !(riga.stato === 'ESTRATTA' || (opzioni.daErrore && riga.stato === 'ERRORE'))) {
      return null
    }
    const piuRecente = this.righe.some(
      r =>
        r.tenantId === tenantId &&
        r.firId === riga.firId &&
        r.numIscrSito === riga.numIscrSito &&
        r.stato === 'TRASMESSA' &&
        r.creataIl.getTime() > riga.creataIl.getTime()
    )
    if (piuRecente) return null
    const adesso = new Date()
    for (const precedente of this.righe) {
      if (
        precedente.tenantId === tenantId &&
        precedente.firId === riga.firId &&
        precedente.numIscrSito === riga.numIscrSito &&
        precedente.stato === 'TRASMESSA'
      ) {
        precedente.stato = 'ANNULLATA'
        precedente.sostituitaDaId = riga.id
        precedente.annullataIl = adesso
        precedente.aggiornataIl = adesso
      }
    }
    for (const incerta of this.righe) {
      if (
        incerta.id !== riga.id &&
        incerta.tenantId === tenantId &&
        incerta.firId === riga.firId &&
        incerta.numIscrSito === riga.numIscrSito &&
        incerta.stato === 'ESTRATTA' &&
        incerta.errore === MOTIVO_ESITO_INCERTO
      ) {
        incerta.stato = 'ERRORE'
        incerta.errore = MOTIVO_INCERTA_SUPERATA
        incerta.codiceErrore = null
        incerta.aggiornataIl = adesso
      }
    }
    riga.stato = 'TRASMESSA'
    riga.identificativoEnte = identificativoEnte
    riga.trasmessaIl = opzioni.trasmessaIl ?? adesso
    riga.errore = null
    riga.codiceErrore = null
    riga.aggiornataIl = adesso
    return { ...riga }
  }

  async segnaIncerta(
    tenantId: string,
    id: string,
    motivo: string
  ): Promise<TrasmissioneRentri | null> {
    if (this.errore) throw this.errore
    const riga = this.trova(tenantId, id)
    if (!riga || riga.stato !== 'ESTRATTA') return null
    riga.errore = motivo.slice(0, 1000)
    riga.aggiornataIl = new Date()
    return { ...riga }
  }

  async segnaErrore(
    tenantId: string,
    id: string,
    motivo: string,
    identificativoEnte?: string,
    codiceErrore?: string
  ): Promise<TrasmissioneRentri | null> {
    if (this.errore) throw this.errore
    const riga = this.trova(tenantId, id)
    if (!riga || riga.stato === 'TRASMESSA' || riga.stato === 'ANNULLATA') return null
    if (identificativoEnte) riga.identificativoEnte = identificativoEnte
    riga.stato = 'ERRORE'
    riga.errore = motivo.slice(0, 1000)
    riga.codiceErrore = codiceErrore ?? null
    riga.aggiornataIl = new Date()
    return { ...riga }
  }

  async segnaAnnullata(tenantId: string, id: string): Promise<TrasmissioneRentri | null> {
    if (this.errore) throw this.errore
    const riga = this.trova(tenantId, id)
    if (!riga || riga.stato !== 'TRASMESSA') return null
    const adesso = new Date()
    riga.stato = 'ANNULLATA'
    riga.annullataIl = adesso
    riga.aggiornataIl = adesso
    return { ...riga }
  }

  async leggi(tenantId: string, id: string): Promise<TrasmissioneRentri | null> {
    if (this.errore) throw this.errore
    const riga = this.trova(tenantId, id)
    return riga ? { ...riga } : null
  }

  async inVigore(
    tenantId: string,
    firId: string,
    numIscrSito?: string
  ): Promise<TrasmissioneRentri | null> {
    if (this.errore) throw this.errore
    // La piu' recente, come il repository vero.
    const riga = [...this.righe]
      .reverse()
      .find(
        r =>
          r.tenantId === tenantId &&
          r.firId === firId &&
          r.stato === 'TRASMESSA' &&
          (!numIscrSito || r.numIscrSito === numIscrSito)
      )
    return riga ? { ...riga } : null
  }

  async elencaDelFir(tenantId: string, firId: string): Promise<TrasmissioneRentri[]> {
    if (this.errore) throw this.errore
    return this.righe
      .filter(r => r.tenantId === tenantId && r.firId === firId)
      .sort((a, b) => b.creataIl.getTime() - a.creataIl.getTime())
      .map(r => ({ ...r }))
  }

  async elenca(tenantId: string, filtri: FiltriTrasmissioni): Promise<PaginaTrasmissioni> {
    if (this.errore) throw this.errore
    const pagina = Math.max(1, filtri.pagina ?? 1)
    const perPagina = Math.min(PER_PAGINA_MAX, Math.max(1, filtri.perPagina ?? 50))
    const tutte = this.righe
      .filter(
        r =>
          r.tenantId === tenantId &&
          (!filtri.firId || r.firId === filtri.firId) &&
          (!filtri.numeroFir || r.numeroFir === filtri.numeroFir) &&
          (!filtri.stato || r.stato === filtri.stato) &&
          (!filtri.da || r.creataIl.getTime() >= filtri.da.getTime()) &&
          (!filtri.a || r.creataIl.getTime() < filtri.a.getTime())
      )
      .sort((a, b) => b.creataIl.getTime() - a.creataIl.getTime())
    return {
      righe: tutte.slice((pagina - 1) * perPagina, pagina * perPagina).map(r => ({ ...r })),
      totale: tutte.length,
      pagina,
      perPagina,
    }
  }

  private trova(tenantId: string, id: string): TrasmissioneRentri | undefined {
    return this.righe.find(r => r.tenantId === tenantId && r.id === id)
  }
}
