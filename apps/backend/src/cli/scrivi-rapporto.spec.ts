import { execFileSync } from 'child_process'
import * as fs from 'fs'
import {
  chmodSync,
  linkSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { scriviRapportoRiservato } from './scrivi-rapporto'

jest.mock('fs', () => {
  const reale = jest.requireActual<typeof import('fs')>('fs')
  return {
    ...reale,
    writeSync: jest.fn(reale.writeSync),
    fchmodSync: jest.fn(reale.fchmodSync),
    fsyncSync: jest.fn(reale.fsyncSync),
  }
})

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

  it('il contenuto non viene mai scritto mentre il file ha un modo diverso da 600', () => {
    const f = join(dir, 'ordine.json')
    writeFileSync(f, 'vecchio')
    chmodSync(f, 0o644)
    const modiAllaScrittura: number[] = []
    const spia = jest.mocked(fs.writeSync)
    const reale = jest.requireActual<typeof import('fs')>('fs').writeSync
    spia.mockClear()
    spia.mockImplementation(((fd: number, ...resto: unknown[]) => {
      modiAllaScrittura.push(fs.fstatSync(fd).mode & 0o777)
      return (reale as (...a: unknown[]) => number)(fd, ...resto)
    }) as typeof fs.writeSync)
    try {
      scriviRapportoRiservato(f, 'nuovo')
    } finally {
      spia.mockImplementation(reale)
    }
    expect(modiAllaScrittura.length).toBeGreaterThan(0)
    expect(modiAllaScrittura.every(m => m === 0o600)).toBe(true)
    expect(readFileSync(f, 'utf8')).toBe('nuovo')
  })

  it('un contenuto piu corto sostituisce per intero quello vecchio', () => {
    const f = join(dir, 'corto.json')
    writeFileSync(f, 'contenuto vecchio molto lungo')
    scriviRapportoRiservato(f, 'x')
    expect(readFileSync(f, 'utf8')).toBe('x')
  })

  it('non segue un symlink preesistente: rifiuta e non tocca il bersaglio', () => {
    const bersaglio = join(dir, 'bersaglio.txt')
    writeFileSync(bersaglio, 'intatto')
    chmodSync(bersaglio, 0o644)
    const link = join(dir, 'link.json')
    symlinkSync(bersaglio, link)
    expect(() => scriviRapportoRiservato(link, 'nuovo')).toThrow()
    expect(readFileSync(bersaglio, 'utf8')).toBe('intatto')
    expect(modo(bersaglio)).toBe(0o644)
  })

  it('un errore di fchmod (EPERM) porta il percorso nel messaggio e conserva il code', () => {
    const f = join(dir, 'eperm.json')
    writeFileSync(f, 'vecchio')
    const reale = jest.requireActual<typeof import('fs')>('fs').fchmodSync
    jest.mocked(fs.fchmodSync).mockImplementationOnce(() => {
      throw Object.assign(new Error('EPERM: operation not permitted, fchmod'), { code: 'EPERM' })
    })
    let errore: NodeJS.ErrnoException | undefined
    try {
      scriviRapportoRiservato(f, 'nuovo')
    } catch (e) {
      errore = e as NodeJS.ErrnoException
    }
    jest.mocked(fs.fchmodSync).mockImplementation(reale)
    expect(errore?.message).toContain(f)
    expect(errore?.code).toBe('EPERM')
    expect(readFileSync(f, 'utf8')).toBe('vecchio')
  })

  it('un errore di open (cartella) porta il percorso e il code', () => {
    let errore: NodeJS.ErrnoException | undefined
    try {
      scriviRapportoRiservato(dir, 'x')
    } catch (e) {
      errore = e as NodeJS.ErrnoException
    }
    expect(errore?.message).toContain(dir)
    expect(errore?.code).toBe('EISDIR')
  })

  it('rifiuta un hard link senza scrivere ne cambiare i permessi', () => {
    const bersaglio = join(dir, 'hl-bersaglio.txt')
    writeFileSync(bersaglio, 'intatto')
    chmodSync(bersaglio, 0o644)
    const link = join(dir, 'hl.json')
    linkSync(bersaglio, link)
    expect(() => scriviRapportoRiservato(link, 'nuovo')).toThrow(/hard link|nlink/i)
    expect(readFileSync(bersaglio, 'utf8')).toBe('intatto')
    expect(modo(bersaglio)).toBe(0o644)
  })

  it('il contenuto va su disco (fsync) dopo l ultima scrittura', () => {
    jest.mocked(fs.fsyncSync).mockClear()
    jest.mocked(fs.writeSync).mockClear()
    scriviRapportoRiservato(join(dir, 'durevole.json'), '{}')
    expect(fs.fsyncSync).toHaveBeenCalledTimes(1)
    expect(jest.mocked(fs.fsyncSync).mock.invocationCallOrder[0]).toBeGreaterThan(
      jest.mocked(fs.writeSync).mock.invocationCallOrder[0]
    )
  })

  it('rifiuta un file non regolare (FIFO) senza bloccarsi', () => {
    const f = join(dir, 'coda')
    execFileSync('mkfifo', [f])
    expect(() => scriviRapportoRiservato(f, 'nuovo')).toThrow(f)
  })
})
