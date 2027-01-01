/**
 * `node dist/cli/migrazione-completa-codici-fir.js --tenant <uuid> --pacchetto <cartella>
 *   [--applica] [--rapporto <file.json>]`
 *
 * Riempie il codice R/D dei FIR importati che ne sono privi, prendendolo dal pacchetto di import.
 * La logica sta in `application/migrazione/completamento/completa-codici-fir.ts`.
 * Di DEFAULT non scrive nulla. Un'azienda alla volta, col SOLO ruolo applicativo (RLS).
 * Runbook: `docs/operazioni/completamento-codice-fir-importati.md`.
 *
 * Codici di uscita: 0 ok; 1 almeno un FIR in errore o errore imprevisto; 2 pacchetto rifiutato;
 * 64 uso errato. Output e rapporto: numero del FIR, id, esito e codice R/D. Nessun altro valore.
 */
import {
  RapportoCodici,
  completaCodiciFir,
} from '../application/migrazione/completamento/completa-codici-fir'
import { PacchettoError } from '../application/migrazione/pacchetto/errori-pacchetto'
import { apriPacchetto } from '../application/migrazione/pacchetto/lettore-pacchetto'
import {
  PrismaService,
  creaPrismaServiceApplicativo,
} from '../infrastructure/persistence/prisma.service'
import { scriviRapportoRiservato } from './scrivi-rapporto'

export interface UscitaCli {
  scrivi(messaggio: string): void
  errore(messaggio: string): void
}

const USO =
  'uso: migrazione:completa-codici-fir --tenant <uuid> --pacchetto <cartella> [--applica] [--rapporto <file.json>]'
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const VALORE = ['--tenant', '--pacchetto', '--rapporto']

interface Argomenti {
  tenant: string
  pacchetto: string
  applica: boolean
  rapporto?: string
}

export function leggiArgomenti(argv: readonly string[]): Argomenti | null {
  const valori: Record<string, string> = {}
  let applica = false
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--applica') applica = true
    else if (VALORE.includes(a) && i + 1 < argv.length && !argv[i + 1].startsWith('--')) {
      if (a in valori) return null
      valori[a] = argv[++i]
    } else return null
  }
  const { '--tenant': tenant, '--pacchetto': pacchetto, '--rapporto': rapporto } = valori
  if (!tenant || !UUID.test(tenant) || !pacchetto) return null
  return { tenant: tenant.toLowerCase(), pacchetto, applica, rapporto }
}

export async function eseguiCli(
  argv: readonly string[],
  uscita: UscitaCli,
  prisma: PrismaService
): Promise<number> {
  const args = leggiArgomenti(argv)
  if (!args) {
    uscita.errore(USO)
    return 64
  }
  try {
    const [ruolo] = await prisma.$queryRaw<Array<{ bypass: boolean }>>`
      SELECT (r.rolbypassrls OR r.rolsuper) AS bypass FROM pg_roles r WHERE r.rolname = current_user`
    if (!ruolo || ruolo.bypass) {
      uscita.errore('il ruolo del database deve essere quello applicativo (RLS)')
      return 64
    }
    const pacchetto = await apriPacchetto(args.pacchetto)
    if (pacchetto.mappa.tenantId !== args.tenant) {
      uscita.errore('la mappa del pacchetto appartiene a un altra azienda')
      return 2
    }
    const r: RapportoCodici = await completaCodiciFir(prisma, {
      tenantId: args.tenant,
      pacchetto,
      applica: args.applica,
    })
    uscita.scrivi(args.applica ? 'APPLICATO' : 'VERIFICA (nessuna scrittura)')
    uscita.scrivi(`FIR importati senza codice: ${r.senzaCodice}`)
    for (const x of r.righe) {
      if (x.esito !== 'DA_COMPILARE' && x.esito !== 'COMPILATO')
        uscita.scrivi(`${x.firNumber ?? x.firId} ${x.esito}`)
    }
    for (const [esito, n] of Object.entries(r.conteggi)) uscita.scrivi(`${esito}: ${n}`)
    if (args.rapporto) {
      scriviRapportoRiservato(args.rapporto, JSON.stringify(r, null, 2))
      uscita.scrivi(`Rapporto: ${args.rapporto}`)
    }
    return r.conteggi.ERRORE ? 1 : 0
  } catch (e) {
    if (e instanceof PacchettoError) {
      uscita.errore(`pacchetto rifiutato: ${e.message}`)
      return 2
    }
    uscita.errore(`errore imprevisto: ${e instanceof Error ? e.name : 'sconosciuto'}`)
    return 1
  }
}

async function principale(): Promise<number> {
  const argv = process.argv.slice(2)
  if (!leggiArgomenti(argv)) {
    process.stderr.write(`${USO}\n`)
    return 64
  }
  const prisma = creaPrismaServiceApplicativo()
  await prisma.onModuleInit()
  try {
    return await eseguiCli(
      argv,
      { scrivi: m => process.stdout.write(`${m}\n`), errore: m => process.stderr.write(`${m}\n`) },
      prisma
    )
  } finally {
    await prisma.onModuleDestroy()
  }
}

if (require.main === module) {
  principale().then(
    codice => process.exit(codice),
    e => {
      process.stderr.write(`errore imprevisto: ${e instanceof Error ? e.name : 'sconosciuto'}\n`)
      process.exit(1)
    }
  )
}
