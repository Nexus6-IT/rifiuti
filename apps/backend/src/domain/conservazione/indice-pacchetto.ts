import { sha256Hex } from './impronte'
import type { TipoDocumentoConservazione } from './codici'

export interface DocumentoIndice {
  nomeFile: string
  tipoMime: string
  dimensione: number
  sha256: string
  metadati: Readonly<Record<string, string>>
}

export interface DatiIndice {
  id: string
  tipo: TipoDocumentoConservazione
  versione: number
  chiaveNaturale: string
  titolare: { partitaIva?: string; codiceFiscale?: string }
  periodo?: { da?: Date; a?: Date }
  creatoIl: Date
  documenti: readonly DocumentoIndice[]
}

export interface IndicePacchetto {
  xml: Buffer
  sha256: string
}

/** Caratteri non ammessi in XML 1.0 (controlli tranne tab, LF, CR) e surrogati spaiati. */
// eslint-disable-next-line no-control-regex
const NON_XML = /[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/g

export function escapeXml(valore: string): string {
  return valore
    .replace(NON_XML, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

function elemento(nome: string, valore: string | number | undefined, rientro: string): string[] {
  if (valore === undefined) return []
  const s = String(valore)
  if (s === '') return []
  return [`${rientro}<${nome}>${escapeXml(s)}</${nome}>`]
}

function iso(d: Date | undefined): string | undefined {
  return d === undefined ? undefined : d.toISOString()
}

function confronta(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}

/**
 * Indice del pacchetto di versamento: XML proprio, ispirato a UNI SInCRO ma senza
 * dichiararne la conformita'. Serializzazione deterministica: documenti ordinati per
 * nome file, metadati per chiave, nessun elemento vuoto, UTF-8, fine riga LF.
 */
export function generaIndice(dati: DatiIndice): IndicePacchetto {
  const righe: string[] = ['<?xml version="1.0" encoding="UTF-8"?>', '<indicePacchetto>']
  righe.push('  <pacchetto>')
  righe.push(...elemento('id', dati.id, '    '))
  righe.push(...elemento('tipo', dati.tipo, '    '))
  righe.push(...elemento('versione', dati.versione, '    '))
  righe.push(...elemento('chiaveNaturale', dati.chiaveNaturale, '    '))
  righe.push(...elemento('creatoIl', iso(dati.creatoIl), '    '))
  const titolare = [
    ...elemento('partitaIva', dati.titolare.partitaIva, '      '),
    ...elemento('codiceFiscale', dati.titolare.codiceFiscale, '      '),
  ]
  if (titolare.length > 0) righe.push('    <titolare>', ...titolare, '    </titolare>')
  const periodo = [
    ...elemento('da', iso(dati.periodo?.da), '      '),
    ...elemento('a', iso(dati.periodo?.a), '      '),
  ]
  if (periodo.length > 0) righe.push('    <periodo>', ...periodo, '    </periodo>')
  righe.push('  </pacchetto>')
  righe.push('  <documenti>')
  const ordinati = [...dati.documenti].sort((a, b) => confronta(a.nomeFile, b.nomeFile))
  for (const doc of ordinati) {
    righe.push('    <documento>')
    righe.push(...elemento('nomeFile', doc.nomeFile, '      '))
    righe.push(...elemento('tipoMime', doc.tipoMime, '      '))
    righe.push(...elemento('dimensione', doc.dimensione, '      '))
    righe.push(...elemento('sha256', doc.sha256.toLowerCase(), '      '))
    const metadati = Object.entries(doc.metadati)
      .filter(([, v]) => v !== '')
      .sort(([a], [b]) => confronta(a, b))
    if (metadati.length > 0) {
      righe.push('      <metadati>')
      for (const [chiave, valore] of metadati) {
        righe.push(`        <metadato nome="${escapeXml(chiave)}">${escapeXml(valore)}</metadato>`)
      }
      righe.push('      </metadati>')
    }
    righe.push('    </documento>')
  }
  righe.push('  </documenti>', '</indicePacchetto>')
  const xml = Buffer.from(righe.join('\n') + '\n', 'utf8')
  return { xml, sha256: sha256Hex(xml) }
}
