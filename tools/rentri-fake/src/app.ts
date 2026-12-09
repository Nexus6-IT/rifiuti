import Fastify, { FastifyInstance } from 'fastify'
import { registraRotteToken } from './routes/token'
import { registraRotteFormulari } from './routes/formulari'
import { registraRotteTransazioni } from './routes/transazioni'
import { registraRotteVisibilita } from './routes/visibilita'
import { registraRotteXfir } from './routes/xfir'
import { registraRotteControllo } from './routes/controllo'
import { registraRotteCodifiche } from './routes/codifiche'
import { registraRotteAnagrafiche } from './routes/anagrafiche'
import { registraRotteRegistriOperatore } from './routes/anagrafiche-registri'
import { registraRotteCaRentri } from './routes/ca-rentri'
import { registraRotteTrasmissioniDati } from './routes/trasmissioni-dati'
import { registraRotteCopie } from './routes/copie'
import { registraRotteDatiRegistri } from './routes/dati-registri'
import { registraRotteVidimazione } from './routes/vidimazione'
import { Archivio } from './stato/archivio'
import { inviaProblemDetails } from './errori/problem-details'

// Module augmentation: dichiara la decorazione `archivio` sull'istanza
// Fastify, così `app.decorate('archivio', ...)` e un futuro `app.archivio`
// restano tipati in strict mode senza ricorrere ad `any`.
declare module 'fastify' {
  interface FastifyInstance {
    archivio: Archivio
  }
}

/**
 * Compone l'applicazione senza avviarla, così i test possono usare
 * `app.inject()` senza occupare porte.
 */
export function creaApp(): FastifyInstance {
  // Il default di Fastify (1 MiB) rifiuterebbe con 413 una copia cartacea valida: il contratto ammette un file di 5 MB,
  // che in base64 dentro il JSON pesa circa 7 MB (formulari.yaml r. 3001). 8 MiB lasciano il margine del corpo.
  const app = Fastify({ logger: false, bodyLimit: 8 * 1024 * 1024 })

  // `POST /vidimazione-formulari/v1.0/{codice_blocco}` non ha corpo: il client del backend (axios, `post(url, undefined)`)
  // manda `application/x-www-form-urlencoded` di default e l'ente lo accetta. Fastify risponderebbe 415: si accetta il
  // tipo, ignorando il contenuto (nessuna rotta della fake legge un corpo form).
  app.addContentTypeParser(
    'application/x-www-form-urlencoded',
    { parseAs: 'string' },
    (_r, body, fatto) => fatto(null, body)
  )

  app.get('/__salute', async () => ({ servizio: 'rentri-fake', stato: 'ok' }))

  const archivio = new Archivio()
  app.decorate('archivio', archivio)

  // Aggancio globale: applica il guasto impostato dal canale di controllo a
  // tutte le richieste, tranne quelle dirette al canale stesso (altrimenti un
  // guasto attivo renderebbe impossibile disattivarlo) e quelle all'endpoint
  // di salute (quest'ultimo è usato dall'healthcheck del container e non deve
  // riportare lo stato simulato del guasto).
  // Timer dei ritardi simulati: chiusi con l'app, cosi' nessun handle resta aperto.
  const timeoutAttivi = new Set<NodeJS.Timeout>()
  app.addHook('onClose', async () => {
    timeoutAttivi.forEach(t => clearTimeout(t))
    timeoutAttivi.clear()
  })

  app.addHook('onRequest', async (richiesta, risposta) => {
    if (richiesta.url.startsWith('/__controllo') || richiesta.url === '/__salute') {
      return
    }

    const percorso = richiesta.url.split('?')[0]
    const guasto = archivio.guastoAttivo(percorso)
    if (!guasto) {
      return
    }

    if (guasto.ritardoMs && guasto.ritardoMs > 0) {
      await new Promise<void>(resolve => {
        const timer = setTimeout(() => {
          timeoutAttivi.delete(timer)
          resolve()
        }, guasto.ritardoMs)
        timeoutAttivi.add(timer)
      })
    }

    if (guasto.tipo === 'connessione') {
      // Socket chiuso senza risposta: il client vede ECONNRESET / "socket hang up".
      richiesta.raw.socket.destroy()
      return risposta.hijack()
    }

    if (guasto.stato !== undefined) {
      // Punto 8 della correzione: il 429 dichiarato dal contratto porta
      // sempre l'header Retry-After (formulari.yaml righe 176-180 e
      // analoghi), pilotabile qui perché il canale di controllo consente di
      // iniettare qualunque codice di stato, incluso 429/423/403.
      if (guasto.stato === 429) {
        risposta.header('Retry-After', '5')
      }

      await inviaProblemDetails(risposta, guasto.stato, {
        title: 'Guasto simulato',
        detail: `Guasto iniettato dal canale di controllo (stato ${guasto.stato}).`,
      })
    }
  })

  registraRotteControllo(app, archivio)
  registraRotteToken(app)
  registraRotteFormulari(app, archivio)
  registraRotteTransazioni(app, archivio)
  registraRotteVisibilita(app, archivio)
  registraRotteXfir(app, archivio)
  registraRotteCodifiche(app, archivio)
  registraRotteAnagrafiche(app, archivio)
  registraRotteRegistriOperatore(app, archivio)
  registraRotteCaRentri(app, archivio)
  registraRotteTrasmissioniDati(app, archivio)
  registraRotteCopie(app, archivio)
  registraRotteDatiRegistri(app, archivio)
  registraRotteVidimazione(app, archivio)

  return app
}
