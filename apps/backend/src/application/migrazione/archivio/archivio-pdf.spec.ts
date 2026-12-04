import {
  definizioneRegistroArchivio,
  generaPdfRegistro,
  RigaRegistroArchivio,
} from './archivio-pdf'

const riga = (n: number): RigaRegistroArchivio => ({
  protocollo: String(n),
  registro: 'REG1',
  data: '2022-03-04',
  causale: 'A1',
  cer: '15 01 01',
  quantitaKg: 125.5,
  controparte: 'PRODUTTORE UNO SRL (000001)',
  annullato: n % 2 === 0,
})

const ingresso = (righe: RigaRegistroArchivio[]) => ({
  azienda: 'Archivio SRL',
  partitaIva: '01234567897',
  archivio: 'WW00012022',
  anno: 2022,
  parte: 1,
  parti: 1,
  righeTotali: righe.length,
  hashPacchetto: 'a'.repeat(64),
  righe,
})

const testo = (v: unknown): string => JSON.stringify(v)

describe('I11 T4: PDF del registro di un anno precedente', () => {
  it('intestazione con azienda, anno, archivio e impronta; dicitura di sola consultazione', () => {
    const def = definizioneRegistroArchivio(ingresso([riga(1)]))
    const t = testo(def.content)
    expect(t).toContain('Archivio SRL')
    expect(t).toContain('01234567897')
    expect(t).toContain('2022')
    expect(t).toContain('WW00012022')
    expect(t).toContain('a'.repeat(64))
    expect(t).toMatch(/sola consultazione/i)
    expect(t).toMatch(/non sostituisce/i)
  })

  it('una riga di tabella per annotazione, piu l intestazione; date e quantita in italiano', () => {
    const def = definizioneRegistroArchivio(ingresso([riga(1), riga(2), riga(3)]))
    const tabella = (def.content as any[]).find(c => c.table)
    expect(tabella.table.body).toHaveLength(4)
    expect(tabella.table.headerRows).toBe(1)
    const prima = tabella.table.body[1].map((c: any) => (typeof c === 'string' ? c : c.text))
    expect(prima).toContain('04/03/2022')
    expect(prima).toContain('125,5')
    expect(prima).toContain('15 01 01')
  })

  it('le annotazioni annullate si vedono (barrate, con la dicitura)', () => {
    const def = definizioneRegistroArchivio(ingresso([riga(2)]))
    const t = testo(def.content)
    expect(t).toMatch(/annullat/i)
  })

  it('dati mancanti non rompono la stampa', () => {
    const vuota: RigaRegistroArchivio = {
      protocollo: null,
      registro: null,
      data: null,
      causale: null,
      cer: null,
      quantitaKg: null,
      controparte: null,
      annullato: false,
    }
    expect(() => definizioneRegistroArchivio(ingresso([vuota]))).not.toThrow()
  })

  it('genera un PDF vero', async () => {
    const pdf = await generaPdfRegistro(ingresso([riga(1), riga(2)]))
    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-')
    expect(pdf.length).toBeGreaterThan(1000)
  })
})
