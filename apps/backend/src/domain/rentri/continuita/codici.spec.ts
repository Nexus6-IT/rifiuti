import { readdirSync, readFileSync } from 'fs'
import { join } from 'path'
import {
  FONTI_STATO,
  RIALLINEAMENTO_STATI,
  RIALLINEAMENTO_TIPI,
  SERVIZI_RENTRI,
  STATI_ENTE,
  serviziCheProponganoContinuita,
} from './codici'

describe('codici (stessi letterali della migration di K3, §6)', () => {
  it('stati ente', () => {
    expect([...STATI_ENTE]).toEqual([
      'SCONOSCIUTO',
      'OPERATIVO',
      'LENTO',
      'NON_DISPONIBILE',
      'IN_RIPRESA',
    ])
  })
  it('fonti', () => {
    expect([...FONTI_STATO]).toEqual(['PASSIVO', 'SONDA', 'DICHIARAZIONE'])
  })
  it('tipi e stati del riallineamento (§5.2, §5.3)', () => {
    expect([...RIALLINEAMENTO_TIPI]).toEqual([
      'TRASMISSIONE_PERICOLOSO',
      'COPIA_CARTACEA',
      'TRASMISSIONE_REGISTRO',
      'OPERAZIONE_SOSPESA',
      'NUMERO_DA_ANNULLARE',
      'FIR_DIGITALE_DA_VERIFICARE',
    ])
    expect([...RIALLINEAMENTO_STATI]).toEqual([
      'DA_FARE',
      'IN_CORSO',
      'FATTA',
      'IN_ERRORE',
      'NON_DOVUTA',
      'FATTA_ALTROVE',
    ])
  })
  it('servizi (§3.4)', () => {
    expect([...SERVIZI_RENTRI]).toEqual([
      'FORMULARI',
      'CA_RENTRI',
      'VIDIMAZIONE_FORMULARI',
      'DATI_REGISTRI',
      'ANAGRAFICHE',
      'CODIFICHE',
    ])
  })
  it('propongono la continuita solo formulari e ca-rentri (§3.4)', () => {
    expect([...serviziCheProponganoContinuita()].sort()).toEqual(['CA_RENTRI', 'FORMULARI'])
  })
})

describe('purezza del dominio', () => {
  it('nessun import da @nestjs, @prisma, ioredis', () => {
    const file = readdirSync(__dirname).filter(f => f.endsWith('.ts') && !f.endsWith('.spec.ts'))
    expect(file.length).toBeGreaterThanOrEqual(5)
    for (const f of file) {
      const src = readFileSync(join(__dirname, f), 'utf8')
      expect(src).not.toMatch(/from\s+['"](@nestjs|@prisma|ioredis)/)
      expect(src).not.toMatch(/require\(\s*['"](@nestjs|@prisma|ioredis)/)
    }
  })
})
