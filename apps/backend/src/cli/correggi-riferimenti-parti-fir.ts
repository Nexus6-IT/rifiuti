/**
 * Linea di comando della correzione dei riferimenti sporchi delle parti dei FIR (G9, pila 7).
 * La logica, testata in CI, sta in `application/fir/correggi-riferimenti-parti.ts`: qui solo
 * argomenti, connessione, rapporto e codice di uscita.
 *
 *   node dist/cli/correggi-riferimenti-parti-fir.js [--verifica [--riepilogo] | --applica --backup=<file>] [--rapporto=<file.json>]
 *
 * Di DEFAULT non scrive nulla (`--verifica`); scrive solo con `--applica`, esplicito. La verifica apre
 * la connessione in SOLA LETTURA imposta dal database (`default_transaction_read_only=on`, verificata
 * prima di partire). `--riepilogo` (solo con la verifica) stampa e scrive soli conteggi, senza id. Il ruolo del
 * database e' `wasteflow_sistema` (DATABASE_URL): con un altro ruolo la CLI si rifiuta di partire.
 * Runbook: `docs/operazioni/correzione-riferimenti-parti-fir.md`. Da lanciare SOLO con l'approvazione
 * esplicita di Graziano.
 *
 * Codici di uscita: 0 ok; 1 almeno una riga in errore o errore imprevisto; 64 uso errato o ruolo sbagliato.
 * Output e rapporto: solo id, esiti e codici. Mai valori dei record. I file di rapporto nascono con modo 600
 * (se esistono gia', il modo resta quello che avevano). In verifica, su stderr, una riga senza dati dice se la
 * sessione e' davvero in sola lettura.
 */
import { writeFileSync } from 'fs'
import { PrismaClient } from '@prisma/client'
import { creaPrismaServiceApplicativo } from '../infrastructure/persistence/prisma.service'
import {
  apriLetturaSolaLettura,
  riepilogoSenzaId,
} from '../application/fir/censimento-sola-lettura'
import {
  Rapporto,
  correggiRiferimentiPartiFir,
  leggiArgomenti,
  verificaFileBackup,
} from '../application/fir/correggi-riferimenti-parti'

const RUOLO_RICHIESTO = 'wasteflow_sistema'

async function main(): Promise<number> {
  let argomenti: ReturnType<typeof leggiArgomenti>
  try {
    argomenti = leggiArgomenti(process.argv.slice(2))
  } catch (e) {
    console.error(e instanceof Error ? e.message : e)
    return 64
  }
  const { applica, riepilogo, rapporto, backup } = argomenti
  try {
    if (applica && backup) verificaFileBackup(backup)
  } catch (e) {
    console.error(e instanceof Error ? e.message : e)
    return 64
  }
  // In verifica la lettura e' di sola lettura per il database; in applica serve anche a leggere i candidati.
  let lettura: PrismaClient
  try {
    lettura = applica ? new PrismaClient() : await apriLetturaSolaLettura()
  } catch (e) {
    console.error(e instanceof Error ? e.message : e)
    return 64
  }
  try {
    const [{ utente }] = await lettura.$queryRawUnsafe<Array<{ utente: string }>>(
      'SELECT current_user AS utente'
    )
    if (utente !== RUOLO_RICHIESTO) {
      console.error(
        `Il ruolo del database deve essere ${RUOLO_RICHIESTO} (DATABASE_URL), non ${utente}.`
      )
      return 64
    }
    if (!applica) {
      // Dall'esterno la sola lettura non si vede: la riga dice cio' che il database ha risposto davvero.
      const [{ transaction_read_only: soloLettura }] = await lettura.$queryRawUnsafe<
        Array<{ transaction_read_only: string }>
      >('SHOW transaction_read_only')
      console.error(`sessione di verifica in sola lettura: ${soloLettura}`)
    }
    const scrittura = applica ? creaPrismaServiceApplicativo() : undefined
    const r: Rapporto = await correggiRiferimentiPartiFir({ lettura, scrittura, applica })
    if (riepilogo) {
      const sintesi = riepilogoSenzaId(r)
      console.log(JSON.stringify(sintesi, null, 2))
      if (rapporto) {
        writeFileSync(rapporto, JSON.stringify(sintesi, null, 2), { mode: 0o600 })
        console.log(`Riepilogo: ${rapporto}`)
      }
      return r.errori > 0 ? 1 : 0
    }
    console.log(
      `${applica ? 'APPLICATO' : 'VERIFICA (nessuna scrittura)'}: ${r.sporche} riferimenti sporchi su ${r.firsTotali} FIR, ${r.aziende} aziende`
    )
    for (const [esito, n] of Object.entries(r.riepilogo)) console.log(`  ${esito}: ${n}`)
    if (rapporto) {
      writeFileSync(rapporto, JSON.stringify(r, null, 2), { mode: 0o600 })
      console.log(`Rapporto: ${rapporto}`)
    }
    return r.errori > 0 ? 1 : 0
  } finally {
    await lettura.$disconnect()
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
