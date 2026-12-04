/**
 * Solo per i test (I12a): `ADDEBITI` e `CONDIZIONI DI PAGAMENTO` sintetici da aggiungere allo staging
 * delle anagrafiche di prova. Nessun dato reale e nessun `.bak` disponibile: le colonne vengono da
 * `docs/schema-db-legacy.md` §6, le FORME dei valori sono PRESUNTE (prezzo it-IT con virgola, sconto e
 * provvigione a cascata `10+5`, `TIPOPROVV` 1/2, `C4` con `§`, `C1`/`C2` appunti): T0 le conferma sui dati
 * del cliente.
 *
 * Mappa usata dai test (`mappaAddebitiDiProva`): IVA `22`->`22`, `10`->`10`; condizioni `BB30`, `RB60`;
 * gruppo `SERVIZI`->001, `TRASPORTI`->002; categoria `10`->010; centro di ricavo `001`->001;
 * categoria statistica 1 `S1`->011.
 *
 * Casi (riga = posizione 1-based nella tabella):
 *   1  COD 1       valido, tutte le codifiche, sei listini diversi, appunti e nota (C4 con `§`)
 *   2  COD 00002   tipo F, provvigione sul lordo, CONTROP e ARTICMAG valorizzati (non importati)
 *   3  COD 3       tipo TS in TON, IVA vuota, prezzo con 7 decimali (arrotondato)
 *   4  COD AB      scarto CODICE_NON_VALIDO
 *   5  COD 4       scarto DESCRIZIONE_ASSENTE
 *   6  COD 5       scarto GRUPPO_ASSENTE
 *   7  COD 6       scarto PREZZO_NON_VALIDO
 *   8  COD 7       scarto CASCATA_NON_VALIDA
 *   9  COD 8       scarto TIPO_NON_AMMESSO
 *  10  COD 9       scarto TIPO_PROVVIGIONE_NON_VALIDO
 *  11  COD 10      scarto UNITA_MISURA_NON_VALIDA (UM vuota)
 *  12  COD 11      scarto UNITA_MISURA_NON_VALIDA (tipo TS con UM NR)
 *  13  COD 00001   scarto CODICE_DUPLICATO (dopo la riga 1: il COD `1` e `00001` sono lo stesso addebito)
 *  14  COD 12      scarto DESCRIZIONE_TROPPO_LUNGA
 */
import { scriviStagingAnagraficheProva } from './staging-anagrafiche-di-prova'
import type { StagingAnagraficheProva, TabellaStagingExtra } from './staging-anagrafiche-di-prova'

export const COL_ADDEBITI_PROVA = [
  'COD',
  'DES',
  'GRUPPO',
  'UM',
  'IVA',
  'PREZZO1',
  'SCONTO1',
  'PROVVAG1',
  'PREZZO2',
  'SCONTO2',
  'PROVVAG2',
  'PREZZO3',
  'SCONTO3',
  'PROVVAG3',
  'PREZZO4',
  'SCONTO4',
  'PROVVAG4',
  'PREZZO5',
  'SCONTO5',
  'PROVVAG5',
  'PREZZO6',
  'SCONTO6',
  'PROVVAG6',
  'TIPADD',
  'CATADD',
  'TIPOPROVV',
  'CONTROP',
  'CENTROCR',
  'CATSTAT1',
  'CATSTAT2',
  'ARTICMAG',
  'VARIANTE',
  'C1',
  'C2',
  'C3',
  'C4',
] as const

export const COL_CONDIZIONI_PROVA = ['COD', 'DES', 'MOD'] as const

export type CampiAddebitoProva = Partial<Record<(typeof COL_ADDEBITI_PROVA)[number], string>>

/** Riga di `ADDEBITI` con i soli campi indicati; tutto il resto vuoto. */
export function rigaAddebitoProva(campi: CampiAddebitoProva): (string | null)[] {
  return COL_ADDEBITI_PROVA.map(c => campi[c] ?? '')
}

const base: CampiAddebitoProva = {
  GRUPPO: 'SERVIZI',
  UM: 'KG',
  IVA: '22',
  TIPADD: 'V',
}

export const RIGHE_ADDEBITI_PROVA: readonly CampiAddebitoProva[] = [
  {
    ...base,
    COD: '1',
    DES: 'Ritiro rifiuti speciali',
    PREZZO1: '0,15',
    SCONTO1: '10+5',
    PROVVAG1: '2',
    PREZZO2: '1.234,5',
    SCONTO2: '10,50',
    PROVVAG2: '1+1',
    PREZZO3: '00012',
    PREZZO4: '0,000001',
    PREZZO5: '12345678,123456',
    PREZZO6: '0',
    CATADD: '10',
    CENTROCR: '001',
    CATSTAT1: 'S1',
    C1: 'primo appunto',
    C2: 'secondo appunto',
    C4: 'nota interna§resto',
  },
  {
    COD: '00002',
    DES: 'Trasporto',
    GRUPPO: 'TRASPORTI',
    UM: 'NR',
    IVA: '10',
    TIPADD: 'F',
    TIPOPROVV: '2',
    PREZZO1: '50',
    CONTROP: '4010',
    ARTICMAG: 'ART1',
    VARIANTE: 'V1',
  },
  {
    COD: '3',
    DES: 'Peso rifiuti speciali',
    GRUPPO: 'SERVIZI',
    UM: 'TON',
    IVA: '',
    TIPADD: 'TS',
    PREZZO1: '0,1234565',
  },
  { ...base, COD: 'AB', DES: 'Codice non numerico' },
  { ...base, COD: '4', DES: '' },
  { ...base, COD: '5', DES: 'Senza gruppo', GRUPPO: '' },
  { ...base, COD: '6', DES: 'Prezzo ambiguo', PREZZO3: '12.5' },
  { ...base, COD: '7', DES: 'Sconto fuori scala', SCONTO2: '150' },
  { ...base, COD: '8', DES: 'Tipo sconosciuto', TIPADD: 'ZZ' },
  { ...base, COD: '9', DES: 'Provvigione sconosciuta', TIPOPROVV: '3' },
  { ...base, COD: '10', DES: 'Senza unita', UM: '' },
  { ...base, COD: '11', DES: 'Peso in numero', TIPADD: 'TS', UM: 'NR' },
  { ...base, COD: '00001', DES: 'Duplicato del primo' },
  { ...base, COD: '12', DES: 'x'.repeat(46) },
]

export const RIGHE_CONDIZIONI_PROVA: readonly (string | null)[][] = [
  ['BB30', 'Bonifico 30 giorni', 'BB'],
  ['RB60', 'Ricevuta bancaria 60 giorni', 'RB'],
]

/** Mappa di import con la sezione `addebiti` coerente con le righe di prova. */
export function sezioneAddebitiDiProva(): Record<string, unknown> {
  return {
    codiciIva: [
      { legacy: '22', codice: '22' },
      { legacy: '10', codice: '10' },
    ],
    condizioniPagamento: [
      { legacy: 'BB30', codice: 'BB30' },
      { legacy: 'RB60', codice: 'RB60' },
    ],
    codifiche: [
      { genere: 'GRUPPO', legacy: 'SERVIZI', codice: '1' },
      { genere: 'GRUPPO', legacy: 'TRASPORTI', codice: '2' },
      { genere: 'CATEGORIA', legacy: '10', codice: '10' },
      { genere: 'CENTRO_RICAVO', legacy: '001', codice: '1' },
      { genere: 'CATEGORIA_STATISTICA_1', legacy: 'S1', codice: '11' },
    ],
  }
}

export async function scriviStagingAddebitiProva(
  radice: string,
  seme: number,
  opzioni: {
    righe?: readonly CampiAddebitoProva[]
    condizioni?: readonly (string | null)[][]
    senzaCondizioni?: boolean
  } = {}
): Promise<StagingAnagraficheProva> {
  const tabelle: TabellaStagingExtra[] = [
    {
      nome: 'ADDEBITI',
      colonne: COL_ADDEBITI_PROVA,
      righe: (opzioni.righe ?? RIGHE_ADDEBITI_PROVA).map(rigaAddebitoProva),
    },
  ]
  if (opzioni.senzaCondizioni !== true) {
    tabelle.push({
      nome: 'CONDIZIONI DI PAGAMENTO',
      colonne: COL_CONDIZIONI_PROVA,
      righe: [...(opzioni.condizioni ?? RIGHE_CONDIZIONI_PROVA)],
    })
  }
  return await scriviStagingAnagraficheProva(radice, seme, {
    senzaMovimenti: true,
    tabelleExtra: tabelle,
  })
}
