/**
 * Solo per i test (I11): staging sintetico di un anno d'archivio. Riusa le anagrafiche (CLIFOR per i
 * nomi delle controparti), i MOVIMENTI e le GIACENZE RIFIUTI dell'I6, i FORMULARI dell'I5 e aggiunge
 * `RENregistrazioni`, `MUDAZ` e `MUDTERZI`. Nessun dato reale; nessun `.bak` disponibile: le colonne di
 * `RENregistrazioni` e dei MUD sono quelle documentate (`docs/rentri` e `docs/mud.md` §3), le forme dei
 * valori (data `AAAAMMGG`) sono PRESUNTE e da riverificare sul primo archivio vero.
 *
 * Casi (anno 2026; mappa di prova): vedi `staging-giacenze-di-prova` (movimenti 1-8) e
 * `staging-fir-di-prova` (FIR 1-16). In piu':
 *   RENregistrazioni: REG1|12 (movimento 1, inviata a RENTRI), REG1|14 (movimento 4), una riga con
 *                     chiave doppia e una con protocollo vuoto
 *   MUDAZ:    SA1 `1` e RT `2` (scheda figlia); MUDTERZI: SA1 `1`
 */
import {
  scriviStagingAnagraficheProva,
  StagingAnagraficheProva,
} from './staging-anagrafiche-di-prova'
import { CASI_FIR, COL_FORMULARI, rigaFormulari, CasoFir } from './staging-fir-di-prova'
import {
  CASI_MOVIMENTI_GIACENZE,
  CasoMovimentoGiacenze,
  COL_GIACENZE_RIFIUTI,
  COL_MOVIMENTI_GIACENZE,
  RIGHE_GIACENZE_RIFIUTI_PROVA,
  rigaMovimentoGiacenze,
} from './staging-giacenze-di-prova'

type Riga = (string | null)[]

export const COL_REN_REGISTRAZIONI = [
  'CODMOVIMENTO',
  'ANNOMOVIMENTO',
  'REGISTRO',
  'PROTOCOLLO',
  'DATAREGISTRAZIONE',
  'CAUSALERENTRI',
  'XSEINVIATO',
  'IDRENTRI',
  'Cer',
  'QuantitaRifiuto',
  'NumeroFIR',
  'RagSocProd',
] as const

export const COL_MUD_PROVA = [
  'COD',
  'MUD',
  'PADRE',
  'TIPO',
  'IDU',
  'VER',
  'TAB',
  'M1',
  'M2',
] as const

export const RIGHE_REN_PROVA: readonly Riga[] = [
  [
    '1',
    '2026',
    'REG1',
    '12',
    '20260310',
    'C1',
    'X',
    'ID-RENTRI-0001',
    '150101',
    '1000,000',
    '',
    'PRODUTTORE UNO SRL',
  ],
  [
    '4',
    '2026',
    'REG1',
    '14',
    '20260312',
    'C1',
    '',
    '',
    '130205*',
    '100,000',
    '',
    'PRODUTTORE UNO SRL',
  ],
  // chiave doppia (REGISTRO+PROTOCOLLO): la seconda non si archivia, si segnala
  ['9', '2026', 'REG1', '14', '20260313', 'C1', '', '', '130205*', '5,000', '', ''],
  // protocollo vuoto: nessuna chiave
  ['10', '2026', 'REG1', '', '20260314', 'C1', '', '', '150101', '5,000', '', ''],
]

export const RIGHE_MUDAZ_PROVA: readonly Riga[] = [
  ['1', '1', '', 'SA1', 'U1', '26', 'testo scheda', 'ANAGRAFICA SINTETICA', ''],
  ['2', '1', '1', 'RT', 'U1', '26', '', '15 01 01', '720'],
]
export const RIGHE_MUDTERZI_PROVA: readonly Riga[] = [
  ['1', '1', '', 'SA1', 'U1', '26', '', 'TERZO SINTETICO', ''],
]

export interface OpzioniStagingArchivio {
  readonly movimenti?: readonly CasoMovimentoGiacenze[]
  readonly formulari?: readonly CasoFir[]
  readonly senzaGiacenze?: boolean
  readonly senzaMud?: boolean
  readonly senzaRen?: boolean
}

export async function scriviStagingArchivioProva(
  radice: string,
  seme: number,
  o: OpzioniStagingArchivio = {}
): Promise<StagingAnagraficheProva> {
  return await scriviStagingAnagraficheProva(radice, seme, {
    senzaMovimenti: true,
    tabelleExtra: [
      {
        nome: 'MOVIMENTI',
        colonne: COL_MOVIMENTI_GIACENZE,
        righe: (o.movimenti ?? CASI_MOVIMENTI_GIACENZE).map(rigaMovimentoGiacenze),
      },
      ...(o.senzaGiacenze
        ? []
        : [
            {
              nome: 'GIACENZE RIFIUTI',
              colonne: COL_GIACENZE_RIFIUTI,
              righe: [...RIGHE_GIACENZE_RIFIUTI_PROVA],
            },
          ]),
      {
        nome: 'FORMULARI',
        colonne: COL_FORMULARI,
        righe: (o.formulari ?? CASI_FIR).map(rigaFormulari),
      },
      ...(o.senzaRen
        ? []
        : [
            {
              nome: 'RENregistrazioni',
              colonne: COL_REN_REGISTRAZIONI,
              righe: [...RIGHE_REN_PROVA],
            },
          ]),
      ...(o.senzaMud
        ? []
        : [
            { nome: 'MUDAZ', colonne: COL_MUD_PROVA, righe: [...RIGHE_MUDAZ_PROVA] },
            { nome: 'MUDTERZI', colonne: COL_MUD_PROVA, righe: [...RIGHE_MUDTERZI_PROVA] },
          ]),
    ],
  })
}
