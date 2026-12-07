import { DomainException } from '../../domain/shared/domain-exception'
import { normalizzaNumeroFir, verificaCondizioniCopiaCartacea } from './copia-cartacea-condizioni'

const PDF = Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.from('scansione')])

function dati(dataEmissione: Date) {
  return {
    nomeFile: 'a.pdf',
    contenuto: PDF,
    numeroFir: 'BCDFG000001BC',
    dataEmissione,
    produttore: { codiceFiscale: '12345678903', denominazione: 'Produttore SRL' },
  }
}

describe('verificaCondizioniCopiaCartacea: data di emissione per giorno di Roma', () => {
  it('«oggi» e accettato alle 00:30 ora di Roma (23:30Z del giorno prima)', () => {
    const adesso = new Date('2026-11-20T23:30:00Z') // 21/11 00:30 a Roma
    expect(() =>
      verificaCondizioniCopiaCartacea(dati(new Date('2026-11-21T00:00:00Z')), adesso)
    ).not.toThrow()
  })

  it('domani resta rifiutato', () => {
    const adesso = new Date('2026-11-20T23:30:00Z')
    expect(() =>
      verificaCondizioniCopiaCartacea(dati(new Date('2026-11-22T00:00:00Z')), adesso)
    ).toThrow(DomainException)
  })

  it('ieri e accettato', () => {
    const adesso = new Date('2026-11-20T10:00:00Z')
    expect(() =>
      verificaCondizioniCopiaCartacea(dati(new Date('2026-11-19T00:00:00Z')), adesso)
    ).not.toThrow()
  })
})

describe('normalizzaNumeroFir', () => {
  it('toglie spazi, trattini, barre e underscore e mette in maiuscolo', () => {
    expect(normalizzaNumeroFir(' bcdfg 000001-bc ')).toBe('BCDFG000001BC')
    expect(normalizzaNumeroFir('BCDFG/000001_BC')).toBe('BCDFG000001BC')
    expect(normalizzaNumeroFir(undefined)).toBe('')
  })
})
