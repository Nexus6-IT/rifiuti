/**
 * `node dist/cli/migrazione-completa-codici-fir.js --tenant <uuid> --pacchetto <cartella>
 *   [--applica --rapporto <file.json>]`
 *
 * Riempie il codice R/D dei FIR importati che ne sono privi, prendendolo dal pacchetto di import.
 * La logica sta in `application/migrazione/completamento/completa-codici-fir.ts`.
 * Di DEFAULT non scrive nulla. Con `--applica` il rapporto e' obbligatorio: l'elenco di cio' che sta per
 * cambiare si salva in `<file>` e `<file>.piano` PRIMA della prima scrittura; a fine giro o su
 * SIGINT/SIGTERM/SIGHUP `<file>` dice cosa e' stato davvero applicato. Un'azienda alla volta, col SOLO ruolo applicativo (RLS).
 * Runbook: `docs/operazioni/completamento-codice-fir-importati.md`.
 *
 * Codici di uscita: 0 ok; 1 almeno un FIR in errore, giro interrotto o errore imprevisto; 2 pacchetto rifiutato;
 * 64 uso errato o rapporto non scrivibile (nulla di modificato). Output e rapporto: numero del FIR, id, esito e codice R/D. Nessun altro valore.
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
import { existsSync } from 'fs'
import { scriviRapportoRiservato } from './scrivi-rapporto'

export interface UscitaCli {
  scrivi(messaggio: string): void
  errore(messaggio: string): void
}

const USO =
  'uso: migrazione:completa-codici-fir --tenant <uuid> --pacchetto <cartella> [--rapporto <file.json>] [--applica (richiede --rapporto)]'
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
  if (applica && !rapporto) return null
  return { tenant: tenant.toLowerCase(), pacchetto, applica, rapporto }
}

class RapportoNonScrivibileError extends Error {}

const salva = (file: string, r: RapportoCodici): void =>
  scriviRapportoRiservato(file, JSON.stringify(r, null, 2))

export async function eseguiCli(
  argv: readonly string[],
  uscita: UscitaCli,
  prisma: PrismaService,
  opzioni: { interrotto?: () => boolean } = {}
): Promise<number> {
  const args = leggiArgomenti(argv)
  if (!args) {
    uscita.errore(USO)
    return 64
  }
  // Il rapporto di un giro che ha scritto non si sovrascrive: e' l'elenco per annullarlo.
  const esistente = args.applica
    ? [args.rapporto!, `${args.rapporto}.piano`].find(f => existsSync(f))
    : undefined
  if (esistente) {
    uscita.errore(`${esistente} esiste gia: usare un nome di rapporto nuovo`)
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
      interrotto: opzioni.interrotto,
      primaDiScrivere: piano => {
        try {
          salva(`${args.rapporto}.piano`, piano)
          salva(args.rapporto!, piano)
        } catch (e) {
          throw new RapportoNonScrivibileError((e as Error).message)
        }
      },
    })
    // Il rapporto PRIMA di stampare: l'uscita puo' essere gia' chiusa (SSH caduto).
    let erroreRapporto: string | undefined
    if (args.rapporto) {
      try {
        salva(args.rapporto, r)
      } catch (e) {
        erroreRapporto = (e as Error).message
      }
    }
    uscita.scrivi(args.applica ? 'APPLICATO' : 'VERIFICA (nessuna scrittura)')
    uscita.scrivi(`FIR importati senza codice: ${r.senzaCodice}`)
    for (const x of r.righe) {
      if (x.esito !== 'DA_COMPILARE' && x.esito !== 'COMPILATO')
        uscita.scrivi(`${x.firNumber ?? x.firId} ${x.esito}${x.causa ? ` ${x.causa}` : ''}`)
    }
    for (const [esito, n] of Object.entries(r.conteggi)) uscita.scrivi(`${esito}: ${n}`)
    if (erroreRapporto) {
      uscita.errore(erroreRapporto)
      if (args.applica)
        uscita.errore("l'elenco di prima delle scritture e in .piano; il fatto e nell'audit")
      return 1
    }
    if (args.rapporto) uscita.scrivi(`Rapporto: ${args.rapporto}`)
    if (r.stato === 'INTERROTTO') uscita.errore('giro interrotto: rilanciare per il resto')
    return r.conteggi.ERRORE || r.stato === 'INTERROTTO' ? 1 : 0
  } catch (e) {
    if (e instanceof RapportoNonScrivibileError) {
      uscita.errore(`${e.message}: nulla e stato modificato`)
      return 64
    }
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
  // Si finisce il FIR in corso, poi si chiude col rapporto.
  let fermo = false
  for (const segnale of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const)
    process.on(segnale, () => (fermo = true))
  const prisma = creaPrismaServiceApplicativo()
  await prisma.onModuleInit()
  try {
    return await eseguiCli(
      argv,
      { scrivi: m => process.stdout.write(`${m}\n`), errore: m => process.stderr.write(`${m}\n`) },
      prisma,
      { interrotto: () => fermo }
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
