import { prefissoChiaviFir } from '../../../domain/conservazione/chiave-naturale'
import { haEsitoFinale } from '../../rentri/archivia-xfir-a-esito-finale'
import { STATI_FORMULARIO_FINALI, chiaveFir, ruoloAzienda } from './sorgente-fir'

describe('sorgente FIR (unita`)', () => {
  it('gli stati finali coincidono con haEsitoFinale dell`archivio xFIR', () => {
    for (const s of STATI_FORMULARIO_FINALI) expect(haEsitoFinale(s)).toBe(true)
    for (const s of ['FirmaProduttore', 'InserimentoAccettazione', 'Annullato', '', null])
      expect(haEsitoFinale(s)).toBe(false)
    expect([...STATI_FORMULARIO_FINALI].sort()).toEqual([
      'Accettato',
      'RespintoAccettatoParzialmente',
    ])
  })

  it('la chiave e` per xFIR (formulario + xFIR) e il prefisso e` quello del formulario', () => {
    const k = chiaveFir('fir-1', 'xfir-9')
    expect(k).toBe('FIR:formulario:fir-1:xfir-9')
    expect(k.startsWith(prefissoChiaviFir('fir-1'))).toBe(true)
    expect(k.startsWith(prefissoChiaviFir('fir-2'))).toBe(false)
    expect(k.length).toBeLessThanOrEqual(200)
  })

  const parti = (p: string, t: string, d: string) => ({
    produttore: { piva: p, cf: null },
    trasportatore: { piva: t, cf: null },
    destinatario: { piva: d, cf: null },
  })
  const titolare = { partitaIva: '11111111111', codiceFiscale: null }

  it('ruolo dell`azienda nel formulario', () => {
    expect(ruoloAzienda(titolare, parti('11111111111', '2', '3'))).toBe('PRODUTTORE')
    expect(ruoloAzienda(titolare, parti('1', '11111111111', '3'))).toBe('TRASPORTATORE')
    expect(ruoloAzienda(titolare, parti('1', '2', '11111111111'))).toBe('DESTINATARIO')
    expect(ruoloAzienda(titolare, parti('11111111111', '2', '11111111111'))).toBe(
      'PRODUTTORE+DESTINATARIO'
    )
    expect(ruoloAzienda(titolare, parti('1', '2', '3'))).toBe('INTERMEDIARIO')
  })

  it('riconosce l`azienda anche dal codice fiscale', () => {
    const t = { partitaIva: '11111111111', codiceFiscale: 'ABCDEF80A01H501U' }
    expect(
      ruoloAzienda(t, {
        produttore: { piva: '9', cf: 'ABCDEF80A01H501U' },
        trasportatore: { piva: '2', cf: null },
        destinatario: { piva: '3', cf: null },
      })
    ).toBe('PRODUTTORE')
  })
})
