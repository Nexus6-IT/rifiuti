import { PacchettoError } from './errori-pacchetto'
import { U1, U2, mappaValida } from '../../../test-support/migrazione/mappa-di-prova'
import { improntaMappa, validaMappa } from './mappa-import'

function rifiutata(json: unknown, codice = 'MAPPA_NON_VALIDA'): void {
  try {
    validaMappa(json)
  } catch (e) {
    expect(e).toBeInstanceOf(PacchettoError)
    expect((e as PacchettoError).codice).toBe(codice)
    return
  }
  throw new Error('la mappa doveva essere rifiutata')
}

describe('mappa di import', () => {
  it('accetta una mappa valida', () => {
    const m = validaMappa(mappaValida())
    expect(m.ditta).toBe('0001')
    expect(m.registri).toHaveLength(1)
  })

  it('rifiuta formato sconosciuto, chiavi mancanti e chiavi non previste', () => {
    rifiutata({ ...mappaValida(), formato: 'altro/1' }, 'FORMATO_SCONOSCIUTO')
    const senza: Record<string, unknown> = mappaValida()
    delete senza.causali
    rifiutata(senza)
    rifiutata({ ...mappaValida(), note: 'libero' })
  })

  it('rifiuta un codice fiscale ovunque compaia (dato personale)', () => {
    const m = mappaValida()
    m.registri = [{ legacy: 'RSSMRA80A01H501U', registroId: U1 }]
    rifiutata(m)
    const m2 = mappaValida()
    m2.causali = [{ oper: '10', causale: 'RSSMRA80A01H501U', verso: 'CARICO', confermata: true }]
    rifiutata(m2)
    const m3 = mappaValida()
    m3.agganci = [{ partitaIva: 'RSSMRA80A01H501U', dittaId: U2 }]
    rifiutata(m3)
  })

  it('rifiuta un e-mail, un telefono e una chiave aggiunta per nascondere un nome', () => {
    const m = mappaValida()
    m.unitaLocali = [{ legacy: 'mario@example.it', sedeId: U2, unitaLocaleId: null }]
    rifiutata(m)
    const m2 = mappaValida()
    m2.registri = [{ legacy: '3331234567', registroId: U1 }]
    rifiutata(m2)
    const m3 = mappaValida()
    m3.registri = [{ legacy: 'REG1', registroId: U1, referente: 'Mario Rossi' }]
    rifiutata(m3)
  })

  it('rifiuta partita IVA con cifra di controllo errata, duplicati e data inesistente', () => {
    const m = mappaValida()
    m.agganci = [{ partitaIva: '12345678901', dittaId: U2 }]
    rifiutata(m)
    const m2 = mappaValida()
    m2.registri = [
      { legacy: 'REG1', registroId: U1 },
      { legacy: 'REG1', registroId: U2 },
    ]
    rifiutata(m2)
    rifiutata({ ...mappaValida(), dataTaglio: '2026-02-30' })
  })

  it("l'impronta e' deterministica e non dipende dall'ordine delle chiavi", () => {
    const a = validaMappa(mappaValida())
    const rovesciata = Object.fromEntries(Object.entries(mappaValida()).reverse())
    const b = validaMappa(rovesciata)
    expect(improntaMappa(a)).toBe(improntaMappa(b))
    expect(improntaMappa(a)).toMatch(/^[0-9a-f]{64}$/)
    expect(improntaMappa(validaMappa({ ...mappaValida(), dataTaglio: '2026-07-01' }))).not.toBe(
      improntaMappa(a)
    )
  })

  it('il tenant e obbligatorio e deve essere un UUID', () => {
    const senza: Record<string, unknown> = mappaValida()
    delete senza.tenantId
    rifiutata(senza)
    rifiutata({ ...mappaValida(), tenantId: 'non-uuid' })
  })

  it('una chiave non prevista e rifiutata senza ripetere il nome della chiave', () => {
    try {
      validaMappa({ ...mappaValida(), MarioRossi: 'x' })
    } catch (e) {
      expect((e as Error).message).not.toContain('MarioRossi')
      return
    }
    throw new Error('doveva essere rifiutata')
  })

  it('la data di taglio deve cadere nell anno della mappa', () => {
    rifiutata({ ...mappaValida(), dataTaglio: '2025-12-31' })
    rifiutata({ ...mappaValida(), anno: 2027 })
  })

  describe('codici unita locale proprie del gestionale precedente (VERSIS XRENTRI:X<sede>.<ul>)', () => {
    const conUl = (legacy: string) => ({
      ...mappaValida(),
      unitaLocali: [{ legacy, sedeId: U2, unitaLocaleId: null }],
    })

    it('un codice UL lungo con la X davanti e accettato in unitaLocali[].legacy', () => {
      expect(() => validaMappa(conUl('X123456.0001'))).not.toThrow()
      expect(() => validaMappa(conUl('X90001.0001'))).not.toThrow()
    })

    it('un telefono vero nello stesso formato di lunghezza resta rifiutato nello stesso campo', () => {
      rifiutata(conUl('0612345678.0001'))
      rifiutata(conUl('06123456.0001'))
      rifiutata(conUl('+39061234567'))
    })

    it('negli altri campi liberi il formato X... lungo non e una scorciatoia', () => {
      rifiutata({
        ...mappaValida(),
        registri: [{ legacy: 'X123456.0001', registroId: U1 }],
      })
    })
  })

  describe('sezione facoltativa `addebiti` (I12a)', () => {
    const sezione = () => ({
      codiciIva: [{ legacy: '22', codice: '22' }],
      condizioniPagamento: [{ legacy: 'BB30', codice: 'BB30' }],
      codifiche: [
        { genere: 'GRUPPO', legacy: 'SERVIZI', codice: '1' },
        { genere: 'CATEGORIA', legacy: '12', codice: '012' },
      ],
    })

    it('una mappa senza la sezione resta valida e con la stessa impronta di prima', () => {
      const m = validaMappa(mappaValida())
      expect(m.addebiti).toBeUndefined()
      expect('addebiti' in m).toBe(false)
    })

    it('accetta la sezione e porta i codici delle codifiche a tre cifre', () => {
      const m = validaMappa({ ...mappaValida(), addebiti: sezione() })
      expect(m.addebiti?.codiciIva).toEqual([{ legacy: '22', codice: '22' }])
      expect(m.addebiti?.codifiche.map(c => c.codice)).toEqual(['001', '012'])
    })

    it('l impronta cambia con la sezione', () => {
      expect(improntaMappa(validaMappa({ ...mappaValida(), addebiti: sezione() }))).not.toBe(
        improntaMappa(validaMappa(mappaValida()))
      )
    })

    it('schema chiuso: chiavi mancanti o non previste, voci duplicate, genere sconosciuto', () => {
      rifiutata({ ...mappaValida(), addebiti: { ...sezione(), note: 'x' } })
      const senza: Record<string, unknown> = sezione()
      delete senza.codifiche
      rifiutata({ ...mappaValida(), addebiti: senza })
      rifiutata({
        ...mappaValida(),
        addebiti: { ...sezione(), codiciIva: [sezione().codiciIva[0], sezione().codiciIva[0]] },
      })
      rifiutata({
        ...mappaValida(),
        addebiti: { ...sezione(), codifiche: [{ genere: 'ALTRO', legacy: 'A', codice: '1' }] },
      })
      rifiutata({
        ...mappaValida(),
        addebiti: {
          ...sezione(),
          codifiche: [
            { genere: 'GRUPPO', legacy: 'A', codice: '1' },
            { genere: 'GRUPPO', legacy: 'A', codice: '2' },
          ],
        },
      })
    })

    it('lo stesso codice legacy puo comparire in generi diversi, mai due volte nello stesso', () => {
      expect(() =>
        validaMappa({
          ...mappaValida(),
          addebiti: {
            ...sezione(),
            codifiche: [
              { genere: 'GRUPPO', legacy: '1', codice: '1' },
              { genere: 'CATEGORIA', legacy: '1', codice: '1' },
            ],
          },
        })
      ).not.toThrow()
    })

    it('codice di WasteFlow non valido, o dato personale nei testi legacy: rifiutati', () => {
      rifiutata({
        ...mappaValida(),
        addebiti: { ...sezione(), codifiche: [{ genere: 'GRUPPO', legacy: 'A', codice: '1234' }] },
      })
      rifiutata({
        ...mappaValida(),
        addebiti: {
          ...sezione(),
          codifiche: [{ genere: 'GRUPPO', legacy: 'RSSMRA80A01H501U', codice: '1' }],
        },
      })
      rifiutata({
        ...mappaValida(),
        addebiti: {
          ...sezione(),
          codifiche: [{ genere: 'GRUPPO', legacy: 'mario@esempio.it', codice: '1' }],
        },
      })
      rifiutata({
        ...mappaValida(),
        addebiti: { ...sezione(), codiciIva: [{ legacy: '22', codice: 'xx yy' }] },
      })
    })

    it('un gruppo del gestionale precedente puo avere spazi e una descrizione breve', () => {
      expect(() =>
        validaMappa({
          ...mappaValida(),
          addebiti: {
            ...sezione(),
            codifiche: [{ genere: 'GRUPPO', legacy: 'Servizi di raccolta', codice: '1' }],
          },
        })
      ).not.toThrow()
    })

    it('valori legacy con accenti, apostrofi, & e parentesi sono ammessi; i controlli no', () => {
      for (const legacy of [
        'Attività di trasporto',
        'Sabbia & ghiaia',
        'Rifiuti (speciali)',
        "L'altro",
      ]) {
        expect(() =>
          validaMappa({
            ...mappaValida(),
            addebiti: { ...sezione(), codifiche: [{ genere: 'GRUPPO', legacy, codice: '1' }] },
          })
        ).not.toThrow()
      }
      for (const legacy of ['a\nb', 'a\u0000b', 'a\tb', '<x>', ' x']) {
        rifiutata({
          ...mappaValida(),
          addebiti: { ...sezione(), codifiche: [{ genere: 'GRUPPO', legacy, codice: '1' }] },
        })
      }
    })

    it('IVA e condizioni duplicate per maiuscole sono rifiutate', () => {
      rifiutata({
        ...mappaValida(),
        addebiti: {
          ...sezione(),
          codiciIva: [
            { legacy: 'e1', codice: '22' },
            { legacy: 'E1', codice: '10' },
          ],
        },
      })
      rifiutata({
        ...mappaValida(),
        addebiti: {
          ...sezione(),
          condizioniPagamento: [
            { legacy: 'bb', codice: 'BB30' },
            { legacy: 'BB', codice: 'RB60' },
          ],
        },
      })
    })
  })

  describe('sezione facoltativa `contratti` (I12b)', () => {
    const sezione = () => ({
      condizioniPagamento: [{ legacy: 'BB30', codice: 'BB30' }],
      registriIva: [{ legacy: 'V1', codice: '01' }],
      categorieContratto: [{ legacy: '10', codice: '010' }],
      tipiContratto: [{ legacy: 'T1', codice: 'T01' }],
      codiciIva: [{ legacy: '22', codice: '22' }],
      codifiche: [{ genere: 'CATEGORIA', legacy: '10', codice: '10' }],
    })
    const con = (s: unknown) => ({ ...mappaValida(), contratti: s })

    it('una mappa senza la sezione resta valida e con la stessa impronta di prima', () => {
      const m = validaMappa(mappaValida())
      expect('contratti' in m).toBe(false)
      expect(improntaMappa(m)).toBe(improntaMappa(validaMappa(mappaValida())))
    })

    it('accetta la sezione, porta le codifiche a tre cifre e cambia l impronta', () => {
      const m = validaMappa(con(sezione()))
      expect(m.contratti?.codifiche[0].codice).toBe('010')
      expect(improntaMappa(m)).not.toBe(improntaMappa(validaMappa(mappaValida())))
    })

    it('schema chiuso: chiave mancante o non prevista, voci duplicate per maiuscole, genere non ammesso', () => {
      const { codifiche: _c, ...senza } = sezione()
      rifiutata(con(senza))
      rifiutata(con({ ...sezione(), altro: [] }))
      rifiutata(
        con({
          ...sezione(),
          registriIva: [
            { legacy: 'v1', codice: '01' },
            { legacy: 'V1', codice: '02' },
          ],
        })
      )
      rifiutata(con({ ...sezione(), codifiche: [{ genere: 'GRUPPO', legacy: '1', codice: '1' }] }))
    })

    it('dato personale nei valori legacy: rifiutato', () => {
      rifiutata(
        con({ ...sezione(), tipiContratto: [{ legacy: 'mario@esempio.it', codice: 'T01' }] })
      )
      rifiutata(
        con({ ...sezione(), registriIva: [{ legacy: 'V1', codice: 'testo libero lungo' }] })
      )
    })
  })
})
