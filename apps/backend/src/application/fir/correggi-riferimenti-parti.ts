/**
 * Correzione dei riferimenti sporchi delle parti dei FIR (G9, pila 7).
 *
 * Fino alla pila 6 un FIR senza riferimento al registro salvava nel riferimento (`producer_id`,
 * `carrier_id`, `receiver_id`) l'id dell'azienda o di un utente. Il censimento (runbook C.2, report
 * pila 6 C) li conta; questo modulo li corregge, UNA RIGA ALLA VOLTA, ciascuna in una sola
 * transazione:
 *   1. porta a NULL il riferimento che punta a `tenant_id` o a `users.id` e non e' una riga del
 *      ruolo (audit `FIR_RIFERIMENTO_PARTE_AZZERATO` con il valore precedente, versione +1);
 *   2. se UNA SOLA riga del ruolo coincide in pieno con lo snapshot (ogni identificativo presente
 *      nello snapshot, e la sede se indicata), la ricollega con la regola dell'azione «Collega
 *      all'anagrafica». Con zero o piu' candidate, o con una corrispondenza parziale, resta NULL: lo
 *      risolve l'utente dal dettaglio del FIR.
 * Un errore su una riga annulla SOLO quella riga (azzeramento compreso), la registra col solo codice
 * e il giro prosegue: il rapporto c'e' sempre. Una riga annullata si ritrova alla esecuzione dopo,
 * perche' il suo riferimento sporco e' ancora li'.
 *
 * I FIR annullati (in locale o all'ente) NON si toccano: sono documenti chiusi, e un riferimento
 * sporco li' non e' letto da nessuno.
 *
 * Lo snapshot anagrafico del FIR non si tocca mai. Di DEFAULT non scrive nulla (`--verifica`); scrive
 * solo con `--applica`, esplicito. Il rapporto contiene solo id ed esiti, nessun identificativo
 * fiscale.
 *
 * Ruolo del database: `wasteflow_sistema` (vede tutte le aziende, scrive; MAI il superuser) sia in
 * verifica sia in applica. MAI `wasteflow_app`: con FORCE RLS e senza azienda vede 0 righe e il
 * censimento sembrerebbe pulito; il controllo di plausibilita' lo rileva e si ferma. Con questo ruolo
 * la RLS non protegge le scritture: restano i filtri espliciti su `tenant_id` di ogni query.
 *
 * Linea di comando compilata: `node dist/cli/correggi-riferimenti-parti-fir.js` (v. il runbook in
 * `docs/operazioni/correzione-riferimenti-parti-fir.md`).
 */
import * as fs from 'fs'
import { PrismaClient } from '@prisma/client'
import type { Prisma } from '@prisma/client'
import { TenantContext } from '../../core/context/tenant-context'
import { firAnnullato } from '../../domain/fir/stati-fir'
import {
  AnagraficaCandidata,
  CollegaParteRegistroUseCase,
  LetturaCandidati,
  RuoloParteFir,
  corrispondeEsatta,
  motivoNonCollegabile,
} from './use-cases/collega-parte-registro.use-case'
import { FIRPrismaRepository } from '../../infrastructure/persistence/fir-prisma.repository'
import { PrismaService } from '../../infrastructure/persistence/prisma.service'

export type TipoRiferimentoSporco = 'tenant_id' | 'users.id'

export interface RigaSporca {
  firId: string
  tenantId: string
  ruolo: RuoloParteFir
  riferimentoE: TipoRiferimentoSporco
  /** Il valore sporco (id di azienda o di utente: non e' un dato fiscale). */
  riferimentoPrecedente: string
  statoDb: string
  rentriStatoFormulario: string | null
  bozzaModificabile: boolean
}

export type EsitoRiga =
  | 'DA_AZZERARE_E_RICOLLEGARE' // verifica: lo farebbe
  | 'DA_AZZERARE_SOLO' // verifica: azzererebbe e basta
  | 'AZZERATO_E_RICOLLEGATO'
  | 'AZZERATO_NESSUNA_CANDIDATA'
  | 'AZZERATO_PIU_CANDIDATE'
  | 'AZZERATO_STATO_NON_AMMESSO'
  | 'SALTATO_ANNULLATO' // documento chiuso: non si tocca
  | 'GIA_CORRETTO' // riletto sotto lock: non e' piu' sporco
  | 'ERRORE' // la riga e' stata annullata per intero; `errore` ha il codice

export interface RigaRapporto
  extends Pick<
    RigaSporca,
    'firId' | 'tenantId' | 'ruolo' | 'riferimentoE' | 'riferimentoPrecedente'
  > {
  esito: EsitoRiga
  /** Riga di ruolo scelta (se ricollegato) o candidata unica (in verifica). */
  candidataId: string | null
  /** Candidate a corrispondenza piena: 0, 1 o piu'. */
  candidate: number
  /** Solo per `ERRORE`: codice o nome dell'errore, mai il messaggio. */
  errore?: string
}

export interface Rapporto {
  applicato: boolean
  firsTotali: number
  aziende: number
  sporche: number
  errori: number
  righe: RigaRapporto[]
  riepilogo: Record<string, number>
}

const CONFIG = {
  PRODUTTORE: { tabella: 'produttori', rif: 'producer_id' },
  TRASPORTATORE: { tabella: 'trasportatori', rif: 'carrier_id' },
  DESTINATARIO: { tabella: 'destinatari', rif: 'receiver_id' },
} as const

const RUOLI = Object.keys(CONFIG) as RuoloParteFir[]

type Lettore = Pick<PrismaClient, '$queryRawUnsafe'>

/** Il censimento C.2, una riga per FIR e ruolo, con lo stato che serve a decidere. Sola lettura. */
export async function censisci(db: Lettore): Promise<RigaSporca[]> {
  const parti = RUOLI.map(ruolo => {
    const c = CONFIG[ruolo]
    return `SELECT '${ruolo}' AS ruolo, f.id::text AS fir_id, f.tenant_id::text AS tenant_id,
        CASE WHEN f.${c.rif} = f.tenant_id THEN 'tenant_id' ELSE 'users.id' END AS riferimento_e,
        f.${c.rif}::text AS riferimento, f.status::text AS status,
        f.rentri_stato_formulario::text AS rentri_stato,
        (f.status = 'DRAFT' AND f.rentri_numero_fir IS NULL
         AND NOT EXISTS (SELECT 1 FROM fir_signatures s WHERE s.fir_id = f.id)) AS bozza_modificabile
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
      riferimento: string
      status: string
      rentri_stato: string | null
      bozza_modificabile: boolean
    }>
  >(`${parti.join('\nUNION ALL\n')}\nORDER BY tenant_id, fir_id, ruolo`)
  return righe.map(r => ({
    firId: r.fir_id,
    tenantId: r.tenant_id,
    ruolo: r.ruolo,
    riferimentoE: r.riferimento_e,
    riferimentoPrecedente: r.riferimento,
    statoDb: r.status,
    rentriStatoFormulario: r.rentri_stato,
    bozzaModificabile: r.bozza_modificabile,
  }))
}

/** Controllo di plausibilita': il ruolo vede davvero tutte le aziende. */
export async function plausibilita(db: Lettore): Promise<{ firsTotali: number; aziende: number }> {
  const [r] = await db.$queryRawUnsafe<Array<{ firs: bigint; aziende: bigint }>>(
    `SELECT (SELECT count(*) FROM firs) AS firs, (SELECT count(DISTINCT tenant_id) FROM firs) AS aziende`
  )
  return { firsTotali: Number(r.firs), aziende: Number(r.aziende) }
}

/** Candidate a corrispondenza PIENA (e coerenti con la sede del FIR) fra quelle trovate. */
function candidatePiene(l: LetturaCandidati): AnagraficaCandidata[] {
  return l.potenziali.filter(
    p => corrispondeEsatta(l.snapshot, p) && (!l.sedeDittaId || l.sedeDittaId === p.dittaId)
  )
}

const statoDi = (r: RigaSporca) => ({
  statoDb: r.statoDb,
  rentriStatoFormulario: r.rentriStatoFormulario,
  bozzaModificabile: r.bozzaModificabile,
})

const annullata = (r: RigaSporca): boolean =>
  firAnnullato({
    id: r.firId,
    firNumber: null,
    status: r.statoDb,
    rentriStatoFormulario: r.rentriStatoFormulario,
  })

/**
 * Azzera il riferimento sotto lock se e' ancora sporco e il FIR non e' annullato: lo stato letto al
 * censimento puo' essere gia' vecchio (`firAnnullato` si ricontrolla qui, sulla riga bloccata).
 */
async function azzeraInTx(
  tx: Prisma.TransactionClient,
  riga: RigaSporca
): Promise<'SCRITTO' | 'GIA_CORRETTO' | 'ANNULLATO'> {
  const c = CONFIG[riga.ruolo]
  const [fir] = await tx.$queryRawUnsafe<
    Array<{
      rif: string | null
      versione: number
      sporco: boolean
      status: string
      rentri_stato: string | null
    }>
  >(
    `SELECT f.${c.rif}::text AS rif, f.versione, f.status::text AS status,
            f.rentri_stato_formulario::text AS rentri_stato,
            (f.${c.rif} IS NOT NULL
             AND NOT EXISTS (SELECT 1 FROM ${c.tabella} r WHERE r.id = f.${c.rif})
             AND (f.${c.rif} = f.tenant_id OR EXISTS (SELECT 1 FROM users u WHERE u.id = f.${c.rif}))) AS sporco
       FROM firs f WHERE f.id = $1::uuid AND f.tenant_id = $2::uuid FOR NO KEY UPDATE OF f`,
    riga.firId,
    riga.tenantId
  )
  if (!fir?.sporco) return 'GIA_CORRETTO'
  if (
    firAnnullato({
      id: riga.firId,
      firNumber: null,
      status: fir.status,
      rentriStatoFormulario: fir.rentri_stato,
    })
  ) {
    return 'ANNULLATO'
  }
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
        riferimentoPrecedente: fir.rif,
        versionePrecedente: fir.versione,
        versioneNuova: dopo.versione,
      },
    },
  })
  return 'SCRITTO'
}

export interface Dipendenze {
  /** Vede tutte le aziende (censimento e candidate in verifica). */
  lettura: PrismaClient
  /** Scrive dentro `TenantContext.run`, come l'applicazione. Solo in applica. */
  scrittura?: PrismaService
  applica: boolean
}

/** Codice sicuro di un errore: mai il messaggio, che potrebbe contenere dati. */
function codiceErrore(e: unknown): string {
  const x = e as { response?: { codice?: string }; code?: string; name?: string }
  return x?.response?.codice ?? x?.code ?? x?.name ?? 'ERRORE'
}

export async function correggiRiferimentiPartiFir(d: Dipendenze): Promise<Rapporto> {
  const { firsTotali, aziende } = await plausibilita(d.lettura)
  if (firsTotali === 0 || aziende === 0) {
    throw new Error(
      'Controllo di plausibilita\' fallito: il ruolo non vede nessun FIR (RLS?). Usa wasteflow_sistema: un censimento a 0 con un altro ruolo non significa "nessun FIR sporco".'
    )
  }
  if (d.applica && !d.scrittura) throw new Error('--applica richiede un client di scrittura')

  const sporche = await censisci(d.lettura)
  const repoLettura = new FIRPrismaRepository(d.lettura as never, d.lettura as never)
  const repoScrittura = d.scrittura
    ? new FIRPrismaRepository(d.scrittura, d.lettura as never)
    : null
  const useCase = repoScrittura ? new CollegaParteRegistroUseCase(repoScrittura) : null

  const righe: RigaRapporto[] = []
  for (const riga of sporche) {
    const base = {
      firId: riga.firId,
      tenantId: riga.tenantId,
      ruolo: riga.ruolo,
      riferimentoE: riga.riferimentoE,
      riferimentoPrecedente: riga.riferimentoPrecedente,
    }
    if (annullata(riga)) {
      righe.push({ ...base, esito: 'SALTATO_ANNULLATO', candidataId: null, candidate: 0 })
      continue
    }
    try {
      if (!d.applica || !d.scrittura || !useCase) {
        // Anteprima: stesse regole dell'applica, nessuna scrittura.
        const l = await d.lettura.$transaction(tx =>
          repoLettura.leggiCandidatiInTx(tx, riga.tenantId, riga.firId, riga.ruolo, {
            ignoraRiferimento: true,
          })
        )
        const piene = candidatePiene(l)
        const ricollegabile = piene.length === 1 && motivoNonCollegabile(statoDi(riga)) === null
        righe.push({
          ...base,
          esito: ricollegabile ? 'DA_AZZERARE_E_RICOLLEGARE' : 'DA_AZZERARE_SOLO',
          candidataId: piene.length === 1 ? piene[0].id : null,
          candidate: piene.length,
        })
        continue
      }

      const esito = await TenantContext.run({ tenantId: riga.tenantId }, () =>
        d.scrittura!.$transaction(
          async (tx): Promise<RigaRapporto> => {
            const azzerata = await azzeraInTx(tx, riga)
            if (azzerata === 'GIA_CORRETTO') {
              return { ...base, esito: 'GIA_CORRETTO', candidataId: null, candidate: 0 }
            }
            if (azzerata === 'ANNULLATO') {
              return { ...base, esito: 'SALTATO_ANNULLATO', candidataId: null, candidate: 0 }
            }
            const l = await repoScrittura!.leggiCandidatiInTx(
              tx,
              riga.tenantId,
              riga.firId,
              riga.ruolo
            )
            const piene = candidatePiene(l)
            if (piene.length === 0) {
              return {
                ...base,
                esito: 'AZZERATO_NESSUNA_CANDIDATA',
                candidataId: null,
                candidate: 0,
              }
            }
            if (piene.length > 1) {
              return {
                ...base,
                esito: 'AZZERATO_PIU_CANDIDATE',
                candidataId: null,
                candidate: piene.length,
              }
            }
            if (motivoNonCollegabile(l) !== null) {
              return {
                ...base,
                esito: 'AZZERATO_STATO_NON_AMMESSO',
                candidataId: null,
                candidate: 1,
              }
            }
            await useCase.collegaInTx(tx, {
              tenantId: riga.tenantId,
              firId: riga.firId,
              ruolo: riga.ruolo,
              registroId: piene[0].id,
              userId: null,
            })
            return {
              ...base,
              esito: 'AZZERATO_E_RICOLLEGATO',
              candidataId: piene[0].id,
              candidate: 1,
            }
          },
          { timeout: 30000 }
        )
      )
      righe.push(esito)
    } catch (errore) {
      // La transazione della riga e' annullata (azzeramento compreso): si registra il codice e si prosegue.
      righe.push({
        ...base,
        esito: 'ERRORE',
        candidataId: null,
        candidate: 0,
        errore: codiceErrore(errore),
      })
    }
  }

  const riepilogo: Record<string, number> = {}
  for (const r of righe) riepilogo[r.esito] = (riepilogo[r.esito] ?? 0) + 1
  return {
    applicato: d.applica,
    firsTotali,
    aziende,
    sporche: sporche.length,
    errori: riepilogo.ERRORE ?? 0,
    righe,
    riepilogo,
  }
}

export interface ArgomentiCli {
  applica: boolean
  /** Solo con la verifica: stampa e scrive solo conteggi, nessun identificativo. */
  riepilogo: boolean
  rapporto: string | null
  /** File del backup delle righe che si toccano: obbligatorio con `--applica`. */
  backup: string | null
}

export function leggiArgomenti(argv: string[]): ArgomentiCli {
  let applica = false
  let verifica = false
  let riepilogo = false
  let rapporto: string | null = null
  let backup: string | null = null
  for (const a of argv) {
    if (a === '--applica') applica = true
    else if (a === '--verifica') verifica = true
    else if (a === '--riepilogo') riepilogo = true
    else if (a.startsWith('--rapporto=') && a.length > '--rapporto='.length) {
      rapporto = a.slice('--rapporto='.length)
    } else if (a.startsWith('--backup=') && a.length > '--backup='.length) {
      backup = a.slice('--backup='.length)
    } else throw new Error(`Argomento non riconosciuto: ${a}`)
  }
  if (applica && verifica) throw new Error('--verifica e --applica si escludono')
  if (applica && riepilogo)
    throw new Error('--riepilogo vale solo con la verifica, non con --applica')
  if (applica && !backup) {
    throw new Error(
      '--applica richiede --backup=<file del backup delle righe che si toccano> (v. il runbook).'
    )
  }
  return { applica, riepilogo, rapporto, backup }
}

/**
 * Il backup deve esistere, essere un file e non essere vuoto. Non puo' sapere se contiene le righe
 * giuste: quello e' il controllo umano del runbook. Impedisce pero' di partire "senza backup".
 */
export function verificaFileBackup(percorso: string): void {
  let st: fs.Stats
  try {
    st = fs.statSync(percorso)
  } catch {
    throw new Error('Il file di backup indicato non esiste.')
  }
  if (!st.isFile()) throw new Error("Il percorso del backup non e' un file.")
  if (st.size === 0) throw new Error('Il file di backup e vuoto.')
}
