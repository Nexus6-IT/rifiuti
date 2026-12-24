import { Esonero, VoceRegistro } from '../../modello'

const schede = () => import('./schede')

export const VOCI_MAGAZZINO: VoceRegistro[] = [
  { rotta: '/giacenze', carica: () => schede().then(m => m.GUIDA_GIACENZE) },
  { rotta: '/giacenze/abbinamenti', carica: () => schede().then(m => m.GUIDA_ABBINAMENTI) },
  { rotta: '/pese', carica: () => schede().then(m => m.GUIDA_PESE) },
  { rotta: '/ritiri', carica: () => schede().then(m => m.GUIDA_RITIRI) },
  { rotta: '/ritiri/giorno', carica: () => schede().then(m => m.GUIDA_RITIRI_GIORNO) },
  { rotta: '/autisti', carica: () => schede().then(m => m.GUIDA_AUTISTI) },
  { rotta: '/esiti-campo', carica: () => schede().then(m => m.GUIDA_ESITI_CAMPO) },
  { rotta: '/ricevute-campo', carica: () => schede().then(m => m.GUIDA_RICEVUTE_CAMPO) },
]

export const ESONERI_MAGAZZINO: Esonero[] = []
