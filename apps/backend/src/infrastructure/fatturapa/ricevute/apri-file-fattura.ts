import * as forge from 'node-forge'
import { DIMENSIONE_MASSIMA_XML } from './leggi-fattura-pa'

/**
 * Apertura dei file di fattura caricati o ricevuti: nessuna scrittura su disco, nessuna fiducia
 * nel nome o nel contenuto.
 */

export type FileApribile =
  | { ok: true; xml: Buffer; firmato: boolean }
  | { ok: false; motivo: string }

const LUNGHEZZA_MASSIMA_NOME = 255
/** Firme una dentro l'altra (`.p7m.p7m`) che si aprono. */
const BUSTE_MASSIME = 3
const MOTIVO_TROPPO_GRANDE = 'file oltre 5 MB'

/** `.xml` → così com'è; `.p7m` (DER o base64) → contenuto CAdES, catene NON verificate. */
export function apriFileFattura(nomeFile: string, contenuto: Buffer): FileApribile {
  const firmato = /\.p7m$/i.test(nomeFile)
  if (!firmato && !/\.xml$/i.test(nomeFile)) {
    return { ok: false, motivo: 'tipo di file non ammesso (solo .xml, .xml.p7m, .zip)' }
  }
  if (contenuto.length > DIMENSIONE_MASSIMA_XML) return { ok: false, motivo: MOTIVO_TROPPO_GRANDE }
  if (!firmato) return { ok: true, xml: contenuto, firmato: false }

  let xml: Buffer
  try {
    xml = apriBuste(contenuto[0] === 0x30 ? contenuto : daBase64(contenuto))
  } catch {
    // Anche l'esaurimento dello stack su un ASN.1 annidato senza fine arriva qui.
    return { ok: false, motivo: 'file firmato non leggibile' }
  }
  if (xml.length > DIMENSIONE_MASSIMA_XML) return { ok: false, motivo: MOTIVO_TROPPO_GRANDE }
  return { ok: true, xml, firmato: true }
}

/** Apre le buste finché il contenuto è ancora DER (inizia con `0x30`, un XML non può). */
function apriBuste(der: Buffer): Buffer {
  let contenuto = der
  for (let busta = 0; busta < BUSTE_MASSIME; busta++) {
    contenuto = estraiContenuto(contenuto)
    if (contenuto[0] !== 0x30) return contenuto
  }
  throw new Error('troppe buste una dentro l’altra')
}

/** p7m salvato come testo: base64 con o senza BOM, a capo e intestazioni PEM. */
function daBase64(contenuto: Buffer): Buffer {
  const testo = contenuto
    .toString('utf8')
    .replace(/-----(BEGIN|END)[A-Z0-9 ]*-----/g, '')
    .replace(/\s+/g, '') // `\s` comprende il BOM
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(testo)) throw new Error('non è base64')
  return Buffer.from(testo, 'base64')
}

/**
 * Contenuto attaccato di un SignedData. Si naviga l'ASN.1 di node-forge senza
 * `messageFromAsn1`, che interpreta anche i certificati e rifiuta quelli non RSA (le firme a
 * curva ellittica), di cui qui non serve nulla.
 */
function estraiContenuto(der: Buffer): Buffer {
  const radice = forge.asn1.fromDer(forge.util.createBuffer(der.toString('binary')), {
    strict: true,
    parseAllBytes: false,
    decodeBitStrings: false,
  } as unknown as boolean)

  const [tipo, esplicito] = sequenza(radice)
  if (oid(tipo) !== forge.pki.oids.signedData) throw new Error('non è un SignedData')
  const [, , incapsulato] = sequenza(sequenza(esplicito)[0])
  const [tipoContenuto, involucro] = sequenza(incapsulato)
  if (oid(tipoContenuto) !== forge.pki.oids.data) throw new Error('contenuto di altro tipo')

  const parti: Buffer[] = []
  raccogli(sequenza(involucro)[0], parti)
  const xml = Buffer.concat(parti)
  if (xml.length === 0) throw new Error('contenuto assente')
  return xml
}

function sequenza(nodo: forge.asn1.Asn1 | undefined): forge.asn1.Asn1[] {
  if (!nodo || !Array.isArray(nodo.value)) throw new Error('struttura inattesa')
  return nodo.value
}

function oid(nodo: forge.asn1.Asn1 | undefined): string {
  if (!nodo || typeof nodo.value !== 'string') throw new Error('OID atteso')
  return forge.asn1.derToOid(forge.util.createBuffer(nodo.value))
}

/** OCTET STRING semplice o spezzato (BER) in più OCTET STRING, anche annidati. */
function raccogli(nodo: forge.asn1.Asn1 | undefined, parti: Buffer[]): void {
  if (
    !nodo ||
    nodo.tagClass !== forge.asn1.Class.UNIVERSAL ||
    nodo.type !== forge.asn1.Type.OCTETSTRING
  ) {
    throw new Error('OCTET STRING atteso')
  }
  if (typeof nodo.value === 'string') parti.push(Buffer.from(nodo.value, 'binary'))
  else for (const figlio of nodo.value) raccogli(figlio, parti)
}

/** Estensione `.zip` E firma `PK\x03\x04`. */
export function eZip(nomeFile: string, contenuto: Buffer): boolean {
  return (
    /\.zip$/i.test(nomeFile) && contenuto.subarray(0, 4).equals(Buffer.from('PK\x03\x04', 'latin1'))
  )
}

/** Solo l'ultimo segmento del percorso, caratteri `[\w.\- ]`, al massimo 255. */
export function nomePulito(nome: string): string {
  const ultimo = nome.split(/[/\\]/).pop() ?? ''
  const pulito = ultimo.replace(/[^\w.\- ]/gu, '_')
  if (pulito === '' || pulito === '.' || pulito === '..') return 'file'
  if (pulito.length <= LUNGHEZZA_MASSIMA_NOME) return pulito
  // L'estensione decide come si apre il file: troncando va conservata.
  const estensione = /(\.xml)?\.[A-Za-z0-9]{1,5}$/i.exec(pulito)?.[0] ?? ''
  return pulito.slice(0, LUNGHEZZA_MASSIMA_NOME - estensione.length) + estensione
}
