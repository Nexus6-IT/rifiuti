import { Esonero, VoceRegistro } from '../../modello'

export const VOCI_GUSCIO: VoceRegistro[] = [
  { rotta: '@guscio', carica: () => import('./guscio.guida').then(m => m.GUIDA_GUSCIO) },
]

/** Pagine pubbliche: stanno fuori dal guscio, dove il pulsante Aiuto non c'è. */
export const ESONERI_GUSCIO: Esonero[] = [
  { rotta: '/login', motivo: 'Pagina di accesso, fuori dal guscio con il pulsante Aiuto.' },
  { rotta: '/richiedi-accesso', motivo: 'Modulo pubblico di richiesta, fuori dal guscio.' },
  { rotta: '/auth/callback', motivo: 'Passaggio tecnico dopo il login, senza contenuto.' },
  { rotta: '/verify/:firId', motivo: 'Pagina pubblica aperta dal QR del FIR, fuori dal guscio.' },
  { rotta: '/legal/termini', motivo: 'Testo legale pubblico, fuori dal guscio.' },
  { rotta: '/legal/privacy', motivo: 'Testo legale pubblico, fuori dal guscio.' },
  { rotta: '/legal/dpa', motivo: 'Testo legale pubblico, fuori dal guscio.' },
]
