import { ConservatoreFake } from './conservatore-fake'
import type {
  ContestoConservatore,
  PacchettoDaVersare,
} from '../../../application/conservazione/conservatore.port'

const ADESSO = new Date('2026-12-07T10:00:00Z')
const ctxPer = (idArchivio: string): ContestoConservatore => ({
  ambiente: 'TEST',
  credenziali: { apiKey: 'k' },
  idArchivio,
})

const pacchetto = (chiave = 'REG:1'): PacchettoDaVersare => ({
  chiaveIdempotenza: chiave,
  tipoDocumento: 'REGISTRO',
  classeDocumentale: 'REG',
  indice: Buffer.from('<indice/>'),
  indiceSha256: 'a'.repeat(64),
  documenti: [
    {
      nomeFile: 'registro.xml',
      tipoMime: 'application/xml',
      contenuto: Buffer.from('<r/>'),
      sha256: 'b'.repeat(64),
      metadati: {},
    },
    {
      nomeFile: 'allegato.xml',
      tipoMime: 'application/xml',
      contenuto: Buffer.from('<a/>'),
      sha256: 'c'.repeat(64),
      metadati: {},
    },
  ],
})

describe('ConservatoreFake: esiti guidati dall ultimo carattere di idArchivio', () => {
  let f: ConservatoreFake
  beforeEach(() => {
    f = new ConservatoreFake(() => ADESSO)
  })

  it('di default accetta; stato IN_ELABORAZIONE alla prima, PRESO_IN_CARICO alla seconda', async () => {
    const ctx = ctxPer('ARCH-0')
    const r = await f.versa(ctx, pacchetto())
    expect(r.tipo).toBe('ACCETTATO')
    if (r.tipo !== 'ACCETTATO') return
    expect(await f.stato(ctx, r.idVersamento)).toEqual({ tipo: 'IN_ELABORAZIONE' })
    const s = await f.stato(ctx, r.idVersamento)
    expect(s.tipo).toBe('PRESO_IN_CARICO')
    if (s.tipo !== 'PRESO_IN_CARICO') return
    expect(s.rapporto.firmato).toBe(false)
    expect(s.rapporto.presoInCaricoIl).toEqual(ADESSO)
    expect(s.rapporto.impronte).toEqual({
      'registro.xml': 'b'.repeat(64),
      'allegato.xml': 'c'.repeat(64),
    })
    const xml = s.rapporto.file.toString('utf8')
    expect(xml).toContain('registro.xml')
    expect(xml).toContain('b'.repeat(64))
  })

  it('finale 1: RIFIUTATO', async () => {
    const r = await f.versa(ctxPer('ARCH-1'), pacchetto())
    expect(r.tipo).toBe('RIFIUTATO')
  })

  it('finale 2: TRANSITORIO alle prime due chiamate, poi ACCETTATO', async () => {
    const ctx = ctxPer('ARCH-2')
    expect((await f.versa(ctx, pacchetto())).tipo).toBe('TRANSITORIO')
    expect((await f.versa(ctx, pacchetto())).tipo).toBe('TRANSITORIO')
    expect((await f.versa(ctx, pacchetto())).tipo).toBe('ACCETTATO')
    expect(f.versamenti).toBe(1)
  })

  it('finale 3: INCERTO alla prima ma il versamento e arrivato: cerca() lo trova', async () => {
    const ctx = ctxPer('ARCH-3')
    expect((await f.versa(ctx, pacchetto())).tipo).toBe('INCERTO')
    const trovato = await f.cerca(ctx, { chiaveIdempotenza: 'REG:1', indiceSha256: 'z' })
    expect(trovato).not.toBeNull()
    const poi = await f.versa(ctx, pacchetto())
    expect(poi).toEqual({ tipo: 'ACCETTATO', idVersamento: trovato?.idVersamento })
  })

  it('cerca() trova anche per impronta dell indice', async () => {
    const ctx = ctxPer('ARCH-3')
    await f.versa(ctx, pacchetto())
    expect(
      await f.cerca(ctx, { chiaveIdempotenza: 'altra', indiceSha256: 'a'.repeat(64) })
    ).not.toBeNull()
  })

  it('finale 4: INCERTO e non arrivato: cerca() restituisce null', async () => {
    const ctx = ctxPer('ARCH-4')
    expect((await f.versa(ctx, pacchetto())).tipo).toBe('INCERTO')
    expect(
      await f.cerca(ctx, { chiaveIdempotenza: 'REG:1', indiceSha256: 'a'.repeat(64) })
    ).toBeNull()
    expect(f.versamenti).toBe(0)
  })

  it('finale 5: il rapporto ha un impronta diversa da quella versata', async () => {
    const ctx = ctxPer('ARCH-5')
    const r = await f.versa(ctx, pacchetto())
    if (r.tipo !== 'ACCETTATO') throw new Error('atteso ACCETTATO')
    await f.stato(ctx, r.idVersamento)
    const s = await f.stato(ctx, r.idVersamento)
    if (s.tipo !== 'PRESO_IN_CARICO') throw new Error('atteso PRESO_IN_CARICO')
    expect(s.rapporto.impronte['registro.xml']).not.toBe('b'.repeat(64))
    expect(s.rapporto.impronte['allegato.xml']).toBe('c'.repeat(64))
  })

  it('la stessa chiaveIdempotenza due volte: un solo versamento, stesso idVersamento', async () => {
    const ctx = ctxPer('ARCH-0')
    const a = await f.versa(ctx, pacchetto())
    const b = await f.versa(ctx, pacchetto())
    expect(a).toEqual(b)
    expect(f.versamenti).toBe(1)
    await f.versa(ctx, pacchetto('REG:2'))
    expect(f.versamenti).toBe(2)
  })

  it('stato di un versamento sconosciuto: RIFIUTATO', async () => {
    const s = await f.stato(ctxPer('ARCH-0'), 'non-esiste')
    expect(s.tipo).toBe('RIFIUTATO')
  })

  it('verifica(): ok con credenziali non vuote, ko senza', async () => {
    const t = { partitaIva: '01234567890', codiceFiscale: '01234567890' }
    expect((await f.verifica(ctxPer('ARCH-0'), t)).ok).toBe(true)
    const vuote = { ...ctxPer('ARCH-0'), credenziali: {} }
    expect((await f.verifica(vuote, t)).ok).toBe(false)
    const spazi = { ...ctxPer('ARCH-0'), credenziali: { apiKey: '  ' } }
    expect((await f.verifica(spazi, t)).ok).toBe(false)
  })
})
