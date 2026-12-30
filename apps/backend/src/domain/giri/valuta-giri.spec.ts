import { creaGeneratore } from '../../test-support/generatore-casuale'
import {
  autista,
  blocco,
  inputGiri,
  inputGiriCasuale,
  mezzo,
  ritiro,
} from '../../test-support/giri-di-test'
import { distanzeInLineaDAria } from './distanze'
import { pianificaGiri } from './pianifica-giri'
import type { Assegnazione, InputPianificazione } from './tipi'
import { valutaGiri, verificaAssegnazione } from './valuta-giri'

type GiroAssegnato = Assegnazione['giri'][number]
const giro = (
  automezzoId: string,
  autistaId: string | null,
  ...ritiroIds: string[]
): GiroAssegnato => ({ automezzoId, autistaId, ritiroIds })

const valuta = (campi: Partial<InputPianificazione>, ...giri: GiroAssegnato[]) =>
  valutaGiri(inputGiri(campi), { giri }, distanzeInLineaDAria)

describe('valutaGiri', () => {
  const mezzi = [mezzo('M1', { adr: true }), mezzo('M2')]
  const autisti = [autista('A1', { adrValido: true }), autista('A2')]
  const base = { mezzi, autisti, ritiri: [ritiro('R1'), ritiro('R2')] }

  it("tiene l'ordine ricevuto, anche se peggiore", () => {
    const { proposta, errori } = valuta(
      {
        ...base,
        ritiri: [
          ritiro('R1', { punto: { lat: 42, lon: 12.5 } }),
          ritiro('R2', { punto: { lat: 43, lon: 12.5 }, fascia: 'POMERIGGIO' }),
          ritiro('R3', { punto: { lat: 42.5, lon: 12.5 }, fascia: 'MATTINA' }),
        ],
      },
      giro('M2', 'A2', 'R2', 'R1', 'R3')
    )
    expect(errori).toEqual([])
    expect(proposta.giri[0].tappe.map(t => [t.ordine, t.ritiroId])).toEqual([
      [1, 'R2'],
      [2, 'R1'],
      [3, 'R3'],
    ])
    // 1.1 + 1 + 0.5 + 0.6 gradi di latitudine
    expect(proposta.kmTotali).toBe(355.8)
  })

  it('ritiro ADR su mezzo o autista non abilitato', () => {
    const conAdr = { ...base, ritiri: [ritiro('R1', { adr: true })] }
    expect(valuta(conAdr, giro('M2', 'A1', 'R1')).errori).toEqual([
      { codice: 'ADR_MEZZO', ritiroId: 'R1', automezzoId: 'M2' },
    ])
    expect(valuta(conAdr, giro('M1', 'A2', 'R1')).errori).toEqual([
      { codice: 'ADR_AUTISTA', ritiroId: 'R1', autistaId: 'A2' },
    ])
    expect(valuta(conAdr, giro('M1', 'A1', 'R1')).errori).toEqual([])
  })

  it('un ritiro ADR bloccato non è esente', () => {
    const { errori } = valuta(
      {
        ...base,
        ritiri: [ritiro('R1', { adr: true, blocco: blocco({ automezzoId: 'M2' }) })],
      },
      giro('M2', 'A1', 'R1')
    )
    expect(errori.map(e => e.codice)).toEqual(['ADR_MEZZO'])
  })

  it('carico oltre la portata: avviso, nessun errore', () => {
    const { proposta, errori } = valuta(
      { ...base, ritiri: [ritiro('R1', { kg: 800 }), ritiro('R2', { kg: 800 })] },
      giro('M2', 'A2', 'R1', 'R2')
    )
    expect(errori).toEqual([])
    expect(proposta.giri[0]).toMatchObject({ caricoKg: 1600, avvisi: ['PORTATA_SUPERATA'] })
  })

  it('stesso ritiro in due giri: RITIRO_DUPLICATO, contato una volta sola', () => {
    const { proposta, errori } = valuta(base, giro('M1', 'A1', 'R1'), giro('M2', 'A2', 'R2', 'R1'))
    expect(errori).toEqual([{ codice: 'RITIRO_DUPLICATO', ritiroId: 'R1', automezzoId: 'M2' }])
    expect(proposta.giri.map(g => g.tappe.map(t => t.ritiroId))).toEqual([['R1'], ['R2']])
    expect(proposta.nonAssegnati).toEqual([])
  })

  it('stesso mezzo o stesso autista in due giri', () => {
    const { errori } = valuta(base, giro('M2', 'A2', 'R1'), giro('M2', 'A2', 'R2'))
    expect(errori).toEqual([
      { codice: 'MEZZO_DUPLICATO', automezzoId: 'M2' },
      { codice: 'AUTISTA_DUPLICATO', automezzoId: 'M2', autistaId: 'A2' },
    ])
  })

  it.each([
    ['A2', ['AUTISTI_DIVERSI_NEI_BLOCCATI']],
    ['A1', []],
    [null, ['SENZA_AUTISTA']],
  ])(
    'tappa bloccata già di A1, giro con autista %p: avvisi %p, nessun errore',
    (scelto, avvisi) => {
      const fermo = ritiro('R1', { blocco: blocco({ automezzoId: 'M2', autistaId: 'A1' }) })
      const { proposta, errori } = valuta({ ...base, ritiri: [fermo] }, giro('M2', scelto, 'R1'))
      expect(errori).toEqual([])
      expect(proposta.giri[0].avvisi).toEqual(avvisi)
    }
  )

  describe('stesso autista in due giri', () => {
    const fir = (id: string, automezzoId: string) =>
      ritiro(id, { blocco: blocco({ motivo: 'FIR', automezzoId, autistaId: 'A1' }) })
    const conFir = { mezzi, autisti, ritiri: [fir('R1', 'M1'), fir('R2', 'M2'), ritiro('R3')] }

    it('tutte le tappe bloccate: avviso su ogni giro, nessun errore (R19)', () => {
      const { proposta, errori } = valuta(conFir, giro('M1', 'A1', 'R1'), giro('M2', 'A1', 'R2'))
      expect(errori).toEqual([])
      expect(proposta.giri.map(g => g.avvisi)).toEqual([
        ['AUTISTA_IN_PIU_GIRI'],
        ['AUTISTA_IN_PIU_GIRI'],
      ])
    })

    const mano = (id: string, automezzoId: string, autistaId: string | null) =>
      ritiro(id, { blocco: blocco({ automezzoId, autistaId }) })

    it('un MANUALE senza autista lo riceverebbe alla conferma: errore (R23)', () => {
      const ritiri = [fir('R1', 'M1'), mano('R2', 'M2', null)]
      const { proposta, errori } = valuta(
        { mezzi, autisti, ritiri },
        giro('M1', 'A1', 'R1'),
        giro('M2', 'A1', 'R2')
      )
      expect(errori).toEqual([{ codice: 'AUTISTA_DUPLICATO', automezzoId: 'M2', autistaId: 'A1' }])
      expect(proposta.giri.flatMap(g => g.avvisi)).toEqual([])
    })

    it('MANUALE con autista e FIR senza autista non ricevono niente: solo avviso', () => {
      const senza = ritiro('R3', { blocco: blocco({ motivo: 'FIR', automezzoId: 'M2' }) })
      const ritiri = [fir('R1', 'M1'), mano('R2', 'M2', 'A1'), senza]
      const { errori } = valuta(
        { mezzi, autisti, ritiri },
        giro('M1', 'A1', 'R1'),
        giro('M2', 'A1', 'R2', 'R3')
      )
      expect(errori).toEqual([])
    })

    it.each([
      [['R1', 'R3'], ['R2']],
      [['R1'], ['R2', 'R3']],
    ])('una tappa libera in uno dei due giri (%p, %p): errore', (uno, due) => {
      const { proposta, errori } = valuta(
        conFir,
        giro('M1', 'A1', ...uno),
        giro('M2', 'A1', ...due)
      )
      expect(errori).toEqual([{ codice: 'AUTISTA_DUPLICATO', automezzoId: 'M2', autistaId: 'A1' }])
      expect(proposta.giri.flatMap(g => g.avvisi)).toEqual([])
    })
  })

  it('una tappa prima di un ritiro fermo al primo posto: errore, la distinta non lo rispetterebbe', () => {
    const fermo = ritiro('R1', { blocco: blocco({ automezzoId: 'M2', ordineGiro: 1 }) })
    const ritiri = [fermo, ritiro('R2')]
    expect(valuta({ ...base, ritiri }, giro('M2', 'A2', 'R2', 'R1')).errori).toEqual([
      { codice: 'ORDINE_BLOCCATO_IMPOSSIBILE', ritiroId: 'R1', automezzoId: 'M2' },
    ])
    expect(valuta({ ...base, ritiri }, giro('M2', 'A2', 'R1', 'R2')).errori).toEqual([])
  })

  it.each([
    ['FIR', null, 'A2', ['FIR_SENZA_ORDINE_O_AUTISTA']],
    ['FIR', 1, null, ['FIR_SENZA_ORDINE_O_AUTISTA']],
    ['FIR', 1, 'A2', []],
    ['MANUALE', null, null, []],
  ] as const)(
    'blocco %s con ordine %p e autista %p: avvisi %p',
    (motivo, ordineGiro, au, attesi) => {
      const suo = blocco({ motivo, automezzoId: 'M2', autistaId: au, ordineGiro })
      const { proposta } = valuta(
        { ...base, ritiri: [ritiro('R1', { blocco: suo })] },
        giro('M2', 'A2', 'R1')
      )
      expect(proposta.giri[0].tappe[0].avvisi).toEqual(attesi)
    }
  )

  it('verificaAssegnazione: stessi giri ed errori, senza i motivi degli omessi', () => {
    const input = inputGiri(base)
    const assegnazione = { giri: [giro('M2', 'A2', 'R1'), giro('M9', null)] }
    const { proposta, errori } = valutaGiri(input, assegnazione, distanzeInLineaDAria)
    expect(errori).toHaveLength(1)
    expect(verificaAssegnazione(input, assegnazione, distanzeInLineaDAria)).toEqual({
      giri: proposta.giri,
      errori,
    })
  })

  it('identificativi sconosciuti', () => {
    const { proposta, errori } = valuta(base, giro('M9', 'A1', 'R1'), giro('M2', 'A9', 'R2', 'R9'))
    expect(errori).toEqual([
      { codice: 'MEZZO_SCONOSCIUTO', automezzoId: 'M9' },
      { codice: 'AUTISTA_SCONOSCIUTO', automezzoId: 'M2', autistaId: 'A9' },
      { codice: 'RITIRO_SCONOSCIUTO', ritiroId: 'R9', automezzoId: 'M2' },
    ])
    // Il ritiro del giro senza mezzo valido non sparisce.
    expect(proposta.giri.map(g => g.automezzoId)).toEqual(['M2'])
    expect(proposta.nonAssegnati).toEqual([{ ritiroId: 'R1', motivo: 'NESSUN_MEZZO_O_AUTISTA' }])
  })

  it('trasportatore diverso, per il ritiro e per l’autista', () => {
    const { errori } = valuta(
      {
        ...base,
        autisti: [autista('A2', { trasportatoreId: 'T2' })],
        ritiri: [ritiro('R1', { trasportatoreId: 'T2' })],
      },
      giro('M2', 'A2', 'R1')
    )
    expect(errori).toEqual([
      { codice: 'TRASPORTATORE_DIVERSO', automezzoId: 'M2', autistaId: 'A2' },
      { codice: 'TRASPORTATORE_DIVERSO', ritiroId: 'R1', automezzoId: 'M2' },
    ])
  })

  it('senza autista: errore solo se ci sono tappe non bloccate', () => {
    const libero = valuta(base, giro('M2', null, 'R1'))
    expect(libero.errori).toEqual([{ codice: 'AUTISTA_MANCANTE', automezzoId: 'M2' }])
    expect(libero.proposta.giri[0].avvisi).toEqual(['SENZA_AUTISTA'])

    const fermo = valuta(
      { ...base, ritiri: [ritiro('R1', { blocco: blocco({ automezzoId: 'M2' }) })] },
      giro('M2', null, 'R1')
    )
    expect(fermo.errori).toEqual([])
    expect(fermo.proposta.giri[0].avvisi).toEqual(['SENZA_AUTISTA'])
  })

  it('i ritiri omessi finiscono fra i non assegnati con il loro motivo', () => {
    const { proposta, errori } = valuta(
      {
        ...base,
        ritiri: [
          ritiro('R4'),
          ritiro('R3', { kg: 9000 }),
          ritiro('R2', { punto: null }),
          ritiro('R1'),
        ],
      },
      giro('M2', 'A2', 'R1')
    )
    expect(errori).toEqual([])
    expect(proposta.nonAssegnati).toEqual([
      { ritiroId: 'R2', motivo: 'COORDINATE_MANCANTI' },
      { ritiroId: 'R3', motivo: 'PORTATA' },
      { ritiroId: 'R4', motivo: 'TOLTO_A_MANO' },
    ])
  })

  it('TOLTO_A_MANO solo per i ritiri liberi: un bloccato omesso non lo riceve', () => {
    const { proposta } = valuta({
      ...base,
      ritiri: [
        ritiro('R1'),
        ritiro('R2', { blocco: blocco({ automezzoId: 'M2', autistaId: 'A2' }) }),
        ritiro('R3', { blocco: blocco() }),
      ],
    })
    expect(proposta.nonAssegnati).toEqual([
      { ritiroId: 'R1', motivo: 'TOLTO_A_MANO' },
      { ritiroId: 'R2', motivo: 'NESSUN_MEZZO_O_AUTISTA' },
      { ritiroId: 'R3', motivo: 'BLOCCATO_SENZA_MEZZO' },
    ])
  })

  it('un ritiro omesso che nessun mezzo può prendere tiene il motivo oggettivo', () => {
    const ritiri = [ritiro('R1'), ritiro('R2', { adr: true })]
    expect(valuta({ ritiri, autisti }).proposta.nonAssegnati).toEqual([
      { ritiroId: 'R1', motivo: 'NESSUN_MEZZO_O_AUTISTA' },
      { ritiroId: 'R2', motivo: 'NESSUN_MEZZO_O_AUTISTA' },
    ])
    expect(valuta({ ritiri, autisti, mezzi: [mezzo('M2')] }).proposta.nonAssegnati).toEqual([
      { ritiroId: 'R1', motivo: 'TOLTO_A_MANO' },
      { ritiroId: 'R2', motivo: 'ADR' },
    ])
  })

  it.each([
    ['libero', null],
    ['bloccato', blocco({ automezzoId: 'M2', autistaId: 'A2' })],
  ])('un ritiro %s senza coordinate messo in un giro: non assegnato, non tappa', (_, suo) => {
    const { proposta, errori } = valuta(
      {
        ...base,
        ritiri: [
          ritiro('R1', { punto: { lat: 42.9, lon: 12.5 } }),
          ritiro('R2', { punto: null, blocco: suo }),
        ],
      },
      giro('M2', 'A2', 'R2', 'R1')
    )
    expect(errori).toEqual([])
    expect(proposta.giri[0].tappe.map(t => [t.ordine, t.ritiroId])).toEqual([[1, 'R1']])
    expect(proposta.giri[0].caricoKg).toBe(100)
    expect(proposta.nonAssegnati).toEqual([{ ritiroId: 'R2', motivo: 'COORDINATE_MANCANTI' }])
  })

  it('un giro svuotato resta, a zero km', () => {
    const { proposta, errori } = valuta({ ...base, ritiri: [] }, giro('M2', 'A2'))
    expect(errori).toEqual([])
    expect(proposta.giri[0]).toMatchObject({ tappe: [], caricoKg: 0, km: 0 })
  })

  it('rivalutare una proposta intatta la restituisce identica e senza errori (50 input)', () => {
    const g = creaGeneratore(99)
    for (let caso = 0; caso < 50; caso++) {
      const input = inputGiriCasuale(g)
      const proposta = pianificaGiri(input, distanzeInLineaDAria)
      const esito = valutaGiri(
        input,
        {
          giri: proposta.giri.map(x => ({
            automezzoId: x.automezzoId,
            autistaId: x.autistaId,
            ritiroIds: x.tappe.map(t => t.ritiroId),
          })),
        },
        distanzeInLineaDAria
      )
      expect(esito.proposta).toEqual(proposta)
      expect(esito.errori).toEqual([])
    }
  })
})
