import type { GeneratoreCasuale } from './generatore-casuale'
import type {
  AutistaPianificabile,
  BloccoRitiro,
  InputPianificazione,
  MezzoPianificabile,
  Punto,
  RitiroPianificabile,
} from '../domain/giri'

/** Fabbriche per i test della pianificazione dei giri: ogni campo ha un valore neutro. */
export const DEPOSITO: Punto = { lat: 41.9, lon: 12.5 }

export const mezzo = (id: string, campi: Partial<MezzoPianificabile> = {}): MezzoPianificabile => ({
  id,
  targa: `TARGA-${id}`,
  trasportatoreId: 'T1',
  portataKg: 1000,
  adr: false,
  zonePreferite: [],
  ...campi,
})

export const autista = (
  id: string,
  campi: Partial<AutistaPianificabile> = {}
): AutistaPianificabile => ({
  id,
  etichetta: `Autista ${id}`,
  trasportatoreId: 'T1',
  adrValido: false,
  ...campi,
})

export const ritiro = (
  id: string,
  campi: Partial<RitiroPianificabile> = {}
): RitiroPianificabile => ({
  id,
  creatoIl: '2026-12-01T08:00:00.000Z',
  trasportatoreId: 'T1',
  punto: { lat: 41.95, lon: 12.55 },
  kg: 100,
  adr: false,
  fascia: null,
  zonaId: null,
  fuoriGiornoZona: false,
  blocco: null,
  ...campi,
})

export const blocco = (campi: Partial<BloccoRitiro> = {}): BloccoRitiro => ({
  motivo: 'MANUALE',
  automezzoId: null,
  autistaId: null,
  ordineGiro: null,
  ...campi,
})

export const inputGiri = (campi: Partial<InputPianificazione> = {}): InputPianificazione => ({
  trasportatori: [{ id: 'T1', deposito: DEPOSITO }],
  mezzi: [],
  autisti: [],
  ritiri: [],
  ...campi,
})

/** Input casuale (seme nel generatore): due trasportatori, vincoli di ogni tipo, bloccati, buchi nei dati. */
export function inputGiriCasuale(g: GeneratoreCasuale): InputPianificazione {
  const trasportatori = ['T1', 'T2']
  const zone = [null, 'Z1', 'Z2', 'Z3']
  const punto = (): Punto => ({
    lat: 41 + g.intero(0, 1000) / 1000,
    lon: 12 + g.intero(0, 1000) / 1000,
  })
  const mezzi = Array.from({ length: g.intero(0, 6) }, (_, i) =>
    mezzo(`M${i}`, {
      trasportatoreId: g.scegli(trasportatori),
      portataKg: g.scegli([null, 500, 1000, 3000]),
      adr: g.scegli([true, false]),
      zonePreferite: g.scegli([[], ['Z1'], ['Z2', 'Z3']]),
    })
  )
  const autisti = Array.from({ length: g.intero(0, 6) }, (_, i) =>
    autista(`A${i}`, {
      trasportatoreId: g.scegli(trasportatori),
      adrValido: g.scegli([true, false]),
    })
  )
  const ritiri = Array.from({ length: g.intero(0, 25) }, (_, i) =>
    ritiro(`R${i}`, {
      trasportatoreId: g.scegli(trasportatori),
      punto: g.intero(0, 9) === 0 ? null : punto(),
      kg: g.scegli([null, 50.1, 200.2, 333.3, 700, 1200, 5000]),
      adr: g.intero(0, 3) === 0,
      fascia: g.scegli([null, 'MATTINA', 'POMERIGGIO'] as const),
      zonaId: g.scegli(zone),
      fuoriGiornoZona: g.scegli([true, false]),
      blocco:
        g.intero(0, 4) === 0
          ? blocco({
              motivo: g.scegli(['MANUALE', 'FIR'] as const),
              // Anche mezzi e autisti che non sono (piu') fra i disponibili.
              automezzoId: g.scegli([null, 'M0', 'M1', 'M2', 'ASSENTE']),
              autistaId: g.scegli([null, 'A0', 'A1', 'ASSENTE']),
              ordineGiro: g.scegli([null, 1, 2, 5]),
            })
          : null,
    })
  )
  return {
    trasportatori: [
      { id: 'T1', deposito: DEPOSITO },
      { id: 'T2', deposito: null },
    ],
    mezzi,
    autisti,
    ritiri,
  }
}
