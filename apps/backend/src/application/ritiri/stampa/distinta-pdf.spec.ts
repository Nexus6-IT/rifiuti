import { pngDiProva } from '../../../test-support/png-di-prova'
import { pngIdatNonZlib } from '../../../test-support/png-malevoli'
import {
  definizioneDistinta,
  FIR_NON_GENERATO,
  logoValido,
  nomeFileDistinta,
  ordinaRigheDistinta,
  sceglieModelloDistinta,
  type DatiDistinta,
  type ModelloStampaDistinta,
  type RigaDistinta,
} from './distinta-pdf'

const riga = (o: Partial<RigaDistinta> = {}): RigaDistinta => ({
  fascia: 'MATTINA',
  ordineGiro: 1,
  produttore: 'Rossi Srl',
  indirizzoSede: 'Via Roma 1, Roma',
  cerCode: '150101',
  quantitaPresunta: '1250.5',
  numeroFir: null,
  ...o,
})
const dati = (righe: RigaDistinta[]): DatiDistinta => ({
  data: '2026-11-12',
  automezzo: { targa: 'AB 123 CD', descrizione: 'Iveco' },
  righe,
})
const modello = (o: Partial<ModelloStampaDistinta> = {}): ModelloStampaDistinta => ({
  ambito: 'DISTINTA_RITIRI',
  logoBase64: null,
  headerText: 'Intestazione custom',
  footerText: 'Piè custom',
  primaryColor: '#112233',
  secondaryColor: '#445566',
  ...o,
})
const testo = (d: unknown) => JSON.stringify(d)

describe('distinta dei ritiri, definizione pura', () => {
  it('mostra data, mezzo, produttore, sede, CER e quantita` in formato italiano', () => {
    const t = testo(definizioneDistinta(dati([riga()]), null))
    expect(t).toContain('12/11/2026')
    expect(t).toContain('AB 123 CD - Iveco')
    expect(t).toContain('Rossi Srl')
    expect(t).toContain('Via Roma 1, Roma')
    expect(t).toContain('150101')
    expect(t).toContain('1.250,5')
  })

  it("mostra l'autista nell'intestazione solo se la distinta e' per un autista", () => {
    const senza = testo(definizioneDistinta(dati([riga()]), null))
    expect(senza).not.toContain('Autista:')
    const con = testo(definizioneDistinta({ ...dati([riga()]), autista: 'Bianchi Luca' }, null))
    expect(con).toContain('Autista: Bianchi Luca')
  })

  it('senza FIR scrive «FIR non generato», con FIR il numero', () => {
    const t = testo(definizioneDistinta(dati([riga(), riga({ numeroFir: 'XYZ123/26' })]), null))
    expect(t.split(FIR_NON_GENERATO)).toHaveLength(2)
    expect(t).toContain('XYZ123/26')
  })

  it('segue il numero del giro, qualunque sia la fascia', () => {
    const r = ordinaRigheDistinta([
      riga({ produttore: 'C', fascia: 'MATTINA', ordineGiro: 3 }),
      riga({ produttore: 'B', fascia: null, ordineGiro: 2 }),
      riga({ produttore: 'A', fascia: 'POMERIGGIO', ordineGiro: 1 }),
    ])
    expect(r.map(x => x.produttore)).toEqual(['A', 'B', 'C'])
  })

  it("a parità di numero resta l'ordine di arrivo (creazione)", () => {
    const r = ordinaRigheDistinta([
      riga({ produttore: 'Z', fascia: 'POMERIGGIO', ordineGiro: 1 }),
      riga({ produttore: 'A', fascia: 'MATTINA', ordineGiro: 1 }),
    ])
    expect(r.map(x => x.produttore)).toEqual(['Z', 'A'])
  })

  it('senza numero: in fondo al loro mezzo, per fascia e poi produttore', () => {
    const senza = { mezzo: 'AA111AA', ordineGiro: null }
    const r = ordinaRigheDistinta([
      riga({ produttore: 'Altro mezzo', mezzo: 'BB222BB', ordineGiro: 1 }),
      riga({ produttore: 'E', fascia: null, ...senza }),
      riga({ produttore: 'D', fascia: 'POMERIGGIO', ...senza }),
      riga({ produttore: 'C', fascia: 'MATTINA', ...senza }),
      riga({ produttore: 'B', fascia: 'MATTINA', ...senza }),
      riga({ produttore: 'A', fascia: 'POMERIGGIO', mezzo: 'AA111AA', ordineGiro: 9 }),
    ])
    expect(r.map(x => x.produttore)).toEqual(['A', 'B', 'C', 'D', 'E', 'Altro mezzo'])
  })

  it('la colonna «Fascia» si ristampa a ogni cambio, anche se la fascia torna', () => {
    const def = definizioneDistinta(
      dati([
        riga({ ordineGiro: 1, fascia: 'MATTINA' }),
        riga({ ordineGiro: 2, fascia: 'MATTINA' }),
        riga({ ordineGiro: 3, fascia: null }),
        riga({ ordineGiro: 4, fascia: 'MATTINA' }),
      ]),
      null
    )
    const [, tabella] = def.content as unknown as [
      unknown,
      { table: { body: Array<Array<{ text: string }>> } },
    ]
    expect(tabella.table.body.slice(1).map(r => r[0].text)).toEqual([
      'Mattina',
      '',
      'Senza fascia',
      'Mattina',
    ])
  })

  it('con piu mezzi ordina prima per mezzo (senza mezzo in fondo), poi per giro', () => {
    const r = ordinaRigheDistinta([
      riga({ produttore: 'B1', mezzo: 'BB222BB', ordineGiro: 1 }),
      riga({ produttore: 'N1', mezzo: null, ordineGiro: 1 }),
      riga({ produttore: 'A2', mezzo: 'AA111AA', ordineGiro: 2 }),
      riga({ produttore: 'A1', mezzo: 'AA111AA', ordineGiro: 1 }),
    ])
    expect(r.map(x => x.produttore)).toEqual(['A1', 'A2', 'B1', 'N1'])
  })

  it('tutti i mezzi: un blocco con la targa per mezzo, e uno «Senza mezzo»; un mezzo solo: nessun blocco', () => {
    const righe = [
      riga({ produttore: 'B1', mezzo: 'BB222BB' }),
      riga({ produttore: 'N1', mezzo: null }),
      riga({ produttore: 'A1', mezzo: 'AA111AA' }),
    ]
    const t = testo(definizioneDistinta({ ...dati(righe), automezzo: null }, null))
    const pos = (x: string) => t.indexOf(x)
    expect(pos('Mezzo: AA111AA')).toBeGreaterThan(-1)
    expect(pos('Mezzo: AA111AA')).toBeLessThan(pos('A1'))
    expect(pos('A1')).toBeLessThan(pos('Mezzo: BB222BB'))
    expect(pos('Mezzo: BB222BB')).toBeLessThan(pos('B1'))
    expect(pos('B1')).toBeLessThan(pos('Senza mezzo'))
    expect(pos('Senza mezzo')).toBeLessThan(pos('N1'))
    const unico = testo(definizioneDistinta(dati(righe), null))
    expect(unico).not.toContain('Senza mezzo')
    expect(unico).not.toContain('Mezzo: AA111AA')
  })

  it('senza righe indica che non ci sono ritiri', () => {
    expect(testo(definizioneDistinta(dati([]), null))).toContain('Nessun ritiro programmato')
  })

  it('applica intestazione, piè di pagina e colori del modello', () => {
    const def = definizioneDistinta(dati([riga()]), modello())
    expect(testo(def)).toContain('Intestazione custom')
    expect(testo(def)).toContain('#112233')
    const footer = (def.footer as (p: number, t: number) => unknown)(2, 3)
    expect(testo(footer)).toContain('Piè custom')
    expect(testo(footer)).toContain('Pagina 2 di 3')
  })

  it('un colore non esadecimale ricade sul predefinito', () => {
    const t = testo(definizioneDistinta(dati([riga()]), modello({ primaryColor: 'red;x' })))
    expect(t).not.toContain('red;x')
  })

  it('sceglie DISTINTA_RITIRI, poi GENERALE, poi nessuno', () => {
    const g = modello({ ambito: 'GENERALE' })
    const d = modello({ ambito: 'DISTINTA_RITIRI' })
    expect(sceglieModelloDistinta([g, d])).toBe(d)
    expect(sceglieModelloDistinta([modello({ ambito: 'FIR' }), g])).toBe(g)
    expect(sceglieModelloDistinta([modello({ ambito: 'FIR' })])).toBeNull()
  })

  it('il logo con magic bytes sbagliati non finisce nel PDF', () => {
    const png = 'data:image/png;base64,' + pngDiProva(60, 30).toString('base64')
    const falso = 'data:image/png;base64,' + Buffer.from('not an image!').toString('base64')
    expect(logoValido(png)).toBe(png)
    expect(logoValido(falso)).toBeNull()
    // PNG con magic giusti ma corpo corrotto (anche gia' salvato nel database): nessun logo.
    const corrotto = 'data:image/png;base64,' + pngIdatNonZlib().toString('base64')
    expect(logoValido(corrotto)).toBeNull()
    expect(testo(definizioneDistinta(dati([riga()]), modello({ logoBase64: png })))).toContain(
      '"image"'
    )
    expect(
      testo(definizioneDistinta(dati([riga()]), modello({ logoBase64: falso })))
    ).not.toContain('"image"')
  })

  it("il logo come base64 puro (senza data:) e' accettato e diventa data URL", () => {
    const puro = pngDiProva(60, 30).toString('base64')
    expect(logoValido(puro)).toBe(`data:image/png;base64,${puro}`)
  })

  it('nome file senza caratteri spuri', () => {
    expect(nomeFileDistinta(dati([]))).toBe('distinta-ritiri-2026-11-12-AB123CD.pdf')
  })
})
