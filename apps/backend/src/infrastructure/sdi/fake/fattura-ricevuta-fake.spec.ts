import { validaFatturaPA } from '../../fatturapa/valida-xsd'
import {
  datiDaIdFake,
  idFatturaRicevutaFake,
  xmlFatturaRicevutaFake,
} from './fattura-ricevuta-fake'

const d = {
  cessionario: '01234567890',
  cedente: '09876543210',
  tipo: 'TD01',
  numero: 'FT-12',
  data: '2026-11-18',
}

describe('id delle fatture ricevute del fake', () => {
  it('ha il formato fake-ric:<cessionario>:<cedente>:<tipo>:<numero>:<data> e si rilegge', () => {
    const id = idFatturaRicevutaFake(d)
    expect(id).toBe('fake-ric:01234567890:09876543210:TD01:FT-12:2026-11-18')
    expect(datiDaIdFake(id)).toEqual(d)
  })

  it('rifiuta i due punti in un campo', () => {
    expect(() => idFatturaRicevutaFake({ ...d, numero: '1:2' })).toThrow()
  })

  it.each([
    '',
    'fake-1',
    'fake-ric:a:b:c:d',
    'fake-ric:a:b:c:d:2026-11-18:x',
    'fake-ric::b:TD01:1:2026-11-18',
    'fake-ric:a:b:TD01:1:18/11/2026',
    'altro:a:b:TD01:1:2026-11-18',
  ])('id non leggibile %j: null', id => {
    expect(datiDaIdFake(id)).toBeNull()
  })
})

describe('xmlFatturaRicevutaFake', () => {
  const xml = () => xmlFatturaRicevutaFake(d).toString('utf8')

  it('e deterministico, con un body da 122.00 e il cedente di prova', () => {
    expect(xmlFatturaRicevutaFake(d)).toEqual(xmlFatturaRicevutaFake({ ...d }))
    expect(xml().match(/<FatturaElettronicaBody>/g)).toHaveLength(1)
    expect(xml()).toContain('<ImportoTotaleDocumento>122.00</ImportoTotaleDocumento>')
    expect(xml()).toContain('<Denominazione>Fornitore di prova 09876543210</Denominazione>')
    expect(xml()).toContain('<Data>2026-11-18</Data>')
  })

  it('e valido contro l XSD ufficiale', async () => {
    expect(await validaFatturaPA(xml())).toEqual({ valido: true, errori: [] })
  })

  it('i valori sono sottoposti a escape', async () => {
    const x = xmlFatturaRicevutaFake({ ...d, numero: 'A&B<1>', cedente: '<x>&' }).toString('utf8')
    expect(x).toContain('<Numero>A&amp;B&lt;1&gt;</Numero>')
    expect(x).toContain('Fornitore di prova &lt;x&gt;&amp;</Denominazione>')
    expect(x).not.toContain('<x>')
  })
})
