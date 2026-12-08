/**
 * Correzione dei riferimenti sporchi delle parti dei FIR (G9, pila 7).
 *
 * Fino alla pila 6 un FIR senza riferimento al registro salvava nel riferimento (`producer_id`,
 * `carrier_id`, `receiver_id`) l'id dell'azienda o di un utente. Il censimento (runbook C.2, report
 * pila 6 C) li conta; questo script li corregge:
 *   1. porta a NULL il riferimento che punta a `tenant_id` o a `users.id` e non e' una riga del
 *      ruolo (audit `FIR_RIFERIMENTO_PARTE_AZZERATO`, versione +1);
 *   2. se UNA SOLA riga del ruolo ha gli stessi identificativi fiscali dello snapshot, la ricollega
 *      con la stessa regola dell'azione «Collega all'anagrafica» (stato ammesso, identificativi
 *      coerenti, audit `FIR_PARTE_COLLEGATA_ANAGRAFICA`). Con zero o piu' candidate resta NULL: lo
 *      risolve l'utente dal dettaglio del FIR.
 * Lo snapshot anagrafico del FIR non si tocca mai.
 *
 * Di DEFAULT non scrive nulla (`--verifica`): stampa il censimento e cosa farebbe. Scrive solo con
 * `--applica`, esplicito. Un rapporto JSON (solo id e esiti, nessun identificativo fiscale) va su
 * `--rapporto=<file>`.
 *
 * Ruolo del database: deve vedere TUTTE le aziende (proprietario o `wasteflow_sistema` per la
 * verifica; in applica serve poter scrivere: proprietario). MAI `wasteflow_app` come lettore: con
 * FORCE RLS e senza azienda vede 0 righe e il censimento sembrerebbe pulito; lo script lo rileva
 * (controllo di plausibilita') e si ferma.
 *
 * Eseguire DA apps/backend:
 *   DATABASE_URL=... npx ts-node -P tsconfig.json scripts/correggi-riferimenti-parti-fir.ts [--verifica|--applica] [--rapporto=file.json]
 */
import { writeFileSync } from 'fs'
import { PrismaClient } from '@prisma/client'
import { TenantContext } from '../src/core/context/tenant-context'
import {
  CollegaParteRegistroUseCase,
  RuoloParteFir,
  corrispondeAlloSnapshot,
} from '../src/application/fir/use-cases/collega-parte-registro.use-case'
import { FIRPrismaRepository } from '../src/infrastructure/persistence/fir-prisma.repository'
import {
  PrismaService,
  creaPrismaServiceApplicativo,
} from '../src/infrastructure/persistence/prisma.service'

export type TipoRiferimentoSporco = 'tenant_id' | 'users.id'

export interface RigaSporca {
  firId: string
  tenantId: string
  ruolo: RuoloParteFir
  riferimentoE: TipoRiferimentoSporco
}

export type EsitoRiga =
  | 'DA_AZZERARE' // verifica: lo farebbe
  | 'AZZERATO_E_RICOLLEGATO'
  | 'AZZERATO_NESSUNA_CANDIDATA'
  | 'AZZERATO_PIU_CANDIDATE'
  | 'AZZERATO_STATO_NON_AMMESSO'
  | 'GIA_CORRETTO' // riletto sotto lock: non e' piu' sporco

export interface RigaRapporto extends RigaSporca {
  esito: EsitoRiga
  /** Riga di ruolo scelta (se ricollegato) o candidata unica (in verifica). */
  candidataId: string | null
  /** Candidate trovate: 0, 1 o piu'. */
  candidate: number
}

export interface Rapporto {
  applicato: boolean
  firsTotali: number
  aziende: number
  sporche: number
  righe: RigaRapporto[]
  riepilogo: Record<string, number>
}

const CONFIG = {
  PRODUTTORE: {
    tabella: 'produttori',
    rif: 'producer_id',
    piva: 'producer_partita_iva',
    cf: 'producer_codice_fiscale',
  },
  TRASPORTATORE: {
    tabella: 'trasportatori',
    rif: 'carrier_id',
    piva: 'carrier_partita_iva',
    cf: 'carrier_codice_fiscale',
  },
  DESTINATARIO: {
    tabella: 'destinatari',
    rif: 'receiver_id',
    piva: 'receiver_partita_iva',
    cf: 'receiver_codice_fiscale',
  },
} as const

const RUOLI = Object.keys(CONFIG) as RuoloParteFir[]

type Lettore = Pick<PrismaClient, '$queryRawUnsafe'>

/** Il censimento C.2, una riga per FIR e ruolo. Sola lettura. */
export async function censisci(db: Lettore): Promise<RigaSporca[]> {
  const parti = RUOLI.map(ruolo => {
    const c = CONFIG[ruolo]
    return `SELECT '${ruolo}' AS ruolo, f.id::text AS fir_id, f.tenant_id::text AS tenant_id,
        CASE WHEN f.${c.rif} = f.tenant_id THEN 'tenant_id' ELSE 'users.id' END AS riferimento_e
      FROM firs f
      WHERE f.${c.rif} IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM ${c.tabella} r WHERE r.id = f.${c.rif})
        AND (f.${c.rif} = f.tenant_id OR EXISTS (SELECT 1 FROM users u WHERE u.id = f.${c.rif}))`
  })
  const righe = await db.$queryRawUnsafe<
    Array<{
      ruolo: RuoloParteFir
      fir_id: string
      tenant_id: string
      riferimento_e: TipoRiferimentoSporco
    }>
  >(`${parti.join('\nUNION ALL\n')}\nORDER BY tenant_id, fir_id, ruolo`)
  return righe.map(r => ({
    firId: r.fir_id,
    tenantId: r.tenant_id,
    ruolo: r.ruolo,
    riferimentoE: r.riferimento_e,
  }))
}

/** Controllo di plausibilita': il ruolo vede davvero tutte le aziende. */
export async function plausibilita(db: Lettore): Promise<{ firsTotali: number; aziende: number }> {
  const [r] = await db.$queryRawUnsafe<Array<{ firs: bigint; aziende: bigint }>>(
    `SELECT (SELECT count(*) FROM firs) AS firs, (SELECT count(DISTINCT tenant_id) FROM firs) AS aziende`
  )
  return { firsTotali: Number(r.firs), aziende: Number(r.aziende) }
}

interface Dipendenze {
  /** Vede tutte le aziende (censimento e candidate in verifica). */
  lettura: PrismaClient
  /** Scrive dentro `TenantContext.run`, come l'applicazione. Solo in applica. */
  scrittura?: PrismaService
  applica: boolean
}

async function candidateUniche(lettura: Lettore, riga: RigaSporca): Promise<Array<{ id: string }>> {
  const c = CONFIG[riga.ruolo]
  const [fir] = await lettura.$queryRawUnsafe<Array<{ piva: string | null; cf: string | null }>>(
    `SELECT f.${c.piva} AS piva, f.${c.cf} AS cf FROM firs f WHERE f.id = $1::uuid`,
    riga.firId
  )
  if (!fir) return []
  const snapshot = {
    partitaIva: (fir.piva ?? '').trim(),
    codiceFiscale: (fir.cf ?? '').trim() || null,
  }
  if (snapshot.partitaIva === '' && !snapshot.codiceFiscale) return []
  const righe = await lettura.$queryRawUnsafe<
    Array<{ id: string; partita_iva: string | null; codice_fiscale: string | null }>
  >(
    `SELECT r.id::text AS id, d.partita_iva, d.codice_fiscale
       FROM ${c.tabella} r JOIN ditte d ON d.id = r.ditta_id AND d.tenant_id = r.tenant_id
      WHERE r.tenant_id = $1::uuid
        AND (($2 <> '' AND upper(d.partita_iva) = upper($2)) OR ($3 <> '' AND upper(d.codice_fiscale) = upper($3)))`,
    riga.tenantId,
    snapshot.partitaIva,
    snapshot.codiceFiscale ?? ''
  )
  return righe
    .filter(r =>
      corrispondeAlloSnapshot(snapshot, {
        partitaIva: r.partita_iva,
        codiceFiscale: r.codice_fiscale,
      })
    )
    .map(r => ({ id: r.id }))
}

/** Azzera il riferimento sotto lock se e' ancora sporco. Vero se ha scritto. */
async function azzera(scrittura: PrismaService, riga: RigaSporca): Promise<boolean> {
  const c = CONFIG[riga.ruolo]
  return await TenantContext.run({ tenantId: riga.tenantId }, async () => {
    return await scrittura.$transaction(
      async tx => {
        const [fir] = await tx.$queryRawUnsafe<
          Array<{ rif: string | null; versione: number; sporco: boolean }>
        >(
          `SELECT f.${c.rif}::text AS rif, f.versione,
                  (f.${c.rif} IS NOT NULL
                   AND NOT EXISTS (SELECT 1 FROM ${c.tabella} r WHERE r.id = f.${c.rif})
                   AND (f.${c.rif} = f.tenant_id OR EXISTS (SELECT 1 FROM users u WHERE u.id = f.${c.rif}))) AS sporco
             FROM firs f WHERE f.id = $1::uuid AND f.tenant_id = $2::uuid FOR NO KEY UPDATE OF f`,
          riga.firId,
          riga.tenantId
        )
        if (!fir?.sporco) return false
        const [dopo] = await tx.$queryRawUnsafe<Array<{ versione: number }>>(
          `UPDATE firs SET ${c.rif} = NULL, versione = versione + 1, updated_at = now()
            WHERE id = $1::uuid AND tenant_id = $2::uuid RETURNING versione`,
          riga.firId,
          riga.tenantId
        )
        await tx.activityLog.create({
          data: {
            tenantId: riga.tenantId,
            firId: riga.firId,
            action: 'FIR_RIFERIMENTO_PARTE_AZZERATO',
            description: 'Riferimento della parte del FIR azzerato: non puntava a una anagrafica',
            metadata: {
              ruolo: riga.ruolo,
              riferimentoEra: riga.riferimentoE,
              versionePrecedente: fir.versione,
              versioneNuova: dopo.versione,
            },
          },
        })
        return true
      },
      { timeout: 15000 }
    )
  })
}

export async function correggiRiferimentiPartiFir(d: Dipendenze): Promise<Rapporto> {
  const { firsTotali, aziende } = await plausibilita(d.lettura)
  if (firsTotali === 0 || aziende === 0) {
    throw new Error(
      'Controllo di plausibilita\' fallito: il ruolo non vede nessun FIR (RLS?). Usa il proprietario o wasteflow_sistema: un censimento a 0 con questo ruolo non significa "nessun FIR sporco".'
    )
  }
  if (d.applica && !d.scrittura) throw new Error('--applica richiede un client di scrittura')

  const sporche = await censisci(d.lettura)
  const useCase =
    d.applica && d.scrittura
      ? new CollegaParteRegistroUseCase(new FIRPrismaRepository(d.scrittura, d.lettura as never))
      : null

  const righe: RigaRapporto[] = []
  for (const riga of sporche) {
    const candidate = await candidateUniche(d.lettura, riga)
    const unica = candidate.length === 1 ? candidate[0].id : null
    const base = { ...riga, candidate: candidate.length }

    if (!d.applica || !d.scrittura || !useCase) {
      righe.push({ ...base, esito: 'DA_AZZERARE', candidataId: unica })
      continue
    }
    const scritto = await azzera(d.scrittura, riga)
    if (!scritto) {
      righe.push({ ...base, esito: 'GIA_CORRETTO', candidataId: null })
      continue
    }
    if (candidate.length === 0) {
      righe.push({ ...base, esito: 'AZZERATO_NESSUNA_CANDIDATA', candidataId: null })
      continue
    }
    if (!unica) {
      righe.push({ ...base, esito: 'AZZERATO_PIU_CANDIDATE', candidataId: null })
      continue
    }
    try {
      await TenantContext.run({ tenantId: riga.tenantId }, () =>
        useCase.collega({
          tenantId: riga.tenantId,
          firId: riga.firId,
          ruolo: riga.ruolo,
          registroId: unica,
          userId: null,
        })
      )
      righe.push({ ...base, esito: 'AZZERATO_E_RICOLLEGATO', candidataId: unica })
    } catch (errore) {
      // Bozza o annullato: la regola dell'azione non ammette il collegamento, il riferimento resta NULL.
      const codice = (errore as { response?: { codice?: string } }).response?.codice
      if (codice === 'FIR_PARTE_BOZZA' || codice === 'FIR_PARTE_ANNULLATO') {
        righe.push({ ...base, esito: 'AZZERATO_STATO_NON_AMMESSO', candidataId: null })
        continue
      }
      throw errore
    }
  }

  const riepilogo: Record<string, number> = {}
  for (const r of righe) riepilogo[r.esito] = (riepilogo[r.esito] ?? 0) + 1
  return { applicato: d.applica, firsTotali, aziende, sporche: sporche.length, righe, riepilogo }
}

export function leggiArgomenti(argv: string[]): { applica: boolean; rapporto: string | null } {
  let applica = false
  let verifica = false
  let rapporto: string | null = null
  for (const a of argv) {
    if (a === '--applica') applica = true
    else if (a === '--verifica') verifica = true
    else if (a.startsWith('--rapporto=') && a.length > '--rapporto='.length) {
      rapporto = a.slice('--rapporto='.length)
    } else throw new Error(`Argomento non riconosciuto: ${a}`)
  }
  if (applica && verifica) throw new Error('--verifica e --applica si escludono')
  return { applica, rapporto }
}

async function main(): Promise<void> {
  const { applica, rapporto } = leggiArgomenti(process.argv.slice(2))
  const lettura = new PrismaClient()
  const scrittura = applica ? creaPrismaServiceApplicativo() : undefined
  try {
    const r = await correggiRiferimentiPartiFir({ lettura, scrittura, applica })
    console.log(
      `${applica ? 'APPLICATO' : 'VERIFICA (nessuna scrittura)'}: ${r.sporche} riferimenti sporchi su ${r.firsTotali} FIR, ${r.aziende} aziende`
    )
    for (const [esito, n] of Object.entries(r.riepilogo)) console.log(`  ${esito}: ${n}`)
    if (rapporto) {
      writeFileSync(rapporto, JSON.stringify(r, null, 2))
      console.log(`Rapporto: ${rapporto}`)
    }
  } finally {
    await lettura.$disconnect()
  }
}

if (require.main === module) {
  main().then(
    () => process.exit(0),
    e => {
      console.error(e instanceof Error ? e.message : e)
      process.exit(1)
    }
  )
}
