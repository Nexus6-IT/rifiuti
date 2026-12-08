/**
 * Linea di comando della correzione dei riferimenti sporchi delle parti dei FIR (G9, pila 7).
 * La logica, testata in CI, sta in `application/fir/correggi-riferimenti-parti.ts`: qui solo
 * argomenti, connessione, rapporto e codice di uscita.
 *
 *   node dist/cli/correggi-riferimenti-parti-fir.js [--verifica | --applica --backup=<file>] [--rapporto=<file.json>]
 *
 * Di DEFAULT non scrive nulla (`--verifica`); scrive solo con `--applica`, esplicito. Il ruolo del
 * database e' `wasteflow_sistema` (DATABASE_URL): con un altro ruolo la CLI si rifiuta di partire.
 * Runbook: `docs/operazioni/correzione-riferimenti-parti-fir.md`. Da lanciare SOLO con l'approvazione
 * esplicita di Graziano.
 *
 * Codici di uscita: 0 ok; 1 almeno una riga in errore o errore imprevisto; 64 uso errato o ruolo sbagliato.
 * Output e rapporto: solo id, esiti e codici. Mai valori dei record.
 */
import { writeFileSync } from 'fs'
import { PrismaClient } from '@prisma/client'
import { creaPrismaServiceApplicativo } from '../infrastructure/persistence/prisma.service'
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
  const { applica, rapporto, backup } = argomenti
  try {
    if (applica && backup) verificaFileBackup(backup)
  } catch (e) {
    console.error(e instanceof Error ? e.message : e)
    return 64
  }
  const lettura = new PrismaClient()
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
    const scrittura = applica ? creaPrismaServiceApplicativo() : undefined
    const r: Rapporto = await correggiRiferimentiPartiFir({ lettura, scrittura, applica })
    console.log(
      `${applica ? 'APPLICATO' : 'VERIFICA (nessuna scrittura)'}: ${r.sporche} riferimenti sporchi su ${r.firsTotali} FIR, ${r.aziende} aziende`
    )
    for (const [esito, n] of Object.entries(r.riepilogo)) console.log(`  ${esito}: ${n}`)
    if (rapporto) {
      writeFileSync(rapporto, JSON.stringify(r, null, 2))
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
