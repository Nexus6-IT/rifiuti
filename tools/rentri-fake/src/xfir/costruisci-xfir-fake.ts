import JSZip from 'jszip'
import forge from 'node-forge'

/**
 * Costruisce l'xFIR che la fake restituisce per `GET /{numero_fir}/xfir`: un container ASiC-E con UN documento XML
 * del formulario (numero, stato, versione) e UNA firma XAdES detached che lo copre, in modo che passi il validatore
 * della fake stessa (`validaAsicE`). Lo stato e la versione sono nel documento: a ogni firma l'xFIR cambia, come
 * quello vero (l'hash e' diverso).
 *
 * La firma e' RSA di prova con un certificato autofirmato generato una volta per processo: la fake non ha un'ancora
 * di fiducia per i firmatari xFIR (FEDELTA.md N2), quindi «valido» vale «internamente coerente».
 */
export interface DatiXfirFake {
  numeroFir: string
  stato: string
  versione: number | null | undefined
  /** Se presente, l'xFIR e' dichiarato filtrato per questo destinatario (parziale). */
  identificativoDestinatario?: string
}

interface MaterialeFirma {
  chiavePrivata: forge.pki.rsa.PrivateKey
  certificatoBase64: string
}

let materiale: MaterialeFirma | null = null

function materialeDiFirma(): MaterialeFirma {
  if (materiale) return materiale
  // 1024 bit: la generazione RSA di node-forge e' pura JS e sincrona; qui si fa una volta sola.
  const coppia = forge.pki.rsa.generateKeyPair(1024)
  const certificato = forge.pki.createCertificate()
  certificato.publicKey = coppia.publicKey
  certificato.serialNumber = '01'
  certificato.validity.notBefore = new Date(Date.now() - 86_400_000)
  certificato.validity.notAfter = new Date(Date.now() + 365 * 86_400_000)
  const attributi = [{ name: 'commonName', value: 'ente-xfir-fake' }]
  certificato.setSubject(attributi)
  certificato.setIssuer(attributi)
  certificato.sign(coppia.privateKey, forge.md.sha256.create())
  materiale = {
    chiavePrivata: coppia.privateKey,
    certificatoBase64: forge.util.encode64(
      forge.asn1.toDer(forge.pki.certificateToAsn1(certificato)).getBytes()
    ),
  }
  return materiale
}

function esc(valore: string): string {
  return valore
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

export async function costruisciXfirFake(dati: DatiXfirFake): Promise<Buffer> {
  const nomeXml = 'formulario.xml'
  const filtro = dati.identificativoDestinatario
    ? ` filtro_destinatario="${esc(dati.identificativoDestinatario)}"`
    : ''
  const xml =
    '<?xml version="1.0" encoding="UTF-8"?>' +
    `<formulario numero_fir="${esc(dati.numeroFir)}" stato="${esc(dati.stato)}" versione="${dati.versione ?? 0}"${filtro}/>`

  const { chiavePrivata, certificatoBase64 } = materialeDiFirma()
  const digest = forge.util.encode64(
    forge.md.sha256.create().update(xml, 'utf8').digest().getBytes()
  )
  const signedInfo = `<ds:SignedInfo><ds:Reference URI="${nomeXml}"><ds:DigestValue>${digest}</ds:DigestValue></ds:Reference></ds:SignedInfo>`
  const md = forge.md.sha256.create()
  md.update(signedInfo, 'utf8')
  const signatureValue = forge.util.encode64(chiavePrivata.sign(md))
  const firma =
    '<?xml version="1.0" encoding="UTF-8"?>' +
    '<asic:XAdESSignatures xmlns:asic="http://uri.etsi.org/02918/v1.2.1#" xmlns:ds="http://www.w3.org/2000/09/xmldsig#">' +
    `<ds:Signature>${signedInfo}<ds:SignatureValue>${signatureValue}</ds:SignatureValue>` +
    `<ds:KeyInfo><ds:X509Certificate>${certificatoBase64}</ds:X509Certificate></ds:KeyInfo></ds:Signature>` +
    '</asic:XAdESSignatures>'

  // Data fissa: a stato invariato i byte dello ZIP sono identici (la firma RSA PKCS#1 v1.5 e' deterministica), come
  // per un xFIR vero che cambia solo con una nuova firma. Serve alla deduplicazione sull'hash.
  const date = new Date('2026-01-01T00:00:00Z')
  const zip = new JSZip()
  zip.file('mimetype', 'application/vnd.etsi.asic-e+zip', { compression: 'STORE', date })
  zip.file(nomeXml, xml, { date })
  zip.file('META-INF/signatures001.xml', firma, { date, createFolders: false })
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' })
}
