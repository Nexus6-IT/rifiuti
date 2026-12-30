import { ValidateBy } from 'class-validator'
import { eGiornoDiCalendario } from '../../../core/time/anno-italiano'

/** Giorno di calendario 'AAAA-MM-GG': l'ultimo giorno di prova, compreso. */
export const GiornoFineProva = () =>
  ValidateBy({
    name: 'giornoFineProva',
    validator: {
      validate: v => typeof v === 'string' && eGiornoDiCalendario(v),
      defaultMessage: () => 'fineProva deve essere una data valida (AAAA-MM-GG)',
    },
  })
