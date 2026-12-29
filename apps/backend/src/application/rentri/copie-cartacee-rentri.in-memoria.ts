import { randomUUID } from 'crypto'
import {
  CopiaCartaceaRentri,
  EsitoPrenotazioneInvio,
  FiltriCopieCartacee,
  ICopieCartaceeRentriRepository,
  NuovaCopiaCartacea,
  PrenotazioneInvio,
  RichiestaInvioCopia,
  TracciaRegistrazione,
  adozioneSuperata,
  identificativoProvvisorio,
  risolviStatoCopiaCartacea,
  valutaPrenotazioneInvio,
} from './copie-cartacee-rentri.port'

/** Implementazione in memoria della porta, per i test unitari e l'oracolo (nessun database). */
export class CopieCartaceeRentriInMemoria extends ICopieCartaceeRentriRepository {
  readonly righe: CopiaCartaceaRentri[] = []
  /** Le tracce scritte insieme alle copie. */
  readonly tracce: TracciaRegistrazione[] = []
  /** Per far fallire la scrittura nei test. */
  errore: Error | null = null

  async registra(
    tenantId: string,
    dati: NuovaCopiaCartacea,
    traccia?: TracciaRegistrazione
  ): Promise<CopiaCartaceaRentri> {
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
    // Prima di liberare la provvisoria: se la copia e' di un altro file, il nostro invio resta senza esito.
    if (definitiva && adozioneSuperata(definitiva, dati)) return { ...definitiva }
    if (traccia) this.tracce.push(traccia)
    if (definitiva && provvisoria && definitiva !== provvisoria) {
      provvisoria.caricataIl = null
      provvisoria.aggiornataIl = adesso
    }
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
      if (dati.provenienza !== undefined) gia.provenienza = dati.provenienza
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
      provenienza: dati.provenienza ?? null,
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
    const { margineMs: _m, nuovoInvioConfermato: _n, ancheSeRegistrata: _a, ...dati } = richiesta
    const adesso = new Date()
    const copie = this.righe.filter(
      r => r.tenantId === tenantId && r.verso === 'CARICATA' && r.numeroFir === richiesta.numeroFir
    )
    const rifiuto = valutaPrenotazioneInvio(copie, richiesta, adesso)
    if (rifiuto) return rifiuto
    const identificativo = identificativoProvvisorio(copie, richiesta)
    const esistente = copie.find(c => c.identificativoEnte === identificativo)
    const precedente = esistente?.caricataIl ?? null
    // Copiata prima della scrittura: la riga in memoria e' la stessa che `registra` modifica.
    const sedePrecedente = esistente?.numIscrSito ?? null
    const { id } = await this.registra(tenantId, {
      ...dati,
      verso: 'CARICATA',
      ruolo: 'TRASPORTATORE',
      stato: 'CARICATA',
      identificativoEnte: identificativo,
      caricataIl: adesso,
    })
    // Come nel database: `rilevataIl` resta quella del primo tentativo senza esito, da libera la riga riparte da capo.
    const riga = this.righe.find(x => x.id === id)
    if (riga && !precedente) riga.rilevataIl = adesso
    return {
      esito: 'PRENOTATA',
      prenotazione: {
        identificativo,
        numeroFir: richiesta.numeroFir,
        presaIl: adesso,
        precedente,
        sedePrecedente,
      },
    }
  }

  /** Come nel database (nessun DELETE): la riga liberata resta, con `caricataIl` nullo. */
  async liberaInvio(tenantId: string, prenotazione: PrenotazioneInvio): Promise<void> {
    const r = this.righe.find(
      x =>
        x.tenantId === tenantId &&
        x.verso === 'CARICATA' &&
        x.identificativoEnte === prenotazione.identificativo &&
        x.caricataIl?.getTime() === prenotazione.presaIl.getTime()
    )
    if (!r) return
    r.caricataIl = prenotazione.precedente
    if (prenotazione.sedePrecedente) r.numIscrSito = prenotazione.sedePrecedente
    r.aggiornataIl = new Date()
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
      .sort(
        (a, b) => b.rilevataIl.getTime() - a.rilevataIl.getTime() || a.ruolo.localeCompare(b.ruolo)
      )
      .map(r => ({ ...r }))
  }
}
