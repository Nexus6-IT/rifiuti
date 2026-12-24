import { ESONERI_GUIDA, REGISTRO_GUIDA } from './registro'

/** I sorgenti dell'app, serviti dal middleware di `karma.conf.js`. */
async function sorgenti(): Promise<Map<string, string>> {
  const risposta = await fetch('/guida-sorgenti.json')
  return new Map(Object.entries((await risposta.json()) as Record<string, string>))
}

const DATA_GUIDA = /data-guida\s*=\s*["']([^"']+)["']/g
const FORMATO = /^[a-z0-9-]+\.[a-z0-9-]+$/

describe('ancore dei tour', () => {
  let ancore: Map<string, string[]>

  beforeAll(async () => {
    ancore = new Map()
    for (const [file, testo] of await sorgenti()) {
      for (const m of testo.matchAll(DATA_GUIDA)) {
        ancore.set(m[1], [...(ancore.get(m[1]) ?? []), file])
      }
    }
    // Su un runner carico leggere e servire tutti i sorgenti puo' superare i 5 s predefiniti.
  }, 60_000)

  it('i sorgenti si leggono (sanità)', () => {
    expect(ancore.has('guscio.aiuto')).toBeTrue()
    expect(ESONERI_GUIDA.length + REGISTRO_GUIDA.length).toBeGreaterThan(0)
  })

  it('ogni ancora di un passo esiste nei sorgenti', async () => {
    const problemi: string[] = []
    for (const voce of REGISTRO_GUIDA) {
      const scheda = await voce.carica()
      for (const passo of scheda.tour ?? []) {
        if (passo.ancora === undefined) continue
        if (!FORMATO.test(passo.ancora)) problemi.push(`${voce.rotta}: formato "${passo.ancora}"`)
        if (!ancore.has(passo.ancora)) problemi.push(`${voce.rotta}: manca "${passo.ancora}"`)
      }
    }
    expect(problemi).toEqual([])
  })

  it('ogni ancora sta in un solo file', () => {
    const doppie = [...ancore]
      .filter(([, file]) => new Set(file).size > 1)
      .map(([ancora, file]) => `${ancora}: ${file.join(', ')}`)
    expect(doppie).toEqual([])
  })
})
