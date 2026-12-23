import { Esonero, VoceRegistro } from '../../modello'

const schede = () => import('./schede')

export const VOCI_FATTURAZIONE: VoceRegistro[] = [
  {
    rotta: '/fatturazione/elaborazioni',
    carica: () => schede().then(m => m.GUIDA_ELABORAZIONI),
  },
  {
    rotta: '/fatturazione/elaborazioni/:id',
    carica: () => schede().then(m => m.GUIDA_ANTEPRIMA),
  },
  {
    rotta: '/fatturazione/scostamenti',
    carica: () => schede().then(m => m.GUIDA_SCOSTAMENTI),
  },
  {
    rotta: '/fatturazione/documenti',
    carica: () => schede().then(m => m.GUIDA_DOCUMENTI),
  },
  {
    rotta: '/fatturazione/documenti/:id',
    carica: () => schede().then(m => m.GUIDA_DOCUMENTO),
  },
  {
    rotta: '/fatturazione/export-contabile',
    alias: ['/fatturazione/export-contabile/:adattatore'],
    carica: () => schede().then(m => m.GUIDA_EXPORT_CONTABILE),
  },
  {
    rotta: '/sdi/configurazione',
    carica: () => schede().then(m => m.GUIDA_SDI),
  },
  {
    rotta: '/conservazione/configurazione',
    carica: () => schede().then(m => m.GUIDA_CONSERVAZIONE_CONFIGURAZIONE),
  },
  {
    rotta: '/conservazione/pacchetti',
    carica: () => schede().then(m => m.GUIDA_PACCHETTI),
  },
  {
    rotta: '/conservazione/pacchetti/:id',
    carica: () => schede().then(m => m.GUIDA_PACCHETTO),
  },
]

export const ESONERI_FATTURAZIONE: Esonero[] = []
