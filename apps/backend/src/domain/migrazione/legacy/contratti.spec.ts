import {
  campoC3,
  decodificaApplicaA,
  decodificaCodiceRinnovo,
  decodificaDataCompatta,
  decodificaDataConguaglio,
  decodificaDecimaleIt,
  decodificaPeriodiLegacy,
  decodificaRinnovoAutomatico,
  decodificaScadenzaLegacy,
  decodificaScaglioniLegacy,
  decodificaStatoContratto,
  decodificaTipoQuantita,
  fineUltimoPeriodoConcluso,
  giornoDopo,
  marcatoriPregresso,
  menoDodiciMesi,
} from './contratti'

describe('decodifica dei contratti del gestionale precedente (I12b)', () => {
  it('date aaaammgg: vuoto e zeri sono nessuna data, una data inesistente e un errore', () => {
    expect(decodificaDataCompatta('20240229')).toEqual({ ok: true, valore: '2024-02-29' })
    expect(decodificaDataCompatta('')).toEqual({ ok: true, valore: null })
    expect(decodificaDataCompatta('00000000')).toEqual({ ok: true, valore: null })
    for (const v of ['20230229', '20241301', '2024-01-01', '240101']) {
      expect(decodificaDataCompatta(v)).toMatchObject({ ok: false, codice: 'DATA_NON_VALIDA' })
    }
  })

  it('periodi ddmm-ddmm; con il separatore finale; oltre 12 o una forma diversa e un errore', () => {
    expect(decodificaPeriodiLegacy('0101-3103;0104-3006;')).toEqual({
      ok: true,
      valore: [
        { giornoInizio: 1, meseInizio: 1, giornoFine: 31, meseFine: 3 },
        { giornoInizio: 1, meseInizio: 4, giornoFine: 30, meseFine: 6 },
      ],
    })
    expect(decodificaPeriodiLegacy('')).toEqual({ ok: true, valore: [] })
    expect(decodificaPeriodiLegacy('0101')).toMatchObject({ ok: false })
    expect(decodificaPeriodiLegacy(Array(13).fill('0101-3103').join(';'))).toMatchObject({
      ok: false,
    })
  })

  it('stato, rinnovo e codice di rinnovo (O -> S)', () => {
    expect(decodificaStatoContratto('')).toEqual({ ok: true, valore: 'ATTIVO' })
    expect(decodificaStatoContratto('1')).toEqual({ ok: true, valore: 'SOSPESO' })
    expect(decodificaStatoContratto('2')).toEqual({ ok: true, valore: 'SOSPESO_MOVIMENTI' })
    expect(decodificaStatoContratto('3')).toMatchObject({ ok: false })
    expect(decodificaRinnovoAutomatico('1')).toEqual({ ok: true, valore: true })
    expect(decodificaRinnovoAutomatico('x')).toMatchObject({ ok: false })
    expect(decodificaCodiceRinnovo('O')).toEqual({ ok: true, valore: 'S' })
    expect(decodificaCodiceRinnovo('s')).toEqual({ ok: true, valore: 'S' })
    expect(decodificaCodiceRinnovo('N')).toEqual({ ok: true, valore: 'N' })
    expect(decodificaCodiceRinnovo('')).toEqual({ ok: true, valore: null })
    expect(decodificaCodiceRinnovo('Q')).toMatchObject({ ok: false })
  })

  it('C3: campo per posizione 1-based', () => {
    expect(campoC3('a§b§ c', 3)).toBe('c')
    expect(campoC3('a§b', 9)).toBe('')
    expect(campoC3(null, 1)).toBe('')
  })

  it('importi it-IT in decimale esatto, senza number', () => {
    const d = (v: string, m = 6) => decodificaDecimaleIt(v, { decimaliMax: m, cifreIntereMax: 8 })
    expect(d('1.234,50')).toEqual({ ok: true, valore: '1234.5' })
    expect(d('0')).toEqual({ ok: true, valore: '0' })
    expect(d('00012,000')).toEqual({ ok: true, valore: '12' })
    expect(d('')).toEqual({ ok: true, valore: null })
    expect(d('12.5')).toMatchObject({ ok: false })
    expect(d('0,1234567')).toMatchObject({ ok: false })
    expect(d('123456789')).toMatchObject({ ok: false })
  })

  it('tipo quantita, applica a e data di conguaglio', () => {
    expect(decodificaTipoQuantita('P')).toEqual({ ok: true, valore: 'PESO_NETTO' })
    expect(decodificaTipoQuantita('X')).toEqual({ ok: true, valore: 'UNO' })
    expect(decodificaTipoQuantita('')).toMatchObject({ ok: false })
    expect(decodificaApplicaA('3')).toEqual({ ok: true, valore: 'PROGRESSIVO_DA_DATA' })
    expect(decodificaApplicaA('')).toEqual({ ok: true, valore: null })
    expect(decodificaApplicaA('9')).toMatchObject({ ok: false })
    expect(decodificaDataConguaglio('15-03')).toEqual({ ok: true, valore: { giorno: 15, mese: 3 } })
    expect(decodificaDataConguaglio('00-00')).toEqual({ ok: true, valore: null })
    expect(decodificaDataConguaglio('31-02')).toMatchObject({ ok: false })
  })

  describe('SPECIAL: sette fasce da cinque campi', () => {
    const fasce = (...f: string[][]): string => f.map(x => x.join('§')).join('§')
    it('legge le fasce per posizione, l ultima e oltre', () => {
      const v = fasce(
        ['1000', '0,10', '', '', 'A'],
        ['5000', '0,08', '10+5', '2', 'B'],
        ['', '', '', '', ''],
        ['', '', '', '', ''],
        ['', '', '', '', ''],
        ['', '', '', '', ''],
        ['', '0,05', '', '', 'A']
      )
      const e = decodificaScaglioniLegacy(v)
      expect(e).toEqual({
        ok: true,
        valore: [
          {
            ordine: 1,
            finoA: '1000',
            prezzo: '0.1',
            sconto: null,
            provvigione: null,
            tipoCalcolo: 'A',
          },
          {
            ordine: 2,
            finoA: '5000',
            prezzo: '0.08',
            sconto: '10+5',
            provvigione: '2',
            tipoCalcolo: 'B',
          },
          {
            ordine: 7,
            finoA: null,
            prezzo: '0.05',
            sconto: null,
            provvigione: null,
            tipoCalcolo: 'A',
          },
        ],
      })
    })
    it('una fascia con tipo o importo non validi rifiuta tutta la tabella', () => {
      expect(decodificaScaglioniLegacy('1000§0,1§§§Q')).toMatchObject({ ok: false })
      expect(decodificaScaglioniLegacy('1.5§0,1§§§A')).toMatchObject({ ok: false })
      expect(decodificaScaglioniLegacy(Array(40).fill('1').join('§'))).toMatchObject({ ok: false })
      expect(decodificaScaglioniLegacy('')).toEqual({ ok: true, valore: [] })
    })
  })

  it('scadenze ggmmaa: anno ?? = ogni anno, aa = 20aa', () => {
    expect(decodificaScadenzaLegacy('150326', 1)).toEqual({
      ok: true,
      valore: { ordine: 1, giorno: 15, mese: 3, anno: 2026 },
    })
    expect(decodificaScadenzaLegacy('3009??', 4)).toEqual({
      ok: true,
      valore: { ordine: 4, giorno: 30, mese: 9, anno: null },
    })
    expect(decodificaScadenzaLegacy('', 1)).toEqual({ ok: true, valore: null })
    expect(decodificaScadenzaLegacy('310226', 1)).toMatchObject({ ok: false })
    expect(decodificaScadenzaLegacy('1503', 1)).toMatchObject({ ok: false })
    // il 29/02 «ogni anno» e' una data valida (scivola al 28/02 negli anni non bisestili)
    expect(decodificaScadenzaLegacy('2902??', 1)).toMatchObject({ ok: true })
  })
})

describe('pregresso gia fatturato (I12b T3)', () => {
  const contratto = { dataInizio: '2024-01-01', dataFine: null, periodi: [] }
  const trimestrali = [
    { giornoInizio: 1, meseInizio: 1, giornoFine: 31, meseFine: 3 },
    { giornoInizio: 1, meseInizio: 4, giornoFine: 30, meseFine: 6 },
    { giornoInizio: 1, meseInizio: 7, giornoFine: 30, meseFine: 9 },
    { giornoInizio: 1, meseInizio: 10, giornoFine: 31, meseFine: 12 },
  ]
  const base = {
    tipo: 'F',
    quantitaFissa: null,
    scadenze: [],
    fatturate: new Map<number, boolean>(),
    contratto,
    dataTaglio: '2026-06-30',
  }

  it('date di servizio', () => {
    expect(giornoDopo('2026-06-30')).toBe('2026-07-01')
    expect(giornoDopo('2026-12-31')).toBe('2027-01-01')
    expect(menoDodiciMesi('2024-02-29')).toBe('2023-02-28')
    expect(menoDodiciMesi('2026-07-01')).toBe('2025-07-01')
  })

  it('canone: dal primo giorno del contratto al taglio, o alla fine se il contratto e chiuso prima', () => {
    expect(marcatoriPregresso(base).marcatori).toEqual([
      { tipo: 'PERIODO_CANONE', chiaveCompetenza: '2024-01-01/2026-06-30' },
    ])
    expect(
      marcatoriPregresso({
        ...base,
        contratto: { dataInizio: '2024-01-01', dataFine: '2025-12-31', periodi: [] },
      }).marcatori
    ).toEqual([{ tipo: 'PERIODO_CANONE', chiaveCompetenza: '2024-01-01/2025-12-31' }])
  })

  it('canone di un contratto che inizia dopo il taglio: nessun marcatore', () => {
    expect(
      marcatoriPregresso({
        ...base,
        contratto: { dataInizio: '2026-09-01', dataFine: null, periodi: [] },
      }).marcatori
    ).toEqual([])
  })

  it('solo gli addebiti fissi con quantita diversa da zero', () => {
    expect(marcatoriPregresso({ ...base, tipo: 'V' }).marcatori).toEqual([])
    expect(marcatoriPregresso({ ...base, tipo: 'CER' }).marcatori).toEqual([])
    expect(marcatoriPregresso({ ...base, quantitaFissa: '0' }).marcatori).toEqual([])
    expect(marcatoriPregresso({ ...base, quantitaFissa: '0.000' }).marcatori).toEqual([])
    expect(marcatoriPregresso({ ...base, quantitaFissa: '2' }).marcatori).toHaveLength(1)
  })

  it('scadenze «ogni anno»: fatturata = un marcatore per ogni occorrenza dal contratto al taglio; non fatturata no (e conta)', () => {
    const r = marcatoriPregresso({
      ...base,
      dataTaglio: '2026-12-31',
      scadenze: [
        { ordine: 1, giorno: 31, mese: 3, anno: null },
        { ordine: 2, giorno: 30, mese: 9, anno: null },
      ],
      fatturate: new Map([[2, true]]),
    })
    expect(r.marcatori.map(m => m.chiaveCompetenza)).toEqual([
      '2024-09-30',
      '2025-09-30',
      '2026-09-30',
    ])
    // 31/03 non fatturata: solo quella dei 12 mesi prima del taglio e' un arretrato recuperabile
    expect(r.scadenzeNonFatturate).toBe(1)
  })

  describe('canone a cavallo del taglio (M1)', () => {
    it('ultimo periodo concluso entro il taglio', () => {
      expect(fineUltimoPeriodoConcluso(trimestrali, '2026-05-15')).toBe('2026-03-31')
      expect(fineUltimoPeriodoConcluso(trimestrali, '2026-06-30')).toBe('2026-06-30')
      expect(fineUltimoPeriodoConcluso(trimestrali, '2026-12-31')).toBe('2026-12-31')
      expect(fineUltimoPeriodoConcluso([], '2026-05-15')).toBeNull()
      // un periodo annuale 01/07-30/06 con taglio a maggio: l'ultimo concluso e' quello dell'anno prima
      expect(
        fineUltimoPeriodoConcluso(
          [{ giornoInizio: 1, meseInizio: 7, giornoFine: 30, meseFine: 6 }],
          '2026-05-15'
        )
      ).toBe('2025-06-30')
    })

    it('il marcatore si ferma prima del periodo che attraversa il taglio', () => {
      const r = marcatoriPregresso({
        ...base,
        dataTaglio: '2026-05-15',
        contratto: { dataInizio: '2024-01-01', dataFine: null, periodi: trimestrali },
      })
      expect(r.marcatori).toEqual([
        { tipo: 'PERIODO_CANONE', chiaveCompetenza: '2024-01-01/2026-03-31' },
      ])
    })

    it('febbraio bisestile: il 28/02 di fine periodo vale 29/02', () => {
      const bimestrale = [{ giornoInizio: 1, meseInizio: 1, giornoFine: 28, meseFine: 2 }]
      expect(fineUltimoPeriodoConcluso(bimestrale, '2028-03-10')).toBe('2028-02-29')
      expect(fineUltimoPeriodoConcluso(bimestrale, '2026-03-10')).toBe('2026-02-28')
    })
  })

  it('scadenza con anno fatturata in anticipo dopo il taglio: marcatore; fuori finestra non fatturata: nulla', () => {
    const r = marcatoriPregresso({
      ...base,
      scadenze: [
        { ordine: 1, giorno: 15, mese: 1, anno: 2025 },
        { ordine: 2, giorno: 31, mese: 12, anno: 2026 },
      ],
      fatturate: new Map([[2, true]]),
    })
    expect(r.marcatori).toEqual([{ tipo: 'SCADENZA_FISSO', chiaveCompetenza: '2026-12-31' }])
    expect(r.scadenzeNonFatturate).toBe(0) // 2025-01-15 e' prima della finestra: nessun arretrato recuperabile
  })

  it('una scadenza fuori dal contratto non produce marcatori', () => {
    const r = marcatoriPregresso({
      ...base,
      contratto: { dataInizio: '2026-01-01', dataFine: '2026-06-30', periodi: [] },
      scadenze: [{ ordine: 1, giorno: 30, mese: 9, anno: null }],
      fatturate: new Map([[1, true]]),
    })
    expect(r.marcatori).toEqual([])
  })
})
