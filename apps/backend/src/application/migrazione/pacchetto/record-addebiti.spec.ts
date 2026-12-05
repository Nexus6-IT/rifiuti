import { mappaValida } from '../../../test-support/migrazione/mappa-di-prova'
import { PacchettoError } from './errori-pacchetto'
import { validaMappa } from './mappa-import'
import { RecordAddebito, validaRecordAddebito } from './record-addebiti'

const mappa = () =>
  validaMappa({
    ...mappaValida(),
    addebiti: {
      codiciIva: [{ legacy: '22', codice: '22' }],
      condizioniPagamento: [],
      codifiche: [
        { genere: 'GRUPPO', legacy: 'A', codice: '1' },
        { genere: 'CATEGORIA', legacy: 'B', codice: '2' },
        { genere: 'CENTRO_RICAVO', legacy: 'C', codice: '3' },
        { genere: 'CATEGORIA_STATISTICA_1', legacy: 'D', codice: '4' },
        { genere: 'CATEGORIA_STATISTICA_2', legacy: 'E', codice: '5' },
      ],
    },
  })

interface L {
  numero: number
  prezzo: string | number | null
  sconto: string | null
  provvigione: string | null
}
const listini = (): L[] =>
  [1, 2, 3, 4, 5, 6].map(numero => ({ numero, prezzo: null, sconto: null, provvigione: null }))

function valido(): RecordAddebito {
  return {
    legacyKey: '0001|ADD|00012',
    codice: '00012',
    descrizione: 'Ritiro rifiuti speciali',
    unitaMisura: 'KG',
    tipo: 'V',
    tipoProvvigione: 'SCONTATO',
    codiceIva: '22',
    gruppo: '001',
    categoria: '002',
    centroRicavo: '003',
    categoriaStatistica1: '004',
    categoriaStatistica2: '005',
    notaUsoInterno: null,
    appunti: null,
    listini: listini() as RecordAddebito['listini'],
  }
}

function rifiutato(r: unknown, codice: string, m = mappa()): void {
  try {
    validaRecordAddebito(r, m)
  } catch (e) {
    expect(e).toBeInstanceOf(PacchettoError)
    expect((e as PacchettoError).dettaglio).toBe(`addebiti: ${codice}`)
    return
  }
  throw new Error('il record doveva essere rifiutato')
}
const con = (parti: Record<string, unknown>) => ({ ...valido(), ...parti })

describe('I12a: validaRecordAddebito (il pacchetto non e fidato)', () => {
  it('accetta un record valido e restituisce gli stessi valori', () => {
    expect(validaRecordAddebito(valido(), mappa())).toEqual(valido())
  })

  it('accetta prezzi, cascate, nota e appunti', () => {
    const l = listini().map(x => ({ ...x }))
    l[0] = { numero: 1, prezzo: '12345678.123456', sconto: '10+5.5', provvigione: '2' }
    l[5] = { numero: 6, prezzo: '0', sconto: null, provvigione: null }
    const r = validaRecordAddebito(
      con({ listini: l, notaUsoInterno: 'nota', appunti: 'riga uno\nriga due' }),
      mappa()
    )
    expect(r.listini[0].prezzo).toBe('12345678.123456')
    expect(r.appunti).toBe('riga uno\nriga due')
  })

  it('senza sezione addebiti nella mappa nessun record e valido', () => {
    rifiutato(valido(), 'FORMA', validaMappa(mappaValida()))
  })

  it('forma: chiavi in piu o in meno', () => {
    rifiutato({ ...valido(), extra: 1 }, 'FORMA')
    const senza: Record<string, unknown> = { ...valido() }
    delete senza.tipo
    rifiutato(senza, 'FORMA')
    rifiutato(null, 'FORMA')
    rifiutato([], 'FORMA')
  })

  it('codice e chiave legacy devono coincidere con la ditta della mappa', () => {
    rifiutato(con({ codice: '12' }), 'CODICE')
    rifiutato(con({ codice: '00000', legacyKey: '0001|ADD|00000' }), 'CODICE')
    rifiutato(con({ legacyKey: '0002|ADD|00012' }), 'CHIAVE')
    rifiutato(con({ legacyKey: '0001|ADD|00013' }), 'CHIAVE')
  })

  it('descrizione: vuota, con spazi ai bordi, oltre 45 o con controlli', () => {
    rifiutato(con({ descrizione: '' }), 'DESCRIZIONE')
    rifiutato(con({ descrizione: ' x' }), 'DESCRIZIONE')
    rifiutato(con({ descrizione: 'x'.repeat(46) }), 'DESCRIZIONE')
    rifiutato(con({ descrizione: 'a\nb' }), 'DESCRIZIONE')
    expect(() => validaRecordAddebito(con({ descrizione: 'x'.repeat(45) }), mappa())).not.toThrow()
  })

  it('unita di misura e tipo; il tipo T vuole KG o TON', () => {
    rifiutato(con({ unitaMisura: 'kg' }), 'UNITA_MISURA')
    rifiutato(con({ unitaMisura: '' }), 'UNITA_MISURA')
    rifiutato(con({ tipo: 'CER' }), 'TIPO')
    rifiutato(con({ tipo: 'XX' }), 'TIPO')
    rifiutato(con({ tipo: 'TS', unitaMisura: 'NR' }), 'UNITA_MISURA')
    expect(() =>
      validaRecordAddebito(con({ tipo: 'TS', unitaMisura: 'TON' }), mappa())
    ).not.toThrow()
    rifiutato(con({ tipoProvvigione: 'altro' }), 'TIPO_PROVVIGIONE')
  })

  it('i riferimenti devono essere codici della mappa: nessun codice inventato dal pacchetto', () => {
    rifiutato(con({ codiceIva: '10' }), 'CODICE_IVA')
    rifiutato(con({ gruppo: '009' }), 'CODIFICA')
    rifiutato(con({ gruppo: null }), 'CODIFICA')
    rifiutato(con({ categoria: '001' }), 'CODIFICA') // 001 e un gruppo, non una categoria
    rifiutato(con({ centroRicavo: '9' }), 'CODIFICA')
    expect(() =>
      validaRecordAddebito(
        con({ codiceIva: null, categoria: null, centroRicavo: null, categoriaStatistica1: null }),
        mappa()
      )
    ).not.toThrow()
  })

  it('nota e appunti', () => {
    rifiutato(con({ notaUsoInterno: 'x'.repeat(46) }), 'NOTA')
    rifiutato(con({ notaUsoInterno: '' }), 'NOTA')
    rifiutato(con({ appunti: ' x' }), 'APPUNTI')
    rifiutato(con({ appunti: 'x'.repeat(2001) }), 'APPUNTI')
  })

  it('sei listini numerati da 1 a 6, in ordine', () => {
    rifiutato(con({ listini: listini().slice(0, 5) }), 'LISTINI')
    rifiutato(con({ listini: [...listini().slice(1), listini()[0]] }), 'LISTINI')
    rifiutato(con({ listini: 'x' }), 'LISTINI')
    rifiutato(con({ listini: listini().map(l => ({ ...l, extra: 1 })) }), 'LISTINI')
  })

  it.each([['12,5'], ['-1'], ['1e3'], ['123456789'], ['1.1234567'], [''], [12.5]])(
    'prezzo non valido %s',
    prezzo => {
      const l = listini().map(x => ({ ...x }))
      l[2] = { ...l[2], prezzo }
      rifiutato(con({ listini: l }), 'PREZZO')
    }
  )

  it.each([['10+5+2+1'], ['100'], ['10,5'], ['+5'], ['5+'], ['']])(
    'cascata non valida %s',
    sconto => {
      const l = listini().map(x => ({ ...x }))
      l[1] = { ...l[1], sconto }
      rifiutato(con({ listini: l }), 'CASCATA')
      const m = listini().map(x => ({ ...x }))
      m[1] = { ...m[1], provvigione: sconto }
      rifiutato(con({ listini: m }), 'CASCATA')
    }
  )

  it('il messaggio non riporta mai valori', () => {
    try {
      validaRecordAddebito(con({ descrizione: 'Cliente Rossi' + 'x'.repeat(50) }), mappa())
    } catch (e) {
      expect((e as PacchettoError).message).not.toContain('Rossi')
    }
  })
})
