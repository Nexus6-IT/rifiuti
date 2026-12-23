import { Esonero, VoceRegistro } from '../../modello'

const schede = () => import('./schede')

export const VOCI_ANAGRAFICHE: VoceRegistro[] = [
  { rotta: '/produttori', carica: () => schede().then(m => m.GUIDA_PRODUTTORI) },
  { rotta: '/trasportatori', carica: () => schede().then(m => m.GUIDA_TRASPORTATORI) },
  { rotta: '/destinatari', carica: () => schede().then(m => m.GUIDA_DESTINATARI) },
  { rotta: '/comunicazioni', carica: () => schede().then(m => m.GUIDA_COMUNICAZIONI) },
  { rotta: '/comunicazioni/consorzi', carica: () => schede().then(m => m.GUIDA_CONSORZI) },
  { rotta: '/comunicazioni/orr', carica: () => schede().then(m => m.GUIDA_ORR) },
]

export const ESONERI_ANAGRAFICHE: Esonero[] = []
