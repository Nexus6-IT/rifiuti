import { Esonero, VoceRegistro } from '../../modello'

const schede = () => import('./schede')

export const VOCI_CRUSCOTTO: VoceRegistro[] = [
  { rotta: '/dashboard', carica: () => schede().then(m => m.GUIDA_DASHBOARD) },
  { rotta: '/registro', carica: () => schede().then(m => m.GUIDA_REGISTRO) },
  { rotta: '/archivio-anni', carica: () => schede().then(m => m.GUIDA_ARCHIVIO_ANNI) },
  { rotta: '/anomalie', carica: () => schede().then(m => m.GUIDA_ANOMALIE) },
  { rotta: '/notifications', carica: () => schede().then(m => m.GUIDA_NOTIFICHE) },
  { rotta: '/esg', carica: () => schede().then(m => m.GUIDA_ESG) },
]

export const ESONERI_CRUSCOTTO: Esonero[] = []
