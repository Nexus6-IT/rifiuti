import { DomainError } from '../../../core/domain/errors'
import type { ErroreAssegnazione } from '../../../domain/giri'
import type { DatiPianificazione } from './carica-input.repository'

/** 400 `PIANIFICAZIONE_NON_VALIDA`: i giri inviati violano un vincolo. Nessuna scrittura. */
export class PianificazioneNonValidaError extends DomainError {
  constructor(public readonly messaggi: string[]) {
    super(messaggi.join(' '))
    this.name = 'PianificazioneNonValidaError'
  }
}

/** Messaggio per l'utente: targhe, autisti e produttori, mai gli id. */
export function messaggioErrore(
  e: ErroreAssegnazione,
  { input, ritiri }: DatiPianificazione
): string {
  const targa = input.mezzi.find(m => m.id === e.automezzoId)?.targa
  const mezzo = targa ? `il mezzo ${targa}` : 'il mezzo scelto'
  const etichetta = input.autisti.find(a => a.id === e.autistaId)?.etichetta
  const autista = etichetta ? `l’autista ${etichetta}` : 'l’autista scelto'
  const produttore = e.ritiroId ? ritiri.get(e.ritiroId)?.produttore : undefined
  const ritiro = produttore ? `Il ritiro da ${produttore}` : 'Un ritiro'

  switch (e.codice) {
    case 'ADR_MEZZO':
      return `${ritiro} è ADR: ${mezzo} non è abilitato.`
    case 'ADR_AUTISTA':
      return `${ritiro} è ADR: ${autista} non ha un’abilitazione valida in quella data.`
    case 'TRASPORTATORE_DIVERSO':
      return e.ritiroId
        ? `${ritiro} è di un trasportatore diverso da quello del mezzo${targa ? ` ${targa}` : ''}.`
        : `Per ${mezzo} scegli un autista dello stesso trasportatore.`
    case 'MEZZO_DUPLICATO':
      return `Un mezzo può fare un solo giro: ${mezzo} compare più volte.`
    case 'AUTISTA_DUPLICATO':
      return `Un autista può fare un solo giro: ${autista} compare più volte.`
    case 'RITIRO_DUPLICATO':
      return `${ritiro} compare più volte.`
    case 'RITIRO_SCONOSCIUTO':
      return 'Un ritiro non è fra quelli da pianificare in questa data.'
    case 'MEZZO_SCONOSCIUTO':
      return 'Un mezzo non è disponibile.'
    case 'AUTISTA_SCONOSCIUTO':
      return 'Un autista non è disponibile in questa data.'
    case 'AUTISTA_MANCANTE':
      return `Scegli l’autista per ${mezzo}.`
    case 'ORDINE_BLOCCATO_IMPOSSIBILE':
      return `${ritiro} ha un numero già fissato nel giro che non lascia posto alle altre tappe: spostale prima o dopo di lui, o sbloccalo.`
  }
}
