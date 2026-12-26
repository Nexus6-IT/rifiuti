import JSZip from 'jszip'
import { nomePulito } from './apri-file-fattura'

/**
 * Lettura in memoria di uno zip di fatture da fonte non fidata. Nulla viene scritto su disco e i
 * percorsi dell'archivio non si usano mai come percorsi: servono solo a contare le cartelle.
 */

export const LIMITI_ZIP = {
  dimensione: 50 * 1024 * 1024,
  file: 500,
  decompressoTotale: 100 * 1024 * 1024,
  perFile: 5 * 1024 * 1024,
} as const

/**
 * Tetto alle voci di ogni genere (cartelle, doppioni, metadati), contate sui byte PRIMA che JSZip
 * le carichi: in 50 MB ce ne stanno centinaia di migliaia. Largo rispetto a `file` perché uno zip
 * fatto su macOS ha cartelle e un `__MACOSX/._x` per ogni file.
 */
const VOCI_MASSIME = 2000
const INTESTAZIONE_CENTRALE = Buffer.from('PK\x01\x02', 'latin1')
const TROPPI_FILE = `zip con più di ${LIMITI_ZIP.file} file`

/** `contenuto` null = voce saltata con `motivo`. */
export interface VoceZip {
  nome: string
  contenuto: Buffer | null
  motivo: string | null
}

export type EsitoZip = { ok: true; voci: VoceZip[] } | { ok: false; motivo: string }

/** `internalStream` è API pubblica di JSZip, assente dai suoi tipi. */
interface FlussoJSZip {
  on(evento: 'data', funzione: (parte: Buffer) => void): FlussoJSZip
  on(evento: 'error' | 'end', funzione: () => void): FlussoJSZip
  resume(): FlussoJSZip
  pause(): FlussoJSZip
}

function troppeVoci(contenuto: Buffer): boolean {
  let voci = 0
  for (
    let i = contenuto.indexOf(INTESTAZIONE_CENTRALE);
    i !== -1;
    i = contenuto.indexOf(INTESTAZIONE_CENTRALE, i + 4)
  ) {
    if (++voci > VOCI_MASSIME) return true
  }
  return false
}

/** Nome originale spezzato in cartelle: `.`, `..` e segmenti vuoti non sono cartelle. */
function segmenti(voce: JSZip.JSZipObject): string[] {
  // JSZip risolve `..` nel nome che espone: quello dell'archivio è `unsafeOriginalName`.
  const originale = (voce as { unsafeOriginalName?: string }).unsafeOriginalName ?? voce.name
  return originale.split(/[/\\]/).filter(s => s !== '' && s !== '.' && s !== '..')
}

function motivoScarto(cartelle: string[], nome: string): string | null {
  if (cartelle[0] === '__MACOSX') return 'ignorato'
  if (/\.zip$/i.test(nome)) return 'zip annidato non ammesso'
  if (!/\.(xml|p7m)$/i.test(nome)) return 'ignorato'
  return cartelle.length > 1 ? 'cartella annidata oltre un livello' : null
}

/**
 * Decomprime una voce contando i byte veri (la dimensione dichiarata può mentire) e si ferma appena
 * supera `perFile`.
 */
function decomprimi(
  voce: JSZip.JSZipObject
): Promise<{ contenuto: Buffer | null; motivo: string | null; letti: number }> {
  return new Promise(resolve => {
    const parti: Buffer[] = []
    let letti = 0
    let chiuso = false
    const chiudi = (contenuto: Buffer | null, motivo: string | null): void => {
      if (chiuso) return
      chiuso = true
      parti.length = 0
      resolve({ contenuto, motivo, letti })
    }
    const flusso = (
      voce as unknown as { internalStream(tipo: 'nodebuffer'): FlussoJSZip }
    ).internalStream('nodebuffer')
    flusso
      .on('data', (parte: Buffer) => {
        if (chiuso) return
        letti = Math.min(letti + parte.length, LIMITI_ZIP.perFile + 1)
        if (letti <= LIMITI_ZIP.perFile) {
          parti.push(parte)
          return
        }
        flusso.pause()
        chiudi(null, 'file oltre 5 MB')
      })
      .on('error', () => chiudi(null, 'file non leggibile'))
      .on('end', () => chiudi(Buffer.concat(parti), null))
      .resume()
  })
}

export async function leggiZip(contenuto: Buffer): Promise<EsitoZip> {
  if (contenuto.length > LIMITI_ZIP.dimensione) return { ok: false, motivo: 'zip oltre 50 MB' }
  if (troppeVoci(contenuto)) return { ok: false, motivo: TROPPI_FILE }
  let file: JSZip.JSZipObject[]
  try {
    file = Object.values((await JSZip.loadAsync(contenuto)).files).filter(v => !v.dir)
  } catch {
    return { ok: false, motivo: 'zip non leggibile' }
  }
  if (file.filter(v => segmenti(v)[0] !== '__MACOSX').length > LIMITI_ZIP.file) {
    return { ok: false, motivo: TROPPI_FILE }
  }

  const voci: VoceZip[] = []
  let decompresso = 0
  // Una alla volta: il totale si controlla prima di aprire la successiva.
  for (const voce of file) {
    const parti = segmenti(voce)
    const nome = nomePulito(parti.at(-1) ?? '')
    const scarto = motivoScarto(parti.slice(0, -1), nome)
    if (scarto) {
      voci.push({ nome, contenuto: null, motivo: scarto })
      continue
    }
    const letto = await decomprimi(voce)
    decompresso += letto.letti
    if (decompresso > LIMITI_ZIP.decompressoTotale) {
      return { ok: false, motivo: 'zip oltre il limite di decompressione' }
    }
    voci.push({ nome, contenuto: letto.contenuto, motivo: letto.motivo })
  }
  return { ok: true, voci }
}
