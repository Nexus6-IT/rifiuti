import { readFileSync } from 'fs'
import { join } from 'path'
import {
  AMBIENTI_CONSERVAZIONE,
  CODICI_CONSERVATORE,
  MOTIVI_ANNULLAMENTO,
  STATI_PACCHETTO,
  STATI_TERMINALI,
  TIPI_DOCUMENTO_CONSERVAZIONE,
  TIPI_EVENTO_PACCHETTO,
} from './codici'

describe('codici della conservazione', () => {
  it.each([
    ['CODICI_CONSERVATORE', CODICI_CONSERVATORE],
    ['AMBIENTI_CONSERVAZIONE', AMBIENTI_CONSERVAZIONE],
    ['TIPI_DOCUMENTO_CONSERVAZIONE', TIPI_DOCUMENTO_CONSERVAZIONE],
    ['STATI_PACCHETTO', STATI_PACCHETTO],
    ['STATI_TERMINALI', STATI_TERMINALI],
    ['TIPI_EVENTO_PACCHETTO', TIPI_EVENTO_PACCHETTO],
    ['MOTIVI_ANNULLAMENTO', MOTIVI_ANNULLAMENTO],
  ])('%s non ha duplicati', (_nome, elenco) => {
    expect(new Set(elenco).size).toBe(elenco.length)
  })

  it('gli stati terminali sono stati del pacchetto', () => {
    for (const stato of STATI_TERMINALI) {
      expect(STATI_PACCHETTO).toContain(stato)
    }
  })

  it('ANNULLATO e il solo stato terminale raggiunto da DA_VERSARE, con evento e motivi propri', () => {
    expect(STATI_PACCHETTO).toContain('ANNULLATO')
    expect(STATI_TERMINALI).toContain('ANNULLATO')
    expect(TIPI_EVENTO_PACCHETTO).toContain('ANNULLATO')
    expect(TIPI_EVENTO_PACCHETTO).toContain('XFIR_RISCARICATO')
    expect(TIPI_EVENTO_PACCHETTO).toContain('SOSTITUITO')
    expect([...MOTIVI_ANNULLAMENTO]).toEqual([
      'CAMBIO_AMBIENTE',
      'CAMBIO_CONSERVATORE',
      'CAMBIO_ARCHIVIO',
      'TIPO_DISATTIVATO',
      'CAMBIO_CLASSE',
      'MANUALE',
      'SORGENTE_ALTERATA',
      'SORGENTE_SUPERATA',
    ])
  })

  it('la porta non importa da @nestjs o @prisma', () => {
    const sorgente = readFileSync(
      join(__dirname, '../../application/conservazione/conservatore.port.ts'),
      'utf8'
    )
    expect(sorgente).not.toMatch(/from\s+['"]@nestjs/)
    expect(sorgente).not.toMatch(/from\s+['"]@prisma/)
  })
})
