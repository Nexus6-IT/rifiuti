import { Esonero, VoceRegistro } from '../../modello'

const schede = () => import('./schede')

export const VOCI_AMMINISTRAZIONE: VoceRegistro[] = [
  { rotta: '/admin/tenants', carica: () => schede().then(m => m.GUIDA_AZIENDE) },
  { rotta: '/admin/utenti', carica: () => schede().then(m => m.GUIDA_UTENTI) },
  { rotta: '/admin/stato-sistema', carica: () => schede().then(m => m.GUIDA_STATO_SISTEMA) },
  {
    rotta: '/admin/riconciliazione-import',
    carica: () => schede().then(m => m.GUIDA_RICONCILIAZIONE_IMPORT),
  },
  { rotta: '/abbonamento', carica: () => schede().then(m => m.GUIDA_ABBONAMENTO) },
  {
    rotta: '/impostazioni/modelli-stampa',
    carica: () => schede().then(m => m.GUIDA_MODELLI_STAMPA),
  },
  { rotta: '/reference-data', carica: () => schede().then(m => m.GUIDA_DATI_RIFERIMENTO) },
  { rotta: '/permissions/denied', carica: () => schede().then(m => m.GUIDA_ACCESSO_NEGATO) },
]

const NON_COLLEGATA =
  'Nessun menu, pulsante o notifica dell’app apre questa pagina: si raggiunge solo scrivendo l’indirizzo.'

export const ESONERI_AMMINISTRAZIONE: Esonero[] = [
  { rotta: '/permissions/roles', motivo: NON_COLLEGATA },
  { rotta: '/permissions/roles/create', motivo: NON_COLLEGATA },
  { rotta: '/permissions/roles/edit/:id', motivo: NON_COLLEGATA },
  { rotta: '/permissions/my-permissions', motivo: NON_COLLEGATA },
  { rotta: '/permissions/audit', motivo: NON_COLLEGATA },
  { rotta: '/permissions/consultant-dashboard', motivo: NON_COLLEGATA },
  {
    rotta: '/permissions/my-grants',
    motivo:
      'La apre solo «Richiedi accesso» di «Accesso non consentito», che oggi non compare mai: nessuno passa il permesso richiesto.',
  },
  { rotta: '/permissions/pending-grants', motivo: NON_COLLEGATA },
  { rotta: '/permissions/my-assignments', motivo: NON_COLLEGATA },
]
