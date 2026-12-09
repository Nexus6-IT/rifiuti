import type { StatoEnte } from '../../../domain/rentri/continuita/codici'
import {
  QUOTA_RIPARTENZA,
  RINVIO_BASE_MS,
  RINVIO_JITTER_MS,
  limitaPerQuota,
  ruotaPerQuota,
  pausaPerServizio,
  ritardoRinvioMs,
  type LettoreStatoEnte,
} from './pausa-per-servizio'

const ADESSO = new Date('2026-12-09T10:00:00Z')
const minutiFa = (m: number) => new Date(ADESSO.getTime() - m * 60_000)

function lettore(stato: StatoEnte, dal: Date | null, precedente?: StatoEnte): LettoreStatoEnte {
  return { leggiStato: jest.fn().mockResolvedValue({ stato, dal, precedente }) }
}

describe('pausaPerServizio', () => {
  it.each<[StatoEnte]>([['NON_DISPONIBILE'], ['IN_RIPRESA']])(
    '%s: in pausa, quota 0',
    async stato => {
      const r = await pausaPerServizio(lettore(stato, minutiFa(5)), 'FORMULARI', ADESSO, {})
      expect(r).toEqual({ inPausa: true, quota: 0, stato })
    }
  )

  it.each<[StatoEnte]>([['SCONOSCIUTO'], ['LENTO']])(
    '%s: nessuna pausa, lotto intero',
    async stato => {
      const r = await pausaPerServizio(lettore(stato, minutiFa(1)), 'FORMULARI', ADESSO, {})
      expect(r).toEqual({ inPausa: false, quota: 1, stato })
    }
  )

  it('OPERATIVO da poco: ripartenza graduale (un quarto)', async () => {
    const r = await pausaPerServizio(
      lettore('OPERATIVO', minutiFa(14), 'IN_RIPRESA'),
      'DATI_REGISTRI',
      ADESSO,
      {}
    )
    expect(r).toEqual({ inPausa: false, quota: QUOTA_RIPARTENZA, stato: 'OPERATIVO' })
  })

  it("OPERATIVO da piu' di RENTRI_RIPARTENZA_MINUTI: lotto intero", async () => {
    const r = await pausaPerServizio(
      lettore('OPERATIVO', minutiFa(16)),
      'DATI_REGISTRI',
      ADESSO,
      {}
    )
    expect(r.quota).toBe(1)
  })

  it("RENTRI_RIPARTENZA_MINUTI letto dall'ambiente a ogni chiamata", async () => {
    const r = await pausaPerServizio(
      lettore('OPERATIVO', minutiFa(20), 'IN_RIPRESA'),
      'FORMULARI',
      ADESSO,
      {
        RENTRI_RIPARTENZA_MINUTI: '30',
      }
    )
    expect(r.quota).toBe(QUOTA_RIPARTENZA)
  })

  it.each<[StatoEnte | undefined]>([['LENTO'], ['SCONOSCIUTO'], [undefined]])(
    'OPERATIVO da poco ma con precedente %s: nessuna ripartenza (quota 1)',
    async precedente => {
      const r = await pausaPerServizio(
        lettore('OPERATIVO', minutiFa(2), precedente),
        'FORMULARI',
        ADESSO,
        {}
      )
      expect(r.quota).toBe(1)
    }
  )

  it.each<[StatoEnte]>([['NON_DISPONIBILE'], ['IN_RIPRESA']])(
    'SCONOSCIUTO da poco con precedente %s (scadenza o revoca): ripartenza graduale',
    async precedente => {
      const r = await pausaPerServizio(
        lettore('SCONOSCIUTO', minutiFa(5), precedente),
        'FORMULARI',
        ADESSO,
        {}
      )
      expect(r).toEqual({ inPausa: false, quota: QUOTA_RIPARTENZA, stato: 'SCONOSCIUTO' })
    }
  )

  it('SCONOSCIUTO con precedente NON_DISPONIBILE ma oltre la finestra di ripartenza, o senza precedente o senza data: lotto intero', async () => {
    for (const l of [
      lettore('SCONOSCIUTO', minutiFa(16), 'NON_DISPONIBILE'),
      lettore('SCONOSCIUTO', minutiFa(2), 'OPERATIVO'),
      lettore('SCONOSCIUTO', minutiFa(2)),
      lettore('SCONOSCIUTO', null, 'NON_DISPONIBILE'),
    ]) {
      expect((await pausaPerServizio(l, 'FORMULARI', ADESSO, {})).quota).toBe(1)
    }
  })

  it('OPERATIVO senza data: nessuna ripartenza inventata', async () => {
    const r = await pausaPerServizio(lettore('OPERATIVO', null), 'FORMULARI', ADESSO, {})
    expect(r.quota).toBe(1)
  })

  it('senza lettore o con la lettura che rifiuta: nessuna pausa', async () => {
    expect((await pausaPerServizio(undefined, 'FORMULARI', ADESSO, {})).inPausa).toBe(false)
    const rotto: LettoreStatoEnte = { leggiStato: jest.fn().mockRejectedValue(new Error('redis')) }
    expect(await pausaPerServizio(rotto, 'FORMULARI', ADESSO, {})).toMatchObject({
      inPausa: false,
      quota: 1,
    })
  })

  it('chiede lo stato del servizio indicato', async () => {
    const l = lettore('OPERATIVO', null)
    await pausaPerServizio(l, 'VIDIMAZIONE_FORMULARI', ADESSO, {})
    expect(l.leggiStato).toHaveBeenCalledWith('VIDIMAZIONE_FORMULARI')
  })
})

describe('ruotaPerQuota', () => {
  const voci = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h']
  it('quota 1: tutte, ordine invariato', () => {
    expect(ruotaPerQuota(voci, 1, 5)).toEqual(voci)
  })
  it('quota ridotta: un quarto, partendo da un offset che avanza a ogni giro', () => {
    expect(ruotaPerQuota(voci, 0.25, 0)).toEqual(['a', 'b'])
    expect(ruotaPerQuota(voci, 0.25, 2)).toEqual(['c', 'd'])
    expect(ruotaPerQuota(voci, 0.25, 7)).toEqual(['h', 'a'])
    expect(ruotaPerQuota(voci, 0.25, 8)).toEqual(['a', 'b'])
  })
  it('elenco vuoto', () => {
    expect(ruotaPerQuota([], 0.25, 3)).toEqual([])
  })
})

describe('limitaPerQuota', () => {
  it("quota 1: invariato; quota ridotta: almeno 1 se c'e' lavoro; zero resta zero", () => {
    expect(limitaPerQuota(100, 1)).toBe(100)
    expect(limitaPerQuota(100, 0.25)).toBe(25)
    expect(limitaPerQuota(3, 0.25)).toBe(1)
    expect(limitaPerQuota(0, 0.25)).toBe(0)
  })
})

describe('ritardoRinvioMs', () => {
  it("base piu' jitter limitato", () => {
    expect(ritardoRinvioMs(() => 0)).toBe(RINVIO_BASE_MS)
    expect(ritardoRinvioMs(() => 0.999999)).toBeLessThan(RINVIO_BASE_MS + RINVIO_JITTER_MS)
  })
})
