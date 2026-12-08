import type {
  Conservatore,
  ContestoConservatore,
  EsitoVerificaConservatore,
  EsitoVersamento,
  PacchettoDaVersare,
  StatoVersamentoRemoto,
  TitolareDaVerificare,
} from '../../../application/conservazione/conservatore.port'

interface VersamentoRegistrato {
  idVersamento: string
  chiaveIdempotenza: string
  indiceSha256: string
  /** Ultimo carattere di `idArchivio` al momento del versamento. */
  scenario: string
  impronte: Record<string, string>
  chiamateStato: number
}

const escapeXml = (s: string): string =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

/** Cambia l'ultimo carattere esadecimale: impronta diversa ma ancora ben formata. */
const alteraImpronta = (sha: string): string => sha.slice(0, -1) + (sha.endsWith('0') ? '1' : '0')

/**
 * Conservatore in memoria e deterministico (CI, test unitari e Postgres). Nessun I/O e nessun
 * timer reale: l'orologio e' iniettabile. L'esito dipende dall'ultimo carattere di `idArchivio`:
 * 1 RIFIUTATO; 2 TRANSITORIO alle prime due chiamate e poi ACCETTATO; 3 INCERTO alla prima
 * (il versamento e' arrivato: `cerca()` lo trova); 4 INCERTO alla prima (non arrivato: `cerca()`
 * da null); 5 rapporto con un'impronta diversa da quella versata; altro ACCETTATO. Il rapporto
 * e' un XML non firmato con nome file e sha256 dei documenti, disponibile alla seconda chiamata
 * di `stato()`. Mai usato in produzione: `RegistroConservatori` lo rifiuta.
 */
export class ConservatoreFake implements Conservatore {
  readonly codice = 'fake' as const
  private readonly perChiave = new Map<string, VersamentoRegistrato>()
  private readonly perId = new Map<string, VersamentoRegistrato>()
  private readonly tentativi = new Map<string, number>()
  private contatore = 0

  constructor(private readonly adesso: () => Date = () => new Date()) {}

  /** Numero di versamenti distinti ricevuti (le chiamate ripetute con la stessa chiave non contano). */
  get versamenti(): number {
    return this.perChiave.size
  }

  async verifica(
    ctx: ContestoConservatore,
    _titolare: TitolareDaVerificare
  ): Promise<EsitoVerificaConservatore> {
    const presente = Object.values(ctx.credenziali).some(v => (v ?? '').trim() !== '')
    return presente
      ? { ok: true, dettaglio: 'Configurazione di prova valida' }
      : { ok: false, dettaglio: 'Credenziali mancanti' }
  }

  async versa(ctx: ContestoConservatore, p: PacchettoDaVersare): Promise<EsitoVersamento> {
    const gia = this.perChiave.get(p.chiaveIdempotenza)
    if (gia) return { tipo: 'ACCETTATO', idVersamento: gia.idVersamento }

    const scenario = ctx.idArchivio.slice(-1)
    const n = (this.tentativi.get(p.chiaveIdempotenza) ?? 0) + 1
    this.tentativi.set(p.chiaveIdempotenza, n)

    if (scenario === '1') {
      return {
        tipo: 'RIFIUTATO',
        codice: 'ARCHIVIO_NON_ABILITATO',
        messaggio: 'Archivio non abilitato al versamento',
      }
    }
    if (scenario === '2' && n <= 2) {
      return { tipo: 'TRANSITORIO', codice: 'HTTP_503', ritentaDopoMs: 1000 }
    }
    if (scenario === '4' && n === 1) return { tipo: 'INCERTO' }

    this.contatore++
    const registrato: VersamentoRegistrato = {
      idVersamento: `fake-ver-${this.contatore}`,
      chiaveIdempotenza: p.chiaveIdempotenza,
      indiceSha256: p.indiceSha256,
      scenario,
      impronte: Object.fromEntries(p.documenti.map(d => [d.nomeFile, d.sha256])),
      chiamateStato: 0,
    }
    this.perChiave.set(p.chiaveIdempotenza, registrato)
    this.perId.set(registrato.idVersamento, registrato)
    if (scenario === '3' && n === 1) return { tipo: 'INCERTO' }
    return { tipo: 'ACCETTATO', idVersamento: registrato.idVersamento }
  }

  async cerca(
    _ctx: ContestoConservatore,
    q: { chiaveIdempotenza: string; indiceSha256: string }
  ): Promise<{ idVersamento: string } | null> {
    const r =
      this.perChiave.get(q.chiaveIdempotenza) ??
      [...this.perId.values()].find(x => x.indiceSha256 === q.indiceSha256)
    return r ? { idVersamento: r.idVersamento } : null
  }

  async stato(_ctx: ContestoConservatore, idVersamento: string): Promise<StatoVersamentoRemoto> {
    const r = this.perId.get(idVersamento)
    if (!r) {
      return {
        tipo: 'RIFIUTATO',
        codice: 'VERSAMENTO_SCONOSCIUTO',
        messaggio: 'Versamento sconosciuto',
      }
    }
    r.chiamateStato++
    if (r.chiamateStato < 2) return { tipo: 'IN_ELABORAZIONE' }

    const nomi = Object.keys(r.impronte)
    const impronte = { ...r.impronte }
    if (r.scenario === '5' && nomi.length > 0) impronte[nomi[0]] = alteraImpronta(impronte[nomi[0]])
    const presoInCaricoIl = this.adesso()
    const righe = Object.entries(impronte)
      .map(([nome, sha]) => `  <documento nomeFile="${escapeXml(nome)}" sha256="${sha}"/>`)
      .join('\n')
    const xml =
      `<?xml version="1.0" encoding="UTF-8"?>\n<rapportoDiVersamento idVersamento="${r.idVersamento}" ` +
      `presoInCaricoIl="${presoInCaricoIl.toISOString()}">\n${righe}\n</rapportoDiVersamento>\n`
    return {
      tipo: 'PRESO_IN_CARICO',
      rapporto: {
        file: Buffer.from(xml, 'utf8'),
        tipoMime: 'application/xml',
        firmato: false,
        impronte,
        presoInCaricoIl,
      },
    }
  }
}
