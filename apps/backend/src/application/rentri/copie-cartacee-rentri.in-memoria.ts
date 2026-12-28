import { randomUUID } from 'crypto'
import {
  CopiaCartaceaRentri,
  EsitoPrenotazioneInvio,
  FiltriCopieCartacee,
  ICopieCartaceeRentriRepository,
  NuovaCopiaCartacea,
  PrenotazioneInvio,
  RichiestaInvioCopia,
  identificativoProvvisorio,
  risolviStatoCopiaCartacea,
  valutaPrenotazioneInvio,
} from './copie-cartacee-rentri.port'

/** Implementazione in memoria della porta, per i test unitari e l'oracolo (nessun database). */
export class CopieCartaceeRentriInMemoria extends ICopieCartaceeRentriRepository {
  readonly righe: CopiaCartaceaRentri[] = []
  /** Per far fallire la scrittura nei test. */
  errore: Error | null = null

  async registra(tenantId: string, dati: NuovaCopiaCartacea): Promise<CopiaCartaceaRentri> {
    if (this.errore) throw this.errore
    const adesso = new Date()
    const trovaPer = (identificativo: string | undefined) =>
      this.righe.find(
        r =>
          r.tenantId === tenantId &&
          r.identificativoEnte === identificativo &&
          r.verso === dati.verso &&
          r.ruolo === dati.ruolo
      )
    const definitiva = trovaPer(dati.identificativoEnte)
    const provvisoria = trovaPer(dati.sostituisceIdentificativo)
    if (definitiva && provvisoria && definitiva !== provvisoria) this.togli(provvisoria)
    const gia = definitiva ?? provvisoria
    const { stato, confermataIl } = risolviStatoCopiaCartacea(gia, dati)
    if (gia) {
      gia.numeroFir = dati.numeroFir
      gia.identificativoEnte = dati.identificativoEnte
      gia.stato = stato
      gia.confermataIl = confermataIl
      if (dati.firId !== undefined) gia.firId = dati.firId
      if (dati.numIscrSito !== undefined) gia.numIscrSito = dati.numIscrSito
      if (dati.nomeFile !== undefined) gia.nomeFile = dati.nomeFile
      if (dati.mime !== undefined) gia.mime = dati.mime
      if (dati.dimensioneByte !== undefined) gia.dimensioneByte = dati.dimensioneByte
      if (dati.sha256 !== undefined) gia.sha256 = dati.sha256
      if (dati.dataEmissione !== undefined) gia.dataEmissione = dati.dataEmissione
      if (dati.produttoreDenominazione !== undefined) {
        gia.produttoreDenominazione = dati.produttoreDenominazione
      }
      if (dati.caricataIl !== undefined) gia.caricataIl = dati.caricataIl
      gia.aggiornataIl = adesso
      return { ...gia }
    }
    const nuova: CopiaCartaceaRentri = {
      id: randomUUID(),
      tenantId,
      firId: dati.firId ?? null,
      numeroFir: dati.numeroFir,
      verso: dati.verso,
      ruolo: dati.ruolo,
      stato,
      identificativoEnte: dati.identificativoEnte,
      numIscrSito: dati.numIscrSito ?? null,
      nomeFile: dati.nomeFile ?? null,
      mime: dati.mime ?? null,
      dimensioneByte: dati.dimensioneByte ?? null,
      sha256: dati.sha256 ?? null,
      dataEmissione: dati.dataEmissione ?? null,
      produttoreDenominazione: dati.produttoreDenominazione ?? null,
      caricataIl: dati.caricataIl ?? null,
      confermataIl,
      rilevataIl: adesso,
      aggiornataIl: adesso,
    }
    this.righe.push(nuova)
    return { ...nuova }
  }

  async prenotaInvio(
    tenantId: string,
    richiesta: RichiestaInvioCopia
  ): Promise<EsitoPrenotazioneInvio> {
    if (this.errore) throw this.errore
    const { margineMs: _m, soloSeUnica: _s, ...dati } = richiesta
    const adesso = new Date()
    const copie = this.righe.filter(
      r => r.tenantId === tenantId && r.verso === 'CARICATA' && r.numeroFir === richiesta.numeroFir
    )
    const rifiuto = valutaPrenotazioneInvio(copie, richiesta, adesso)
    if (rifiuto) return rifiuto
    const identificativo = identificativoProvvisorio(copie, richiesta)
    const precedente = copie.find(c => c.identificativoEnte === identificativo)?.caricataIl ?? null
    await this.registra(tenantId, {
      ...dati,
      verso: 'CARICATA',
      ruolo: 'TRASPORTATORE',
      stato: 'CARICATA',
      identificativoEnte: identificativo,
      caricataIl: adesso,
    })
    return {
      esito: 'PRENOTATA',
      prenotazione: { identificativo, numeroFir: richiesta.numeroFir, presaIl: adesso, precedente },
    }
  }

  /** Nel database la riga liberata resta (nessun DELETE) con `caricataIl` nullo; qui si toglie: per chi legge e' lo stesso. */
  async liberaInvio(tenantId: string, prenotazione: PrenotazioneInvio): Promise<void> {
    const r = this.righe.find(
      x =>
        x.tenantId === tenantId &&
        x.numeroFir === prenotazione.numeroFir &&
        x.identificativoEnte === prenotazione.identificativo &&
        x.caricataIl?.getTime() === prenotazione.presaIl.getTime()
    )
    if (!r) return
    if (prenotazione.precedente) r.caricataIl = prenotazione.precedente
    else this.togli(r)
  }

  private togli(riga: CopiaCartaceaRentri): void {
    this.righe.splice(this.righe.indexOf(riga), 1)
  }

  async trova(tenantId: string, id: string): Promise<CopiaCartaceaRentri | null> {
    if (this.errore) throw this.errore
    const r = this.righe.find(x => x.tenantId === tenantId && x.id === id)
    return r ? { ...r } : null
  }

  async elenca(tenantId: string, filtri?: FiltriCopieCartacee): Promise<CopiaCartaceaRentri[]> {
    if (this.errore) throw this.errore
    return this.righe
      .filter(
        r =>
          r.tenantId === tenantId &&
          (!filtri?.verso || r.verso === filtri.verso) &&
          (!filtri?.stato || r.stato === filtri.stato) &&
          (!filtri?.numeroFir || r.numeroFir === filtri.numeroFir)
      )
      .sort((a, b) => b.rilevataIl.getTime() - a.rilevataIl.getTime())
      .map(r => ({ ...r }))
  }
}
