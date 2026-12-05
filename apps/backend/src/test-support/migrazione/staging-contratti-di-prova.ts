/**
 * Solo per i test (I12b): `CONTRATTI`, `ELENCHIADDEB` e `ADDEBCON` sintetici, da aggiungere a un staging
 * con le anagrafiche di prova e gli addebiti di I12a. Nessun dato reale e nessun `.bak` disponibile: le
 * colonne vengono da `docs/schema-db-legacy.md` §6, le FORME dei valori sono PRESUNTE dalla documentazione
 * (date `aaaammgg`, periodi `ddmm-ddmm;`, `C3` con `§`, `SPECIAL` a cinque campi per sette fasce, `SCAn` come
 * `ggmmaa`): T0 le conferma sui dati del cliente.
 *
 * Il taglio usato dai test di I12b e' il 2026-12-31 (con un taglio infrannuale le scadenze `??` bloccano la
 * preparazione): la fatturazione riparte dal 2027-01-01.
 * Mappa usata (`sezioneContrattiDiProva`): condizione `BB30`; registro IVA `V1`->`01`; categoria `10`->`010`;
 * tipo `T1`->`T01`; IVA `22`->`22`, `10`->`10`.
 *
 * CONTRATTI (cliente `000001`, la sede legale `SL` esiste nello staging delle anagrafiche):
 *   001  ordinario: NUM CT-001 (ripetuto sul 007: entrambi prendono `<cliente>-<cod>`), periodi trimestrali,
 *        rinnovo automatico con codice `O` -> `S`, validita' 12 mesi, ritenuta, commessa, annotazioni
 *   002  sospeso (SOSP 1), senza NUM, dal 2025-03-01 al 2026-12-31
 *   003  annullato (codice di annullo in C3)
 *   004  scarto DATA_NON_VALIDA            005  scarto PERIODI_NON_VALIDI
 *   006  scarto CONTRATTO_NON_VALIDO (fine prima dell'inizio)
 *   007  sospeso solo movimenti (SOSP 2), NUM CT-001 ripetuto
 *   008  scarto DATA_INIZIO_ASSENTE
 * ELENCHIADDEB: 000001001/001, 000001001/002, 000001002/001, 000009001/001 (scarto CONTRATTO_ASSENTE).
 * ADDEBCON (COD = posizione): vedi `RIGHE_ADDEBCON_PROVA`.
 */
import { scriviStagingAnagraficheProva } from './staging-anagrafiche-di-prova'
import type { StagingAnagraficheProva, TabellaStagingExtra } from './staging-anagrafiche-di-prova'
import {
  COL_ADDEBITI_PROVA,
  COL_CONDIZIONI_PROVA,
  RIGHE_ADDEBITI_PROVA,
  RIGHE_CONDIZIONI_PROVA,
  rigaAddebitoProva,
  sezioneAddebitiDiProva,
} from './staging-addebiti-di-prova'

export const COL_CONTRATTI_PROVA = [
  'PRECOD', 'COD', 'DES', 'NUM', 'DATAI', 'DATAF', 'CODCAT', 'CODTIP', 'CLIFAT', 'PAG', 'BAN', 'AGE',
  'SPB', 'BOLLO', 'AN1', 'AN2', 'AN3', 'TFAT', 'SOSP', 'IVAS', 'PERIODI', 'RINNOVO', 'C1', 'C3', 'C4',
] as const // prettier-ignore
export const COL_ELENCHI_PROVA = ['PRECOD', 'COD', 'DES', 'NOTA1', 'NOTA2'] as const
export const COL_ADDEBCON_PROVA = [
  'COD', 'CLIE', 'CONTR', 'ELENCO', 'ADDEB', 'RIFER', 'TIPO', 'DES', 'QTA', 'UM', 'PREZZO', 'SCONTO',
  'IVA', 'PROVV', 'TPROV', 'TIPOLOG', 'SF', 'RECUP', 'CATEG', 'CONTROP', 'CCR', 'SPECIAL', 'INTEND',
  'SCA1', 'SCA2', 'SCA3', 'SCA4', 'GIAF1', 'GIAF2', 'GIAF3', 'GIAF4', 'CONDIZ', 'FACC', 'FDET', 'SOMMA',
  'DATAC', 'CFATT', 'C1', 'C4',
] as const // prettier-ignore

type CampiContratto = Partial<Record<(typeof COL_CONTRATTI_PROVA)[number], string>>
type CampiRigaCon = Partial<Record<(typeof COL_ADDEBCON_PROVA)[number], string>>

/** `C3` dai campi per posizione (1-based, separati da `§`). */
export function c3(campi: Record<number, string>): string {
  const massimo = Math.max(0, ...Object.keys(campi).map(Number))
  return Array.from({ length: massimo }, (_, i) => campi[i + 1] ?? '').join('§')
}

/** `SPECIAL` da sette fasce `[fino a, prezzo, sconto, provvigione, tipo]` (le assenti `null`). */
export function special(fasce: ReadonlyArray<readonly string[] | null>): string {
  return Array.from({ length: 7 }, (_, i) => fasce[i] ?? ['', '', '', '', ''])
    .flat()
    .join('§')
}

const base: CampiContratto = {
  PRECOD: '000001',
  DATAI: '20240101',
  SOSP: '0',
  PERIODI: '0101-3103;0104-3006;0107-3009;0110-3112',
}

export const RIGHE_CONTRATTI_PROVA: readonly CampiContratto[] = [
  {
    ...base,
    COD: '001',
    DES: 'Servizio ritiro rifiuti',
    NUM: 'CT-001',
    DATAF: '20271231',
    CODCAT: '10',
    CODTIP: 'T1',
    PAG: 'BB30',
    C1: 'V1',
    AN1: 'prima annotazione',
    AN2: 'seconda annotazione',
    RINNOVO: '1',
    BAN: '0001',
    TFAT: '001',
    C3: c3({ 9: '20240110', 10: 'COMM1', 12: '12', 13: 'M', 15: 'O', 17: 'S' }),
    C4: '4',
  },
  {
    ...base,
    COD: '002',
    DES: 'Contratto sospeso',
    DATAI: '20250301',
    DATAF: '20261231',
    SOSP: '1',
  },
  { ...base, COD: '003', DES: 'Contratto annullato', SOSP: '1', C3: c3({ 14: 'X1' }) },
  { ...base, COD: '004', DES: 'Data non valida', DATAI: '20241301' },
  { ...base, COD: '005', DES: 'Periodi non validi', PERIODI: '0101' },
  { ...base, COD: '006', DES: 'Fine prima dell inizio', DATAI: '20250101', DATAF: '20240101' },
  { ...base, COD: '007', DES: 'Sospeso solo movimenti', NUM: 'CT-001', SOSP: '2' },
  { ...base, COD: '008', DES: 'Senza data di inizio', DATAI: '' },
]

export const RIGHE_ELENCHI_PROVA: readonly (string | null)[][] = [
  ['000001001', '001', 'Elenco servizi', 'nota uno', null],
  ['000001001', '002', 'Elenco trasporti', null, null],
  ['000001002', '001', 'Elenco del contratto sospeso', null, null],
  ['000009001', '001', 'Contratto inesistente', null, null],
]

const riga = (cod: string, campi: CampiRigaCon): CampiRigaCon => ({
  COD: cod,
  CLIE: '000001',
  CONTR: '001',
  ELENCO: '001',
  UM: 'KG',
  IVA: '22',
  ...campi,
})

export const RIGHE_ADDEBCON_PROVA: readonly CampiRigaCon[] = [
  // 1: CER con sconto
  riga('1', {
    TIPO: 'CER',
    ADDEB: '200301',
    QTA: 'P',
    PREZZO: '0,12',
    SCONTO: '5',
    SF: 'S',
    RECUP: 'R13',
  }),
  // 2: canone senza scadenze -> marcatore PERIODO_CANONE 2024-01-01/2026-06-30
  riga('2', { TIPO: 'F', ADDEB: '00002', UM: 'NR', PREZZO: '100' }),
  // 3: fisso con scadenze: 15/03/26 e 31/12/26 fatturate (anche in anticipo), 31/03 ogni anno NON fatturata,
  //    30/09 ogni anno fatturata -> marcatori 2026-03-15, 2026-12-31, 2025-09-30
  riga('3', {
    TIPO: 'F', ADDEB: '00002', UM: 'NR', PREZZO: '250', RIFER: 'ABB',
    SCA1: '150326', SCA2: '311226', SCA3: '3103??', SCA4: '3009??',
    GIAF1: '000012326', GIAF2: '000012426', GIAF3: '', GIAF4: '000012526',
  }), // prettier-ignore
  // 4: prezzo speciale a fasce (A, A, oltre A), periodo
  riga('4', {
    TIPO: 'V', ADDEB: '00001', QTA: 'P', PREZZO: 'S', INTEND: '2',
    SPECIAL: special([['1000', '0,10', '', '', 'A'], ['5000', '0,08', '', '', 'A'], null, null, null, null, ['', '0,05', '', '', 'A']]),
  }), // prettier-ignore
  // 5: D seguita da A: rifiutata
  riga('5', {
    TIPO: 'V', ADDEB: '00001', QTA: 'P', PREZZO: 'S', INTEND: '1', RIFER: 'DWA',
    SPECIAL: special([['1000', '0,20', '', '', 'D'], ['5000', '0,10', '', '', 'A'], null, null, null, null, ['', '0,05', '', '', 'A']]),
  }), // prettier-ignore
  // 6: acconto gia' fatturato: scarto
  riga('6', { TIPO: '$A', ADDEB: '00002', UM: 'NR', PREZZO: '500', FACC: '0000200' }),
  // 7: IVA assente sulla riga: prende quella dell'addebito (10)
  riga('7', {
    TIPO: 'F',
    ADDEB: '00002',
    UM: 'NR',
    PREZZO: '30',
    IVA: '',
    ELENCO: '002',
    RIFER: 'IVA',
  }),
  // 8: canone del contratto sospeso, elenco 001 del contratto 002
  riga('8', { TIPO: 'F', ADDEB: '00002', UM: 'NR', PREZZO: '75', CONTR: '002' }),
  // 9: elenco inesistente
  riga('9', { TIPO: 'F', ADDEB: '00002', UM: 'NR', PREZZO: '10', ELENCO: '009' }),
  // 10: tipo sconosciuto
  riga('10', { TIPO: 'ZZ', ADDEB: '00002', PREZZO: '10' }),
  // 11: peso netto in tonnellate (addebito 3, tipo TS)
  riga('11', { TIPO: 'TS', ADDEB: '00003', UM: 'TON', PREZZO: '80', RIFER: 'TS' }),
  // 12: quantita' fissa zero: non fattura, nessun marcatore
  riga('12', { TIPO: 'F', ADDEB: '00002', UM: 'NR', PREZZO: '10', QTA: '0', RIFER: 'ZERO' }),
  // 13 e 14: elenco `000` e vuoto = predefinito del gestionale precedente: finiscono nell'elenco `PRE`
  riga('13', { TIPO: 'F', ADDEB: '00002', UM: 'NR', PREZZO: '20', ELENCO: '000', RIFER: 'P13' }),
  riga('14', { TIPO: 'F', ADDEB: '00002', UM: 'NR', PREZZO: '30', ELENCO: '', RIFER: 'P14' }),
]

/** Taglio a fine anno: l'unico che ammette le scadenze «ogni anno» (`??`). */
export const TAGLIO_DI_PROVA = '2026-12-31'

/** Corrispondenze della mappa coerenti con le righe di prova. */
export function sezioneContrattiDiProva(): Record<string, unknown> {
  return {
    condizioniPagamento: [{ legacy: 'BB30', codice: 'BB30' }],
    registriIva: [{ legacy: 'V1', codice: '01' }],
    categorieContratto: [{ legacy: '10', codice: '001' }],
    tipiContratto: [{ legacy: 'T1', codice: '001' }],
    codiciIva: [
      { legacy: '22', codice: '22' },
      { legacy: '10', codice: '10' },
    ],
    codifiche: [],
  }
}

export { sezioneAddebitiDiProva }

export async function scriviStagingContrattiProva(
  radice: string,
  seme: number,
  opzioni: {
    contratti?: readonly CampiContratto[]
    elenchi?: readonly (string | null)[][]
    righe?: readonly CampiRigaCon[]
  } = {}
): Promise<StagingAnagraficheProva> {
  const tabelle: TabellaStagingExtra[] = [
    {
      nome: 'ADDEBITI',
      colonne: COL_ADDEBITI_PROVA,
      righe: RIGHE_ADDEBITI_PROVA.map(rigaAddebitoProva),
    },
    {
      nome: 'CONDIZIONI DI PAGAMENTO',
      colonne: COL_CONDIZIONI_PROVA,
      righe: [...RIGHE_CONDIZIONI_PROVA],
    },
    {
      nome: 'CONTRATTI',
      colonne: COL_CONTRATTI_PROVA,
      righe: (opzioni.contratti ?? RIGHE_CONTRATTI_PROVA).map(c =>
        COL_CONTRATTI_PROVA.map(k => c[k] ?? '')
      ),
    },
    {
      nome: 'ELENCHIADDEB',
      colonne: COL_ELENCHI_PROVA,
      righe: [...(opzioni.elenchi ?? RIGHE_ELENCHI_PROVA)],
    },
    {
      nome: 'ADDEBCON',
      colonne: COL_ADDEBCON_PROVA,
      righe: (opzioni.righe ?? RIGHE_ADDEBCON_PROVA).map(c =>
        COL_ADDEBCON_PROVA.map(k => c[k] ?? '')
      ),
    },
  ]
  return await scriviStagingAnagraficheProva(radice, seme, {
    senzaMovimenti: true,
    tabelleExtra: tabelle,
  })
}
