import {
  MOTIVI_ANNULLAMENTO_ETICHETTE,
  PacchettoRiga,
  motivoAnnullabile,
  puoRiprovare,
  puoRiscaricareXfir,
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

  it('«Riscarica xFIR» solo ADMIN, su un FIR annullato o in errore per SORGENTE_ALTERATA', () => {
    const alterato = riga({
      tipo: 'FIR',
      stato: 'ERRORE_VERSAMENTO',
      ultimoErroreCodice: 'SORGENTE_ALTERATA',
    })
    const annullato = riga({
      tipo: 'FIR',
      stato: 'ANNULLATO',
      motivoAnnullamento: 'SORGENTE_ALTERATA',
      ultimoErroreCodice: null,
    })
    expect(puoRiscaricareXfir(alterato, 'ADMIN')).toBe(true)
    expect(puoRiscaricareXfir(annullato, 'SUPER_ADMIN')).toBe(true)
    expect(puoRiscaricareXfir(alterato, 'USER')).toBe(false)
    expect(puoRiscaricareXfir(alterato, undefined)).toBe(false)
    expect(puoRiscaricareXfir({ ...alterato, tipo: 'REGISTRO' }, 'ADMIN')).toBe(false)
    expect(puoRiscaricareXfir({ ...alterato, ultimoErroreCodice: 'E' }, 'ADMIN')).toBe(false)
    expect(puoRiscaricareXfir({ ...annullato, motivoAnnullamento: 'MANUALE' }, 'ADMIN')).toBe(false)
    expect(puoRiscaricareXfir({ ...alterato, stato: 'RIFIUTATO' }, 'ADMIN')).toBe(false)
    expect(puoRiscaricareXfir({ ...alterato, stato: 'DA_VERSARE' }, 'ADMIN')).toBe(false)
  })
})
