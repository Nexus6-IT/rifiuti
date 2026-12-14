/**
 * Test d'architettura (Fase 3, D4/Q5): ogni file sotto `src/` che chiama un metodo di SCRITTURA
 * verso RENTRI su un FIR (POST/PUT/DELETE del client `RENTRIApiClient`) deve chiamare anche
 * `verificaFirNonBloccato`. Un nuovo punto di scrittura senza la guardia fa fallire il test: e' la
 * rete che tiene i FIR importati fuori da RENTRI finche' non sono riconciliati (3.6).
 *
 * Lettura del sorgente, come `punti-di-sistema.spec.ts`. Nota: `acquisisci-formulario-rentri` e'
 * nell'elenco perche' guarda il FIR bersaglio dell'aggancio (scelta COLLEGA_ESISTENTE); il ramo
 * NUOVO crea un FIR che nasce legato e non e' un import (Q5), quindi non ha nulla da bloccare.
 */
import { readdirSync, readFileSync, statSync } from 'fs'
import { join, relative, sep } from 'path'

const SRC = join(__dirname, '..', '..')

// Costanti dell'analisi del sorgente: prima dei `describe`, che le usano mentre si registrano.
const NOMI_GUARDIE = 'verificaFirNonBloccato|verificaFirNonCartaceoContinuita'
const MODULO_GUARDIE = 'guardia-invio-rentri'
const PRECEDE_REGEX = new Set(['(', ',', '=', ':', '[', '!', '&', '|', '?', '{', '}', ';'])
const PAROLE_PRIMA_DI_REGEX =
  /(?:^|[^\w$.])(?:return|typeof|case|of|in|void|delete|throw|yield|await)$/

/** Metodi del client che scrivono su RENTRI per un FIR (censimento del Task 0). */
const SCRITTURE = [
  'creaFormulario',
  'inviaAccettazione',
  'annullaFormulario',
  'inviaNoteAnnullamento',
  'richiediHashPerFirma',
  'autorizzaFirmaRemota',
  'firmaHashRemoto',
  'inviaAcquisizioneFirma',
  // FIR in viaggio P1: annullamento dell'ultima firma e reset dei dati non firmati.
  'rollbackFirma',
  'resetStato',
  // FIR in viaggio P2: quantita' e dati di trasporto.
  'inviaQuantita',
  'inviaTrasporto',
  // FIR in viaggio P4: annotazione.
  'inviaAnnotazione',
  // FIR in viaggio P5: sosta tecnica.
  'inviaSostaTecnica',
  // FIR in viaggio P6: trasbordo totale.
  'inviaTrasbordoTotale',
  // FIR in viaggio P8: nuovo destinatario dopo un respingimento.
  'inviaNuovoDestinatario',
  'caricaAllegato',
  'eliminaAllegato',
  'rilasciaVisibilita',
  'acquisisciVisibilita',
  // RentriTrasmissioniClient (trasmissione dati FIR, obbligo dal 15/09/2026): oggi senza chiamanti.
  'inviaTrasmissione',
  'annullaTrasmissione',
  'estraiDatiXfir',
  // RentriCopieClient (copie digitali/cartacee del FIR): la copia digitale ha i chiamanti del P10 (carica e conferma), la cartacea quelli del P11.
  'caricaCopiaDigitale',
  'caricaCopiaCartacea',
  'confermaCopiaDigitale',
  'confermaCopiaCartacea',
  'eliminaCopiaDigitaleCaricata',
  'eliminaCopiaCartaceaCaricata',
  // RentriXfirClient: carica l'xFIR di un formulario (POST /formulari/{numeroFir}/xfir). Non censito:
  // `validaXfir` e `RentriRegistriClient.validaRegistro` (validazioni senza stato, non scrivono sull'ente).
  'caricaXfir',
]
// Indipendente dal nome del ricevitore (`this.trasmissioniClient.`, `copie.`, `a?.b.`, ...).
// Non censiti di proposito: `RentriVidimazioneClient.vidimaFir/annullaFir` (operano su blocchi di
// numeri vidimati, non su un FIR dell'archivio: un importato non ci passa) e
// `RentriRegistriClient.inviaMovimenti` (movimenti, guardati da `trasmetti-lotto-registro`).
// Unica eccezione: un ricevitore che finisce in `UseCase` e' un'altra facciata applicativa (es.
// `gestisciAllegatiFIRUseCase.caricaAllegato` nel controller), che a sua volta e' un chiamante censito.
// Il lookbehind esclude solo un ricevitore che finisce in `UseCase` (con `?` opzionale): qualunque
// altro ricevitore (identificatore, `)`, `]`, factory per tenant) e' una chiamata; `<T>` generico ammesso.
const CHIAMATA = new RegExp(
  `(?<!UseCase\\s*\\??)\\s*\\.\\s*(${SCRITTURE.join('|')})\\s*(?:<[^>]*>)?\\s*\\(`,
  'g'
)

function metodiScrittura(testo: string): string[] {
  return [...testo.matchAll(CHIAMATA)].map(m => m[1])
}

/** File che DEVONO risultare guardati (se uno sparisce dal censimento il test lo dice). */
const ATTESI = [
  'application/rentri/accetta-o-respingi-fir.use-case.ts',
  'application/rentri/acquisisci-formulario-rentri.use-case.ts',
  'application/rentri/annotazione-rentri.use-case.ts',
  'application/rentri/annulla-fir-rentri.use-case.ts',
  'application/rentri/annulla-trasmissione-fir.use-case.ts',
  'application/rentri/carica-copia-cartacea.use-case.ts',
  'application/rentri/carica-quarta-copia.use-case.ts',
  'application/rentri/completa-operazione-con-firma.use-case.ts',
  'application/rentri/conferma-copia-cartacea.use-case.ts',
  'application/rentri/conferma-copia-ricevuta.use-case.ts',
  'application/rentri/gestisci-allegati-fir.use-case.ts',
  'application/rentri/invia-dati-viaggio-fir-rentri.use-case.ts',
  'application/rentri/nuovo-destinatario-rentri.use-case.ts',
  'application/rentri/rilascia-formulario-rentri.use-case.ts',
  'application/rentri/rollback-e-reset-fir-rentri.use-case.ts',
  'application/rentri/sosta-tecnica-rentri.use-case.ts',
  'application/rentri/sync-fir-to-rentri.use-case.ts',
  'application/rentri/trasbordo-totale-rentri.use-case.ts',
  'application/rentri/trasmetti-fir-pericoloso.use-case.ts',
]

function sorgenti(dir: string, uscita: string[] = []): string[] {
  for (const nome of readdirSync(dir)) {
    const p = join(dir, nome)
    if (statSync(p).isDirectory()) sorgenti(p, uscita)
    else if (nome.endsWith('.ts') && !nome.endsWith('.spec.ts')) uscita.push(p)
  }
  return uscita
}

describe('Fase 3: ogni scrittura verso RENTRI su un FIR passa da verificaFirNonBloccato', () => {
  const trovati = new Map<string, string[]>()
  for (const file of sorgenti(SRC)) {
    const rel = relative(SRC, file).split(sep).join('/')
    // Il client stesso definisce i metodi: non e' un chiamante.
    if (rel.startsWith('infrastructure/rentri/')) continue
    const testo = readFileSync(file, 'utf8')
    const metodi = metodiScrittura(testo)
    if (metodi.length > 0) trovati.set(rel, metodi)
  }

  it('la regex riconosce qualunque ricevitore, anche su piu righe', () => {
    const casi = [
      'await this.trasmissioniClient.inviaTrasmissione(x)',
      'this.copie\n  .caricaCopiaCartacea (y)',
      'a?.b.estraiDatiXfir(z)',
      'this.factory.per(t).inviaTrasmissione(x)',
      '(await this.c()).inviaTrasmissione(x)',
      'this.clients[0].inviaTrasmissione(x)',
      'this.c.inviaTrasmissione<T>(x)',
      'this.xfir.caricaXfir(n, x, t)',
    ]
    for (const c of casi) expect(metodiScrittura(c)).toHaveLength(1)
    expect(metodiScrittura('this.gestisciAllegatiFIRUseCase.caricaAllegato(x)')).toHaveLength(0)
    expect(metodiScrittura('this.gestisciAllegatiFIRUseCase?.caricaAllegato(x)')).toHaveLength(0)
  })

  it("il censimento trova i chiamanti attesi (il test non puo' passare a vuoto)", () => {
    expect([...trovati.keys()].sort()).toEqual([...ATTESI].sort())
  })

  it.each([...trovati.keys()].sort())('%s chiama verificaFirNonBloccato', rel => {
    const testo = readFileSync(join(SRC, rel), 'utf8')
    // Una chiamata solo commentata non basta: si cerca nel testo senza commenti.
    expect(chiamaGuardia(testo, 'verificaFirNonBloccato')).toBe(true)
    expect(testo).toContain("domain/fir/guardia-invio-rentri'")
  })

  it('una chiamata commentata alla guardia non soddisfa il controllo', () => {
    expect(
      chiamaGuardia('// await verificaFirNonBloccato(x)\nfoo()', 'verificaFirNonBloccato')
    ).toBe(false)
    expect(chiamaGuardia('/* verificaFirNonBloccato(x) */ foo()', 'verificaFirNonBloccato')).toBe(
      false
    )
    expect(chiamaGuardia('await verificaFirNonBloccato(x)', 'verificaFirNonBloccato')).toBe(true)
  })
})

/**
 * K6b (Q2): un FIR emesso in continuita' RENTRI resta cartaceo per sempre. Ogni percorso che crea o modifica il
 * formulario DIGITALE presso l'ente chiama anche `verificaFirNonCartaceoContinuita`; gli adempimenti dovuti per un
 * cartaceo (riallineamento) ne restano fuori e non devono mai chiamarla.
 */
const ESENTI_CARTACEO_CONTINUITA = [
  // Trasmissione dei dati dei FIR pericolosi (obbligo anche per il cartaceo) e suo annullo.
  'application/rentri/trasmetti-fir-pericoloso.use-case.ts',
  'application/rentri/annulla-trasmissione-fir.use-case.ts',
  // Copia cartacea del trasportatore e conferma: il flusso del cartaceo.
  'application/rentri/carica-copia-cartacea.use-case.ts',
  'application/rentri/conferma-copia-cartacea.use-case.ts',
]
/** Percorsi con una scrittura indiretta (non nel censimento dei metodi del client) ma che modificano il digitale. */
const ALTRI_CARTACEO_CONTINUITA = [
  'application/rentri/firma-partenza-rentri.use-case.ts',
  'application/rentri/trasbordo-parziale-rentri.use-case.ts',
]

describe('K6b: i percorsi digitali rifiutano un FIR cartaceo di continuita', () => {
  // Tutti i file che chiamano verificaFirNonBloccato, non solo quelli che usano i metodi di scrittura del client:
  // un controller che chiama solo la guardia (com'era rentri-sync.controller.ts) deve comunque dare K6b.
  const chiamantiGuardia = sorgenti(SRC)
    .map(file => relative(SRC, file).split(sep).join('/'))
    .filter(rel => rel !== 'domain/fir/guardia-invio-rentri.ts')
    .filter(rel =>
      /\bverificaFirNonBloccato\s*\(/.test(senzaCommenti(readFileSync(join(SRC, rel), 'utf8')))
    )
  const doveri = [
    ...new Set([
      ...chiamantiGuardia.filter(f => !ESENTI_CARTACEO_CONTINUITA.includes(f)),
      ...ALTRI_CARTACEO_CONTINUITA,
    ]),
  ].sort()

  it('il censimento dei chiamanti della guardia non e vuoto e copre almeno gli ATTESI', () => {
    expect(chiamantiGuardia.length).toBeGreaterThanOrEqual(21)
    for (const f of ATTESI) expect(chiamantiGuardia).toContain(f)
  })

  it('gli esenti sono davvero fra i chiamanti censiti (nessuna voce orfana)', () => {
    for (const f of ESENTI_CARTACEO_CONTINUITA) expect(ATTESI).toContain(f)
  })

  it('nessun file importa le guardie con un alias, da namespace senza chiamarle, ne le riesporta', () => {
    const colpevoli = sorgenti(SRC)
      .map(file => relative(SRC, file).split(sep).join('/'))
      .filter(rel => rel !== 'domain/fir/guardia-invio-rentri.ts')
      .filter(rel => usiAliasati(senzaCommenti(readFileSync(join(SRC, rel), 'utf8'))).length > 0)
    expect(colpevoli).toEqual([])
  })

  it("l'alias e il commento sono riconosciuti dal controllo (il test non passa a vuoto)", () => {
    const alias = /\b(verificaFirNonBloccato|verificaFirNonCartaceoContinuita)\s+as\s+\w+/
    expect(alias.test("import { verificaFirNonBloccato as vb } from 'x'")).toBe(true)
    expect(alias.test('export { verificaFirNonCartaceoContinuita as altra }')).toBe(true)
    expect(senzaCommenti('// verificaFirNonCartaceoContinuita(x)\nfoo()')).not.toContain(
      'verificaFirNonCartaceoContinuita'
    )
    expect(senzaCommenti('/* verificaFirNonBloccato(x) */ foo()')).not.toContain(
      'verificaFirNonBloccato'
    )
  })

  it('senzaCommenti riconosce i letterali regex (apici e doppie barre dentro una regex)', () => {
    // Una regex con un apice non apre una stringa: il commento che segue va tolto.
    expect(senzaCommenti("const r = /'/ // verificaFirNonBloccato(x)\nfoo()")).not.toContain(
      'verificaFirNonBloccato'
    )
    // Una regex con `//` escapate non e' un commento: quello che segue sulla riga resta.
    expect(senzaCommenti('const r = /\\/\\// ; verificaFirNonBloccato(x)')).toContain(
      'verificaFirNonBloccato(x)'
    )
    // Regex dopo `(`, `,`, `:`, `[`, `!`, `&&`, `return` e a inizio riga; classe di caratteri con `/`.
    for (const prima of ['f(', 'f(a,', '{ k:', '[', '!', 'a &&', 'return', '\n']) {
      expect(senzaCommenti(`${prima} /[/']/.test(s) // verificaFirNonBloccato(x)\n`)).not.toContain(
        'verificaFirNonBloccato'
      )
    }
    // Regex dopo una freccia `=>`: l'apice non apre una stringa.
    expect(senzaCommenti("x => /'/.test(x) // verificaFirNonBloccato(x)\nfoo()")).not.toContain(
      'verificaFirNonBloccato'
    )
    // Una divisione non e' una regex: l'apice che segue apre davvero una stringa.
    expect(senzaCommenti("const d = a / b; const s = '// non commento'")).toContain(
      "'// non commento'"
    )
    expect(senzaCommenti('const d = (a) / 2; // c\nverificaFirNonBloccato(x)')).toContain(
      'verificaFirNonBloccato(x)'
    )
  })

  it('usiAliasati riconosce alias di import/export, re-export e riferimenti da namespace', () => {
    const casi: Record<string, boolean> = {
      "import { verificaFirNonBloccato as vb } from 'x'": true,
      'export { verificaFirNonCartaceoContinuita as altra }': true,
      "export { verificaFirNonBloccato as altra } from './guardia-invio-rentri'": true,
      "export { verificaFirNonBloccato } from './guardia-invio-rentri'": true,
      "export * from './guardia-invio-rentri'": true,
      "export * as g from '../../domain/fir/guardia-invio-rentri'": true,
      "import * as g from '../../domain/fir/guardia-invio-rentri'\nconst f = g.verificaFirNonBloccato\nf(x)": true,
      "import * as g from '../../domain/fir/guardia-invio-rentri'\nconst { verificaFirNonBloccato: f } = g": true,
      // Usi legittimi: chiamata diretta, da namespace, import semplice, guardia nel commento.
      "import * as g from '../../domain/fir/guardia-invio-rentri'\ng.verificaFirNonBloccato(x)": false,
      "import { verificaFirNonBloccato } from './guardia-invio-rentri'\nverificaFirNonBloccato(x)": false,
      "import * as altro from './altro'\nconst f = altro.verificaFirNonBloccato": false,
      '// export * from guardia-invio-rentri\nfoo()': false,
    }
    for (const [testo, atteso] of Object.entries(casi)) {
      expect({ testo, aliasato: usiAliasati(senzaCommenti(testo)).length > 0 }).toEqual({
        testo,
        aliasato: atteso,
      })
    }
  })

  it('le chiamate da namespace contano come chiamate alla guardia', () => {
    const t =
      "import * as g from '../../domain/fir/guardia-invio-rentri'\nawait g.verificaFirNonBloccato(x)"
    expect(chiamaGuardia(t, 'verificaFirNonBloccato')).toBe(true)
    expect(chiamaGuardia('// verificaFirNonBloccato(x)', 'verificaFirNonBloccato')).toBe(false)
    expect(chiamaGuardia('const f = g.verificaFirNonBloccato', 'verificaFirNonBloccato')).toBe(
      false
    )
  })

  it.each(doveri)('%s chiama verificaFirNonCartaceoContinuita', rel => {
    const testo = senzaCommenti(readFileSync(join(SRC, rel), 'utf8'))
    expect(testo).toMatch(/\bverificaFirNonCartaceoContinuita\s*\(/)
    expect(testo).toContain("domain/fir/guardia-invio-rentri'")
  })

  it.each(ESENTI_CARTACEO_CONTINUITA)('%s NON la chiama (adempimento dovuto)', rel => {
    expect(senzaCommenti(readFileSync(join(SRC, rel), 'utf8'))).not.toMatch(
      /verificaFirNonCartaceoContinuita/
    )
  })
})

/**
 * Usi delle guardie che sfuggono al controllo "chiama la guardia" (il testo e' gia' senza commenti):
 * alias (`x as y`, anche in un re-export), re-export dell'intero modulo (`export * ...`) e riferimenti
 * non chiamati da un namespace (`const f = ns.verificaFirNonBloccato`).
 * Limiti noti, non riconosciuti: destructuring del namespace con rinomina (`{ nome: f } = ns` e'
 * preso solo se il namespace e' importato dal modulo delle guardie), guardia passata come valore
 * (`.then(verificaFirNonBloccato)`), import dinamico (`await import(...)`).
 */
function usiAliasati(testo: string): string[] {
  const trovati: string[] = []
  const alias = new RegExp(`\\b(${NOMI_GUARDIE})\\s+as\\s+\\w+`, 'g')
  for (const m of testo.matchAll(alias)) trovati.push(m[0])
  // Qualunque `export { ...guardia... }` (con o senza `from`): un re-export sposta la chiamata fuori dal modulo delle guardie.
  const reexportNome = new RegExp(`\\bexport\\s*\\{[^}]*\\b(${NOMI_GUARDIE})\\b[^}]*\\}`, 'g')
  for (const m of testo.matchAll(reexportNome)) trovati.push(m[0])
  const reexport = new RegExp(
    `\\bexport\\s*\\*(?:\\s+as\\s+\\w+)?\\s+from\\s*['"][^'"]*${MODULO_GUARDIE}['"]`,
    'g'
  )
  for (const m of testo.matchAll(reexport)) trovati.push(m[0])
  const importNs = new RegExp(
    `\\bimport\\s*\\*\\s*as\\s+(\\w+)\\s+from\\s*['"][^'"]*${MODULO_GUARDIE}['"]`,
    'g'
  )
  for (const m of testo.matchAll(importNs)) {
    const ns = m[1]
    // Riferimento al membro senza chiamata: `ns.nome` non seguito da `(`.
    const senzaChiamata = new RegExp(`\\b${ns}\\s*\\.\\s*(${NOMI_GUARDIE})\\b(?!\\s*\\()`, 'g')
    for (const r of testo.matchAll(senzaChiamata)) trovati.push(r[0])
    // Destructuring con rinomina: `const { nome: f } = ns`.
    const destr = new RegExp(`\\b(${NOMI_GUARDIE})\\s*:\\s*\\w+[^}]*\\}\\s*=\\s*${ns}\\b`, 'g')
    for (const r of testo.matchAll(destr)) trovati.push(r[0])
  }
  return trovati
}

/** Chiamata diretta o da namespace (`ns.nome(`): `\b` dopo il punto la riconosce gia'. Testo senza commenti. */
function chiamaGuardia(testo: string, nome: string): boolean {
  return new RegExp(`\\b${nome}\\s*\\(`).test(senzaCommenti(testo))
}

/** `/` a posizione `i` apre un letterale regex? Euristica sull'ultimo carattere significativo gia' emesso. */
function apreRegex(fuori: string): boolean {
  let k = fuori.length - 1
  while (k >= 0 && (fuori[k] === ' ' || fuori[k] === '\t')) k--
  if (k < 0 || fuori[k] === '\n' || fuori[k] === '\r') return true
  if (PRECEDE_REGEX.has(fuori[k])) return true
  // `>` apre una regex solo come freccia `=>`; come confronto (`a > /x/`) e' un caso raro e non coperto.
  if (fuori[k] === '>' && fuori[k - 1] === '=') return true
  return PAROLE_PRIMA_DI_REGEX.test(fuori.slice(0, k + 1))
}

/** Toglie i commenti rispettando stringhe e letterali regex (un URL con `//` o una `/'/` non rompono). */
function senzaCommenti(testo: string): string {
  let fuori = ''
  let i = 0
  while (i < testo.length) {
    const c = testo[i]
    const n = testo[i + 1]
    if (c === '/' && n === '/') {
      while (i < testo.length && testo[i] !== '\n') i++
    } else if (c === '/' && n === '*') {
      const fine = testo.indexOf('*/', i + 2)
      i = fine === -1 ? testo.length : fine + 2
    } else if (c === '/' && apreRegex(fuori)) {
      let j = i + 1
      let classe = false
      while (j < testo.length && testo[j] !== '\n') {
        const x = testo[j]
        if (x === '\\') j += 2
        else if (x === '[') ((classe = true), j++)
        else if (x === ']') ((classe = false), j++)
        else if (x === '/' && !classe) break
        else j++
      }
      // Flag finali (`gi`, `u`, ...).
      let fineRegex = j + 1
      while (fineRegex < testo.length && /[a-z]/.test(testo[fineRegex])) fineRegex++
      fuori += testo.slice(i, fineRegex)
      i = fineRegex
    } else if (c === "'" || c === '"' || c === '`') {
      let j = i + 1
      while (j < testo.length && testo[j] !== c) j += testo[j] === '\\' ? 2 : 1
      fuori += testo.slice(i, j + 1)
      i = j + 1
    } else {
      fuori += c
      i++
    }
  }
  return fuori
}
