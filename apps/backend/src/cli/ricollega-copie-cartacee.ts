/**
 * Linea di comando del ricollegamento delle copie cartacee senza FIR (pila 20). La logica, testata in CI, sta in
 * `application/rentri/ricollega-copie-cartacee.ts`: qui solo argomenti, connessione, rapporto e codice di uscita.
 *
 *   node dist/cli/ricollega-copie-cartacee.js [--verifica | --applica] [--rapporto=<file.json>]
 *
 * Di DEFAULT non scrive nulla (`--verifica`, connessione in SOLA LETTURA imposta dal database e controllata prima di
 * partire). Scrive solo con `--applica --rapporto=...`, esplicito, e solo la colonna `fir_id` ancora nulla. Il ruolo del
 * database e' `wasteflow_sistema` (DATABASE_URL). L'ente non si chiama mai.
 * Runbook: `docs/operazioni/ricollegamento-copie-cartacee.md`. Da lanciare SOLO con l'approvazione esplicita di Graziano.
 *
 * Codici di uscita: 0 ok; 1 almeno una riga in errore o errore imprevisto; 64 uso errato o ruolo sbagliato.
 */
import { PrismaClient } from '@prisma/client'
import { apriLetturaSolaLettura } from '../application/fir/censimento-sola-lettura'
import {
  leggiArgomenti,
  ricollegaCopieCartacee,
} from '../application/rentri/ricollega-copie-cartacee'
import { scriviRapportoRiservato } from './scrivi-rapporto'

const RUOLO_RICHIESTO = 'wasteflow_sistema'

export async function main(argv: string[] = process.argv.slice(2)): Promise<number> {
  let argomenti: ReturnType<typeof leggiArgomenti>
  let db: PrismaClient
  try {
    argomenti = leggiArgomenti(argv)
    db = argomenti.applica ? new PrismaClient() : await apriLetturaSolaLettura()
  } catch (e) {
    console.error(e instanceof Error ? e.message : e)
    return 64
  }
  try {
    const [{ utente }] = await db.$queryRaw<
      Array<{ utente: string }>
    >`SELECT current_user AS utente`
    if (utente !== RUOLO_RICHIESTO) {
      console.error(
        `Il ruolo del database deve essere ${RUOLO_RICHIESTO} (DATABASE_URL), non ${utente}.`
      )
      return 64
    }
    const file = argomenti.rapporto
    // L'elenco dei candidati si salva prima di scrivere nel database: se il processo cade a meta' resta l'elenco per
    // tornare indietro, e un percorso sbagliato non si scopre a cose fatte.
    const r = await ricollegaCopieCartacee({
      db,
      applica: argomenti.applica,
      primaDiScrivere: candidati => {
        if (file) scriviRapportoRiservato(file, JSON.stringify(candidati, null, 2))
      },
    })
    console.log(
      `${r.applicato ? 'APPLICATO' : 'VERIFICA (nessuna scrittura)'}: ${r.scollegate} copie senza FIR su ${r.copieTotali}`
    )
    for (const [esito, n] of Object.entries(r.riepilogo)) console.log(`  ${esito}: ${n}`)
    if (argomenti.rapporto) {
      scriviRapportoRiservato(argomenti.rapporto, JSON.stringify(r, null, 2))
      console.log(`Rapporto: ${argomenti.rapporto}`)
    }
    return r.errori > 0 ? 1 : 0
  } finally {
    await db.$disconnect()
  }
}

if (require.main === module) {
  main().then(
    codice => process.exit(codice),
    e => {
      console.error(e instanceof Error ? e.message : e)
      process.exit(1)
    }
  )
}
