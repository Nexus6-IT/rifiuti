import { creaGeneratore } from '../../test-support/generatore-casuale'
import {
  DEPOSITO,
  autista,
  blocco,
  inputGiri,
  inputGiriCasuale,
  mezzo,
  ritiro,
} from '../../test-support/giri-di-test'
import { distanzeInLineaDAria } from './distanze'
import { pianificaGiri } from './pianifica-giri'
import type { InputPianificazione, PropostaGiri } from './tipi'

const pianifica = (campi: Partial<InputPianificazione>) =>
  pianificaGiri(inputGiri(campi), distanzeInLineaDAria)

/** { mezzo: [ritiri in ordine] } */
const perMezzo = (p: PropostaGiri) =>
  Object.fromEntries(p.giri.map(g => [g.automezzoId, g.tappe.map(t => t.ritiroId)]))
const tappaDi = (p: PropostaGiri, id: string) =>
  p.giri.flatMap(g => g.tappe).find(t => t.ritiroId === id)

describe('pianificaGiri', () => {
  it('senza ritiri: proposta vuota', () => {
    expect(pianifica({ mezzi: [mezzo('M1')], autisti: [autista('A1')] })).toEqual({
      giri: [],
      nonAssegnati: [],
      kmTotali: 0,
    })
  })

  describe('portata', () => {
    it('due ritiri da 800 kg su mezzi da 1000: due giri', () => {
      const p = pianifica({
        mezzi: [mezzo('M1'), mezzo('M2')],
        autisti: [autista('A1'), autista('A2')],
        ritiri: [ritiro('R1', { kg: 800 }), ritiro('R2', { kg: 800 })],
      })
      expect(perMezzo(p)).toEqual({ M1: ['R1'], M2: ['R2'] })
      expect(p.giri.map(g => g.caricoKg)).toEqual([800, 800])
      expect(p.nonAssegnati).toEqual([])
    })

    it('un ritiro da 1500 kg con soli mezzi da 1000: PORTATA', () => {
      const p = pianifica({
        mezzi: [mezzo('M1')],
        autisti: [autista('A1')],
        ritiri: [ritiro('R1', { kg: 1500 })],
      })
      expect(p.giri).toEqual([])
      expect(p.nonAssegnati).toEqual([{ ritiroId: 'R1', motivo: 'PORTATA' }])
    })

    it('un mezzo senza portata accetta, con avviso', () => {
      const p = pianifica({
        mezzi: [mezzo('M1', { portataKg: null })],
        autisti: [autista('A1')],
        ritiri: [ritiro('R1', { kg: 1500 })],
      })
      expect(perMezzo(p)).toEqual({ M1: ['R1'] })
      expect(p.giri[0].avvisi).toEqual(['PORTATA_SCONOSCIUTA'])
    })

    it('un carico pari alla portata ci sta, anche con i decimali', () => {
      // 0.1 + 0.2 supera 0.3 in virgola mobile
      const p = pianifica({
        mezzi: [mezzo('M1', { portataKg: 0.3 })],
        autisti: [autista('A1')],
        ritiri: [ritiro('R1', { kg: 0.1 }), ritiro('R2', { kg: 0.2 })],
      })
      expect(p.nonAssegnati).toEqual([])
      expect(p.giri[0]).toMatchObject({ caricoKg: 0.3, avvisi: [] })
    })
  })

  describe('adr', () => {
    const adr = ritiro('R1', { adr: true })

    it('mezzo ADR ma autista senza ADR valido: ADR', () => {
      const p = pianifica({
        mezzi: [mezzo('M1', { adr: true })],
        autisti: [autista('A1')],
        ritiri: [adr],
      })
      expect(p.nonAssegnati).toEqual([{ ritiroId: 'R1', motivo: 'ADR' }])
      expect(p.giri).toEqual([])
    })

    it('autista ADR ma nessun mezzo ADR: ADR', () => {
      const p = pianifica({
        mezzi: [mezzo('M1')],
        autisti: [autista('A1', { adrValido: true })],
        ritiri: [adr],
      })
      expect(p.nonAssegnati).toEqual([{ ritiroId: 'R1', motivo: 'ADR' }])
    })

    it('con autista valido va sul mezzo ADR', () => {
      const p = pianifica({
        mezzi: [mezzo('M1'), mezzo('M2', { adr: true })],
        autisti: [autista('A1'), autista('A2', { adrValido: true })],
        ritiri: [adr],
      })
      expect(perMezzo(p)).toEqual({ M2: ['R1'] })
      expect(p.giri[0].autistaId).toBe('A2')
    })

    it('un ritiro non ADR lascia liberi mezzo e autista ADR', () => {
      const p = pianifica({
        mezzi: [mezzo('M1', { adr: true }), mezzo('M2')],
        autisti: [autista('A1', { adrValido: true }), autista('A2')],
        ritiri: [ritiro('R1')],
      })
      expect(perMezzo(p)).toEqual({ M2: ['R1'] })
      expect(p.giri[0].autistaId).toBe('A2')
    })

    it('un ritiro ADR bloccato su un mezzo non ADR non entra nella proposta', () => {
      const p = pianifica({
        mezzi: [mezzo('M1')],
        autisti: [autista('A1', { adrValido: true })],
        ritiri: [ritiro('R1', { adr: true, blocco: blocco({ automezzoId: 'M1' }) })],
      })
      expect(p.giri).toEqual([])
      expect(p.nonAssegnati).toEqual([{ ritiroId: 'R1', motivo: 'ADR' }])
    })

    it('un ritiro ADR bloccato su un autista non abilitato non entra, gli altri bloccati restano', () => {
      const p = pianifica({
        mezzi: [mezzo('M1', { adr: true })],
        autisti: [autista('A1'), autista('A2', { adrValido: true })],
        ritiri: [
          ritiro('R1', {
            adr: true,
            blocco: blocco({ automezzoId: 'M1', autistaId: 'A1', ordineGiro: 1 }),
          }),
          ritiro('R2', { blocco: blocco({ automezzoId: 'M1', autistaId: 'A1', ordineGiro: 2 }) }),
          // Il suo autista e' abilitato, ma il giro lo guida A1.
          ritiro('R3', {
            adr: true,
            blocco: blocco({ automezzoId: 'M1', autistaId: 'A2', ordineGiro: 3 }),
          }),
        ],
      })
      expect(perMezzo(p)).toEqual({ M1: ['R2'] })
      expect(p.giri[0].autistaId).toBe('A1')
      expect(p.nonAssegnati).toEqual([
        { ritiroId: 'R1', motivo: 'ADR' },
        { ritiroId: 'R3', motivo: 'ADR' },
      ])
    })
  })

  describe('adr: cambio di autista su un giro già aperto', () => {
    const mezzi = [mezzo('M1', { adr: true })]
    const autisti = [autista('A1', { adrValido: true }), autista('A2')]
    const r2 = ritiro('R2', { zonaId: 'Z2', adr: true })

    it('il mezzo ADR è già aperto con un autista non ADR: subentra quello ADR libero', () => {
      const p = pianifica({ mezzi, autisti, ritiri: [ritiro('R1', { zonaId: 'Z1' }), r2] })
      expect(p.nonAssegnati).toEqual([])
      expect(p.giri).toHaveLength(1)
      expect(p.giri[0]).toMatchObject({ automezzoId: 'M1', autistaId: 'A1', caricoKg: 200 })
    })

    it("l'autista sostituito torna libero per un altro mezzo", () => {
      const p = pianifica({
        mezzi: [...mezzi, mezzo('M2', { portataKg: 2000, zonePreferite: ['Z3'] })],
        autisti,
        ritiri: [
          ritiro('R1', { zonaId: 'Z1', kg: 900, blocco: blocco({ automezzoId: 'M1' }) }),
          r2,
          ritiro('R3', { zonaId: 'Z3', kg: 1500 }),
        ],
      })
      expect(p.nonAssegnati).toEqual([])
      expect(p.giri.map(x => [x.automezzoId, x.autistaId])).toEqual([
        ['M1', 'A1'],
        ['M2', 'A2'],
      ])
    })

    it("l'autista scelto a mano non si sostituisce: il ritiro resta fuori con motivo ADR", () => {
      const p = pianifica({
        mezzi,
        autisti,
        ritiri: [ritiro('R1', { blocco: blocco({ automezzoId: 'M1', autistaId: 'A2' }) }), r2],
      })
      expect(perMezzo(p)).toEqual({ M1: ['R1'] })
      expect(p.giri[0].autistaId).toBe('A2')
      expect(p.nonAssegnati).toEqual([{ ritiroId: 'R2', motivo: 'ADR' }])
    })

    it('il mezzo ADR è pieno: il cambio di autista non basta, il motivo non è ADR', () => {
      const p = pianifica({
        mezzi,
        autisti,
        ritiri: [ritiro('R1', { zonaId: 'Z1', kg: 950 }), r2],
      })
      expect(p.giri[0].autistaId).toBe('A2')
      expect(p.nonAssegnati).toEqual([{ ritiroId: 'R2', motivo: 'NESSUN_MEZZO_O_AUTISTA' }])
    })
  })

  describe('meno mezzi prima', () => {
    it('tre ritiri leggeri vicini, tre mezzi e tre autisti: un solo giro', () => {
      const p = pianifica({
        mezzi: [mezzo('M1'), mezzo('M2'), mezzo('M3')],
        autisti: [autista('A1'), autista('A2'), autista('A3')],
        ritiri: [ritiro('R1'), ritiro('R2'), ritiro('R3')],
      })
      expect(p.giri).toHaveLength(1)
      expect(p.giri[0].tappe).toHaveLength(3)
    })

    it('un giro che entra per intero in un altro aperto dopo sparisce', () => {
      // R1 (zona Z1) apre il piccolo, preferito; R2 (Z2) non ci sta e apre il grande, che li contiene entrambi.
      const p = pianifica({
        mezzi: [
          mezzo('PICCOLO', { portataKg: 500, zonePreferite: ['Z1'] }),
          mezzo('GRANDE', { portataKg: 3000 }),
        ],
        autisti: [autista('A1'), autista('A2')],
        ritiri: [ritiro('R1', { kg: 400, zonaId: 'Z1' }), ritiro('R2', { kg: 900, zonaId: 'Z2' })],
      })
      expect(p.giri.map(g => g.automezzoId)).toEqual(['GRANDE'])
      expect(p.giri[0].caricoKg).toBe(1300)
    })

    it('il mezzo liberato dalla riduzione serve un ritiro rimasto fuori', () => {
      // R1 apre P (preferito), R2 apre G, R3 non entra ne' in P (500) ne' in G (900 + 600 > 1400) e non
      // ha mezzi liberi. Poi R1 passa su G e P si libera.
      const p = pianifica({
        mezzi: [
          mezzo('P', { portataKg: 700, zonePreferite: ['Z1'] }),
          mezzo('G', { portataKg: 1400 }),
        ],
        autisti: [autista('A1'), autista('A2')],
        ritiri: [
          ritiro('R1', { kg: 500, zonaId: 'Z1' }),
          ritiro('R2', { kg: 900, zonaId: 'Z2' }),
          ritiro('R3', { kg: 600, zonaId: 'Z3' }),
        ],
      })
      expect(p.nonAssegnati).toEqual([])
      expect(perMezzo(p)).toEqual({ G: ['R1', 'R2'], P: ['R3'] })
    })
  })

  describe('zone', () => {
    it('ogni mezzo prende la zona per cui è preferito', () => {
      const p = pianifica({
        mezzi: [mezzo('M1', { zonePreferite: ['Z2'] }), mezzo('M2', { zonePreferite: ['Z1'] })],
        autisti: [autista('A1'), autista('A2')],
        ritiri: [
          ritiro('R1', { kg: 500, zonaId: 'Z1' }),
          ritiro('R2', { kg: 500, zonaId: 'Z2' }),
          ritiro('R3', { kg: 500, zonaId: 'Z1' }),
          ritiro('R4', { kg: 500, zonaId: 'Z2' }),
        ],
      })
      expect(perMezzo(p)).toEqual({ M1: ['R2', 'R4'], M2: ['R1', 'R3'] })
      expect(p.giri.flatMap(g => g.tappe.flatMap(t => t.avvisi))).toEqual([])
    })

    it('fuori dal giorno della zona: avviso, ma assegnato', () => {
      const p = pianifica({
        mezzi: [mezzo('M1')],
        autisti: [autista('A1')],
        ritiri: [ritiro('R1', { zonaId: 'Z1', fuoriGiornoZona: true })],
      })
      expect(tappaDi(p, 'R1')?.avvisi).toEqual(['FUORI_GIORNO_ZONA'])
    })

    it('mezzo con preferenze su una zona diversa: avviso; ritiro senza zona: nessun avviso', () => {
      const p = pianifica({
        mezzi: [mezzo('M1', { zonePreferite: ['Z2'] })],
        autisti: [autista('A1')],
        ritiri: [ritiro('R1', { zonaId: 'Z1' }), ritiro('R2')],
      })
      expect(tappaDi(p, 'R1')?.avvisi).toEqual(['MEZZO_NON_PREFERITO_PER_ZONA'])
      expect(tappaDi(p, 'R2')?.avvisi).toEqual([])
    })
  })

  describe('bloccati', () => {
    const mezzi = [mezzo('A'), mezzo('B')]
    const autisti = [autista('A1'), autista('A2')]

    it.each(['MANUALE', 'FIR'] as const)(
      '%s sul mezzo B con ordine 2: resta su B in posizione 2',
      motivo => {
        const p = pianifica({
          mezzi,
          autisti,
          ritiri: [
            ritiro('R1'),
            ritiro('R2'),
            ritiro('R9', {
              blocco: blocco({ motivo, automezzoId: 'B', autistaId: 'A2', ordineGiro: 2 }),
            }),
          ],
        })
        expect(p.giri).toHaveLength(1)
        expect(p.giri[0]).toMatchObject({ automezzoId: 'B', autistaId: 'A2' })
        expect(p.giri[0].tappe[1]).toEqual({
          ritiroId: 'R9',
          ordine: 2,
          bloccata: true,
          avvisi: [],
        })
      }
    )

    it.each(['MANUALE', 'FIR'] as const)('%s senza mezzo: BLOCCATO_SENZA_MEZZO', motivo => {
      const p = pianifica({
        mezzi,
        autisti,
        ritiri: [ritiro('R1', { blocco: blocco({ motivo, autistaId: 'A1' }) })],
      })
      expect(p.nonAssegnati).toEqual([{ ritiroId: 'R1', motivo: 'BLOCCATO_SENZA_MEZZO' }])
    })

    it('su un mezzo non disponibile o di un altro trasportatore: BLOCCATO_SENZA_MEZZO', () => {
      const p = pianifica({
        mezzi: [mezzo('ALTRUI', { trasportatoreId: 'T2' })],
        autisti,
        ritiri: [
          ritiro('R1', { blocco: blocco({ automezzoId: 'ALTRUI' }) }),
          ritiro('R2', { blocco: blocco({ automezzoId: 'ASSENTE' }) }),
        ],
      })
      expect(p.giri).toEqual([])
      expect(p.nonAssegnati.map(n => n.motivo)).toEqual([
        'BLOCCATO_SENZA_MEZZO',
        'BLOCCATO_SENZA_MEZZO',
      ])
    })

    it('ordine oltre la lunghezza del giro: in coda con avviso', () => {
      const p = pianifica({
        mezzi,
        autisti,
        ritiri: [ritiro('R1', { blocco: blocco({ automezzoId: 'B', ordineGiro: 7 }) })],
      })
      expect(p.giri[0].tappe).toEqual([
        { ritiroId: 'R1', ordine: 1, bloccata: true, avvisi: ['ORDINE_BLOCCATO_SPOSTATO'] },
      ])
    })

    it('autisti diversi fra i bloccati: vince ordine minore, con avviso', () => {
      const p = pianifica({
        mezzi,
        autisti,
        ritiri: [
          ritiro('R1', { blocco: blocco({ automezzoId: 'B', autistaId: 'A1', ordineGiro: 2 }) }),
          ritiro('R2', { blocco: blocco({ automezzoId: 'B', autistaId: 'A2', ordineGiro: 1 }) }),
        ],
      })
      expect(p.giri[0].autistaId).toBe('A2')
      expect(p.giri[0].avvisi).toEqual(['AUTISTI_DIVERSI_NEI_BLOCCATI'])
    })

    it('senza autista nei bloccati ne prende uno libero, mai quello scelto a mano per un altro mezzo', () => {
      const p = pianifica({
        mezzi,
        autisti,
        ritiri: [
          ritiro('R1', { blocco: blocco({ automezzoId: 'A' }) }),
          ritiro('R2', { blocco: blocco({ automezzoId: 'B', autistaId: 'A1' }) }),
        ],
      })
      expect(p.giri.map(g => [g.automezzoId, g.autistaId])).toEqual([
        ['A', 'A2'],
        ['B', 'A1'],
      ])
    })

    it('nessun autista libero: SENZA_AUTISTA, e i ritiri liberi non ci salgono', () => {
      const p = pianifica({
        mezzi,
        autisti: [],
        ritiri: [ritiro('R1', { blocco: blocco({ automezzoId: 'A' }) }), ritiro('R2')],
      })
      expect(perMezzo(p)).toEqual({ A: ['R1'] })
      expect(p.giri[0]).toMatchObject({ autistaId: null, avvisi: ['SENZA_AUTISTA'] })
      expect(p.nonAssegnati).toEqual([{ ritiroId: 'R2', motivo: 'NESSUN_MEZZO_O_AUTISTA' }])
    })

    it("l'autista scelto a mano non è disponibile: SENZA_AUTISTA, non un sostituto in silenzio", () => {
      const p = pianifica({
        mezzi,
        autisti,
        ritiri: [ritiro('R1', { blocco: blocco({ automezzoId: 'A', autistaId: 'ASSENTE' }) })],
      })
      expect(p.giri[0]).toMatchObject({ autistaId: null, avvisi: ['SENZA_AUTISTA'] })
    })

    it("se manca l'autista del bloccato di ordine minore non si passa a quello del successivo", () => {
      const p = pianifica({
        mezzi,
        autisti,
        ritiri: [
          ritiro('R1', {
            blocco: blocco({ automezzoId: 'A', autistaId: 'ASSENTE', ordineGiro: 1 }),
          }),
          ritiro('R2', { blocco: blocco({ automezzoId: 'A', autistaId: 'A1', ordineGiro: 2 }) }),
        ],
      })
      expect(p.giri[0]).toMatchObject({
        autistaId: null,
        avvisi: ['AUTISTI_DIVERSI_NEI_BLOCCATI', 'SENZA_AUTISTA'],
      })
    })

    it('bloccati oltre la portata: restano, con avviso', () => {
      const p = pianifica({
        mezzi,
        autisti,
        ritiri: [
          ritiro('R1', { kg: 700, blocco: blocco({ automezzoId: 'A' }) }),
          ritiro('R2', { kg: 700, blocco: blocco({ automezzoId: 'A' }) }),
        ],
      })
      expect(p.giri[0]).toMatchObject({ caricoKg: 1400, avvisi: ['PORTATA_SUPERATA'] })
    })
  })

  describe('non assegnati', () => {
    it('nessun autista: tutti NESSUN_MEZZO_O_AUTISTA', () => {
      const p = pianifica({
        mezzi: [mezzo('M1')],
        ritiri: [ritiro('R1'), ritiro('R2', { adr: true }), ritiro('R3', { kg: 9000 })],
      })
      expect(p.giri).toEqual([])
      expect(p.nonAssegnati).toEqual(
        ['R1', 'R2', 'R3'].map(ritiroId => ({ ritiroId, motivo: 'NESSUN_MEZZO_O_AUTISTA' }))
      )
    })

    it('mezzi tutti occupati: NESSUN_MEZZO_O_AUTISTA', () => {
      const p = pianifica({
        mezzi: [mezzo('M1')],
        autisti: [autista('A1'), autista('A2')],
        ritiri: [ritiro('R1', { kg: 900 }), ritiro('R2', { kg: 800 })],
      })
      expect(perMezzo(p)).toEqual({ M1: ['R1'] })
      expect(p.nonAssegnati).toEqual([{ ritiroId: 'R2', motivo: 'NESSUN_MEZZO_O_AUTISTA' }])
    })

    it('senza punto: COORDINATE_MANCANTI, anche se bloccato', () => {
      const p = pianifica({
        mezzi: [mezzo('M1')],
        autisti: [autista('A1')],
        ritiri: [
          ritiro('R1', { punto: null }),
          ritiro('R2', { punto: null, blocco: blocco({ automezzoId: 'M1' }) }),
        ],
      })
      expect(p.nonAssegnati.map(n => n.motivo)).toEqual([
        'COORDINATE_MANCANTI',
        'COORDINATE_MANCANTI',
      ])
    })

    it('un ritiro di un trasportatore fuori elenco non sparisce', () => {
      const p = pianifica({
        mezzi: [mezzo('M1')],
        autisti: [autista('A1')],
        ritiri: [ritiro('R1', { trasportatoreId: 'IGNOTO' })],
      })
      expect(p.nonAssegnati).toEqual([{ ritiroId: 'R1', motivo: 'NESSUN_MEZZO_O_AUTISTA' }])
    })

    it('proprietà su 50 input: ogni ritiro una volta sola, vincoli rispettati', () => {
      const g = creaGeneratore(20261218)
      for (let caso = 0; caso < 50; caso++) {
        const input = inputGiriCasuale(g)
        const p = pianificaGiri(input, distanzeInLineaDAria)
        const tappe = p.giri.flatMap(giro => giro.tappe.map(t => t.ritiroId))
        const visti = [...tappe, ...p.nonAssegnati.map(n => n.ritiroId)].sort()
        expect(visti).toEqual(input.ritiri.map(r => r.id).sort())

        expect(new Set(p.giri.map(x => x.automezzoId)).size).toBe(p.giri.length)
        for (const giro of p.giri) {
          const m = input.mezzi.find(x => x.id === giro.automezzoId)
          const a = input.autisti.find(x => x.id === giro.autistaId)
          const suoi = giro.tappe.map(t => input.ritiri.find(r => r.id === t.ritiroId))
          expect(giro.tappe.length).toBeGreaterThan(0)
          expect(giro.tappe.map(t => t.ordine)).toEqual(giro.tappe.map((_, i) => i + 1))
          expect(suoi.every(r => r?.trasportatoreId === m?.trasportatoreId)).toBe(true)
          if (a) expect(a.trasportatoreId).toBe(m?.trasportatoreId)
          if (suoi.some(r => r?.adr)) {
            expect(m?.adr).toBe(true)
            expect(a?.adrValido ?? true).toBe(true)
          }
          if (suoi.some(r => !r?.blocco)) {
            expect(a).toBeDefined()
            expect(giro.caricoKg).toBeLessThanOrEqual(m?.portataKg ?? Infinity)
          }
        }
      }
    })
  })

  it('due giri bloccati con lo stesso autista: avviso, e i ritiri liberi vanno altrove (R19)', () => {
    const fermo = (id: string, automezzoId: string) =>
      ritiro(id, { blocco: blocco({ motivo: 'FIR', automezzoId, autistaId: 'A1' }) })
    const ritiri = [fermo('R1', 'M1'), fermo('R2', 'M2'), ritiro('R3')]
    const p = pianifica({
      mezzi: [mezzo('M1'), mezzo('M2'), mezzo('M3')],
      autisti: [autista('A1'), autista('A2')],
      ritiri,
    })
    expect(p.giri.map(g => [g.automezzoId, g.autistaId, g.avvisi])).toEqual([
      ['M1', 'A1', ['AUTISTA_IN_PIU_GIRI']],
      ['M2', 'A1', ['AUTISTA_IN_PIU_GIRI']],
      ['M3', 'A2', []],
    ])
    const senzaAltri = pianifica({
      mezzi: [mezzo('M1'), mezzo('M2')],
      autisti: [autista('A1')],
      ritiri,
    })
    expect(senzaAltri.nonAssegnati).toEqual([{ ritiroId: 'R3', motivo: 'NESSUN_MEZZO_O_AUTISTA' }])
  })

  describe('autista bloccato su due mezzi, con un MANUALE a cui manca (R23)', () => {
    const fermo = (id: string, automezzoId: string, autistaId: string | null) =>
      ritiro(id, { blocco: blocco({ automezzoId, autistaId }) })
    const mezzi = [mezzo('M1'), mezzo('M2')]
    const autistiDeiGiri = (p: PropostaGiri) => p.giri.map(g => [g.automezzoId, g.autistaId])

    it('quel giro prende un altro autista libero, o nessuno', () => {
      const ritiri = [fermo('R1', 'M1', 'A1'), fermo('R2', 'M1', null), fermo('R3', 'M2', 'A1')]
      const conAltri = pianifica({ mezzi, autisti: [autista('A1'), autista('A2')], ritiri })
      expect(autistiDeiGiri(conAltri)).toEqual([
        ['M1', 'A2'],
        ['M2', 'A1'],
      ])
      // R1 resta ad A1: sullo stesso mezzo ci sono due autisti, e il giro lo dice.
      expect(conAltri.giri.map(g => g.avvisi)).toEqual([['AUTISTI_DIVERSI_NEI_BLOCCATI'], []])
      const daSolo = pianifica({ mezzi, autisti: [autista('A1')], ritiri })
      expect(autistiDeiGiri(daSolo)).toEqual([
        ['M1', null],
        ['M2', 'A1'],
      ])
      expect(daSolo.giri.flatMap(g => g.avvisi)).toEqual(['SENZA_AUTISTA'])
    })

    it("se manca in entrambi i giri, uno dei due tiene l'autista", () => {
      const ritiri = [
        fermo('R1', 'M1', 'A1'),
        fermo('R2', 'M1', null),
        fermo('R3', 'M2', 'A1'),
        fermo('R4', 'M2', null),
      ]
      expect(autistiDeiGiri(pianifica({ mezzi, autisti: [autista('A1')], ritiri }))).toEqual([
        ['M1', null],
        ['M2', 'A1'],
      ])
    })

    it('con un ritiro ADR il sostituto deve essere abilitato', () => {
      const adr = { ...fermo('R2', 'M1', null), adr: true }
      const p = pianifica({
        mezzi: [mezzo('M1', { adr: true }), mezzo('M2')],
        autisti: [autista('A1', { adrValido: true }), autista('A2')],
        ritiri: [fermo('R1', 'M1', 'A1'), adr, fermo('R3', 'M2', 'A1')],
      })
      expect(autistiDeiGiri(p)).toEqual([
        ['M1', null],
        ['M2', 'A1'],
      ])
      expect(p.nonAssegnati).toEqual([])
    })
  })

  it('1000 ritiri su un mezzo senza portata: tempo di CPU limitato, stesso esito a input mescolato', () => {
    const g = creaGeneratore(7)
    const ritiri = Array.from({ length: 1000 }, (_, i) =>
      ritiro(`R${i}`, {
        punto: { lat: 41 + g.intero(0, 10000) / 10000, lon: 12 + g.intero(0, 10000) / 10000 },
      })
    )
    const input = { mezzi: [mezzo('M1', { portataKg: null })], autisti: [autista('A1')], ritiri }
    // Tempo di CPU, non di orologio. Da solo sta sotto i 2 s; il margine copre un runner carico (visti 4,7 s).
    const inizio = process.cpuUsage()
    const p = pianifica(input)
    const { user, system } = process.cpuUsage(inizio)
    expect((user + system) / 1000).toBeLessThan(8000)
    expect(p.giri[0].tappe).toHaveLength(1000)
    expect(pianifica({ ...input, ritiri: [...ritiri].reverse() })).toEqual(p)
  }, 60_000)

  it('quantità ignota: assegnato con avviso, carico invariato', () => {
    const p = pianifica({
      mezzi: [mezzo('M1')],
      autisti: [autista('A1')],
      ritiri: [ritiro('R1', { kg: 1000 }), ritiro('R2', { kg: null })],
    })
    expect(p.giri).toHaveLength(1)
    expect(p.giri[0].caricoKg).toBe(1000)
    expect(tappaDi(p, 'R2')?.avvisi).toEqual(['QUANTITA_IGNOTA'])
  })

  it('trasportatori: un ritiro non va mai su un mezzo o con un autista di un altro', () => {
    const p = pianifica({
      trasportatori: [
        { id: 'T1', deposito: DEPOSITO },
        { id: 'T2', deposito: DEPOSITO },
      ],
      mezzi: [mezzo('M1'), mezzo('M2', { trasportatoreId: 'T2' })],
      autisti: [autista('A1')],
      ritiri: [ritiro('R1'), ritiro('R2', { trasportatoreId: 'T2' })],
    })
    expect(perMezzo(p)).toEqual({ M1: ['R1'] })
    expect(p.nonAssegnati).toEqual([{ ritiroId: 'R2', motivo: 'NESSUN_MEZZO_O_AUTISTA' }])
  })

  describe('km', () => {
    const lontano = { lat: 42.9, lon: 12.5 }
    const base = { mezzi: [mezzo('M1')], autisti: [autista('A1')] }

    it('andata e ritorno dal deposito, a un decimale', () => {
      const p = pianifica({ ...base, ritiri: [ritiro('R1', { punto: lontano })] })
      // Un grado di latitudine = 111.195 km
      expect(p.giri[0].km).toBe(222.4)
      expect(p.kmTotali).toBe(222.4)
    })

    it('senza deposito: avviso e km solo fra le tappe', () => {
      const p = pianifica({
        ...base,
        trasportatori: [{ id: 'T1', deposito: null }],
        ritiri: [ritiro('R1', { punto: lontano }), ritiro('R2', { punto: DEPOSITO })],
      })
      expect(p.giri[0].avvisi).toEqual(['DEPOSITO_SENZA_COORDINATE'])
      expect(p.giri[0].tappe.map(t => t.ritiroId)).toEqual(['R2', 'R1'])
      expect(p.giri[0].km).toBe(111.2)
    })
  })

  it("determinismo: l'ordine degli elenchi in ingresso non conta, nemmeno a parità di tutto", () => {
    const g = creaGeneratore(7)
    const mescola = <T>(elenco: readonly T[]): T[] => {
      const l = [...elenco]
      for (let i = l.length - 1; i > 0; i--) {
        const j = g.intero(0, i)
        ;[l[i], l[j]] = [l[j], l[i]]
      }
      return l
    }
    // Targhe ed etichette uguali, due soli punti: a decidere resta l'id.
    const conPareggi = (input: InputPianificazione): InputPianificazione => ({
      ...input,
      mezzi: input.mezzi.map(m => ({ ...m, targa: 'UGUALE' })),
      autisti: input.autisti.map(a => ({ ...a, etichetta: 'Uguale' })),
      ritiri: input.ritiri.map(r => ({
        ...r,
        punto: r.punto && { lat: r.punto.lat < 41.5 ? 41.2 : 41.8, lon: 12.5 },
      })),
    })
    let conPiuGiri = 0
    for (let caso = 0; caso < 40; caso++) {
      const casuale = inputGiriCasuale(g)
      const input = caso % 2 === 0 ? casuale : conPareggi(casuale)
      const proposta = pianificaGiri(input, distanzeInLineaDAria)
      if (proposta.giri.length > 1) conPiuGiri++
      const atteso = JSON.stringify(proposta)
      for (let i = 0; i < 20; i++) {
        const mescolato: InputPianificazione = {
          trasportatori: mescola(input.trasportatori),
          mezzi: mescola(input.mezzi),
          autisti: mescola(input.autisti),
          ritiri: mescola(input.ritiri),
        }
        expect(JSON.stringify(pianificaGiri(mescolato, distanzeInLineaDAria))).toBe(atteso)
      }
    }
    expect(conPiuGiri).toBeGreaterThan(10)
  })
})
