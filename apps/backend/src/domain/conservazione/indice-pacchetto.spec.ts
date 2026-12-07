import { createHash } from 'crypto'
import { readFileSync } from 'fs'
import { join } from 'path'
import { generaIndice, escapeXml, type DatiIndice } from './indice-pacchetto'

const base: DatiIndice = {
  id: 'pk-1',
  tipo: 'REGISTRO',
  versione: 1,
  chiaveNaturale: 'REGISTRO:esportazione:e1',
  titolare: { partitaIva: '01234567890', codiceFiscale: '01234567890' },
  periodo: { da: new Date('2026-01-01T00:00:00Z'), a: new Date('2026-01-31T00:00:00Z') },
  creatoIl: new Date('2026-02-01T10:00:00Z'),
  documenti: [
    {
      nomeFile: 'b.xml',
      tipoMime: 'application/xml',
      dimensione: 20,
      sha256: 'BB',
      metadati: { z: '1', a: '2' },
    },
    { nomeFile: 'a.xml', tipoMime: 'application/xml', dimensione: 10, sha256: 'aa', metadati: {} },
  ],
}

describe('generaIndice', () => {
  it('e deterministico: ordine di documenti e chiavi diverso, stessi byte e stesso sha', () => {
    const riordinato: DatiIndice = {
      ...base,
      documenti: [{ ...base.documenti[1] }, { ...base.documenti[0], metadati: { a: '2', z: '1' } }],
    }
    const x = generaIndice(base)
    const y = generaIndice(riordinato)
    expect(y.xml.equals(x.xml)).toBe(true)
    expect(y.sha256).toBe(x.sha256)
  })

  it('sha256 uguale a createHash sui byte', () => {
    const r = generaIndice(base)
    expect(r.sha256).toBe(createHash('sha256').update(r.xml).digest('hex'))
  })

  it('documenti ordinati per nome, metadati per chiave, sha in minuscolo', () => {
    const s = generaIndice(base).xml.toString('utf8')
    expect(s.indexOf('a.xml')).toBeLessThan(s.indexOf('b.xml'))
    expect(s.indexOf('nome="a"')).toBeLessThan(s.indexOf('nome="z"'))
    expect(s).toContain('<sha256>bb</sha256>')
    expect(s.startsWith('<?xml version="1.0" encoding="UTF-8"?>\n')).toBe(true)
  })

  it('escape XML di caratteri speciali in elementi e attributi', () => {
    const r = generaIndice({
      ...base,
      documenti: [
        {
          nomeFile: 'a&b<c>.xml',
          tipoMime: 'x',
          dimensione: 1,
          sha256: 'aa',
          metadati: { 'k"1': `v'<&>"` },
        },
      ],
    })
    const s = r.xml.toString('utf8')
    expect(s).toContain('a&amp;b&lt;c&gt;.xml')
    expect(s).toContain('nome="k&quot;1"')
    expect(s).toContain('v&apos;&lt;&amp;&gt;&quot;')
    expect(escapeXml('a\u0000b')).toBe('ab')
  })

  it('nessun campo vuoto emesso', () => {
    const s = generaIndice({
      ...base,
      titolare: {},
      periodo: undefined,
      documenti: [
        { nomeFile: 'a', tipoMime: '', dimensione: 1, sha256: 'aa', metadati: { k: '' } },
      ],
    }).xml.toString('utf8')
    expect(s).not.toMatch(/<(\w+)><\/\1>/)
    expect(s).not.toContain('<titolare>')
    expect(s).not.toContain('<periodo>')
    expect(s).not.toContain('<metadati>')
    expect(s).not.toContain('tipoMime')
  })

  it('cambiando un contenuto cambia lo sha', () => {
    const y = generaIndice({ ...base, versione: 2 })
    expect(y.sha256).not.toBe(generaIndice(base).sha256)
  })
})

describe('purezza del dominio della conservazione', () => {
  it.each([
    'stati',
    'indice-pacchetto',
    'metadati',
    'impronte',
    'scadenze',
    'rapporto',
    'backoff',
    'chiave-naturale',
  ])('%s.ts non importa da @nestjs, @prisma o pg', nome => {
    const sorgente = readFileSync(join(__dirname, `${nome}.ts`), 'utf8')
    expect(sorgente).not.toMatch(/from\s+['"](@nestjs|@prisma|pg)/)
  })
})
