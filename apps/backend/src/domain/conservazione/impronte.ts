import { createHash } from 'crypto'

export function sha256Hex(contenuto: Buffer | string): string {
  return createHash('sha256').update(contenuto).digest('hex')
}

export interface ImprontaDocumento {
  nomeFile: string
  sha256: string
}

export type DifferenzaImpronta =
  | { tipo: 'MANCANTE'; nomeFile: string }
  | { tipo: 'IN_PIU'; nomeFile: string }
  | { tipo: 'SHA_DIVERSO'; nomeFile: string; atteso: string; ricevuto: string }

export interface ConfrontoImpronte {
  corrisponde: boolean
  differenze: DifferenzaImpronta[]
}

/**
 * Confronta le impronte dell'indice (attese) con quelle lette dal rapporto.
 * Le differenze escono ordinate per nome file e tipo: risultato deterministico.
 */
export function confrontaImpronte(
  attese: readonly ImprontaDocumento[],
  rapporto: Readonly<Record<string, string>>
): ConfrontoImpronte {
  const differenze: DifferenzaImpronta[] = []
  const nomiAttesi = new Set<string>()
  for (const doc of attese) {
    nomiAttesi.add(doc.nomeFile)
    const ricevuto = rapporto[doc.nomeFile]
    if (ricevuto === undefined) {
      differenze.push({ tipo: 'MANCANTE', nomeFile: doc.nomeFile })
    } else if (ricevuto.toLowerCase() !== doc.sha256.toLowerCase()) {
      differenze.push({
        tipo: 'SHA_DIVERSO',
        nomeFile: doc.nomeFile,
        atteso: doc.sha256,
        ricevuto,
      })
    }
  }
  for (const nomeFile of Object.keys(rapporto)) {
    if (!nomiAttesi.has(nomeFile)) differenze.push({ tipo: 'IN_PIU', nomeFile })
  }
  differenze.sort(
    (a, b) => a.nomeFile.localeCompare(b.nomeFile, 'en') || a.tipo.localeCompare(b.tipo, 'en')
  )
  return { corrisponde: differenze.length === 0, differenze }
}
