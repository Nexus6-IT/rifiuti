import { ExportService } from './export.service'
import { Movimento } from '../../features/registro/registro.service'
import { FIR } from '../../shared/models/fir.model'

function mov(parziale: Partial<Movimento> = {}): Movimento {
  return {
    id: 'm1',
    tenantId: 't1',
    progressiveNumber: 12,
    progressiveYear: 2026,
    type: 'CARICO',
    movementDate: '2026-10-20',
    registrationDate: '2026-10-21',
    causale: 'PRODUZIONE_INTERNA',
    cerCode: '17 04 05',
    quantity: 120,
    unit: 'KG',
    entryHash: 'abc',
    createdAt: '2026-10-21T08:00:00.000Z',
    ...parziale,
  }
}

const ricopia = (n: number) => ({
  progressiveNumber: n,
  progressiveYear: 2026,
  tipoAnnotazione: 'ORDINARIA' as const,
})

describe('ExportService - registro con rettifiche e annullamenti', () => {
  const servizio = new ExportService()
  const movimenti = [
    mov({ id: 'a', progressiveNumber: 1, stato: 'RETTIFICATO' }),
    mov({ id: 'b', progressiveNumber: 2, tipoAnnotazione: 'RETTIFICA', rettificaDi: ricopia(1) }),
    mov({
      id: 'c',
      progressiveNumber: 3,
      tipoAnnotazione: 'ANNULLAMENTO',
      rettificaDi: ricopia(2),
      stato: 'ANNULLATO',
    }),
    mov({ id: 'd', progressiveNumber: 4, tipoAnnotazione: 'ORDINARIA', stato: 'VIGENTE' }),
    mov({ id: 'e', progressiveNumber: 5 }), // backend senza i nuovi campi
  ]

  it('PDF: colonne Annotazione e Stato, con il quantitativo ancora nella colonna giusta', () => {
    const { head, body } = servizio.tabellaRegistroPdf(movimenti)
    expect(head).toContain('Annotazione')
    expect(head).toContain('Stato')
    const iAnn = head.indexOf('Annotazione')
    const iSta = head.indexOf('Stato')
    expect(body.map(r => r[iAnn])).toEqual([
      'Ordinaria',
      'Rettifica di 1/2026',
      'Annullamento di 2/2026',
      'Ordinaria',
      'Ordinaria',
    ])
    expect(body.map(r => r[iSta])).toEqual([
      'Rettificato',
      'Vigente',
      'Annullato',
      'Vigente',
      'Vigente',
    ])
    expect(body.every(r => r.length === head.length)).toBeTrue()
    expect(body[0][head.indexOf('Quantità')]).toBe('120 KG')
  })

  it('PDF con la colonna Sede: la colonna Quantità resta il decimo campo (indice 9)', () => {
    const meta = { etichettaSede: () => 'Sede A' }
    const { head } = servizio.tabellaRegistroPdf(movimenti, meta)
    expect(head.indexOf('Sede')).toBe(1)
    expect(head.indexOf('Quantità')).toBe(9)
    expect(servizio.tabellaRegistroPdf(movimenti).head.indexOf('Quantità')).toBe(8)
  })

  it('Excel: il periodo e la sede filtrati stanno sopra la tabella', () => {
    const periodo = { filtroDal: '2026-03-01', filtroAl: '2026-03-31' }
    const foglio = servizio.foglioRegistroExcel(movimenti, { ...periodo, sede: 'Sede A' })
    expect(foglio['A1'].v).toBe('Periodo: dal 01/03/2026 al 31/03/2026')
    expect(foglio['A2'].v).toBe('Sede: Sede A')
    expect(foglio['A4'].v).toBe('Progressivo')

    expect(servizio.foglioRegistroExcel(movimenti, { filtroAl: '2026-03-31' })['A1'].v).toBe(
      'Periodo: al 31/03/2026'
    )
    expect(servizio.foglioRegistroExcel(movimenti, {})['A1'].v).toBe('Progressivo')
  })

  it('Excel: colonne Annotazione e Stato su ogni riga', () => {
    const righe = servizio.righeRegistroExcel(movimenti)
    expect(righe.map(r => r['Annotazione'])).toEqual([
      'Ordinaria',
      'Rettifica di 1/2026',
      'Annullamento di 2/2026',
      'Ordinaria',
      'Ordinaria',
    ])
    expect(righe.map(r => r['Stato'])).toEqual([
      'Rettificato',
      'Vigente',
      'Annullato',
      'Vigente',
      'Vigente',
    ])
    expect(Object.keys(righe[0])).toEqual(
      jasmine.arrayContaining(['Progressivo', 'Tipo', 'Annotazione', 'Stato', 'Causale', 'CER'])
    )
  })

  it('la colonna Causale usa la descrizione dell’API, con ripiego sul codice', () => {
    const movimenti = [
      mov({ causale: 'AZ_RESO', causaleDescrizione: 'Reso da cliente' }),
      mov({ id: 'm2', causale: 'AZ_CANCELLATA' }),
    ]
    const righe = servizio.righeRegistroExcel(movimenti)
    expect(righe.map(r => r['Causale'])).toEqual(['Reso da cliente', 'AZ_CANCELLATA'])
    const pdf = servizio.tabellaRegistroPdf(movimenti)
    const i = pdf.head.indexOf('Causale')
    expect(pdf.body.map(riga => riga[i])).toEqual(['Reso da cliente', 'AZ_CANCELLATA'])
  })
})

describe('ExportService - PDF di dettaglio del FIR', () => {
  const servizio = new ExportService()
  const fir = (unitaMisura: string, pesoEffettivo?: number) =>
    ({
      rifiuto: { cerCode: '17 04 05', quantita: 2, unitaMisura, statoFisico: 'SOLIDO' },
      pesoEffettivo,
    }) as unknown as FIR

  it('il peso effettivo esce con l unita del FIR, non con kg fisso', () => {
    const righe = servizio.righeRifiutoPdf(fir('T', 2.5))
    expect(righe.find(r => r[0] === 'Peso Effettivo')).toEqual(['Peso Effettivo', '2.5 T'])
    expect(righe.find(r => r[0] === 'Quantità Dichiarata')).toEqual(['Quantità Dichiarata', '2 T'])
  })

  it('un peso a destino pari a 0 non e assente', () => {
    const righe = servizio.righeRifiutoPdf(fir('T', 0))
    expect(righe.find(r => r[0] === 'Peso Effettivo')).toEqual(['Peso Effettivo', '0 T'])
  })

  it('senza peso a destino resta N/D', () => {
    const righe = servizio.righeRifiutoPdf(fir('KG'))
    expect(righe.find(r => r[0] === 'Peso Effettivo')).toEqual(['Peso Effettivo', 'N/D'])
  })
})
