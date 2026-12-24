import { Esonero, VoceRegistro } from '../../modello'

const schede = () => import('./schede')

export const VOCI_FIR: VoceRegistro[] = [
  { rotta: '/fir', carica: () => schede().then(m => m.GUIDA_FIR_ELENCO) },
  { rotta: '/fir/:id', carica: () => schede().then(m => m.GUIDA_FIR_DETTAGLIO) },
  { rotta: '/mud', carica: () => schede().then(m => m.GUIDA_MUD) },
]

export const ESONERI_FIR: Esonero[] = []
