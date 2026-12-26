// Il fuso e' fisso: gli spec delle date (isoLocale contro toISOString) non devono dipendere dalla macchina.
// In UTC una regressione su toISOString non si vedrebbe.
process.env.TZ = 'Europe/Rome'

// Configurazione Karma esplicita.
//
// PERCHE' ESISTE QUESTO FILE: la configurazione inline in `angular.json` usa i
// timeout predefiniti di Karma, che su una macchina carica non bastano. Il
// sintomo osservato il 2026-07-27 e' stato «ChromeHeadless … Disconnected …
// ping timeout»: il browser si aggancia e poi viene dichiarato morto perche'
// non risponde entro 2 secondi — non perche' un test fallisca, ma perche' il
// processo non ha ricevuto CPU abbastanza a lungo.
//
// E' una diagnosi che costa tempo, perche' si presenta travestita da difetto
// del codice appena scritto. I valori sotto danno al browser un margine
// realistico su una macchina che sta anche compilando e girando altre suite.
// Ordine casuale dei test con seme stampato: un fallimento che dipende dall'ordine si
// riproduce rilanciando con JASMINE_SEED=<seme> (prima il seme non si vedeva, e un test
// instabile non era attribuibile).
const semeJasmine = process.env.JASMINE_SEED || String(Math.floor(Math.random() * 100000))

// I sorgenti dell'app in un solo JSON, per lo spec delle ancore della guida
// (`guida-ancore.spec.ts`). Un middleware e non `files`: l'elenco di `files` finisce nel testo
// della pagina di test e gli spec che leggono `document.body` lo vedrebbero.
const fs = require('fs')
const path = require('path')
function sorgentiApp(cartella, out = {}) {
  for (const voce of fs.readdirSync(cartella, { withFileTypes: true })) {
    const percorso = path.join(cartella, voce.name)
    if (voce.isDirectory()) sorgentiApp(percorso, out)
    else if (/\.(ts|html)$/.test(voce.name) && !voce.name.endsWith('.spec.ts')) {
      out[path.relative(__dirname, percorso)] = fs.readFileSync(percorso, 'utf8')
    }
  }
  return out
}
function middlewareSorgenti() {
  return (req, res, next) => {
    if (req.url !== '/guida-sorgenti.json') return next()
    res.setHeader('Content-Type', 'application/json')
    res.end(JSON.stringify(sorgentiApp(path.join(__dirname, 'src/app'))))
  }
}

module.exports = function (config) {
  console.log(
    `Seme Jasmine: ${semeJasmine} (per riprodurre lo stesso ordine: JASMINE_SEED=${semeJasmine})`
  )
  config.set({
    basePath: '',
    frameworks: ['jasmine', '@angular-devkit/build-angular'],
    plugins: [
      require('karma-jasmine'),
      require('karma-chrome-launcher'),
      require('karma-jasmine-html-reporter'),
      require('karma-coverage'),
      require('@angular-devkit/build-angular/plugins/karma'),
      { 'middleware:sorgenti-guida': ['factory', middlewareSorgenti] },
    ],
    middleware: ['sorgenti-guida'],
    client: {
      // `timeoutInterval`: sul runner della CI un test che apre due dialog ha superato i 5 s di default
      // (2026-12-26) e il suo dialog rimasto aperto ha fatto fallire anche il resto.
      jasmine: { random: true, seed: semeJasmine, timeoutInterval: 20000 },
      clearContext: false,
    },
    reporters: ['progress', 'kjhtml'],
    browsers: ['ChromeHeadless'],
    // In CI (runner Gitea, container che gira come root) Chrome rifiuta di partire senza
    // --no-sandbox; /dev/shm del container e' piccolo. In locale resta ChromeHeadless.
    customLaunchers: {
      ChromeHeadlessCI: {
        base: 'ChromeHeadless',
        flags: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu'],
      },
    },
    restartOnFileChange: true,

    // --- Margini sui tempi (v. commento di testata) ---
    /** Quanto attendere che il browser si agganci dopo il lancio. Default 60s. */
    captureTimeout: 180000,
    /** Silenzio tollerato durante l'esecuzione prima di dichiarare il browser morto. Default 30s. */
    browserNoActivityTimeout: 180000,
    /** Attesa di risposta al ping. Il default di 2s e' la causa diretta dei "ping timeout". */
    pingTimeout: 60000,
    /** Attesa della disconnessione pulita prima di considerarla un errore. */
    browserDisconnectTimeout: 30000,
    /** Quante disconnessioni tollerare prima di arrendersi. */
    browserDisconnectTolerance: 2,
  })
}
