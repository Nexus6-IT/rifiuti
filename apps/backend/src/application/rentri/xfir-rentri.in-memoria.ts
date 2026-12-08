import { createHash, randomUUID } from 'crypto'
import {
  EsitoSalvataggioXfir,
  EsitoValidazioneXfirArchiviato,
  IXfirRentriRepository,
  NuovoXfir,
  XfirArchiviato,
  XfirArchiviatoSintesi,
} from './xfir-rentri.port'

function sintesi({ contenuto: _c, ...resto }: XfirArchiviato): XfirArchiviatoSintesi {
  return { ...resto }
}

/** Implementazione in memoria della porta, per i test unitari e l'oracolo (nessun database). */
export class XfirRentriInMemoria extends IXfirRentriRepository {
  readonly righe: XfirArchiviato[] = []
  /** Per far fallire la scrittura nei test. */
  errore: Error | null = null
  private orologio = 0

  async salva(tenantId: string, firId: string, dati: NuovoXfir): Promise<EsitoSalvataggioXfir> {
    if (this.errore) throw this.errore
    const adesso = new Date(Date.now() + this.orologio++)
    const stessoHash = this.righe
      .filter(r => r.tenantId === tenantId && r.firId === firId && r.sha256 === dati.sha256)
      .sort((a, b) => b.riscarico - a.riscarico)
    const gia = stessoHash[0]
    let riscarico = 0
    if (gia && dati.riscaricoDopoAlterazione) {
      const integro = createHash('sha256').update(gia.contenuto).digest('hex') === gia.sha256
      if (integro) return { creato: false, xfir: sintesi(gia), integro: true }
      riscarico = gia.riscarico + 1
    } else if (gia) {
      gia.scaricatoIl = adesso
      gia.statoFormulario = dati.statoFormulario
      return { creato: false, xfir: sintesi(gia) }
    }
    const riga: XfirArchiviato = {
      id: randomUUID(),
      tenantId,
      firId,
      numeroFir: dati.numeroFir,
      contenuto: dati.contenuto,
      sha256: dati.sha256,
      dimensione: dati.contenuto.length,
      nomeFile: dati.nomeFile,
      statoFormulario: dati.statoFormulario,
      scaricatoIl: adesso,
      origine: dati.origine,
      riscarico,
      esitoValidazione: null,
      validatoIl: null,
    }
    this.righe.push(riga)
    return { creato: true, xfir: sintesi(riga) }
  }

  async ultimo(tenantId: string, firId: string): Promise<XfirArchiviato | null> {
    const mie = this.righe.filter(r => r.tenantId === tenantId && r.firId === firId)
    if (mie.length === 0) return null
    return mie.reduce((a, b) => (b.scaricatoIl >= a.scaricatoIl ? b : a))
  }

  async leggi(tenantId: string, firId: string, xfirId: string): Promise<XfirArchiviato | null> {
    return (
      this.righe.find(r => r.id === xfirId && r.tenantId === tenantId && r.firId === firId) ?? null
    )
  }

  async haVersioneConStato(
    tenantId: string,
    firId: string,
    stati: readonly string[]
  ): Promise<boolean> {
    if (this.errore) throw this.errore
    return this.righe.some(
      r =>
        r.tenantId === tenantId &&
        r.firId === firId &&
        !!r.statoFormulario &&
        stati.includes(r.statoFormulario)
    )
  }

  async elenca(tenantId: string, firId: string): Promise<XfirArchiviatoSintesi[]> {
    return this.righe
      .filter(r => r.tenantId === tenantId && r.firId === firId)
      .sort((a, b) => b.scaricatoIl.getTime() - a.scaricatoIl.getTime())
      .map(sintesi)
  }

  async registraEsito(
    tenantId: string,
    firId: string,
    xfirId: string,
    esito: EsitoValidazioneXfirArchiviato
  ): Promise<boolean> {
    if (this.errore) throw this.errore
    const riga = this.righe.find(
      r => r.id === xfirId && r.tenantId === tenantId && r.firId === firId
    )
    if (!riga) return false
    riga.esitoValidazione = esito
    riga.validatoIl = new Date()
    return true
  }
}
