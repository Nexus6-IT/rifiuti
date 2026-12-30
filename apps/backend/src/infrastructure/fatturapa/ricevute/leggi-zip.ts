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
 * Tetto alle voci di ogni genere (cartelle, metadati), contate nella directory centrale PRIMA che
 * JSZip le carichi: in 50 MB ce ne stanno centinaia di migliaia. Largo rispetto a `file` perché lo
 * scarico massivo dell'Agenzia delle Entrate ha un file di metadati per fattura e uno zip fatto su
 * macOS ha cartelle e un `__MACOSX/._x` per ogni file: sono voci ignorate, che non contano in `file`.
 * 500 fatture coi metadati ricompresse su macOS sono circa 2.000 voci, cartelle comprese in più.
 */
const VOCI_MASSIME = 3000
const FINE_DIRECTORY = Buffer.from('PK\x05\x06', 'latin1')
/** Rimando alla fine ZIP64: se c'è, sta nei 20 byte prima della fine della directory. */
const RIMANDO_ZIP64 = 0x07064b50
const VOCE_CENTRALE = 0x02014b50
const TROPPI_FILE = `zip con più di ${LIMITI_ZIP.file} file`
const TROPPE_VOCI = `zip con troppi elementi (più di ${VOCI_MASSIME} fra file e cartelle)`
const NON_LEGGIBILE = 'zip non leggibile'
const FORMATO_ZIP64 = 'zip in formato ZIP64, non ammesso: ricrealo come zip normale o carica i file'
const DANNEGGIATO = 'file danneggiato nello zip'

/** `contenuto` null = voce saltata con `motivo`. */
export interface VoceZip {
  nome: string
  contenuto: Buffer | null
  motivo: string | null
}

/**
 * `ignorati` = file che non sono fatture (metadati, altre estensioni): non compaiono in `voci`.
 * `nomiIgnorati` = i loro nomi, tranne quelli dei metadati, che accompagnano ogni fattura.
 */
export type EsitoZip =
  | { ok: true; voci: VoceZip[]; ignorati: number; nomiIgnorati: string[] }
  | { ok: false; motivo: string }

/** `internalStream` è API pubblica di JSZip, assente dai suoi tipi. */
interface FlussoJSZip {
  on(evento: 'data', funzione: (parte: Buffer) => void): FlussoJSZip
  on(evento: 'error' | 'end', funzione: () => void): FlussoJSZip
  resume(): FlussoJSZip
  pause(): FlussoJSZip
}

/** CRC-32 degli zip, a tabella: `zlib.crc32` manca nelle prime versioni di Node 20. */
const TABELLA_CRC = Uint32Array.from({ length: 256 }, (_, n) => {
  let c = n
  for (let i = 0; i < 8; i++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
  return c
})

function aggiornaCrc(crc: number, parte: Buffer): number {
  let c = ~crc
  for (const byte of parte) c = TABELLA_CRC[(c ^ byte) & 0xff] ^ (c >>> 8)
  return ~c >>> 0
}

/**
 * CRC-32 dichiarato nella directory centrale. JSZip lo legge ma lo verifica solo con `checkCRC32`,
 * che al caricamento decomprime tutto l'archivio senza limiti.
 */
const crcDichiarato = (voce: JSZip.JSZipObject): number =>
  (voce as unknown as { _data: { crc32: number } })._data.crc32 >>> 0

/**
 * Voci della directory centrale, percorsa record per record; `null` se la struttura non torna o non
 * corrisponde a quanto dichiara la sua fine. Si ferma appena supera `VOCI_MASSIME`. ZIP64
 * non è ammesso: JSZip leggerebbe un'altra directory, e sotto i 50 MB non serve.
 */
function contaVoci(zip: Buffer): number | 'ZIP64' | null {
  const fine = zip.lastIndexOf(FINE_DIRECTORY)
  if (fine < 0 || fine + 22 > zip.length) return null
  // Dischi (+4, +6), voci (+8, +10), dimensione (+12) e posizione (+16) della directory.
  if (
    [4, 6, 8, 10].some(i => zip.readUInt16LE(fine + i) === 0xffff) ||
    [12, 16].some(i => zip.readUInt32LE(fine + i) === 0xffffffff) ||
    (fine >= 20 && zip.readUInt32LE(fine - 20) === RIMANDO_ZIP64)
  ) {
    return 'ZIP64'
  }

  let posizione = fine - zip.readUInt32LE(fine + 12)
  if (posizione < 0) return null
  let voci = 0
  while (posizione < fine) {
    if (posizione + 46 > fine || zip.readUInt32LE(posizione) !== VOCE_CENTRALE) return null
    // Intestazione fissa, poi nome, campi extra e commento.
    posizione += [28, 30, 32].reduce((n, i) => n + zip.readUInt16LE(posizione + i), 46)
    if (++voci > VOCI_MASSIME) return voci
  }
  return posizione === fine && voci === zip.readUInt16LE(fine + 10) ? voci : null
}

/** Nome originale spezzato in cartelle: `.`, `..` e segmenti vuoti non sono cartelle. */
function segmenti(voce: JSZip.JSZipObject): string[] {
  // JSZip risolve `..` nel nome che espone: quello dell'archivio è `unsafeOriginalName`.
  const originale = (voce as { unsafeOriginalName?: string }).unsafeOriginalName ?? voce.name
  return originale.split(/[/\\]/).filter(s => s !== '' && s !== '.' && s !== '..')
}

/** File di metadati che l'Agenzia delle Entrate mette accanto a ogni fattura scaricata. */
export const eFileMetadati = (nome: string): boolean => /_metadato\.xml$/i.test(nome)

/** Metadati di macOS o dell'Agenzia delle Entrate. */
const eMetadato = (cartelle: string[], nome: string): boolean =>
  cartelle[0] === '__MACOSX' || eFileMetadati(nome)

/** Non è una fattura: metadati o un'altra estensione. */
function daIgnorare(cartelle: string[], nome: string): boolean {
  if (eMetadato(cartelle, nome)) return true
  return !/\.(xml|p7m|zip)$/i.test(nome)
}

function motivoScarto(cartelle: string[], nome: string): string | null {
  if (/\.zip$/i.test(nome)) return 'zip annidato non ammesso'
  return cartelle.length > 1 ? 'cartella annidata oltre un livello' : null
}

/**
 * Decomprime una voce contando i byte veri (la dimensione dichiarata può mentire) e si ferma appena
 * supera `perFile`. Il contenuto deve tornare col CRC dichiarato.
 */
function decomprimi(
  voce: JSZip.JSZipObject
): Promise<{ contenuto: Buffer | null; motivo: string | null; letti: number }> {
  return new Promise(resolve => {
    const parti: Buffer[] = []
    let letti = 0
    let crc = 0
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
          crc = aggiornaCrc(crc, parte)
          return
        }
        flusso.pause()
        chiudi(null, 'file oltre 5 MB')
      })
      .on('error', () => chiudi(null, 'file non leggibile'))
      .on('end', () =>
        crc === crcDichiarato(voce) ? chiudi(Buffer.concat(parti), null) : chiudi(null, DANNEGGIATO)
      )
      .resume()
  })
}

export async function leggiZip(contenuto: Buffer): Promise<EsitoZip> {
  if (contenuto.length > LIMITI_ZIP.dimensione) return { ok: false, motivo: 'zip oltre 50 MB' }
  const dichiarate = contaVoci(contenuto)
  if (dichiarate === 'ZIP64') return { ok: false, motivo: FORMATO_ZIP64 }
  if (dichiarate === null) return { ok: false, motivo: NON_LEGGIBILE }
  if (dichiarate > VOCI_MASSIME) return { ok: false, motivo: TROPPE_VOCI }
  let caricate: JSZip.JSZipObject[]
  try {
    caricate = Object.values((await JSZip.loadAsync(contenuto)).files)
  } catch {
    return { ok: false, motivo: NON_LEGGIBILE }
  }
  // JSZip tiene una sola voce per nome (dopo aver risolto `..`): le altre sparirebbero in silenzio.
  if (caricate.length !== dichiarate) {
    return { ok: false, motivo: 'zip con più file dallo stesso nome' }
  }
  const file = caricate
    .filter(v => !v.dir)
    .map(voce => {
      const parti = segmenti(voce)
      return { voce, cartelle: parti.slice(0, -1), nome: nomePulito(parti.at(-1) ?? '') }
    })
  const fatture = file.filter(f => !daIgnorare(f.cartelle, f.nome))
  if (fatture.length > LIMITI_ZIP.file) return { ok: false, motivo: TROPPI_FILE }

  const voci: VoceZip[] = []
  let decompresso = 0
  // Una alla volta: il totale si controlla prima di aprire la successiva.
  for (const { voce, cartelle, nome } of fatture) {
    const scarto = motivoScarto(cartelle, nome)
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
  const nomiIgnorati = file
    .filter(f => daIgnorare(f.cartelle, f.nome) && !eMetadato(f.cartelle, f.nome))
    .map(f => f.nome)
  return { ok: true, voci, ignorati: file.length - fatture.length, nomiIgnorati }
}
