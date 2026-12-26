import * as forge from 'node-forge'
import { apriFileFattura, eZip, nomePulito } from './apri-file-fattura'

const XML = Buffer.from('<?xml version="1.0"?><a>città</a>', 'utf8')
const { asn1, util } = forge

let chiavi: forge.pki.rsa.KeyPair
let certificato: forge.pki.Certificate

beforeAll(() => {
  chiavi = forge.pki.rsa.generateKeyPair(1024)
  certificato = forge.pki.createCertificate()
  certificato.publicKey = chiavi.publicKey
  certificato.serialNumber = '01'
  certificato.validity.notBefore = new Date('2026-01-01T00:00:00Z')
  certificato.validity.notAfter = new Date('2030-01-01T00:00:00Z')
  const nome = [{ name: 'commonName', value: 'Firmatario di prova' }]
  certificato.setSubject(nome)
  certificato.setIssuer(nome)
  certificato.sign(chiavi.privateKey, forge.md.sha256.create())
})

/** Busta CAdES con contenuto attaccato, in DER. */
function firma(contenuto: Buffer): Buffer {
  const busta = forge.pkcs7.createSignedData()
  busta.content = util.createBuffer(contenuto.toString('binary'))
  busta.addCertificate(certificato)
  busta.addSigner({
    key: chiavi.privateKey,
    certificate: certificato,
    digestAlgorithm: forge.pki.oids.sha256,
    authenticatedAttributes: [],
  })
  busta.sign()
  return Buffer.from(asn1.toDer(busta.toAsn1()).getBytes(), 'binary')
}

/** SignedData scritto a mano: contenuto spezzato in due OCTET STRING e un certificato illeggibile. */
function bustaSpezzata(parti: string[]): Buffer {
  const U = asn1.Class.UNIVERSAL
  const C = asn1.Class.CONTEXT_SPECIFIC
  const seq = (v: forge.asn1.Asn1[]) => asn1.create(U, asn1.Type.SEQUENCE, true, v)
  const set = (v: forge.asn1.Asn1[]) => asn1.create(U, asn1.Type.SET, true, v)
  const oid = (v: string) => asn1.create(U, asn1.Type.OID, false, asn1.oidToDer(v).getBytes())
  const ottetti = (v: string) => asn1.create(U, asn1.Type.OCTETSTRING, false, v)
  const dati = seq([
    oid(forge.pki.oids.data),
    asn1.create(C, 0, true, [asn1.create(U, asn1.Type.OCTETSTRING, true, parti.map(ottetti))]),
  ])
  const firmato = seq([
    asn1.create(U, asn1.Type.INTEGER, false, asn1.integerToDer(1).getBytes()),
    set([]),
    dati,
    asn1.create(C, 0, true, [seq([])]),
    set([]),
  ])
  const radice = seq([oid(forge.pki.oids.signedData), asn1.create(C, 0, true, [firmato])])
  return Buffer.from(asn1.toDer(radice).getBytes(), 'binary')
}

const aCapo = (testo: string): string => testo.replace(/.{64}/g, '$&\r\n')
const NON_LEGGIBILE = { ok: false, motivo: 'file firmato non leggibile' }

describe('apriFileFattura', () => {
  it('un .xml passa così com’è', () => {
    expect(apriFileFattura('IT01_00001.XML', XML)).toEqual({ ok: true, xml: XML, firmato: false })
  })

  it('estrae il contenuto di un p7m DER', () => {
    expect(apriFileFattura('IT01_00001.xml.p7m', firma(XML))).toEqual({
      ok: true,
      xml: XML,
      firmato: true,
    })
  })

  it.each([
    ['con a capo ogni 64 caratteri', (b: string) => aCapo(b)],
    ['con BOM', (b: string) => `\ufeff${b}`],
    ['in formato PEM', (b: string) => `-----BEGIN PKCS7-----\n${aCapo(b)}\n-----END PKCS7-----\n`],
  ])('estrae il contenuto di un p7m base64 %s', (_caso, forma) => {
    const file = Buffer.from(forma(firma(XML).toString('base64')), 'utf8')
    expect(apriFileFattura('a.xml.p7m', file)).toEqual({ ok: true, xml: XML, firmato: true })
  })

  it('ricompone il contenuto spezzato e non legge i certificati', () => {
    const file = bustaSpezzata(['<a>uno', ' due</a>'])
    expect(apriFileFattura('a.xml.p7m', file)).toEqual({
      ok: true,
      xml: Buffer.from('<a>uno due</a>'),
      firmato: true,
    })
  })

  /** `XML` dentro `livelli` buste una nell'altra. */
  const annidata = (livelli: number): Buffer =>
    Array.from({ length: livelli }).reduce<Buffer>(contenuto => firma(contenuto), XML)

  it.each([2, 3])('apre %i buste una dentro l’altra', livelli => {
    expect(apriFileFattura('a.xml.p7m.p7m', annidata(livelli))).toEqual({
      ok: true,
      xml: XML,
      firmato: true,
    })
  })

  it('rifiuta più di 3 buste una dentro l’altra', () => {
    expect(apriFileFattura('a.xml.p7m', annidata(4))).toEqual(NON_LEGGIBILE)
  })

  it.each([
    ['byte casuali', Buffer.from(Array.from({ length: 512 }, (_, i) => (i * 131 + 7) % 256))],
    ['vuoto', Buffer.alloc(0)],
    ['SEQUENCE troncata', Buffer.from([0x30, 0x82, 0xff, 0xff, 0x06])],
    ['DER che non è una busta', Buffer.from([0x30, 0x03, 0x02, 0x01, 0x01])],
    ['annidamento senza fine', Buffer.from('3080'.repeat(100_000), 'hex')],
    ['busta senza contenuto', bustaSpezzata([])],
  ])('rifiuta un p7m non leggibile (%s)', (_caso, file) => {
    expect(apriFileFattura('a.xml.p7m', file)).toEqual(NON_LEGGIBILE)
  })

  it('rifiuta un tipo di file non ammesso', () => {
    expect(apriFileFattura('fattura.pdf', Buffer.from('%PDF'))).toEqual({
      ok: false,
      motivo: 'tipo di file non ammesso (solo .xml, .xml.p7m, .zip)',
    })
  })

  it('rifiuta un .xml o un p7m oltre 5 MB', () => {
    const oltre = { ok: false, motivo: 'file oltre 5 MB' }
    const grande = Buffer.alloc(5 * 1024 * 1024 + 1, 0x20)
    expect(apriFileFattura('a.xml', grande)).toEqual(oltre)
    expect(apriFileFattura('a.xml.p7m', firma(grande))).toEqual(oltre)
  })
})

describe('eZip', () => {
  const magic = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x00])

  it('richiede sia l’estensione sia la firma del formato', () => {
    expect(eZip('fatture.ZIP', magic)).toBe(true)
    expect(eZip('fatture.xml', magic)).toBe(false)
    expect(eZip('fatture.zip', XML)).toBe(false)
  })
})

describe('nomePulito', () => {
  it.each([
    ['../../etc/passwd.xml', 'passwd.xml'],
    ['C:\\Temp\\IT01_1.xml.p7m', 'IT01_1.xml.p7m'],
    ['ddt "finale"\r\n;.pdf', 'ddt _finale____.pdf'],
    ['società\u202e.xml', 'societ__.xml'],
    ['..', 'file'],
    ['cartella/', 'file'],
  ])('%j diventa %j', (nome, atteso) => {
    expect(nomePulito(nome)).toBe(atteso)
  })

  it('tronca a 255 caratteri senza perdere l’estensione', () => {
    const pulito = nomePulito(`${'a'.repeat(300)}.xml.p7m`)
    expect(pulito).toHaveLength(255)
    expect(pulito.endsWith('.xml.p7m')).toBe(true)
  })
})
