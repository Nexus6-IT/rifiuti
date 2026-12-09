import { Logger } from '@nestjs/common'
import { espressioneCronValida } from './conservazione-riconciliazione.job'

/**
 * Cron dei giri del rilevamento dell'ente e del riallineamento (continuita' RENTRI).
 *
 * Le tre variabili servono SOLO al collaudo: l'e2e (`tests/rentri/rentri-continuita.spec.ts`) le accorcia per non
 * attendere minuti a ogni passaggio di stato. In produzione non sono passate (il compose non le dichiara, v.
 * `infrastruttura-prod.guard.spec.ts`) e valgono i default. Un valore non valido (non sei campi cron) ripiega sul
 * default con un avviso: un errore di battitura non deve spegnere il rilevamento.
 */
export const CRON_SONDA_PREDEFINITO = '0 */2 * * * *'
export const CRON_VALUTAZIONE_PREDEFINITO = '30 * * * * *'
export const CRON_RIALLINEAMENTO_PREDEFINITO = '0 */5 * * * *'

const avvisoPredefinito = (m: string): void => new Logger('RentriCronCollaudo').warn(m)

export const cronSondaRentri = (
  valore: string | undefined,
  avvisa: (messaggio: string) => void = avvisoPredefinito
): string => espressioneCronValida(valore, CRON_SONDA_PREDEFINITO, 'RENTRI_SONDA_CRON', avvisa)

export const cronValutazioneRentri = (
  valore: string | undefined,
  avvisa: (messaggio: string) => void = avvisoPredefinito
): string =>
  espressioneCronValida(valore, CRON_VALUTAZIONE_PREDEFINITO, 'RENTRI_VALUTAZIONE_CRON', avvisa)

export const cronRiallineamentoRentri = (
  valore: string | undefined,
  avvisa: (messaggio: string) => void = avvisoPredefinito
): string =>
  espressioneCronValida(
    valore,
    CRON_RIALLINEAMENTO_PREDEFINITO,
    'RENTRI_RIALLINEAMENTO_CRON',
    avvisa
  )
