/**
 * Linea di comando dell'allineamento di `users.disabilitato_il` a Keycloak (H5).
 * La logica, testata in CI, sta in `application/admin/allinea-utenti-disabilitati.ts`: qui solo argomenti,
 * connessione, rapporto e codice di uscita.
 *
 *   node dist/cli/allinea-utenti-disabilitati.js [--verifica | --applica] [--rapporto=<file.json>]
 *
 * Di DEFAULT non scrive nulla (`--verifica`: legge lo stato di ogni utente abilitato nel DB su Keycloak);
 * scrive solo con `--applica`, esplicito, e solo la colonna `disabilitato_il`. Il ruolo del database e'
 * `wasteflow_sistema` (DATABASE_URL): con un altro ruolo la CLI si rifiuta di partire. Servono KEYCLOAK_URL,
 * KEYCLOAK_REALM, KEYCLOAK_CLIENT_ID e KEYCLOAK_CLIENT_SECRET (sola lettura sugli utenti).
 * Runbook: `docs/operazioni/allineamento-utenti-disabilitati.md`. Da lanciare SOLO con l'approvazione
 * esplicita di Graziano.
 *
 * Codici di uscita: 0 ok; 1 almeno un errore o errore imprevisto; 64 uso errato o ruolo sbagliato.
 * Output e rapporto: solo conteggi e id. Mai email, nomi, codici fiscali.
 */
import { writeFileSync } from 'fs'
import { HttpService } from '@nestjs/axios'
import { ConfigService } from '@nestjs/config'
import { PrismaClient } from '@prisma/client'
import axios from 'axios'
import {
  allineaUtentiDisabilitati,
  type PortaUtentiDb,
} from '../application/admin/allinea-utenti-disabilitati'
import { KeycloakUserAdapter } from '../infrastructure/keycloak/keycloak-user.adapter'
import type { LoggerService } from '../core/logger/logger.service'

const RUOLO_RICHIESTO = 'wasteflow_sistema'

function leggiArgomenti(argv: string[]): { applica: boolean; rapporto?: string } {
  let applica = false
  let rapporto: string | undefined
  for (const a of argv) {
    if (a === '--verifica') applica = false
    else if (a === '--applica') applica = true
    else if (a.startsWith('--rapporto=')) rapporto = a.slice('--rapporto='.length)
    else throw new Error(`Argomento non riconosciuto: ${a}`)
  }
  return { applica, rapporto }
}

async function main(): Promise<number> {
  let argomenti: ReturnType<typeof leggiArgomenti>
  try {
    argomenti = leggiArgomenti(process.argv.slice(2))
  } catch (e) {
    console.error(e instanceof Error ? e.message : e)
    return 64
  }
  const prisma = new PrismaClient()
  try {
    const [{ utente }] = await prisma.$queryRawUnsafe<Array<{ utente: string }>>(
      'SELECT current_user AS utente'
    )
    if (utente !== RUOLO_RICHIESTO) {
      console.error(
        `Il ruolo del database deve essere ${RUOLO_RICHIESTO} (DATABASE_URL), non ${utente}.`
      )
      return 64
    }
    // Registro minimo: niente dati personali, solo l'id dell'utente e il tipo di errore.
    const logger = {
      setContext: () => undefined,
      info: () => undefined,
      debug: () => undefined,
      warn: () => undefined,
      error: (messaggio: string) => console.error(messaggio),
    } as unknown as LoggerService
    const keycloak = new KeycloakUserAdapter(
      new ConfigService(process.env as Record<string, string>),
      new HttpService(axios.create({ timeout: 15_000 })),
      logger
    )
    const db: PortaUtentiDb = {
      utentiAbilitati: (dopoId, quanti) =>
        prisma.user.findMany({
          where: { disabilitatoIl: null, ...(dopoId ? { id: { gt: dopoId } } : {}) },
          select: { id: true, keycloakId: true },
          orderBy: { id: 'asc' },
          take: quanti,
        }),
      segnaDisabilitato: async (id, quando) =>
        (
          await prisma.user.updateMany({
            where: { id, disabilitatoIl: null },
            data: { disabilitatoIl: quando },
          })
        ).count,
    }
    const r = await allineaUtentiDisabilitati({ db, keycloak, applica: argomenti.applica })
    console.log(
      `${argomenti.applica ? 'APPLICATO' : 'VERIFICA (nessuna scrittura)'}: ${r.esaminati} utenti esaminati`
    )
    console.log(`  abilitati su Keycloak: ${r.abilitatiSuKeycloak}`)
    console.log(`  disabilitati su Keycloak e abilitati nel DB (da allineare): ${r.daAllineare}`)
    console.log(`  assenti su Keycloak (da guardare a mano): ${r.assentiSuKeycloak}`)
    console.log(`  righe aggiornate: ${r.aggiornati}`)
    console.log(`  errori: ${r.errori}`)
    if (argomenti.rapporto) {
      writeFileSync(argomenti.rapporto, JSON.stringify(r, null, 2))
      console.log(`Rapporto: ${argomenti.rapporto}`)
    }
    return r.errori > 0 ? 1 : 0
  } finally {
    await prisma.$disconnect()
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
