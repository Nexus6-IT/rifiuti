import { Esonero, VoceRegistro } from './modello'
import { ESONERI_GUSCIO, VOCI_GUSCIO } from './contenuti/guscio/indice'
import { ESONERI_CER, VOCI_CER } from './contenuti/cer/indice'
import { ESONERI_CRUSCOTTO, VOCI_CRUSCOTTO } from './contenuti/cruscotto/indice'
import { ESONERI_FIR, VOCI_FIR } from './contenuti/fir/indice'
import { ESONERI_RENTRI, VOCI_RENTRI } from './contenuti/rentri/indice'
import { ESONERI_MAGAZZINO, VOCI_MAGAZZINO } from './contenuti/magazzino/indice'
import { ESONERI_CONTRATTI, VOCI_CONTRATTI } from './contenuti/contratti/indice'
import { ESONERI_FATTURAZIONE, VOCI_FATTURAZIONE } from './contenuti/fatturazione/indice'
import { ESONERI_ANAGRAFICHE, VOCI_ANAGRAFICHE } from './contenuti/anagrafiche/indice'
import { ESONERI_AMMINISTRAZIONE, VOCI_AMMINISTRAZIONE } from './contenuti/amministrazione/indice'

/**
 * Rotta -> scheda. Ogni area ha il suo `indice.ts`; i testi (`schede.ts`) si scaricano
 * solo quando servono.
 */
export const REGISTRO_GUIDA: readonly VoceRegistro[] = [
  ...VOCI_GUSCIO,
  ...VOCI_CER,
  ...VOCI_CRUSCOTTO,
  ...VOCI_FIR,
  ...VOCI_RENTRI,
  ...VOCI_MAGAZZINO,
  ...VOCI_CONTRATTI,
  ...VOCI_FATTURAZIONE,
  ...VOCI_ANAGRAFICHE,
  ...VOCI_AMMINISTRAZIONE,
]

/** Rotte senza scheda, ognuna col suo motivo. */
export const ESONERI_GUIDA: readonly Esonero[] = [
  ...ESONERI_GUSCIO,
  ...ESONERI_CER,
  ...ESONERI_CRUSCOTTO,
  ...ESONERI_FIR,
  ...ESONERI_RENTRI,
  ...ESONERI_MAGAZZINO,
  ...ESONERI_CONTRATTI,
  ...ESONERI_FATTURAZIONE,
  ...ESONERI_ANAGRAFICHE,
  ...ESONERI_AMMINISTRAZIONE,
]
