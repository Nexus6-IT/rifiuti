import { ESONERI_GUIDA, REGISTRO_GUIDA } from './registro'

/** I sorgenti dell'app sono serviti da Karma (v. `files` in karma.conf.js). */
async function sorgenti(): Promise<Map<string, string>> {
  const karma = (window as unknown as { __karma__: { files: Record<string, string> } }).__karma__
  const percorsi = Object.keys(karma.files).filter(
    f => /\/src\/app\/.*\.(ts|html)$/.test(f) && !/\.spec\.ts$/.test(f)
  )
  const testi = await Promise.all(percorsi.map(async p => (await fetch(p)).text()))
  return new Map(percorsi.map((p, i) => [p, testi[i]]))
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
  })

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
