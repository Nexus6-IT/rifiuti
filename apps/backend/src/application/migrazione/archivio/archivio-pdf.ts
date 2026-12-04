/**
 * PDF del registro di un anno precedente al taglio (I11 T4). Si genera sul SERVER dalle righe
 * dell'archivio lette dal database, con la stessa libreria delle altre stampe (pdfmake,
 * `creaStampantePdf`). `definizioneRegistroArchivio` e' pura (testabile senza rendering).
 *
 * E' una copia di CONSULTAZIONE dell'archivio del gestionale precedente: la dicitura sta su ogni pagina.
 * Un anno con molte annotazioni si divide in parti (`RIGHE_PER_PARTE`): un PDF solo da decine di migliaia
 * di righe non si apre piu' bene ne' si genera in poca memoria.
 */
import type { Content, TDocumentDefinitions } from 'pdfmake/interfaces'
import { creaStampantePdf } from '../../../infrastructure/pdf/pdf.service'

/** Parti piccole: pdfmake e' sincrono, ogni parte tiene il thread meno di un secondo. */
export const RIGHE_PER_PARTE = 1000

export const DICITURA_SOLA_CONSULTAZIONE =
  "Copia in sola consultazione dell'archivio del gestionale precedente. Non sostituisce il registro di carico e scarico ne alcun altro documento previsto dalla legge."

export interface RigaRegistroArchivio {
  readonly protocollo: string | null
  readonly registro: string | null
  /** `AAAA-MM-GG` */
  readonly data: string | null
  readonly causale: string | null
  readonly cer: string | null
  readonly quantitaKg: number | null
  readonly controparte: string | null
  readonly annullato: boolean
}

export interface IngressoPdfRegistro {
  /** Titolo della stampa; predefinito `Registro anno <anno>`. */
  readonly titolo?: string
  readonly azienda: string
  readonly partitaIva: string
  readonly archivio: string
  readonly anno: number
  /** 1-based */
  readonly parte: number
  readonly parti: number
  readonly righeTotali: number
  readonly hashPacchetto: string
  readonly righe: readonly RigaRegistroArchivio[]
}

const dataIt = (iso: string | null): string => {
  const m = iso ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso) : null
  return m ? `${m[3]}/${m[2]}/${m[1]}` : ''
}
const numeroIt = (n: number | null): string => (n === null ? '' : String(n).replace('.', ','))

export function definizioneRegistroArchivio(i: IngressoPdfRegistro): TDocumentDefinitions {
  const intestazione = [
    'Prot.',
    'Registro',
    'Data',
    'Causale',
    'CER',
    'Quantità (kg)',
    'Controparte',
    'Stato',
  ].map(t => ({ text: t, bold: true, fillColor: '#eeeeee' }))
  const corpo = i.righe.map(r => {
    const stile = r.annullato ? { decoration: 'lineThrough' as const, color: '#777777' } : {}
    return [
      { text: r.protocollo ?? '', ...stile },
      { text: r.registro ?? '', ...stile },
      { text: dataIt(r.data), ...stile },
      { text: r.causale ?? '', ...stile },
      { text: r.cer ?? '', ...stile },
      { text: numeroIt(r.quantitaKg), alignment: 'right' as const, ...stile },
      { text: r.controparte ?? '', ...stile },
      { text: r.annullato ? 'annullata' : '' },
    ]
  })
  const content: Content[] = [
    { text: `${i.titolo ?? `Registro anno ${i.anno}`} — archivio ${i.archivio}`, style: 'titolo' },
    { text: `${i.azienda} — P.IVA ${i.partitaIva}`, margin: [0, 2, 0, 2] },
    {
      text: `Parte ${i.parte} di ${i.parti}, ${i.righe.length} di ${i.righeTotali} annotazioni`,
      fontSize: 9,
    },
    { text: `Impronta SHA-256 del pacchetto caricato: ${i.hashPacchetto}`, fontSize: 7 },
    { text: DICITURA_SOLA_CONSULTAZIONE, italics: true, fontSize: 8, margin: [0, 4, 0, 8] },
    {
      table: {
        headerRows: 1,
        widths: [32, 40, 48, 40, 52, 56, '*', 46],
        body: [intestazione, ...corpo],
      },
      layout: 'lightHorizontalLines',
      fontSize: 8,
    },
  ]
  return {
    pageSize: 'A4',
    pageOrientation: 'landscape',
    pageMargins: [28, 28, 28, 36],
    defaultStyle: { font: 'Roboto', fontSize: 8 },
    styles: { titolo: { fontSize: 14, bold: true } },
    footer: (pagina: number, totale: number) => ({
      text: `Archivio ${i.archivio} — copia di consultazione — pagina ${pagina} di ${totale}`,
      alignment: 'center',
      fontSize: 7,
      margin: [0, 8, 0, 0],
    }),
    content,
  }
}

let stampante: ReturnType<typeof creaStampantePdf> | undefined

export function generaPdfRegistro(i: IngressoPdfRegistro): Promise<Buffer> {
  stampante ??= creaStampantePdf()
  return new Promise((resolve, reject) => {
    const pdf = stampante.createPdfKitDocument(definizioneRegistroArchivio(i))
    const pezzi: Buffer[] = []
    pdf.on('data', (p: Buffer) => pezzi.push(p))
    pdf.on('end', () => resolve(Buffer.concat(pezzi)))
    pdf.on('error', reject)
    pdf.end()
  })
}
