/**
 * Generatore del CSV con il centro di ogni comune italiano, dato di riferimento per la
 * pianificazione dei giri. Script una tantum: a runtime non c'è nessuna chiamata esterna.
 *
 * Fonte: Wikidata, proprietà P635 (codice ISTAT) e P625 (coordinate),
 *        interrogata su https://query.wikidata.org/sparql
 * Data di estrazione: 2026-12-28
 * Licenza dei dati: CC0 1.0 (pubblico dominio), vedi reference-data/LICENZE.md
 *
 * Produce `reference-data/coordinate-comuni.csv` (`code;lat;lon`, con header) per i soli codici
 * presenti in `comuni.csv`. Se un codice ha più coordinate vale quella dell'item con il numero
 * più basso. Sotto il 99% di copertura non scrive nulla.
 *
 * `comuni.csv` porta anche codici ISTAT superati. Solo per i comuni rimasti senza coordinate si
 * cercano i codici storici (tutti i valori di P635 non deprecati): l'item è accettato se il suo
 * nome italiano e una delle sue province, attuale o passata (P131, sigla P395), coincidono con quelli
 * di `comuni.csv`; con più item di coordinate diverse il comune resta fra i mancanti.
 *
 * Uso: node prisma/build-coordinate-comuni.js
 */

const fs = require('fs')
const path = require('path')

const CARTELLA = path.join(__dirname, 'reference-data')
const COPERTURA_MINIMA = 0.99
const QUERY = 'SELECT ?item ?istat ?coord WHERE { ?item wdt:P635 ?istat ; wdt:P625 ?coord . }'
/** Limiti dell'Italia usati per le coordinate. */
const LIMITI = { lat: [35.4, 47.1], lon: [6.6, 18.6] }

const queryStorici = codici => `SELECT ?item ?istat ?coord ?nome ?sigla WHERE {
  VALUES ?istat { ${codici.map(c => `"${c}"`).join(' ')} }
  ?item p:P635 ?dichiarazione ; wdt:P625 ?coord ; rdfs:label ?nome .
  ?dichiarazione ps:P635 ?istat ; wikibase:rank ?rango .
  FILTER(?rango != wikibase:DeprecatedRank)
  FILTER(LANG(?nome) = "it" || LANG(?nome) = "mul")
  ?item p:P131 ?appartenenza . ?appartenenza ps:P131 ?provincia . ?provincia wdt:P395 ?sigla .
}`

/** Senza maiuscole, accenti, apostrofi, trattini e spazi doppi. */
const normalizzaNome = nome =>
  nome
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/['’`-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()

const numeroItem = uri => Number(uri.slice(uri.lastIndexOf('/Q') + 2))

async function scarica(query) {
  const url = `https://query.wikidata.org/sparql?query=${encodeURIComponent(query)}`
  const risposta = await fetch(url, {
    headers: {
      Accept: 'application/sparql-results+json',
      'User-Agent': 'reference-data-build/1.0',
    },
    signal: AbortSignal.timeout(90_000),
  })
  if (!risposta.ok) throw new Error(`query.wikidata.org ha risposto ${risposta.status}`)
  return (await risposta.json()).results.bindings
}

/** Righe leggibili e dentro i limiti, ordinate per item (e per punto, per un esito ripetibile). */
function leggi(righe) {
  return righe
    .flatMap(r => {
      const punto = /^Point\((-?[\d.]+) (-?[\d.]+)\)$/i.exec(r.coord.value)
      if (!punto) return []
      const lat = Number(punto[2])
      const lon = Number(punto[1])
      const dentro =
        lat >= LIMITI.lat[0] && lat <= LIMITI.lat[1] && lon >= LIMITI.lon[0] && lon <= LIMITI.lon[1]
      const codice = r.istat.value.trim()
      if (!dentro || !/^\d{6}$/.test(codice)) return []
      return [
        {
          item: numeroItem(r.item.value),
          codice,
          lat,
          lon,
          nome: r.nome?.value,
          sigla: r.sigla?.value,
        },
      ]
    })
    .sort((a, b) => a.item - b.item || a.lat - b.lat || a.lon - b.lon)
}

/** Codice attuale: per ogni codice le coordinate dell'item con il numero più basso. */
function perCodice(righe) {
  const scelte = new Map()
  for (const r of leggi(righe)) if (!scelte.has(r.codice)) scelte.set(r.codice, r)
  return scelte
}

/** Codice storico: solo item con lo stesso nome e la stessa provincia, e uno solo oppure tutti nello stesso punto. */
function perCodiceStorico(righe, comuni) {
  const attesi = new Map(
    comuni.map(([codice, nome, sigla]) => [codice, { nome: normalizzaNome(nome), sigla }])
  )
  const candidati = new Map()
  for (const r of leggi(righe)) {
    const atteso = attesi.get(r.codice)
    if (!atteso || normalizzaNome(r.nome) !== atteso.nome || r.sigla !== atteso.sigla) continue
    const perItem = candidati.get(r.codice) ?? new Map()
    if (!perItem.has(r.item)) perItem.set(r.item, r)
    candidati.set(r.codice, perItem)
  }
  const scelte = new Map()
  for (const [codice, perItem] of candidati) {
    const punti = [...perItem.values()]
    const distinti = new Set(punti.map(p => `${p.lat.toFixed(6)};${p.lon.toFixed(6)}`))
    if (distinti.size === 1) scelte.set(codice, punti[0])
    else console.log(`Ambiguo: ${codice}, item ${punti.map(p => `Q${p.item}`).join(', ')}`)
  }
  return scelte
}

async function main() {
  const comuni = fs
    .readFileSync(path.join(CARTELLA, 'comuni.csv'), 'utf8')
    .split(/\r?\n/)
    .slice(1)
    .filter(Boolean)
    .map(riga => riga.split(';'))
  const coordinate = perCodice(await scarica(QUERY))

  const scoperti = comuni.filter(([codice]) => !coordinate.has(codice))
  if (scoperti.length > 0) {
    const righe = await scarica(queryStorici(scoperti.map(([codice]) => codice)))
    const storici = perCodiceStorico(righe, scoperti)
    for (const [codice, punto] of storici) coordinate.set(codice, punto)
    console.log(`Da codice storico: ${storici.size}`)
    for (const [codice, punto] of storici) console.log(`Storico: ${codice} Q${punto.item}`)
  }

  const mancanti = comuni.filter(([codice]) => !coordinate.has(codice))
  const copertura = (comuni.length - mancanti.length) / comuni.length
  console.log(
    `Comuni: ${comuni.length}, con coordinate: ${comuni.length - mancanti.length} ` +
      `(${(copertura * 100).toFixed(2)}%)`
  )
  for (const [codice, nome, sigla] of mancanti) console.log(`Manca: ${codice} ${nome} (${sigla})`)
  if (copertura < COPERTURA_MINIMA) {
    throw new Error('Copertura sotto il 99%: il CSV non è stato scritto.')
  }

  const righe = comuni
    .map(([codice]) => codice)
    .filter(codice => coordinate.has(codice))
    .sort()
    .map(codice => {
      const { lat, lon } = coordinate.get(codice)
      return `${codice};${lat.toFixed(6)};${lon.toFixed(6)}`
    })
  fs.writeFileSync(
    path.join(CARTELLA, 'coordinate-comuni.csv'),
    `code;lat;lon\n${righe.join('\n')}\n`
  )
}

if (require.main === module) {
  main().catch(errore => {
    console.error(errore.message)
    process.exit(1)
  })
}

module.exports = { perCodiceStorico }
