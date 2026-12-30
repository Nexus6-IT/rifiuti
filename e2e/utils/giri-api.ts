import type { Page } from '@playwright/test'
import { ok } from './legami-api'
import { partitaIvaCasualeValida } from './partita-iva'
import type { AnagraficaCreata, AnagraficheRitiri, SoggettoRitiro } from './ritiri-api'
import { conPrefissoUnico } from './run-id'

/**
 * Supporto API per gli e2e della pianificazione dei giri: produttori con le coordinate, mezzi e autisti
 * del trasportatore dell'azienda di test. Le coordinate si mettono a mano (origine MANUALE), quindi il
 * calcolo automatico non le tocca e non serve nessuna geocodifica.
 */

export interface MezzoDiTest {
  id: string
  targa: string
}

export interface AutistaDiTest {
  id: string
  /** «Cognome Nome», come nella pagina e nella distinta. */
  etichetta: string
}

/** Tutto attorno a Milano, il deposito in centro. */
const DEPOSITO = { latitudine: 45.4642, longitudine: 9.19 }
const PUNTI = [
  { comune: 'Sesto San Giovanni', latitudine: 45.5336, longitudine: 9.2378 },
  { comune: 'Legnano', latitudine: 45.5953, longitudine: 8.9182 },
  { comune: 'Rozzano', latitudine: 45.3837, longitudine: 9.1537 },
  { comune: 'Melegnano', latitudine: 45.3583, longitudine: 9.3236 },
]

const metteIlPunto = (
  token: string,
  sedeId: string,
  { latitudine, longitudine }: { latitudine: number; longitudine: number }
) => ok('PUT', `/giri/coordinate/${sedeId}`, token, { latitudine, longitudine })

/** Quattro produttori, ognuno con la sua sede sulla mappa; mette sulla mappa anche il deposito. */
export async function creaProduttoriSullaMappa(
  token: string,
  a: AnagraficheRitiri,
  creati: AnagraficaCreata[]
): Promise<SoggettoRitiro[]> {
  await metteIlPunto(token, a.trasportatore.sedeId, DEPOSITO)
  const produttori: SoggettoRitiro[] = []
  for (const [i, p] of PUNTI.entries()) {
    const ragioneSociale = conPrefissoUnico(`Prod giri ${i + 1}`)
    const r = await ok<{ id: string; sedeId: string }>('POST', '/registry/produttori', token, {
      ragioneSociale,
      partitaIVA: partitaIvaCasualeValida(),
      sedeLegale: {
        via: 'Via delle Prove',
        civico: String(i + 1),
        cap: '20100',
        comune: p.comune,
        provincia: 'MI',
      },
    })
    creati.push({ segmento: 'produttori', id: r.id })
    await metteIlPunto(token, r.sedeId, p)
    produttori.push({ id: r.id, ragioneSociale, sedeId: r.sedeId })
  }
  return produttori
}

export async function creaMezzo(
  token: string,
  dati: { targa: string; trasportatoreId: string; portataKg: number; adr: boolean }
): Promise<MezzoDiTest> {
  const { id } = await ok<{ id: string }>('POST', '/pese/automezzi', token, dati)
  return { id, targa: dati.targa }
}

export async function creaAutista(
  token: string,
  dati: { nome: string; cognome: string; trasportatoreId: string; adrScadenza: string | null }
): Promise<AutistaDiTest> {
  const { id } = await ok<{ id: string }>('POST', '/autisti', token, dati)
  return { id, etichetta: `${dati.cognome} ${dati.nome}` }
}

const PNG_TRASPARENTE = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGBgAAAABQABpfZFQAAAAABJRU5ErkJggg==',
  'base64'
)

/**
 * Nessuna richiesta esce dalla macchina: le tessere di OpenStreetMap ricevono un PNG trasparente, il
 * resto (i font) viene interrotto. Restituisce l'elenco, che si riempie, delle tessere chieste.
 */
export async function isolaDallEsterno(page: Page): Promise<string[]> {
  const tessere: string[] = []
  await page.route(
    url => /^https?:$/.test(url.protocol) && !['localhost', '127.0.0.1'].includes(url.hostname),
    route => {
      const url = route.request().url()
      if (!new URL(url).hostname.endsWith('tile.openstreetmap.org')) return route.abort()
      tessere.push(url)
      return route.fulfill({ contentType: 'image/png', body: PNG_TRASPARENTE })
    }
  )
  return tessere
}
