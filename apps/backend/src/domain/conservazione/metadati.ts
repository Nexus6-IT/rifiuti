import type { TipoDocumentoConservazione } from './codici'

export type ValoreMetadato = string | number | undefined | null
export type DatiMetadati = Readonly<Record<string, ValoreMetadato>>

/** Errore tipizzato: un metadato obbligatorio manca o e' vuoto. */
export class MetadatoMancanteError extends Error {
  readonly codice = 'METADATO_MANCANTE' as const
  constructor(readonly nome: string) {
    super(`Metadato obbligatorio mancante: ${nome}`)
    this.name = 'MetadatoMancanteError'
  }
}

/** Set minimo provvisorio, da confrontare con l'Allegato 5 AgID prima dell'accensione. */
export const METADATI_COMUNI_OBBLIGATORI = [
  'identificativo',
  'data_documento',
  'tipo_documentale',
  'titolare_partita_iva',
  'titolare_codice_fiscale',
  'impronta_sha256',
  'formato',
  'versione',
  'tempo_conservazione_anni',
  'classe_documentale',
] as const

export const METADATI_COMUNI_OPZIONALI = ['responsabile_nome', 'responsabile_ruolo'] as const

export const METADATI_PER_TIPO: Readonly<
  Record<
    TipoDocumentoConservazione,
    { obbligatori: readonly string[]; opzionali: readonly string[] }
  >
> = {
  REGISTRO: {
    obbligatori: [
      'unita_locale',
      'anno',
      'progressivo_da',
      'progressivo_a',
      'numero_registrazioni',
      'data_creazione',
      'digest_value',
      'transazione_validazione_id',
      'certificato_sha256',
    ],
    // il primo export della catena non ha precedente
    opzionali: ['esportazione_precedente_id'],
  },
  FIR: {
    obbligatori: [
      'numero_fir',
      'data_emissione',
      'produttore_id_fiscale',
      'trasportatore_id_fiscale',
      'destinatario_id_fiscale',
      'stato_ente',
      'ruolo_azienda',
    ],
    opzionali: [],
  },
  FATTURA: {
    obbligatori: [
      'numero',
      'data',
      'tipo_documento_td',
      'cedente_piva',
      'cessionario_piva',
      'canale',
    ],
    opzionali: [],
  },
}

/** Chiavi dell'esito SDI: obbligatorie solo se la fattura e' passata dallo SDI. */
const METADATI_FATTURA_SDI = ['nome_file_sdi', 'id_sdi', 'esito'] as const

function pieno(v: ValoreMetadato): string | undefined {
  if (v === undefined || v === null) return undefined
  const s = String(v).trim()
  return s === '' ? undefined : s
}

/**
 * Costruisce i metadati di un documento: chiavi fisse, ordinate, senza valori vuoti.
 * Lancia MetadatoMancanteError con il nome del primo metadato obbligatorio assente.
 */
export function costruisciMetadati(
  tipo: TipoDocumentoConservazione,
  dati: DatiMetadati
): Record<string, string> {
  const obbligatori: string[] = [
    ...METADATI_COMUNI_OBBLIGATORI,
    ...METADATI_PER_TIPO[tipo].obbligatori,
  ]
  const opzionali: string[] = [...METADATI_COMUNI_OPZIONALI, ...METADATI_PER_TIPO[tipo].opzionali]
  if (tipo === 'FATTURA') {
    const canale = pieno(dati['canale'])
    if (canale !== undefined && canale !== 'SDI' && canale !== 'ESTERNO') {
      throw new Error(`Canale della fattura non valido: ${canale}`)
    }
    if (canale === 'SDI') obbligatori.push(...METADATI_FATTURA_SDI)
    else opzionali.push(...METADATI_FATTURA_SDI)
  }
  const risultato: Record<string, string> = {}
  for (const nome of obbligatori) {
    const v = pieno(dati[nome])
    if (v === undefined) throw new MetadatoMancanteError(nome)
    risultato[nome] = v
  }
  for (const nome of opzionali) {
    const v = pieno(dati[nome])
    if (v !== undefined) risultato[nome] = v
  }
  return Object.fromEntries(
    Object.entries(risultato).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  )
}
