import { Esonero, VoceRegistro } from '../../modello'

const schede = () => import('./schede')

export const VOCI_RENTRI: VoceRegistro[] = [
  { rotta: '/rentri/certificato', carica: () => schede().then(m => m.GUIDA_RENTRI_CERTIFICATO) },
  {
    rotta: '/rentri/credenziali-persona',
    carica: () => schede().then(m => m.GUIDA_RENTRI_CREDENZIALI_PERSONA),
  },
  {
    rotta: '/rentri/modalita-legame',
    carica: () => schede().then(m => m.GUIDA_RENTRI_MODALITA_LEGAME),
  },
  { rotta: '/rentri/sedi', carica: () => schede().then(m => m.GUIDA_RENTRI_SEDI) },
  { rotta: '/rentri/formulari', carica: () => schede().then(m => m.GUIDA_RENTRI_FORMULARI) },
  { rotta: '/rentri/unita-locali', carica: () => schede().then(m => m.GUIDA_RENTRI_UNITA_LOCALI) },
  { rotta: '/rentri/codifiche', carica: () => schede().then(m => m.GUIDA_RENTRI_CODIFICHE) },
  { rotta: '/rentri/diagnostica', carica: () => schede().then(m => m.GUIDA_RENTRI_DIAGNOSTICA) },
  { rotta: '/rentri/blocchi', carica: () => schede().then(m => m.GUIDA_RENTRI_BLOCCHI) },
  { rotta: '/rentri/continuita', carica: () => schede().then(m => m.GUIDA_RENTRI_CONTINUITA) },
  { rotta: '/rentri/trasmissioni', carica: () => schede().then(m => m.GUIDA_RENTRI_TRASMISSIONI) },
  {
    rotta: '/rentri/copie-cartacee',
    carica: () => schede().then(m => m.GUIDA_RENTRI_COPIE_CARTACEE),
  },
]

export const ESONERI_RENTRI: Esonero[] = []
