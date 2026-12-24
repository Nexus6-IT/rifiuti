import { Esonero, VoceRegistro } from '../../modello'

const schede = () => import('./schede')

export const VOCI_CONTRATTI: VoceRegistro[] = [
  { rotta: '/contratti', carica: () => schede().then(m => m.GUIDA_CONTRATTI) },
  { rotta: '/clienti', carica: () => schede().then(m => m.GUIDA_CLIENTI) },
  { rotta: '/clienti/tabelle', carica: () => schede().then(m => m.GUIDA_TABELLE_FATTURAZIONE) },
  { rotta: '/clienti/agenti', carica: () => schede().then(m => m.GUIDA_AGENTI) },
  { rotta: '/clienti/addebiti', carica: () => schede().then(m => m.GUIDA_ADDEBITI) },
  { rotta: '/clienti/fatturazione', carica: () => schede().then(m => m.GUIDA_FATTURAZIONE_DA) },
  { rotta: '/legami/da-collegare', carica: () => schede().then(m => m.GUIDA_DA_COLLEGARE) },
  { rotta: '/contratti-clienti', carica: () => schede().then(m => m.GUIDA_CONTRATTI_CLIENTI) },
  {
    rotta: '/contratti-clienti/:id/listino',
    carica: () => schede().then(m => m.GUIDA_LISTINO_CONTRATTO),
  },
]

export const ESONERI_CONTRATTI: Esonero[] = []
