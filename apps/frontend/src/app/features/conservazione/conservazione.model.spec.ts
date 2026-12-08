import {
  MOTIVI_ANNULLAMENTO_ETICHETTE,
  PacchettoRiga,
  motivoAnnullabile,
  puoRiprovare,
} from './conservazione.model'

const riga = (extra: Partial<PacchettoRiga>): PacchettoRiga =>
  ({
    id: 'p1',
    stato: 'RIFIUTATO',
    sostituito: false,
    ultimoErroreCodice: 'E',
    ...extra,
  }) as PacchettoRiga

describe('conservazione.model', () => {
  it('ha un etichetta italiana per ogni motivo di annullamento, SORGENTE_SUPERATA compreso', () => {
    for (const m of [
      'CAMBIO_AMBIENTE',
      'CAMBIO_CONSERVATORE',
      'CAMBIO_ARCHIVIO',
      'TIPO_DISATTIVATO',
      'CAMBIO_CLASSE',
      'MANUALE',
      'SORGENTE_ALTERATA',
      'SORGENTE_SUPERATA',
    ]) {
      expect(MOTIVI_ANNULLAMENTO_ETICHETTE[m]).toBeTruthy()
    }
  })

  it('«Riprova» e «Annulla» non si offrono su un pacchetto gia sostituito da una versione successiva', () => {
    expect(puoRiprovare(riga({}), 'ADMIN')).toBe(true)
    expect(motivoAnnullabile(riga({}), 'ADMIN')).toBe('SORGENTE_ALTERATA')
    expect(puoRiprovare(riga({ sostituito: true }), 'ADMIN')).toBe(false)
    expect(motivoAnnullabile(riga({ sostituito: true }), 'ADMIN')).toBeNull()
    expect(
      motivoAnnullabile(riga({ stato: 'ERRORE_VERSAMENTO', sostituito: true }), 'ADMIN')
    ).toBeNull()
  })
})
