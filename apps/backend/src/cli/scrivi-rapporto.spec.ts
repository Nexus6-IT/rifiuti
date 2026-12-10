import { chmodSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { scriviRapportoRiservato } from './scrivi-rapporto'

describe('scriviRapportoRiservato', () => {
  const dir = mkdtempSync(join(tmpdir(), 'rapporto-'))
  afterAll(() => rmSync(dir, { recursive: true, force: true }))
  const modo = (f: string) => statSync(f).mode & 0o777

  it('un file nuovo nasce con modo 600', () => {
    const f = join(dir, 'nuovo.json')
    scriviRapportoRiservato(f, '{}')
    expect(modo(f)).toBe(0o600)
  })

  it('un file preesistente a 644 diventa 600 e viene riscritto', () => {
    const f = join(dir, 'esistente.json')
    writeFileSync(f, 'vecchio')
    chmodSync(f, 0o644)
    scriviRapportoRiservato(f, 'nuovo')
    expect(modo(f)).toBe(0o600)
    expect(readFileSync(f, 'utf8')).toBe('nuovo')
  })
})
