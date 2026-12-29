// Dettaglio leggibile di una fattura ricevuta (4.5p). I testi vengono da un file non fidato e in
// `dati` importi, prezzi e scadenze sono testo NON validato: si formattano all'italiana solo i
// valori riconosciuti, gli altri restano come sono. Nel template solo `{{ }}` (escape sempre).
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import * as Handlebars from 'handlebars'
import type {
  AllegatoLetto,
  BodyLetto,
} from '../../../infrastructure/fatturapa/ricevute/leggi-fattura-pa'

/** Parte del `jsonb` `dati` che finisce nella pagina (gli allegati arrivano già a parte). */
export type DatiFatturaRicevuta = Pick<
  BodyLetto,
  'causale' | 'righe' | 'riepiloghi' | 'pagamento' | 'totaleCalcolato'
>

export interface DettaglioDaStampare {
  cedente: string
  cedenteId: string
  tipoDocumento: string
  numero: string
  data: string
  totale: string
  divisa: string
  allegati: AllegatoLetto[]
  prova: boolean
  dati: DatiFatturaRicevuta
}

const modello = Handlebars.create().compile(
  readFileSync(join(__dirname, 'dettaglio-fattura-ricevuta.hbs'), 'utf8')
)

type Oggetto = Record<string, unknown>

const oggetto = (v: unknown): Oggetto => (v && typeof v === 'object' ? (v as Oggetto) : {})
const elenco = (v: unknown): unknown[] => (Array.isArray(v) ? v : [])
const testo = (v: unknown): string => (typeof v === 'string' ? v : '')

/** `1234.5` → `1.234,50`, con almeno `decimali` cifre decimali; altro testo resta com'è. */
function numero(v: unknown, decimali: number): string {
  const trovato = /^(-?)(\d{1,13})(?:\.(\d{1,8}))?$/.exec(testo(v))
  if (!trovato) return testo(v)
  const [, segno, intero, frazione = ''] = trovato
  const cifre = frazione.replace(/0+$/, '').padEnd(decimali, '0')
  const migliaia = intero.replace(/\B(?=(\d{3})+(?!\d))/g, '.')
  return `${segno}${migliaia}${cifre ? `,${cifre}` : ''}`
}

const importo = (v: unknown): string => numero(v, 2)

function percentuale(v: unknown): string {
  const formattata = numero(v, 0)
  return formattata === testo(v) && !/^-?\d+$/.test(formattata) ? formattata : `${formattata}%`
}

/** `aaaa-mm-gg` esistente → `gg/mm/aaaa`; altro testo resta com'è. */
function giorno(v: unknown): string {
  const trovato = /^(\d{4})-(\d{2})-(\d{2})$/.exec(testo(v))
  if (!trovato) return testo(v)
  const data = new Date(`${trovato[0]}T00:00:00Z`)
  if (Number.isNaN(data.getTime()) || !data.toISOString().startsWith(trovato[0])) return trovato[0]
  return `${trovato[3]}/${trovato[2]}/${trovato[1]}`
}

export function renderDettaglioFatturaRicevuta(d: DettaglioDaStampare): string {
  const dati = oggetto(d.dati)
  const pagamento = dati.pagamento ? oggetto(dati.pagamento) : null
  return modello({
    cedente: d.cedente,
    cedenteId: d.cedenteId,
    tipoDocumento: d.tipoDocumento,
    numero: d.numero,
    data: giorno(d.data),
    totale: `${importo(d.totale)} ${d.divisa === 'EUR' ? '€' : d.divisa}`,
    prova: d.prova,
    totaleCalcolato: dati.totaleCalcolato === true,
    causale: elenco(dati.causale).map(testo),
    righe: elenco(dati.righe).map(riga => {
      const r = oggetto(riga)
      return {
        numero: testo(r.numero),
        descrizione: testo(r.descrizione),
        quantita: numero(r.quantita, 0),
        unitaMisura: testo(r.unitaMisura),
        prezzoUnitario: importo(r.prezzoUnitario),
        prezzoTotale: importo(r.prezzoTotale),
        aliquotaIva: percentuale(r.aliquotaIva),
        natura: testo(r.natura),
      }
    }),
    riepiloghi: elenco(dati.riepiloghi).map(riepilogo => {
      const r = oggetto(riepilogo)
      return {
        aliquotaIva: percentuale(r.aliquotaIva),
        natura: testo(r.natura),
        imponibile: importo(r.imponibile),
        imposta: importo(r.imposta),
        esigibilita: testo(r.esigibilita),
      }
    }),
    pagamento: pagamento && {
      condizioni: testo(pagamento.condizioni),
      dettagli: elenco(pagamento.dettagli).map(dettaglio => {
        const p = oggetto(dettaglio)
        return {
          modalita: testo(p.modalita),
          scadenza: giorno(p.scadenza),
          importo: importo(p.importo),
          iban: testo(p.iban),
        }
      }),
    },
    allegati: elenco(d.allegati).map(oggetto),
  })
}
