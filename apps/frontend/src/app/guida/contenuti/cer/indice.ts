import { Esonero, VoceRegistro } from '../../modello'

const schede = () => import('./schede')

export const VOCI_CER: VoceRegistro[] = [
  { rotta: '/cer', carica: () => schede().then(m => m.GUIDA_CER) },
]

export const ESONERI_CER: Esonero[] = []
