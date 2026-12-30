import { DOMParser } from '@xmldom/xmldom'
import { Prisma } from '@prisma/client'
import type { IdentitaFiscaleXml } from '../../../domain/fatturazione/ricevute/identita-fiscale'

/**
 * Lettore delle FatturaPA ricevute (FPR12). I file arrivano da fonti non fidate: niente DTD né
 * entità, tetto di dimensione e di complessità prima del parse, fail-closed su ogni segnalazione
 * del parser. I motivi di rifiuto non riportano mai il contenuto della fattura.
 */

export const DIMENSIONE_MASSIMA_XML = 5 * 1024 * 1024
/**
 * Tetto ai nodi (`<` che non chiude un elemento): 5 MB di `<a/>` porterebbero il parser oltre
 * 1 GB di memoria. Una fattura vera al limite dei 5 MB resta ben sotto.
 */
const NODI_MASSIMI = 200_000
/** Tetto alle dichiarazioni di namespace: ripetute a ogni livello costano in modo quadratico. */
// Alto: alcuni programmi scrivono `xmlns=""` su ogni body di un lotto.
const NAMESPACE_MASSIMI = 2_000
const MOTIVI_MASSIMI = 50

export interface AllegatoLetto {
  indice: number
  nome: string
  formato: string | null
  descrizione: string | null
  dimensione: number
}

export interface BodyLetto {
  /** 0-based, ordine nel file. */
  indice: number
  tipoDocumento: string
  numero: string
  /** Data ISO aaaa-mm-gg. */
  data: string
  divisa: string
  /** Decimale con 2 cifre. */
  totale: string
  /** True se ImportoTotaleDocumento è assente. */
  totaleCalcolato: boolean
  causale: string[]
  righe: {
    numero: string
    descrizione: string
    quantita: string | null
    unitaMisura: string | null
    prezzoUnitario: string
    prezzoTotale: string
    aliquotaIva: string
    natura: string | null
  }[]
  riepiloghi: {
    aliquotaIva: string
    natura: string | null
    imponibile: string
    imposta: string
    esigibilita: string | null
  }[]
  pagamento: {
    condizioni: string | null
    dettagli: {
      modalita: string
      scadenza: string | null
      importo: string
      iban: string | null
    }[]
  } | null
  allegati: AllegatoLetto[]
}

export interface FatturaPaLetta {
  formato: 'FPR12'
  /** `denominazione`: Denominazione oppure Nome e Cognome. */
  cedente: IdentitaFiscaleXml & { denominazione: string }
  cessionario: IdentitaFiscaleXml
  bodies: BodyLetto[]
}

export type EsitoLetturaFatturaPa =
  | { ok: true; fattura: FatturaPaLetta }
  | { ok: false; motivi: string[] }

const rifiuto = (...motivi: string[]): { ok: false; motivi: string[] } => ({ ok: false, motivi })

function contaFinoA(testo: string, espressione: RegExp, tetto: number): boolean {
  let trovati = 0
  espressione.lastIndex = 0
  while (espressione.exec(testo) !== null) {
    if (++trovati > tetto) return true
  }
  return false
}

/** Nomi con cui il prologo può dichiarare l'encoding, per etichetta di `TextDecoder`. */
const ENCODING: Record<string, readonly string[]> = {
  'utf-8': ['utf-8', 'utf8', 'us-ascii'],
  // ISO-8859-1 si decodifica come windows-1252, che ne è il sovrainsieme usato in pratica.
  'windows-1252': [
    'windows-1252',
    'cp1252',
    'x-cp1252',
    'iso-8859-1',
    'iso8859-1',
    'iso_8859-1',
    'iso88591',
    'latin1',
    'latin-1',
    'l1',
    'cp819',
    'ibm819',
  ],
  'iso-8859-15': ['iso-8859-15', 'iso8859-15', 'iso_8859-15', 'iso885915', 'latin9', 'l9'],
}

/**
 * Caratteri windows-1252 dei byte 0x80-0x9F. Il `TextDecoder` di Node 20 li lascia caratteri di
 * controllo («€» sparisce): si rimappano qui. I cinque byte non assegnati restano com'erano.
 */
const WINDOWS_1252_ALTI =
  '\u20ac\u0081\u201a\u0192\u201e\u2026\u2020\u2021\u02c6\u2030\u0160\u2039\u0152\u008d\u017d\u008f' +
  '\u0090\u2018\u2019\u201c\u201d\u2022\u2013\u2014\u02dc\u2122\u0161\u203a\u0153\u009d\u017e\u0178'

/**
 * Testo secondo l'encoding del prologo; `null` se è un encoding non gestito. Byte non validi sono
 * un errore, non un `?` in archivio.
 */
function decodifica(xml: Buffer): string | null {
  const byte = xml.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf])) ? xml.subarray(3) : xml
  const prologo = byte.subarray(0, 200).toString('latin1')
  const dichiarato = /^<\?xml[^>]*?encoding\s*=\s*["']([^"']*)["']/.exec(prologo)?.[1]
  const nome = dichiarato?.toLowerCase() ?? 'utf-8'
  const etichetta = Object.keys(ENCODING).find(e => ENCODING[e].includes(nome))
  if (!etichetta) return null
  const testo = new TextDecoder(etichetta, { fatal: true }).decode(byte)
  return etichetta === 'windows-1252'
    ? testo.replace(/[\u0080-\u009f]/g, c => WINDOWS_1252_ALTI[c.charCodeAt(0) - 0x80])
    : testo
}

type Radice = { ok: true; radice: Element } | { ok: false; motivi: string[] }

/** Tetti, decodifica, rifiuto di DTD ed entità e parse fail-closed. */
function apri(xml: Buffer): Radice {
  if (xml.length > DIMENSIONE_MASSIMA_XML) return rifiuto('file oltre 5 MB')
  let testo: string | null
  try {
    testo = decodifica(xml)
  } catch {
    return rifiuto('XML non leggibile')
  }
  if (testo === null) return rifiuto('encoding non gestito')
  // Sul testo e PRIMA del parse (come per l'eREGI): XXE ed entità ricorsive.
  if (/<!\s*(DOCTYPE|ENTITY)/i.test(testo)) {
    return rifiuto('DOCTYPE o definizione di entità non ammessi')
  }
  if (
    contaFinoA(testo, /<(?!\/)/g, NODI_MASSIMI) ||
    contaFinoA(testo, /xmlns/g, NAMESPACE_MASSIMI)
  ) {
    return rifiuto('XML troppo complesso')
  }

  let problemi = 0
  let radice: unknown
  try {
    radice = new DOMParser({
      onError: () => {
        problemi++
      },
    }).parseFromString(testo, 'text/xml')?.documentElement
  } catch {
    return rifiuto('XML non leggibile')
  }
  if (problemi > 0 || !radice) return rifiuto('XML non leggibile')
  return { ok: true, radice: radice as Element }
}

// Navigazione per localName: i figli di FatturaPA non sono qualificati e la radice ha il prefisso
// che vuole chi l'ha prodotta.
function figli(nodo: Element | null, nome: string): Element[] {
  const trovati: Element[] = []
  for (let f = nodo?.firstChild ?? null; f; f = f.nextSibling) {
    if (f.nodeType === 1 && (f as Element).localName === nome) trovati.push(f as Element)
  }
  return trovati
}

function figlio(nodo: Element | null, ...percorso: string[]): Element | null {
  return percorso.reduce<Element | null>((n, nome) => figli(n, nome)[0] ?? null, nodo)
}

/**
 * Testo ripulito e troncato a `massimo` caratteri (code point, come li conta PostgreSQL): via i
 * caratteri di controllo (NUL compreso) e i surrogati isolati, che il database rifiuterebbe.
 */
function pulisci(valore: string, massimo: number): string {
  // eslint-disable-next-line no-control-regex
  const pulito = valore.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\p{Surrogate}]/gu, '')
  return Array.from(pulito.trim()).slice(0, massimo).join('').trim()
}

/** Testo del figlio indicato, o `null` se assente o vuoto. */
function testo(nodo: Element | null, percorso: string, massimo: number): string | null {
  const trovato = figlio(nodo, ...percorso.split('/'))
  return trovato ? pulisci(trovato.textContent ?? '', massimo) || null : null
}

function identita(anagrafici: Element | null): IdentitaFiscaleXml {
  return {
    idPaese: testo(anagrafici, 'IdFiscaleIVA/IdPaese', 2),
    idCodice: testo(anagrafici, 'IdFiscaleIVA/IdCodice', 28),
    codiceFiscale: testo(anagrafici, 'CodiceFiscale', 16),
  }
}

/** Importo come nell'XSD (con un limite largo sulle cifre), oppure `null`. */
function importo(valore: string | null): Prisma.Decimal | null {
  return valore !== null && /^-?\d{1,13}(\.\d{1,8})?$/.test(valore)
    ? new Prisma.Decimal(valore)
    : null
}

/**
 * Data `xs:date` esistente e non anteriore al 1970 (PostgreSQL non ha l'anno 0), senza l'eventuale
 * fuso; `null` se non valida.
 */
function dataIso(valore: string): string | null {
  const data = /^(\d{4}-\d{2}-\d{2})(Z|[+-]\d{2}:\d{2})?$/.exec(valore)?.[1]
  if (!data || data < '1970-01-01') return null
  const d = new Date(`${data}T00:00:00Z`)
  return !Number.isNaN(d.getTime()) && d.toISOString().startsWith(data) ? data : null
}

/** Byte di un allegato; `null` se non è base64. */
function decodificaAllegato(allegato: Element): Buffer | null {
  const base64 = (figlio(allegato, 'Attachment')?.textContent ?? '').replace(/\s+/g, '')
  return base64 && base64.length % 4 === 0 && /^[A-Za-z0-9+/]+={0,2}$/.test(base64)
    ? Buffer.from(base64, 'base64')
    : null
}

const nomeAllegato = (allegato: Element, indice: number): string =>
  testo(allegato, 'NomeAttachment', 200)?.replace(/[\t\r\n]+/g, ' ') ?? `allegato-${indice + 1}`

function leggiPagamento(body: Element): BodyLetto['pagamento'] {
  // DatiPagamento è ripetibile: i dettagli si uniscono, le condizioni sono quelle del primo.
  const pagamenti = figli(body, 'DatiPagamento')
  if (pagamenti.length === 0) return null
  return {
    condizioni: testo(pagamenti[0], 'CondizioniPagamento', 4),
    dettagli: pagamenti
      .flatMap(p => figli(p, 'DettaglioPagamento'))
      .map(d => ({
        modalita: testo(d, 'ModalitaPagamento', 4) ?? '',
        scadenza: testo(d, 'DataScadenzaPagamento', 10),
        importo: testo(d, 'ImportoPagamento', 30) ?? '',
        iban: testo(d, 'IBAN', 34),
      })),
  }
}

/** Un body; i campi minimi mancanti finiscono in `motivi` e il risultato è `null`. */
function leggiBody(body: Element, indice: number, motivi: string[]): BodyLetto | null {
  const nota = (motivo: string): void => {
    motivi.push(`body ${indice + 1}: ${motivo}`)
  }
  const generali = figlio(body, 'DatiGenerali', 'DatiGeneraliDocumento')

  const tipoDocumento = testo(generali, 'TipoDocumento', 10)
  if (!tipoDocumento) nota('tipo documento mancante')
  else if (!/^TD\d{2}$/.test(tipoDocumento)) nota('tipo documento non valido')

  const numero = testo(generali, 'Numero', 20)
  if (!numero) nota('numero mancante')

  const dataLetta = testo(generali, 'Data', 30)
  const data = dataLetta ? dataIso(dataLetta) : null
  if (!dataLetta) nota('data mancante')
  else if (!data) nota('data non valida')

  const divisa = testo(generali, 'Divisa', 10) ?? 'EUR'
  if (!/^[A-Z]{3}$/.test(divisa)) nota('divisa non valida')

  const riepiloghiXml = figli(figlio(body, 'DatiBeniServizi'), 'DatiRiepilogo')
  const dichiarato = testo(generali, 'ImportoTotaleDocumento', 30)
  const addendi =
    dichiarato !== null
      ? [importo(dichiarato)]
      : riepiloghiXml.flatMap(r => [
          importo(testo(r, 'ImponibileImporto', 30)),
          importo(testo(r, 'Imposta', 30)),
        ])
  // L'arrotondamento del documento non sta nei riepiloghi (quello dei riepiloghi e' gia' nell'imponibile).
  const arrotondamento = testo(generali, 'Arrotondamento', 30)
  if (dichiarato === null && addendi.length > 0 && arrotondamento !== null) {
    addendi.push(importo(arrotondamento))
  }
  let totale: Prisma.Decimal | null = null
  if (addendi.length === 0) {
    nota('totale mancante')
  } else {
    totale = addendi.reduce<Prisma.Decimal | null>(
      (somma, v) => (somma && v ? somma.plus(v) : null),
      new Prisma.Decimal(0)
    )
    // numeric(15,2): al massimo 13 cifre intere.
    if (!totale || totale.abs().gte('9999999999999.995')) {
      totale = null
      nota('totale non valido')
    }
  }

  if (!tipoDocumento || !numero || !data || !totale) return null
  return {
    indice,
    tipoDocumento,
    numero,
    data,
    divisa,
    totale: totale.toFixed(2),
    totaleCalcolato: dichiarato === null,
    causale: figli(generali, 'Causale')
      .map(c => pulisci(c.textContent ?? '', 200))
      .filter(Boolean),
    righe: figli(figlio(body, 'DatiBeniServizi'), 'DettaglioLinee').map(r => ({
      numero: testo(r, 'NumeroLinea', 10) ?? '',
      descrizione: testo(r, 'Descrizione', 1000) ?? '',
      quantita: testo(r, 'Quantita', 30),
      unitaMisura: testo(r, 'UnitaMisura', 10),
      prezzoUnitario: testo(r, 'PrezzoUnitario', 30) ?? '',
      prezzoTotale: testo(r, 'PrezzoTotale', 30) ?? '',
      aliquotaIva: testo(r, 'AliquotaIVA', 10) ?? '',
      natura: testo(r, 'Natura', 4),
    })),
    riepiloghi: riepiloghiXml.map(r => ({
      aliquotaIva: testo(r, 'AliquotaIVA', 10) ?? '',
      natura: testo(r, 'Natura', 4),
      imponibile: testo(r, 'ImponibileImporto', 30) ?? '',
      imposta: testo(r, 'Imposta', 30) ?? '',
      esigibilita: testo(r, 'EsigibilitaIVA', 1),
    })),
    pagamento: leggiPagamento(body),
    allegati: figli(body, 'Allegati').map((a, i) => ({
      indice: i,
      nome: nomeAllegato(a, i),
      formato: testo(a, 'FormatoAttachment', 10),
      descrizione: testo(a, 'DescrizioneAttachment', 100),
      dimensione: decodificaAllegato(a)?.length ?? 0,
    })),
  }
}

function leggi(radice: Element): EsitoLetturaFatturaPa {
  const header = figlio(radice, 'FatturaElettronicaHeader')
  const formato =
    radice.getAttribute('versione') ||
    testo(header, 'DatiTrasmissione/FormatoTrasmissione', 10) ||
    ''
  if (formato !== 'FPR12') {
    // Il valore viene dal file: nel motivo entra solo se ha la forma di un codice di formato.
    return rifiuto(
      /^[A-Z]{3}\d{2}$/.test(formato)
        ? `formato ${formato} non gestito (solo FPR12)`
        : 'formato non riconosciuto (solo FPR12)'
    )
  }
  if (radice.localName !== 'FatturaElettronica') return rifiuto('non è una FatturaPA')

  const motivi: string[] = []
  const anagraficiCedente = figlio(header, 'CedentePrestatore', 'DatiAnagrafici')
  const cedente = identita(anagraficiCedente)
  if (!(cedente.idPaese && cedente.idCodice) && !cedente.codiceFiscale) {
    motivi.push('cedente: identificativo fiscale mancante')
  }
  const anagrafica = figlio(anagraficiCedente, 'Anagrafica')
  const denominazione =
    testo(anagrafica, 'Denominazione', 200) ??
    pulisci(
      `${testo(anagrafica, 'Nome', 100) ?? ''} ${testo(anagrafica, 'Cognome', 100) ?? ''}`,
      200
    )
  if (!denominazione) motivi.push('cedente: denominazione mancante')

  const elementi = figli(radice, 'FatturaElettronicaBody')
  if (elementi.length === 0) motivi.push('nessun FatturaElettronicaBody')
  const bodies: BodyLetto[] = []
  elementi.forEach((elemento, indice) => {
    const body = leggiBody(elemento, indice, motivi)
    if (body) bodies.push(body)
  })
  // Un solo body difettoso scarta tutto il file: mai un lotto archiviato a metà.
  if (motivi.length > 0) return { ok: false, motivi: motivi.slice(0, MOTIVI_MASSIMI) }

  return {
    ok: true,
    fattura: {
      formato: 'FPR12',
      cedente: { ...cedente, denominazione },
      cessionario: identita(figlio(header, 'CessionarioCommittente', 'DatiAnagrafici')),
      bodies,
    },
  }
}

export function leggiFatturaPa(xml: Buffer): EsitoLetturaFatturaPa {
  const aperto = apri(xml)
  if (!aperto.ok) return aperto
  try {
    return leggi(aperto.radice)
  } catch {
    // Un annidamento patologico può esaurire lo stack in `textContent`.
    return rifiuto('XML non leggibile')
  }
}

/** Contenuto base64 decodificato dell'allegato `indice` del body `indiceBody`; null se assente. */
export function estraiAllegato(
  xml: Buffer,
  indiceBody: number,
  indice: number
): { nome: string; contenuto: Buffer } | null {
  const aperto = apri(xml)
  if (!aperto.ok) return null
  const body = figli(aperto.radice, 'FatturaElettronicaBody')[indiceBody]
  const allegato = body ? figli(body, 'Allegati')[indice] : undefined
  if (!allegato) return null
  const contenuto = decodificaAllegato(allegato)
  return contenuto ? { nome: nomeAllegato(allegato, indice), contenuto } : null
}
