import type { TipoDocumentoConservazione } from './codici'

/** Identità della sorgente da conservare, per tipo. */
export type SorgenteConservazione =
  | { tipo: 'REGISTRO'; esportazioneId: string }
  | { tipo: 'FIR'; formularioId: string }
  | { tipo: 'FATTURA'; documentoId: string }

/**
 * Chiave naturale del pacchetto: identifica la sorgente, non la versione.
 * Il prefisso di tipo impedisce collisioni fra formati diversi.
 */
export function chiaveNaturale(
  tipo: TipoDocumentoConservazione,
  sorgente: SorgenteConservazione
): string {
  if (sorgente.tipo !== tipo) {
    throw new Error(`Sorgente di tipo ${sorgente.tipo} incoerente con il tipo ${tipo}`)
  }
  switch (sorgente.tipo) {
    case 'REGISTRO':
      return `REGISTRO:esportazione:${vincola(sorgente.esportazioneId)}`
    case 'FIR':
      return `FIR:formulario:${vincola(sorgente.formularioId)}`
    case 'FATTURA':
      return `FATTURA:documento:${vincola(sorgente.documentoId)}`
  }
}

function vincola(id: string): string {
  if (!id || id.trim() !== id || /\s/.test(id)) {
    throw new Error('Identificativo della sorgente non valido')
  }
  return id
}
