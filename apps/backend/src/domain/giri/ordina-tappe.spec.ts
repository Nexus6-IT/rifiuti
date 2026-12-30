import { kmPercorso, ordinaTappe, sciogliIncroci, vicinoPiuVicino } from './ordina-tappe'
import type { BloccoRitiro, CalcoloDistanze, Fascia, Punto } from './tipi'

/** Distanze sul piano: i casi si controllano a mano. */
const piano: CalcoloDistanze = { km: (a, b) => Math.hypot(a.lat - b.lat, a.lon - b.lon) }
const deposito: Punto = { lat: 0, lon: 0 }

const t = (
  id: string,
  lat: number,
  lon: number,
  fascia: Fascia = null,
  ordineGiro?: number | null
) => ({
  id,
  creatoIl: '',
  punto: { lat, lon },
  fascia,
  blocco:
    ordineGiro === undefined
      ? null
      : ({ motivo: 'MANUALE', automezzoId: 'M', autistaId: null, ordineGiro } as BloccoRitiro),
})
const ids = (l: Array<{ id: string }>) => l.map(x => x.id)

describe('ordinaTappe', () => {
  it('quattro punti su una retta: in ordine di distanza dal deposito', () => {
    const tappe = [t('a', 3, 0), t('b', 1, 0), t('c', 4, 0), t('d', 2, 0)]
    expect(ids(ordinaTappe(tappe, deposito, piano))).toEqual(['b', 'd', 'a', 'c'])
  })

  it('il 2-opt scioglie un incrocio lasciato dal vicino più vicino', () => {
    const tappe = [t('a', 6, 3), t('b', 6, 5), t('c', 4, 7), t('d', 0, 7), t('e', 7, 1)]
    const vicino = vicinoPiuVicino(deposito, tappe, piano)
    expect(ids(vicino)).toEqual(['a', 'b', 'c', 'd', 'e'])

    const sciolto = sciogliIncroci(deposito, vicino, piano)
    expect(ids(sciolto)).toEqual(['d', 'c', 'b', 'a', 'e'])
    const km = (l: typeof tappe) =>
      kmPercorso(
        l.map(x => x.punto),
        deposito,
        piano
      )
    expect(km(sciolto)).toBeLessThan(km(vicino))
    expect(ids(ordinaTappe(tappe, deposito, piano))).toEqual(ids(sciolto))
  })

  it('senza partenza il 2-opt tiene ferme la prima e l’ultima tappa', () => {
    const tappe = [
      t('s', 0, 0),
      t('a', 6, 3),
      t('b', 6, 5),
      t('c', 4, 7),
      t('d', 0, 7),
      t('e', 7, 1),
    ]
    const atteso = ['s', 'd', 'c', 'b', 'a', 'e']
    expect(ids(sciogliIncroci(null, tappe, piano))).toEqual(atteso)
    expect(ids(ordinaTappe(tappe, null, piano))).toEqual(atteso)
  })

  it('MATTINA lontana, poi senza fascia, poi POMERIGGIO vicina', () => {
    const tappe = [t('pom', 1, 0, 'POMERIGGIO'), t('libera', 2, 0), t('mat', 50, 0, 'MATTINA')]
    expect(ids(ordinaTappe(tappe, deposito, piano))).toEqual(['mat', 'libera', 'pom'])
  })

  it('ogni fascia riparte dalla fine della precedente, non dal deposito', () => {
    const tappe = [
      t('mat', 10, 0, 'MATTINA'),
      t('vicinaAlDeposito', 1, 0, 'POMERIGGIO'),
      t('vicinaAllaMattina', 9, 0, 'POMERIGGIO'),
    ]
    expect(ids(ordinaTappe(tappe, deposito, piano))).toEqual([
      'mat',
      'vicinaAllaMattina',
      'vicinaAlDeposito',
    ])
  })

  it('a parità di distanza vince id minore', () => {
    const tappe = [t('b', 1, 0), t('a', -1, 0)]
    expect(ids(ordinaTappe(tappe, deposito, piano))).toEqual(['a', 'b'])
  })

  it('senza deposito parte dalla tappa con (lat, lon, id) minimo', () => {
    const tappe = [t('a', 3, 0), t('b', 1, 5), t('c', 1, 2), t('d', 2, 0)]
    expect(ids(ordinaTappe(tappe, null, piano))[0]).toBe('c')
  })

  it('i bloccati con ordine vanno alla loro posizione, gli altri si ordinano fra loro', () => {
    const tappe = [t('x', 1, 0), t('fisso', 100, 0, null, 2), t('y', 2, 0)]
    expect(ids(ordinaTappe(tappe, deposito, piano))).toEqual(['x', 'fisso', 'y'])
  })

  it('un bloccato senza ordine si ordina con gli altri', () => {
    const tappe = [t('x', 1, 0), t('y', 3, 0), t('fermo', 2, 0, null, null)]
    expect(ids(ordinaTappe(tappe, deposito, piano))).toEqual(['x', 'fermo', 'y'])
  })

  it('un ordine oltre la lunghezza del giro finisce in coda; a parità di ordine decide id', () => {
    expect(ids(ordinaTappe([t('f', 1, 0, null, 9), t('x', 2, 0)], deposito, piano))).toEqual([
      'x',
      'f',
    ])
    const pari = [t('b', 1, 0, null, 1), t('x', 2, 0), t('a', 1, 0, null, 1)]
    expect(ids(ordinaTappe(pari, deposito, piano))).toEqual(['a', 'b', 'x'])
  })

  it('a parità di ordine vince il ritiro creato prima, come nella distinta', () => {
    const pari = [
      { ...t('a', 1, 0, null, 1), creatoIl: '2026-12-02T00:00:00.000Z' },
      { ...t('b', 1, 0, null, 1), creatoIl: '2026-12-01T00:00:00.000Z' },
    ]
    expect(ids(ordinaTappe(pari, deposito, piano))).toEqual(['b', 'a'])
  })

  it("non modifica l'input", () => {
    const tappe = [t('b', 2, 0), t('a', 1, 0)]
    ordinaTappe(tappe, deposito, piano)
    expect(ids(tappe)).toEqual(['b', 'a'])
  })
})

describe('kmPercorso', () => {
  const punti = [
    { lat: 3, lon: 0 },
    { lat: 3, lon: 4 },
  ]
  it('con il deposito: andata, tappe e ritorno', () => {
    expect(kmPercorso(punti, deposito, piano)).toBe(12)
  })
  it('senza deposito: solo fra le tappe', () => {
    expect(kmPercorso(punti, null, piano)).toBe(4)
  })
  it('nessuna tappa: zero', () => {
    expect(kmPercorso([], deposito, piano)).toBe(0)
  })
})
